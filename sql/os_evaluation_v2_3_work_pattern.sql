-- =============================================================================
-- REVISI V2.3 — POLA KERJA KARYAWAN & TANGGAL MERAH PERIODE (HRIS PAMUJA)
-- File: sql/os_evaluation_v2_3_work_pattern.sql
-- Aman dijalankan di atas V2/V2.1/V2.2 (non-destruktif, idempotent)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TAMBAH KOLOM work_pattern PADA public.hris_employees
--    Nilai yang diizinkan:
--      '6_HARI' = 6 Hari Kerja (Senin–Sabtu) [default]
--      '5_HARI' = 5 Hari Kerja (Senin–Jumat)
--      'SHIFT'  = Shift / Security (Jadwal Dinamis / 24 Jam)
-- -----------------------------------------------------------------------------
ALTER TABLE public.hris_employees
  ADD COLUMN IF NOT EXISTS work_pattern text NOT NULL DEFAULT '6_HARI';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'hris_employees_work_pattern_check'
      AND conrelid = 'public.hris_employees'::regclass
  ) THEN
    ALTER TABLE public.hris_employees
      ADD CONSTRAINT hris_employees_work_pattern_check
      CHECK (work_pattern IN ('5_HARI', '6_HARI', 'SHIFT'));
  END IF;
END $$;

COMMENT ON COLUMN public.hris_employees.work_pattern IS
  'Pola hari kerja untuk perhitungan skor presensi evaluasi: 5_HARI, 6_HARI, atau SHIFT (dinamis/24 jam).';

-- -----------------------------------------------------------------------------
-- 2. TAMBAH KOLOM holidays PADA public.os_eval_periods
--    Menyimpan daftar tanggal merah / libur nasional pada periode terkait.
-- -----------------------------------------------------------------------------
ALTER TABLE public.os_eval_periods
  ADD COLUMN IF NOT EXISTS holidays date[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN public.os_eval_periods.holidays IS
  'Daftar tanggal merah / hari libur nasional (date[]) yang dikecualikan dari target hari kerja periode.';
