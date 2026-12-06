-- =============================================================================
-- HRIS Pamuja — Patch QR Feedback Publik v2 (+ kompatibilitas status NONAKTIF)
-- Non-destruktif & aman dijalankan berulang kali.
--
-- 1. Kolom os_public_feedback.comment menjadi opsional (boleh kosong).
-- 2. os_public_submit_feedback(...):
--      - rating 1–2  -> komentar WAJIB, minimal 5 karakter.
--      - rating 3–5  -> komentar OPSIONAL (boleh kosong).
--      - batas maksimal 1.500 karakter tetap berlaku.
-- 3. Jika hris_employees.status_kerja memiliki CHECK constraint yang belum
--    mengizinkan 'NONAKTIF', constraint diperluas (NOT VALID agar data lama
--    tidak terganggu). Jika tidak ada constraint, bagian ini tidak melakukan apa-apa.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. KOLOM KOMENTAR OPSIONAL
-- -----------------------------------------------------------------------------
ALTER TABLE public.os_public_feedback ALTER COLUMN comment DROP NOT NULL;
ALTER TABLE public.os_public_feedback ALTER COLUMN comment SET DEFAULT '';

-- -----------------------------------------------------------------------------
-- 2. RPC PUBLIK: os_public_submit_feedback (signature tetap sama)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_public_submit_feedback(
  p_location_code text,
  p_service_area text,
  p_rating smallint,
  p_comment text,
  p_employee_name_hint text DEFAULT NULL,
  p_reporter_name text DEFAULT NULL,
  p_reporter_contact text DEFAULT NULL,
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
  v_code text := trim(coalesce(p_location_code, ''));
  v_is_uuid boolean := false;
  v_loc record;
  v_area text := trim(coalesce(p_service_area, ''));
  v_comment text := trim(coalesce(p_comment, ''));
  v_emp_hint text := left(trim(coalesce(p_employee_name_hint, '')), 120);
  v_rep_name text := left(trim(coalesce(p_reporter_name, '')), 120);
  v_rep_contact text := left(trim(coalesce(p_reporter_contact, '')), 40);
  v_id uuid;
BEGIN
  IF v_code = '' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Kode lokasi tidak ditemukan.');
  END IF;

  IF length(v_area) < 2 OR length(v_area) > 60 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Silakan pilih area layanan yang valid.');
  END IF;

  IF p_rating IS NULL OR p_rating < 1 OR p_rating > 5 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Silakan pilih tingkat kepuasan 1 sampai 5.');
  END IF;

  -- Komentar wajib HANYA untuk rating rendah (1–2) agar keluhan bisa ditindaklanjuti.
  IF p_rating IN (1, 2) AND length(v_comment) < 5 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Untuk penilaian kurang puas, mohon jelaskan keluhan Anda minimal 5 karakter.');
  END IF;

  IF length(v_comment) > 1500 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Komentar terlalu panjang (maksimal 1.500 karakter).');
  END IF;

  v_cid := public.os_resolve_company_id(p_company_slug, p_domain);
  v_is_uuid := (v_code ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

  IF v_is_uuid THEN
    SELECT l.id, l.company_id
    INTO v_loc
    FROM public.hris_locations l
    WHERE (v_cid IS NULL OR l.company_id = v_cid)
      AND l.id = v_code::uuid
    LIMIT 1;
  ELSE
    SELECT l.id, l.company_id
    INTO v_loc
    FROM public.hris_locations l
    WHERE (v_cid IS NULL OR l.company_id = v_cid)
      AND upper(trim(coalesce(l.kode_lokasi, ''))) = upper(v_code)
    LIMIT 1;
  END IF;

  IF v_loc.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Lokasi layanan tidak ditemukan atau tautan QR tidak valid.');
  END IF;

  INSERT INTO public.os_public_feedback (
    company_id,
    location_id,
    service_area,
    rating,
    employee_name_hint,
    comment,
    reporter_name,
    reporter_contact,
    status
  )
  VALUES (
    v_loc.company_id,
    v_loc.id,
    v_area,
    p_rating,
    nullif(v_emp_hint, ''),
    v_comment,               -- boleh '' untuk rating 3–5
    nullif(v_rep_name, ''),
    nullif(v_rep_contact, ''),
    'BARU'
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_id,
    'message', 'Terima kasih atas masukan Anda.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_public_submit_feedback(text, text, smallint, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_public_submit_feedback(text, text, smallint, text, text, text, text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. KOMPATIBILITAS status_kerja = 'NONAKTIF' (Master Karyawan: Nonaktifkan)
--    Hanya bertindak jika ada CHECK constraint pada status_kerja yang belum
--    memuat 'NONAKTIF'. Constraint baru dibuat NOT VALID -> data lama aman.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r record;
  v_dropped boolean := false;
  v_values text;
BEGIN
  FOR r IN
    SELECT c.conname, pg_get_constraintdef(c.oid) AS def
    FROM pg_constraint c
    WHERE c.conrelid = 'public.hris_employees'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status_kerja%'
      AND pg_get_constraintdef(c.oid) NOT ILIKE '%NONAKTIF%'
  LOOP
    EXECUTE format('ALTER TABLE public.hris_employees DROP CONSTRAINT %I', r.conname);
    RAISE NOTICE 'Constraint % diganti (belum mengizinkan NONAKTIF): %', r.conname, r.def;
    v_dropped := true;
  END LOOP;

  IF v_dropped THEN
    -- Nilai standar + semua nilai yang sudah ada di data agar tidak ada baris lama yang terkunci.
    SELECT string_agg(quote_literal(v), ', ' ORDER BY v)
      INTO v_values
      FROM (
        SELECT unnest(ARRAY['AKTIF','NONAKTIF','RESIGN','HABIS_KONTRAK']) AS v
        UNION
        SELECT DISTINCT status_kerja::text FROM public.hris_employees WHERE status_kerja IS NOT NULL
      ) s;

    EXECUTE format(
      'ALTER TABLE public.hris_employees ADD CONSTRAINT hris_employees_status_kerja_check CHECK (status_kerja IN (%s)) NOT VALID',
      v_values
    );
  END IF;
END
$$;

-- Verifikasi cepat (opsional, jalankan manual):
-- SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
--  WHERE conrelid = 'public.hris_employees'::regclass AND contype = 'c';
-- SELECT column_name, is_nullable, column_default FROM information_schema.columns
--  WHERE table_schema='public' AND table_name='os_public_feedback' AND column_name='comment';
