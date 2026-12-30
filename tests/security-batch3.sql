-- Psql, database lokal kosong dengan role yang sama seperti security-batch1b.sql.
\set ON_ERROR_STOP on
\ir security-batch2b.sql

INSERT INTO os_monitoring_links(company_id,label,token,scope_type,korlap_ids)
VALUES (md5('c')::uuid,'Tim','3-team','korlap',ARRAY[md5('k1')::uuid,md5('k2')::uuid]);
INSERT INTO hris_requests(company_id,employee_id,jenis,status,tanggal,tanggal_selesai,created_at,alasan)
SELECT md5('c')::uuid,md5('member')::uuid,jenis,status,d::date,last_day::date,ts::date,'privat'
FROM (VALUES
  ('IZIN','DISETUJUI','2026-12-30','2027-01-07','2026-12-01'),
  ('CUTI','DISETUJUI','2027-01-06',NULL,'2026-12-02'),
  ('SAKIT','PENDING','2027-01-06',NULL,'2026-12-03'),
  ('SAKIT','DISETUJUI','2027-01-31','2027-02-03','2026-12-04')
) v(jenis,status,d,last_day,ts);
INSERT INTO hris_attendance(company_id,employee_id,location_id,tanggal,status,jam_masuk,jam_pulang)
SELECT md5(c)::uuid,md5('member')::uuid,md5('site')::uuid,'2027-01-31','HADIR',i::timestamptz,o::timestamptz
FROM (VALUES ('c','2027-01-31 16:59Z','2027-01-31 23:30Z'),
  ('c','2027-01-31 17:00Z',NULL), ('foreign','2027-01-31 12:00Z',NULL)) v(c,i,o);

-- Bandingkan kontrak JSON dengan 2B untuk data yang sama.
CREATE TEMP TABLE before_3 AS
SELECT mode, d, os_monitor_get_data('3-team',mode,d,'2027-01') AS expected
FROM (VALUES ('today',date '2027-01-01'),('today','2027-01-06'),('today','2027-01-31'),
  ('today','2027-03-01'),('7d',NULL),('month',NULL)) cases(mode,d);
GRANT SELECT ON before_3 TO anon;

\ir ../sql/patch_audit_batch3_20261231.sql
\ir ../sql/patch_audit_batch3_20261231.sql

DO $$
BEGIN
  ASSERT pg_get_indexdef('hris_att_company_date_id'::regclass) LIKE '%(company_id, tanggal, id)';
  ASSERT pg_get_indexdef('hris_req_company_created_id'::regclass) LIKE '%(company_id, created_at DESC, id)';
  ASSERT pg_get_indexdef('hris_req_approved_dates'::regclass) LIKE
    '%(company_id, COALESCE(tanggal_selesai, tanggal), tanggal) WHERE %DISETUJUI%';
  ASSERT NOT has_table_privilege('anon','hris_attendance','SELECT');
  ASSERT NOT has_table_privilege('anon','os_evaluations','INSERT');
END $$;

SET ROLE anon;
DO $$
DECLARE r record; result jsonb; logs jsonb;
BEGIN
  FOR r IN SELECT * FROM before_3 LOOP
    result := os_monitor_get_data('3-team',r.mode,r.d,'2027-01');
    ASSERT result = r.expected AND result->>'ok'='true', result::text;
  END LOOP;
  result := os_monitor_get_data('3-team','month',NULL,'2027-01',md5('site')::uuid::text);
  ASSERT result#>>'{summary,total_personel}'='1' AND result::text NOT LIKE '%privat%';
  logs := result#>'{employees,0,daily_logs}';
  ASSERT jsonb_array_length(logs)=8 AND logs#>>'{0,tanggal}'='2027-01-31'
    AND logs#>>'{0,pulang_lintas_hari}'='true' AND logs#>>'{0,session_count}'='1'
    AND logs#>>'{2,status}'='Cuti' AND logs#>>'{-1,session_count}'='2',logs::text;
  ASSERT os_monitor_get_data('3-team','month',NULL,'2027-01',md5('X')::uuid::text)->>'ok'='false';
  ASSERT os_monitor_get_data('unknown')->>'ok'='false';
  result := os_monitor_get_data('2a-monitor','month',NULL,'2027-01');
  ASSERT jsonb_array_length(result->'employees')=1006;
  ASSERT (SELECT count(*)=1005 FROM jsonb_array_elements(result->'employees') e WHERE e->'daily_logs'='[]');
END $$;
RESET ROLE;

-- Uji pembaruan lebih dari 1.000 evaluasi yang sudah ada.
INSERT INTO os_eval_tokens(company_id,period_id,location_id,token,expires_at)
VALUES(md5('c')::uuid,md5('2b-period')::uuid,md5('site')::uuid,'3-form',now()+interval '1 day');
SET ROLE anon;
CREATE TEMP TABLE input_3 AS
  SELECT jsonb_agg(jsonb_build_object('employee_id',x->>'id','scores',(
    SELECT jsonb_object_agg(y->>'code',3) FROM jsonb_array_elements(
      CASE WHEN (x->>'is_korlap')::boolean THEN d->'criteria_korlap' ELSE d->'criteria_os' END)y)))
    AS items FROM os_pejabat_get_form('3-form') d, jsonb_array_elements(d->'employees') x;
DO $$
DECLARE items jsonb:=(SELECT input_3.items FROM input_3); result jsonb;
BEGIN
  ASSERT jsonb_array_length(items)=1005;
  ASSERT os_pejabat_submit_eval('3-form','Test','PIC',items-0)->>'ok'='false';
  ASSERT os_pejabat_submit_eval('3-form','Test','PIC',items||(items->0))->>'ok'='false';
  result:=os_pejabat_submit_eval('3-form','Test','PIC',jsonb_set(items,'{-1,scores}','{}'));
  ASSERT result->>'ok'='false' AND result->>'message' LIKE '%Personel:%',result::text;
  ASSERT os_pejabat_get_form('3-form')->>'ok'='true';
END $$;
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT count(*)=1005 AND bool_and(avg_score=4) FROM os_evaluations
    WHERE period_id=md5('2b-period')::uuid AND evaluator_type='PEJABAT');
END $$;
SET ROLE anon;
DO $$
DECLARE items jsonb:=(SELECT input_3.items FROM input_3); result jsonb;
BEGIN
  result:=os_pejabat_submit_eval('3-form','Test','PIC',items);
  ASSERT result->>'submitted_count'='1005',result::text;
  ASSERT os_pejabat_submit_eval('3-form','Test','PIC',items)->>'ok'='false';
END $$;
RESET ROLE;
DO $$ BEGIN
  ASSERT (SELECT count(*)=1005 AND bool_and(avg_score=3) FROM os_evaluations
    WHERE period_id=md5('2b-period')::uuid AND evaluator_type='PEJABAT');
END $$;
