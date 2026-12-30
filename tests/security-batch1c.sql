-- Jalankan di database lokal kosong dengan role anon, authenticated, service_role.
\set ON_ERROR_STOP on
\ir security-batch1b.sql
GRANT SELECT, INSERT, UPDATE ON hris_employees TO authenticated;
INSERT INTO hris_employees(id,company_id,location_id,nik_karyawan,nama_lengkap,pin,pin_code,status_kerja)
VALUES(md5('field')::uuid,md5('c')::uuid,md5('X')::uuid,'FIELD','Field',' 065432 ','','AKTIF'),
      (md5('off')::uuid,md5('c')::uuid,md5('Y')::uuid,'OFF','Off','','923456','NONAKTIF');
UPDATE hris_employees SET nik_ktp='3200000000876543' WHERE nik_karyawan='FIELD';
INSERT INTO hris_employees(id,company_id,location_id,nik_karyawan,nama_lengkap,nik_ktp,pin,pin_code,status_kerja)
VALUES(md5('prior')::uuid,md5('c')::uuid,md5('X')::uuid,'PRIOR','Prior','3200000000000123',' ',NULL,'AKTIF');
INSERT INTO companies(id,slug,status,features) VALUES(md5('other')::uuid,'other','ACTIVE','{"people_presensi":true}');
INSERT INTO auth.users(id,email) VALUES(md5('staff')::uuid,'staff@demo.test');
\ir ../sql/patch_audit_batch1c_20261229.sql
CREATE TEMP TABLE before_retry AS SELECT id,pin_hash FROM hris_employees;
\ir ../sql/patch_audit_batch1c_20261229.sql
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT FROM hris_employees WHERE pin IS NOT NULL OR pin_code IS NOT NULL);
  ASSERT NOT EXISTS (SELECT FROM hris_employees e JOIN before_retry b USING (id)
    WHERE e.pin_hash IS DISTINCT FROM b.pin_hash OR e.pin_hash IS NULL OR e.pin_hash NOT LIKE '$2%');
  ASSERT (SELECT pin_must_change AND hris_pin_crypt('000123',pin_hash)=pin_hash
          FROM hris_employees WHERE nik_karyawan='PRIOR');
  ASSERT (SELECT NOT pin_must_change AND hris_pin_crypt('065432',pin_hash)=pin_hash
          FROM hris_employees WHERE nik_karyawan='FIELD');
  ASSERT NOT has_function_privilege('authenticated','hris_set_initial_employee_pin()','EXECUTE');
  ASSERT has_column_privilege('authenticated','hris_employees','nama_lengkap','SELECT');
  ASSERT has_column_privilege('authenticated','hris_employees','location_id','UPDATE');
  ASSERT NOT has_column_privilege('authenticated','hris_employees','pin_hash','SELECT');
  ASSERT NOT has_column_privilege('authenticated','hris_employees','pin_hash','INSERT');
  ASSERT NOT has_column_privilege('authenticated','hris_employees','pin_failed_attempts','UPDATE');
  ASSERT NOT has_table_privilege('authenticated','hris_employee_sessions','SELECT');
  ASSERT NOT has_table_privilege('anon','hris_employee_sessions','SELECT');
  ASSERT NOT has_function_privilege('anon','hris_hr_reset_employee_pin(uuid,uuid)','EXECUTE');
  ASSERT NOT has_function_privilege('anon','hris_emp_auth(uuid,text,text,boolean)','EXECUTE');
  ASSERT hris_emp_login('OFF','923456','demo')->>'ok'='false';
  ASSERT hris_emp_login('X','4321','demo')->>'ok'='true';
  ASSERT hris_emp_login('FIELD','wrong','demo')->>'ok'='false';
  ASSERT hris_emp_submit_request('FIELD','wrong','IZIN','2026-12-28',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_change_pin('FIELD','wrong','098765','demo')->>'ok'='false';
  ASSERT hr_photo_context('demo','pengajuan','{"nik":"FIELD","pin":"wrong"}') IS NULL;
  ASSERT (SELECT pin_failed_attempts=4 FROM hris_employees WHERE nik_karyawan='FIELD');
  ASSERT hris_emp_login('FIELD','wrong','demo')->>'ok'='false';
  ASSERT (SELECT pin_locked_until>now()+interval '14 minutes' FROM hris_employees WHERE nik_karyawan='FIELD');
  ASSERT hris_emp_login('FIELD','065432','demo')->>'ok'='false';
  UPDATE hris_employees SET pin_locked_until=now()-interval '1 second' WHERE nik_karyawan='FIELD';
END $$;
SET ROLE anon;
DO $$
DECLARE d jsonb; tok text; other_tok text; att uuid;
BEGIN
  d:=hris_emp_login('FIELD','065432','demo');
  tok:=d->>'session_token';
  ASSERT d->>'ok'='true' AND tok ~ '^es1_[a-f0-9]{64}$' AND d->>'pin_must_change'='false';
  ASSERT NOT (d->'employee' ?| ARRAY['pin','pin_code','pin_hash']);
  ASSERT hris_emp_resume(tok,'demo')->>'session_token'=tok;
  ASSERT hris_emp_resume(tok,'other')->>'ok'='false';
  ASSERT hris_emp_resume('065432','demo')->>'ok'='false';
  ASSERT hris_emp_submit_request('X',tok,'IZIN','2026-12-27',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_submit_request('FIELD',tok,'IZIN','2026-12-27',p_company_slug=>'demo')->>'ok'='true';
  d:=hris_emp_submit_attendance('FIELD',tok,'MASUK',0,0,0,'',p_company_slug=>'demo');
  ASSERT d->>'ok'='true',d::text;
  att:=(d->>'attendance_id')::uuid;
  ASSERT hris_emp_attach_device('FIELD',tok,att,'test','demo')->>'ok'='true';
  ASSERT hris_emp_attach_photo('FIELD',tok,att,'MASUK','https://example.test/image','demo')->>'ok'='true';
  ASSERT hr_photo_context('demo','presensi',jsonb_build_object('nik','FIELD','session_token',tok,'attendance',att))->>'employee_id'=md5('field')::uuid::text;
  ASSERT os_member_get_korlap_tasks('FIELD',tok,'demo')->>'ok'='true';
  ASSERT os_korlap_get_tasks('FIELD',tok,'demo')->>'ok'='true';
  other_tok:=hris_emp_login('FIELD','065432','demo')->>'session_token';
  ASSERT other_tok<>tok;
  ASSERT hris_emp_logout(other_tok)->>'ok'='true';
  ASSERT hris_emp_resume(other_tok,'demo')->>'ok'='false';
  ASSERT hris_emp_change_pin('FIELD',tok,'246810','demo')->>'ok'='true';
  ASSERT hris_emp_resume(tok,'demo')->>'ok'='false';
  ASSERT hris_emp_submit_attendance('FIELD',tok,'KELUAR',0,0,0,'',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_attach_photo('FIELD',tok,att,'MASUK','https://example.test/image','demo')->>'ok'='false';
  ASSERT os_member_get_korlap_tasks('FIELD',tok,'demo')->>'ok'='false';
  ASSERT hris_emp_login('FIELD','065432','demo')->>'ok'='false';
  ASSERT hris_emp_change_pin('FIELD','246810','456789','demo')->>'ok'='true';
END $$;
RESET ROLE;
DO $$
DECLARE c uuid:=md5('c')::uuid; emp uuid:=md5('field')::uuid; tok text; temp_pin text; d jsonb;
BEGIN
  tok:=hris_emp_login('FIELD','456789','demo')->>'session_token';
  ASSERT EXISTS(SELECT FROM hris_employee_sessions WHERE token_hash=hris_session_digest(tok) AND octet_length(token_hash)=32);
  UPDATE hris_employee_sessions SET expires_at=now()-interval '1 minute' WHERE employee_id=emp;
  ASSERT hris_emp_resume(tok,'demo')->>'ok'='false';
  tok:=hris_emp_login('FIELD','456789','demo')->>'session_token';
  UPDATE hris_employees SET status_kerja='NONAKTIF' WHERE id=emp;
  UPDATE hris_employees SET status_kerja='AKTIF' WHERE id=emp;
  ASSERT hris_emp_resume(tok,'demo')->>'ok'='false';
  tok:=hris_emp_login('FIELD','456789','demo')->>'session_token';
  PERFORM set_config('test.actor','pic',true);
  ASSERT hris_hr_reset_employee_pin(c,emp)->>'ok'='false';
  UPDATE user_roles SET permissions=jsonb_build_object('menus',ARRAY['karyawan'],'actions','[]'::jsonb,'allowed_location_ids',ARRAY[md5('Y')::uuid]) WHERE user_id=md5('pic')::uuid;
  ASSERT hris_hr_reset_employee_pin(c,emp)->>'ok'='false';
  PERFORM set_config('test.actor','owner',true);
  ASSERT hris_hr_reset_employee_pin(md5('other')::uuid,emp)->>'ok'='false';
  d:=hris_hr_reset_employee_pin(c,emp);
  temp_pin:=d->>'temporary_pin';
  ASSERT temp_pin ~ '^[0-9]{6}$' AND temp_pin<>'456789';
  ASSERT (SELECT count(*)=1 FROM hris_audit_logs WHERE action='RESET_PIN' AND details->>'employee_id'=emp::text AND NOT details ? 'temporary_pin');
  ASSERT hris_emp_resume(tok,'demo')->>'ok'='false';
  d:=hris_emp_login('FIELD',temp_pin,'demo');
  ASSERT d->>'pin_must_change'='true' AND NOT d ? 'recent_attendance';
  tok:=d->>'session_token';
  ASSERT hris_emp_submit_request('FIELD',tok,'IZIN','2026-12-25',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_submit_request('FIELD',temp_pin,'IZIN','2026-12-25',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hr_photo_context('demo','pengajuan',jsonb_build_object('nik','FIELD','session_token',tok)) IS NULL;
  ASSERT hris_emp_change_pin('FIELD',tok,temp_pin,'demo')->>'ok'='false';
  ASSERT hris_emp_change_pin('FIELD',tok,'876543','demo')->>'ok'='false';
  ASSERT hris_emp_change_pin('FIELD',tok,'456789','demo')->>'ok'='true';
  ASSERT hris_emp_resume(tok,'demo')->>'ok'='false';
  ASSERT hris_emp_login('FIELD','456789','demo')->>'pin_must_change'='false';
END $$;
SET ROLE authenticated;
SET test.actor='owner';
DO $$
DECLARE c uuid:=md5('c')::uuid; uid uuid:=md5('staff')::uuid;
 perms jsonb:='{"menus":["dashboard"],"actions":[],"allowed_location_ids":null}';
BEGIN
  ASSERT hr_admin_finish_provision(c,uid,'owner@demo.test','Test','custom',perms,true)->>'ok'='false';
  ASSERT hr_admin_finish_provision(c,uid,'staff@demo.test','Test','custom',perms,true)->>'ok'='true';
  ASSERT hr_admin_finish_provision(c,uid,'staff@demo.test','Test','custom',perms,true)->>'unchanged'='true';
  ASSERT hr_admin_finish_provision(c,uid,'staff@demo.test','Changed','custom',perms,true)->>'ok'='false';
END $$;
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT count(*)=1 FROM hris_audit_logs WHERE details->>'target_email'='staff@demo.test');
END $$;

-- Simulasikan satu impor dari klien HR tanpa izin untuk menulis kolom PIN.
SET ROLE authenticated;
INSERT INTO hris_employees(id,company_id,location_id,nik_karyawan,nama_lengkap,nik_ktp,status_kerja)
  SELECT md5(n)::uuid,md5('c')::uuid,md5('X')::uuid,n,n,ktp,'AKTIF'
  FROM (VALUES ('NEW','3200000000004567'),('EMPTY',NULL),('SHORT','12-345')) AS staff(n,ktp);
RESET ROLE;
DO $$
DECLARE d jsonb; tok text; saved_hash text;
BEGIN
  ASSERT (SELECT pin_hash IS NOT NULL AND pin_hash LIKE '$2%' AND hris_pin_crypt('004567',pin_hash)=pin_hash
            AND pin_must_change AND pin IS NULL AND pin_code IS NULL
          FROM hris_employees WHERE nik_karyawan='NEW');
  ASSERT (SELECT count(*)=2 FROM hris_employees WHERE nik_karyawan IN ('EMPTY','SHORT')
          AND pin_hash IS NULL AND pin IS NULL AND pin_code IS NULL);
  ASSERT hris_emp_login('EMPTY','000000','demo')->>'ok'='false';
  ASSERT hris_emp_login('SHORT','12345','demo')->>'ok'='false';

  d:=hris_emp_login('3200000000004567','004567','demo');
  tok:=d->>'session_token';
  ASSERT d->>'ok'='true' AND d->>'pin_must_change'='true' AND tok IS NOT NULL;
  ASSERT hris_emp_submit_request('NEW',tok,'IZIN','2026-12-29',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_change_pin('NEW',tok,'004567','demo')->>'ok'='false';
  ASSERT hris_emp_resume(tok,'demo')->>'pin_must_change'='true';
  ASSERT hris_emp_change_pin('NEW',tok,'529816','demo')->>'ok'='true';
  ASSERT hris_emp_resume(tok,'demo')->>'ok'='false';
  ASSERT hris_emp_login('NEW','004567','demo')->>'ok'='false';
  SELECT pin_hash INTO saved_hash FROM hris_employees WHERE nik_karyawan='NEW';
  UPDATE hris_employees SET nik_ktp='3200000000998765' WHERE nik_karyawan='NEW';
  ASSERT (SELECT pin_hash=saved_hash AND NOT pin_must_change FROM hris_employees WHERE nik_karyawan='NEW');
  ASSERT hris_emp_login('NEW','529816','demo')->>'pin_must_change'='false';

  UPDATE hris_employees SET nik_ktp='00.34-56' WHERE nik_karyawan='SHORT';
  ASSERT hris_emp_login('SHORT','003456','demo')->>'pin_must_change'='true';
  PERFORM set_config('test.actor','owner',true);
  d:=hris_hr_reset_employee_pin(md5('c')::uuid,md5('EMPTY')::uuid);
  ASSERT d->>'temporary_pin' ~ '^[0-9]{6}$';
  ASSERT hris_emp_login('EMPTY',d->>'temporary_pin','demo')->>'pin_must_change'='true';
  ASSERT NOT EXISTS (SELECT FROM hris_employees WHERE pin IS NOT NULL OR pin_code IS NOT NULL);
END $$;
