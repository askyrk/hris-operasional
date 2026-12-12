-- =============================================================================
-- HRIS PAMUJA (VEROPSA) — GELOMBANG 2 MIGRATION
-- 1. Anti-Titip Absen: Kolom device_id pada public.hris_attendance + index + RPC
-- 2. Live Monitoring Pejabat Lokasi: RPC SECURITY DEFINER os_pejabat_get_live_monitoring
-- Idempoten (aman dijalankan berulang kali di Supabase SQL Editor)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. KOLOM device_id & INDEX KOMPOSIT DI public.hris_attendance
-- -----------------------------------------------------------------------------
ALTER TABLE public.hris_attendance
  ADD COLUMN IF NOT EXISTS device_id text;

CREATE INDEX IF NOT EXISTS idx_hris_attendance_comp_tgl_device
  ON public.hris_attendance (company_id, tanggal, device_id)
  WHERE device_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. RPC PENDAMPING: hris_emp_attach_device (SECURITY DEFINER, BACKWARD-COMPAT)
--    Menyimpan device_id pada catatan presensi setelah hris_emp_submit_attendance
--    tanpa memutus signature RPC lama.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hris_emp_attach_device(
  p_nik text,
  p_pin text,
  p_att_id uuid,
  p_device_id text DEFAULT NULL,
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
  v_dev text := left(trim(coalesce(p_device_id, '')), 120);
  v_emp record;
BEGIN
  IF v_nik = '' OR v_pin = '' OR p_att_id IS NULL OR v_dev = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Parameter tidak lengkap');
  END IF;

  BEGIN
    v_cid := public.os_resolve_company_id(p_company_slug, p_domain);
  EXCEPTION WHEN undefined_function THEN
    v_cid := NULL;
  END;

  SELECT e.id, e.company_id
  INTO v_emp
  FROM public.hris_employees e
  WHERE e.company_id = v_cid
    AND (e.nik_ktp = v_nik OR e.nik_karyawan = v_nik)
    AND (e.pin = v_pin OR e.pin_code = v_pin)
    AND e.status_kerja = 'AKTIF'
  LIMIT 1;

  IF v_emp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Karyawan tidak valid');
  END IF;

  UPDATE public.hris_attendance
  SET device_id = v_dev
  WHERE id = p_att_id
    AND company_id = v_emp.company_id
    AND employee_id = v_emp.id;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.hris_emp_attach_device(text, text, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hris_emp_attach_device(text, text, uuid, text, text, text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. RPC LIVE MONITORING PEJABAT: public.os_pejabat_get_live_monitoring
--    Read-only, SECURITY DEFINER, multi-tenant locked (company_id + location_id),
--    TANPA data sensitif (NIK, rekening, BPJS, koordinat GPS pribadi).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.os_pejabat_get_live_monitoring(
  p_token text,
  p_date date DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_token text := trim(coalesce(p_token, ''));
  v_date date := coalesce(p_date, (now() AT TIME ZONE 'Asia/Jakarta')::date);
  v_tok record;
  v_loc record;
  v_comp record;
  v_records jsonb := '[]'::jsonb;
  v_total int := 0;
  v_on_time int := 0;
  v_late int := 0;
  v_dl int := 0;
  v_izin int := 0;
  v_belum int := 0;
  v_rec record;
  v_st text;
  v_ket text;
  v_jam_in text;
  v_jam_out text;
BEGIN
  IF v_clean_token = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Token tidak valid atau sudah kedaluwarsa');
  END IF;

  SELECT *
  INTO v_tok
  FROM public.os_eval_tokens
  WHERE token = v_clean_token
  LIMIT 1;

  IF v_tok.id IS NULL
     OR v_tok.revoked_at IS NOT NULL
     OR v_tok.used_at IS NOT NULL
     OR v_tok.expires_at IS NULL OR v_tok.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Token tidak valid atau sudah kedaluwarsa');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.os_eval_periods p
    WHERE p.status = 'open'
      AND p.company_id = v_tok.company_id
      AND p.id = v_tok.period_id
      AND EXISTS (
        SELECT 1 FROM public.hris_locations l
        WHERE l.id = v_tok.location_id AND l.company_id = p.company_id
      )
      AND (
        to_jsonb(p)->'target_location_ids' IS NULL
        OR to_jsonb(p)->'target_location_ids' IN ('null'::jsonb, '[]'::jsonb)
        OR (to_jsonb(p)->'target_location_ids') ? v_tok.location_id::text
      )
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Periode atau lokasi tidak tersedia');
  END IF;

  SELECT id, nama_lokasi, kota, kode_lokasi
  INTO v_loc
  FROM public.hris_locations
  WHERE id = v_tok.location_id
    AND company_id = v_tok.company_id
  LIMIT 1;

  SELECT id, slug, branding
  INTO v_comp
  FROM public.companies
  WHERE id = v_tok.company_id
  LIMIT 1;

  FOR v_rec IN
    SELECT
      e.id AS emp_id,
      e.nama_lengkap,
      coalesce(e.jabatan, 'Tenaga OS') AS jabatan,
      coalesce(e.work_pattern, 'REGULER') AS work_pattern,
      att.status AS att_status,
      att.jam_masuk,
      att.jam_pulang,
      att.keterangan AS att_ket,
      req.jenis AS req_jenis,
      req.alasan AS req_alasan
    FROM public.hris_employees e
    LEFT JOIN LATERAL (
      SELECT a.status, a.jam_masuk, a.jam_pulang, a.keterangan
      FROM public.hris_attendance a
      WHERE a.company_id = v_tok.company_id
        AND (a.location_id IS NULL OR a.location_id = v_tok.location_id)
        AND a.employee_id = e.id
        AND a.tanggal = v_date
      ORDER BY a.created_at DESC NULLS LAST
      LIMIT 1
    ) att ON true
    LEFT JOIN LATERAL (
      SELECT r.jenis, r.alasan
      FROM public.hris_requests r
      WHERE r.company_id = v_tok.company_id
        AND r.employee_id = e.id
        AND r.status = 'DISETUJUI'
        AND v_date BETWEEN r.tanggal AND coalesce(r.tanggal_selesai, r.tanggal)
      ORDER BY r.created_at DESC NULLS LAST
      LIMIT 1
    ) req ON true
    WHERE e.company_id = v_tok.company_id
      AND e.location_id = v_tok.location_id
      AND e.status_kerja = 'AKTIF'
    ORDER BY e.is_korlap DESC, e.nama_lengkap ASC
  LOOP
    v_total := v_total + 1;
    v_jam_in := CASE WHEN v_rec.jam_masuk IS NOT NULL
      THEN to_char(v_rec.jam_masuk AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
      ELSE NULL END;
    v_jam_out := CASE WHEN v_rec.jam_pulang IS NOT NULL
      THEN to_char(v_rec.jam_pulang AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
      ELSE NULL END;

    IF v_rec.att_status IS NOT NULL THEN
      v_st := upper(trim(v_rec.att_status));
      IF v_st = 'DINAS_LUAR' THEN
        v_dl := v_dl + 1;
        v_st := 'DINAS_LUAR';
        v_ket := left(coalesce(nullif(trim(v_rec.att_ket), ''), 'Dinas Luar'), 100);
      ELSIF v_st IN ('IZIN', 'SAKIT', 'CUTI', 'OFF', 'LIBUR') THEN
        v_izin := v_izin + 1;
        v_ket := left(coalesce(nullif(trim(v_rec.att_ket), ''), v_st), 100);
      ELSIF v_st IN ('ALPA', 'ALPHA') THEN
        v_belum := v_belum + 1;
        v_st := 'BELUM_ABSEN';
        v_ket := 'Tanpa Keterangan';
      ELSIF v_st = 'TERLAMBAT' AND upper(v_rec.work_pattern) <> 'SHIFT' THEN
        v_late := v_late + 1;
        v_st := 'TERLAMBAT';
        v_ket := CASE WHEN v_jam_out IS NOT NULL THEN 'Sudah Pulang' ELSE 'Sedang Bertugas' END;
      ELSE
        v_on_time := v_on_time + 1;
        v_st := 'HADIR';
        v_ket := CASE WHEN v_jam_out IS NOT NULL THEN 'Sudah Pulang' ELSE 'Tepat Waktu' END;
      END IF;
    ELSIF v_rec.req_jenis IS NOT NULL THEN
      v_izin := v_izin + 1;
      v_st := upper(trim(v_rec.req_jenis));
      v_ket := left(coalesce(nullif(trim(v_rec.req_alasan), ''), 'Pengajuan disetujui'), 100);
    ELSE
      v_belum := v_belum + 1;
      v_st := 'BELUM_ABSEN';
      v_ket := 'Belum tercatat presensi';
    END IF;

    v_records := v_records || jsonb_build_array(
      jsonb_build_object(
        'nama', v_rec.nama_lengkap,
        'jabatan', v_rec.jabatan,
        'jam_masuk', v_jam_in,
        'jam_pulang', v_jam_out,
        'status_kehadiran', v_st,
        'keterangan_singkat', v_ket
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'company_name', coalesce(nullif(v_comp.branding->>'company_name', ''), v_comp.slug, 'Portal HRIS'),
    'logo_url', coalesce(v_comp.branding->>'logo_url', ''),
    'primary_color', coalesce(nullif(v_comp.branding->>'primary_color', ''), '#0F2942'),
    'location_name', coalesce(v_loc.nama_lokasi, '-'),
    'location_kota', coalesce(v_loc.kota, ''),
    'pejabat_name', coalesce(v_tok.pejabat_name, ''),
    'date', v_date,
    'summary', jsonb_build_object(
      'total_personel', v_total,
      'hadir_tepat_waktu', v_on_time,
      'terlambat', v_late,
      'dinas_luar', v_dl,
      'izin_sakit', v_izin,
      'belum_absen', v_belum
    ),
    'records', v_records
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_pejabat_get_live_monitoring(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_pejabat_get_live_monitoring(text, date) TO anon, authenticated;
