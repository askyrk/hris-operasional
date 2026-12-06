-- =============================================================================
-- REVISI V2.4 — TARGET SHIFT SATPAM & DEFAULT POLA KERJA 5 HARI (HRIS PAMUJA)
-- File: sql/os_evaluation_v2_4_shift_target.sql
-- Aman dijalankan di atas V2.3 (non-destruktif, idempotent)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TAMBAH KOLOM OPSIONAL target_shift_days PADA public.hris_employees
--    Khusus karyawan berpola work_pattern = 'SHIFT' (misal 15 atau 20 shift/bulan).
--    NULL = opsional (skor presensi shift mulai dari 5.00 - 0.25 x lupa pulang).
-- -----------------------------------------------------------------------------
ALTER TABLE public.hris_employees
  ADD COLUMN IF NOT EXISTS target_shift_days integer DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'hris_employees_target_shift_days_check'
      AND conrelid = 'public.hris_employees'::regclass
  ) THEN
    ALTER TABLE public.hris_employees
      ADD CONSTRAINT hris_employees_target_shift_days_check
      CHECK (target_shift_days IS NULL OR (target_shift_days > 0 AND target_shift_days <= 31));
  END IF;
END $$;

COMMENT ON COLUMN public.hris_employees.target_shift_days IS
  'Target jumlah shift per bulan (opsional, 1-31) khusus karyawan berpola work_pattern = SHIFT.';

-- -----------------------------------------------------------------------------
-- 2. UBAH DEFAULT work_pattern MENJADI '5_HARI' (MAYORITAS INSTANSI PEMERINTAH)
--    Non-destruktif: tidak mengubah data karyawan yang sudah diatur sebelumnya.
-- -----------------------------------------------------------------------------
ALTER TABLE public.hris_employees
  ADD COLUMN IF NOT EXISTS work_pattern text NOT NULL DEFAULT '5_HARI';

ALTER TABLE public.hris_employees
  ALTER COLUMN work_pattern SET DEFAULT '5_HARI';

-- Pastikan kolom holidays di os_eval_periods juga tersedia (idempotent)
ALTER TABLE public.os_eval_periods
  ADD COLUMN IF NOT EXISTS holidays date[] NOT NULL DEFAULT '{}';

-- OPSIONAL (jalankan manual HANYA jika ingin mengubah semua karyawan lama non-24h dari 6_HARI ke 5_HARI):
-- UPDATE public.hris_employees SET work_pattern = '5_HARI' WHERE work_pattern = '6_HARI' AND COALESCE(is_shift_24h, false) = false;
