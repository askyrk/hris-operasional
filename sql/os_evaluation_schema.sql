-- =============================================================================
-- MODUL PENILAIAN TENAGA OUTSOURCING (OS) & KORLAP — HRIS PAMUJA (VEROPSA)
-- File: sql/os_evaluation_schema.sql
-- Target: Supabase PostgreSQL (Shared Multi-Tenant, UUID company_id, Strict RLS)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. ALTER TABEL EKSISTING: hris_employees
--    Tambahkan flag is_korlap untuk menandai Koordinator Lapangan
-- -----------------------------------------------------------------------------
ALTER TABLE public.hris_employees
  ADD COLUMN IF NOT EXISTS is_korlap boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_hris_employees_company_korlap
  ON public.hris_employees (company_id)
  WHERE is_korlap = true;

-- -----------------------------------------------------------------------------
-- 2. HELPER AKSES RLS MULTI-TENANT (berbasis user_roles.company_id uuid)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_user_has_company_access(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.company_id = p_company_id
      AND coalesce((to_jsonb(ur)->>'is_active')::boolean, true)
  );
$$;

REVOKE ALL ON FUNCTION public.os_user_has_company_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_user_has_company_access(uuid) TO authenticated;

-- -----------------------------------------------------------------------------
-- 3. TABEL: os_eval_periods (Periode Penilaian Fleksibel)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.os_eval_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  nama_periode text NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('BIWEEKLY', 'MONTHLY', 'QUARTERLY', 'CUSTOM')),
  start_date date NOT NULL,
  end_date date NOT NULL,
  cut_off_date date NOT NULL,
  target_work_days integer CHECK (target_work_days IS NULL OR target_work_days > 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'finalized')),
  notes text,
  finalized_at timestamptz,
  finalized_by uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_os_eval_periods_dates CHECK (end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_os_eval_periods_company_status
  ON public.os_eval_periods (company_id, status, start_date DESC);

-- -----------------------------------------------------------------------------
-- 4. TABEL: os_korlap_members (Mapping Korlap <-> Anggota OS, maks 2 Korlap/OS)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.os_korlap_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  korlap_id uuid NOT NULL REFERENCES public.hris_employees(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES public.hris_employees(id) ON DELETE CASCADE,
  assigned_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_os_korlap_member UNIQUE (company_id, korlap_id, member_id),
  CONSTRAINT chk_os_korlap_not_self CHECK (korlap_id <> member_id)
);

CREATE INDEX IF NOT EXISTS idx_os_korlap_members_korlap
  ON public.os_korlap_members (company_id, korlap_id);

CREATE INDEX IF NOT EXISTS idx_os_korlap_members_member
  ON public.os_korlap_members (company_id, member_id);

-- Trigger validasi:
--   1) korlap_id dan member_id milik company_id yang sama
--   2) korlap_id wajib is_korlap = true
--   3) 1 member_id maksimal dipegang 2 Korlap
CREATE OR REPLACE FUNCTION public.os_trg_validate_korlap_member()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_korlap_ok boolean;
  v_member_ok boolean;
  v_existing_count integer;
BEGIN
  IF NEW.korlap_id = NEW.member_id THEN
    RAISE EXCEPTION 'Korlap tidak boleh menjadi anggota dirinya sendiri.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.hris_employees
    WHERE id = NEW.korlap_id
      AND company_id = NEW.company_id
      AND is_korlap = true
  ) INTO v_korlap_ok;

  IF NOT v_korlap_ok THEN
    RAISE EXCEPTION 'Karyawan penilai belum aktif sebagai Korlap pada perusahaan ini.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.hris_employees
    WHERE id = NEW.member_id
      AND company_id = NEW.company_id
  ) INTO v_member_ok;

  IF NOT v_member_ok THEN
    RAISE EXCEPTION 'Anggota OS tidak ditemukan pada perusahaan ini.';
  END IF;

  SELECT COUNT(*)
  INTO v_existing_count
  FROM public.os_korlap_members m
  WHERE m.company_id = NEW.company_id
    AND m.member_id = NEW.member_id
    AND (TG_OP = 'INSERT' OR m.id <> NEW.id);

  IF v_existing_count >= 2 THEN
    RAISE EXCEPTION '1 tenaga OS maksimal hanya boleh dipegang oleh 2 Korlap.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_os_validate_korlap_member ON public.os_korlap_members;
CREATE TRIGGER trg_os_validate_korlap_member
  BEFORE INSERT OR UPDATE ON public.os_korlap_members
  FOR EACH ROW
  EXECUTE FUNCTION public.os_trg_validate_korlap_member();

-- -----------------------------------------------------------------------------
-- 5. TABEL: os_eval_tokens (Link Bertoken Tanpa Login untuk Pejabat Lokasi)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.os_eval_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  period_id uuid NOT NULL REFERENCES public.os_eval_periods(id) ON DELETE CASCADE,
  location_id uuid NOT NULL REFERENCES public.hris_locations(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE DEFAULT encode(gen_random_bytes(24), 'hex'),
  pejabat_name text,
  pejabat_jabatan text,
  pejabat_wa text,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_os_eval_tokens_company_period
  ON public.os_eval_tokens (company_id, period_id, location_id);

-- -----------------------------------------------------------------------------
-- 6. TABEL: os_evaluations (Skor Mentah dari Korlap, Pejabat Lokasi, & HRD)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.os_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  period_id uuid NOT NULL REFERENCES public.os_eval_periods(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.hris_employees(id) ON DELETE CASCADE,
  evaluator_type text NOT NULL CHECK (evaluator_type IN ('KORLAP', 'PEJABAT', 'HRD')),
  evaluator_employee_id uuid REFERENCES public.hris_employees(id) ON DELETE SET NULL,
  evaluator_user_id uuid,
  evaluator_name text,
  token_id uuid REFERENCES public.os_eval_tokens(id) ON DELETE SET NULL,
  scores jsonb NOT NULL DEFAULT '{}'::jsonb,
  avg_score numeric(4,2) NOT NULL CHECK (avg_score >= 1.00 AND avg_score <= 5.00),
  notes text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  is_late boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_os_eval_korlap_not_self CHECK (
    evaluator_type <> 'KORLAP'
    OR (evaluator_employee_id IS NOT NULL AND evaluator_employee_id <> employee_id)
  )
);

-- Unik per penilai dalam satu periode
CREATE UNIQUE INDEX IF NOT EXISTS uq_os_eval_korlap
  ON public.os_evaluations (period_id, employee_id, evaluator_employee_id)
  WHERE evaluator_type = 'KORLAP';

CREATE UNIQUE INDEX IF NOT EXISTS uq_os_eval_pejabat
  ON public.os_evaluations (period_id, employee_id)
  WHERE evaluator_type = 'PEJABAT';

CREATE UNIQUE INDEX IF NOT EXISTS uq_os_eval_hrd
  ON public.os_evaluations (period_id, employee_id)
  WHERE evaluator_type = 'HRD';

CREATE INDEX IF NOT EXISTS idx_os_evaluations_company_period
  ON public.os_evaluations (company_id, period_id, evaluator_type);

CREATE INDEX IF NOT EXISTS idx_os_evaluations_employee
  ON public.os_evaluations (company_id, employee_id);

-- -----------------------------------------------------------------------------
-- 7. TABEL: os_incidents (Log Insiden Real-Time Terikat ke employee_id)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.os_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.hris_employees(id) ON DELETE CASCADE,
  location_id uuid REFERENCES public.hris_locations(id) ON DELETE SET NULL,
  incident_date date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Jakarta')::date),
  category text NOT NULL CHECK (category IN ('KOMPLAIN_KLIEN', 'TEGURAN', 'SP', 'APRESIASI', 'LAINNYA')),
  severity text NOT NULL DEFAULT 'SEDANG' CHECK (severity IN ('RENDAH', 'SEDANG', 'TINGGI', 'POSITIF')),
  title text NOT NULL,
  description text,
  reported_by text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_os_incidents_company_emp_date
  ON public.os_incidents (company_id, employee_id, incident_date DESC);

-- -----------------------------------------------------------------------------
-- 8. TABEL: os_eval_snapshots (Audit Trail Terkunci Saat Finalisasi Periode)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.os_eval_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  period_id uuid NOT NULL REFERENCES public.os_eval_periods(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.hris_employees(id) ON DELETE CASCADE,
  location_id uuid REFERENCES public.hris_locations(id) ON DELETE SET NULL,
  is_korlap_snapshot boolean NOT NULL DEFAULT false,
  score_presensi numeric(4,2),
  score_korlap numeric(4,2),
  score_korlap_compliance numeric(4,2),
  score_pejabat numeric(4,2),
  score_hrd numeric(4,2),
  final_score numeric(4,2),
  weights_used jsonb NOT NULL DEFAULT '{}'::jsonb,
  completeness_label text NOT NULL DEFAULT 'Menunggu',
  has_red_flag boolean NOT NULL DEFAULT false,
  red_flag_detail text,
  recommendation text,
  attendance_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  incident_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  finalized_at timestamptz NOT NULL DEFAULT now(),
  finalized_by uuid,
  CONSTRAINT uq_os_eval_snapshot_period_emp UNIQUE (period_id, employee_id)
);

CREATE INDEX IF NOT EXISTS idx_os_eval_snapshots_company_period
  ON public.os_eval_snapshots (company_id, period_id);

CREATE INDEX IF NOT EXISTS idx_os_eval_snapshots_employee
  ON public.os_eval_snapshots (company_id, employee_id, finalized_at DESC);

-- -----------------------------------------------------------------------------
-- 9. ROW-LEVEL SECURITY (RLS) KETAT UNTUK SEMUA TABEL os_*
--    - Hanya authenticated admin/HR yang terdaftar di user_roles.company_id
--    - Role anon TIDAK memiliki akses langsung ke tabel (wajib via RPC)
-- -----------------------------------------------------------------------------
ALTER TABLE public.os_eval_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.os_korlap_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.os_eval_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.os_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.os_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.os_eval_snapshots ENABLE ROW LEVEL SECURITY;

-- os_eval_periods
DROP POLICY IF EXISTS os_eval_periods_tenant_all ON public.os_eval_periods;
CREATE POLICY os_eval_periods_tenant_all
  ON public.os_eval_periods
  FOR ALL
  TO authenticated
  USING (public.os_user_has_company_access(company_id))
  WITH CHECK (public.os_user_has_company_access(company_id));

-- os_korlap_members
DROP POLICY IF EXISTS os_korlap_members_tenant_all ON public.os_korlap_members;
CREATE POLICY os_korlap_members_tenant_all
  ON public.os_korlap_members
  FOR ALL
  TO authenticated
  USING (public.os_user_has_company_access(company_id))
  WITH CHECK (public.os_user_has_company_access(company_id));

-- os_eval_tokens
DROP POLICY IF EXISTS os_eval_tokens_tenant_all ON public.os_eval_tokens;
CREATE POLICY os_eval_tokens_tenant_all
  ON public.os_eval_tokens
  FOR ALL
  TO authenticated
  USING (public.os_user_has_company_access(company_id))
  WITH CHECK (public.os_user_has_company_access(company_id));

-- os_evaluations
DROP POLICY IF EXISTS os_evaluations_tenant_all ON public.os_evaluations;
CREATE POLICY os_evaluations_tenant_all
  ON public.os_evaluations
  FOR ALL
  TO authenticated
  USING (public.os_user_has_company_access(company_id))
  WITH CHECK (public.os_user_has_company_access(company_id));

-- os_incidents
DROP POLICY IF EXISTS os_incidents_tenant_all ON public.os_incidents;
CREATE POLICY os_incidents_tenant_all
  ON public.os_incidents
  FOR ALL
  TO authenticated
  USING (public.os_user_has_company_access(company_id))
  WITH CHECK (public.os_user_has_company_access(company_id));

-- os_eval_snapshots
DROP POLICY IF EXISTS os_eval_snapshots_tenant_all ON public.os_eval_snapshots;
CREATE POLICY os_eval_snapshots_tenant_all
  ON public.os_eval_snapshots
  FOR ALL
  TO authenticated
  USING (public.os_user_has_company_access(company_id))
  WITH CHECK (public.os_user_has_company_access(company_id));

-- -----------------------------------------------------------------------------
-- 10. INTERNAL HELPER: RESOLVE TENANT & AUTH KORLAP (NON-PUBLIC)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_resolve_company_id(
  p_slug text DEFAULT NULL,
  p_domain text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cid uuid;
  v_slug text := lower(nullif(trim(coalesce(p_slug, '')), ''));
  v_domain text := lower(nullif(trim(coalesce(p_domain, '')), ''));
BEGIN
  IF v_slug IS NOT NULL THEN
    SELECT id INTO v_cid
    FROM public.companies
    WHERE lower(slug) = v_slug
    LIMIT 1;
    RETURN v_cid;
  END IF;

  IF v_domain IS NOT NULL THEN
    SELECT id INTO v_cid
    FROM public.companies c
    WHERE lower(coalesce(c.domain, '')) = v_domain
       OR (
         c.domains IS NOT NULL
         AND jsonb_typeof(c.domains) = 'array'
         AND EXISTS (
           SELECT 1
           FROM jsonb_array_elements_text(c.domains) d
           WHERE lower(d) = v_domain
         )
       )
    LIMIT 1;
    IF v_cid IS NOT NULL THEN RETURN v_cid; END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.os_resolve_company_id(text, text) FROM PUBLIC;

-- -----------------------------------------------------------------------------
-- 11. RPC SECURITY DEFINER UNTUK KORLAP (index.html + js/emp-eval.js)
--     Karyawan biasa (is_korlap = false) langsung mendapat is_korlap = false.
-- -----------------------------------------------------------------------------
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
  v_periods jsonb;
  v_members jsonb;
  v_evals jsonb;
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
    AND (e.nik_ktp = v_nik OR e.nik_karyawan = v_nik)
    AND (e.pin = v_pin OR e.pin_code = v_pin)
    AND e.status_kerja = 'AKTIF'
  LIMIT 1;

  IF v_emp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi karyawan tidak valid.');
  END IF;

  IF NOT coalesce(v_emp.is_korlap, false) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'is_korlap', false,
      'pending_count', 0
    );
  END IF;

  -- Daftar periode open milik perusahaan
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.id,
      'nama_periode', p.nama_periode,
      'frequency', p.frequency,
      'start_date', p.start_date,
      'end_date', p.end_date,
      'cut_off_date', p.cut_off_date,
      'status', p.status
    ) ORDER BY p.cut_off_date ASC, p.start_date DESC
  ), '[]'::jsonb)
  INTO v_periods
  FROM public.os_eval_periods p
  WHERE p.company_id = v_emp.company_id
    AND p.status = 'open';

  -- Daftar anggota aktif binaan Korlap ini (bukan diri sendiri)
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', m.id,
      'nama_lengkap', m.nama_lengkap,
      'jabatan', coalesce(m.jabatan, ''),
      'kategori', coalesce(m.kategori, 'OS'),
      'location_name', coalesce(l.nama_lokasi, '-')
    ) ORDER BY m.nama_lengkap ASC
  ), '[]'::jsonb)
  INTO v_members
  FROM public.os_korlap_members km
  JOIN public.hris_employees m
    ON m.id = km.member_id
   AND m.company_id = km.company_id
  LEFT JOIN public.hris_locations l
    ON l.id = m.location_id AND l.company_id = m.company_id
  WHERE km.company_id = v_emp.company_id
    AND km.korlap_id = v_emp.id
    AND km.member_id <> v_emp.id
    AND m.status_kerja = 'AKTIF';

  -- Penilaian milik Korlap ini sendiri pada periode open
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', ev.id,
      'period_id', ev.period_id,
      'employee_id', ev.employee_id,
      'scores', ev.scores,
      'avg_score', ev.avg_score,
      'notes', coalesce(ev.notes, ''),
      'submitted_at', ev.submitted_at,
      'is_late', ev.is_late
    )
  ), '[]'::jsonb)
  INTO v_evals
  FROM public.os_evaluations ev
  JOIN public.os_eval_periods p
    ON p.id = ev.period_id AND p.company_id = ev.company_id
   AND p.status = 'open'
  WHERE ev.company_id = v_emp.company_id
    AND ev.evaluator_type = 'KORLAP'
    AND ev.evaluator_employee_id = v_emp.id;

  -- Hitung total pasangan (periode open x anggota aktif) yang belum dinilai Korlap ini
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

REVOKE ALL ON FUNCTION public.os_korlap_get_tasks(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_korlap_get_tasks(text, text, text, text) TO anon, authenticated;

-- Submit / update penilaian anggota oleh Korlap (4 indikator teknis 1-5)
CREATE OR REPLACE FUNCTION public.os_korlap_submit_eval(
  p_nik text,
  p_pin text,
  p_period_id uuid,
  p_employee_id uuid,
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
  v_is_member boolean;
  v_s1 integer;
  v_s2 integer;
  v_s3 integer;
  v_s4 integer;
  v_avg numeric(4,2);
  v_need_note boolean;
  v_notes text := trim(coalesce(p_notes, ''));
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
    AND (e.nik_ktp = v_nik OR e.nik_karyawan = v_nik)
    AND (e.pin = v_pin OR e.pin_code = v_pin)
    AND e.status_kerja = 'AKTIF'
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

  SELECT EXISTS (
    SELECT 1
    FROM public.os_korlap_members km
    JOIN public.hris_employees m ON m.id = km.member_id AND m.company_id = km.company_id
    WHERE km.company_id = v_emp.company_id
      AND km.korlap_id = v_emp.id
      AND km.member_id = p_employee_id
      AND m.status_kerja = 'AKTIF'
  ) INTO v_is_member;

  IF NOT v_is_member THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Karyawan ini tidak terdaftar sebagai anggota binaan Anda.');
  END IF;

  -- Validasi 4 indikator teknis (1..5)
  BEGIN
    v_s1 := (p_scores->>'kedisiplinan')::integer;
    v_s2 := (p_scores->>'kualitas_teknis')::integer;
    v_s3 := (p_scores->>'kepatuhan_sop')::integer;
    v_s4 := (p_scores->>'kerjasama')::integer;
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Format skor tidak valid.');
  END;

  IF v_s1 IS NULL OR v_s2 IS NULL OR v_s3 IS NULL OR v_s4 IS NULL
     OR v_s1 NOT BETWEEN 1 AND 5
     OR v_s2 NOT BETWEEN 1 AND 5
     OR v_s3 NOT BETWEEN 1 AND 5
     OR v_s4 NOT BETWEEN 1 AND 5 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Semua 4 indikator wajib diisi dengan nilai 1 sampai 5.');
  END IF;

  -- Wajib isi catatan jika ada nilai 1, 2, atau 5
  v_need_note := (v_s1 IN (1, 2, 5) OR v_s2 IN (1, 2, 5) OR v_s3 IN (1, 2, 5) OR v_s4 IN (1, 2, 5));
  IF v_need_note AND length(v_notes) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Wajib mengisi catatan singkat jika memberi skor 1, 2, atau 5.');
  END IF;

  v_avg := round(((v_s1 + v_s2 + v_s3 + v_s4)::numeric / 4.0), 2);
  v_is_late := ((now() AT TIME ZONE 'Asia/Jakarta')::date > v_period.cut_off_date);

  INSERT INTO public.os_evaluations (
    company_id, period_id, employee_id,
    evaluator_type, evaluator_employee_id, evaluator_name,
    scores, avg_score, notes, submitted_at, is_late, updated_at
  )
  VALUES (
    v_emp.company_id, v_period.id, p_employee_id,
    'KORLAP', v_emp.id, v_emp.nama_lengkap,
    jsonb_build_object(
      'kedisiplinan', v_s1,
      'kualitas_teknis', v_s2,
      'kepatuhan_sop', v_s3,
      'kerjasama', v_s4
    ),
    v_avg,
    nullif(v_notes, ''),
    now(),
    v_is_late,
    now()
  )
  ON CONFLICT (period_id, employee_id, evaluator_employee_id)
  WHERE evaluator_type = 'KORLAP'
  DO UPDATE SET
    scores = EXCLUDED.scores,
    avg_score = EXCLUDED.avg_score,
    notes = EXCLUDED.notes,
    submitted_at = now(),
    is_late = EXCLUDED.is_late,
    updated_at = now()
  RETURNING id INTO v_eval_id;

  RETURN jsonb_build_object(
    'ok', true,
    'evaluation_id', v_eval_id,
    'avg_score', v_avg,
    'is_late', v_is_late
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_korlap_submit_eval(text, text, uuid, uuid, jsonb, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_korlap_submit_eval(text, text, uuid, uuid, jsonb, text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 12. RPC SECURITY DEFINER UNTUK PEJABAT LOKASI (eval.html + js/eval.js)
--     Tanpa login, diakses melalui ?token=...
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_pejabat_get_form(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tok record;
  v_period record;
  v_loc record;
  v_comp record;
  v_emps jsonb;
  v_clean_token text := trim(coalesce(p_token, ''));
BEGIN
  IF v_clean_token = '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID', 'message', 'Token penilaian tidak ditemukan di tautan.');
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
    AND (
      to_jsonb(p)->'target_location_ids' IS NULL
      OR to_jsonb(p)->'target_location_ids' IN ('null'::jsonb, '[]'::jsonb)
      OR (to_jsonb(p)->'target_location_ids') ? v_tok.location_id::text
    );
  IF v_period.id IS NULL OR v_period.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FINALIZED', 'message', 'Periode penilaian sudah ditutup / difinalisasi oleh HR.');
  END IF;

  SELECT * INTO v_loc FROM public.hris_locations WHERE id = v_tok.location_id AND company_id = v_tok.company_id;
  SELECT id, slug, branding INTO v_comp FROM public.companies WHERE id = v_tok.company_id;

  -- Hanya tampilkan OS & Korlap aktif pada lokasi token tersebut (tanpa data sensitif)
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', e.id,
      'nama_lengkap', e.nama_lengkap,
      'jabatan', coalesce(e.jabatan, ''),
      'kategori', coalesce(e.kategori, 'OS'),
      'is_korlap', coalesce(e.is_korlap, false)
    ) ORDER BY e.is_korlap DESC, e.nama_lengkap ASC
  ), '[]'::jsonb)
  INTO v_emps
  FROM public.hris_employees e
  WHERE e.company_id = v_tok.company_id
    AND e.location_id = v_tok.location_id
    AND e.status_kerja = 'AKTIF'
    AND (e.kategori = 'OS' OR coalesce(e.is_korlap, false) = true);

  RETURN jsonb_build_object(
    'ok', true,
    'company', jsonb_build_object(
      'company_name', coalesce(v_comp.branding->>'company_name', 'Portal HRIS'),
      'logo_url', coalesce(v_comp.branding->>'logo_url', ''),
      'primary_color', coalesce(v_comp.branding->>'primary_color', '#EA580C')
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
    'employees', v_emps
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_pejabat_get_form(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_pejabat_get_form(text) TO anon, authenticated;

-- Submit penilaian Pejabat Lokasi (3 indikator makro 1-5) & otomatis tutup token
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
  v_emp_ok boolean;
  v_s1 integer;
  v_s2 integer;
  v_s3 integer;
  v_avg numeric(4,2);
  v_notes text;
  v_need_note boolean;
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

  -- Lock baris token untuk cegah double-submit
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
    AND (
      to_jsonb(p)->'target_location_ids' IS NULL
      OR to_jsonb(p)->'target_location_ids' IN ('null'::jsonb, '[]'::jsonb)
      OR (to_jsonb(p)->'target_location_ids') ? v_tok.location_id::text
    );
  IF v_period.id IS NULL OR v_period.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Periode penilaian sudah difinalisasi oleh HR.');
  END IF;

  v_is_late := ((now() AT TIME ZONE 'Asia/Jakarta')::date > v_period.cut_off_date);

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    BEGIN
      v_emp_id := (v_item->>'employee_id')::uuid;
      v_s1 := (v_item->'scores'->>'etika_sikap')::integer;
      v_s2 := (v_item->'scores'->>'kualitas_kerja')::integer;
      v_s3 := (v_item->'scores'->>'responsif')::integer;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Format skor penilaian tidak valid.';
    END;

    IF v_emp_id IS NULL
       OR v_s1 IS NULL OR v_s2 IS NULL OR v_s3 IS NULL
       OR v_s1 NOT BETWEEN 1 AND 5
       OR v_s2 NOT BETWEEN 1 AND 5
       OR v_s3 NOT BETWEEN 1 AND 5 THEN
      RAISE EXCEPTION 'Semua 3 indikator wajib diisi nilai 1 sampai 5 untuk setiap personel.';
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.hris_employees e
      WHERE e.id = v_emp_id
        AND e.company_id = v_tok.company_id
        AND e.location_id = v_tok.location_id
        AND e.status_kerja = 'AKTIF'
        AND (e.kategori = 'OS' OR coalesce(e.is_korlap, false) = true)
    ) INTO v_emp_ok;

    IF NOT v_emp_ok THEN
      RAISE EXCEPTION 'Terdapat personel yang tidak terdaftar aktif di lokasi ini.';
    END IF;

    v_notes := trim(coalesce(v_item->>'notes', ''));
    v_need_note := (v_s1 IN (1, 2, 5) OR v_s2 IN (1, 2, 5) OR v_s3 IN (1, 2, 5));
    IF v_need_note AND length(v_notes) < 3 THEN
      RAISE EXCEPTION 'Wajib mengisi catatan singkat untuk personel dengan skor 1, 2, atau 5.';
    END IF;

    v_avg := round(((v_s1 + v_s2 + v_s3)::numeric / 3.0), 2);

    INSERT INTO public.os_evaluations (
      company_id, period_id, employee_id,
      evaluator_type, evaluator_name, token_id,
      scores, avg_score, notes, submitted_at, is_late, updated_at
    )
    VALUES (
      v_tok.company_id, v_period.id, v_emp_id,
      'PEJABAT',
      CASE WHEN v_pjab <> '' THEN v_pname || ' (' || v_pjab || ')' ELSE v_pname END,
      v_tok.id,
      jsonb_build_object(
        'etika_sikap', v_s1,
        'kualitas_kerja', v_s2,
        'responsif', v_s3
      ),
      v_avg,
      nullif(v_notes, ''),
      now(),
      v_is_late,
      now()
    )
    ON CONFLICT (period_id, employee_id)
    WHERE evaluator_type = 'PEJABAT'
    DO UPDATE SET
      evaluator_name = EXCLUDED.evaluator_name,
      token_id = EXCLUDED.token_id,
      scores = EXCLUDED.scores,
      avg_score = EXCLUDED.avg_score,
      notes = EXCLUDED.notes,
      submitted_at = now(),
      is_late = EXCLUDED.is_late,
      updated_at = now();

    v_count := v_count + 1;
  END LOOP;

  -- Nonaktifkan token otomatis setelah berhasil disubmit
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

REVOKE ALL ON FUNCTION public.os_pejabat_submit_eval(text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_pejabat_submit_eval(text, text, text, jsonb) TO anon, authenticated;
