-- Khusus basis data lokal kosong dengan role anon, authenticated dan service_role.
\set ON_ERROR_STOP on
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT md5(current_setting('test.actor',true))::uuid $$;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,last_sign_in_at timestamptz);
CREATE TABLE companies(id uuid PRIMARY KEY,slug text,features jsonb,branding jsonb,integrations jsonb,status text,domain text,domains jsonb);
CREATE FUNCTION veropsa_resolve_company(text,text) RETURNS companies LANGUAGE sql STABLE AS $$
 SELECT c FROM companies c WHERE slug=$1 OR domain=$2 LIMIT 1 $$;
CREATE TABLE user_roles(user_id uuid,company_id uuid,role text);
CREATE TABLE hris_locations(id uuid PRIMARY KEY,company_id uuid,kode_lokasi text,nama_lokasi text,kota text,latitude float8,longitude float8,radius_meter int);
CREATE TABLE hris_employees(id uuid PRIMARY KEY,company_id uuid,location_id uuid,nama_lengkap text,nik_karyawan text,
  nik_ktp text,pin text,pin_code text,jabatan text,kategori text,status_kerja text,extra_location_ids uuid[],
  is_shift_24h boolean,allow_all_locations boolean,face_rec_enabled boolean,face_descriptor jsonb);
CREATE TABLE hris_attendance(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid,employee_id uuid,
  location_id uuid,tanggal date,jam_masuk timestamptz,jam_pulang timestamptz,status text,keterangan text,
  foto_masuk_url text,foto_pulang_url text,lat_masuk float8,lng_masuk float8,lat_pulang float8,lng_pulang float8,
  jarak_masuk_meter int,jarak_pulang_meter int,face_status text,face_status_masuk text,face_status_pulang text,
  face_distance float8,created_at timestamptz DEFAULT now());
CREATE TABLE hris_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),company_id uuid,employee_id uuid,jenis text,
  tanggal date,tanggal_selesai date,jam_koreksi time,alasan text,foto_bukti_url text,status text,created_at timestamptz DEFAULT now());
CREATE TABLE hris_bpjs(company_id uuid,employee_id uuid);
GRANT USAGE ON SCHEMA auth TO authenticated,anon;
GRANT SELECT ON user_roles,companies,hris_locations,hris_employees TO authenticated;
\ir ../sql/hr_settings_rbac_audit.sql
\ir ../sql/os_evaluation_schema.sql
\ir ../sql/os_evaluation_v2_upgrade.sql
\ir ../sql/os_evaluation_v2_1_scope.sql
\ir ../sql/os_evaluation_v2_2_notes_rule.sql
\ir ../sql/os_evaluation_v2_3_work_pattern.sql
\ir ../sql/os_evaluation_v2_4_shift_target.sql
\ir ../sql/os_public_feedback.sql
\ir ../sql/os_evidence_photos_r2.sql
\ir ../sql/gelombang2_anomaly_and_pejabat_monitoring.sql
\ir ../sql/standalone_monitoring_links.sql
\ir ../sql/standalone_quick_eval.sql
\ir ../sql/patch_hardening_20261212.sql
\ir ../sql/patch_quick_eval_korlap_20261218.sql
\ir ../sql/patch_monitoring_korlap_20261221.sql
\ir ../sql/patch_audit_batch1a_20261229.sql
\ir ../sql/core_rpcs_snapshot_20261229.sql
GRANT SELECT,INSERT,UPDATE,DELETE ON os_eval_periods,os_eval_tokens,os_eval_adjustments,os_evaluations,
  os_eval_snapshots,os_korlap_members,os_incidents,os_eval_criteria TO authenticated;
INSERT INTO companies VALUES(md5('c')::uuid,'demo','{"people_presensi":true,"people_pengajuan":true,"people_multi_lokasi":true}',
 '{}','{"people_drive_secret":"private-test","people_drive_webhook":"https://script.google.com/macros/s/test/exec"}','ACTIVE','demo.test');
INSERT INTO auth.users SELECT md5(n)::uuid,n||'@demo.test' FROM unnest(ARRAY['owner','old','pic','new']) n;
INSERT INTO user_roles(user_id,company_id,role) SELECT id,md5('c')::uuid,CASE WHEN email LIKE 'owner%' THEN 'owner' ELSE 'custom' END FROM auth.users;
INSERT INTO hris_locations SELECT md5(n)::uuid,md5('c')::uuid,n,n FROM unnest(ARRAY['X','Y','Z']) n;
INSERT INTO hris_employees(id,company_id,location_id,nik_karyawan,nama_lengkap,pin_code,pin,status_kerja,extra_location_ids)
 SELECT md5(n)::uuid,md5('c')::uuid,md5(n)::uuid,n,n,'1234','','AKTIF',ARRAY[md5('Z')::uuid] FROM unnest(ARRAY['X','Y']) n;
INSERT INTO hris_attendance(company_id,employee_id,location_id,foto_masuk_url)
SELECT company_id,id,location_id,'/api/photo?key=demo%2Fpresensi%2F2026%2F11%2F01234567.png'
FROM hris_employees WHERE nama_lengkap='X';
\ir ../sql/patch_audit_batch1b_20261229.sql
\ir ../sql/patch_audit_batch1b_20261229.sql
SET ROLE anon;
DO $$
DECLARE result jsonb; x uuid:=md5('X')::uuid; y uuid:=md5('Y')::uuid; att uuid;
  key text:='/api/photo?key=demo%2Fpresensi%2F2026%2F12%2F01234567.png'; bad text;
BEGIN
  ASSERT NOT has_function_privilege(current_user,'hr_drive_config(uuid)','execute');
  ASSERT NOT has_table_privilege(current_user,'hris_drive_private','select');
  ASSERT NOT has_function_privilege(current_user,'hris_hr_decide_request(uuid,text)','execute');
  ASSERT hris_get_public_branding(NULL,'demo.test')->>'slug'='demo';
  FOREACH bad IN ARRAY ARRAY[NULL,'','  ',chr(9)] LOOP
    ASSERT hris_emp_login('X',bad,'demo')->>'ok'='false';
    ASSERT hris_emp_change_pin('X',bad,'4321','demo')->>'ok'='false';
    ASSERT hris_emp_submit_request('X',bad,'IZIN','bad',p_company_slug=>'demo')->>'ok'='false';
    ASSERT hris_emp_submit_attendance('X',bad,'MASUK',0,0,0,'',p_company_slug=>'demo')->>'ok'='false';
    ASSERT hris_emp_attach_photo('X',bad,x,'MASUK',key,'demo')->>'ok'='false';
  END LOOP;
  result:=hris_emp_login('X',' 1234 ','demo');
  ASSERT result->>'ok'='true' AND result::text NOT LIKE '%private-test%' AND result::text NOT LIKE '%drive_secret%';
  ASSERT hris_emp_change_pin('X','1234','   ','demo')->>'ok'='false';
  ASSERT hris_emp_change_pin('X','1234','1234567890123','demo')->>'ok'='false';
  ASSERT hris_emp_change_pin('X','1234','4321','demo')->>'ok'='true';
  ASSERT hris_emp_login('X','1234','demo')->>'ok'='false';
  ASSERT hris_emp_submit_request('X','4321','LAIN','2026-12-01',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_submit_request('X','4321','LUPA_MASUK','2026-12-01',p_company_slug=>'demo')->>'ok'='true';
  ASSERT hris_emp_submit_attendance('X','4321','MASUK',0,0,0,'',p_location_id=>y,p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_submit_attendance('X','4321','MASUK',0,0,0,'',p_location_id=>gen_random_uuid(),p_company_slug=>'demo')->>'ok'='false';
  result:=hris_emp_submit_attendance('X','4321','MASUK',0,0,0,'',p_location_id=>md5('Z')::uuid,p_company_slug=>'demo');
  ASSERT result->>'ok'='true';
  att:=(result->>'attendance_id')::uuid;
  ASSERT hris_emp_submit_attendance('X','4321','MASUK',0,0,0,'',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_attach_photo('Y','1234',att,'MASUK',key,'demo')->>'ok'='false';
  ASSERT hris_emp_attach_photo('X','4321',att,'MASUK','http://demo.test/no','demo')->>'ok'='false';
  ASSERT hris_emp_attach_photo('X','4321',att,'MASUK',replace(key,'demo','other'),'demo')->>'ok'='false';
  ASSERT hris_emp_attach_photo('X','4321',att,'MASUK',key,'demo')->>'ok'='true';
  ASSERT hris_emp_attach_photo('X','4321',att,'MASUK','https://drive.google.com/a','demo')->>'ok'='true';
  ASSERT hr_photo_context('demo','presensi',jsonb_build_object('nik','X','pin','4321','attendance',att))->>'location_id'=md5('Z')::uuid::text;
  ASSERT hr_photo_context('demo','saran_publik','{"code":"X"}')->>'location_id'=x::text;
  ASSERT hr_photo_context('demo','saran_publik','{"code":"unknown"}') IS NULL;
  ASSERT hr_photo_context('demo','presensi',jsonb_build_object('nik','Y','pin','1234','attendance',att)) IS NULL;
  ASSERT hris_emp_submit_attendance('X','4321','KELUAR',0,0,0,'',p_company_slug=>'demo')->>'ok'='true';
END;
$$;
RESET ROLE;
UPDATE user_roles SET permissions=jsonb_build_object('menus',ARRAY['evaluasi','pengajuan','pengaturan'],
  'actions',ARRAY['manage_admins'],'allowed_location_ids',ARRAY[md5('X')::uuid]) WHERE user_id=md5('pic')::uuid;
INSERT INTO hris_requests(company_id,employee_id,jenis,status,tanggal) VALUES(md5('c')::uuid,md5('Y')::uuid,'SAKIT','PENDING',current_date);
GRANT SELECT ON hris_requests TO authenticated;
SET ROLE authenticated;
SET test.actor='old';
DO $$ BEGIN
  ASSERT NOT hr_is_company_super_admin(md5('c')::uuid);
  ASSERT hr_admin_get_my_access(md5('c')::uuid)#>'{permissions,menus}'='[]';
  ASSERT NOT has_table_privilege(current_user,'user_roles','update');
  ASSERT NOT has_table_privilege(current_user,'hris_requests','update');
  ASSERT NOT EXISTS(SELECT FROM os_eval_criteria);
END $$;
SET test.actor='owner';
DO $$
DECLARE c uuid:=md5('c')::uuid;
BEGIN
  ASSERT hr_is_company_super_admin(c);
  ASSERT hr_admin_upsert_user_by_email(c,'owner@demo.test','custom','Owner',
     '{"menus":["dashboard"],"actions":[],"allowed_location_ids":null}',true)->>'ok'='false';
  ASSERT hr_admin_remove_user(c,(SELECT id FROM user_roles WHERE user_id=auth.uid()))->>'ok'='false';
  ASSERT hr_admin_list_users(c)->>'ok'='true';
  INSERT INTO os_eval_periods(id,company_id,nama_periode,frequency,start_date,end_date,cut_off_date)
    VALUES(c,c,'Tes','MONTHLY',current_date,current_date,current_date);
  INSERT INTO os_eval_tokens(company_id,period_id,location_id,token,expires_at)
    VALUES(c,c,md5('X')::uuid,'token-test',now()+interval '1 day');
  ASSERT hr_photo_context('demo','evaluasi','{"token":"token-test"}')->>'location_id'=md5('X')::uuid::text;
  ASSERT hr_photo_context('demo','evaluasi','{"token":"other"}') IS NULL;
  INSERT INTO os_evaluations(company_id,period_id,employee_id,evaluator_type,avg_score)
    SELECT c,c,id,'HRD',4 FROM hris_employees;
END $$;
SET test.actor='pic';
DO $$
DECLARE c uuid:=md5('c')::uuid; p jsonb:=hr_admin_get_my_access(c)->'permissions'; req uuid; ticket uuid;
BEGIN
  ASSERT NOT hr_is_company_super_admin(c);
  ASSERT hr_admin_upsert_user_by_email(c,'new@demo.test','super_admin','New',p,true)->>'ok'='false';
  ASSERT hr_admin_upsert_user_by_email(c,'new@demo.test','custom','New',p||'{"allowed_location_ids":null}',true)->>'ok'='false';
  ASSERT hr_admin_upsert_user_by_email(c,'new@demo.test','custom','New',p||'{"actions":["finalize_eval"]}',true)->>'ok'='false';
  ASSERT hr_admin_upsert_user_by_email(c,'new@demo.test','custom','New',p||'{"menus":["bpjs"]}',true)->>'ok'='false';
  ASSERT hr_admin_upsert_user_by_email(c,'new@demo.test','custom','New',p,true)->>'ok'='true';
  ASSERT hr_admin_remove_user(c,(SELECT id FROM user_roles WHERE role='owner'))->>'ok'='false';
  ASSERT (SELECT count(*) FROM os_evaluations)=1;
  UPDATE os_evaluations SET avg_score=2;
  ASSERT NOT FOUND;
  INSERT INTO os_public_feedback(company_id,location_id,service_area,rating,comment) VALUES(c,md5('X')::uuid,'a',4,'ok');
  BEGIN
    UPDATE os_public_feedback SET location_id=md5('Y')::uuid;
    RAISE EXCEPTION 'Lokasi lain diterima';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SELECT id INTO req FROM hris_requests WHERE jenis='SAKIT';
  ASSERT hris_hr_decide_request(req,'DISETUJUI')->>'ok'='false';
  SELECT id INTO req FROM hris_requests WHERE jenis='LUPA_MASUK';
  ASSERT hris_hr_decide_request(req,'lain')->>'ok'='false';
  ASSERT hris_hr_decide_request(req,'disetujui')->>'ok'='true';
  ASSERT hris_hr_decide_request(req,'DISETUJUI')->>'ok'='false';
  ASSERT hris_hr_decide_request(req,'DITOLAK')->>'ok'='false';
  ASSERT NOT EXISTS(SELECT FROM os_eval_tokens);
  ASSERT hr_photo_context('demo','insiden',jsonb_build_object('target',md5('Y')::uuid)) IS NULL;
  ASSERT hr_photo_context('demo','insiden',jsonb_build_object('target',md5('X')::uuid))->>'location_id'=md5('X')::uuid::text;
  ASSERT hr_photo_legacy_map(c,ARRAY['demo/presensi/2026/11/01234567.png'])->>'demo/presensi/2026/11/01234567.png'=md5('X')::uuid::text;
  ticket:=hr_photo_issue(c);
  ASSERT hr_photo_check(ticket,'demo','demo/pengajuan/x',md5('X')::uuid,false,c);
  ASSERT NOT hr_photo_check(ticket,'demo','demo/pengajuan/x',md5('Y')::uuid,false,c);
  ASSERT NOT hr_photo_check(gen_random_uuid(),'demo','demo/pengajuan/x',md5('X')::uuid,false,c);
END $$;
SET test.actor='owner';
DO $$ BEGIN
  ASSERT hris_hr_decide_request((SELECT id FROM hris_requests WHERE jenis='SAKIT'),'DITOLAK')->>'ok'='true';
  UPDATE os_eval_periods SET status='finalized';
  ASSERT FOUND;
  ASSERT hr_photo_context('demo','evaluasi','{"token":"token-test"}') IS NULL;
  BEGIN
    UPDATE os_eval_periods SET status='open';
    RAISE EXCEPTION 'Periode dibuka ulang';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM os_evaluations;
    RAISE EXCEPTION 'Nilai final terhapus';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM hris_audit_logs WHERE action='APPROVE_REQUEST')=1;
  ASSERT (SELECT count(*) FROM hris_audit_logs WHERE action='REJECT_REQUEST')=1;
  ASSERT (SELECT count(*) FROM hris_attendance WHERE keterangan LIKE '[KOREKSI MASUK]%')=1;
  ASSERT NOT EXISTS (SELECT FROM companies WHERE integrations ? 'people_drive_secret');
  ASSERT hr_drive_config(md5('c')::uuid)->>'secret'='private-test';
END $$;
