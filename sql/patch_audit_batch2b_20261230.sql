-- Batch 2B sesudah 2A. RPC karyawan tetap kompatibel. Penilaian cepat memakai kontrak berbobot.
BEGIN;
CREATE INDEX IF NOT EXISTS hris_att_recent_emp ON public.hris_attendance(company_id,employee_id,jam_masuk DESC);
CREATE INDEX IF NOT EXISTS hris_req_recent_emp ON public.hris_requests(company_id,employee_id,created_at DESC);

CREATE OR REPLACE FUNCTION public.hris_emp_submit_attendance(p_nik text, p_pin text, p_tipe text, p_lat double precision, p_lng double precision, p_jarak integer, p_foto_url text, p_keterangan text DEFAULT NULL::text, p_location_id uuid DEFAULT NULL::uuid, p_face_status text DEFAULT 'DISABLED'::text, p_face_distance double precision DEFAULT NULL::double precision, p_new_descriptor jsonb DEFAULT NULL::jsonb, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_comp public.companies;
  v_emp public.hris_employees;
  authenticated_id uuid;
  v_now TIMESTAMPTZ := NOW();
  v_today DATE := (v_now AT TIME ZONE 'Asia/Jakarta')::date;
  v_status TEXT := 'HADIR';
  v_active public.hris_attendance;
  v_loc public.hris_locations;
  v_distance double precision;
  v_max_shift INTERVAL;
  v_att_id UUID;
  v_is_dl BOOLEAN := (p_keterangan IS NOT NULL AND p_keterangan LIKE '[DINAS LUAR]%');
BEGIN
  IF NULLIF(TRIM(COALESCE(p_pin, '')), '') IS NULL OR p_pin !~ '[^[:space:]]'
     OR NULLIF(TRIM(p_nik),'') IS NULL THEN
    RETURN jsonb_build_object('ok',false,'message','NIK dan PIN wajib diisi.');
  END IF;
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak aktif.');
  END IF;
  IF COALESCE((v_comp.features->>'people_presensi')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Modul Presensi tidak aktif.');
  END IF;
  IF v_is_dl AND COALESCE((v_comp.features->>'people_dinas_luar')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Fitur Dinas Luar tidak aktif untuk perusahaan ini.');
  END IF;

  authenticated_id := public.hris_emp_auth(v_comp.id,p_nik,p_pin);
  SELECT * INTO v_emp FROM public.hris_employees WHERE id=authenticated_id AND company_id=v_comp.id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi tidak valid. Silakan login ulang.');
  END IF;

  IF nullif(trim(p_foto_url),'') IS NOT NULL AND NOT public.hr_safe_photo(p_foto_url,v_comp.slug,'presensi') THEN
    RETURN jsonb_build_object('ok',false,'message','URL foto tidak valid.');
  END IF;
  IF coalesce(upper(p_tipe),'') NOT IN ('MASUK','KELUAR') THEN
    RETURN jsonb_build_object('ok',false,'message','Tipe presensi tidak valid.');
  END IF;
  -- hris_emp_auth menahan FOR UPDATE pada karyawan sampai transaksi selesai.
  -- Gunakan jam setelah mendapatkan kunci, termasuk jika ada retry yang menunggu.
  v_now:=clock_timestamp();
  v_today:=(v_now AT TIME ZONE 'Asia/Jakarta')::date;
  IF p_lat IS NULL OR p_lng IS NULL OR NOT (p_lat BETWEEN -90 AND 90 AND p_lng BETWEEN -180 AND 180) THEN
    RETURN jsonb_build_object('ok',false,'message','Koordinat GPS tidak valid.');
  END IF;
  IF v_is_dl AND length(trim(substr(p_keterangan,length('[DINAS LUAR]')+1))) < 10 THEN
    RETURN jsonb_build_object('ok',false,'message','Lengkapi keterangan Dinas Luar.');
  END IF;
  SELECT * INTO v_loc FROM public.hris_locations l
    WHERE l.id=coalesce(p_location_id,v_emp.location_id) AND l.company_id=v_comp.id AND l.is_active
      AND (l.id=v_emp.location_id OR ((v_comp.features->>'people_multi_lokasi')::boolean IS TRUE
        AND (v_emp.allow_all_locations OR l.id=ANY(v_emp.extra_location_ids)))) FOR SHARE;
  IF NOT FOUND AND (NOT v_is_dl OR p_location_id IS NOT NULL) THEN
    RETURN jsonb_build_object('ok',false,'message','Lokasi tidak diizinkan.');
  END IF;
  -- Haversine, meter. p_jarak hanya untuk kompatibilitas klien lama.
  IF v_loc.latitude BETWEEN -90 AND 90 AND v_loc.longitude BETWEEN -180 AND 180 THEN
    v_distance:=12742000.0 * asin(sqrt(least(1.0,greatest(0.0,
      sin(radians(p_lat-v_loc.latitude)/2)^2 + cos(radians(p_lat))*cos(radians(v_loc.latitude))
      * sin(radians(p_lng-v_loc.longitude)/2)^2))));
  END IF;
  IF NOT v_is_dl AND (v_distance IS NULL OR coalesce(v_loc.radius_meter,0)<=0 OR v_distance>v_loc.radius_meter) THEN
    RETURN jsonb_build_object('ok',false,'message','GPS di luar radius atau titik lokasi belum valid.');
  END IF;

  v_max_shift := CASE WHEN COALESCE(v_emp.is_shift_24h, false) THEN INTERVAL '28 hours' ELSE INTERVAL '16 hours' END;
  SELECT * INTO v_active FROM public.hris_attendance
    WHERE company_id=v_comp.id AND employee_id=v_emp.id AND jam_masuk IS NOT NULL
    ORDER BY jam_masuk DESC, id DESC LIMIT 1 FOR UPDATE;
  IF v_active.jam_masuk > v_now THEN
    RETURN jsonb_build_object('ok',false,'message','Jam masuk tidak valid. Hubungi HR.');
  END IF;
  -- Hanya aksi terakhir yang sama dalam dua menit. Masuk setelah pulang tetap sah.
  IF (upper(p_tipe)='MASUK' AND v_active.jam_pulang IS NULL AND v_active.jam_masuk>=v_now-interval '2 minutes'
      AND v_active.location_id IS NOT DISTINCT FROM v_loc.id AND (v_active.status='DINAS_LUAR')=v_is_dl)
    OR (upper(p_tipe)='KELUAR' AND v_active.jam_pulang BETWEEN v_now-interval '2 minutes' AND v_now) THEN
    RETURN jsonb_build_object('ok',true,'attendance_id',v_active.id,'duplicate',true,
      'photo_attached',nullif(CASE WHEN upper(p_tipe)='MASUK' THEN v_active.foto_masuk_url ELSE v_active.foto_pulang_url END,'') IS NOT NULL);
  END IF;
  IF upper(p_tipe)='MASUK' AND v_active.jam_pulang IS NULL AND v_active.jam_masuk>=v_now-v_max_shift THEN
    RETURN jsonb_build_object('ok',false,'message','Anda masih punya shift aktif. Presensi Pulang dulu.');
  ELSIF upper(p_tipe)='KELUAR' AND (v_active.id IS NULL OR v_active.jam_pulang IS NOT NULL
      OR v_active.jam_masuk<v_now-v_max_shift) THEN
    RETURN jsonb_build_object('ok',false,'message','Tidak ada shift aktif dalam batas waktu. Ajukan koreksi ke HR.');
  END IF;
  IF p_new_descriptor IS NOT NULL AND v_emp.face_descriptor IS NULL THEN
    UPDATE public.hris_employees SET face_descriptor = p_new_descriptor WHERE id = v_emp.id;
  END IF;

  IF UPPER(p_tipe) = 'MASUK' THEN
    IF v_is_dl THEN v_status := 'DINAS_LUAR'; END IF;
    INSERT INTO public.hris_attendance (
      company_id, employee_id, location_id, tanggal, jam_masuk, lat_masuk, lng_masuk,
      jarak_masuk_meter, foto_masuk_url, status, keterangan,
      face_status, face_status_masuk, face_distance
    ) VALUES (
      v_comp.id, v_emp.id, v_loc.id, v_today, v_now, p_lat, p_lng,
      round(v_distance)::integer, NULLIF(TRIM(COALESCE(p_foto_url, '')), ''), v_status, NULLIF(TRIM(COALESCE(p_keterangan, '')), ''),
      COALESCE(p_face_status, 'DISABLED'), COALESCE(p_face_status, 'DISABLED'), p_face_distance
    ) RETURNING id INTO v_att_id;
  ELSIF UPPER(p_tipe) = 'KELUAR' THEN
    v_att_id := v_active.id;
    UPDATE public.hris_attendance
    SET jam_pulang = v_now, lat_pulang = p_lat, lng_pulang = p_lng, jarak_pulang_meter = round(v_distance)::integer,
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
$function$;

CREATE OR REPLACE FUNCTION public.hris_emp_submit_request(p_nik text, p_pin text, p_jenis text, p_tanggal text, p_jam text DEFAULT ''::text, p_alasan text DEFAULT ''::text, p_foto_url text DEFAULT ''::text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text, p_tanggal_selesai text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_comp public.companies;
  v_emp public.hris_employees;
  authenticated_id uuid;
  v_jenis TEXT := UPPER(TRIM(p_jenis));
  v_start DATE;
  v_end DATE;
  v_req public.hris_requests;
  v_time time;
  v_now timestamptz;
BEGIN
  IF NULLIF(TRIM(COALESCE(p_pin, '')), '') IS NULL OR p_pin !~ '[^[:space:]]'
     OR NULLIF(TRIM(p_nik),'') IS NULL THEN
    RETURN jsonb_build_object('ok',false,'message','NIK dan PIN wajib diisi.');
  END IF;
  IF v_jenis IS NULL OR v_jenis NOT IN ('IZIN','SAKIT','CUTI','LUPA_MASUK','LUPA_PULANG') THEN
    RETURN jsonb_build_object('ok',false,'message','Jenis pengajuan tidak valid.');
  END IF;
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak aktif.');
  END IF;
  IF COALESCE((v_comp.features->>'people_pengajuan')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Modul Pengajuan Izin tidak aktif.');
  END IF;

  authenticated_id := public.hris_emp_auth(v_comp.id,p_nik,p_pin);
  SELECT * INTO v_emp FROM public.hris_employees WHERE id=authenticated_id AND company_id=v_comp.id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi tidak valid.');
  END IF;

  IF nullif(trim(p_foto_url),'') IS NOT NULL AND NOT public.hr_safe_photo(p_foto_url,v_comp.slug,'pengajuan') THEN
    RETURN jsonb_build_object('ok',false,'message','URL foto tidak valid.');
  END IF;
  v_start := p_tanggal::date;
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

  v_now:=clock_timestamp();
  v_time:=nullif(trim(p_jam),'')::time;
  SELECT * INTO v_req FROM public.hris_requests
    WHERE company_id=v_comp.id AND employee_id=v_emp.id AND jenis=v_jenis
      AND tanggal=v_start AND coalesce(tanggal_selesai,tanggal)=v_end
      AND jam_koreksi IS NOT DISTINCT FROM v_time AND coalesce(alasan,'')=coalesce(trim(p_alasan),'')
      AND created_at BETWEEN v_now-interval '2 minutes' AND v_now
    ORDER BY created_at DESC,id DESC LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok',true,'request_id',v_req.id,'duplicate',true,
      'photo_attached',nullif(v_req.foto_bukti_url,'') IS NOT NULL);
  END IF;
  INSERT INTO public.hris_requests (
    company_id, employee_id, jenis, tanggal, tanggal_selesai, jam_koreksi, alasan, foto_bukti_url, status, created_at
  ) VALUES (
    v_comp.id, v_emp.id, v_jenis, v_start, v_end,
    v_time, TRIM(p_alasan), NULLIF(TRIM(COALESCE(p_foto_url, '')), ''), 'PENDING',v_now
  ) RETURNING * INTO v_req;

  RETURN jsonb_build_object('ok',true,'request_id',v_req.id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.hris_emp_attach_photo(p_nik text, p_pin text, p_att_id uuid, p_tipe text, p_foto_url text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_comp public.companies;
  v_emp public.hris_employees;
  authenticated_id uuid;
  affected integer;
BEGIN
  IF NULLIF(TRIM(COALESCE(p_pin, '')), '') IS NULL OR p_pin !~ '[^[:space:]]'
     OR NULLIF(TRIM(p_nik),'') IS NULL THEN
    RETURN jsonb_build_object('ok',false,'message','NIK dan PIN wajib diisi.');
  END IF;
  IF p_att_id IS NULL OR NULLIF(TRIM(COALESCE(p_foto_url, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Data foto kosong.');
  END IF;

  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal tidak aktif.');
  END IF;

  authenticated_id := public.hris_emp_auth(v_comp.id,p_nik,p_pin);
  SELECT * INTO v_emp FROM public.hris_employees WHERE id=authenticated_id AND company_id=v_comp.id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi tidak valid.');
  END IF;

  -- p_att_id memuat request_id untuk bukti pengajuan. Jangan timpa bukti lama.
  IF upper(p_tipe)='PENGAJUAN' THEN
    IF (v_comp.features->>'people_pengajuan')::boolean IS NOT TRUE
      OR NOT public.hr_safe_photo(p_foto_url,v_comp.slug,'pengajuan') THEN
      RETURN jsonb_build_object('ok',false,'message','Bukti pengajuan tidak valid.');
    END IF;
    UPDATE public.hris_requests SET foto_bukti_url=trim(p_foto_url)
      WHERE id=p_att_id AND company_id=v_comp.id AND employee_id=v_emp.id
        AND (foto_bukti_url=trim(p_foto_url) OR (status='PENDING' AND nullif(foto_bukti_url,'') IS NULL));
    RETURN jsonb_build_object('ok',FOUND);
  END IF;
  IF (v_comp.features->>'people_presensi')::boolean IS NOT TRUE
     OR coalesce(upper(p_tipe),'') NOT IN ('MASUK','KELUAR','PULANG')
     OR NOT public.hr_safe_photo(p_foto_url,v_comp.slug,'presensi') THEN
    RETURN jsonb_build_object('ok',false,'message','Tipe atau URL foto tidak valid.');
  END IF;
  IF UPPER(p_tipe) = 'MASUK' THEN
    UPDATE public.hris_attendance SET foto_masuk_url = TRIM(p_foto_url)
    WHERE id=p_att_id AND company_id=v_comp.id AND employee_id=v_emp.id AND jam_masuk IS NOT NULL
      AND (nullif(foto_masuk_url,'') IS NULL OR foto_masuk_url=trim(p_foto_url));
  ELSE
    UPDATE public.hris_attendance SET foto_pulang_url = TRIM(p_foto_url)
    WHERE id=p_att_id AND company_id=v_comp.id AND employee_id=v_emp.id AND jam_pulang IS NOT NULL
      AND (nullif(foto_pulang_url,'') IS NULL OR foto_pulang_url=trim(p_foto_url));
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected = 0 THEN
    RETURN jsonb_build_object('ok',false,'message','Presensi tidak ditemukan.');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

-- Populasi yang sama dengan finalisasi 2A, termasuk hari masuk dan keluar.
CREATE OR REPLACE FUNCTION public.hr_pejabat_eligible(e public.hris_employees, start_day date, end_day date)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT (e.kategori='OS' OR e.is_korlap)
    AND (e.status_kerja='AKTIF' OR e.tanggal_keluar IS NOT NULL)
    AND coalesce(e.tanggal_masuk,'-infinity'::date)<=end_day
    AND coalesce(e.tanggal_keluar,'infinity'::date)>=start_day;
$$;
REVOKE ALL ON FUNCTION public.hr_pejabat_eligible(public.hris_employees,date,date) FROM PUBLIC,anon,authenticated;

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
    ) ORDER BY coalesce(e.is_korlap,false) DESC,e.nama_lengkap,e.id
  ), '[]'::jsonb)
  INTO v_emps
  FROM public.hris_employees e
  WHERE e.company_id = v_tok.company_id
    AND e.location_id = v_tok.location_id
    AND public.hr_pejabat_eligible(e,v_period.start_date,v_period.end_date);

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
    'employee_count',jsonb_array_length(v_emps),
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
    AND public.os_period_includes_location(p.target_location_ids, v_tok.location_id) FOR SHARE OF p;
  IF v_period.id IS NULL OR v_period.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Periode penilaian sudah difinalisasi oleh HR.');
  END IF;

  v_criteria_os := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_os');
  v_criteria_korlap := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_korlap');
  v_is_late := ((now() AT TIME ZONE 'Asia/Jakarta')::date > v_period.cut_off_date);

  PERFORM 1 FROM public.hris_employees e WHERE e.company_id=v_tok.company_id
    AND e.location_id=v_tok.location_id ORDER BY e.id FOR SHARE;
  IF EXISTS (
    WITH required AS (
      SELECT e.id FROM public.hris_employees e WHERE e.company_id=v_tok.company_id
        AND e.location_id=v_tok.location_id AND public.hr_pejabat_eligible(e,v_period.start_date,v_period.end_date)
    ), supplied AS (
      SELECT item->>'employee_id' AS id,count(*) AS n FROM jsonb_array_elements(p_items) item GROUP BY 1
    )
    SELECT FROM required r FULL JOIN supplied s ON r.id::text=s.id
      WHERE r.id IS NULL OR s.id IS NULL OR s.n<>1
  ) THEN
    RETURN jsonb_build_object('ok',false,'message','Daftar personel berubah, ganda atau belum lengkap. Muat ulang tautan.');
  END IF;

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
      AND public.hr_pejabat_eligible(e,v_period.start_date,v_period.end_date)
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

-- /penilaian: tautan lama tetap berupa daftar eksplisit atau lokasi.
-- Nama penilai bukan identitas Korlap. FK membatasi penghapusan agar cakupan tidak melebar.
ALTER TABLE public.os_quick_eval_links ADD COLUMN IF NOT EXISTS korlap_id uuid
  REFERENCES public.hris_employees(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION public.hr_quick_member(c uuid, leader uuid, member_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT leader IS NULL OR EXISTS (
    SELECT FROM public.os_korlap_members m JOIN public.hris_employees k
      ON k.id=m.korlap_id AND k.company_id=m.company_id AND k.is_korlap AND k.status_kerja='AKTIF'
    WHERE m.company_id=c AND m.korlap_id=leader AND m.member_id=$3 AND m.member_id<>leader);
$$;
REVOKE ALL ON FUNCTION public.hr_quick_member(uuid,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hr_quick_member(uuid,uuid,uuid) TO authenticated;

DROP POLICY IF EXISTS hr_quick_leader ON public.os_quick_eval_links;
CREATE POLICY hr_quick_leader ON public.os_quick_eval_links AS RESTRICTIVE FOR ALL TO authenticated
  USING (korlap_id IS NULL OR public.hr_eval_employee(company_id,korlap_id))
  WITH CHECK (korlap_id IS NULL OR (employee_ids IS NULL AND public.hr_eval_employee(company_id,korlap_id)
    AND (NOT is_active OR EXISTS (SELECT FROM public.hris_employees k WHERE k.id=os_quick_eval_links.korlap_id
      AND k.company_id=os_quick_eval_links.company_id AND k.is_korlap AND k.status_kerja='AKTIF'))));
DROP POLICY IF EXISTS hr_quick_team ON public.os_quick_eval_entries;
CREATE POLICY hr_quick_team ON public.os_quick_eval_entries AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT FROM public.os_quick_eval_links q WHERE q.id=os_quick_eval_entries.link_id
    AND q.company_id=os_quick_eval_entries.company_id AND public.hr_quick_member(q.company_id,q.korlap_id,os_quick_eval_entries.employee_id)));

-- Pulihkan kontrak berbobot standalone_quick_eval bila patch Korlap lama dipasang terakhir.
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

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.os_quick_eval_entries'::regclass
      AND conname='quick_eval_weighted_check' AND contype='c') THEN
    RETURN;
  END IF;
  ALTER TABLE public.os_quick_eval_entries ADD CONSTRAINT quick_eval_weighted_check CHECK (
    (weighted_score IS NULL AND NOT is_top_candidate AND
      avg_score = (score_disiplin + score_kualitas + score_tanggung_jawab + score_sikap + score_kerjasama) / 5.0)
    OR (weighted_score IS NOT NULL AND
      num_nonnulls(score_etika, score_sop, score_khusus_1, score_khusus_2, score_khusus_3) = 5 AND
      avg_score = (15 * (score_disiplin + score_tanggung_jawab) +
        10 * (score_etika + score_kerjasama + score_sop + score_khusus_2 + score_khusus_3) +
        20 * score_khusus_1) / 100.0 AND weighted_score = round(avg_score * 20, 2))
  );
END;
$$;

-- Semua penulisan nilai melalui RPC agar kuota dan validasi tidak bisa dilewati.
REVOKE INSERT, UPDATE ON public.os_quick_eval_entries FROM authenticated;
DROP FUNCTION IF EXISTS public.os_quick_eval_submit_entry(text,uuid,text,text,integer,integer,integer,integer,integer,text,text);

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
        AND public.hr_quick_member(q.company_id,q.korlap_id,e.id)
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
      'scope_type',CASE WHEN q.korlap_id IS NOT NULL THEN 'korlap'
        WHEN cardinality(q.employee_ids)>0 THEN 'specific' ELSE 'location' END,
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
    AND public.hr_quick_member(q.company_id,q.korlap_id,e.id)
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
  SELECT count(*), array_agg(a.employee_id) FILTER (WHERE a.weighted_score BETWEEN 20 AND 100)
    INTO total, evaluated
  FROM public.hris_employees e
  JOIN public.hris_locations l ON l.id = e.location_id AND l.company_id = e.company_id
  LEFT JOIN public.os_quick_eval_entries a ON a.link_id = q.id AND a.company_id = q.company_id
    AND a.employee_id = e.id AND a.location_id = ANY(q.location_ids)
  WHERE e.company_id = q.company_id AND e.status_kerja = 'AKTIF' AND e.location_id = ANY(q.location_ids)
    AND public.hr_quick_member(q.company_id,q.korlap_id,e.id)
        AND (coalesce(cardinality(q.employee_ids), 0) = 0 OR e.id = ANY(q.employee_ids));
  IF total = 0 OR cardinality(evaluated) IS DISTINCT FROM total OR NOT (ids <@ evaluated) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Periksa anggota dan lengkapi penilaian berbobot untuk semua anggota, termasuk data lama.');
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

NOTIFY pgrst, 'reload schema';
COMMIT;
