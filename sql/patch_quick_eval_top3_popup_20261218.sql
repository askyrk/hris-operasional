BEGIN;

ALTER TABLE public.os_quick_eval_entries
  ADD COLUMN IF NOT EXISTS top_candidate_reason text;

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
        a.weighted_score, a.is_top_candidate, a.top_candidate_reason, a.indicator_details,
        a.recommendation, a.notes, a.submitted_at, a.updated_at
      FROM public.os_quick_eval_entries a JOIN employees e ON e.id = a.employee_id
      WHERE a.link_id = q.id AND a.company_id = q.company_id AND a.location_id = ANY(q.location_ids)
    )
    SELECT jsonb_build_object('ok', true, 'title', q.title, 'period_label', q.period_label, 'expires_at', q.expires_at,
      'evaluator_name', q.evaluator_name, 'evaluator_role', q.evaluator_role,
      'max_top_candidates', 3, 'top_candidate_count', (SELECT count(*) FROM entries WHERE is_top_candidate),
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
  -- Parameter p_is_top_candidate dipertahankan untuk klien lama. Hanya RPC pilihan akhir yang mengubah kandidat.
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
  IF (2 >= ANY(scores) OR p_recommendation IN ('Perlu Pembinaan','Sangat Baik')) AND length(note) < 5 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Catatan wajib diisi minimal 5 karakter.');
  END IF;

  INSERT INTO public.os_quick_eval_entries (link_id, company_id, location_id, employee_id, evaluator_name,
    evaluator_role, score_disiplin, score_kualitas, score_tanggung_jawab, score_sikap, score_kerjasama,
    score_etika, score_sop, score_khusus_1, score_khusus_2, score_khusus_3, role_category,
    avg_score, weighted_score, indicator_details, recommendation, notes)
  VALUES (q.id, q.company_id, loc, p_employee_id, author, job, p_score_disiplin, p_score_khusus_1,
    p_score_tanggung_jawab, p_score_etika, p_score_kerjasama, p_score_etika, p_score_sop,
    p_score_khusus_1, p_score_khusus_2, p_score_khusus_3, category, average, final_score,
    jsonb_build_object('category', category, 'scores', scores, 'weights', ARRAY[15,15,10,10,10,20,10,10]),
    p_recommendation, nullif(note, ''))
  ON CONFLICT (link_id, employee_id) DO UPDATE SET
    role_category = excluded.role_category, score_etika = excluded.score_etika, score_sop = excluded.score_sop,
    score_khusus_1 = excluded.score_khusus_1, score_khusus_2 = excluded.score_khusus_2,
    score_khusus_3 = excluded.score_khusus_3, weighted_score = excluded.weighted_score,
    indicator_details = excluded.indicator_details,
    location_id = excluded.location_id, evaluator_name = excluded.evaluator_name,
    evaluator_role = excluded.evaluator_role, score_disiplin = excluded.score_disiplin,
    score_kualitas = excluded.score_kualitas, score_tanggung_jawab = excluded.score_tanggung_jawab,
    score_sikap = excluded.score_sikap, score_kerjasama = excluded.score_kerjasama,
    avg_score = excluded.avg_score, recommendation = excluded.recommendation,
    notes = excluded.notes, updated_at = now();
  RETURN jsonb_build_object('ok', true, 'avg_score', average, 'weighted_score', final_score,
    'role_category', category);
END;
$$;

CREATE OR REPLACE FUNCTION public.os_quick_eval_set_top_candidates(p_token text, p_candidates jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  q public.os_quick_eval_links%ROWTYPE;
  item jsonb;
  employee uuid;
  reason text;
  ids uuid[] := '{}';
  reasons text[] := '{}';
  evaluated uuid[];
  total integer;
BEGIN
  SELECT * INTO q FROM public.os_quick_eval_links
  WHERE token = nullif(trim(p_token), '') AND is_active AND (expires_at IS NULL OR expires_at > now())
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Link tidak valid, nonaktif, atau kedaluwarsa.');
  END IF;
  IF jsonb_typeof(p_candidates) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Daftar kandidat tidak valid.');
  END IF;
  IF jsonb_array_length(p_candidates) NOT BETWEEN 1 AND 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Pilih 1 sampai 3 karyawan.');
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_candidates) LOOP
    BEGIN
      employee := (item->>'employee_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RETURN jsonb_build_object('ok', false, 'error', 'ID karyawan tidak valid.');
    END;
    IF employee IS NULL OR employee = ANY(ids) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Karyawan tidak valid atau dipilih lebih dari sekali.');
    END IF;
    reason := regexp_replace(item->>'reason', '^[[:space:]]+|[[:space:]]+$', '', 'g');
    IF jsonb_typeof(item->'reason') IS DISTINCT FROM 'string' OR length(reason) < 5 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Alasan setiap kandidat wajib minimal 5 karakter.');
    END IF;
    ids := array_append(ids, employee);
    reasons := array_append(reasons, reason);
  END LOOP;

  -- Gunakan cakupan aktif yang sama dengan get_context, termasuk untuk link per Korlap.
  SELECT count(*), array_agg(a.employee_id) FILTER (WHERE a.employee_id IS NOT NULL)
    INTO total, evaluated
  FROM public.hris_employees e
  JOIN public.hris_locations l ON l.id = e.location_id AND l.company_id = e.company_id
  LEFT JOIN public.os_quick_eval_entries a ON a.link_id = q.id AND a.company_id = q.company_id
    AND a.employee_id = e.id AND a.location_id = ANY(q.location_ids)
  WHERE e.company_id = q.company_id AND e.status_kerja = 'AKTIF' AND e.location_id = ANY(q.location_ids)
    AND (coalesce(cardinality(q.employee_ids), 0) = 0 OR e.id = ANY(q.employee_ids));
  IF total = 0 OR cardinality(evaluated) IS DISTINCT FROM total OR NOT (ids <@ evaluated) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Periksa anggota dan pastikan semua karyawan sudah dinilai.');
  END IF;

  UPDATE public.os_quick_eval_entries SET is_top_candidate = false, top_candidate_reason = NULL
  WHERE link_id = q.id AND (is_top_candidate OR top_candidate_reason IS NOT NULL);
  UPDATE public.os_quick_eval_entries a SET is_top_candidate = true, top_candidate_reason = c.explanation
  FROM unnest(ids, reasons) AS c(id, explanation)
  WHERE a.link_id = q.id AND a.employee_id = c.id;
  RETURN jsonb_build_object('ok', true, 'top_candidate_count', cardinality(ids));
END;
$$;

REVOKE ALL ON FUNCTION public.os_quick_eval_set_top_candidates(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_quick_eval_set_top_candidates(text,jsonb) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.os_quick_eval_get_context(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.os_quick_eval_submit_entry(text,uuid,text,text,integer,integer,integer,integer,integer,integer,integer,integer,text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_quick_eval_get_context(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.os_quick_eval_submit_entry(text,uuid,text,text,integer,integer,integer,integer,integer,integer,integer,integer,text,text,boolean) TO anon, authenticated;

COMMIT;
NOTIFY pgrst, 'reload schema';
