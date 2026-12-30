-- Batch 1C, setelah Batch 1B. Jalankan utuh sebagai pemilik skema.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Supabase umumnya memasang pgcrypto di extensions, PostgreSQL lokal di public.
-- Ikat fungsi ke skema ekstensi sebenarnya tanpa memperlebar search_path.
DO $install$
DECLARE ns name;
BEGIN
  SELECT n.nspname INTO STRICT ns FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
    WHERE e.extname='pgcrypto';
  EXECUTE format($fn$CREATE OR REPLACE FUNCTION public.hris_pin_crypt(value text, salt text DEFAULT NULL)
    RETURNS text LANGUAGE sql VOLATILE SET search_path = public AS $body$
      SELECT %1$I.crypt(value,coalesce(salt,%1$I.gen_salt('bf',10)))
    $body$$fn$, ns);
  EXECUTE format($fn$CREATE OR REPLACE FUNCTION public.hris_session_digest(value text)
    RETURNS bytea LANGUAGE sql IMMUTABLE STRICT SET search_path = public AS $body$
      SELECT %I.digest(value,'sha256')
    $body$$fn$, ns);
  EXECUTE format($fn$CREATE OR REPLACE FUNCTION public.hris_secure_bytes(n integer)
    RETURNS bytea LANGUAGE sql VOLATILE STRICT SET search_path = public AS $body$
      SELECT %I.gen_random_bytes(n)
    $body$$fn$, ns);
END;
$install$;
REVOKE ALL ON FUNCTION public.hris_pin_crypt(text,text), public.hris_session_digest(text),
  public.hris_secure_bytes(integer) FROM PUBLIC,anon,authenticated;

ALTER TABLE public.hris_employees
  ADD COLUMN IF NOT EXISTS pin_hash text,
  ADD COLUMN IF NOT EXISTS pin_must_change boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pin_failed_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pin_locked_until timestamptz,
  ALTER COLUMN pin DROP NOT NULL, ALTER COLUMN pin_code DROP NOT NULL,
  ALTER COLUMN pin DROP DEFAULT, ALTER COLUMN pin_code DROP DEFAULT;

-- Normalisasi hash kosong sebelum mendahulukan PIN lama atas PIN awal.
UPDATE public.hris_employees SET pin_hash=NULL
WHERE pin_hash IS NOT NULL AND pin_hash !~ '[^[:space:]]';

-- Jangan pilih satu dari dua PIN berbeda secara diam-diam.
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.hris_employees WHERE pin_hash IS NULL
     AND pin ~ '[^[:space:]]' AND pin_code ~ '[^[:space:]]' AND trim(pin)<>trim(pin_code)) THEN
    RAISE EXCEPTION 'PIN lama tidak konsisten. Samakan pin dan pin_code untuk baris yang berbeda sebelum migrasi.';
  END IF;
END;
$$;
UPDATE public.hris_employees SET
  pin_hash=coalesce(pin_hash, CASE
    WHEN pin_code ~ '[^[:space:]]' THEN public.hris_pin_crypt(trim(pin_code))
    WHEN pin ~ '[^[:space:]]' THEN public.hris_pin_crypt(trim(pin)) END),
  pin=NULL, pin_code=NULL
WHERE pin IS NOT NULL OR pin_code IS NOT NULL;

-- Jalankan setelah PIN lama diamankan. Perubahan NIK tidak mengganti hash yang ada.
CREATE OR REPLACE FUNCTION public.hris_set_initial_employee_pin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_digits text := regexp_replace(coalesce(NEW.nik_ktp, ''), '\D', '', 'g');
BEGIN
  NEW.pin := NULL;
  NEW.pin_code := NULL;
  IF length(v_digits) >= 6 THEN
    NEW.pin_hash := public.hris_pin_crypt(right(v_digits, 6));
    NEW.pin_must_change := true;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hris_set_initial_employee_pin() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS hris_initial_employee_pin ON public.hris_employees;
CREATE TRIGGER hris_initial_employee_pin BEFORE INSERT OR UPDATE ON public.hris_employees
  FOR EACH ROW WHEN (NEW.pin_hash IS NULL)
  EXECUTE FUNCTION public.hris_set_initial_employee_pin();

-- Gunakan trigger yang sama untuk karyawan tanpa PIN sebelum atau sesudah Batch 1C.
UPDATE public.hris_employees SET pin_must_change=true
WHERE pin_hash IS NULL AND pin IS NULL AND pin_code IS NULL
  AND length(regexp_replace(coalesce(nik_ktp, ''), '\D', '', 'g')) >= 6;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.hris_employees'::regclass
      AND conname='hris_no_plain_pin') THEN
    ALTER TABLE public.hris_employees ADD CONSTRAINT hris_no_plain_pin CHECK (pin IS NULL AND pin_code IS NULL);
  END IF;
END;
$$;

-- Hak seluruh tabel mengalahkan REVOKE per kolom. Pertahankan hak kolom bisnis
-- yang sudah ada, tanpa memberi hak baru atau menonaktifkan RLS.
DO $$
DECLARE grantee_name text; op text; columns_sql text;
  secret_cols text[]:=ARRAY['pin','pin_code','pin_hash','pin_failed_attempts','pin_locked_until','pin_must_change'];
BEGIN
  SELECT string_agg(quote_ident(attname),',') INTO columns_sql FROM pg_attribute
    WHERE attrelid='public.hris_employees'::regclass AND attnum>0 AND NOT attisdropped AND attname<>ALL(secret_cols);
  FOREACH grantee_name IN ARRAY ARRAY['authenticated','anon','PUBLIC'] LOOP
    FOREACH op IN ARRAY ARRAY['SELECT','INSERT','UPDATE'] LOOP
      IF grantee_name='PUBLIC' OR has_table_privilege(grantee_name,'public.hris_employees',op) THEN
        EXECUTE format('REVOKE %s ON public.hris_employees FROM %s',op,grantee_name);
        IF grantee_name='authenticated' THEN
          EXECUTE format('GRANT %s (%s) ON public.hris_employees TO authenticated',op,columns_sql);
        END IF;
      END IF;
      EXECUTE format('REVOKE %s (%s) ON public.hris_employees FROM %s',op,array_to_string(secret_cols,','),grantee_name);
    END LOOP;
  END LOOP;
END;
$$;

CREATE TABLE IF NOT EXISTS public.hris_employee_sessions (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash)=32),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.hris_employees(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS hris_sessions_employee ON public.hris_employee_sessions(employee_id,company_id,expires_at);
ALTER TABLE public.hris_employee_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hris_employee_sessions FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.hris_revoke_employee_sessions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status_kerja IS DISTINCT FROM 'AKTIF' OR NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.pin_hash IS DISTINCT FROM OLD.pin_hash OR NEW.pin_must_change IS DISTINCT FROM OLD.pin_must_change THEN
    UPDATE public.hris_employee_sessions SET revoked_at=clock_timestamp()
      WHERE employee_id=OLD.id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hris_revoke_employee_sessions() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS hris_revoke_employee ON public.hris_employees;
CREATE TRIGGER hris_revoke_employee AFTER UPDATE OF status_kerja,company_id,pin_hash,pin_must_change
  ON public.hris_employees FOR EACH ROW EXECUTE FUNCTION public.hris_revoke_employee_sessions();

-- Kontrak lama p_pin/p_old_pin menerima PIN atau token es1_ (256 bit).
-- Semua jalur mengunci baris yang sama sebelum memeriksa sesi maupun menghitung kegagalan.
CREATE OR REPLACE FUNCTION public.hris_emp_auth(cid uuid, nik text, credential text, allow_change boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  emp public.hris_employees;
  input text:=trim(credential);
  ident text:=nullif(trim(nik),'');
  token_mode boolean:=input ~ '^es1_[0-9a-f]{64}$';
  target uuid;
BEGIN
  IF input IS NULL OR input !~ '[^[:space:]]' OR NOT EXISTS
    (SELECT FROM public.companies WHERE id=cid AND status='ACTIVE') THEN RETURN NULL; END IF;
  IF token_mode THEN
    SELECT employee_id INTO target FROM public.hris_employee_sessions
      WHERE token_hash=public.hris_session_digest(input) AND company_id=cid AND revoked_at IS NULL AND expires_at>clock_timestamp();
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSIF ident IS NULL OR length(input)>72 THEN RETURN NULL;
  END IF;
  SELECT e.* INTO emp FROM public.hris_employees e WHERE e.company_id=cid AND e.status_kerja='AKTIF'
    AND (target IS NULL OR e.id=target)
    AND ((token_mode AND ident IS NULL) OR upper(trim(e.nik_karyawan))=upper(ident) OR trim(e.nik_ktp)=ident)
    ORDER BY e.id LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR emp.pin_hash IS NULL THEN RETURN NULL; END IF;
  IF token_mode THEN
    IF NOT EXISTS (SELECT FROM public.hris_employee_sessions WHERE token_hash=public.hris_session_digest(input)
      AND employee_id=emp.id AND company_id=cid AND expires_at>clock_timestamp() AND revoked_at IS NULL)
      THEN RETURN NULL; END IF;
  ELSE
    IF emp.pin_locked_until>clock_timestamp() THEN RETURN NULL; END IF;
    IF public.hris_pin_crypt(input,emp.pin_hash) IS DISTINCT FROM emp.pin_hash THEN
      UPDATE public.hris_employees SET
        pin_locked_until=CASE WHEN pin_failed_attempts>=4 THEN clock_timestamp()+interval '15 minutes' END,
        pin_failed_attempts=CASE WHEN pin_failed_attempts>=4 THEN 0 ELSE pin_failed_attempts+1 END
        WHERE id=emp.id AND company_id=cid;
      RETURN NULL;
    END IF;
    IF emp.pin_failed_attempts>0 OR emp.pin_locked_until IS NOT NULL THEN
      UPDATE public.hris_employees SET pin_failed_attempts=0,pin_locked_until=NULL WHERE id=emp.id AND company_id=cid;
    END IF;
  END IF;
  IF emp.pin_must_change AND NOT allow_change THEN RETURN NULL; END IF;
  RETURN emp.id;
END;
$$;
REVOKE ALL ON FUNCTION public.hris_emp_auth(uuid,text,text,boolean) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.hris_emp_logout(p_session_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.hris_employee_sessions SET revoked_at=clock_timestamp()
    WHERE token_hash=public.hris_session_digest(p_session_token) AND revoked_at IS NULL;
  RETURN jsonb_build_object('ok',true);
END;
$$;

CREATE OR REPLACE FUNCTION public.hris_hr_reset_employee_pin(p_company_id uuid,p_employee_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE emp public.hris_employees; temp_pin text:=''; digit int;
BEGIN
  SELECT e.* INTO emp FROM public.hris_employees e JOIN public.companies c ON c.id=e.company_id
    WHERE e.company_id=p_company_id AND e.id=p_employee_id AND e.status_kerja='AKTIF' AND c.status='ACTIVE'
      AND public.hr_scope_ok(e.company_id,'karyawan',e.location_id) FOR UPDATE OF e;
  IF NOT FOUND OR auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'message','Akses ditolak atau karyawan tidak aktif.'); END IF;
  LOOP
    temp_pin:='';
    WHILE length(temp_pin)<6 LOOP
      digit:=get_byte(public.hris_secure_bytes(1),0);
      IF digit<250 THEN temp_pin:=temp_pin||(digit%10)::text; END IF;
    END LOOP;
    EXIT WHEN emp.pin_hash IS NULL OR public.hris_pin_crypt(temp_pin,emp.pin_hash)<>emp.pin_hash;
  END LOOP;
  UPDATE public.hris_employees SET pin_hash=public.hris_pin_crypt(temp_pin),pin_must_change=true,
    pin_locked_until=NULL,pin_failed_attempts=0 WHERE id=emp.id AND company_id=p_company_id;
  INSERT INTO public.hris_audit_logs(company_id,actor_user_id,module,action,target_label,details)
    VALUES (p_company_id,auth.uid(),'KARYAWAN','RESET_PIN',emp.nama_lengkap,
      jsonb_build_object('employee_id',emp.id,'location_id',emp.location_id));
  RETURN jsonb_build_object('ok',true,'temporary_pin',temp_pin);
END;
$$;
REVOKE ALL ON FUNCTION public.hris_hr_reset_employee_pin(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hris_hr_reset_employee_pin(uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.hris_emp_login(p_nik text, p_pin text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_comp public.companies;
  v_emp public.hris_employees;
  authenticated_id uuid;
  token text;
  deadline timestamptz;
  v_loc RECORD;
  v_locs JSONB;
  v_active RECORD;
  v_today_done INT;
  v_reqs JSONB;
  v_hist JSONB;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::date;
  v_max_shift INTERVAL;
BEGIN
  IF NULLIF(TRIM(COALESCE(p_pin, '')), '') IS NULL OR p_pin !~ '[^[:space:]]'
     OR (NULLIF(TRIM(p_nik),'') IS NULL AND trim(p_pin) !~ '^es1_[0-9a-f]{64}$') THEN
    RETURN jsonb_build_object('ok',false,'message','NIK dan PIN wajib diisi.');
  END IF;
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak ditemukan.');
  END IF;
  IF v_comp.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses portal perusahaan sedang dinonaktifkan.');
  END IF;
  IF COALESCE((v_comp.features->>'people_presensi')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Modul Presensi belum aktif untuk perusahaan ini.');
  END IF;

  authenticated_id := public.hris_emp_auth(v_comp.id,p_nik,p_pin,true);
  SELECT * INTO v_emp FROM public.hris_employees WHERE id=authenticated_id AND company_id=v_comp.id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok',false,'message',CASE WHEN trim(p_pin) ~ '^es1_[0-9a-f]{64}$'
      THEN 'Sesi berakhir. Silakan masuk kembali.'
      ELSE 'NIK atau PIN tidak valid. Setelah 5 kegagalan, coba lagi dalam 15 menit.' END);
  END IF;
  IF trim(p_pin) ~ '^es1_[0-9a-f]{64}$' THEN
    token:=trim(p_pin);
    SELECT expires_at INTO deadline FROM public.hris_employee_sessions
      WHERE token_hash=public.hris_session_digest(token) AND revoked_at IS NULL AND expires_at>clock_timestamp();
    IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'message','Sesi berakhir.'); END IF;
  ELSE
    DELETE FROM public.hris_employee_sessions WHERE employee_id=v_emp.id AND expires_at<=now();
    token:='es1_'||encode(public.hris_secure_bytes(32),'hex');
    deadline:=clock_timestamp()+CASE WHEN v_emp.pin_must_change THEN interval '15 minutes' ELSE interval '7 days' END;
    INSERT INTO public.hris_employee_sessions(token_hash,company_id,employee_id,expires_at)
      VALUES(public.hris_session_digest(token),v_comp.id,v_emp.id,deadline);
  END IF;
  IF v_emp.pin_must_change THEN
    RETURN jsonb_build_object('ok',true,'session_token',token,'expires_at',deadline,'pin_must_change',true,
      'company',jsonb_build_object('slug',v_comp.slug),
      'employee',jsonb_build_object('nik_karyawan',coalesce(nullif(trim(v_emp.nik_karyawan),''),v_emp.nik_ktp)));
  END IF;

  v_max_shift := CASE WHEN COALESCE(v_emp.is_shift_24h, false) THEN INTERVAL '28 hours' ELSE INTERVAL '16 hours' END;

  SELECT * INTO v_loc FROM public.hris_locations WHERE is_active AND id = v_emp.location_id AND company_id = v_comp.id;

  IF COALESCE((v_comp.features->>'people_multi_lokasi')::boolean, false) AND COALESCE(v_emp.allow_all_locations, false) THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'nama_lokasi', nama_lokasi, 'kota', kota,
      'latitude', latitude, 'longitude', longitude, 'radius_meter', radius_meter
    )), '[]'::jsonb) INTO v_locs FROM public.hris_locations WHERE is_active AND company_id = v_comp.id;
  ELSIF COALESCE((v_comp.features->>'people_multi_lokasi')::boolean, false) THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'nama_lokasi', nama_lokasi, 'kota', kota,
      'latitude', latitude, 'longitude', longitude, 'radius_meter', radius_meter
    )), '[]'::jsonb) INTO v_locs FROM public.hris_locations
    WHERE is_active AND company_id = v_comp.id AND (id = v_emp.location_id OR id = ANY(COALESCE(v_emp.extra_location_ids, ARRAY[]::UUID[])));
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'nama_lokasi', nama_lokasi, 'kota', kota,
      'latitude', latitude, 'longitude', longitude, 'radius_meter', radius_meter
    )), '[]'::jsonb) INTO v_locs FROM public.hris_locations
    WHERE is_active AND company_id = v_comp.id AND id = v_emp.location_id;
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
    'ok', true, 'session_token',token,'expires_at',deadline,'pin_must_change',false,
    'company', jsonb_build_object('id', v_comp.id, 'slug', v_comp.slug, 'status', v_comp.status),
    'features', to_jsonb(v_comp.features)-'people_drive_secret'-'drive_secret',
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
      'drive_configured', EXISTS (SELECT FROM public.hris_drive_private d WHERE d.company_id=v_comp.id AND d.webhook LIKE 'https://script.google.com/%'),
      'storage_provider', v_comp.integrations->>'storage_provider'
    ),
    'active_shift', CASE WHEN v_active.id IS NOT NULL THEN jsonb_build_object('id', v_active.id, 'jam_masuk', v_active.jam_masuk, 'status', v_active.status) ELSE NULL END,
    'today_done', v_today_done,
    'recent_requests', v_reqs,
    'recent_attendance', v_hist
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.hris_emp_change_pin(p_nik text, p_old_pin text, p_new_pin text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_comp public.companies;
  v_emp public.hris_employees;
  authenticated_id uuid;
BEGIN
  IF NULLIF(TRIM(COALESCE(p_old_pin, '')), '') IS NULL OR p_old_pin !~ '[^[:space:]]'
     OR NULLIF(TRIM(p_nik),'') IS NULL THEN
    RETURN jsonb_build_object('ok',false,'message','NIK dan PIN wajib diisi.');
  END IF;
  IF coalesce(length(trim(p_new_pin)),0) NOT BETWEEN 4 AND 12 OR p_new_pin !~ '[^[:space:]]' THEN
    RETURN jsonb_build_object('ok',false,'message','PIN baru harus 4 hingga 12 karakter.');
  END IF;
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak aktif.');
  END IF;

  authenticated_id := public.hris_emp_auth(v_comp.id,p_nik,p_old_pin,true);
  SELECT * INTO v_emp FROM public.hris_employees WHERE id=authenticated_id AND company_id=v_comp.id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'PIN lama salah.');
  END IF;

  IF v_emp.pin_must_change AND trim(p_new_pin) =
      substring(regexp_replace(coalesce(v_emp.nik_ktp, ''), '\D', '', 'g') FROM '[0-9]{6}$') THEN
    RETURN jsonb_build_object('ok',false,'message','PIN pribadi tidak boleh sama dengan 6 digit terakhir NIK KTP.');
  END IF;
  IF public.hris_pin_crypt(trim(p_new_pin),v_emp.pin_hash)=v_emp.pin_hash THEN
    RETURN jsonb_build_object('ok',false,'message','Pilih PIN baru yang berbeda.');
  END IF;
  UPDATE public.hris_employees SET pin_hash=public.hris_pin_crypt(trim(p_new_pin)),
    pin_failed_attempts=0,pin_locked_until=NULL,pin_must_change=false
    WHERE company_id=v_comp.id AND id=v_emp.id;
  RETURN jsonb_build_object('ok',true,'message','PIN diganti. Masuk kembali dengan PIN baru.');
END;
$function$;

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
  v_active RECORD;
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
  IF (p_location_id IS NOT NULL OR (upper(p_tipe)='MASUK' AND v_emp.location_id IS NOT NULL))
    AND NOT EXISTS (SELECT FROM public.hris_locations l WHERE l.id=coalesce(p_location_id,v_emp.location_id)
      AND l.company_id=v_comp.id AND l.is_active AND (v_is_dl OR l.id=v_emp.location_id
        OR ((v_comp.features->>'people_multi_lokasi')::boolean IS TRUE
          AND (v_emp.allow_all_locations OR l.id=ANY(v_emp.extra_location_ids))))) THEN
    RETURN jsonb_build_object('ok',false,'message','Lokasi tidak diizinkan.');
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

  INSERT INTO public.hris_requests (
    company_id, employee_id, jenis, tanggal, tanggal_selesai, jam_koreksi, alasan, foto_bukti_url, status
  ) VALUES (
    v_comp.id, v_emp.id, v_jenis, v_start, v_end,
    NULLIF(TRIM(COALESCE(p_jam, '')), '')::time,
    TRIM(p_alasan), NULLIF(TRIM(COALESCE(p_foto_url, '')), ''), 'PENDING'
  );

  RETURN jsonb_build_object('ok', true);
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

  IF coalesce(upper(p_tipe),'') NOT IN ('MASUK','KELUAR','PULANG')
     OR NOT public.hr_safe_photo(p_foto_url,v_comp.slug,'presensi') THEN
    RETURN jsonb_build_object('ok',false,'message','Tipe atau URL foto tidak valid.');
  END IF;
  IF UPPER(p_tipe) = 'MASUK' THEN
    UPDATE public.hris_attendance SET foto_masuk_url = TRIM(p_foto_url)
    WHERE id = p_att_id AND company_id = v_comp.id AND employee_id = v_emp.id;
  ELSE
    UPDATE public.hris_attendance SET foto_pulang_url = TRIM(p_foto_url)
    WHERE id = p_att_id AND company_id = v_comp.id AND employee_id = v_emp.id;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected = 0 THEN
    RETURN jsonb_build_object('ok',false,'message','Presensi tidak ditemukan.');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

-- Pulihkan sesi tanpa menyimpan NIK di browser. Batas waktu tetap dihitung sejak login PIN.
CREATE OR REPLACE FUNCTION public.hris_emp_resume(p_session_token text,p_company_slug text DEFAULT NULL,p_domain text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF coalesce(p_session_token,'') !~ '^es1_[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok',false,'message','Sesi tidak valid.');
  END IF;
  RETURN public.hris_emp_login(NULL,p_session_token,p_company_slug,p_domain);
END;
$$;
REVOKE ALL ON FUNCTION public.hris_emp_resume(text,text,text), public.hris_emp_logout(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hris_emp_resume(text,text,text), public.hris_emp_logout(text) TO anon, authenticated;

-- Foto, perangkat dan evaluasi memakai pemeriksaan yang sama. Bukti token
-- karyawan berbeda dari token evaluasi publik yang diterbitkan oleh HR.
CREATE OR REPLACE FUNCTION public.hr_photo_context(p_slug text,p_category text,p_proof jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.companies; e public.hris_employees; loc uuid; legacy boolean:=false;
  pin_input text:=nullif(trim(coalesce(p_proof->>'session_token',p_proof->>'pin')),''); nik_input text:=nullif(trim(p_proof->>'nik'),'');
BEGIN
  SELECT * INTO c FROM public.companies WHERE slug=p_slug AND status='ACTIVE';
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_category='saran_publik' THEN
    SELECT id INTO loc FROM public.hris_locations WHERE company_id=c.id AND is_active AND
      (id::text=p_proof->>'code' OR upper(kode_lokasi)=upper(nullif(trim(p_proof->>'code'),'')));
  ELSIF p_category='evaluasi' AND p_proof ? 'token' THEN
    SELECT t.location_id INTO loc FROM public.os_eval_tokens t JOIN public.os_eval_periods p
      ON p.id=t.period_id AND p.company_id=t.company_id
      WHERE t.company_id=c.id AND t.token=nullif(trim(p_proof->>'token'),'') AND t.used_at IS NULL
        AND t.revoked_at IS NULL AND t.expires_at>now() AND p.status='open'
        AND public.os_period_includes_location(p.target_location_ids,t.location_id);
  ELSIF p_category='insiden' THEN
    SELECT location_id INTO loc FROM public.hris_employees WHERE company_id=c.id AND id::text=p_proof->>'target'
      AND public.hr_scope_ok(c.id,'evaluasi',location_id);
  ELSIF p_category IN ('presensi','pengajuan','evaluasi') AND pin_input ~ '[^[:space:]]' THEN
    IF nik_input IS NULL OR (p_proof ? 'session_token' AND pin_input !~ '^es1_[0-9a-f]{64}$') THEN RETURN NULL; END IF;
    SELECT * INTO e FROM public.hris_employees WHERE company_id=c.id
      AND id=(SELECT public.hris_emp_auth(c.id,nik_input,pin_input));
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_proof ? 'read_key' THEN
      SELECT EXISTS (SELECT FROM public.hris_photo_legacy WHERE company_id=c.id AND employee_id=e.id
        AND object_key=p_proof->>'read_key') INTO legacy;
      RETURN jsonb_build_object('company_id',c.id,'employee_id',e.id,'legacy',legacy,'read_only',true);
    ELSIF p_category='presensi' AND (c.features->>'people_presensi')::boolean THEN
      SELECT coalesce(a.location_id,e.location_id) INTO loc FROM public.hris_attendance a
        WHERE a.company_id=c.id AND a.employee_id=e.id AND a.id::text=p_proof->>'attendance';
      IF NOT FOUND THEN RETURN NULL; END IF;
    ELSIF p_category='pengajuan' AND (c.features->>'people_pengajuan')::boolean THEN
      loc:=e.location_id;
    ELSIF p_category='evaluasi' AND e.is_korlap THEN
      SELECT m.location_id INTO loc FROM public.os_korlap_members k JOIN public.hris_employees m
        ON m.id=k.member_id AND m.company_id=k.company_id
        WHERE k.company_id=c.id AND k.korlap_id=e.id AND m.id::text=p_proof->>'target';
      IF NOT FOUND THEN RETURN NULL; END IF;
    ELSE RETURN NULL;
    END IF;
  ELSE RETURN NULL;
  END IF;
  IF loc IS NULL AND e.id IS NULL THEN RETURN NULL; END IF;
  IF loc IS NOT NULL AND NOT EXISTS(SELECT FROM public.hris_locations WHERE id=loc AND company_id=c.id) THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('company_id',c.id,'employee_id',e.id,'location_id',loc,
    'provider',coalesce(c.features->>'storage_provider',c.integrations->>'storage_provider','google_apps_script'));
END;
$$;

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
    AND e.id=(SELECT public.hris_emp_auth(v_cid,v_nik,v_pin))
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
    AND e.id=(SELECT public.hris_emp_auth(v_cid,v_nik,v_pin))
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
    AND e.id=(SELECT public.hris_emp_auth(v_cid,v_nik,v_pin))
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
    AND e.id=(SELECT public.hris_emp_auth(v_cid,v_nik,v_pin))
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
    AND e.id=(SELECT public.hris_emp_auth(v_cid,v_nik,v_pin))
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

-- Provisi Auth dan pemberian peran bukan satu transaksi. Kunci perusahaan,
-- cocokkan UID dan email, lalu ulangi hanya bila akses belum tersimpan.
CREATE OR REPLACE FUNCTION public.hr_admin_finish_provision(
  p_company_id uuid, p_user_id uuid, p_email text, p_display_name text,
  p_role text, p_permissions jsonb, p_is_active boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE actor jsonb; existing public.user_roles;
BEGIN
  PERFORM 1 FROM public.companies c WHERE c.id=p_company_id AND c.status='ACTIVE'
    AND EXISTS (SELECT FROM public.user_roles r WHERE r.company_id=c.id AND r.user_id=auth.uid() AND r.is_active)
    FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"ok":false}'::jsonb; END IF;
  actor:=public.hr_admin_get_my_access(p_company_id);
  IF NOT public.hr_can_delegate(actor,p_role,p_permissions) THEN RETURN '{"ok":false}'::jsonb; END IF;
  PERFORM 1 FROM auth.users u WHERE u.id=p_user_id AND lower(u.email)=lower(trim(p_email)) FOR SHARE;
  IF NOT FOUND OR (SELECT count(*) FROM auth.users WHERE lower(email)=lower(trim(p_email)))<>1
    THEN RETURN '{"ok":false}'::jsonb; END IF;
  SELECT * INTO existing FROM public.user_roles WHERE company_id=p_company_id AND user_id=p_user_id;
  IF FOUND THEN
    IF existing.role=p_role AND existing.permissions=p_permissions AND existing.is_active=p_is_active
      AND existing.display_name IS NOT DISTINCT FROM nullif(trim(p_display_name),'') THEN
      RETURN jsonb_build_object('ok',true,'user_id',p_user_id,'unchanged',true);
    END IF;
    RETURN '{"ok":false,"code":"EDIT_EXISTING"}'::jsonb;
  END IF;
  RETURN public.hr_admin_upsert_user_by_email(p_company_id,p_email,p_role,p_display_name,p_permissions,p_is_active);
END;
$$;
REVOKE ALL ON FUNCTION public.hr_admin_finish_provision(uuid,uuid,text,text,text,jsonb,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hr_admin_finish_provision(uuid,uuid,text,text,text,jsonb,boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
