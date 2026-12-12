-- =============================================================================
-- REVISI V2.1 — CAKUPAN LOKASI PERIODE PENILAIAN (HRIS PAMUJA)
-- File: sql/os_evaluation_v2_1_scope.sql
-- Aman dijalankan di atas V2 (non-destruktif, idempotent, tanpa DROP TABLE)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TAMBAH KOLOM CAKUPAN LOKASI PADA os_eval_periods
--    NULL atau array kosong '{}' = berlaku untuk SEMUA LOKASI perusahaan
-- -----------------------------------------------------------------------------
ALTER TABLE public.os_eval_periods
  ADD COLUMN IF NOT EXISTS target_location_ids uuid[] DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_os_eval_periods_target_locs
  ON public.os_eval_periods USING GIN (target_location_ids);

-- Helper internal: cek apakah p_location_id masuk dalam cakupan periode
CREATE OR REPLACE FUNCTION public.os_period_includes_location(
  p_target_location_ids uuid[],
  p_location_id uuid
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT
    p_target_location_ids IS NULL
    OR coalesce(array_length(p_target_location_ids, 1), 0) = 0
    OR (p_location_id IS NOT NULL AND p_location_id = ANY(p_target_location_ids));
$$;

REVOKE ALL ON FUNCTION public.os_period_includes_location(uuid[], uuid) FROM PUBLIC;

-- -----------------------------------------------------------------------------
-- 2. PERBARUI RPC KORLAP: os_korlap_get_tasks & os_korlap_submit_eval
--    Filter periode & pending_count sesuai target_location_ids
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
  v_periods jsonb;
  v_members jsonb;
  v_evals jsonb;
  v_pending_count integer := 0;
BEGIN
  IF v_nik = '' OR v_pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Kredensial tidak lengkap.');
  END IF;

  v_cid := public.os_resolve_company_id(p_company_slug, p_domain);

  SELECT e.id, e.company_id, e.nama_lengkap, e.is_korlap, e.status_kerja, e.location_id
  INTO v_emp
  FROM public.hris_employees e
  WHERE e.company_id = v_cid
    AND (e.nik_ktp = v_nik OR e.nik_karyawan = v_nik)
    AND (e.pin = v_pin OR e.pin_code = v_pin)
    AND e.status_kerja = 'AKTIF'
  LIMIT 1;

  IF v_emp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi karyawan tidak valid.');
  END IF;

  IF NOT coalesce(v_emp.is_korlap, false) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'is_korlap', false,
      'pending_count', 0
    );
  END IF;

  -- Periode open yang mencakup lokasi Korlap atau minimal 1 anggota binaan aktifnya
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
    ) ORDER BY p.cut_off_date ASC, p.start_date DESC
  ), '[]'::jsonb)
  INTO v_periods
  FROM public.os_eval_periods p
  WHERE p.company_id = v_emp.company_id
    AND p.status = 'open'
    AND (
      public.os_period_includes_location(p.target_location_ids, v_emp.location_id)
      OR EXISTS (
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
      )
    );

  -- Anggota aktif binaan Korlap ini (bukan diri sendiri), sertakan location_id untuk filter per periode
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', m.id,
      'nama_lengkap', m.nama_lengkap,
      'jabatan', coalesce(m.jabatan, ''),
      'kategori', coalesce(m.kategori, 'OS'),
      'location_id', m.location_id,
      'location_name', coalesce(l.nama_lokasi, '-')
    ) ORDER BY m.nama_lengkap ASC
  ), '[]'::jsonb)
  INTO v_members
  FROM public.os_korlap_members km
  JOIN public.hris_employees m
    ON m.id = km.member_id
   AND m.company_id = km.company_id
  LEFT JOIN public.hris_locations l
    ON l.id = m.location_id AND l.company_id = m.company_id
  WHERE km.company_id = v_emp.company_id
    AND km.korlap_id = v_emp.id
    AND km.member_id <> v_emp.id
    AND m.status_kerja = 'AKTIF';

  -- Hanya penilaian milik Korlap ini sendiri (TIDAK pernah membocorkan feedback OS_TO_KORLAP / penilai lain)
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', ev.id,
      'period_id', ev.period_id,
      'employee_id', ev.employee_id,
      'scores', ev.scores,
      'avg_score', ev.avg_score,
      'notes', coalesce(ev.notes, ''),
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

  -- Hitung pending_count hanya untuk anggota yang lokasinya masuk cakupan periode open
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

CREATE OR REPLACE FUNCTION public.os_korlap_submit_eval(
  p_nik text,
  p_pin text,
  p_period_id uuid,
  p_employee_id uuid,
  p_scores jsonb,
  p_notes text,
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
  v_period record;
  v_member record;
  v_criteria jsonb;
  v_val record;
  v_notes text := trim(coalesce(p_notes, ''));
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
    scores, criteria_snapshot, avg_score, notes, submitted_at, is_late, updated_at
  )
  VALUES (
    v_emp.company_id, v_period.id, p_employee_id,
    'KORLAP', v_emp.id, v_emp.nama_lengkap,
    v_val.clean_scores, v_criteria, v_val.avg_score,
    nullif(v_notes, ''), now(), v_is_late, now()
  )
  ON CONFLICT (period_id, employee_id, evaluator_employee_id)
  WHERE evaluator_type = 'KORLAP'
  DO UPDATE SET
    scores = EXCLUDED.scores,
    criteria_snapshot = EXCLUDED.criteria_snapshot,
    avg_score = EXCLUDED.avg_score,
    notes = EXCLUDED.notes,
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

REVOKE ALL ON FUNCTION public.os_korlap_submit_eval(text, text, uuid, uuid, jsonb, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_korlap_submit_eval(text, text, uuid, uuid, jsonb, text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. PERBARUI RPC ANGGOTA -> KORLAP: os_member_get_korlap_tasks & submit
--    Filter periode & pending_count sesuai target_location_ids
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_member_get_korlap_tasks(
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
  v_korlaps jsonb;
  v_periods jsonb;
  v_evals jsonb;
  v_pending_count integer := 0;
BEGIN
  IF v_nik = '' OR v_pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Kredensial tidak lengkap.');
  END IF;

  v_cid := public.os_resolve_company_id(p_company_slug, p_domain);

  SELECT e.id, e.company_id, e.nama_lengkap, e.status_kerja, e.location_id
  INTO v_emp
  FROM public.hris_employees e
  WHERE e.company_id = v_cid
    AND (e.nik_ktp = v_nik OR e.nik_karyawan = v_nik)
    AND (e.pin = v_pin OR e.pin_code = v_pin)
    AND e.status_kerja = 'AKTIF'
  LIMIT 1;

  IF v_emp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi karyawan tidak valid.');
  END IF;

  -- Daftar Korlap aktif yang menaungi karyawan ini (tidak termasuk dirinya sendiri)
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', k.id,
      'nama_lengkap', k.nama_lengkap,
      'jabatan', coalesce(k.jabatan, 'Koordinator Lapangan'),
      'location_id', k.location_id,
      'location_name', coalesce(l.nama_lokasi, '-')
    ) ORDER BY k.nama_lengkap ASC
  ), '[]'::jsonb)
  INTO v_korlaps
  FROM public.os_korlap_members km
  JOIN public.hris_employees k
    ON k.id = km.korlap_id
   AND k.company_id = km.company_id
   AND k.status_kerja = 'AKTIF'
   AND coalesce(k.is_korlap, false) = true
  LEFT JOIN public.hris_locations l
    ON l.id = k.location_id AND l.company_id = k.company_id
  WHERE km.company_id = v_emp.company_id
    AND km.member_id = v_emp.id
    AND km.korlap_id <> v_emp.id;

  IF jsonb_array_length(v_korlaps) = 0 THEN
    RETURN jsonb_build_object(
      'ok', true,
      'employee_id', v_emp.id,
      'has_korlap', false,
      'korlaps', '[]'::jsonb,
      'periods', '[]'::jsonb,
      'evaluations', '[]'::jsonb,
      'pending_count', 0
    );
  END IF;

  -- Daftar periode open yang mencakup lokasi anggota ini atau lokasi Korlap-nya
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.id,
      'nama_periode', p.nama_periode,
      'frequency', p.frequency,
      'start_date', p.start_date,
      'end_date', p.end_date,
      'cut_off_date', p.cut_off_date,
      'target_location_ids', p.target_location_ids,
      'criteria', public.os_get_effective_criteria(v_emp.company_id, p.id, 'os_to_korlap')
    ) ORDER BY p.cut_off_date ASC, p.start_date DESC
  ), '[]'::jsonb)
  INTO v_periods
  FROM public.os_eval_periods p
  WHERE p.company_id = v_emp.company_id
    AND p.status = 'open'
    AND EXISTS (
      SELECT 1
      FROM public.os_korlap_members km
      JOIN public.hris_employees k
        ON k.id = km.korlap_id
       AND k.company_id = km.company_id
       AND k.status_kerja = 'AKTIF'
       AND coalesce(k.is_korlap, false) = true
      WHERE km.company_id = v_emp.company_id
        AND km.member_id = v_emp.id
        AND km.korlap_id <> v_emp.id
        AND (
          public.os_period_includes_location(p.target_location_ids, v_emp.location_id)
          OR public.os_period_includes_location(p.target_location_ids, k.location_id)
        )
    );

  -- Penilaian milik anggota ini sendiri terhadap Korlap-nya pada periode open
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', ev.id,
      'period_id', ev.period_id,
      'korlap_id', ev.employee_id,
      'scores', ev.scores,
      'avg_score', ev.avg_score,
      'notes', coalesce(ev.notes, ''),
      'submitted_at', ev.submitted_at
    )
  ), '[]'::jsonb)
  INTO v_evals
  FROM public.os_evaluations ev
  JOIN public.os_eval_periods p
    ON p.id = ev.period_id AND p.company_id = ev.company_id
   AND p.status = 'open'
  JOIN public.hris_employees target ON target.id = ev.employee_id AND target.company_id = ev.company_id
  WHERE ev.company_id = v_emp.company_id
    AND (public.os_period_includes_location(p.target_location_ids, v_emp.location_id)
      OR public.os_period_includes_location(p.target_location_ids, target.location_id))
    AND ev.evaluator_type = 'OS_TO_KORLAP'
    AND ev.evaluator_employee_id = v_emp.id;

  -- Hitung pending_count hanya untuk periode open yang mencakup lokasi anggota/Korlap terkait
  SELECT COUNT(*)
  INTO v_pending_count
  FROM public.os_eval_periods p
  CROSS JOIN public.os_korlap_members km
  JOIN public.hris_employees k
    ON k.id = km.korlap_id
   AND k.company_id = km.company_id
   AND k.status_kerja = 'AKTIF'
   AND coalesce(k.is_korlap, false) = true
  WHERE p.company_id = v_emp.company_id
    AND p.status = 'open'
    AND km.company_id = v_emp.company_id
    AND km.member_id = v_emp.id
    AND km.korlap_id <> v_emp.id
    AND (
      public.os_period_includes_location(p.target_location_ids, v_emp.location_id)
      OR public.os_period_includes_location(p.target_location_ids, k.location_id)
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.os_evaluations ev
      WHERE ev.period_id = p.id AND ev.company_id = p.company_id
        AND ev.employee_id = km.korlap_id
        AND ev.evaluator_type = 'OS_TO_KORLAP'
        AND ev.evaluator_employee_id = v_emp.id
    );

  RETURN jsonb_build_object(
    'ok', true,
    'employee_id', v_emp.id,
    'employee_location_id', v_emp.location_id,
    'has_korlap', true,
    'korlaps', v_korlaps,
    'periods', v_periods,
    'evaluations', v_evals,
    'pending_count', v_pending_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_member_get_korlap_tasks(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_member_get_korlap_tasks(text, text, text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.os_member_submit_korlap_eval(
  p_nik text,
  p_pin text,
  p_period_id uuid,
  p_korlap_id uuid,
  p_scores jsonb,
  p_notes text,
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
  v_period record;
  v_korlap record;
  v_criteria jsonb;
  v_val record;
  v_notes text := trim(coalesce(p_notes, ''));
  v_is_late boolean;
  v_eval_id uuid;
BEGIN
  IF v_nik = '' OR v_pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Kredensial tidak lengkap.');
  END IF;

  v_cid := public.os_resolve_company_id(p_company_slug, p_domain);

  SELECT e.id, e.company_id, e.nama_lengkap, e.status_kerja, e.location_id
  INTO v_emp
  FROM public.hris_employees e
  WHERE e.company_id = v_cid
    AND (e.nik_ktp = v_nik OR e.nik_karyawan = v_nik)
    AND (e.pin = v_pin OR e.pin_code = v_pin)
    AND e.status_kerja = 'AKTIF'
  LIMIT 1;

  IF v_emp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi karyawan tidak valid.');
  END IF;

  IF p_korlap_id IS NULL OR p_korlap_id = v_emp.id THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Tidak diperbolehkan menilai diri sendiri.');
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
    RETURN jsonb_build_object('ok', false, 'message', 'Periode penilaian sudah ditutup / difinalisasi.');
  END IF;

  SELECT k.id, k.location_id
  INTO v_korlap
  FROM public.os_korlap_members km
  JOIN public.hris_employees k ON k.id = km.korlap_id AND k.company_id = km.company_id
  WHERE km.company_id = v_emp.company_id
    AND km.member_id = v_emp.id
    AND km.korlap_id = p_korlap_id
    AND k.status_kerja = 'AKTIF'
    AND coalesce(k.is_korlap, false) = true
  LIMIT 1;

  IF v_korlap.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Anda hanya dapat memberi masukan kepada Korlap yang menaungi Anda.');
  END IF;

  IF NOT (
    public.os_period_includes_location(v_period.target_location_ids, v_emp.location_id)
    OR public.os_period_includes_location(v_period.target_location_ids, v_korlap.location_id)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Lokasi Anda/Korlap tidak termasuk dalam cakupan lokasi periode penilaian ini.');
  END IF;

  v_criteria := public.os_get_effective_criteria(v_emp.company_id, v_period.id, 'os_to_korlap');
  SELECT * INTO v_val FROM public.os_validate_dynamic_scores(v_criteria, p_scores, v_notes);
  IF NOT v_val.ok THEN
    RETURN jsonb_build_object('ok', false, 'message', v_val.err_message);
  END IF;

  v_is_late := ((now() AT TIME ZONE 'Asia/Jakarta')::date > v_period.cut_off_date);

  -- Simpan evaluator_name sebagai 'Anggota (Anonim)' untuk menjaga kerahasiaan identitas
  INSERT INTO public.os_evaluations (
    company_id, period_id, employee_id,
    evaluator_type, evaluator_employee_id, evaluator_name,
    scores, criteria_snapshot, avg_score, notes, submitted_at, is_late, updated_at
  )
  VALUES (
    v_emp.company_id, v_period.id, p_korlap_id,
    'OS_TO_KORLAP', v_emp.id, 'Anggota (Anonim)',
    v_val.clean_scores, v_criteria, v_val.avg_score,
    nullif(v_notes, ''), now(), v_is_late, now()
  )
  ON CONFLICT (period_id, employee_id, evaluator_employee_id)
  WHERE evaluator_type = 'OS_TO_KORLAP'
  DO UPDATE SET
    scores = EXCLUDED.scores,
    criteria_snapshot = EXCLUDED.criteria_snapshot,
    avg_score = EXCLUDED.avg_score,
    notes = EXCLUDED.notes,
    submitted_at = now(),
    is_late = EXCLUDED.is_late,
    updated_at = now()
  RETURNING id INTO v_eval_id;

  RETURN jsonb_build_object(
    'ok', true,
    'evaluation_id', v_eval_id,
    'avg_score', v_val.avg_score
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_member_submit_korlap_eval(text, text, uuid, uuid, jsonb, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_member_submit_korlap_eval(text, text, uuid, uuid, jsonb, text, text, text) TO anon, authenticated;
