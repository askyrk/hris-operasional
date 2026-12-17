BEGIN;

CREATE TABLE IF NOT EXISTS public.os_quick_eval_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  period_label text NOT NULL CHECK (length(trim(period_label)) BETWEEN 1 AND 80),
  location_ids uuid[] NOT NULL CHECK (cardinality(location_ids) > 0),
  token text NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  is_active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, company_id)
);
CREATE INDEX IF NOT EXISTS quick_links_company ON public.os_quick_eval_links(company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.os_quick_eval_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  link_id uuid NOT NULL,
  company_id uuid NOT NULL,
  location_id uuid,
  employee_id uuid NOT NULL REFERENCES public.hris_employees(id) ON DELETE CASCADE,
  evaluator_name text NOT NULL CHECK (length(trim(evaluator_name)) BETWEEN 1 AND 100),
  evaluator_role text NOT NULL DEFAULT 'Korlap' CHECK (length(trim(evaluator_role)) BETWEEN 1 AND 80),
  score_disiplin smallint NOT NULL CHECK (score_disiplin BETWEEN 1 AND 5),
  score_kualitas smallint NOT NULL CHECK (score_kualitas BETWEEN 1 AND 5),
  score_tanggung_jawab smallint NOT NULL CHECK (score_tanggung_jawab BETWEEN 1 AND 5),
  score_sikap smallint NOT NULL CHECK (score_sikap BETWEEN 1 AND 5),
  score_kerjasama smallint NOT NULL CHECK (score_kerjasama BETWEEN 1 AND 5),
  avg_score numeric(3,2) NOT NULL,
  recommendation text NOT NULL CHECK (recommendation IN ('Sangat Baik', 'Pertahankan', 'Perlu Pembinaan')),
  notes text CHECK (length(notes) <= 2000),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (link_id, company_id) REFERENCES public.os_quick_eval_links(id, company_id) ON DELETE CASCADE,
  UNIQUE (link_id, employee_id),
  CHECK ((least(score_disiplin, score_kualitas, score_tanggung_jawab, score_sikap, score_kerjasama) > 2
    AND recommendation <> 'Perlu Pembinaan') OR length(trim(coalesce(notes, ''))) >= 5)
);

ALTER TABLE public.os_quick_eval_links
  ADD COLUMN IF NOT EXISTS evaluator_name text,
  ADD COLUMN IF NOT EXISTS evaluator_role text DEFAULT 'Korlap',
  ADD COLUMN IF NOT EXISTS employee_ids uuid[];

ALTER TABLE public.os_quick_eval_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.os_quick_eval_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.os_quick_eval_links, public.os_quick_eval_entries FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.os_quick_eval_links, public.os_quick_eval_entries TO authenticated;

-- FOR ALL juga menerapkan USING sebagai WITH CHECK. Seluruh lokasi harus diizinkan.
DROP POLICY IF EXISTS quick_links_admin ON public.os_quick_eval_links;
CREATE POLICY quick_links_admin ON public.os_quick_eval_links FOR ALL TO authenticated USING (
  NOT EXISTS (
    SELECT FROM unnest(location_ids) AS loc(id) WHERE NOT EXISTS (
      SELECT FROM public.hris_locations l
      WHERE l.company_id = os_quick_eval_links.company_id AND l.id = loc.id
    )
  ) AND EXISTS (
    SELECT FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.company_id = os_quick_eval_links.company_id AND ur.is_active IS TRUE
      AND (ur.permissions IS NULL OR ur.permissions = '{}'::jsonb OR (
        ur.permissions @> '{"menus":["evaluasi"],"actions":["export_sensitive"]}'::jsonb
        AND (coalesce(ur.permissions->'allowed_location_ids', 'null'::jsonb) = 'null'::jsonb
          OR ur.permissions->'allowed_location_ids' @> to_jsonb(os_quick_eval_links.location_ids))
      ))
  )
);

-- RLS link di atas ikut membatasi akses entri, termasuk setelah karyawan pindah.
DROP POLICY IF EXISTS quick_entries_admin ON public.os_quick_eval_entries;
CREATE POLICY quick_entries_admin ON public.os_quick_eval_entries FOR ALL TO authenticated USING (
  EXISTS (
    SELECT FROM public.os_quick_eval_links q
    JOIN public.hris_employees e ON e.company_id = q.company_id AND e.location_id = ANY(q.location_ids)
    WHERE q.id = os_quick_eval_entries.link_id AND q.company_id = os_quick_eval_entries.company_id
      AND os_quick_eval_entries.location_id = ANY(q.location_ids) AND e.id = os_quick_eval_entries.employee_id
      AND (coalesce(cardinality(q.employee_ids), 0) = 0 OR e.id = ANY(q.employee_ids))
  )
);

ALTER TABLE public.os_quick_eval_entries
  ADD COLUMN IF NOT EXISTS role_category text NOT NULL DEFAULT 'Umum',
  ADD COLUMN IF NOT EXISTS score_etika smallint CHECK (score_etika BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS score_sop smallint CHECK (score_sop BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS score_khusus_1 smallint CHECK (score_khusus_1 BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS score_khusus_2 smallint CHECK (score_khusus_2 BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS score_khusus_3 smallint CHECK (score_khusus_3 BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS weighted_score numeric(5,2),
  ADD COLUMN IF NOT EXISTS is_top_candidate boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS indicator_details jsonb;

-- Ganti hanya CHECK rata-rata lima indikator. Nama otomatis bisa berbeda.
DO $$
DECLARE
  legacy record;
BEGIN
  FOR legacy IN SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.os_quick_eval_entries'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%avg_score%score_kualitas%score_sikap%'
      AND conname <> 'quick_eval_weighted_check'
  LOOP
    EXECUTE format('ALTER TABLE public.os_quick_eval_entries DROP CONSTRAINT %I', legacy.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.os_quick_eval_entries DROP CONSTRAINT IF EXISTS quick_eval_weighted_check;
ALTER TABLE public.os_quick_eval_entries ADD CONSTRAINT quick_eval_weighted_check CHECK (
  (weighted_score IS NULL AND NOT is_top_candidate AND
    avg_score = (score_disiplin + score_kualitas + score_tanggung_jawab + score_sikap + score_kerjasama) / 5.0)
  OR (weighted_score IS NOT NULL AND
    num_nonnulls(score_etika, score_sop, score_khusus_1, score_khusus_2, score_khusus_3) = 5 AND
    avg_score = (15 * (score_disiplin + score_tanggung_jawab) +
      10 * (score_etika + score_kerjasama + score_sop + score_khusus_2 + score_khusus_3) +
      20 * score_khusus_1) / 100.0 AND weighted_score = round(avg_score * 20, 2))
);

-- Semua penulisan nilai melalui RPC agar kuota dan validasi tidak bisa dilewati.
REVOKE INSERT, UPDATE ON public.os_quick_eval_entries FROM authenticated;
DROP FUNCTION IF EXISTS public.os_quick_eval_submit_entry(text,uuid,text,text,integer,integer,integer,integer,integer,text,text);

CREATE OR REPLACE FUNCTION public.os_quick_eval_get_context(p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  q public.os_quick_eval_links%ROWTYPE;
BEGIN
  SELECT * INTO q FROM public.os_quick_eval_links
  WHERE token = nullif(trim(p_token), '') AND is_active AND (expires_at IS NULL OR expires_at > now());
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Link tidak valid, nonaktif, atau kedaluwarsa.');
  END IF;

  RETURN (
    WITH locations AS (
      SELECT id, nama_lokasi AS name FROM public.hris_locations
      WHERE company_id = q.company_id AND id = ANY(q.location_ids)
    ), employees AS (
      SELECT e.id, e.nama_lengkap AS nama, e.jabatan, e.location_id, l.name AS location_name
      FROM public.hris_employees e JOIN locations l ON l.id = e.location_id
      WHERE e.company_id = q.company_id AND e.status_kerja = 'AKTIF'
        AND (coalesce(cardinality(q.employee_ids), 0) = 0 OR e.id = ANY(q.employee_ids))
    ), entries AS (
      SELECT a.employee_id, a.evaluator_name, a.evaluator_role, a.score_disiplin, a.score_kualitas,
        a.score_tanggung_jawab, a.score_sikap, a.score_kerjasama, a.avg_score,
        a.role_category, a.score_etika, a.score_sop, a.score_khusus_1, a.score_khusus_2, a.score_khusus_3,
        a.weighted_score, a.is_top_candidate, a.indicator_details,
        a.recommendation, a.notes, a.submitted_at, a.updated_at
      FROM public.os_quick_eval_entries a JOIN employees e ON e.id = a.employee_id
      WHERE a.link_id = q.id AND a.company_id = q.company_id AND a.location_id = ANY(q.location_ids)
    )
    SELECT jsonb_build_object('ok', true, 'title', q.title, 'period_label', q.period_label, 'expires_at', q.expires_at,
      'evaluator_name', q.evaluator_name, 'evaluator_role', q.evaluator_role,
      'max_top_candidates', 3, 'top_candidate_count', (SELECT count(*) FROM public.os_quick_eval_entries t
        WHERE t.link_id = q.id AND t.is_top_candidate),
      'locations', coalesce((SELECT jsonb_agg(l ORDER BY l.name) FROM locations l), '[]'::jsonb),
      'employees', coalesce((SELECT jsonb_agg(e ORDER BY e.nama, e.id) FROM employees e), '[]'::jsonb),
      'entries', coalesce((SELECT jsonb_agg(a) FROM entries a), '[]'::jsonb))
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.os_quick_eval_submit_entry(
  p_token text, p_employee_id uuid, p_evaluator_name text, p_evaluator_role text,
  p_score_disiplin integer, p_score_tanggung_jawab integer, p_score_etika integer,
  p_score_kerjasama integer, p_score_sop integer, p_score_khusus_1 integer,
  p_score_khusus_2 integer, p_score_khusus_3 integer, p_recommendation text,
  p_notes text DEFAULT NULL, p_is_top_candidate boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  q public.os_quick_eval_links%ROWTYPE;
  loc uuid;
  scores integer[] := ARRAY[p_score_disiplin,p_score_tanggung_jawab,p_score_etika,p_score_kerjasama,
    p_score_sop,p_score_khusus_1,p_score_khusus_2,p_score_khusus_3];
  position_name text;
  category text;
  candidate_count integer;
  candidate boolean := coalesce(p_is_top_candidate, false);
  final_score numeric(5,2);
  average numeric(3,2);
  note text := regexp_replace(coalesce(p_notes, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  author text := regexp_replace(coalesce(p_evaluator_name, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  job text := coalesce(nullif(regexp_replace(p_evaluator_role, '^[[:space:]]+|[[:space:]]+$', '', 'g'), ''), 'Korlap');
BEGIN
  SELECT * INTO q FROM public.os_quick_eval_links
  WHERE token = nullif(trim(p_token), '') AND is_active AND (expires_at IS NULL OR expires_at > now()) FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Link tidak valid, nonaktif, atau kedaluwarsa.');
  END IF;
  SELECT e.location_id, lower(coalesce(e.jabatan, '')) INTO loc, position_name FROM public.hris_employees e
  JOIN public.hris_locations l ON l.id = e.location_id AND l.company_id = e.company_id
  WHERE e.id = p_employee_id AND e.company_id = q.company_id AND e.location_id = ANY(q.location_ids)
    AND (coalesce(cardinality(q.employee_ids), 0) = 0 OR p_employee_id = ANY(q.employee_ids))
    AND e.status_kerja = 'AKTIF' FOR SHARE OF e, l;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Karyawan tidak tersedia untuk link ini.');
  END IF;
  IF EXISTS (SELECT FROM unnest(scores) s WHERE s IS NULL OR s NOT BETWEEN 1 AND 5) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lengkapi kedelapan nilai dengan angka 1–5.');
  END IF;
  IF length(author) NOT BETWEEN 1 AND 100 OR length(job) > 80 OR length(note) > 2000
    OR p_recommendation IS NULL OR p_recommendation NOT IN ('Sangat Baik','Pertahankan','Perlu Pembinaan') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Periksa identitas penilai, rekomendasi, dan panjang catatan.');
  END IF;
  category := CASE
    WHEN position_name ~ '\m(cleaning|cs|ob|office[[:space:]]+boy|kebersihan)\M' THEN 'Cleaning Service'
    WHEN position_name ~ '\m(pramubakti|pramu|pantry|resepsionis)\M' THEN 'Pramubakti'
    WHEN position_name ~ '\m(maintenance|teknisi|mekanik|listrik|ac|perawatan)\M' THEN 'Maintenance'
    WHEN position_name ~ '\m(security|satpam|keamanan|pengamanan|danru)\M' THEN 'Security'
    ELSE 'Umum'
  END;
  average := round((15 * (p_score_disiplin + p_score_tanggung_jawab) +
    10 * (p_score_etika + p_score_kerjasama + p_score_sop + p_score_khusus_2 + p_score_khusus_3) +
    20 * p_score_khusus_1) / 100.0, 2);
  final_score := round(average * 20, 2);
  IF (2 >= ANY(scores) OR p_recommendation IN ('Perlu Pembinaan','Sangat Baik')
      OR average >= 4.80 OR candidate) AND length(note) < 5 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Catatan wajib diisi minimal 5 karakter.');
  END IF;

  -- FOR UPDATE pada link menserialisasi penghitungan dan upsert per link.
  SELECT count(*) INTO candidate_count FROM public.os_quick_eval_entries
    WHERE link_id = q.id AND is_top_candidate AND employee_id <> p_employee_id;
  IF candidate AND candidate_count >= 3 THEN
    RETURN jsonb_build_object('ok', false, 'top_candidate_count', candidate_count,
      'error', 'Kuota 3 Kandidat Terbaik sudah penuh. Hapus tanda kandidat lain terlebih dahulu.');
  END IF;

  INSERT INTO public.os_quick_eval_entries (link_id, company_id, location_id, employee_id, evaluator_name,
    evaluator_role, score_disiplin, score_kualitas, score_tanggung_jawab, score_sikap, score_kerjasama,
    score_etika, score_sop, score_khusus_1, score_khusus_2, score_khusus_3, role_category,
    avg_score, weighted_score, is_top_candidate, indicator_details, recommendation, notes)
  VALUES (q.id, q.company_id, loc, p_employee_id, author, job, p_score_disiplin, p_score_khusus_1,
    p_score_tanggung_jawab, p_score_etika, p_score_kerjasama, p_score_etika, p_score_sop,
    p_score_khusus_1, p_score_khusus_2, p_score_khusus_3, category, average, final_score, candidate,
    jsonb_build_object('category', category, 'scores', scores, 'weights', ARRAY[15,15,10,10,10,20,10,10]),
    p_recommendation, nullif(note, ''))
  ON CONFLICT (link_id, employee_id) DO UPDATE SET
    role_category = excluded.role_category, score_etika = excluded.score_etika, score_sop = excluded.score_sop,
    score_khusus_1 = excluded.score_khusus_1, score_khusus_2 = excluded.score_khusus_2,
    score_khusus_3 = excluded.score_khusus_3, weighted_score = excluded.weighted_score,
    is_top_candidate = excluded.is_top_candidate, indicator_details = excluded.indicator_details,
    location_id = excluded.location_id, evaluator_name = excluded.evaluator_name,
    evaluator_role = excluded.evaluator_role, score_disiplin = excluded.score_disiplin,
    score_kualitas = excluded.score_kualitas, score_tanggung_jawab = excluded.score_tanggung_jawab,
    score_sikap = excluded.score_sikap, score_kerjasama = excluded.score_kerjasama,
    avg_score = excluded.avg_score, recommendation = excluded.recommendation,
    notes = excluded.notes, updated_at = now();
  RETURN jsonb_build_object('ok', true, 'avg_score', average, 'weighted_score', final_score,
    'role_category', category, 'top_candidate_count', candidate_count + candidate::integer);
END;
$$;

REVOKE ALL ON FUNCTION public.os_quick_eval_get_context(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.os_quick_eval_submit_entry(text,uuid,text,text,integer,integer,integer,integer,integer,integer,integer,integer,text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_quick_eval_get_context(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.os_quick_eval_submit_entry(text,uuid,text,text,integer,integer,integer,integer,integer,integer,integer,integer,text,text,boolean) TO anon, authenticated;

COMMIT;
NOTIFY pgrst, 'reload schema';
