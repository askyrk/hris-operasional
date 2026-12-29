-- Snapshot of 7 Core HRIS RPCs from Supabase Production (2026-12-29)
-- Purpose: Baseline reference for P1-24 audit & Batch 1B/Batch 2 hardening
-- DO NOT run blindly over newer patched versions without reviewing diff.

-- ============================================================================
-- 1. hris_emp_attach_photo(p_nik text, p_pin text, p_att_id uuid, p_tipe text, p_foto_url text, p_company_slug text, p_domain text)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.hris_emp_attach_photo(p_nik text, p_pin text, p_att_id uuid, p_tipe text, p_foto_url text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_comp public.companies;
  v_emp RECORD;
BEGIN
  IF p_att_id IS NULL OR NULLIF(TRIM(COALESCE(p_foto_url, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Data foto kosong.');
  END IF;

  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status <> 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal tidak aktif.');
  END IF;

  SELECT * INTO v_emp FROM public.hris_employees
  WHERE company_id = v_comp.id
    AND (UPPER(TRIM(nik_karyawan)) = UPPER(TRIM(p_nik)) OR TRIM(COALESCE(nik_ktp, '')) = TRIM(p_nik))
    AND (COALESCE(TRIM(pin_code), '') = TRIM(p_pin) OR COALESCE(TRIM(pin), '') = TRIM(p_pin))
    AND status_kerja = 'AKTIF'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi tidak valid.');
  END IF;

  IF UPPER(p_tipe) = 'MASUK' THEN
    UPDATE public.hris_attendance SET foto_masuk_url = TRIM(p_foto_url)
    WHERE id = p_att_id AND company_id = v_comp.id AND employee_id = v_emp.id;
  ELSE
    UPDATE public.hris_attendance SET foto_pulang_url = TRIM(p_foto_url)
    WHERE id = p_att_id AND company_id = v_comp.id AND employee_id = v_emp.id;
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$function$
;

-- ============================================================================
-- 2. hris_emp_change_pin(p_nik text, p_old_pin text, p_new_pin text, p_company_slug text, p_domain text)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.hris_emp_change_pin(p_nik text, p_old_pin text, p_new_pin text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_comp public.companies;
  v_emp RECORD;
BEGIN
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status <> 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak aktif.');
  END IF;

  SELECT * INTO v_emp FROM public.hris_employees
  WHERE company_id = v_comp.id
    AND (UPPER(TRIM(nik_karyawan)) = UPPER(TRIM(p_nik)) OR TRIM(COALESCE(nik_ktp, '')) = TRIM(p_nik))
    AND (COALESCE(TRIM(pin_code), '') = TRIM(p_old_pin) OR COALESCE(TRIM(pin), '') = TRIM(p_old_pin))
    AND status_kerja = 'AKTIF'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'PIN lama salah.');
  END IF;

  UPDATE public.hris_employees SET pin = TRIM(p_new_pin), pin_code = TRIM(p_new_pin) WHERE id = v_emp.id;
  RETURN jsonb_build_object('ok', true);
END;
$function$
;

-- ============================================================================
-- 3. hris_emp_login(p_nik text, p_pin text, p_company_slug text, p_domain text)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.hris_emp_login(p_nik text, p_pin text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_comp public.companies;
  v_emp RECORD;
  v_loc RECORD;
  v_locs JSONB;
  v_active RECORD;
  v_today_done INT;
  v_reqs JSONB;
  v_hist JSONB;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::date;
  v_max_shift INTERVAL;
BEGIN
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak ditemukan.');
  END IF;
  IF v_comp.status <> 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses portal perusahaan sedang dinonaktifkan.');
  END IF;
  IF COALESCE((v_comp.features->>'people_presensi')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Modul Presensi belum aktif untuk perusahaan ini.');
  END IF;

  SELECT * INTO v_emp FROM public.hris_employees
  WHERE company_id = v_comp.id
    AND (UPPER(TRIM(nik_karyawan)) = UPPER(TRIM(p_nik)) OR TRIM(COALESCE(nik_ktp, '')) = TRIM(p_nik))
    AND (COALESCE(TRIM(pin_code), '') = TRIM(p_pin) OR COALESCE(TRIM(pin), '') = TRIM(p_pin))
    AND status_kerja = 'AKTIF'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'NIK atau PIN salah, atau status tidak aktif.');
  END IF;

  v_max_shift := CASE WHEN COALESCE(v_emp.is_shift_24h, false) THEN INTERVAL '28 hours' ELSE INTERVAL '16 hours' END;

  SELECT * INTO v_loc FROM public.hris_locations WHERE id = v_emp.location_id AND company_id = v_comp.id;

  IF COALESCE((v_comp.features->>'people_multi_lokasi')::boolean, false) AND COALESCE(v_emp.allow_all_locations, false) THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'nama_lokasi', nama_lokasi, 'kota', kota,
      'latitude', latitude, 'longitude', longitude, 'radius_meter', radius_meter
    )), '[]'::jsonb) INTO v_locs FROM public.hris_locations WHERE company_id = v_comp.id;
  ELSIF COALESCE((v_comp.features->>'people_multi_lokasi')::boolean, false) THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'nama_lokasi', nama_lokasi, 'kota', kota,
      'latitude', latitude, 'longitude', longitude, 'radius_meter', radius_meter
    )), '[]'::jsonb) INTO v_locs FROM public.hris_locations
    WHERE company_id = v_comp.id AND (id = v_emp.location_id OR id = ANY(COALESCE(v_emp.extra_location_ids, ARRAY[]::UUID[])));
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'nama_lokasi', nama_lokasi, 'kota', kota,
      'latitude', latitude, 'longitude', longitude, 'radius_meter', radius_meter
    )), '[]'::jsonb) INTO v_locs FROM public.hris_locations
    WHERE company_id = v_comp.id AND id = v_emp.location_id;
  END IF;

  SELECT * INTO v_active FROM public.hris_attendance
  WHERE company_id = v_comp.id AND employee_id = v_emp.id
    AND jam_pulang IS NULL AND jam_masuk >= NOW() - v_max_shift
  ORDER BY jam_masuk DESC LIMIT 1;

  SELECT COUNT(*) INTO v_today_done FROM public.hris_attendance
  WHERE company_id = v_comp.id AND employee_id = v_emp.id AND tanggal = v_today AND jam_pulang IS NOT NULL;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'jenis', jenis, 'tanggal', tanggal, 'tanggal_selesai', tanggal_selesai, 'status', status, 'alasan', alasan
  ) ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_reqs
  FROM (SELECT * FROM public.hris_requests WHERE company_id = v_comp.id AND employee_id = v_emp.id ORDER BY created_at DESC LIMIT 5) sub;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'tanggal', tanggal, 'jam_masuk', jam_masuk, 'jam_pulang', jam_pulang, 'status', status
  ) ORDER BY tanggal DESC, jam_masuk DESC), '[]'::jsonb)
  INTO v_hist
  FROM public.hris_attendance
  WHERE company_id = v_comp.id AND employee_id = v_emp.id AND tanggal >= v_today - 14;

  RETURN jsonb_build_object(
    'ok', true,
    'company', jsonb_build_object('id', v_comp.id, 'slug', v_comp.slug, 'status', v_comp.status),
    'features', v_comp.features,
    'employee', jsonb_build_object(
      'id', v_emp.id, 'nik_karyawan', v_emp.nik_karyawan, 'nik_ktp', v_emp.nik_ktp,
      'nama_lengkap', v_emp.nama_lengkap, 'jabatan', v_emp.jabatan,
      'allow_all_locations', COALESCE(v_emp.allow_all_locations, false),
      'is_shift_24h', COALESCE(v_emp.is_shift_24h, false),
      'face_rec_enabled', COALESCE(v_emp.face_rec_enabled, true),
      'face_descriptor', v_emp.face_descriptor
    ),
    'location', CASE WHEN v_loc.id IS NOT NULL THEN jsonb_build_object(
      'id', v_loc.id, 'nama_lokasi', v_loc.nama_lokasi, 'kota', v_loc.kota,
      'latitude', v_loc.latitude, 'longitude', v_loc.longitude, 'radius_meter', v_loc.radius_meter
    ) ELSE NULL END,
    'allowed_locations', v_locs,
    'settings', jsonb_build_object(
      'company_name', COALESCE(v_comp.branding->>'company_name', 'PORTAL PRESENSI'),
      'app_subtitle', COALESCE(v_comp.branding->>'app_subtitle', 'Veropsa People'),
      'primary_color', COALESCE(v_comp.branding->>'primary_color', '#EA580C'),
      'logo_url', COALESCE(v_comp.branding->>'logo_url', ''),
      'admin_wa', COALESCE(v_comp.branding->>'admin_wa', ''),
      'drive_webhook_url', COALESCE(v_comp.integrations->>'people_drive_webhook', ''),
      'drive_secret', COALESCE(v_comp.integrations->>'people_drive_secret', '')
    ),
    'active_shift', CASE WHEN v_active.id IS NOT NULL THEN jsonb_build_object('id', v_active.id, 'jam_masuk', v_active.jam_masuk, 'status', v_active.status) ELSE NULL END,
    'today_done', v_today_done,
    'recent_requests', v_reqs,
    'recent_attendance', v_hist
  );
END;
$function$
;

-- ============================================================================
-- 4. hris_emp_submit_attendance(p_nik text, p_pin text, p_tipe text, p_lat double precision, p_lng double precision, p_jarak integer, p_foto_url text, p_keterangan text, p_location_id uuid, p_face_status text, p_face_distance double precision, p_new_descriptor jsonb, p_company_slug text, p_domain text)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.hris_emp_submit_attendance(p_nik text, p_pin text, p_tipe text, p_lat double precision, p_lng double precision, p_jarak integer, p_foto_url text, p_keterangan text DEFAULT NULL::text, p_location_id uuid DEFAULT NULL::uuid, p_face_status text DEFAULT 'DISABLED'::text, p_face_distance double precision DEFAULT NULL::double precision, p_new_descriptor jsonb DEFAULT NULL::jsonb, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_comp public.companies;
  v_emp RECORD;
  v_now TIMESTAMPTZ := NOW();
  v_today DATE := (v_now AT TIME ZONE 'Asia/Jakarta')::date;
  v_status TEXT := 'HADIR';
  v_active RECORD;
  v_max_shift INTERVAL;
  v_att_id UUID;
  v_is_dl BOOLEAN := (p_keterangan IS NOT NULL AND p_keterangan LIKE '[DINAS LUAR]%');
BEGIN
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status <> 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak aktif.');
  END IF;
  IF COALESCE((v_comp.features->>'people_presensi')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Modul Presensi tidak aktif.');
  END IF;
  IF v_is_dl AND COALESCE((v_comp.features->>'people_dinas_luar')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Fitur Dinas Luar tidak aktif untuk perusahaan ini.');
  END IF;

  SELECT * INTO v_emp FROM public.hris_employees
  WHERE company_id = v_comp.id
    AND (UPPER(TRIM(nik_karyawan)) = UPPER(TRIM(p_nik)) OR TRIM(COALESCE(nik_ktp, '')) = TRIM(p_nik))
    AND (COALESCE(TRIM(pin_code), '') = TRIM(p_pin) OR COALESCE(TRIM(pin), '') = TRIM(p_pin))
    AND status_kerja = 'AKTIF'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi tidak valid. Silakan login ulang.');
  END IF;

  v_max_shift := CASE WHEN COALESCE(v_emp.is_shift_24h, false) THEN INTERVAL '28 hours' ELSE INTERVAL '16 hours' END;

  IF p_new_descriptor IS NOT NULL AND v_emp.face_descriptor IS NULL THEN
    UPDATE public.hris_employees SET face_descriptor = p_new_descriptor WHERE id = v_emp.id;
  END IF;

  SELECT * INTO v_active FROM public.hris_attendance
  WHERE company_id = v_comp.id AND employee_id = v_emp.id
    AND jam_pulang IS NULL AND jam_masuk >= v_now - v_max_shift
  ORDER BY jam_masuk DESC LIMIT 1;

  IF UPPER(p_tipe) = 'MASUK' THEN
    IF FOUND THEN RETURN jsonb_build_object('ok', false, 'message', 'Anda masih punya shift aktif. Presensi Pulang dulu.'); END IF;
    IF v_is_dl THEN v_status := 'DINAS_LUAR'; END IF;
    INSERT INTO public.hris_attendance (
      company_id, employee_id, location_id, tanggal, jam_masuk, lat_masuk, lng_masuk,
      jarak_masuk_meter, foto_masuk_url, status, keterangan,
      face_status, face_status_masuk, face_distance
    ) VALUES (
      v_comp.id, v_emp.id, COALESCE(p_location_id, v_emp.location_id), v_today, v_now, p_lat, p_lng,
      p_jarak, NULLIF(TRIM(COALESCE(p_foto_url, '')), ''), v_status, NULLIF(TRIM(COALESCE(p_keterangan, '')), ''),
      COALESCE(p_face_status, 'DISABLED'), COALESCE(p_face_status, 'DISABLED'), p_face_distance
    ) RETURNING id INTO v_att_id;
  ELSIF UPPER(p_tipe) = 'KELUAR' THEN
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'message', 'Belum ada Presensi Masuk yang aktif.'); END IF;
    v_att_id := v_active.id;
    UPDATE public.hris_attendance
    SET jam_pulang = v_now, lat_pulang = p_lat, lng_pulang = p_lng, jarak_pulang_meter = p_jarak,
        foto_pulang_url = COALESCE(NULLIF(TRIM(COALESCE(p_foto_url, '')), ''), foto_pulang_url),
        status = CASE WHEN v_is_dl THEN 'DINAS_LUAR' ELSE status END,
        face_status_pulang = COALESCE(p_face_status, 'DISABLED'),
        face_status = CASE WHEN p_face_status IN ('MISMATCH', 'NO_FACE') THEN p_face_status ELSE COALESCE(face_status, p_face_status) END,
        face_distance = COALESCE(p_face_distance, face_distance),
        keterangan = CASE WHEN NULLIF(TRIM(COALESCE(p_keterangan, '')), '') IS NOT NULL THEN COALESCE(keterangan || ' | ', '') || TRIM(p_keterangan) ELSE keterangan END
    WHERE id = v_active.id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'attendance_id', v_att_id);
END;
$function$
;

-- ============================================================================
-- 5. hris_emp_submit_request(p_nik text, p_pin text, p_jenis text, p_tanggal text, p_jam text, p_alasan text, p_foto_url text, p_company_slug text, p_domain text, p_tanggal_selesai text)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.hris_emp_submit_request(p_nik text, p_pin text, p_jenis text, p_tanggal text, p_jam text DEFAULT ''::text, p_alasan text DEFAULT ''::text, p_foto_url text DEFAULT ''::text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text, p_tanggal_selesai text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_comp public.companies;
  v_emp RECORD;
  v_jenis TEXT := UPPER(TRIM(p_jenis));
  v_start DATE := p_tanggal::date;
  v_end DATE;
BEGIN
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status <> 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak aktif.');
  END IF;
  IF COALESCE((v_comp.features->>'people_pengajuan')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Modul Pengajuan Izin tidak aktif.');
  END IF;

  SELECT * INTO v_emp FROM public.hris_employees
  WHERE company_id = v_comp.id
    AND (UPPER(TRIM(nik_karyawan)) = UPPER(TRIM(p_nik)) OR TRIM(COALESCE(nik_ktp, '')) = TRIM(p_nik))
    AND (COALESCE(TRIM(pin_code), '') = TRIM(p_pin) OR COALESCE(TRIM(pin), '') = TRIM(p_pin))
    AND status_kerja = 'AKTIF'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi tidak valid.');
  END IF;

  IF v_jenis IN ('IZIN', 'SAKIT', 'CUTI') AND NULLIF(TRIM(COALESCE(p_tanggal_selesai, '')), '') IS NOT NULL THEN
    v_end := TRIM(p_tanggal_selesai)::date;
    IF v_end < v_start THEN
      RETURN jsonb_build_object('ok', false, 'message', 'Tanggal selesai tidak boleh lebih awal dari tanggal mulai.');
    END IF;
    IF (v_end - v_start) > 30 THEN
      RETURN jsonb_build_object('ok', false, 'message', 'Maksimal pengajuan sekaligus adalah 31 hari.');
    END IF;
  ELSE
    v_end := v_start;
  END IF;

  INSERT INTO public.hris_requests (
    company_id, employee_id, jenis, tanggal, tanggal_selesai, jam_koreksi, alasan, foto_bukti_url, status
  ) VALUES (
    v_comp.id, v_emp.id, v_jenis, v_start, v_end,
    NULLIF(TRIM(COALESCE(p_jam, '')), '')::time,
    TRIM(p_alasan), NULLIF(TRIM(COALESCE(p_foto_url, '')), ''), 'PENDING'
  );

  RETURN jsonb_build_object('ok', true);
END;
$function$
;

-- ============================================================================
-- 6. hris_get_public_branding(p_slug text, p_domain text)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.hris_get_public_branding(p_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_comp public.companies;
BEGIN
  v_comp := public.veropsa_resolve_company(p_slug, p_domain);
  IF v_comp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Perusahaan tidak ditemukan.');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_comp.id,
    'slug', v_comp.slug,
    'status', v_comp.status,
    'company_name', COALESCE(v_comp.branding->>'company_name', 'PORTAL PRESENSI'),
    'app_subtitle', COALESCE(v_comp.branding->>'app_subtitle', 'Veropsa People'),
    'primary_color', COALESCE(v_comp.branding->>'primary_color', '#EA580C'),
    'logo_url', COALESCE(v_comp.branding->>'logo_url', ''),
    'admin_wa', COALESCE(v_comp.branding->>'admin_wa', ''),
    'custom_whitelabel', COALESCE((v_comp.features->>'custom_whitelabel')::boolean, false)
  );
END;
$function$
;

-- ============================================================================
-- 7. hris_hr_decide_request(p_req_id uuid, p_decision text)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.hris_hr_decide_request(p_req_id uuid, p_decision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_req RECORD;
  v_emp RECORD;
  v_ts TIMESTAMPTZ;
  v_att RECORD;
  v_d DATE;
  v_end DATE;
BEGIN
  SELECT * INTO v_req FROM public.hris_requests WHERE id = p_req_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'message', 'Pengajuan tidak ditemukan.'); END IF;

  IF NOT (v_req.company_id IN (SELECT public.veropsa_my_company_ids())) THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses ditolak (bukan admin perusahaan ini).');
  END IF;

  UPDATE public.hris_requests SET status = UPPER(p_decision) WHERE id = p_req_id;

  IF UPPER(p_decision) = 'DISETUJUI' THEN
    SELECT * INTO v_emp FROM public.hris_employees WHERE id = v_req.employee_id;

    IF v_req.jenis IN ('IZIN', 'SAKIT', 'CUTI') THEN
      v_d := v_req.tanggal;
      v_end := GREATEST(v_req.tanggal, COALESCE(v_req.tanggal_selesai, v_req.tanggal));
      WHILE v_d <= v_end LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.hris_attendance
          WHERE company_id = v_req.company_id AND employee_id = v_req.employee_id
            AND tanggal = v_d AND status = v_req.jenis
        ) THEN
          INSERT INTO public.hris_attendance (company_id, employee_id, location_id, tanggal, status, keterangan, foto_masuk_url)
          VALUES (v_req.company_id, v_req.employee_id, v_emp.location_id, v_d, v_req.jenis, '[' || v_req.jenis || '] ' || COALESCE(v_req.alasan, ''), v_req.foto_bukti_url);
        END IF;
        v_d := v_d + 1;
      END LOOP;
    ELSIF v_req.jenis = 'LUPA_MASUK' THEN
      v_ts := (v_req.tanggal::text || ' ' || COALESCE(v_req.jam_koreksi::text, '08:00:00') || '+07')::timestamptz;
      INSERT INTO public.hris_attendance (company_id, employee_id, location_id, tanggal, jam_masuk, status, keterangan, foto_masuk_url)
      VALUES (v_req.company_id, v_req.employee_id, v_emp.location_id, v_req.tanggal, v_ts, 'HADIR', '[KOREKSI MASUK] ' || COALESCE(v_req.alasan, ''), v_req.foto_bukti_url);
    ELSIF v_req.jenis = 'LUPA_PULANG' THEN
      v_ts := (v_req.tanggal::text || ' ' || COALESCE(v_req.jam_koreksi::text, '17:00:00') || '+07')::timestamptz;
      SELECT * INTO v_att FROM public.hris_attendance
      WHERE company_id = v_req.company_id AND employee_id = v_req.employee_id AND tanggal = v_req.tanggal
      ORDER BY jam_masuk DESC LIMIT 1;
      IF FOUND THEN
        UPDATE public.hris_attendance
        SET jam_pulang = v_ts, keterangan = COALESCE(keterangan || ' | ', '') || '[KOREKSI PULANG] ' || COALESCE(v_req.alasan, '')
        WHERE id = v_att.id;
      ELSE
        INSERT INTO public.hris_attendance (company_id, employee_id, location_id, tanggal, jam_pulang, status, keterangan)
        VALUES (v_req.company_id, v_req.employee_id, v_emp.location_id, v_req.tanggal, v_ts, 'HADIR', '[KOREKSI PULANG] ' || COALESCE(v_req.alasan, ''));
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$function$
;
