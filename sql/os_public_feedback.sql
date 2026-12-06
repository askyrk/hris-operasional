-- =============================================================================
-- MODUL QR CODE FEEDBACK PUBLIK 360° (HRIS PAMUJA)
-- File: sql/os_public_feedback.sql
-- Aman & idempotent (non-destruktif, tanpa DROP TABLE)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TABEL: public.os_public_feedback
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.os_public_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  location_id uuid NOT NULL REFERENCES public.hris_locations(id) ON DELETE CASCADE,
  service_area text NOT NULL,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  employee_name_hint text,
  comment text NOT NULL,
  reporter_name text,
  reporter_contact text,
  status text NOT NULL DEFAULT 'BARU'
    CHECK (status IN ('BARU', 'DITINJAU', 'JADI_INSIDEN', 'DIABAIKAN')),
  linked_incident_id uuid REFERENCES public.os_incidents(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_os_public_feedback_company_created
  ON public.os_public_feedback (company_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_os_public_feedback_company_status
  ON public.os_public_feedback (company_id, status);

CREATE INDEX IF NOT EXISTS idx_os_public_feedback_location
  ON public.os_public_feedback (location_id);

-- Aktifkan RLS ketat: hanya authenticated (HR tenant terkait); anon DILARANG akses tabel langsung
ALTER TABLE public.os_public_feedback ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.os_public_feedback FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.os_public_feedback TO authenticated;

DROP POLICY IF EXISTS os_public_feedback_tenant_all ON public.os_public_feedback;
CREATE POLICY os_public_feedback_tenant_all
  ON public.os_public_feedback
  FOR ALL
  TO authenticated
  USING (public.os_user_has_company_access(company_id))
  WITH CHECK (public.os_user_has_company_access(company_id));

-- -----------------------------------------------------------------------------
-- 2. RPC PUBLIK: os_public_get_location
--    Mengembalikan info branding & nama lokasi saja (tanpa daftar karyawan/PII)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_public_get_location(
  p_location_code text,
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
  v_comp record;
BEGIN
  IF v_code = '' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Kode lokasi tidak ditemukan pada tautan QR.');
  END IF;

  v_cid := public.os_resolve_company_id(p_company_slug, p_domain);
  v_is_uuid := (v_code ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

  IF v_is_uuid THEN
    SELECT l.id, l.company_id, l.kode_lokasi, l.nama_lokasi, l.kota
    INTO v_loc
    FROM public.hris_locations l
    WHERE (v_cid IS NULL OR l.company_id = v_cid)
      AND l.id = v_code::uuid
    LIMIT 1;
  ELSE
    SELECT l.id, l.company_id, l.kode_lokasi, l.nama_lokasi, l.kota
    INTO v_loc
    FROM public.hris_locations l
    WHERE (v_cid IS NULL OR l.company_id = v_cid)
      AND upper(trim(coalesce(l.kode_lokasi, ''))) = upper(v_code)
    LIMIT 1;
  END IF;

  IF v_loc.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Lokasi layanan tidak ditemukan atau tautan QR tidak valid.');
  END IF;

  SELECT c.id, c.branding
  INTO v_comp
  FROM public.companies c
  WHERE c.id = v_loc.company_id
  LIMIT 1;

  RETURN jsonb_build_object(
    'ok', true,
    'company', jsonb_build_object(
      'company_name', coalesce(v_comp.branding ->> 'company_name', 'Layanan Operasional'),
      'logo_url', coalesce(v_comp.branding ->> 'logo_url', ''),
      'primary_color', coalesce(v_comp.branding ->> 'primary_color', '#1D5BD6')
    ),
    'location', jsonb_build_object(
      'id', v_loc.id,
      'kode_lokasi', coalesce(v_loc.kode_lokasi, ''),
      'nama_lokasi', coalesce(v_loc.nama_lokasi, '-'),
      'kota', coalesce(v_loc.kota, '')
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_public_get_location(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_public_get_location(text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. RPC PUBLIK: os_public_submit_feedback
--    Validasi input (rating 1-5, komentar >= 5 & <= 1500 karakter) lalu simpan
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

  IF length(v_comment) < 5 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Mohon isi saran, komplain, atau apresiasi minimal 5 karakter.');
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
    v_comment,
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
