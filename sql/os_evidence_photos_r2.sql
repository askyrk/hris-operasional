-- =============================================================================
-- HRIS PAMUJA (VEROPSA) — BUKTI FOTO OPSIONAL (CLOUDFLARE R2)
-- File: sql/os_evidence_photos_r2.sql
-- Non-destruktif & idempotent (aman dijalankan berulang kali di Supabase SQL Editor)
--
-- Cakupan:
--   1. Tambah kolom opsional `photo_url text` pada:
--        - public.os_incidents
--        - public.os_evaluations
--        - public.os_public_feedback
--   2. Perbarui RPC:
--        - public.os_public_get_location      -> sertakan company.slug
--        - public.os_pejabat_get_form         -> sertakan company.slug & storage_provider
--        - public.os_korlap_get_tasks         -> sertakan photo_url pada evaluations
--        - public.os_korlap_submit_eval       -> terima p_photo_url text DEFAULT NULL
--        - public.os_pejabat_submit_eval      -> baca photo_url dari item JSONB
--        - public.os_public_submit_feedback   -> terima p_photo_url text DEFAULT NULL
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. KOLOM OPSIONAL photo_url (NON-DESTRUKTIF)
-- -----------------------------------------------------------------------------
ALTER TABLE public.os_incidents
  ADD COLUMN IF NOT EXISTS photo_url text;

ALTER TABLE public.os_evaluations
  ADD COLUMN IF NOT EXISTS photo_url text;

ALTER TABLE public.os_public_feedback
  ADD COLUMN IF NOT EXISTS photo_url text;

-- Helper sanitasi URL foto (hanya izinkan path R2 '/api/photo?...' atau 'https://...')
CREATE OR REPLACE FUNCTION public.os_sanitize_photo_url(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_clean text := left(trim(coalesce(p_raw, '')), 500);
BEGIN
  IF v_clean = '' THEN
    RETURN NULL;
  END IF;
  IF v_clean LIKE '/api/photo?%' OR v_clean ~* '^https://[^\s]+$' THEN
    RETURN v_clean;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.os_sanitize_photo_url(text) FROM PUBLIC;

-- -----------------------------------------------------------------------------
-- 2. RPC PUBLIK: os_public_get_location (sertakan company.slug untuk key R2)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_public_get_location(
  p_location_code text,
  p_company_slug text DEFAULT NULL,
  p_domain text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cid uuid;
  v_code text := trim(coalesce(p_location_code, ''));
  v_is_uuid boolean := false;
  v_loc record;
  v_comp record;
BEGIN
  IF v_code = '' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Kode lokasi tidak ditemukan pada tautan QR.');
  END IF;

  v_cid := public.os_resolve_company_id(p_company_slug, p_domain);
  v_is_uuid := (v_code ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

  IF v_is_uuid THEN
    SELECT l.id, l.company_id, l.kode_lokasi, l.nama_lokasi, l.kota
    INTO v_loc
    FROM public.hris_locations l
    WHERE l.company_id = v_cid
      AND l.id = v_code::uuid
    LIMIT 1;
  ELSE
    SELECT l.id, l.company_id, l.kode_lokasi, l.nama_lokasi, l.kota
    INTO v_loc
    FROM public.hris_locations l
    WHERE l.company_id = v_cid
      AND upper(trim(coalesce(l.kode_lokasi, ''))) = upper(v_code)
    LIMIT 1;
  END IF;

  IF v_loc.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Lokasi layanan tidak ditemukan atau tautan QR tidak valid.');
  END IF;

  SELECT c.id, c.slug, c.branding
  INTO v_comp
  FROM public.companies c
  WHERE c.id = v_loc.company_id
  LIMIT 1;

  RETURN jsonb_build_object(
    'ok', true,
    'company', jsonb_build_object(
      'slug', coalesce(v_comp.slug, ''),
      'company_name', coalesce(v_comp.branding ->> 'company_name', 'Layanan Operasional'),
      'logo_url', coalesce(v_comp.branding ->> 'logo_url', ''),
      'primary_color', coalesce(v_comp.branding ->> 'primary_color', '#1D5BD6')
    ),
    'location', jsonb_build_object(
      'id', v_loc.id,
      'kode_lokasi', coalesce(v_loc.kode_lokasi, ''),
      'nama_lokasi', coalesce(v_loc.nama_lokasi, '-'),
      'kota', coalesce(v_loc.kota, '')
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_public_get_location(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_public_get_location(text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. RPC PUBLIK: os_public_submit_feedback (+ p_photo_url opsional)
--    Drop overload lama 9-arg agar panggilan tanpa p_photo_url tidak ambigu.
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.os_public_submit_feedback(text, text, smallint, text, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.os_public_submit_feedback(
  p_location_code text,
  p_service_area text,
  p_rating smallint,
  p_comment text,
  p_employee_name_hint text DEFAULT NULL,
  p_reporter_name text DEFAULT NULL,
  p_reporter_contact text DEFAULT NULL,
  p_company_slug text DEFAULT NULL,
  p_domain text DEFAULT NULL,
  p_photo_url text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cid uuid;
  v_code text := trim(coalesce(p_location_code, ''));
  v_is_uuid boolean := false;
  v_loc record;
  v_area text := trim(coalesce(p_service_area, ''));
  v_comment text := trim(coalesce(p_comment, ''));
  v_emp_hint text := left(trim(coalesce(p_employee_name_hint, '')), 120);
  v_rep_name text := left(trim(coalesce(p_reporter_name, '')), 120);
  v_rep_contact text := left(trim(coalesce(p_reporter_contact, '')), 40);
  v_photo_url text := public.os_sanitize_photo_url(p_photo_url);
  v_id uuid;
BEGIN
  IF v_code = '' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Kode lokasi tidak ditemukan.');
  END IF;

  IF length(v_area) < 2 OR length(v_area) > 60 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Silakan pilih area layanan yang valid.');
  END IF;

  IF p_rating IS NULL OR p_rating < 1 OR p_rating > 5 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Silakan pilih tingkat kepuasan 1 sampai 5.');
  END IF;

  IF p_rating IN (1, 2) AND length(v_comment) < 5 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Untuk penilaian kurang puas, mohon jelaskan keluhan Anda minimal 5 karakter.');
  END IF;

  IF length(v_comment) > 1500 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Komentar terlalu panjang (maksimal 1.500 karakter).');
  END IF;

  v_cid := public.os_resolve_company_id(p_company_slug, p_domain);
  v_is_uuid := (v_code ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

  IF v_is_uuid THEN
    SELECT l.id, l.company_id
    INTO v_loc
    FROM public.hris_locations l
    WHERE l.company_id = v_cid
      AND l.id = v_code::uuid
    LIMIT 1;
  ELSE
    SELECT l.id, l.company_id
    INTO v_loc
    FROM public.hris_locations l
    WHERE l.company_id = v_cid
      AND upper(trim(coalesce(l.kode_lokasi, ''))) = upper(v_code)
    LIMIT 1;
  END IF;

  IF v_loc.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Lokasi layanan tidak ditemukan atau tautan QR tidak valid.');
  END IF;

  INSERT INTO public.os_public_feedback (
    company_id,
    location_id,
    service_area,
    rating,
    employee_name_hint,
    comment,
    reporter_name,
    reporter_contact,
    photo_url,
    status
  )
  VALUES (
    v_loc.company_id,
    v_loc.id,
    v_area,
    p_rating,
    nullif(v_emp_hint, ''),
    v_comment,
    nullif(v_rep_name, ''),
    nullif(v_rep_contact, ''),
    v_photo_url,
    'BARU'
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_id,
    'message', 'Terima kasih atas masukan Anda.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_public_submit_feedback(text, text, smallint, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_public_submit_feedback(text, text, smallint, text, text, text, text, text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. RPC KORLAP: os_korlap_get_tasks (sertakan photo_url pada evaluations)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_korlap_get_tasks(
  p_nik text,
  p_pin text,
  p_company_slug text DEFAULT NULL,
  p_domain text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cid uuid;
  v_nik text := trim(coalesce(p_nik, ''));
  v_pin text := trim(coalesce(p_pin, ''));
  v_emp record;
  v_periods jsonb := '[]'::jsonb;
  v_members jsonb := '[]'::jsonb;
  v_evals jsonb := '[]'::jsonb;
  v_pending_count integer := 0;
BEGIN
  IF v_nik = '' OR v_pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Kredensial tidak lengkap.');
  END IF;

  v_cid := public.os_resolve_company_id(p_company_slug, p_domain);

  SELECT e.id, e.company_id, e.nama_lengkap, e.is_korlap, e.status_kerja
  INTO v_emp
  FROM public.hris_employees e
  WHERE e.company_id = v_cid
    AND (e.nik_ktp = v_nik OR e.nik_karyawan = v_nik)
    AND (e.pin = v_pin OR e.pin_code = v_pin)
    AND e.status_kerja = 'AKTIF'
  LIMIT 1;

  IF v_emp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Karyawan tidak ditemukan atau tidak aktif.');
  END IF;

  IF NOT coalesce(v_emp.is_korlap, false) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'is_korlap', false,
      'periods', '[]'::jsonb,
      'members', '[]'::jsonb,
      'evaluations', '[]'::jsonb,
      'pending_count', 0
    );
  END IF;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.id,
      'nama_periode', p.nama_periode,
      'frequency', p.frequency,
      'start_date', p.start_date,
      'end_date', p.end_date,
      'cut_off_date', p.cut_off_date,
      'status', p.status,
      'target_location_ids', p.target_location_ids,
      'criteria', public.os_get_effective_criteria(v_emp.company_id, p.id, 'korlap_to_os')
    ) ORDER BY p.start_date DESC
  ), '[]'::jsonb)
  INTO v_periods
  FROM public.os_eval_periods p
  WHERE p.company_id = v_emp.company_id
    AND p.status = 'open'
    AND EXISTS (
      SELECT 1
      FROM public.os_korlap_members km
      JOIN public.hris_employees m
        ON m.id = km.member_id
       AND m.company_id = km.company_id
       AND m.status_kerja = 'AKTIF'
      WHERE km.company_id = v_emp.company_id
        AND km.korlap_id = v_emp.id
        AND km.member_id <> v_emp.id
        AND public.os_period_includes_location(p.target_location_ids, m.location_id)
    );

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', m.id,
      'nama_lengkap', m.nama_lengkap,
      'nik_karyawan', coalesce(m.nik_karyawan, ''),
      'jabatan', coalesce(m.jabatan, ''),
      'location_id', m.location_id,
      'location_name', coalesce(l.nama_lokasi, '-')
    ) ORDER BY m.nama_lengkap ASC
  ), '[]'::jsonb)
  INTO v_members
  FROM public.os_korlap_members km
  JOIN public.hris_employees m ON m.id = km.member_id AND m.company_id = km.company_id
  LEFT JOIN public.hris_locations l ON l.id = m.location_id AND l.company_id = m.company_id
  WHERE km.company_id = v_emp.company_id
    AND km.korlap_id = v_emp.id
    AND km.member_id <> v_emp.id
    AND m.status_kerja = 'AKTIF';

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', ev.id,
      'period_id', ev.period_id,
      'employee_id', ev.employee_id,
      'scores', ev.scores,
      'avg_score', ev.avg_score,
      'notes', coalesce(ev.notes, ''),
      'photo_url', coalesce(ev.photo_url, ''),
      'submitted_at', ev.submitted_at,
      'is_late', ev.is_late
    )
  ), '[]'::jsonb)
  INTO v_evals
  FROM public.os_evaluations ev
  JOIN public.os_eval_periods p
    ON p.id = ev.period_id AND p.company_id = ev.company_id
   AND p.status = 'open'
  JOIN public.hris_employees target ON target.id = ev.employee_id AND target.company_id = ev.company_id
  WHERE ev.company_id = v_emp.company_id
    AND public.os_period_includes_location(p.target_location_ids, target.location_id)
    AND ev.evaluator_type = 'KORLAP'
    AND ev.evaluator_employee_id = v_emp.id;

  SELECT COUNT(*)
  INTO v_pending_count
  FROM public.os_eval_periods p
  CROSS JOIN public.os_korlap_members km
  JOIN public.hris_employees m
    ON m.id = km.member_id
   AND m.company_id = km.company_id
   AND m.status_kerja = 'AKTIF'
  WHERE p.company_id = v_emp.company_id
    AND p.status = 'open'
    AND public.os_period_includes_location(p.target_location_ids, m.location_id)
    AND km.company_id = v_emp.company_id
    AND km.korlap_id = v_emp.id
    AND km.member_id <> v_emp.id
    AND NOT EXISTS (
      SELECT 1
      FROM public.os_evaluations ev
      WHERE ev.period_id = p.id AND ev.company_id = p.company_id
        AND ev.employee_id = km.member_id
        AND ev.evaluator_type = 'KORLAP'
        AND ev.evaluator_employee_id = v_emp.id
    );

  RETURN jsonb_build_object(
    'ok', true,
    'is_korlap', true,
    'korlap_id', v_emp.id,
    'korlap_name', v_emp.nama_lengkap,
    'periods', v_periods,
    'members', v_members,
    'evaluations', v_evals,
    'pending_count', v_pending_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_korlap_get_tasks(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_korlap_get_tasks(text, text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 5. RPC KORLAP: os_korlap_submit_eval (+ p_photo_url opsional)
--    Drop overload lama 8-arg agar panggilan tanpa p_photo_url tidak ambigu.
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.os_korlap_submit_eval(text, text, uuid, uuid, jsonb, text, text, text);

CREATE OR REPLACE FUNCTION public.os_korlap_submit_eval(
  p_nik text,
  p_pin text,
  p_period_id uuid,
  p_employee_id uuid,
  p_scores jsonb,
  p_notes text,
  p_company_slug text DEFAULT NULL,
  p_domain text DEFAULT NULL,
  p_photo_url text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cid uuid;
  v_nik text := trim(coalesce(p_nik, ''));
  v_pin text := trim(coalesce(p_pin, ''));
  v_emp record;
  v_period record;
  v_member record;
  v_criteria jsonb;
  v_val record;
  v_notes text := trim(coalesce(p_notes, ''));
  v_photo_url text := public.os_sanitize_photo_url(p_photo_url);
  v_is_late boolean;
  v_eval_id uuid;
BEGIN
  IF v_nik = '' OR v_pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Kredensial tidak lengkap.');
  END IF;

  v_cid := public.os_resolve_company_id(p_company_slug, p_domain);

  SELECT e.id, e.company_id, e.nama_lengkap, e.is_korlap, e.status_kerja
  INTO v_emp
  FROM public.hris_employees e
  WHERE e.company_id = v_cid
    AND (e.nik_ktp = v_nik OR e.nik_karyawan = v_nik)
    AND (e.pin = v_pin OR e.pin_code = v_pin)
    AND e.status_kerja = 'AKTIF'
  LIMIT 1;

  IF v_emp.id IS NULL OR NOT coalesce(v_emp.is_korlap, false) THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses ditolak. Hanya Korlap aktif yang dapat menilai.');
  END IF;

  IF p_employee_id IS NULL OR p_employee_id = v_emp.id THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Korlap tidak diperbolehkan menilai diri sendiri.');
  END IF;

  SELECT *
  INTO v_period
  FROM public.os_eval_periods
  WHERE id = p_period_id
    AND company_id = v_emp.company_id
  LIMIT 1;

  IF v_period.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Periode penilaian tidak ditemukan.');
  END IF;

  IF v_period.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Periode ini sudah difinalisasi dan tidak dapat diubah.');
  END IF;

  SELECT m.id, m.location_id
  INTO v_member
  FROM public.os_korlap_members km
  JOIN public.hris_employees m ON m.id = km.member_id AND m.company_id = km.company_id
  WHERE km.company_id = v_emp.company_id
    AND km.korlap_id = v_emp.id
    AND km.member_id = p_employee_id
    AND m.status_kerja = 'AKTIF'
  LIMIT 1;

  IF v_member.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Karyawan ini tidak terdaftar sebagai anggota binaan Anda.');
  END IF;

  IF NOT public.os_period_includes_location(v_period.target_location_ids, v_member.location_id) THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Lokasi karyawan ini tidak termasuk dalam cakupan lokasi periode penilaian.');
  END IF;

  v_criteria := public.os_get_effective_criteria(v_emp.company_id, v_period.id, 'korlap_to_os');
  SELECT * INTO v_val FROM public.os_validate_dynamic_scores(v_criteria, p_scores, v_notes);
  IF NOT v_val.ok THEN
    RETURN jsonb_build_object('ok', false, 'message', v_val.err_message);
  END IF;

  v_is_late := ((now() AT TIME ZONE 'Asia/Jakarta')::date > v_period.cut_off_date);

  INSERT INTO public.os_evaluations (
    company_id, period_id, employee_id,
    evaluator_type, evaluator_employee_id, evaluator_name,
    scores, criteria_snapshot, avg_score, notes, photo_url, submitted_at, is_late, updated_at
  )
  VALUES (
    v_emp.company_id, v_period.id, p_employee_id,
    'KORLAP', v_emp.id, v_emp.nama_lengkap,
    v_val.clean_scores, v_criteria, v_val.avg_score,
    nullif(v_notes, ''), v_photo_url, now(), v_is_late, now()
  )
  ON CONFLICT (period_id, employee_id, evaluator_employee_id)
  WHERE evaluator_type = 'KORLAP'
  DO UPDATE SET
    scores = EXCLUDED.scores,
    criteria_snapshot = EXCLUDED.criteria_snapshot,
    avg_score = EXCLUDED.avg_score,
    notes = EXCLUDED.notes,
    photo_url = coalesce(EXCLUDED.photo_url, os_evaluations.photo_url),
    submitted_at = now(),
    is_late = EXCLUDED.is_late,
    updated_at = now()
  RETURNING id INTO v_eval_id;

  RETURN jsonb_build_object(
    'ok', true,
    'evaluation_id', v_eval_id,
    'avg_score', v_val.avg_score,
    'is_late', v_is_late
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_korlap_submit_eval(text, text, uuid, uuid, jsonb, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_korlap_submit_eval(text, text, uuid, uuid, jsonb, text, text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. RPC PEJABAT: os_pejabat_get_form & os_pejabat_submit_eval
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_pejabat_get_form(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_token text := trim(coalesce(p_token, ''));
  v_tok record;
  v_period record;
  v_loc record;
  v_comp record;
  v_criteria_os jsonb;
  v_criteria_korlap jsonb;
  v_emps jsonb := '[]'::jsonb;
BEGIN
  IF v_clean_token = '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID', 'message', 'Tautan penilaian tidak valid.');
  END IF;

  SELECT *
  INTO v_tok
  FROM public.os_eval_tokens
  WHERE token = v_clean_token
  LIMIT 1;

  IF v_tok.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID', 'message', 'Tautan penilaian tidak valid atau sudah dihapus.');
  END IF;

  IF v_tok.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'REVOKED', 'message', 'Tautan penilaian ini telah dinonaktifkan oleh HR.');
  END IF;

  IF v_tok.used_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'USED',
      'used_at', v_tok.used_at,
      'message', 'Terima kasih, penilaian untuk tautan ini sudah pernah dikirim dan otomatis ditutup.'
    );
  END IF;

  IF v_tok.expires_at IS NULL OR v_tok.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'EXPIRED', 'message', 'Masa berlaku tautan penilaian ini sudah berakhir. Silakan hubungi HR untuk tautan baru.');
  END IF;

  SELECT p.* INTO v_period FROM public.os_eval_periods p
  WHERE p.company_id = v_tok.company_id
    AND p.id = v_tok.period_id
    AND EXISTS (
      SELECT 1 FROM public.hris_locations l
      WHERE l.id = v_tok.location_id AND l.company_id = p.company_id
    )
    AND public.os_period_includes_location(p.target_location_ids, v_tok.location_id);
  IF v_period.id IS NULL OR v_period.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FINALIZED', 'message', 'Periode penilaian sudah ditutup / difinalisasi oleh HR.');
  END IF;

  SELECT * INTO v_loc FROM public.hris_locations WHERE id = v_tok.location_id AND company_id = v_tok.company_id;
  SELECT id, slug, branding, features, integrations INTO v_comp FROM public.companies WHERE id = v_tok.company_id;

  v_criteria_os := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_os');
  v_criteria_korlap := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_korlap');

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', e.id,
      'nama_lengkap', e.nama_lengkap,
      'jabatan', coalesce(e.jabatan, ''),
      'kategori', coalesce(e.kategori, 'OS'),
      'is_korlap', coalesce(e.is_korlap, false)
    ) ORDER BY e.is_korlap DESC, e.nama_lengkap ASC
  ), '[]'::jsonb)
  INTO v_emps
  FROM public.hris_employees e
  WHERE e.company_id = v_tok.company_id
    AND e.location_id = v_tok.location_id
    AND e.status_kerja = 'AKTIF'
    AND (e.kategori = 'OS' OR coalesce(e.is_korlap, false) = true);

  RETURN jsonb_build_object(
    'ok', true,
    'company', jsonb_build_object(
      'slug', coalesce(v_comp.slug, ''),
      'storage_provider', coalesce(v_comp.features->>'storage_provider', v_comp.integrations->>'storage_provider', 'cloudflare_r2'),
      'company_name', coalesce(v_comp.branding->>'company_name', 'Portal HRIS'),
      'logo_url', coalesce(v_comp.branding->>'logo_url', ''),
      'primary_color', coalesce(v_comp.branding->>'primary_color', '#1D5BD6')
    ),
    'period', jsonb_build_object(
      'id', v_period.id,
      'nama_periode', v_period.nama_periode,
      'frequency', v_period.frequency,
      'start_date', v_period.start_date,
      'end_date', v_period.end_date,
      'cut_off_date', v_period.cut_off_date
    ),
    'location', jsonb_build_object(
      'id', v_loc.id,
      'kode_lokasi', coalesce(v_loc.kode_lokasi, ''),
      'nama_lokasi', coalesce(v_loc.nama_lokasi, '-'),
      'kota', coalesce(v_loc.kota, '')
    ),
    'token_meta', jsonb_build_object(
      'pejabat_name', coalesce(v_tok.pejabat_name, ''),
      'pejabat_jabatan', coalesce(v_tok.pejabat_jabatan, ''),
      'expires_at', v_tok.expires_at
    ),
    'criteria_os', v_criteria_os,
    'criteria_korlap', v_criteria_korlap,
    'employees', v_emps
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_pejabat_get_form(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_pejabat_get_form(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.os_pejabat_submit_eval(
  p_token text,
  p_pejabat_name text,
  p_pejabat_jabatan text,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tok record;
  v_period record;
  v_clean_token text := trim(coalesce(p_token, ''));
  v_pname text := trim(coalesce(p_pejabat_name, ''));
  v_pjab text := trim(coalesce(p_pejabat_jabatan, ''));
  v_item jsonb;
  v_emp_id uuid;
  v_emp record;
  v_criteria_os jsonb;
  v_criteria_korlap jsonb;
  v_criteria_use jsonb;
  v_val record;
  v_notes text;
  v_photo_url text;
  v_is_late boolean;
  v_count integer := 0;
BEGIN
  IF v_clean_token = '' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Token tidak valid.');
  END IF;

  IF length(v_pname) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Nama Pejabat / Penanggung Jawab wajib diisi.');
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Belum ada data penilaian yang dikirim.');
  END IF;

  SELECT *
  INTO v_tok
  FROM public.os_eval_tokens
  WHERE token = v_clean_token
  FOR UPDATE;

  IF v_tok.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Tautan penilaian tidak ditemukan.');
  END IF;

  IF v_tok.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Tautan penilaian telah dinonaktifkan oleh HR.');
  END IF;

  IF v_tok.used_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Penilaian untuk tautan ini sudah pernah dikirim sebelumnya.');
  END IF;

  IF v_tok.expires_at IS NULL OR v_tok.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Masa berlaku tautan sudah berakhir.');
  END IF;

  SELECT p.* INTO v_period FROM public.os_eval_periods p
  WHERE p.company_id = v_tok.company_id
    AND p.id = v_tok.period_id
    AND EXISTS (
      SELECT 1 FROM public.hris_locations l
      WHERE l.id = v_tok.location_id AND l.company_id = p.company_id
    )
    AND public.os_period_includes_location(p.target_location_ids, v_tok.location_id);
  IF v_period.id IS NULL OR v_period.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Periode penilaian sudah difinalisasi oleh HR.');
  END IF;

  v_criteria_os := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_os');
  v_criteria_korlap := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_korlap');
  v_is_late := ((now() AT TIME ZONE 'Asia/Jakarta')::date > v_period.cut_off_date);

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    BEGIN
      v_emp_id := (v_item->>'employee_id')::uuid;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'ID personel tidak valid.';
    END;

    SELECT e.id, e.nama_lengkap, coalesce(e.is_korlap, false) AS is_korlap
    INTO v_emp
    FROM public.hris_employees e
    WHERE e.id = v_emp_id
      AND e.company_id = v_tok.company_id
      AND e.location_id = v_tok.location_id
      AND e.status_kerja = 'AKTIF'
      AND (e.kategori = 'OS' OR coalesce(e.is_korlap, false) = true)
    LIMIT 1;

    IF v_emp.id IS NULL THEN
      RAISE EXCEPTION 'Terdapat personel yang tidak terdaftar aktif di lokasi ini.';
    END IF;

    v_criteria_use := CASE WHEN v_emp.is_korlap THEN v_criteria_korlap ELSE v_criteria_os END;
    v_notes := trim(coalesce(v_item->>'notes', ''));
    v_photo_url := public.os_sanitize_photo_url(v_item->>'photo_url');

    SELECT * INTO v_val FROM public.os_validate_dynamic_scores(v_criteria_use, v_item->'scores', v_notes);
    IF NOT v_val.ok THEN
      RAISE EXCEPTION '% (Personel: %)', v_val.err_message, v_emp.nama_lengkap;
    END IF;

    INSERT INTO public.os_evaluations (
      company_id, period_id, employee_id,
      evaluator_type, evaluator_name, token_id,
      scores, criteria_snapshot, avg_score, notes, photo_url, submitted_at, is_late, updated_at
    )
    VALUES (
      v_tok.company_id, v_period.id, v_emp.id,
      'PEJABAT',
      CASE WHEN v_pjab <> '' THEN v_pname || ' (' || v_pjab || ')' ELSE v_pname END,
      v_tok.id,
      v_val.clean_scores, v_criteria_use, v_val.avg_score,
      nullif(v_notes, ''), v_photo_url, now(), v_is_late, now()
    )
    ON CONFLICT (period_id, employee_id)
    WHERE evaluator_type = 'PEJABAT'
    DO UPDATE SET
      evaluator_name = EXCLUDED.evaluator_name,
      token_id = EXCLUDED.token_id,
      scores = EXCLUDED.scores,
      criteria_snapshot = EXCLUDED.criteria_snapshot,
      avg_score = EXCLUDED.avg_score,
      notes = EXCLUDED.notes,
      photo_url = coalesce(EXCLUDED.photo_url, os_evaluations.photo_url),
      submitted_at = now(),
      is_late = EXCLUDED.is_late,
      updated_at = now();

    v_count := v_count + 1;
  END LOOP;

  UPDATE public.os_eval_tokens
  SET
    used_at = now(),
    pejabat_name = v_pname,
    pejabat_jabatan = nullif(v_pjab, '')
  WHERE id = v_tok.id AND company_id = v_tok.company_id AND location_id = v_tok.location_id;

  RETURN jsonb_build_object(
    'ok', true,
    'submitted_count', v_count,
    'used_at', now()
  );
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('ok', false, 'message', SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.os_pejabat_submit_eval(text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_pejabat_submit_eval(text, text, text, jsonb) TO anon, authenticated;
