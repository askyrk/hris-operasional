\set ON_ERROR_STOP on
\ir security-batch2a.sql
\ir ../sql/patch_audit_batch2b_20261230.sql
\ir ../sql/patch_audit_batch2b_20261230.sql

-- Tes mandiri di basis data lokal kosong. Jangan gunakan tenant nyata.
SET test.actor='owner';
INSERT INTO hris_locations(id,company_id,kode_lokasi,nama_lokasi,latitude,longitude,radius_meter,is_active)
  VALUES(md5('field2b')::uuid,md5('c')::uuid,'FIELD2B','Lapangan',-6.2,106.8,100,true);
INSERT INTO hris_employees(id,company_id,nik_karyawan,nama_lengkap,status_kerja,location_id,pin_hash,pin_must_change,kategori)
  SELECT md5(n)::uuid,md5('c')::uuid,n,n,'AKTIF',md5('field2b')::uuid,hris_pin_crypt('820051'),false,'OS'
  FROM unnest(ARRAY['FieldA','FieldB']) n;
CREATE TEMP TABLE session_2b AS SELECT hris_emp_login('FieldA','820051','demo')->>'session_token' AS tok;
GRANT SELECT ON session_2b TO anon;
SET ROLE anon;
DO $$
DECLARE t text:=(SELECT tok FROM session_2b); a uuid; r uuid; d jsonb; bad float8;
BEGIN
  ASSERT t LIKE 'es1_%';
  FOREACH bad IN ARRAY ARRAY[NULL::float8,'NaN'::float8,'Infinity'::float8,'-Infinity'::float8,91,-91] LOOP
    ASSERT hris_emp_submit_attendance('FieldA',t,'MASUK',bad,106.8,0,'',p_company_slug=>'demo')->>'ok'='false';
  END LOOP;
  ASSERT hris_emp_submit_attendance('FieldA',t,'MASUK',-6.2,181,0,'',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_submit_attendance('FieldA',t,'MASUK',-6.2,NULL,0,'',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_submit_attendance('FieldA',t,'MASUK',-6.2,106.9,0,'',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_submit_attendance('FieldA',t,'MASUK',-6.2,106.9,0,'','[DINAS LUAR] Laporan lokasi',p_company_slug=>'demo')->>'ok'='false';
  d:=hris_emp_submit_attendance('FieldA',t,'MASUK',-6.2005,106.8,999999,'',p_company_slug=>'demo');
  a:=(d->>'attendance_id')::uuid;
  ASSERT a IS NOT NULL,d::text;
  d:=hris_emp_submit_attendance('FieldA',t,'MASUK',-6.2005,106.8,0,'',p_company_slug=>'demo');
  ASSERT d->>'duplicate'='true' AND d->>'attendance_id'=a::text;
  ASSERT hris_emp_submit_attendance('FieldA',t,'KELUAR',-6.2,106.9,0,'',p_company_slug=>'demo')->>'ok'='false';
  ASSERT hris_emp_submit_attendance('FieldA',t,'KELUAR',-6.2,106.8,50,'',p_company_slug=>'demo')->>'ok'='true';
  d:=hris_emp_submit_attendance('FieldA',t,'KELUAR',-6.2,106.8,50,'',p_company_slug=>'demo');
  ASSERT d->>'duplicate'='true' AND d->>'attendance_id'=a::text;
  ASSERT hris_emp_attach_photo('FieldA',t,a,'MASUK','https://demo.test/m.jpg','demo')->>'ok'='true';
  ASSERT hris_emp_attach_photo('FieldA',t,a,'KELUAR','https://demo.test/k.jpg','demo')->>'ok'='true';
  ASSERT hris_emp_attach_photo('FieldA',t,a,'MASUK','https://demo.test/other.jpg','demo')->>'ok'='false';
  d:=hris_emp_submit_request('FieldA',t,'IZIN','2027-01-12','',' Cuti ','','demo');
  r:=(d->>'request_id')::uuid;
  ASSERT r IS NOT NULL,d::text;
  d:=hris_emp_submit_request('FieldA',t,'IZIN','2027-01-12','','Cuti','','demo');
  ASSERT d->>'duplicate'='true' AND d->>'request_id'=r::text;
  ASSERT hris_emp_attach_photo('FieldB','820051',r,'PENGAJUAN','https://demo.test/r.jpg','demo')->>'ok'='false';
  ASSERT hris_emp_attach_photo('FieldA',t,r,'PENGAJUAN','/api/photo?key=demo/presensi/2027/01/12345678.jpg','demo')->>'ok'='false';
  ASSERT hris_emp_attach_photo('FieldA',t,r,'PENGAJUAN','https://demo.test/r.jpg','demo')->>'ok'='true';
  ASSERT hris_emp_attach_photo('FieldA',t,r,'PENGAJUAN','https://demo.test/r.jpg','demo')->>'ok'='true';
  ASSERT hris_emp_submit_request('FieldA',t,'IZIN','2027-01-12','','Berbeda','','demo')->>'request_id'<>r::text;
END $$;
RESET ROLE;
DO $$
DECLARE t text:=(SELECT tok FROM session_2b); e uuid:=md5('FieldA')::uuid;
BEGIN
  ASSERT (SELECT count(*)=1 AND min(jarak_masuk_meter)=56 AND min(jarak_pulang_meter)=0 FROM hris_attendance WHERE employee_id=e);
  ASSERT (SELECT count(*)=2 AND count(foto_bukti_url)=1 FROM hris_requests WHERE employee_id=e);
  UPDATE companies SET features=features||'{"people_dinas_luar":true}' WHERE slug='demo';
  ASSERT hris_emp_submit_attendance('FieldA',t,'MASUK',-6.2,106.9,0,'','[DINAS LUAR] Laporan lokasi',p_company_slug=>'demo')->>'ok'='true';
  UPDATE hris_attendance SET jam_masuk=now()-interval '17 hours' WHERE employee_id=e AND jam_pulang IS NULL;
  UPDATE hris_attendance SET jam_masuk=now()-interval '48 hours',jam_pulang=now()-interval '47 hours'
    WHERE employee_id=e AND jam_pulang IS NOT NULL;
  ASSERT hris_emp_submit_attendance('FieldA',t,'KELUAR',-6.2,106.8,0,'',p_company_slug=>'demo')->>'ok'='false';
  UPDATE hris_employees SET is_shift_24h=true WHERE id=e;
  UPDATE hris_attendance SET jam_masuk=now()-interval '29 hours' WHERE employee_id=e AND jam_pulang IS NULL;
  ASSERT hris_emp_submit_attendance('FieldA',t,'KELUAR',-6.2,106.8,0,'',p_company_slug=>'demo')->>'ok'='false';
  UPDATE hris_attendance SET jam_masuk=now()-interval '25 hours' WHERE employee_id=e AND jam_pulang IS NULL;
  ASSERT hris_emp_submit_attendance('FieldA',t,'KELUAR',-6.2,106.8,0,'',p_company_slug=>'demo')->>'ok'='true';
END $$;

-- Tautan Korlap selalu mengikuti relasi aktif dan lokasi. Data lama wajib dinilai ulang sebelum nominasi.
SET ROLE authenticated;
DO $$ BEGIN
  BEGIN
    INSERT INTO os_quick_eval_links(company_id,title,period_label,location_ids,korlap_id,token)
      VALUES(md5('c')::uuid,'Uji','Jan',ARRAY[md5('site')::uuid],md5('member')::uuid,'2b-not-leader');
    RAISE EXCEPTION 'Anggota biasa tidak boleh dijadikan Korlap';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
INSERT INTO os_quick_eval_links(id,company_id,title,period_label,location_ids,korlap_id,token)
  VALUES(md5('ql')::uuid,md5('c')::uuid,'Uji','Jan',ARRAY[md5('site')::uuid],md5('k1')::uuid,'2b-team');
RESET ROLE;
INSERT INTO os_quick_eval_entries(link_id,employee_id,company_id,location_id,evaluator_name,evaluator_role,
  score_disiplin,score_kualitas,score_tanggung_jawab,score_sikap,score_kerjasama,avg_score,recommendation)
  VALUES(md5('ql')::uuid,md5('member')::uuid,md5('c')::uuid,md5('site')::uuid,'Penilai','Korlap',4,4,4,4,4,4,'Pertahankan');
SET ROLE authenticated;
DO $$ BEGIN
  ASSERT EXISTS(SELECT FROM os_quick_eval_entries WHERE link_id=md5('ql')::uuid);
END $$;
RESET ROLE;
SET ROLE anon;
DO $$
DECLARE m uuid:=md5('member')::uuid; d jsonb;
  choices jsonb:=jsonb_build_array(jsonb_build_object('employee_id',m,'reason','Disiplin'));
BEGIN
  d:=os_quick_eval_get_context('2b-team');
  ASSERT d->>'scope_type'='korlap' AND jsonb_array_length(d->'employees')=1 AND d#>>'{employees,0,id}'=m::text,d::text;
  ASSERT os_quick_eval_set_top_candidates('2b-team',choices)->>'ok'='false';
  ASSERT os_quick_eval_submit_entry('2b-team',md5('k2')::uuid,'Penilai','Korlap',4,4,4,4,4,4,4,4,'Pertahankan')->>'ok'='false';
  ASSERT os_quick_eval_submit_entry('2b-team',m,'Penilai','Korlap',4,4,4,4,4,4,4,4,'Pertahankan')->>'ok'='true';
  ASSERT os_quick_eval_set_top_candidates('2b-team',choices)->>'ok'='true';
END $$;
RESET ROLE;
UPDATE hris_employees SET status_kerja='NONAKTIF' WHERE id=md5('k1')::uuid;
DO $$ BEGIN
  ASSERT os_quick_eval_get_context('2b-team')->'employees'='[]'::jsonb;
  ASSERT os_quick_eval_get_context('2b-team')->'entries'='[]'::jsonb;
END $$;
UPDATE hris_employees SET status_kerja='AKTIF' WHERE id=md5('k1')::uuid;

-- Lebih dari 1.000 personel dengan nama sama, termasuk hari terakhir mantan karyawan.
INSERT INTO hris_employees(company_id,location_id,nama_lengkap,nik_karyawan,kategori,status_kerja,tanggal_masuk)
  SELECT md5('c')::uuid,md5('site')::uuid,'Nama sama','batch2b-'||n,'OS','AKTIF','2027-01-31' FROM generate_series(1,1001)n;
INSERT INTO os_eval_periods(id,company_id,nama_periode,frequency,start_date,end_date,cut_off_date,target_location_ids)
  VALUES(md5('2b-period')::uuid,md5('c')::uuid,'Pejabat','MONTHLY','2027-01-01','2027-01-31','2027-01-31',ARRAY[md5('site')::uuid]);
INSERT INTO os_eval_tokens(company_id,period_id,location_id,token,expires_at)
  VALUES(md5('c')::uuid,md5('2b-period')::uuid,md5('site')::uuid,'2b-form',now()+interval '1 day');
SET ROLE anon;
DO $$
DECLARE d jsonb:=os_pejabat_get_form('2b-form'); items jsonb; result jsonb;
BEGIN
  ASSERT d->>'employee_count'='1005',left(d::text,350);
  ASSERT (SELECT count(DISTINCT x->>'id')=1005 AND bool_or(x->>'id'=md5('former')::uuid::text)
    AND NOT bool_or(x->>'id' IN (md5('future')::uuid::text,md5('past')::uuid::text))
    FROM jsonb_array_elements(d->'employees') x);
  SELECT jsonb_agg(jsonb_build_object('employee_id',x->>'id','scores',(
    SELECT jsonb_object_agg(y->>'code',4) FROM jsonb_array_elements(
      CASE WHEN (x->>'is_korlap')::boolean THEN d->'criteria_korlap' ELSE d->'criteria_os' END)y)))
    INTO items FROM jsonb_array_elements(d->'employees') x;
  ASSERT os_pejabat_submit_eval('2b-form','Test','PIC',items-0)->>'ok'='false';
  ASSERT os_pejabat_submit_eval('2b-form','Test','PIC',items||(items->0))->>'ok'='false';
  result:=os_pejabat_submit_eval('2b-form','Test','PIC',items);
  ASSERT result->>'submitted_count'='1005',result::text;
  ASSERT os_pejabat_get_form('2b-form')->>'code'='USED';
END $$;
RESET ROLE;
