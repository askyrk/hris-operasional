-- Jalankan dengan psql di database lokal KOSONG dengan role anon dan authenticated.
\set ON_ERROR_STOP on
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT md5('admin')::uuid $$;
CREATE TABLE companies (id uuid PRIMARY KEY, slug text, branding jsonb);
CREATE TABLE user_roles (user_id uuid, company_id uuid, is_active boolean, permissions jsonb);
CREATE TABLE hris_locations (id uuid PRIMARY KEY, company_id uuid, nama_lokasi text, kota text);
CREATE TABLE hris_employees (id uuid PRIMARY KEY, company_id uuid, nama_lengkap text,
  location_id uuid, status_kerja text, is_korlap boolean, jabatan text);
CREATE TABLE os_korlap_members (company_id uuid, korlap_id uuid, member_id uuid);
CREATE TABLE hris_attendance (id uuid, company_id uuid, employee_id uuid, location_id uuid,
  tanggal date, status text, jam_masuk timestamptz, jam_pulang timestamptz, created_at timestamptz, keterangan text);
CREATE TABLE hris_requests (company_id uuid, employee_id uuid, status text, jenis text,
  alasan text, tanggal date, tanggal_selesai date, created_at timestamptz);
GRANT SELECT ON user_roles, hris_locations TO authenticated;
GRANT USAGE ON SCHEMA auth TO authenticated;
\ir ../sql/standalone_monitoring_links.sql

INSERT INTO companies VALUES (md5('c')::uuid, 'C'), (md5('other')::uuid, 'Other');
INSERT INTO user_roles VALUES (auth.uid(), md5('c')::uuid, true, '{}');
INSERT INTO hris_locations SELECT md5(n)::uuid, md5('c')::uuid, n FROM unnest(ARRAY['X','Y','Z']) n;
INSERT INTO hris_employees
SELECT md5(n)::uuid, md5(c)::uuid, n, md5(l)::uuid, st, leader
FROM (VALUES ('A','c','Z','AKTIF',true), ('B','c','Z','AKTIF',true),
  ('one','c','X','AKTIF',false), ('two','c','Y','AKTIF',false),
  ('outside','c','X','AKTIF',false), ('former','c','X','NONAKTIF',false),
  ('foreign','other','X','AKTIF',true)) e(n,c,l,st,leader);
INSERT INTO os_korlap_members
SELECT md5('c')::uuid, md5(k)::uuid, md5(m)::uuid
FROM (VALUES ('A','one'),('A','two'),('A','former'),('A','foreign'),('B','two'),('B','outside')) x(k,m);
INSERT INTO hris_attendance (company_id,employee_id,tanggal,status)
SELECT md5(c)::uuid, md5(m)::uuid, (now() AT TIME ZONE 'Asia/Jakarta')::date, 'HADIR'
FROM (VALUES ('c','one'),('c','outside'),('other','two')) x(c,m);
INSERT INTO os_monitoring_links(company_id,label,token,location_ids)
VALUES (md5('c')::uuid,'legacy','old',ARRAY[md5('X')::uuid]);

\ir ../sql/patch_monitoring_korlap_20261221.sql
SET ROLE authenticated;
DO $$
BEGIN
  ASSERT (SELECT member_count FROM os_monitor_korlap_options(md5('c')::uuid) WHERE nama_lengkap='A') = 2;
  INSERT INTO os_monitoring_links(company_id,label,token,scope_type,korlap_ids)
  VALUES (md5('c')::uuid,'team','team','korlap',ARRAY[md5('A')::uuid]);
  UPDATE os_monitoring_links SET scope_type='location', location_ids=ARRAY[md5('X')::uuid],
    korlap_ids='{}' WHERE token='team';
  ASSERT (SELECT scope_type FROM os_monitoring_links WHERE token='team') = 'location';
  UPDATE os_monitoring_links SET scope_type='korlap', location_ids='{}',
    korlap_ids=ARRAY[md5('A')::uuid] WHERE token='team';
  BEGIN
    UPDATE os_monitoring_links SET korlap_ids = ARRAY[md5('foreign')::uuid] WHERE token='team';
    RAISE EXCEPTION 'foreign leader accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

SET ROLE anon;
DO $$
DECLARE d jsonb; mode text;
BEGIN
  ASSERT os_monitor_get_data('old')#>>'{summary,total_personel}' = '2';
  FOREACH mode IN ARRAY ARRAY['today','7d','month'] LOOP
    d := os_monitor_get_data('team',mode);
    ASSERT d->'korlap_names' = '["A"]'::jsonb AND jsonb_array_length(d->'locations') = 2;
    ASSERT d#>>'{summary,total_personel}' = '2' AND d::text NOT LIKE '%outside%';
    ASSERT coalesce(d#>>'{summary,hadir}',d#>>'{summary,total_hadir}') = '1';
    ASSERT os_monitor_get_data('team',mode,p_location_id=>md5('Y')::uuid::text)#>>'{summary,total_personel}' = '1';
    ASSERT os_monitor_get_data('team',mode,p_location_id=>md5('Z')::uuid::text)->>'ok' = 'false';
  END LOOP;
  ASSERT os_monitor_get_data('team')#>>'{summary,belum_absen}' = '1';
  ASSERT os_monitor_get_data('invalid')->>'ok' = 'false';
END $$;
RESET ROLE;
UPDATE os_monitoring_links SET korlap_ids = ARRAY[md5('A')::uuid,md5('B')::uuid] WHERE token='team';
DO $$ BEGIN ASSERT os_monitor_get_data('team')#>>'{summary,total_personel}' = '3'; END $$;
UPDATE hris_employees SET status_kerja='NONAKTIF' WHERE nama_lengkap='B';
DO $$ BEGIN ASSERT os_monitor_get_data('team')#>>'{summary,total_personel}' = '2'; END $$;
DELETE FROM os_korlap_members WHERE korlap_id=md5('A')::uuid;
DO $$ BEGIN
  ASSERT os_monitor_get_data('team')#>>'{summary,total_personel}' = '0';
  ASSERT os_monitor_get_data('team')->'locations' = '[]'::jsonb;
END $$;
UPDATE user_roles SET permissions = '{"menus":["presensi"],"actions":["export_sensitive"],"allowed_location_ids":[]}';
SET ROLE authenticated;
DO $$ BEGIN ASSERT NOT EXISTS (SELECT FROM os_monitoring_links WHERE token='team'); END $$;
RESET ROLE;
UPDATE os_monitoring_links SET is_active=false WHERE token='team';
DO $$ BEGIN ASSERT os_monitor_get_data('team')->>'ok' = 'false'; END $$;
UPDATE os_monitoring_links SET is_active=true, expires_at=now() WHERE token='team';
DO $$ BEGIN ASSERT os_monitor_get_data('team')->>'ok' = 'false'; END $$;

-- Batch 1A. Lengkapi skema lokal untuk pengujian RPC.
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
ALTER TABLE user_roles ADD COLUMN role text DEFAULT 'super_admin';
ALTER TABLE hris_employees ADD COLUMN extra_location_ids uuid[];
CREATE TABLE hris_bpjs(employee_id uuid);
CREATE TABLE os_eval_periods(target_location_ids uuid[]);
CREATE TABLE os_eval_tokens(location_id uuid);
CREATE TABLE os_evaluations(employee_id uuid, evaluator_employee_id uuid);
CREATE TABLE os_eval_snapshots(employee_id uuid, location_id uuid);
CREATE TABLE os_eval_adjustments(employee_id uuid);
CREATE TABLE os_incidents(employee_id uuid, location_id uuid);
CREATE TABLE os_public_feedback(location_id uuid);
CREATE TABLE os_quick_eval_entries(employee_id uuid, location_id uuid);
CREATE TABLE os_quick_eval_links(employee_ids uuid[], location_ids uuid[]);
\ir ../sql/hr_settings_rbac_audit.sql
GRANT DELETE ON hris_employees, hris_locations TO authenticated;
\ir ../sql/patch_audit_batch1a_20261229.sql
\ir ../sql/patch_audit_batch1a_20261229.sql

UPDATE os_monitoring_links SET expires_at=NULL WHERE token='team';
INSERT INTO os_korlap_members VALUES
  (md5('c')::uuid,md5('A')::uuid,md5('one')::uuid),
  (md5('c')::uuid,md5('A')::uuid,md5('outside')::uuid);
DELETE FROM hris_attendance WHERE employee_id=md5('outside')::uuid;
UPDATE hris_attendance SET status='SAKIT', keterangan='PRIVATE-ATT';
INSERT INTO hris_requests(company_id,employee_id,status,jenis,alasan,tanggal)
VALUES (md5('c')::uuid,md5('outside')::uuid,'DISETUJUI','IZIN','PRIVATE-REQ',(now() AT TIME ZONE 'Asia/Jakarta')::date);
SET ROLE anon;
DO $$
DECLARE d jsonb; mode text; link text;
BEGIN
  ASSERT NOT has_function_privilege(current_user,'hr_admin_manage_master(uuid,text,uuid,text)','execute');
  FOREACH link IN ARRAY ARRAY['team','old'] LOOP
    FOREACH mode IN ARRAY ARRAY['today','7d','month'] LOOP
      d := os_monitor_get_data(link,mode);
      ASSERT d->>'ok' = 'true' AND d::text LIKE '%Sakit%' AND d::text LIKE '%Izin%';
      ASSERT d::text NOT LIKE '%PRIVATE-%' AND d::text NOT LIKE '%keterangan%';
    END LOOP;
  END LOOP;
END $$;
RESET ROLE;

UPDATE user_roles SET permissions='{"menus":["karyawan","lokasi"],"actions":["manage_admins","deactivate_emp"],"allowed_location_ids":[]}';
SET ROLE authenticated;
DO $$
BEGIN
  ASSERT NOT has_table_privilege(current_user,'hris_employees','delete');
  ASSERT NOT has_table_privilege(current_user,'hris_locations','delete');
  PERFORM hr_admin_manage_master(md5('c')::uuid,'employee',md5('former')::uuid,'delete');
  RAISE EXCEPTION 'Cakupan kosong diizinkan';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
RESET ROLE;
UPDATE user_roles SET permissions = permissions || '{"allowed_location_ids":null}';
INSERT INTO hris_locations(id,company_id,nama_lokasi) VALUES (md5('empty')::uuid,md5('c')::uuid,'Kosong');
INSERT INTO os_korlap_members VALUES (md5('c')::uuid,md5('A')::uuid,md5('former')::uuid);
ALTER TABLE hris_audit_logs ADD CONSTRAINT simulate_failure CHECK (false) NOT VALID;
SET ROLE authenticated;
DO $$
DECLARE cid uuid := md5('c')::uuid; eid uuid := md5('former')::uuid;
BEGIN
  BEGIN
    PERFORM hr_admin_manage_master(md5('other')::uuid,'employee',eid,'delete');
    RAISE EXCEPTION 'Tenant lain diizinkan';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  ASSERT hr_admin_manage_master(cid,'employee',md5('one')::uuid,'delete')->>'ok'='false';
  ASSERT hr_admin_manage_master(cid,'location',md5('X')::uuid,'deactivate')->>'ok'='false';
  BEGIN
    PERFORM hr_admin_manage_master(cid,'employee',eid,'delete');
    RAISE EXCEPTION 'Kegagalan log tidak membatalkan transaksi';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
RESET ROLE;
ALTER TABLE hris_audit_logs DROP CONSTRAINT simulate_failure;
DO $$
DECLARE cid uuid := md5('c')::uuid; eid uuid := md5('former')::uuid; lid uuid := md5('empty')::uuid;
BEGIN
  ASSERT EXISTS (SELECT FROM hris_employees WHERE id=eid);
  ASSERT EXISTS (SELECT FROM os_korlap_members WHERE member_id=eid);
  INSERT INTO hris_requests(company_id,employee_id) VALUES (cid,eid);
  ASSERT hr_admin_manage_master(cid,'employee',eid,'delete')->>'ok'='false';
  ASSERT EXISTS (SELECT FROM hris_requests WHERE employee_id=eid);
  DELETE FROM hris_requests WHERE employee_id=eid;
  INSERT INTO hris_attendance(company_id,employee_id) VALUES (cid,eid);
  ASSERT hr_admin_manage_master(cid,'employee',eid,'delete')->>'ok'='false';
  ASSERT EXISTS (SELECT FROM hris_attendance WHERE employee_id=eid);
  DELETE FROM hris_attendance WHERE employee_id=eid;
  INSERT INTO hris_bpjs VALUES (eid);
  ASSERT hr_admin_manage_master(cid,'employee',eid,'delete')->>'ok'='false';
  ASSERT EXISTS (SELECT FROM hris_bpjs WHERE employee_id=eid);
  DELETE FROM hris_bpjs WHERE employee_id=eid;
  INSERT INTO os_evaluations VALUES (md5('one')::uuid,eid);
  ASSERT hr_admin_manage_master(cid,'employee',eid,'delete')->>'ok'='false';
  DELETE FROM os_evaluations WHERE evaluator_employee_id=eid;
  ASSERT hr_admin_manage_master(cid,'employee',eid,'delete')->>'ok'='true';
  ASSERT NOT EXISTS (SELECT FROM os_korlap_members WHERE member_id=eid);
  ASSERT NOT EXISTS (SELECT FROM hris_employees WHERE id=eid);
  ASSERT hr_admin_manage_master(cid,'location',lid,'delete')->>'ok'='false';
  ASSERT hr_admin_manage_master(cid,'location',lid,'deactivate')->>'ok'='true';
  INSERT INTO os_public_feedback VALUES (lid);
  ASSERT hr_admin_manage_master(cid,'location',lid,'delete')->>'ok'='false';
  ASSERT EXISTS (SELECT FROM os_public_feedback WHERE location_id=lid);
  DELETE FROM os_public_feedback WHERE location_id=lid;
  INSERT INTO hris_attendance(company_id,employee_id,location_id) VALUES (cid,md5('one')::uuid,lid);
  ASSERT hr_admin_manage_master(cid,'location',lid,'delete')->>'ok'='false';
  ASSERT EXISTS (SELECT FROM hris_attendance WHERE location_id=lid);
  ASSERT hr_admin_manage_master(cid,'location',lid,'activate')->>'ok'='true';
  ASSERT (SELECT count(*) FROM hris_audit_logs WHERE actor_user_id=auth.uid() AND company_id=cid)=3;
END $$;
INSERT INTO hris_locations(id,company_id,nama_lokasi,is_active)
VALUES (md5('unused')::uuid,md5('c')::uuid,'Tanpa riwayat',false);
SET ROLE authenticated;
DO $$
BEGIN
  ASSERT hr_admin_manage_master(md5('c')::uuid,'location',md5('unused')::uuid,'delete')->>'ok'='true';
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT NOT EXISTS (SELECT FROM hris_locations WHERE id=md5('unused')::uuid);
  ASSERT EXISTS (SELECT FROM hris_audit_logs WHERE action='DELETE_LOCATION_PERMANENT'
    AND details->>'location_id'=md5('unused')::uuid::text);
END $$;
