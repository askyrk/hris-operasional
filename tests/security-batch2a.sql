-- Base lokal minimal 1C dilengkapi kolom operasional yang dipakai portal.
\set ON_ERROR_STOP on
\ir security-batch1c.sql
ALTER TABLE hris_employees ADD COLUMN korlap_id uuid, ADD COLUMN no_hp text, ADD COLUMN no_kk text,
  ADD COLUMN nama_bank text, ADD COLUMN no_rekening text, ADD COLUMN tanggal_lahir date, ADD COLUMN alamat text;
ALTER TABLE hris_employees ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE hris_bpjs ADD COLUMN status_jkn text, ADD COLUMN status_kpj text,
  ADD COLUMN no_jkn text, ADD COLUMN no_kpj text, ADD COLUMN faskes_tk1 text;
GRANT SELECT, INSERT, UPDATE ON hris_bpjs TO authenticated;
GRANT INSERT(no_hp,no_kk,nama_bank,no_rekening,tanggal_lahir,alamat) ON hris_employees TO authenticated;
\ir ../sql/patch_audit_batch2a_20261230.sql
\ir ../sql/patch_audit_batch2a_20261230.sql

SET test.actor='owner';
INSERT INTO auth.users(id,email) VALUES(md5('second')::uuid,'second@demo.test');
INSERT INTO user_roles(company_id,user_id,role,permissions,is_active)
  SELECT company_id,md5('second')::uuid,'custom',permissions,true FROM user_roles WHERE user_id=auth.uid();
INSERT INTO hris_locations(id,company_id,nama_lokasi,kode_lokasi,is_active)
  VALUES(md5('site')::uuid,md5('c')::uuid,'Site','SITE',true);
INSERT INTO hris_employees(id,company_id,location_id,nama_lengkap,nik_karyawan,kategori,status_kerja,
    is_korlap,tanggal_masuk,tanggal_keluar)
  SELECT md5(n)::uuid,md5('c')::uuid,md5('site')::uuid,n,n,'OS',
    CASE WHEN n IN ('former','past') THEN 'NONAKTIF' ELSE 'AKTIF' END,n IN ('k1','k2'),
    CASE WHEN n='future' THEN date '2027-02-01' ELSE date '2026-12-01' END,
    CASE WHEN n='former' THEN date '2027-01-01' WHEN n='past' THEN date '2026-12-31' END
  FROM unnest(ARRAY['k1','k2','member','former','future','past']) n;
INSERT INTO os_eval_periods(id,company_id,nama_periode,frequency,start_date,end_date,cut_off_date,target_location_ids)
  VALUES(md5('race')::uuid,md5('c')::uuid,'Race','MONTHLY','2027-01-01','2027-01-31','2027-01-31',ARRAY[md5('site')::uuid]);
INSERT INTO os_monitoring_links(company_id,label,token,location_ids)
  VALUES(md5('c')::uuid,'2A','2a-monitor',ARRAY[md5('site')::uuid]);
INSERT INTO hris_attendance(company_id,employee_id,location_id,tanggal,status,jam_masuk,jam_pulang,keterangan)
  SELECT md5('c')::uuid,md5('member')::uuid,md5('site')::uuid,d::date,st,i::timestamptz,o::timestamptz,'private'
  FROM (VALUES ('2026-12-31','HADIR','2026-12-31 17:05Z','2026-12-31 18:00Z'),
    ('2027-01-01','DINAS_LUAR','2026-12-31 19:00Z',NULL),
    ('2027-01-02','OFF',NULL,NULL),('2027-01-03','LIBUR',NULL,NULL),
    ('2027-01-04','IZIN',NULL,NULL),('2027-01-05','private',NULL,NULL)) t(d,st,i,o);
DO $$
DECLARE rsp jsonb; rec jsonb;
BEGIN
  rsp:=os_monitor_get_data('2a-monitor','today','2027-01-01');
  SELECT value INTO rec FROM jsonb_array_elements(rsp->'records') WHERE value->>'nama'='member';
  ASSERT rec->>'jam_masuk'='02:00' AND rec->>'jam_pulang' IS NULL AND rec->>'status'='Dinas Luar'
    AND rec->>'session_count'='2',rsp::text;
  rsp:=os_monitor_get_data('2a-monitor','month',NULL,'2027-01');
  ASSERT rsp#>>'{summary,total_izin_sakit}'='1' AND rsp#>>'{summary,total_off_libur}'='2'
    AND rsp#>>'{summary,total_tidak_dikenal}'='1' AND rsp::text NOT LIKE '%private%',rsp::text;
  SELECT value INTO rec FROM jsonb_array_elements(rsp->'employees') WHERE value->>'nama'='member';
  ASSERT rec#>>'{daily_logs,-1,jam_masuk}'='02:00' AND rec#>>'{daily_logs,-1,jam_pulang}' IS NULL;
END $$;

SET ROLE authenticated;
DO $$
DECLARE c uuid:=md5('c')::uuid; m uuid:=md5('member')::uuid;
  k1 uuid:=md5('k1')::uuid; k2 uuid:=md5('k2')::uuid;
  row1 jsonb:=jsonb_build_object('company_id',c,'location_id',md5('site')::uuid,'nama_lengkap','CSV',
    'nik_karyawan','csv1','nik_ktp','3200000000012345','no_jkn','00123','tanggal_masuk','2027-02-01');
BEGIN
  ASSERT NOT has_table_privilege('authenticated','os_korlap_members','DELETE');
  ASSERT NOT has_table_privilege('authenticated','os_eval_snapshots','INSERT');
  PERFORM hr_replace_korlap_members(c,jsonb_build_array(jsonb_build_object('member_id',m,'korlap_ids',ARRAY[k1,k2])));
  BEGIN
    PERFORM hr_replace_korlap_members(c,jsonb_build_array(
      jsonb_build_object('member_id',m,'korlap_ids',ARRAY[k2]),
      jsonb_build_object('member_id',md5('future')::uuid,'korlap_ids',ARRAY[k1,k2,k1])));
    ASSERT false;
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM LIKE 'Korlap tidak valid%'; END;
  ASSERT (SELECT count(*)=2 FROM os_korlap_members WHERE member_id=m AND korlap_id IN (k1,k2));
  BEGIN
    PERFORM hr_import_employees(c,jsonb_build_array(row1,row1||jsonb_build_object('company_id',k1)));
    ASSERT false;
  EXCEPTION WHEN insufficient_privilege THEN ASSERT SQLERRM LIKE 'Cakupan impor%'; END;
  ASSERT NOT EXISTS(SELECT FROM hris_employees WHERE nik_karyawan='csv1');
  ASSERT hr_import_employees(c,jsonb_build_array(row1))->>'count'='1';
END $$;
RESET ROLE;
DO $$
DECLARE m uuid:=md5('member')::uuid;
BEGIN
  ASSERT EXISTS(SELECT FROM hris_employees e JOIN hris_bpjs b ON b.employee_id=e.id
    WHERE nik_karyawan='csv1' AND pin_hash IS NOT NULL AND pin_must_change AND pin IS NULL
    AND b.no_jkn='00123' AND b.status_jkn='AKTIF');
  UPDATE hris_employees SET status_kerja='NONAKTIF' WHERE id=md5('k1')::uuid;
  ASSERT (SELECT korlap_id=md5('k2')::uuid FROM hris_employees WHERE id=m);
  UPDATE hris_employees SET status_kerja='AKTIF' WHERE id=md5('k1')::uuid;
  UPDATE hris_bpjs SET no_jkn='123',status_jkn='AKTIF',no_kpj='1234',status_kpj='PROSES_DAFTAR' WHERE employee_id=m;
  UPDATE hris_employees SET status_kerja='NONAKTIF' WHERE id=m;
  UPDATE hris_employees SET jabatan='Security' WHERE id=m;
  ASSERT (SELECT tanggal_keluar=(now() AT TIME ZONE 'Asia/Jakarta')::date FROM hris_employees WHERE id=m);
  ASSERT (SELECT status_jkn='PERLU_NONAKTIF' AND status_kpj='PERLU_NONAKTIF' FROM hris_bpjs WHERE employee_id=m);
  UPDATE hris_employees SET status_kerja='AKTIF',location_id=md5('X')::uuid WHERE id=m;
  ASSERT (SELECT tanggal_keluar IS NULL FROM hris_employees WHERE id=m);
  ASSERT (SELECT status_jkn='AKTIF' AND no_jkn='123' AND no_kpj='1234' FROM hris_bpjs WHERE employee_id=m);
  ASSERT EXISTS(SELECT FROM hris_audit_logs WHERE action='MOVE_LOCATION' AND details->>'employee_id'=m::text);
  UPDATE hris_employees SET location_id=md5('site')::uuid WHERE id=m;
  DELETE FROM hris_bpjs WHERE employee_id=md5('former')::uuid;
END $$;

-- Gagal di trigger BPJS harus membatalkan seluruh UPDATE, termasuk baris lain.
CREATE FUNCTION fail_bpjs_2a() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.employee_id=md5('member')::uuid THEN RAISE EXCEPTION 'bpjs fixture'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fail_bpjs BEFORE UPDATE ON hris_bpjs FOR EACH ROW EXECUTE FUNCTION fail_bpjs_2a();
DO $$
BEGIN
  BEGIN
    UPDATE hris_employees SET status_kerja='NONAKTIF' WHERE nik_karyawan IN ('k1','member');
    ASSERT false;
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM='bpjs fixture'; END;
  ASSERT (SELECT count(*)=2 FROM hris_employees WHERE nik_karyawan IN ('k1','member')
    AND status_kerja='AKTIF' AND tanggal_keluar IS NULL);
  ASSERT (SELECT no_jkn='123' AND status_jkn='AKTIF' FROM hris_bpjs WHERE employee_id=md5('member')::uuid);
END $$;
DROP TRIGGER fail_bpjs ON hris_bpjs;

-- Cetak payload hanya dari populasi yang diharapkan, terpisah dari logika RPC.
CREATE VIEW test_2a_payload AS
  SELECT jsonb_agg(jsonb_build_object('employee_id',id,'company_id',company_id,'period_id',md5('race')::uuid,
    'location_id',location_id,'is_korlap_snapshot',is_korlap,'weights_used','{}'::jsonb,
    'completeness_label','Lengkap','has_red_flag',false,'attendance_meta','{}'::jsonb,
    'incident_summary','{}'::jsonb,'hr_adjustment',0,'final_score',4)) AS payload
  FROM hris_employees WHERE nik_karyawan IN ('member','k1','k2','former');
GRANT SELECT ON test_2a_payload TO authenticated;
SET ROLE authenticated;
DO $$
DECLARE c uuid:=md5('c')::uuid; p uuid:=md5('race')::uuid; snapshots jsonb; bad jsonb;
BEGIN
  ASSERT (hr_reconcile_bpjs(c)->>'changed')::int>0;
  ASSERT hr_reconcile_bpjs(c)->>'changed'='0';
  SELECT payload INTO snapshots FROM test_2a_payload;
  ASSERT jsonb_array_length(snapshots)=4;
  FOREACH bad IN ARRAY ARRAY[snapshots-0,snapshots||(snapshots->0),
      jsonb_set(snapshots,'{0,company_id}',to_jsonb(p)),jsonb_set(snapshots,'{0,period_id}',to_jsonb(c))] LOOP
    BEGIN
      PERFORM hr_finalize_eval_period(c,p,bad);
      ASSERT false;
    EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM LIKE 'Daftar snapshot%'; END;
  END LOOP;
  ASSERT NOT EXISTS (SELECT FROM os_eval_snapshots WHERE period_id=p);
  ASSERT (SELECT status='open' FROM os_eval_periods WHERE id=p);
  BEGIN
    UPDATE os_eval_periods SET status='finalized',finalized_at=now(),finalized_by=auth.uid() WHERE id=p;
    ASSERT false;
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
-- Paksa kegagalan setelah INSERT snapshot, sebelum audit final selesai.
RESET ROLE;
CREATE FUNCTION fail_audit_2a() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.action='FINALIZE_PERIOD' THEN RAISE EXCEPTION 'audit fixture'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fail_audit BEFORE INSERT ON hris_audit_logs FOR EACH ROW EXECUTE FUNCTION fail_audit_2a();
SET ROLE authenticated;
DO $$
DECLARE p uuid:=md5('race')::uuid;
BEGIN
  BEGIN
    PERFORM hr_finalize_eval_period(md5('c')::uuid,p,(SELECT payload FROM test_2a_payload));
    ASSERT false;
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM='audit fixture'; END;
  ASSERT NOT EXISTS (SELECT FROM os_eval_snapshots WHERE period_id=p);
  ASSERT (SELECT status='open' FROM os_eval_periods WHERE id=p);
END $$;
RESET ROLE;
DROP TRIGGER fail_audit ON hris_audit_logs;
SET ROLE authenticated;
SET test.actor='old';
DO $$
BEGIN
  BEGIN
    PERFORM hr_finalize_eval_period(md5('c')::uuid,md5('race')::uuid,'[]');
    ASSERT false;
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM hr_reconcile_bpjs(md5('c')::uuid);
    ASSERT false;
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
