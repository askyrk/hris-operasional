-- Batch 2A sesudah 1C. Seluruh perubahan diterapkan dalam satu transaksi.
BEGIN;
-- Ikuti grant kolom 1C hanya untuk kolom yang baru dibuat.
DO $$
DECLARE col text; op text;
BEGIN
  FOREACH col IN ARRAY ARRAY['tanggal_masuk','tanggal_keluar'] LOOP
    IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.hris_employees'::regclass
                   AND attname=col AND NOT attisdropped) THEN
      EXECUTE format('ALTER TABLE public.hris_employees ADD COLUMN %I date',col);
      FOREACH op IN ARRAY ARRAY['SELECT','INSERT','UPDATE'] LOOP
        IF has_column_privilege('authenticated','public.hris_employees','nama_lengkap',op) THEN
          EXECUTE format('GRANT %s (%I) ON public.hris_employees TO authenticated',op,col);
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END $$;

-- Hanya RPC yang boleh menyelesaikan periode dan menulis snapshot. Guard 1B tetap aktif.
DROP POLICY IF EXISTS hr_create_open ON public.os_eval_periods;
CREATE POLICY hr_create_open ON public.os_eval_periods AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (status='open' AND finalized_at IS NULL AND finalized_by IS NULL);
DROP POLICY IF EXISTS hr_open_only ON public.os_eval_periods;
CREATE POLICY hr_open_only ON public.os_eval_periods AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (status='open') WITH CHECK (status='open' AND finalized_at IS NULL AND finalized_by IS NULL);
REVOKE INSERT,UPDATE,DELETE ON public.os_eval_snapshots FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.hr_finalize_eval_period(
  p_company_id uuid, p_period_id uuid, p_snapshots jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  p public.os_eval_periods;
  actor uuid := auth.uid();
  stamp timestamptz;
  n int;
BEGIN
  IF actor IS NULL OR NOT public.hr_scope_ok(p_company_id,'evaluasi',NULL,'finalize_eval',true)
    THEN RAISE EXCEPTION 'Akses ditolak' USING ERRCODE='42501'; END IF;
  SELECT * INTO p FROM public.os_eval_periods
    WHERE id=p_period_id AND company_id=p_company_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_eval_targets(p_company_id,p.target_location_ids,true,'finalize_eval')
    THEN RAISE EXCEPTION 'Periode di luar cakupan' USING ERRCODE='42501'; END IF;
  IF p.status IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'Periode sudah final'; END IF;
  IF jsonb_typeof(p_snapshots) IS DISTINCT FROM 'array' OR jsonb_array_length(p_snapshots)=0
    THEN RAISE EXCEPTION 'Snapshot kosong'; END IF;

  -- Bekukan baris personel. Tanggal masuk dan hari kerja terakhir bersifat inklusif.
  PERFORM 1 FROM public.hris_employees WHERE company_id=p_company_id ORDER BY id FOR SHARE;
  IF EXISTS (
    WITH required AS (
      SELECT e.id, e.location_id, coalesce(e.is_korlap,false) AS korlap
      FROM public.hris_employees e
      WHERE e.company_id=p_company_id AND (e.kategori='OS' OR e.is_korlap)
        AND (e.status_kerja='AKTIF' OR e.tanggal_keluar IS NOT NULL)
        AND coalesce(e.tanggal_masuk,'-infinity'::date)<=p.end_date
        AND coalesce(e.tanggal_keluar,'infinity'::date)>=p.start_date
        AND public.os_period_includes_location(p.target_location_ids,e.location_id)
    ), supplied AS (
      SELECT s.*, count(*) OVER (PARTITION BY employee_id) AS copies
      FROM jsonb_to_recordset(p_snapshots) s(company_id uuid,period_id uuid,employee_id uuid,
        location_id uuid,is_korlap_snapshot boolean)
    )
    SELECT FROM required e FULL JOIN supplied s ON e.id=s.employee_id
    WHERE e.id IS NULL OR s.employee_id IS NULL OR s.copies<>1
      OR s.company_id IS DISTINCT FROM p_company_id OR s.period_id IS DISTINCT FROM p_period_id
      OR s.location_id IS DISTINCT FROM e.location_id OR s.is_korlap_snapshot IS DISTINCT FROM e.korlap
      OR NOT public.hr_scope_ok(p_company_id,'evaluasi',e.location_id,'finalize_eval')
  ) THEN RAISE EXCEPTION 'Daftar snapshot tidak sesuai cakupan periode'; END IF;

  stamp:=clock_timestamp();
  -- Bersihkan sisa finalisasi parsial versi lama hanya pada periode yang masih terbuka.
  DELETE FROM public.os_eval_snapshots WHERE company_id=p_company_id AND period_id=p_period_id;
  INSERT INTO public.os_eval_snapshots(company_id,period_id,employee_id,location_id,is_korlap_snapshot,
    score_presensi,score_korlap,score_korlap_compliance,score_pejabat,score_member_feedback,
    hr_adjustment,hr_note,final_score,weights_used,completeness_label,has_red_flag,red_flag_detail,
    recommendation,attendance_meta,incident_summary,finalized_at,finalized_by)
  SELECT p_company_id,p_period_id,s.employee_id,s.location_id,s.is_korlap_snapshot,
    s.score_presensi,s.score_korlap,s.score_korlap_compliance,s.score_pejabat,s.score_member_feedback,
    s.hr_adjustment,s.hr_note,s.final_score,s.weights_used,s.completeness_label,s.has_red_flag,s.red_flag_detail,
    s.recommendation,s.attendance_meta,s.incident_summary,stamp,actor
  FROM jsonb_populate_recordset(NULL::public.os_eval_snapshots,p_snapshots) s;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>jsonb_array_length(p_snapshots) THEN RAISE EXCEPTION 'Snapshot tidak lengkap'; END IF;
  UPDATE public.os_eval_periods SET status='finalized', finalized_at=stamp, finalized_by=actor, updated_at=stamp
    WHERE company_id=p_company_id AND id=p_period_id AND status='open';
  IF NOT FOUND THEN RAISE EXCEPTION 'Periode berubah'; END IF;
  INSERT INTO public.hris_audit_logs(company_id,actor_user_id,module,action,target_label,details)
    VALUES(p_company_id,actor,'EVALUASI','FINALIZE_PERIOD',p.nama_periode,
      jsonb_build_object('period_id',p.id,'employees_count',n));
  RETURN jsonb_build_object('ok',true,'period_id',p.id,'count',n);
END;
$$;

-- Relasi lama hanya salinan untuk pembaca lama, tidak pernah diimpor sebagai penugasan.
CREATE OR REPLACE FUNCTION public.hr_refresh_legacy_korlap(c uuid, members uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.hris_employees'::regclass
    AND attname='korlap_id' AND NOT attisdropped) THEN
    WITH links AS (
      SELECT DISTINCT ON (m.member_id) m.member_id,m.korlap_id
      FROM public.os_korlap_members m JOIN public.hris_employees k
        ON k.id=m.korlap_id AND k.company_id=m.company_id AND k.is_korlap AND k.status_kerja='AKTIF'
      WHERE m.company_id=c AND (members IS NULL OR m.member_id=ANY(members))
      ORDER BY m.member_id,m.created_at,m.id
    ), desired AS (
      SELECT e.id,l.korlap_id FROM public.hris_employees e LEFT JOIN links l ON l.member_id=e.id
      WHERE e.company_id=c AND (members IS NULL OR e.id=ANY(members))
    )
    UPDATE public.hris_employees e SET korlap_id=d.korlap_id FROM desired d
      WHERE e.id=d.id AND e.company_id=c AND e.korlap_id IS DISTINCT FROM d.korlap_id;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.hr_refresh_legacy_korlap(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
DO $$ DECLARE c uuid;
BEGIN
  FOR c IN SELECT DISTINCT company_id FROM public.os_korlap_members LOOP
    PERFORM public.hr_refresh_legacy_korlap(c,NULL);
  END LOOP;
END $$;

REVOKE INSERT,UPDATE,DELETE ON public.os_korlap_members FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.hr_replace_korlap_members(p_company_id uuid,p_changes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE members uuid[]; item record; actor uuid:=auth.uid(); current_ids uuid[];
BEGIN
  IF actor IS NULL OR NOT public.hr_scope_ok(p_company_id,'evaluasi',NULL,NULL,true)
    THEN RAISE EXCEPTION 'Akses ditolak' USING ERRCODE='42501'; END IF;
  SELECT array_agg(DISTINCT member_id) INTO members FROM jsonb_to_recordset(p_changes) x(member_id uuid);
  IF members IS NULL OR cardinality(members)<>jsonb_array_length(p_changes)
    THEN RAISE EXCEPTION 'Perubahan kosong atau ganda'; END IF;

  -- Urutkan kunci agar dua operasi massal tidak mengunci anggota dalam urutan berlawanan.
  PERFORM 1 FROM public.hris_employees WHERE company_id=p_company_id AND
    (id=ANY(members) OR id IN (SELECT unnest(korlap_ids) FROM jsonb_to_recordset(p_changes) x(korlap_ids uuid[])))
    ORDER BY id FOR UPDATE;
  FOR item IN SELECT * FROM jsonb_to_recordset(p_changes) x(member_id uuid,korlap_ids uuid[],expected uuid[]) LOOP
    IF NOT public.hr_eval_employee(p_company_id,item.member_id) OR EXISTS (
      SELECT FROM public.os_korlap_members m WHERE m.company_id=p_company_id AND m.member_id=item.member_id
      AND NOT public.hr_eval_employee(p_company_id,m.korlap_id)
    ) THEN RAISE EXCEPTION 'Relasi di luar cakupan' USING ERRCODE='42501'; END IF;
    IF item.korlap_ids IS NULL OR cardinality(item.korlap_ids)>2 OR
      cardinality(item.korlap_ids)<>(SELECT count(*) FROM public.hris_employees k
        WHERE k.id=ANY(item.korlap_ids) AND k.id<>item.member_id AND k.company_id=p_company_id
          AND k.status_kerja='AKTIF' AND k.is_korlap AND public.hr_eval_employee(p_company_id,k.id))
      THEN RAISE EXCEPTION 'Korlap tidak valid atau melebihi dua orang'; END IF;
    IF item.expected IS NOT NULL THEN
      SELECT ARRAY(SELECT m.korlap_id FROM public.os_korlap_members m JOIN public.hris_employees k
        ON k.company_id=m.company_id AND k.id=m.korlap_id AND k.is_korlap AND k.status_kerja='AKTIF'
        WHERE m.company_id=p_company_id AND m.member_id=item.member_id ORDER BY m.korlap_id) INTO current_ids;
      IF current_ids IS DISTINCT FROM ARRAY(SELECT unnest(item.expected) ORDER BY 1)
        THEN RAISE EXCEPTION 'Relasi sudah berubah'; END IF;
    END IF;
    DELETE FROM public.os_korlap_members WHERE company_id=p_company_id AND member_id=item.member_id;
    INSERT INTO public.os_korlap_members(company_id,member_id,korlap_id,assigned_by)
      SELECT p_company_id,item.member_id,k,actor FROM unnest(item.korlap_ids) k;
  END LOOP;
  PERFORM public.hr_refresh_legacy_korlap(p_company_id,members);
  RETURN jsonb_build_object('ok',true,'count',cardinality(members));
END;
$$;

-- Konsistensi tanggal kerja, kepesertaan dan audit mutasi.
CREATE UNIQUE INDEX IF NOT EXISTS hris_bpjs_company_employee ON public.hris_bpjs(company_id,employee_id);

CREATE OR REPLACE FUNCTION public.hr_employment_dates()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP='INSERT' AND NEW.tanggal_masuk IS NULL AND NEW.status_kerja='AKTIF' THEN
    NEW.tanggal_masuk:=(now() AT TIME ZONE 'Asia/Jakarta')::date;
  END IF;
  IF NEW.status_kerja='AKTIF' THEN
    IF TG_OP='INSERT' OR OLD.status_kerja IS DISTINCT FROM NEW.status_kerja THEN NEW.tanggal_keluar:=NULL; END IF;
  ELSIF NEW.status_kerja IS NOT NULL AND (TG_OP='INSERT' OR OLD.status_kerja='AKTIF') THEN
    NEW.tanggal_keluar:=coalesce(NEW.tanggal_keluar,(clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS hr_employment_dates ON public.hris_employees;
CREATE TRIGGER hr_employment_dates BEFORE INSERT OR UPDATE OF status_kerja ON public.hris_employees
  FOR EACH ROW EXECUTE FUNCTION public.hr_employment_dates();

CREATE OR REPLACE FUNCTION public.hr_bpjs_state(st text, num text, active boolean)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE
    WHEN NOT active AND st='NONAKTIF' THEN st
    WHEN NOT active AND (st IN ('AKTIF','PROSES_DAFTAR','PERLU_NONAKTIF') OR nullif(trim(num),'') IS NOT NULL)
      THEN 'PERLU_NONAKTIF'
    WHEN NOT active THEN 'NONAKTIF'
    WHEN active AND st='PERLU_NONAKTIF' AND nullif(trim(num),'') IS NOT NULL THEN 'AKTIF'
    WHEN active AND st IN ('PERLU_NONAKTIF','NONAKTIF') THEN 'BELUM_DAFTAR'
    ELSE coalesce(st,'BELUM_DAFTAR') END;
$$;

CREATE OR REPLACE FUNCTION public.hr_sync_bpjs(c uuid, emp uuid, active boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.hris_bpjs AS b(company_id,employee_id,status_jkn,status_kpj)
    VALUES(c,emp,public.hr_bpjs_state(NULL,NULL,active),public.hr_bpjs_state(NULL,NULL,active))
  ON CONFLICT (company_id,employee_id) DO UPDATE
    SET status_jkn=public.hr_bpjs_state(b.status_jkn,b.no_jkn,active),
        status_kpj=public.hr_bpjs_state(b.status_kpj,b.no_kpj,active)
    WHERE (b.status_jkn,b.status_kpj) IS DISTINCT FROM
          (public.hr_bpjs_state(b.status_jkn,b.no_jkn,active),public.hr_bpjs_state(b.status_kpj,b.no_kpj,active));
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.hr_employee_sync()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE members uuid[];
BEGIN
  PERFORM public.hr_sync_bpjs(NEW.company_id,NEW.id,NEW.status_kerja='AKTIF');
  IF TG_OP='UPDATE' AND NEW.location_id IS DISTINCT FROM OLD.location_id THEN
    INSERT INTO public.hris_audit_logs(company_id,actor_user_id,module,action,target_label,details)
    VALUES(NEW.company_id,auth.uid(),'KARYAWAN','MOVE_LOCATION',NEW.nama_lengkap,
      jsonb_build_object('employee_id',NEW.id,'from_location_id',OLD.location_id,'location_id',NEW.location_id));
  END IF;
  IF TG_OP='UPDATE' AND (NEW.is_korlap,NEW.status_kerja) IS DISTINCT FROM (OLD.is_korlap,OLD.status_kerja) THEN
    SELECT array_agg(member_id) INTO members FROM public.os_korlap_members
      WHERE company_id=NEW.company_id AND korlap_id=NEW.id;
    IF members IS NOT NULL THEN PERFORM public.hr_refresh_legacy_korlap(NEW.company_id,members); END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.hr_employee_sync(),public.hr_employment_dates(),public.hr_sync_bpjs(uuid,uuid,boolean)
  FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS hr_employee_sync ON public.hris_employees;
-- Jangan menyentuh BPJS pada percobaan login, reset PIN atau pembaruan biometrik.
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(attname),', ' ORDER BY attnum) INTO cols
    FROM pg_attribute WHERE attrelid='public.hris_employees'::regclass AND NOT attisdropped
      AND attname IN ('status_kerja','location_id','is_korlap','nama_lengkap','nik_ktp','jabatan',
        'kategori','work_pattern','tanggal_masuk','tanggal_keluar','no_hp','no_kk','nama_bank',
        'no_rekening','alamat','tanggal_lahir','target_shift_days','is_shift_24h');
  EXECUTE format('CREATE TRIGGER hr_employee_sync AFTER INSERT OR UPDATE OF %s
    ON public.hris_employees FOR EACH ROW EXECUTE FUNCTION public.hr_employee_sync()',cols);
END $$;

CREATE OR REPLACE FUNCTION public.hr_reconcile_bpjs(p_company_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e record; n int:=0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.hr_scope_ok(p_company_id,'bpjs',NULL,NULL,true)
    THEN RAISE EXCEPTION 'Akses ditolak' USING ERRCODE='42501'; END IF;
  FOR e IN SELECT a.id,a.status_kerja FROM public.hris_employees a
    WHERE a.company_id=p_company_id AND public.hr_scope_ok(p_company_id,'bpjs',a.location_id)
    ORDER BY a.id FOR SHARE LOOP
    IF public.hr_sync_bpjs(p_company_id,e.id,e.status_kerja='AKTIF') THEN n:=n+1; END IF;
  END LOOP;
  IF n>0 THEN
    INSERT INTO public.hris_audit_logs(company_id,actor_user_id,module,action,details)
    VALUES(p_company_id,auth.uid(),'BPJS','RECONCILE_BPJS',jsonb_build_object('changed',n));
  END IF;
  RETURN jsonb_build_object('ok',true,'changed',n);
END;
$$;

-- Impor hanya karyawan baru. Hak kolom dan RLS pemanggil tetap berlaku.
CREATE OR REPLACE FUNCTION public.hr_import_employees(p_company_id uuid,p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE r jsonb; e public.hris_employees; emp uuid; n int:=0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.hr_scope_ok(p_company_id,'karyawan',NULL,'export_sensitive',true)
    THEN RAISE EXCEPTION 'Akses ditolak' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 25
    THEN RAISE EXCEPTION 'Ukuran impor tidak valid'; END IF;
  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    e:=jsonb_populate_record(NULL::public.hris_employees,r);
    IF e.company_id IS DISTINCT FROM p_company_id OR e.location_id IS NULL
      OR NOT public.hr_scope_ok(p_company_id,'karyawan',e.location_id,'export_sensitive')
      OR (e.status_kerja IS NOT NULL AND NOT public.hr_scope_ok(p_company_id,'karyawan',e.location_id,'deactivate_emp'))
      OR NOT EXISTS (SELECT FROM public.hris_locations WHERE id=e.location_id AND company_id=p_company_id AND is_active IS NOT FALSE)
      THEN RAISE EXCEPTION 'Cakupan impor tidak valid' USING ERRCODE='42501'; END IF;
    INSERT INTO public.hris_employees(company_id,location_id,nik_karyawan,nik_ktp,nama_lengkap,
      kategori,jabatan,status_kerja,is_shift_24h,work_pattern,tanggal_masuk,tanggal_lahir,no_hp,no_kk,
      nama_bank,no_rekening,alamat)
    VALUES(p_company_id,e.location_id,e.nik_karyawan,e.nik_ktp,e.nama_lengkap,
      coalesce(e.kategori,'OS'),e.jabatan,coalesce(e.status_kerja,'AKTIF'),coalesce(e.is_shift_24h,false),
      coalesce(e.work_pattern,'5_HARI'),e.tanggal_masuk,e.tanggal_lahir,e.no_hp,e.no_kk,e.nama_bank,e.no_rekening,e.alamat)
    RETURNING id INTO STRICT emp;
    IF coalesce(r->>'no_jkn',r->>'no_kpj',r->>'faskes_tk1') IS NOT NULL THEN
      IF NOT public.hr_scope_ok(p_company_id,'bpjs',e.location_id) THEN
        RAISE EXCEPTION 'Akses BPJS ditolak' USING ERRCODE='42501';
      END IF;
      UPDATE public.hris_bpjs SET no_jkn=nullif(r->>'no_jkn',''),no_kpj=nullif(r->>'no_kpj',''),
        faskes_tk1=nullif(r->>'faskes_tk1',''),
        status_jkn=CASE WHEN nullif(r->>'no_jkn','') IS NULL THEN status_jkn
          WHEN coalesce(e.status_kerja,'AKTIF')='AKTIF' THEN 'AKTIF' ELSE 'PERLU_NONAKTIF' END,
        status_kpj=CASE WHEN nullif(r->>'no_kpj','') IS NULL THEN status_kpj
          WHEN coalesce(e.status_kerja,'AKTIF')='AKTIF' THEN 'AKTIF' ELSE 'PERLU_NONAKTIF' END
      WHERE company_id=p_company_id AND employee_id=emp;
      IF NOT FOUND THEN RAISE EXCEPTION 'Gagal menyimpan BPJS'; END IF;
    END IF;
    n:=n+1;
  END LOOP;
  RETURN jsonb_build_object('ok',true,'count',n);
END;
$$;

REVOKE ALL ON FUNCTION public.hr_finalize_eval_period(uuid,uuid,jsonb),public.hr_replace_korlap_members(uuid,jsonb),
  public.hr_reconcile_bpjs(uuid),public.hr_import_employees(uuid,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hr_finalize_eval_period(uuid,uuid,jsonb),public.hr_replace_korlap_members(uuid,jsonb),
  public.hr_reconcile_bpjs(uuid),public.hr_import_employees(uuid,jsonb) TO authenticated;

-- Hanya label yang diizinkan. Jangan teruskan teks status bebas atau alasan pribadi.
CREATE OR REPLACE FUNCTION public.hr_monitor_status(raw text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE upper(trim(coalesce(raw,'ALPA')))
    WHEN 'HADIR' THEN 'Hadir' WHEN 'TERLAMBAT' THEN 'Hadir' WHEN 'DINAS_LUAR' THEN 'Dinas Luar'
    WHEN 'SAKIT' THEN 'Sakit' WHEN 'IZIN' THEN 'Izin' WHEN 'CUTI' THEN 'Cuti'
    WHEN 'OFF' THEN 'OFF' WHEN 'LIBUR' THEN 'LIBUR'
    WHEN 'ALPA' THEN 'Belum Absen' WHEN 'ALPHA' THEN 'Belum Absen'
    ELSE 'Tidak dikenal' END;
$$;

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
  v_korlap_names text[];
  v_member_ids uuid[];
  v_by_korlap boolean;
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
  v_jam_in text;
  v_jam_out text;
  v_off int := 0;
  v_unknown int := 0;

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
  v_emp_off int;
  v_emp_unknown int;
BEGIN
  IF v_clean_token = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Link monitoring tidak valid atau sudah dinonaktifkan');
  END IF;

  SELECT id, company_id, location_ids, label, role_type, scope_type, korlap_ids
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

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Perusahaan tidak tersedia');
  END IF;

  v_by_korlap := v_link.scope_type = 'korlap';
  IF v_by_korlap THEN
    -- Satu anggota dapat dibina dua Korlap. Ambil gabungan tanpa duplikasi.
    WITH leaders AS (
      SELECT k.id, k.nama_lengkap
      FROM public.hris_employees k
      WHERE k.company_id = v_link.company_id AND k.id = ANY(v_link.korlap_ids)
        AND k.is_korlap AND k.status_kerja = 'AKTIF'
    )
    SELECT ARRAY(SELECT nama_lengkap FROM leaders ORDER BY nama_lengkap),
           ARRAY(SELECT DISTINCT m.id
                 FROM leaders k
                 JOIN public.os_korlap_members km ON km.korlap_id = k.id
                 JOIN public.hris_employees m ON m.id = km.member_id AND m.company_id = km.company_id
                 WHERE km.company_id = v_link.company_id AND m.id <> k.id AND m.status_kerja = 'AKTIF')
    INTO v_korlap_names, v_member_ids;

    IF cardinality(v_korlap_names) = 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Korlap monitoring tidak tersedia');
    END IF;
  END IF;

  -- Daftar lokasi hanya berasal dari penempatan anggota untuk link Korlap.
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
    AND CASE WHEN v_by_korlap THEN EXISTS (
      SELECT 1 FROM public.hris_employees m
      WHERE m.company_id = l.company_id AND m.id = ANY(v_member_ids) AND m.location_id = l.id
    ) ELSE l.id = ANY(v_link.location_ids) END;

  -- Filter lokasi hanya dapat mempersempit cakupan token.
  IF NOT v_by_korlap AND cardinality(v_allowed_loc_ids) = 0 THEN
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
        att.att_status,
        att.jam_masuk,
        att.jam_pulang,
        att.session_count,
        req.jenis AS req_jenis
      FROM public.hris_employees e
      LEFT JOIN public.hris_locations l
        ON l.id = e.location_id
       AND l.company_id = e.company_id
      LEFT JOIN LATERAL (
        SELECT
          coalesce(max(a.jam_masuk) FILTER (WHERE a.jam_pulang IS NULL),min(a.jam_masuk)) AS jam_masuk,
          CASE WHEN bool_or(a.jam_masuk IS NOT NULL AND a.jam_pulang IS NULL)
            THEN NULL ELSE max(a.jam_pulang) END AS jam_pulang,
          count(*) AS session_count,
          (array_agg(coalesce(a.status,'') ORDER BY (a.jam_masuk IS NOT NULL AND a.jam_pulang IS NULL) DESC,
            a.created_at DESC NULLS LAST, a.id DESC))[1] AS att_status
        FROM public.hris_attendance a
        WHERE a.company_id = v_link.company_id
          AND ((v_by_korlap AND v_req_loc_id IS NULL) OR a.location_id IS NULL OR a.location_id = ANY(v_target_loc_ids))
          AND a.employee_id = e.id
          AND a.tanggal BETWEEN v_date_from-1 AND v_date_from+1
          AND coalesce((a.jam_masuk AT TIME ZONE 'Asia/Jakarta')::date,a.tanggal)=v_date_from
      ) att ON true
      LEFT JOIN LATERAL (
        SELECT r.jenis
        FROM public.hris_requests r
        WHERE r.company_id = v_link.company_id
          AND r.employee_id = e.id
          AND r.status = 'DISETUJUI'
          AND v_date_from BETWEEN r.tanggal AND coalesce(r.tanggal_selesai, r.tanggal)
        ORDER BY r.created_at DESC NULLS LAST, r.id DESC
        LIMIT 1
      ) req ON true
      WHERE e.company_id = v_link.company_id
        AND CASE WHEN v_by_korlap THEN
          e.id = ANY(v_member_ids) AND (v_req_loc_id IS NULL OR e.location_id = v_req_loc_id)
        ELSE e.location_id = ANY(v_target_loc_ids) END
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

      v_status:=public.hr_monitor_status(coalesce(v_rec.att_status,v_rec.req_jenis));
      IF v_status = 'Hadir' THEN v_hadir:=v_hadir+1;
      ELSIF v_status = 'Dinas Luar' THEN v_dl:=v_dl+1;
      ELSIF v_status IN ('Izin','Sakit','Cuti') THEN v_izin_sakit:=v_izin_sakit+1;
      ELSIF v_status IN ('OFF','LIBUR') THEN v_off:=v_off+1;
      ELSIF v_status = 'Tidak dikenal' THEN v_unknown:=v_unknown+1;
      ELSIF v_status = 'Belum Absen' THEN v_belum_absen:=v_belum_absen+1;
      END IF;

      v_records := v_records || jsonb_build_array(
        jsonb_build_object(
          'employee_id', v_rec.employee_id,
          'nama', v_rec.nama_lengkap,
          'jabatan', v_rec.jabatan,
          'location_name', v_rec.location_name,
          'jam_masuk', v_jam_in,
          'jam_pulang', v_jam_out,
          'session_count', coalesce(v_rec.session_count, 0),
          'pulang_lintas_hari', coalesce((v_rec.jam_pulang AT TIME ZONE 'Asia/Jakarta')::date > v_date_from, false),
          'status', v_status
        )
      );
    END LOOP;

    RETURN jsonb_build_object(
      'ok', true,
      'company_name', coalesce(nullif(v_comp.branding->>'company_name', ''), v_comp.slug, 'Portal HRIS'),
      'logo_url', coalesce(v_comp.branding->>'logo_url', ''),
      'label', v_link.label,
      'role_type', v_link.role_type,
      'scope_type', v_link.scope_type,
      'korlap_names', coalesce(v_korlap_names, '{}'::text[]),
      'mode', v_mode,
      'date_from', v_date_from,
      'date_to', v_date_to,
      'locations', v_locations,
      'summary', jsonb_build_object(
        'total_personel', v_total_personel,
        'hadir', v_hadir,
        'dinas_luar', v_dl,
        'izin_sakit', v_izin_sakit,
        'off_libur',v_off, 'tidak_dikenal',v_unknown,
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
      AND CASE WHEN v_by_korlap THEN
        e.id = ANY(v_member_ids) AND (v_req_loc_id IS NULL OR e.location_id = v_req_loc_id)
      ELSE e.location_id = ANY(v_target_loc_ids) END
      AND e.status_kerja = 'AKTIF'
    ORDER BY l.nama_lokasi ASC NULLS LAST, e.is_korlap DESC, e.nama_lengkap ASC
  LOOP
    v_total_personel := v_total_personel + 1;
    v_emp_hadir := 0;
    v_emp_dl := 0;
    v_emp_izin := 0;
    v_emp_off := 0;
    v_emp_unknown := 0;
    v_daily_logs := '[]'::jsonb;

    FOR v_day IN
      WITH att_days AS (
        SELECT coalesce((a.jam_masuk AT TIME ZONE 'Asia/Jakarta')::date,a.tanggal) AS tanggal,
          coalesce(max(a.jam_masuk) FILTER (WHERE a.jam_pulang IS NULL),min(a.jam_masuk)) AS jam_masuk,
          CASE WHEN bool_or(a.jam_masuk IS NOT NULL AND a.jam_pulang IS NULL)
            THEN NULL ELSE max(a.jam_pulang) END AS jam_pulang,
          count(*) AS session_count,
          (array_agg(coalesce(a.status,'') ORDER BY (a.jam_masuk IS NOT NULL AND a.jam_pulang IS NULL) DESC,
            a.created_at DESC NULLS LAST, a.id DESC))[1] AS att_status
        FROM public.hris_attendance a
        WHERE a.company_id = v_link.company_id
          AND ((v_by_korlap AND v_req_loc_id IS NULL) OR a.location_id IS NULL OR a.location_id = ANY(v_target_loc_ids))
          AND a.employee_id = v_emp.employee_id
          AND a.tanggal BETWEEN v_date_from-1 AND v_date_to+1
          AND coalesce((a.jam_masuk AT TIME ZONE 'Asia/Jakarta')::date,a.tanggal) BETWEEN v_date_from AND v_date_to
        GROUP BY 1
      ),
      req_days AS (
        SELECT DISTINCT ON (gs::date)
          gs::date AS tanggal,
          r.jenis AS req_jenis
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
        ORDER BY gs::date DESC, r.created_at DESC NULLS LAST, r.id DESC
      ),
      merged_days AS (
        SELECT
          coalesce(a.tanggal, r.tanggal) AS tanggal,
          a.att_status,
          a.jam_masuk,
          a.jam_pulang,
          a.session_count,
          r.req_jenis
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

      v_status:=public.hr_monitor_status(coalesce(v_day.att_status,v_day.req_jenis));
      IF v_status = 'Hadir' THEN v_emp_hadir:=v_emp_hadir+1;
      ELSIF v_status = 'Dinas Luar' THEN v_emp_dl:=v_emp_dl+1;
      ELSIF v_status IN ('Izin','Sakit','Cuti') THEN v_emp_izin:=v_emp_izin+1;
      ELSIF v_status IN ('OFF','LIBUR') THEN v_emp_off:=v_emp_off+1;
      ELSIF v_status = 'Tidak dikenal' THEN v_emp_unknown:=v_emp_unknown+1;
      END IF;

      v_daily_logs := v_daily_logs || jsonb_build_array(
        jsonb_build_object(
          'tanggal', v_day.tanggal,
          'status', v_status,
          'jam_masuk', v_jam_in,
          'jam_pulang', v_jam_out,
          'session_count', coalesce(v_day.session_count, 0),
          'pulang_lintas_hari', coalesce((v_day.jam_pulang AT TIME ZONE 'Asia/Jakarta')::date > v_day.tanggal, false)
        )
      );
    END LOOP;

    v_off:=v_off+v_emp_off;
    v_unknown:=v_unknown+v_emp_unknown;
    v_total_hadir := v_total_hadir + v_emp_hadir;
    v_total_dl := v_total_dl + v_emp_dl;
    v_total_izin_sakit := v_total_izin_sakit + v_emp_izin;

    v_employees := v_employees || jsonb_build_array(
      jsonb_build_object(
        'employee_id', v_emp.employee_id,
        'nama', v_emp.nama_lengkap,
        'jabatan', v_emp.jabatan,
        'location_name', v_emp.location_name,
        'count_off_libur',v_emp_off, 'count_tidak_dikenal',v_emp_unknown,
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
    'scope_type', v_link.scope_type,
    'korlap_names', coalesce(v_korlap_names, '{}'::text[]),
    'mode', v_mode,
    'date_from', v_date_from,
    'date_to', v_date_to,
    'locations', v_locations,
    'summary', jsonb_build_object(
      'total_personel', v_total_personel,
      'total_off_libur',v_off, 'total_tidak_dikenal',v_unknown,
      'total_hadir', v_total_hadir,
      'total_dinas_luar', v_total_dl,
      'total_izin_sakit', v_total_izin_sakit
    ),
    'employees', v_employees
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_monitor_get_data(text, text, date, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_monitor_get_data(text, text, date, text, text) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
