-- Patch SQL HRIS Operasional · 12 Desember 2026
-- Sumber perubahan d40047620aee76a985ae557914cf776dda7798d6
--
-- Prasyarat: skema lengkap sebelum d400476 (cafba55), termasuk RBAC,
-- evaluasi V2.4, saran publik, bukti foto R2, Gelombang 2 dan monitoring.
-- Pastikan RLS sudah aktif pada public.os_monitoring_links.
-- Gunakan pemilik objek di Supabase SQL Editor dan jalankan seluruh berkas
-- dalam satu transaksi. Jangan terapkan pada skema parsial atau fungsi
-- yang sudah dikustomisasi tanpa membandingkan definisinya terlebih dahulu.
--
-- Tiap fungsi memakai satu definisi dari migrasi yang berlaku, termasuk
-- parameter foto R2. CREATE OR REPLACE mempertahankan hak akses fungsi.
-- Perintah tulis di dalam fungsi hanya berjalan ketika fungsi dipanggil.

-- os_evaluation_schema.sql

CREATE OR REPLACE FUNCTION public.os_user_has_company_access(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.company_id = p_company_id
      AND coalesce((to_jsonb(ur)->>'is_active')::boolean, true)
  );
$$;

CREATE OR REPLACE FUNCTION public.os_resolve_company_id(
  p_slug text DEFAULT NULL,
  p_domain text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cid uuid;
  v_slug text := lower(nullif(trim(coalesce(p_slug, '')), ''));
  v_domain text := lower(nullif(trim(coalesce(p_domain, '')), ''));
BEGIN
  IF v_slug IS NOT NULL THEN
    SELECT id INTO v_cid
    FROM public.companies
    WHERE lower(slug) = v_slug
    LIMIT 1;
    RETURN v_cid;
  END IF;

  IF v_domain IS NOT NULL THEN
    SELECT id INTO v_cid
    FROM public.companies c
    WHERE lower(coalesce(c.domain, '')) = v_domain
       OR (
         c.domains IS NOT NULL
         AND jsonb_typeof(c.domains) = 'array'
         AND EXISTS (
           SELECT 1
           FROM jsonb_array_elements_text(c.domains) d
           WHERE lower(d) = v_domain
         )
       )
    LIMIT 1;
    IF v_cid IS NOT NULL THEN RETURN v_cid; END IF;
  END IF;

  RETURN NULL;
END;
$$;

-- hr_settings_rbac_audit.sql

CREATE OR REPLACE FUNCTION public.hr_admin_get_my_access(p_company_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ur record;
  v_email text;
  v_full_perms jsonb := jsonb_build_object(
    'menus', jsonb_build_array('dashboard', 'presensi', 'pengajuan', 'bpjs', 'evaluasi', 'karyawan', 'lokasi', 'pengaturan'),
    'actions', jsonb_build_array('finalize_eval', 'deactivate_emp', 'export_sensitive', 'manage_admins'),
    'allowed_location_ids', NULL
  );
  v_is_legacy boolean := false;
  v_is_active boolean := false;
  v_is_super boolean := false;
  v_eff_perms jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'is_active', false, 'is_super_admin', false, 'message', 'Sesi login tidak ditemukan.');
  END IF;

  SELECT ur.id, ur.user_id, ur.company_id, ur.role, ur.display_name, ur.permissions, coalesce(ur.is_active, true) AS is_active
  INTO v_ur
  FROM public.user_roles ur
  WHERE ur.user_id = auth.uid()
    AND ur.company_id = p_company_id
  LIMIT 1;

  IF v_ur.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'is_active', false, 'is_super_admin', false, 'message', 'Akun tidak memiliki akses ke perusahaan ini.');
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = auth.uid();

  v_is_active := v_ur.is_active;
  v_is_legacy := (v_ur.permissions IS NULL OR v_ur.permissions = '{}'::jsonb);

  IF v_is_legacy THEN
    v_eff_perms := v_full_perms;
    v_is_super := v_is_active;
  ELSE
    v_eff_perms := jsonb_build_object(
      'menus', coalesce(v_ur.permissions->'menus', '["dashboard"]'::jsonb),
      'actions', coalesce(v_ur.permissions->'actions', '[]'::jsonb),
      'allowed_location_ids', CASE
        WHEN coalesce(v_ur.permissions->'allowed_location_ids', 'null'::jsonb) = 'null'::jsonb THEN NULL
        WHEN jsonb_typeof(v_ur.permissions->'allowed_location_ids') = 'array' THEN v_ur.permissions->'allowed_location_ids'
        ELSE '[]'::jsonb
      END
    );
    v_is_super := v_is_active AND (coalesce(v_eff_perms->'actions', '[]'::jsonb) ? 'manage_admins');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_ur.id,
    'user_id', v_ur.user_id,
    'email', v_email,
    'role', CASE WHEN v_is_legacy THEN 'super_admin' ELSE coalesce(v_ur.role, 'custom') END,
    'raw_role', v_ur.role,
    'display_name', coalesce(nullif(trim(v_ur.display_name), ''), split_part(coalesce(v_email, ''), '@', 1)),
    'permissions', v_eff_perms,
    'is_active', v_is_active,
    'is_super_admin', v_is_super,
    'is_legacy_full', v_is_legacy
  );
END;
$$;

-- os_evaluation_v2_1_scope.sql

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

-- os_evidence_photos_r2.sql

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

-- gelombang2_anomaly_and_pejabat_monitoring.sql

CREATE OR REPLACE FUNCTION public.hris_emp_attach_device(
  p_nik text,
  p_pin text,
  p_att_id uuid,
  p_device_id text DEFAULT NULL,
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
  v_dev text := left(trim(coalesce(p_device_id, '')), 120);
  v_emp record;
BEGIN
  IF v_nik = '' OR v_pin = '' OR p_att_id IS NULL OR v_dev = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Parameter tidak lengkap');
  END IF;

  BEGIN
    v_cid := public.os_resolve_company_id(p_company_slug, p_domain);
  EXCEPTION WHEN undefined_function THEN
    v_cid := NULL;
  END;

  SELECT e.id, e.company_id
  INTO v_emp
  FROM public.hris_employees e
  WHERE e.company_id = v_cid
    AND (e.nik_ktp = v_nik OR e.nik_karyawan = v_nik)
    AND (e.pin = v_pin OR e.pin_code = v_pin)
    AND e.status_kerja = 'AKTIF'
  LIMIT 1;

  IF v_emp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Karyawan tidak valid');
  END IF;

  UPDATE public.hris_attendance
  SET device_id = v_dev
  WHERE id = p_att_id
    AND company_id = v_emp.company_id
    AND employee_id = v_emp.id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.os_pejabat_get_live_monitoring(
  p_token text,
  p_date date DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_token text := trim(coalesce(p_token, ''));
  v_date date := coalesce(p_date, (now() AT TIME ZONE 'Asia/Jakarta')::date);
  v_tok record;
  v_loc record;
  v_comp record;
  v_records jsonb := '[]'::jsonb;
  v_total int := 0;
  v_on_time int := 0;
  v_late int := 0;
  v_dl int := 0;
  v_izin int := 0;
  v_belum int := 0;
  v_rec record;
  v_st text;
  v_ket text;
  v_jam_in text;
  v_jam_out text;
BEGIN
  IF v_clean_token = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Token tidak valid atau sudah kedaluwarsa');
  END IF;

  SELECT *
  INTO v_tok
  FROM public.os_eval_tokens
  WHERE token = v_clean_token
  LIMIT 1;

  IF v_tok.id IS NULL
     OR v_tok.revoked_at IS NOT NULL
     OR v_tok.used_at IS NOT NULL
     OR v_tok.expires_at IS NULL OR v_tok.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Token tidak valid atau sudah kedaluwarsa');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.os_eval_periods p
    WHERE p.status = 'open'
      AND p.company_id = v_tok.company_id
      AND p.id = v_tok.period_id
      AND EXISTS (
        SELECT 1 FROM public.hris_locations l
        WHERE l.id = v_tok.location_id AND l.company_id = p.company_id
      )
      AND (
        to_jsonb(p)->'target_location_ids' IS NULL
        OR to_jsonb(p)->'target_location_ids' IN ('null'::jsonb, '[]'::jsonb)
        OR (to_jsonb(p)->'target_location_ids') ? v_tok.location_id::text
      )
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Periode atau lokasi tidak tersedia');
  END IF;

  SELECT id, nama_lokasi, kota, kode_lokasi
  INTO v_loc
  FROM public.hris_locations
  WHERE id = v_tok.location_id
    AND company_id = v_tok.company_id
  LIMIT 1;

  SELECT id, slug, branding
  INTO v_comp
  FROM public.companies
  WHERE id = v_tok.company_id
  LIMIT 1;

  FOR v_rec IN
    SELECT
      e.id AS emp_id,
      e.nama_lengkap,
      coalesce(e.jabatan, 'Tenaga OS') AS jabatan,
      coalesce(e.work_pattern, 'REGULER') AS work_pattern,
      att.status AS att_status,
      att.jam_masuk,
      att.jam_pulang,
      att.keterangan AS att_ket,
      req.jenis AS req_jenis,
      req.alasan AS req_alasan
    FROM public.hris_employees e
    LEFT JOIN LATERAL (
      SELECT a.status, a.jam_masuk, a.jam_pulang, a.keterangan
      FROM public.hris_attendance a
      WHERE a.company_id = v_tok.company_id
        AND (a.location_id IS NULL OR a.location_id = v_tok.location_id)
        AND a.employee_id = e.id
        AND a.tanggal = v_date
      ORDER BY a.created_at DESC NULLS LAST
      LIMIT 1
    ) att ON true
    LEFT JOIN LATERAL (
      SELECT r.jenis, r.alasan
      FROM public.hris_requests r
      WHERE r.company_id = v_tok.company_id
        AND r.employee_id = e.id
        AND r.status = 'DISETUJUI'
        AND v_date BETWEEN r.tanggal AND coalesce(r.tanggal_selesai, r.tanggal)
      ORDER BY r.created_at DESC NULLS LAST
      LIMIT 1
    ) req ON true
    WHERE e.company_id = v_tok.company_id
      AND e.location_id = v_tok.location_id
      AND e.status_kerja = 'AKTIF'
    ORDER BY e.is_korlap DESC, e.nama_lengkap ASC
  LOOP
    v_total := v_total + 1;
    v_jam_in := CASE WHEN v_rec.jam_masuk IS NOT NULL
      THEN to_char(v_rec.jam_masuk AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
      ELSE NULL END;
    v_jam_out := CASE WHEN v_rec.jam_pulang IS NOT NULL
      THEN to_char(v_rec.jam_pulang AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
      ELSE NULL END;

    IF v_rec.att_status IS NOT NULL THEN
      v_st := upper(trim(v_rec.att_status));
      IF v_st = 'DINAS_LUAR' THEN
        v_dl := v_dl + 1;
        v_st := 'DINAS_LUAR';
        v_ket := left(coalesce(nullif(trim(v_rec.att_ket), ''), 'Dinas Luar'), 100);
      ELSIF v_st IN ('IZIN', 'SAKIT', 'CUTI', 'OFF', 'LIBUR') THEN
        v_izin := v_izin + 1;
        v_ket := left(coalesce(nullif(trim(v_rec.att_ket), ''), v_st), 100);
      ELSIF v_st IN ('ALPA', 'ALPHA') THEN
        v_belum := v_belum + 1;
        v_st := 'BELUM_ABSEN';
        v_ket := 'Tanpa Keterangan';
      ELSIF v_st = 'TERLAMBAT' AND upper(v_rec.work_pattern) <> 'SHIFT' THEN
        v_late := v_late + 1;
        v_st := 'TERLAMBAT';
        v_ket := CASE WHEN v_jam_out IS NOT NULL THEN 'Sudah Pulang' ELSE 'Sedang Bertugas' END;
      ELSE
        v_on_time := v_on_time + 1;
        v_st := 'HADIR';
        v_ket := CASE WHEN v_jam_out IS NOT NULL THEN 'Sudah Pulang' ELSE 'Tepat Waktu' END;
      END IF;
    ELSIF v_rec.req_jenis IS NOT NULL THEN
      v_izin := v_izin + 1;
      v_st := upper(trim(v_rec.req_jenis));
      v_ket := left(coalesce(nullif(trim(v_rec.req_alasan), ''), 'Pengajuan disetujui'), 100);
    ELSE
      v_belum := v_belum + 1;
      v_st := 'BELUM_ABSEN';
      v_ket := 'Belum tercatat presensi';
    END IF;

    v_records := v_records || jsonb_build_array(
      jsonb_build_object(
        'nama', v_rec.nama_lengkap,
        'jabatan', v_rec.jabatan,
        'jam_masuk', v_jam_in,
        'jam_pulang', v_jam_out,
        'status_kehadiran', v_st,
        'keterangan_singkat', v_ket
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'company_name', coalesce(nullif(v_comp.branding->>'company_name', ''), v_comp.slug, 'Portal HRIS'),
    'logo_url', coalesce(v_comp.branding->>'logo_url', ''),
    'primary_color', coalesce(nullif(v_comp.branding->>'primary_color', ''), '#0F2942'),
    'location_name', coalesce(v_loc.nama_lokasi, '-'),
    'location_kota', coalesce(v_loc.kota, ''),
    'pejabat_name', coalesce(v_tok.pejabat_name, ''),
    'date', v_date,
    'summary', jsonb_build_object(
      'total_personel', v_total,
      'hadir_tepat_waktu', v_on_time,
      'terlambat', v_late,
      'dinas_luar', v_dl,
      'izin_sakit', v_izin,
      'belum_absen', v_belum
    ),
    'records', v_records
  );
END;
$$;

-- standalone_monitoring_links.sql

CREATE OR REPLACE FUNCTION public.os_monitor_get_data(
  p_token text,
  p_mode text DEFAULT 'today',
  p_date date DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  p_month text DEFAULT to_char((now() AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM'),
  p_location_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_token text := trim(coalesce(p_token, ''));
  v_mode text := lower(trim(coalesce(p_mode, 'today')));
  v_today_wib date := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_date_from date;
  v_date_to date;
  v_month_str text;
  v_link record;
  v_comp record;
  v_locations jsonb := '[]'::jsonb;
  v_allowed_loc_ids uuid[] := '{}'::uuid[];
  v_target_loc_ids uuid[] := '{}'::uuid[];
  v_req_loc_id uuid := NULL;
  v_clean_loc_param text := trim(coalesce(p_location_id, ''));

  -- Mode 'today'
  v_records jsonb := '[]'::jsonb;
  v_total_personel int := 0;
  v_hadir int := 0;
  v_dl int := 0;
  v_izin_sakit int := 0;
  v_belum_absen int := 0;
  v_rec record;
  v_status text;
  v_ket text;
  v_jam_in text;
  v_jam_out text;
  v_raw_st text;

  -- Mode '7d' / 'month'
  v_employees jsonb := '[]'::jsonb;
  v_total_hadir int := 0;
  v_total_dl int := 0;
  v_total_izin_sakit int := 0;
  v_emp record;
  v_day record;
  v_daily_logs jsonb;
  v_emp_hadir int;
  v_emp_dl int;
  v_emp_izin int;
BEGIN
  IF v_clean_token = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Link monitoring tidak valid atau sudah dinonaktifkan');
  END IF;

  SELECT id, company_id, location_ids, label, role_type
  INTO v_link
  FROM public.os_monitoring_links
  WHERE token = v_clean_token
    AND is_active = true
    AND (expires_at IS NULL OR expires_at > now())
  LIMIT 1;

  IF v_link.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Link monitoring tidak valid atau sudah dinonaktifkan');
  END IF;

  SELECT id, slug, branding
  INTO v_comp
  FROM public.companies
  WHERE id = v_link.company_id
  LIMIT 1;

  -- Ambil daftar lokasi valid milik token & company_id
  SELECT
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', l.id,
          'name', l.nama_lokasi,
          'kota', coalesce(l.kota, '')
        )
        ORDER BY l.kota NULLS LAST, l.nama_lokasi ASC
      ),
      '[]'::jsonb
    ),
    coalesce(array_agg(l.id ORDER BY l.kota NULLS LAST, l.nama_lokasi ASC), '{}'::uuid[])
  INTO v_locations, v_allowed_loc_ids
  FROM public.hris_locations l
  WHERE l.company_id = v_link.company_id
    AND l.id = ANY(coalesce(v_link.location_ids, '{}'::uuid[]));

  -- Validasi filter lokasi opsional terhadap location_ids milik token
  IF cardinality(v_allowed_loc_ids) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lokasi monitoring tidak tersedia');
  END IF;
  v_target_loc_ids := v_allowed_loc_ids;
  IF v_clean_loc_param <> '' THEN
    BEGIN
      v_req_loc_id := v_clean_loc_param::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      v_req_loc_id := NULL;
    END;

    IF v_req_loc_id IS NOT NULL AND v_req_loc_id = ANY(v_allowed_loc_ids) THEN
      v_target_loc_ids := ARRAY[v_req_loc_id];
    ELSE
      RETURN jsonb_build_object('ok', false, 'error', 'Lokasi monitoring tidak valid');
    END IF;
  END IF;

  -- Normalisasi mode
  IF v_mode NOT IN ('today', '7d', 'month') THEN
    v_mode := 'today';
  END IF;

  -- =========================================================================
  -- MODE 1: HARI INI ('today')
  -- =========================================================================
  IF v_mode = 'today' THEN
    v_date_from := coalesce(p_date, v_today_wib);
    v_date_to := v_date_from;

    FOR v_rec IN
      SELECT
        e.id AS employee_id,
        e.nama_lengkap,
        coalesce(nullif(trim(e.jabatan), ''), 'Tenaga OS') AS jabatan,
        coalesce(l.nama_lokasi, '-') AS location_name,
        att.status AS att_status,
        att.jam_masuk,
        att.jam_pulang,
        att.keterangan AS att_ket,
        req.jenis AS req_jenis,
        req.alasan AS req_alasan
      FROM public.hris_employees e
      LEFT JOIN public.hris_locations l
        ON l.id = e.location_id
       AND l.company_id = e.company_id
      LEFT JOIN LATERAL (
        SELECT a.status, a.jam_masuk, a.jam_pulang, a.keterangan
        FROM public.hris_attendance a
        WHERE a.company_id = v_link.company_id
          AND (a.location_id IS NULL OR a.location_id = ANY(v_target_loc_ids))
          AND a.employee_id = e.id
          AND a.tanggal = v_date_from
        ORDER BY a.created_at DESC NULLS LAST
        LIMIT 1
      ) att ON true
      LEFT JOIN LATERAL (
        SELECT r.jenis, r.alasan
        FROM public.hris_requests r
        WHERE r.company_id = v_link.company_id
          AND r.employee_id = e.id
          AND r.status = 'DISETUJUI'
          AND v_date_from BETWEEN r.tanggal AND coalesce(r.tanggal_selesai, r.tanggal)
        ORDER BY r.created_at DESC NULLS LAST
        LIMIT 1
      ) req ON true
      WHERE e.company_id = v_link.company_id
        AND e.location_id = ANY(v_target_loc_ids)
        AND e.status_kerja = 'AKTIF'
      ORDER BY l.nama_lokasi ASC NULLS LAST, e.is_korlap DESC, e.nama_lengkap ASC
    LOOP
      v_total_personel := v_total_personel + 1;
      v_jam_in := CASE WHEN v_rec.jam_masuk IS NOT NULL
        THEN to_char(v_rec.jam_masuk AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
        ELSE NULL END;
      v_jam_out := CASE WHEN v_rec.jam_pulang IS NOT NULL
        THEN to_char(v_rec.jam_pulang AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
        ELSE NULL END;

      IF v_rec.att_status IS NOT NULL THEN
        v_raw_st := upper(trim(v_rec.att_status));
        IF v_raw_st = 'DINAS_LUAR' THEN
          v_dl := v_dl + 1;
          v_status := 'Dinas Luar';
          v_ket := left(coalesce(nullif(trim(v_rec.att_ket), ''), 'Dinas Luar'), 120);
        ELSIF v_raw_st IN ('IZIN', 'SAKIT', 'CUTI') THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := initcap(lower(v_raw_st));
          v_ket := left(coalesce(nullif(trim(v_rec.att_ket), ''), v_status), 120);
        ELSIF v_raw_st IN ('OFF', 'LIBUR') THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Izin';
          v_ket := left(coalesce(nullif(trim(v_rec.att_ket), ''), initcap(lower(v_raw_st))), 120);
        ELSIF v_raw_st IN ('ALPA', 'ALPHA') THEN
          v_belum_absen := v_belum_absen + 1;
          v_status := 'Belum Absen';
          v_ket := 'Tanpa keterangan';
        ELSE
          -- HADIR maupun TERLAMBAT keduanya dihitung sebagai 'Hadir' (tanpa label Terlambat)
          v_hadir := v_hadir + 1;
          v_status := 'Hadir';
          v_ket := left(
            coalesce(
              nullif(trim(v_rec.att_ket), ''),
              CASE WHEN v_jam_out IS NOT NULL THEN 'Sudah Pulang' ELSE 'Sedang Bertugas' END
            ),
            120
          );
        END IF;
      ELSIF v_rec.req_jenis IS NOT NULL THEN
        v_raw_st := upper(trim(v_rec.req_jenis));
        IF v_raw_st = 'DINAS_LUAR' THEN
          v_dl := v_dl + 1;
          v_status := 'Dinas Luar';
          v_ket := left(coalesce(nullif(trim(v_rec.req_alasan), ''), 'Dinas Luar disetujui'), 120);
        ELSIF v_raw_st = 'SAKIT' THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Sakit';
          v_ket := left(coalesce(nullif(trim(v_rec.req_alasan), ''), 'Pengajuan sakit disetujui'), 120);
        ELSIF v_raw_st = 'CUTI' THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Cuti';
          v_ket := left(coalesce(nullif(trim(v_rec.req_alasan), ''), 'Pengajuan cuti disetujui'), 120);
        ELSE
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Izin';
          v_ket := left(coalesce(nullif(trim(v_rec.req_alasan), ''), 'Pengajuan izin disetujui'), 120);
        END IF;
      ELSE
        v_belum_absen := v_belum_absen + 1;
        v_status := 'Belum Absen';
        v_ket := 'Belum tercatat presensi';
      END IF;

      v_records := v_records || jsonb_build_array(
        jsonb_build_object(
          'employee_id', v_rec.employee_id,
          'nama', v_rec.nama_lengkap,
          'jabatan', v_rec.jabatan,
          'location_name', v_rec.location_name,
          'jam_masuk', v_jam_in,
          'jam_pulang', v_jam_out,
          'status', v_status,
          'keterangan', v_ket
        )
      );
    END LOOP;

    RETURN jsonb_build_object(
      'ok', true,
      'company_name', coalesce(nullif(v_comp.branding->>'company_name', ''), v_comp.slug, 'Portal HRIS'),
      'logo_url', coalesce(v_comp.branding->>'logo_url', ''),
      'label', v_link.label,
      'role_type', v_link.role_type,
      'mode', v_mode,
      'date_from', v_date_from,
      'date_to', v_date_to,
      'locations', v_locations,
      'summary', jsonb_build_object(
        'total_personel', v_total_personel,
        'hadir', v_hadir,
        'dinas_luar', v_dl,
        'izin_sakit', v_izin_sakit,
        'belum_absen', v_belum_absen
      ),
      'records', v_records
    );
  END IF;

  -- =========================================================================
  -- MODE 2 & 3: 7 HARI TERAKHIR ('7d') & 1 BULAN ('month')
  -- =========================================================================
  IF v_mode = '7d' THEN
    v_date_to := v_today_wib;
    v_date_from := v_today_wib - 6;
  ELSE
    v_month_str := trim(coalesce(p_month, ''));
    IF v_month_str !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
      v_month_str := to_char(v_today_wib, 'YYYY-MM');
    END IF;
    v_date_from := to_date(v_month_str || '-01', 'YYYY-MM-DD');
    v_date_to := (date_trunc('month', v_date_from) + interval '1 month - 1 day')::date;
  END IF;

  FOR v_emp IN
    SELECT
      e.id AS employee_id,
      e.nama_lengkap,
      coalesce(nullif(trim(e.jabatan), ''), 'Tenaga OS') AS jabatan,
      coalesce(l.nama_lokasi, '-') AS location_name
    FROM public.hris_employees e
    LEFT JOIN public.hris_locations l
      ON l.id = e.location_id
     AND l.company_id = e.company_id
    WHERE e.company_id = v_link.company_id
      AND e.location_id = ANY(v_target_loc_ids)
      AND e.status_kerja = 'AKTIF'
    ORDER BY l.nama_lokasi ASC NULLS LAST, e.is_korlap DESC, e.nama_lengkap ASC
  LOOP
    v_total_personel := v_total_personel + 1;
    v_emp_hadir := 0;
    v_emp_dl := 0;
    v_emp_izin := 0;
    v_daily_logs := '[]'::jsonb;

    FOR v_day IN
      WITH att_days AS (
        SELECT DISTINCT ON (a.tanggal)
          a.tanggal,
          a.status AS att_status,
          a.jam_masuk,
          a.jam_pulang,
          a.keterangan AS att_ket
        FROM public.hris_attendance a
        WHERE a.company_id = v_link.company_id
          AND (a.location_id IS NULL OR a.location_id = ANY(v_target_loc_ids))
          AND a.employee_id = v_emp.employee_id
          AND a.tanggal BETWEEN v_date_from AND v_date_to
        ORDER BY a.tanggal DESC, a.created_at DESC NULLS LAST
      ),
      req_days AS (
        SELECT DISTINCT ON (gs::date)
          gs::date AS tanggal,
          r.jenis AS req_jenis,
          r.alasan AS req_alasan
        FROM public.hris_requests r
        CROSS JOIN LATERAL generate_series(
          GREATEST(r.tanggal, v_date_from),
          LEAST(coalesce(r.tanggal_selesai, r.tanggal), v_date_to),
          interval '1 day'
        ) AS gs
        WHERE r.company_id = v_link.company_id
          AND r.employee_id = v_emp.employee_id
          AND r.status = 'DISETUJUI'
          AND r.tanggal <= v_date_to
          AND coalesce(r.tanggal_selesai, r.tanggal) >= v_date_from
        ORDER BY gs::date DESC, r.created_at DESC NULLS LAST
      ),
      merged_days AS (
        SELECT
          coalesce(a.tanggal, r.tanggal) AS tanggal,
          a.att_status,
          a.jam_masuk,
          a.jam_pulang,
          a.att_ket,
          r.req_jenis,
          r.req_alasan
        FROM att_days a
        FULL OUTER JOIN req_days r ON r.tanggal = a.tanggal
      )
      SELECT *
      FROM merged_days
      ORDER BY tanggal DESC
    LOOP
      v_jam_in := CASE WHEN v_day.jam_masuk IS NOT NULL
        THEN to_char(v_day.jam_masuk AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
        ELSE NULL END;
      v_jam_out := CASE WHEN v_day.jam_pulang IS NOT NULL
        THEN to_char(v_day.jam_pulang AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
        ELSE NULL END;

      IF v_day.att_status IS NOT NULL THEN
        v_raw_st := upper(trim(v_day.att_status));
        IF v_raw_st = 'DINAS_LUAR' THEN
          v_emp_dl := v_emp_dl + 1;
          v_status := 'Dinas Luar';
          v_ket := left(coalesce(nullif(trim(v_day.att_ket), ''), 'Dinas Luar'), 120);
        ELSIF v_raw_st IN ('IZIN', 'SAKIT', 'CUTI') THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := initcap(lower(v_raw_st));
          v_ket := left(coalesce(nullif(trim(v_day.att_ket), ''), v_status), 120);
        ELSIF v_raw_st IN ('OFF', 'LIBUR') THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Izin';
          v_ket := left(coalesce(nullif(trim(v_day.att_ket), ''), initcap(lower(v_raw_st))), 120);
        ELSIF v_raw_st IN ('ALPA', 'ALPHA') THEN
          v_status := 'Belum Absen';
          v_ket := 'Tanpa keterangan';
        ELSE
          v_emp_hadir := v_emp_hadir + 1;
          v_status := 'Hadir';
          v_ket := left(
            coalesce(
              nullif(trim(v_day.att_ket), ''),
              CASE WHEN v_jam_out IS NOT NULL THEN 'Sudah Pulang' ELSE 'Sedang Bertugas' END
            ),
            120
          );
        END IF;
      ELSIF v_day.req_jenis IS NOT NULL THEN
        v_raw_st := upper(trim(v_day.req_jenis));
        IF v_raw_st = 'DINAS_LUAR' THEN
          v_emp_dl := v_emp_dl + 1;
          v_status := 'Dinas Luar';
          v_ket := left(coalesce(nullif(trim(v_day.req_alasan), ''), 'Dinas Luar disetujui'), 120);
        ELSIF v_raw_st = 'SAKIT' THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Sakit';
          v_ket := left(coalesce(nullif(trim(v_day.req_alasan), ''), 'Pengajuan sakit disetujui'), 120);
        ELSIF v_raw_st = 'CUTI' THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Cuti';
          v_ket := left(coalesce(nullif(trim(v_day.req_alasan), ''), 'Pengajuan cuti disetujui'), 120);
        ELSE
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Izin';
          v_ket := left(coalesce(nullif(trim(v_day.req_alasan), ''), 'Pengajuan izin disetujui'), 120);
        END IF;
      ELSE
        CONTINUE;
      END IF;

      v_daily_logs := v_daily_logs || jsonb_build_array(
        jsonb_build_object(
          'tanggal', v_day.tanggal,
          'status', v_status,
          'jam_masuk', v_jam_in,
          'jam_pulang', v_jam_out,
          'keterangan', v_ket
        )
      );
    END LOOP;

    v_total_hadir := v_total_hadir + v_emp_hadir;
    v_total_dl := v_total_dl + v_emp_dl;
    v_total_izin_sakit := v_total_izin_sakit + v_emp_izin;

    v_employees := v_employees || jsonb_build_array(
      jsonb_build_object(
        'employee_id', v_emp.employee_id,
        'nama', v_emp.nama_lengkap,
        'jabatan', v_emp.jabatan,
        'location_name', v_emp.location_name,
        'count_hadir', v_emp_hadir,
        'count_dl', v_emp_dl,
        'count_izin_sakit', v_emp_izin,
        'daily_logs', v_daily_logs
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'company_name', coalesce(nullif(v_comp.branding->>'company_name', ''), v_comp.slug, 'Portal HRIS'),
    'logo_url', coalesce(v_comp.branding->>'logo_url', ''),
    'label', v_link.label,
    'role_type', v_link.role_type,
    'mode', v_mode,
    'date_from', v_date_from,
    'date_to', v_date_to,
    'locations', v_locations,
    'summary', jsonb_build_object(
      'total_personel', v_total_personel,
      'total_hadir', v_total_hadir,
      'total_dinas_luar', v_total_dl,
      'total_izin_sakit', v_total_izin_sakit
    ),
    'employees', v_employees
  );
END;
$$;

-- Ganti empat kebijakan lama dan buat ulang satu kebijakan untuk semua operasi.

DROP POLICY IF EXISTS "os_monitoring_links_select_company_admin" ON public.os_monitoring_links;
DROP POLICY IF EXISTS "os_monitoring_links_insert_company_admin" ON public.os_monitoring_links;
DROP POLICY IF EXISTS "os_monitoring_links_update_company_admin" ON public.os_monitoring_links;
DROP POLICY IF EXISTS "os_monitoring_links_delete_company_admin" ON public.os_monitoring_links;
DROP POLICY IF EXISTS os_monitoring_links_scoped ON public.os_monitoring_links;

-- FOR ALL memakai USING juga untuk WITH CHECK, termasuk lokasi baru pada UPDATE.
-- Akun lama tanpa konfigurasi permissions mengikuti hr_admin_get_my_access.
CREATE POLICY os_monitoring_links_scoped ON public.os_monitoring_links
  FOR ALL TO authenticated
  USING (
    cardinality(location_ids) > 0
    AND NOT EXISTS (
      SELECT 1 FROM unnest(os_monitoring_links.location_ids) AS loc(id)
      WHERE NOT EXISTS (
        SELECT 1 FROM public.hris_locations l
        WHERE l.id = loc.id AND l.company_id = os_monitoring_links.company_id
      )
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid()
        AND ur.company_id = os_monitoring_links.company_id
        AND ur.is_active IS TRUE
        AND (
          ur.permissions IS NULL OR ur.permissions = '{}'::jsonb
          OR (
            ur.permissions @> '{"menus":["presensi"],"actions":["export_sensitive"]}'::jsonb
            AND (
              coalesce(ur.permissions->'allowed_location_ids', 'null'::jsonb) = 'null'::jsonb
              OR (ur.permissions->'allowed_location_ids') @> to_jsonb(os_monitoring_links.location_ids)
            )
          )
        )
    )
  );

-- Terapkan hak akses tabel setelah kebijakan aktif.

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.os_monitoring_links TO authenticated;
REVOKE ALL ON TABLE public.os_monitoring_links FROM anon;
REVOKE ALL ON TABLE public.os_monitoring_links FROM PUBLIC;
