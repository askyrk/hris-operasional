-- =============================================================================
-- REVISI UPGRADE V2 — MODUL PENILAIAN TENAGA OS & KORLAP (HRIS PAMUJA)
-- File: sql/os_evaluation_v2_upgrade.sql
-- Aman dijalankan di atas V1 (non-destruktif, idempotent, tanpa DROP TABLE)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TABEL INDIKATOR CUSTOM: os_eval_criteria
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.os_eval_criteria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  target_role text NOT NULL CHECK (target_role IN (
    'korlap_to_os',
    'pejabat_to_os',
    'pejabat_to_korlap',
    'os_to_korlap'
  )),
  code text NOT NULL,
  label text NOT NULL,
  description text,
  sort_order integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_os_eval_criteria_company_role_code UNIQUE (company_id, target_role, code)
);

CREATE INDEX IF NOT EXISTS idx_os_eval_criteria_lookup
  ON public.os_eval_criteria (company_id, target_role, is_active, sort_order);

ALTER TABLE public.os_eval_criteria ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS os_eval_criteria_tenant_all ON public.os_eval_criteria;
CREATE POLICY os_eval_criteria_tenant_all
  ON public.os_eval_criteria
  FOR ALL
  TO authenticated
  USING (public.os_user_has_company_access(company_id))
  WITH CHECK (public.os_user_has_company_access(company_id));

-- Tambahkan snapshot kriteria pada periode & setiap baris evaluasi (arsip aman)
ALTER TABLE public.os_eval_periods
  ADD COLUMN IF NOT EXISTS criteria_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.os_evaluations
  ADD COLUMN IF NOT EXISTS criteria_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;

-- -----------------------------------------------------------------------------
-- 2. SEED & HELPER INDIKATOR DEFAULT PER PERUSAHAAN
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_seed_default_criteria(p_company_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_company_id IS NULL THEN
    RETURN;
  END IF;

  -- korlap_to_os (4 indikator default)
  IF NOT EXISTS (
    SELECT 1 FROM public.os_eval_criteria
    WHERE company_id = p_company_id AND target_role = 'korlap_to_os'
  ) THEN
    INSERT INTO public.os_eval_criteria (company_id, target_role, code, label, description, sort_order, is_active)
    VALUES
      (p_company_id, 'korlap_to_os', 'kedisiplinan', 'Kedisiplinan & Kehadiran', 'Ketepatan hadir, seragam, dan sikap kerja harian', 1, true),
      (p_company_id, 'korlap_to_os', 'kualitas_teknis', 'Kualitas Kerja Teknis', 'Kerapian, ketuntasan, dan hasil kerja sesuai target', 2, true),
      (p_company_id, 'korlap_to_os', 'kepatuhan_sop', 'Kepatuhan SOP & Instruksi', 'Mengikuti prosedur kerja, keselamatan, dan arahan', 3, true),
      (p_company_id, 'korlap_to_os', 'kerjasama', 'Kerja Sama & Inisiatif', 'Koordinasi tim dan kecepatan tanggap di lapangan', 4, true)
    ON CONFLICT (company_id, target_role, code) DO NOTHING;
  END IF;

  -- pejabat_to_os (3 indikator default)
  IF NOT EXISTS (
    SELECT 1 FROM public.os_eval_criteria
    WHERE company_id = p_company_id AND target_role = 'pejabat_to_os'
  ) THEN
    INSERT INTO public.os_eval_criteria (company_id, target_role, code, label, description, sort_order, is_active)
    VALUES
      (p_company_id, 'pejabat_to_os', 'etika_sikap', 'Etika & Sikap Kerja', 'Sopan santun, kerapian penampilan, komunikasi dengan staf/tamu', 1, true),
      (p_company_id, 'pejabat_to_os', 'kualitas_kerja', 'Kualitas Hasil Kerja', 'Ketuntasan tugas harian sesuai standar layanan instansi', 2, true),
      (p_company_id, 'pejabat_to_os', 'responsif', 'Responsif & Koordinasi', 'Kecepatan tanggap saat diminta bantuan atau ada kendala', 3, true)
    ON CONFLICT (company_id, target_role, code) DO NOTHING;
  END IF;

  -- pejabat_to_korlap (3 indikator default)
  IF NOT EXISTS (
    SELECT 1 FROM public.os_eval_criteria
    WHERE company_id = p_company_id AND target_role = 'pejabat_to_korlap'
  ) THEN
    INSERT INTO public.os_eval_criteria (company_id, target_role, code, label, description, sort_order, is_active)
    VALUES
      (p_company_id, 'pejabat_to_korlap', 'pengawasan_tim', 'Pengawasan & Disiplin Tim', 'Memastikan seluruh personel OS di lokasi bekerja tertib & rapi', 1, true),
      (p_company_id, 'pejabat_to_korlap', 'komunikasi_instansi', 'Komunikasi dengan Instansi', 'Kecepatan komunikasi & keterbukaan laporan ke Pejabat lokasi', 2, true),
      (p_company_id, 'pejabat_to_korlap', 'penanganan_kendala', 'Penanganan Kendala Lapangan', 'Kecepatan solusi saat ada komplain, absen mendadak, atau rotasi', 3, true)
    ON CONFLICT (company_id, target_role, code) DO NOTHING;
  END IF;

  -- os_to_korlap (3 indikator default untuk feedback anonim anggota)
  IF NOT EXISTS (
    SELECT 1 FROM public.os_eval_criteria
    WHERE company_id = p_company_id AND target_role = 'os_to_korlap'
  ) THEN
    INSERT INTO public.os_eval_criteria (company_id, target_role, code, label, description, sort_order, is_active)
    VALUES
      (p_company_id, 'os_to_korlap', 'kejelasan_arahan', 'Kejelasan Arahan Kerja', 'Memberikan petunjuk tugas dan pembagian jadwal secara jelas & adil', 1, true),
      (p_company_id, 'os_to_korlap', 'dukungan_kendala', 'Dukungan & Respon Kendala', 'Cepat membantu saat anggota mengalami kesulitan di lapangan', 2, true),
      (p_company_id, 'os_to_korlap', 'sikap_komunikasi', 'Sikap & Komunikasi', 'Berkomunikasi dengan sopan, menghargai anggota, dan objektif', 3, true)
    ON CONFLICT (company_id, target_role, code) DO NOTHING;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.os_seed_default_criteria(uuid) FROM PUBLIC;

-- RPC aman untuk dipanggil Admin/HR dari frontend agar seed otomatis tersedia
CREATE OR REPLACE FUNCTION public.os_hr_ensure_default_criteria(p_company_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.os_user_has_company_access(p_company_id) THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses ditolak.');
  END IF;
  PERFORM public.os_seed_default_criteria(p_company_id);
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.os_hr_ensure_default_criteria(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_hr_ensure_default_criteria(uuid) TO authenticated;

-- Seed otomatis untuk seluruh perusahaan eksisting saat migrasi V2 dijalankan
DO $$
DECLARE
  v_comp record;
BEGIN
  FOR v_comp IN SELECT id FROM public.companies LOOP
    PERFORM public.os_seed_default_criteria(v_comp.id);
  END LOOP;
END;
$$;

-- Helper internal: ambil array kriteria aktif untuk (company_id, period_id, target_role)
-- Prioritas: criteria_snapshot pada periode -> os_eval_criteria aktif perusahaan -> fallback default
CREATE OR REPLACE FUNCTION public.os_get_effective_criteria(
  p_company_id uuid,
  p_period_id uuid,
  p_target_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_snap jsonb;
  v_list jsonb;
BEGIN
  IF p_period_id IS NOT NULL THEN
    SELECT p.criteria_snapshot -> p_target_role
    INTO v_snap
    FROM public.os_eval_periods p
    WHERE p.id = p_period_id
      AND p.company_id = p_company_id;

    IF v_snap IS NOT NULL AND jsonb_typeof(v_snap) = 'array' AND jsonb_array_length(v_snap) > 0 THEN
      RETURN v_snap;
    END IF;
  END IF;

  PERFORM public.os_seed_default_criteria(p_company_id);

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'code', c.code,
      'label', c.label,
      'description', coalesce(c.description, ''),
      'sort_order', c.sort_order
    ) ORDER BY c.sort_order ASC, c.created_at ASC
  ), '[]'::jsonb)
  INTO v_list
  FROM public.os_eval_criteria c
  WHERE c.company_id = p_company_id
    AND c.target_role = p_target_role
    AND c.is_active = true;

  IF jsonb_array_length(v_list) > 0 THEN
    RETURN v_list;
  END IF;

  -- Fallback aman jika semua indikator untuk role tertentu sedang dinonaktifkan HR
  IF p_target_role = 'korlap_to_os' THEN
    RETURN '[
      {"code":"kedisiplinan","label":"Kedisiplinan & Kehadiran","description":"Ketepatan hadir, seragam, dan sikap kerja","sort_order":1},
      {"code":"kualitas_teknis","label":"Kualitas Kerja Teknis","description":"Kerapian & hasil kerja harian","sort_order":2},
      {"code":"kepatuhan_sop","label":"Kepatuhan SOP & Instruksi","description":"Mengikuti prosedur & arahan","sort_order":3},
      {"code":"kerjasama","label":"Kerja Sama & Inisiatif","description":"Koordinasi tim di lapangan","sort_order":4}
    ]'::jsonb;
  ELSIF p_target_role = 'pejabat_to_korlap' THEN
    RETURN '[
      {"code":"pengawasan_tim","label":"Pengawasan & Disiplin Tim","description":"Memastikan tim OS tertib & rapi","sort_order":1},
      {"code":"komunikasi_instansi","label":"Komunikasi dengan Instansi","description":"Kecepatan komunikasi & laporan","sort_order":2},
      {"code":"penanganan_kendala","label":"Penanganan Kendala Lapangan","description":"Kecepatan solusi masalah lapangan","sort_order":3}
    ]'::jsonb;
  ELSIF p_target_role = 'os_to_korlap' THEN
    RETURN '[
      {"code":"kejelasan_arahan","label":"Kejelasan Arahan Kerja","description":"Arahan tugas & jadwal jelas dan adil","sort_order":1},
      {"code":"dukungan_kendala","label":"Dukungan & Respon Kendala","description":"Cepat membantu kendala anggota","sort_order":2},
      {"code":"sikap_komunikasi","label":"Sikap & Komunikasi","description":"Sopan, menghargai, dan objektif","sort_order":3}
    ]'::jsonb;
  ELSE
    RETURN '[
      {"code":"etika_sikap","label":"Etika & Sikap Kerja","description":"Sopan santun, kerapian, dan komunikasi","sort_order":1},
      {"code":"kualitas_kerja","label":"Kualitas Hasil Kerja","description":"Ketuntasan tugas harian","sort_order":2},
      {"code":"responsif","label":"Responsif & Koordinasi","description":"Kecepatan tanggap di lapangan","sort_order":3}
    ]'::jsonb;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.os_get_effective_criteria(uuid, uuid, text) FROM PUBLIC;

-- Trigger: otomatis potret criteria_snapshot saat periode baru dibuat (jika kosong)
CREATE OR REPLACE FUNCTION public.os_trg_snapshot_period_criteria()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.criteria_snapshot IS NULL OR NEW.criteria_snapshot = '{}'::jsonb THEN
    NEW.criteria_snapshot := jsonb_build_object(
      'korlap_to_os', public.os_get_effective_criteria(NEW.company_id, NULL, 'korlap_to_os'),
      'pejabat_to_os', public.os_get_effective_criteria(NEW.company_id, NULL, 'pejabat_to_os'),
      'pejabat_to_korlap', public.os_get_effective_criteria(NEW.company_id, NULL, 'pejabat_to_korlap'),
      'os_to_korlap', public.os_get_effective_criteria(NEW.company_id, NULL, 'os_to_korlap')
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_os_snapshot_period_criteria ON public.os_eval_periods;
CREATE TRIGGER trg_os_snapshot_period_criteria
  BEFORE INSERT ON public.os_eval_periods
  FOR EACH ROW
  EXECUTE FUNCTION public.os_trg_snapshot_period_criteria();

-- -----------------------------------------------------------------------------
-- 3. PERLUAS os_evaluations UNTUK OS_TO_KORLAP (UPWARD FEEDBACK ANONIM)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.os_evaluations'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%evaluator_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.os_evaluations DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.os_evaluations
  ADD CONSTRAINT chk_os_evaluations_evaluator_type
  CHECK (evaluator_type IN ('KORLAP', 'PEJABAT', 'HRD', 'OS_TO_KORLAP'));

ALTER TABLE public.os_evaluations
  ADD CONSTRAINT chk_os_eval_not_self
  CHECK (
    evaluator_type NOT IN ('KORLAP', 'OS_TO_KORLAP')
    OR (evaluator_employee_id IS NOT NULL AND evaluator_employee_id <> employee_id)
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_os_eval_os_to_korlap
  ON public.os_evaluations (period_id, employee_id, evaluator_employee_id)
  WHERE evaluator_type = 'OS_TO_KORLAP';

-- -----------------------------------------------------------------------------
-- 4. TABEL PENYESUAIAN HR OPSIONAL: os_eval_adjustments & KOLOM SNAPSHOT V2
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.os_eval_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  period_id uuid NOT NULL REFERENCES public.os_eval_periods(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.hris_employees(id) ON DELETE CASCADE,
  adjustment_score numeric(4,2) NOT NULL DEFAULT 0.00
    CHECK (adjustment_score >= -2.00 AND adjustment_score <= 2.00),
  notes text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_os_eval_adj_period_emp UNIQUE (period_id, employee_id)
);

CREATE INDEX IF NOT EXISTS idx_os_eval_adjustments_company_period
  ON public.os_eval_adjustments (company_id, period_id);

ALTER TABLE public.os_eval_adjustments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS os_eval_adjustments_tenant_all ON public.os_eval_adjustments;
CREATE POLICY os_eval_adjustments_tenant_all
  ON public.os_eval_adjustments
  FOR ALL
  TO authenticated
  USING (public.os_user_has_company_access(company_id))
  WITH CHECK (public.os_user_has_company_access(company_id));

-- Tambah kolom V2 pada os_eval_snapshots (non-destruktif)
ALTER TABLE public.os_eval_snapshots
  ADD COLUMN IF NOT EXISTS score_member_feedback numeric(4,2),
  ADD COLUMN IF NOT EXISTS hr_adjustment numeric(4,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS hr_note text;

-- -----------------------------------------------------------------------------
-- 5. HELPER INTERNAL: VALIDASI SKOR DINAMIS BERBASIS CRITERIA SNAPSHOT
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_validate_dynamic_scores(
  p_criteria jsonb,
  p_scores jsonb,
  p_notes text
)
RETURNS TABLE (
  ok boolean,
  avg_score numeric(4,2),
  clean_scores jsonb,
  err_message text
)
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_item jsonb;
  v_code text;
  v_raw text;
  v_val integer;
  v_sum integer := 0;
  v_cnt integer := 0;
  v_need_note boolean := false;
  v_clean jsonb := '{}'::jsonb;
  v_notes text := trim(coalesce(p_notes, ''));
BEGIN
  IF p_criteria IS NULL OR jsonb_typeof(p_criteria) <> 'array' OR jsonb_array_length(p_criteria) = 0 THEN
    RETURN QUERY SELECT false, NULL::numeric(4,2), '{}'::jsonb, 'Daftar indikator penilaian tidak tersedia.'::text;
    RETURN;
  END IF;

  IF p_scores IS NULL OR jsonb_typeof(p_scores) <> 'object' THEN
    RETURN QUERY SELECT false, NULL::numeric(4,2), '{}'::jsonb, 'Format skor penilaian tidak valid.'::text;
    RETURN;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_criteria)
  LOOP
    v_code := v_item ->> 'code';
    v_raw := p_scores ->> v_code;
    IF v_raw IS NULL OR v_raw !~ '^[1-5]$' THEN
      RETURN QUERY SELECT false, NULL::numeric(4,2), '{}'::jsonb,
        ('Semua indikator wajib diisi dengan nilai 1 sampai 5 (belum valid: ' || coalesce(v_item ->> 'label', v_code) || ').')::text;
      RETURN;
    END IF;
    v_val := v_raw::integer;
    IF v_val IN (1, 2, 5) THEN
      v_need_note := true;
    END IF;
    v_sum := v_sum + v_val;
    v_cnt := v_cnt + 1;
    v_clean := v_clean || jsonb_build_object(v_code, v_val);
  END LOOP;

  IF v_cnt = 0 THEN
    RETURN QUERY SELECT false, NULL::numeric(4,2), '{}'::jsonb, 'Tidak ada indikator yang dinilai.'::text;
    RETURN;
  END IF;

  IF v_need_note AND length(v_notes) < 3 THEN
    RETURN QUERY SELECT false, NULL::numeric(4,2), '{}'::jsonb, 'Wajib mengisi catatan singkat jika memberi skor 1, 2, atau 5.'::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, round((v_sum::numeric / v_cnt::numeric), 2), v_clean, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.os_validate_dynamic_scores(jsonb, jsonb, text) FROM PUBLIC;

-- -----------------------------------------------------------------------------
-- 6. REFACTOR RPC KORLAP: os_korlap_get_tasks & os_korlap_submit_eval (DINAMIS)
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

  -- Periode open lengkap dengan daftar indikator korlap_to_os per periode
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.id,
      'nama_periode', p.nama_periode,
      'frequency', p.frequency,
      'start_date', p.start_date,
      'end_date', p.end_date,
      'cut_off_date', p.cut_off_date,
      'status', p.status,
      'criteria', public.os_get_effective_criteria(v_emp.company_id, p.id, 'korlap_to_os')
    ) ORDER BY p.cut_off_date ASC, p.start_date DESC
  ), '[]'::jsonb)
  INTO v_periods
  FROM public.os_eval_periods p
  WHERE p.company_id = v_emp.company_id
    AND p.status = 'open';

  -- Anggota aktif binaan Korlap ini (bukan diri sendiri)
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

  -- Hanya penilaian milik Korlap ini sendiri (TIDAK pernah membocorkan feedback OS_TO_KORLAP / penilai lain)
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

  v_criteria := public.os_get_effective_criteria(v_emp.company_id, v_period.id, 'korlap_to_os');
  SELECT * INTO v_val FROM public.os_validate_dynamic_scores(v_criteria, p_scores, v_notes);
  IF NOT v_val.ok THEN
    RETURN jsonb_build_object('ok', false, 'message', v_val.err_message);
  END IF;

  v_is_late := ((now() AT TIME ZONE 'Asia/Jakarta')::date > v_period.cut_off_date);

  INSERT INTO public.os_evaluations (
    company_id, period_id, employee_id,
    evaluator_type, evaluator_employee_id, evaluator_name,
    scores, criteria_snapshot, avg_score, notes, submitted_at, is_late, updated_at
  )
  VALUES (
    v_emp.company_id, v_period.id, p_employee_id,
    'KORLAP', v_emp.id, v_emp.nama_lengkap,
    v_val.clean_scores, v_criteria, v_val.avg_score,
    nullif(v_notes, ''), now(), v_is_late, now()
  )
  ON CONFLICT (period_id, employee_id, evaluator_employee_id)
  WHERE evaluator_type = 'KORLAP'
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
    'avg_score', v_val.avg_score,
    'is_late', v_is_late
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_korlap_submit_eval(text, text, uuid, uuid, jsonb, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_korlap_submit_eval(text, text, uuid, uuid, jsonb, text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 7. RPC BARU: UPWARD FEEDBACK ANONIM ANGGOTA OS -> KORLAP
-- -----------------------------------------------------------------------------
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

  SELECT e.id, e.company_id, e.nama_lengkap, e.status_kerja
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

  -- Daftar Korlap aktif yang menaungi karyawan ini (tidak termasuk dirinya sendiri)
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', k.id,
      'nama_lengkap', k.nama_lengkap,
      'jabatan', coalesce(k.jabatan, 'Koordinator Lapangan'),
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

  -- Daftar periode open beserta indikator os_to_korlap
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.id,
      'nama_periode', p.nama_periode,
      'frequency', p.frequency,
      'start_date', p.start_date,
      'end_date', p.end_date,
      'cut_off_date', p.cut_off_date,
      'criteria', public.os_get_effective_criteria(v_emp.company_id, p.id, 'os_to_korlap')
    ) ORDER BY p.cut_off_date ASC, p.start_date DESC
  ), '[]'::jsonb)
  INTO v_periods
  FROM public.os_eval_periods p
  WHERE p.company_id = v_emp.company_id
    AND p.status = 'open';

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
  WHERE ev.company_id = v_emp.company_id
    AND ev.evaluator_type = 'OS_TO_KORLAP'
    AND ev.evaluator_employee_id = v_emp.id;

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
    'has_korlap', true,
    'korlaps', v_korlaps,
    'periods', v_periods,
    'evaluations', v_evals,
    'pending_count', v_pending_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_member_get_korlap_tasks(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_member_get_korlap_tasks(text, text, text, text) TO anon, authenticated;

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
  v_is_my_korlap boolean;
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

  SELECT e.id, e.company_id, e.nama_lengkap, e.status_kerja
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

  SELECT EXISTS (
    SELECT 1
    FROM public.os_korlap_members km
    JOIN public.hris_employees k ON k.id = km.korlap_id AND k.company_id = km.company_id
    WHERE km.company_id = v_emp.company_id
      AND km.member_id = v_emp.id
      AND km.korlap_id = p_korlap_id
      AND k.status_kerja = 'AKTIF'
      AND coalesce(k.is_korlap, false) = true
  ) INTO v_is_my_korlap;

  IF NOT v_is_my_korlap THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Anda hanya dapat memberi masukan kepada Korlap yang menaungi Anda.');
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

REVOKE ALL ON FUNCTION public.os_member_submit_korlap_eval(text, text, uuid, uuid, jsonb, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_member_submit_korlap_eval(text, text, uuid, uuid, jsonb, text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 8. REFACTOR RPC PEJABAT LOKASI: os_pejabat_get_form & os_pejabat_submit_eval
--    Membedakan indikator pejabat_to_os vs pejabat_to_korlap secara dinamis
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
  v_criteria_os jsonb;
  v_criteria_korlap jsonb;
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

  v_criteria_os := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_os');
  v_criteria_korlap := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_korlap');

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
    'criteria_os', v_criteria_os,
    'criteria_korlap', v_criteria_korlap,
    'employees', v_emps
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_pejabat_get_form(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_pejabat_get_form(text) TO anon, authenticated;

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
    AND (
      to_jsonb(p)->'target_location_ids' IS NULL
      OR to_jsonb(p)->'target_location_ids' IN ('null'::jsonb, '[]'::jsonb)
      OR (to_jsonb(p)->'target_location_ids') ? v_tok.location_id::text
    );
  IF v_period.id IS NULL OR v_period.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Periode penilaian sudah difinalisasi oleh HR.');
  END IF;

  v_criteria_os := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_os');
  v_criteria_korlap := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_korlap');
  v_is_late := ((now() AT TIME ZONE 'Asia/Jakarta')::date > v_period.cut_off_date);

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
      AND e.status_kerja = 'AKTIF'
      AND (e.kategori = 'OS' OR coalesce(e.is_korlap, false) = true)
    LIMIT 1;

    IF v_emp.id IS NULL THEN
      RAISE EXCEPTION 'Terdapat personel yang tidak terdaftar aktif di lokasi ini.';
    END IF;

    v_criteria_use := CASE WHEN v_emp.is_korlap THEN v_criteria_korlap ELSE v_criteria_os END;
    v_notes := trim(coalesce(v_item->>'notes', ''));

    SELECT * INTO v_val FROM public.os_validate_dynamic_scores(v_criteria_use, v_item->'scores', v_notes);
    IF NOT v_val.ok THEN
      RAISE EXCEPTION '% (Personel: %)', v_val.err_message, v_emp.nama_lengkap;
    END IF;

    INSERT INTO public.os_evaluations (
      company_id, period_id, employee_id,
      evaluator_type, evaluator_name, token_id,
      scores, criteria_snapshot, avg_score, notes, submitted_at, is_late, updated_at
    )
    VALUES (
      v_tok.company_id, v_period.id, v_emp.id,
      'PEJABAT',
      CASE WHEN v_pjab <> '' THEN v_pname || ' (' || v_pjab || ')' ELSE v_pname END,
      v_tok.id,
      v_val.clean_scores, v_criteria_use, v_val.avg_score,
      nullif(v_notes, ''), now(), v_is_late, now()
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

REVOKE ALL ON FUNCTION public.os_pejabat_submit_eval(text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_pejabat_submit_eval(text, text, text, jsonb) TO anon, authenticated;
