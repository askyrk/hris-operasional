-- Jalankan setelah standalone_monitoring_links.sql dan os_evaluation_schema.sql.
-- Menggantikan RPC patch_monitoring_shift_20261216.sql, termasuk rekap lintas hari.
BEGIN;

ALTER TABLE public.os_monitoring_links
  ADD COLUMN IF NOT EXISTS scope_type text NOT NULL DEFAULT 'location',
  ADD COLUMN IF NOT EXISTS korlap_ids uuid[] NOT NULL DEFAULT '{}';

-- Policy lokasi lama mensyaratkan location_ids tidak kosong. Kedua cakupan eksklusif.
ALTER TABLE public.os_monitoring_links DROP CONSTRAINT IF EXISTS os_monitor_scope_check;
ALTER TABLE public.os_monitoring_links ADD CONSTRAINT os_monitor_scope_check CHECK (
  (scope_type = 'location' AND cardinality(korlap_ids) = 0)
  OR (scope_type = 'korlap' AND cardinality(location_ids) = 0 AND cardinality(korlap_ids) > 0)
);

-- Anggota dapat berpindah lokasi setelah token dibagikan.
CREATE OR REPLACE FUNCTION public.os_monitor_can_manage_korlap(p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.company_id = p_company_id AND ur.is_active
      AND (ur.permissions IS NULL OR ur.permissions = '{}'::jsonb OR (
        ur.permissions @> '{"menus":["presensi"],"actions":["export_sensitive"]}'::jsonb
        AND coalesce(ur.permissions->'allowed_location_ids', 'null'::jsonb) = 'null'::jsonb
      ))
  );
$$;

CREATE OR REPLACE FUNCTION public.os_monitor_korlap_options(p_company_id uuid)
RETURNS TABLE(id uuid, nama_lengkap text, member_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT k.id, k.nama_lengkap::text, count(DISTINCT m.id)
  FROM public.hris_employees k
  LEFT JOIN public.os_korlap_members km
    ON km.company_id = k.company_id AND km.korlap_id = k.id AND km.member_id <> k.id
  LEFT JOIN public.hris_employees m
    ON m.company_id = k.company_id AND m.id = km.member_id AND m.status_kerja = 'AKTIF'
  WHERE public.os_monitor_can_manage_korlap(p_company_id)
    AND k.company_id = p_company_id AND k.is_korlap AND k.status_kerja = 'AKTIF'
  GROUP BY k.id, k.nama_lengkap
  ORDER BY k.nama_lengkap, k.id;
$$;

REVOKE ALL ON FUNCTION public.os_monitor_can_manage_korlap(uuid), public.os_monitor_korlap_options(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.os_monitor_can_manage_korlap(uuid), public.os_monitor_korlap_options(uuid) TO authenticated;

-- Pasang ulang batas akses lokasi untuk instalasi dengan policy lama.
ALTER TABLE public.os_monitoring_links ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.os_monitoring_links TO authenticated;
REVOKE ALL ON TABLE public.os_monitoring_links FROM anon;
REVOKE ALL ON TABLE public.os_monitoring_links FROM PUBLIC;

DROP POLICY IF EXISTS "os_monitoring_links_select_company_admin" ON public.os_monitoring_links;
DROP POLICY IF EXISTS "os_monitoring_links_insert_company_admin" ON public.os_monitoring_links;
DROP POLICY IF EXISTS "os_monitoring_links_update_company_admin" ON public.os_monitoring_links;
DROP POLICY IF EXISTS "os_monitoring_links_delete_company_admin" ON public.os_monitoring_links;
DROP POLICY IF EXISTS os_monitoring_links_scoped ON public.os_monitoring_links;

-- FOR ALL memakai USING juga untuk WITH CHECK, termasuk lokasi baru pada UPDATE.
-- Akun lama tanpa konfigurasi permissions mengikuti hr_admin_get_my_access.
CREATE POLICY os_monitoring_links_scoped ON public.os_monitoring_links
  FOR ALL TO authenticated
  USING (
    scope_type = 'location' AND cardinality(location_ids) > 0
    AND NOT EXISTS (
      SELECT 1 FROM unnest(os_monitoring_links.location_ids) AS loc(id)
      WHERE NOT EXISTS (
        SELECT 1 FROM public.hris_locations l
        WHERE l.id = loc.id AND l.company_id = os_monitoring_links.company_id
      )
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid()
        AND ur.company_id = os_monitoring_links.company_id
        AND ur.is_active IS TRUE
        AND (
          ur.permissions IS NULL OR ur.permissions = '{}'::jsonb
          OR (
            ur.permissions @> '{"menus":["presensi"],"actions":["export_sensitive"]}'::jsonb
            AND (
              coalesce(ur.permissions->'allowed_location_ids', 'null'::jsonb) = 'null'::jsonb
              OR (ur.permissions->'allowed_location_ids') @> to_jsonb(os_monitoring_links.location_ids)
            )
          )
        )
    )
  );

-- Tetap izinkan melihat, menonaktifkan dan menghapus link saat Korlap berhenti.
DROP POLICY IF EXISTS os_monitoring_links_korlap ON public.os_monitoring_links;
CREATE POLICY os_monitoring_links_korlap ON public.os_monitoring_links
  FOR ALL TO authenticated
  USING (scope_type = 'korlap' AND public.os_monitor_can_manage_korlap(company_id))
  WITH CHECK (
    scope_type = 'korlap' AND public.os_monitor_can_manage_korlap(company_id)
    AND (NOT is_active OR NOT EXISTS (
      SELECT 1 FROM unnest(korlap_ids) AS selected(id)
      WHERE NOT EXISTS (
        SELECT 1 FROM public.os_monitor_korlap_options(os_monitoring_links.company_id) k
        WHERE k.id = selected.id
      )
    ))
  );

CREATE OR REPLACE FUNCTION public.os_monitor_get_data(
  p_token text,
  p_mode text DEFAULT 'today',
  p_date date DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  p_month text DEFAULT to_char((now() AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM'),
  p_location_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_token text := trim(coalesce(p_token, ''));
  v_mode text := lower(trim(coalesce(p_mode, 'today')));
  v_today_wib date := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_date_from date;
  v_date_to date;
  v_month_str text;
  v_link record;
  v_korlap_names text[];
  v_member_ids uuid[];
  v_by_korlap boolean;
  v_comp record;
  v_locations jsonb := '[]'::jsonb;
  v_allowed_loc_ids uuid[] := '{}'::uuid[];
  v_target_loc_ids uuid[] := '{}'::uuid[];
  v_req_loc_id uuid := NULL;
  v_clean_loc_param text := trim(coalesce(p_location_id, ''));

  -- Mode 'today'
  v_records jsonb := '[]'::jsonb;
  v_total_personel int := 0;
  v_hadir int := 0;
  v_dl int := 0;
  v_izin_sakit int := 0;
  v_belum_absen int := 0;
  v_rec record;
  v_status text;
  v_ket text;
  v_jam_in text;
  v_jam_out text;
  v_raw_st text;

  -- Mode '7d' / 'month'
  v_employees jsonb := '[]'::jsonb;
  v_total_hadir int := 0;
  v_total_dl int := 0;
  v_total_izin_sakit int := 0;
  v_emp record;
  v_day record;
  v_daily_logs jsonb;
  v_emp_hadir int;
  v_emp_dl int;
  v_emp_izin int;
BEGIN
  IF v_clean_token = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Link monitoring tidak valid atau sudah dinonaktifkan');
  END IF;

  SELECT id, company_id, location_ids, label, role_type, scope_type, korlap_ids
  INTO v_link
  FROM public.os_monitoring_links
  WHERE token = v_clean_token
    AND is_active = true
    AND (expires_at IS NULL OR expires_at > now())
  LIMIT 1;

  IF v_link.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Link monitoring tidak valid atau sudah dinonaktifkan');
  END IF;

  SELECT id, slug, branding
  INTO v_comp
  FROM public.companies
  WHERE id = v_link.company_id
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Perusahaan tidak tersedia');
  END IF;

  v_by_korlap := v_link.scope_type = 'korlap';
  IF v_by_korlap THEN
    -- Satu anggota dapat dibina dua Korlap. Ambil gabungan tanpa duplikasi.
    WITH leaders AS (
      SELECT k.id, k.nama_lengkap
      FROM public.hris_employees k
      WHERE k.company_id = v_link.company_id AND k.id = ANY(v_link.korlap_ids)
        AND k.is_korlap AND k.status_kerja = 'AKTIF'
    )
    SELECT ARRAY(SELECT nama_lengkap FROM leaders ORDER BY nama_lengkap),
           ARRAY(SELECT DISTINCT m.id
                 FROM leaders k
                 JOIN public.os_korlap_members km ON km.korlap_id = k.id
                 JOIN public.hris_employees m ON m.id = km.member_id AND m.company_id = km.company_id
                 WHERE km.company_id = v_link.company_id AND m.id <> k.id AND m.status_kerja = 'AKTIF')
    INTO v_korlap_names, v_member_ids;

    IF cardinality(v_korlap_names) = 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Korlap monitoring tidak tersedia');
    END IF;
  END IF;

  -- Daftar lokasi hanya berasal dari penempatan anggota untuk link Korlap.
  SELECT
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', l.id,
          'name', l.nama_lokasi,
          'kota', coalesce(l.kota, '')
        )
        ORDER BY l.kota NULLS LAST, l.nama_lokasi ASC
      ),
      '[]'::jsonb
    ),
    coalesce(array_agg(l.id ORDER BY l.kota NULLS LAST, l.nama_lokasi ASC), '{}'::uuid[])
  INTO v_locations, v_allowed_loc_ids
  FROM public.hris_locations l
  WHERE l.company_id = v_link.company_id
    AND CASE WHEN v_by_korlap THEN EXISTS (
      SELECT 1 FROM public.hris_employees m
      WHERE m.company_id = l.company_id AND m.id = ANY(v_member_ids) AND m.location_id = l.id
    ) ELSE l.id = ANY(v_link.location_ids) END;

  -- Filter lokasi hanya dapat mempersempit cakupan token.
  IF NOT v_by_korlap AND cardinality(v_allowed_loc_ids) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Lokasi monitoring tidak tersedia');
  END IF;
  v_target_loc_ids := v_allowed_loc_ids;
  IF v_clean_loc_param <> '' THEN
    BEGIN
      v_req_loc_id := v_clean_loc_param::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      v_req_loc_id := NULL;
    END;

    IF v_req_loc_id IS NOT NULL AND v_req_loc_id = ANY(v_allowed_loc_ids) THEN
      v_target_loc_ids := ARRAY[v_req_loc_id];
    ELSE
      RETURN jsonb_build_object('ok', false, 'error', 'Lokasi monitoring tidak valid');
    END IF;
  END IF;

  -- Normalisasi mode
  IF v_mode NOT IN ('today', '7d', 'month') THEN
    v_mode := 'today';
  END IF;

  -- =========================================================================
  -- MODE 1: HARI INI ('today')
  -- =========================================================================
  IF v_mode = 'today' THEN
    v_date_from := coalesce(p_date, v_today_wib);
    v_date_to := v_date_from;

    FOR v_rec IN
      SELECT
        e.id AS employee_id,
        e.nama_lengkap,
        coalesce(nullif(trim(e.jabatan), ''), 'Tenaga OS') AS jabatan,
        coalesce(l.nama_lokasi, '-') AS location_name,
        att.att_status,
        att.jam_masuk,
        att.jam_pulang,
        att.session_count,
        att.att_ket,
        req.jenis AS req_jenis,
        req.alasan AS req_alasan
      FROM public.hris_employees e
      LEFT JOIN public.hris_locations l
        ON l.id = e.location_id
       AND l.company_id = e.company_id
      LEFT JOIN LATERAL (
        -- Jam mencakup semua sesi. Status dan catatan mengikuti satu rekaman terbaru.
        SELECT
          min(a.jam_masuk) AS jam_masuk,
          max(a.jam_pulang) AS jam_pulang,
          count(*) AS session_count,
          (array_agg(a.status ORDER BY a.created_at DESC NULLS LAST, a.id DESC))[1] AS att_status,
          (array_agg(a.keterangan ORDER BY a.created_at DESC NULLS LAST, a.id DESC))[1] AS att_ket
        FROM public.hris_attendance a
        WHERE a.company_id = v_link.company_id
          AND ((v_by_korlap AND v_req_loc_id IS NULL) OR a.location_id IS NULL OR a.location_id = ANY(v_target_loc_ids))
          AND a.employee_id = e.id
          AND a.tanggal = v_date_from
      ) att ON true
      LEFT JOIN LATERAL (
        SELECT r.jenis, r.alasan
        FROM public.hris_requests r
        WHERE r.company_id = v_link.company_id
          AND r.employee_id = e.id
          AND r.status = 'DISETUJUI'
          AND v_date_from BETWEEN r.tanggal AND coalesce(r.tanggal_selesai, r.tanggal)
        ORDER BY r.created_at DESC NULLS LAST
        LIMIT 1
      ) req ON true
      WHERE e.company_id = v_link.company_id
        AND CASE WHEN v_by_korlap THEN
          e.id = ANY(v_member_ids) AND (v_req_loc_id IS NULL OR e.location_id = v_req_loc_id)
        ELSE e.location_id = ANY(v_target_loc_ids) END
        AND e.status_kerja = 'AKTIF'
      ORDER BY l.nama_lokasi ASC NULLS LAST, e.is_korlap DESC, e.nama_lengkap ASC
    LOOP
      v_total_personel := v_total_personel + 1;
      v_jam_in := CASE WHEN v_rec.jam_masuk IS NOT NULL
        THEN to_char(v_rec.jam_masuk AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
        ELSE NULL END;
      v_jam_out := CASE WHEN v_rec.jam_pulang IS NOT NULL
        THEN to_char(v_rec.jam_pulang AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
        ELSE NULL END;

      IF v_rec.att_status IS NOT NULL THEN
        v_raw_st := upper(trim(v_rec.att_status));
        IF v_raw_st = 'DINAS_LUAR' THEN
          v_dl := v_dl + 1;
          v_status := 'Dinas Luar';
          v_ket := left(coalesce(nullif(trim(v_rec.att_ket), ''), 'Dinas Luar'), 120);
        ELSIF v_raw_st IN ('IZIN', 'SAKIT', 'CUTI') THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := initcap(lower(v_raw_st));
          v_ket := left(coalesce(nullif(trim(v_rec.att_ket), ''), v_status), 120);
        ELSIF v_raw_st IN ('OFF', 'LIBUR') THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Izin';
          v_ket := left(coalesce(nullif(trim(v_rec.att_ket), ''), initcap(lower(v_raw_st))), 120);
        ELSIF v_raw_st IN ('ALPA', 'ALPHA') THEN
          v_belum_absen := v_belum_absen + 1;
          v_status := 'Belum Absen';
          v_ket := 'Tanpa keterangan';
        ELSE
          -- HADIR maupun TERLAMBAT keduanya dihitung sebagai 'Hadir' (tanpa label Terlambat)
          v_hadir := v_hadir + 1;
          v_status := 'Hadir';
          v_ket := left(
            coalesce(
              nullif(trim(v_rec.att_ket), ''),
              CASE WHEN v_jam_out IS NOT NULL THEN 'Sudah Pulang' ELSE 'Sedang Bertugas' END
            ),
            120
          );
        END IF;
      ELSIF v_rec.req_jenis IS NOT NULL THEN
        v_raw_st := upper(trim(v_rec.req_jenis));
        IF v_raw_st = 'DINAS_LUAR' THEN
          v_dl := v_dl + 1;
          v_status := 'Dinas Luar';
          v_ket := left(coalesce(nullif(trim(v_rec.req_alasan), ''), 'Dinas Luar disetujui'), 120);
        ELSIF v_raw_st = 'SAKIT' THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Sakit';
          v_ket := left(coalesce(nullif(trim(v_rec.req_alasan), ''), 'Pengajuan sakit disetujui'), 120);
        ELSIF v_raw_st = 'CUTI' THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Cuti';
          v_ket := left(coalesce(nullif(trim(v_rec.req_alasan), ''), 'Pengajuan cuti disetujui'), 120);
        ELSE
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Izin';
          v_ket := left(coalesce(nullif(trim(v_rec.req_alasan), ''), 'Pengajuan izin disetujui'), 120);
        END IF;
      ELSE
        v_belum_absen := v_belum_absen + 1;
        v_status := 'Belum Absen';
        v_ket := 'Belum tercatat presensi';
      END IF;

      v_records := v_records || jsonb_build_array(
        jsonb_build_object(
          'employee_id', v_rec.employee_id,
          'nama', v_rec.nama_lengkap,
          'jabatan', v_rec.jabatan,
          'location_name', v_rec.location_name,
          'jam_masuk', v_jam_in,
          'jam_pulang', v_jam_out,
          'session_count', coalesce(v_rec.session_count, 0),
          'pulang_lintas_hari', coalesce((v_rec.jam_pulang AT TIME ZONE 'Asia/Jakarta')::date > v_date_from, false),
          'status', v_status,
          'keterangan', v_ket
        )
      );
    END LOOP;

    RETURN jsonb_build_object(
      'ok', true,
      'company_name', coalesce(nullif(v_comp.branding->>'company_name', ''), v_comp.slug, 'Portal HRIS'),
      'logo_url', coalesce(v_comp.branding->>'logo_url', ''),
      'label', v_link.label,
      'role_type', v_link.role_type,
      'scope_type', v_link.scope_type,
      'korlap_names', coalesce(v_korlap_names, '{}'::text[]),
      'mode', v_mode,
      'date_from', v_date_from,
      'date_to', v_date_to,
      'locations', v_locations,
      'summary', jsonb_build_object(
        'total_personel', v_total_personel,
        'hadir', v_hadir,
        'dinas_luar', v_dl,
        'izin_sakit', v_izin_sakit,
        'belum_absen', v_belum_absen
      ),
      'records', v_records
    );
  END IF;

  -- =========================================================================
  -- MODE 2 & 3: 7 HARI TERAKHIR ('7d') & 1 BULAN ('month')
  -- =========================================================================
  IF v_mode = '7d' THEN
    v_date_to := v_today_wib;
    v_date_from := v_today_wib - 6;
  ELSE
    v_month_str := trim(coalesce(p_month, ''));
    IF v_month_str !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
      v_month_str := to_char(v_today_wib, 'YYYY-MM');
    END IF;
    v_date_from := to_date(v_month_str || '-01', 'YYYY-MM-DD');
    v_date_to := (date_trunc('month', v_date_from) + interval '1 month - 1 day')::date;
  END IF;

  FOR v_emp IN
    SELECT
      e.id AS employee_id,
      e.nama_lengkap,
      coalesce(nullif(trim(e.jabatan), ''), 'Tenaga OS') AS jabatan,
      coalesce(l.nama_lokasi, '-') AS location_name
    FROM public.hris_employees e
    LEFT JOIN public.hris_locations l
      ON l.id = e.location_id
     AND l.company_id = e.company_id
    WHERE e.company_id = v_link.company_id
      AND CASE WHEN v_by_korlap THEN
        e.id = ANY(v_member_ids) AND (v_req_loc_id IS NULL OR e.location_id = v_req_loc_id)
      ELSE e.location_id = ANY(v_target_loc_ids) END
      AND e.status_kerja = 'AKTIF'
    ORDER BY l.nama_lokasi ASC NULLS LAST, e.is_korlap DESC, e.nama_lengkap ASC
  LOOP
    v_total_personel := v_total_personel + 1;
    v_emp_hadir := 0;
    v_emp_dl := 0;
    v_emp_izin := 0;
    v_daily_logs := '[]'::jsonb;

    FOR v_day IN
      WITH att_days AS (
        SELECT a.tanggal,
          min(a.jam_masuk) AS jam_masuk,
          max(a.jam_pulang) AS jam_pulang,
          count(*) AS session_count,
          (array_agg(a.status ORDER BY a.created_at DESC NULLS LAST, a.id DESC))[1] AS att_status,
          (array_agg(a.keterangan ORDER BY a.created_at DESC NULLS LAST, a.id DESC))[1] AS att_ket
        FROM public.hris_attendance a
        WHERE a.company_id = v_link.company_id
          AND ((v_by_korlap AND v_req_loc_id IS NULL) OR a.location_id IS NULL OR a.location_id = ANY(v_target_loc_ids))
          AND a.employee_id = v_emp.employee_id
          AND a.tanggal BETWEEN v_date_from AND v_date_to
        GROUP BY a.tanggal
      ),
      req_days AS (
        SELECT DISTINCT ON (gs::date)
          gs::date AS tanggal,
          r.jenis AS req_jenis,
          r.alasan AS req_alasan
        FROM public.hris_requests r
        CROSS JOIN LATERAL generate_series(
          GREATEST(r.tanggal, v_date_from),
          LEAST(coalesce(r.tanggal_selesai, r.tanggal), v_date_to),
          interval '1 day'
        ) AS gs
        WHERE r.company_id = v_link.company_id
          AND r.employee_id = v_emp.employee_id
          AND r.status = 'DISETUJUI'
          AND r.tanggal <= v_date_to
          AND coalesce(r.tanggal_selesai, r.tanggal) >= v_date_from
        ORDER BY gs::date DESC, r.created_at DESC NULLS LAST
      ),
      merged_days AS (
        SELECT
          coalesce(a.tanggal, r.tanggal) AS tanggal,
          a.att_status,
          a.jam_masuk,
          a.jam_pulang,
          a.session_count,
          a.att_ket,
          r.req_jenis,
          r.req_alasan
        FROM att_days a
        FULL OUTER JOIN req_days r ON r.tanggal = a.tanggal
      )
      SELECT *
      FROM merged_days
      ORDER BY tanggal DESC
    LOOP
      v_jam_in := CASE WHEN v_day.jam_masuk IS NOT NULL
        THEN to_char(v_day.jam_masuk AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
        ELSE NULL END;
      v_jam_out := CASE WHEN v_day.jam_pulang IS NOT NULL
        THEN to_char(v_day.jam_pulang AT TIME ZONE 'Asia/Jakarta', 'HH24:MI')
        ELSE NULL END;

      IF v_day.att_status IS NOT NULL THEN
        v_raw_st := upper(trim(v_day.att_status));
        IF v_raw_st = 'DINAS_LUAR' THEN
          v_emp_dl := v_emp_dl + 1;
          v_status := 'Dinas Luar';
          v_ket := left(coalesce(nullif(trim(v_day.att_ket), ''), 'Dinas Luar'), 120);
        ELSIF v_raw_st IN ('IZIN', 'SAKIT', 'CUTI') THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := initcap(lower(v_raw_st));
          v_ket := left(coalesce(nullif(trim(v_day.att_ket), ''), v_status), 120);
        ELSIF v_raw_st IN ('OFF', 'LIBUR') THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Izin';
          v_ket := left(coalesce(nullif(trim(v_day.att_ket), ''), initcap(lower(v_raw_st))), 120);
        ELSIF v_raw_st IN ('ALPA', 'ALPHA') THEN
          v_status := 'Belum Absen';
          v_ket := 'Tanpa keterangan';
        ELSE
          v_emp_hadir := v_emp_hadir + 1;
          v_status := 'Hadir';
          v_ket := left(
            coalesce(
              nullif(trim(v_day.att_ket), ''),
              CASE WHEN v_jam_out IS NOT NULL THEN 'Sudah Pulang' ELSE 'Sedang Bertugas' END
            ),
            120
          );
        END IF;
      ELSIF v_day.req_jenis IS NOT NULL THEN
        v_raw_st := upper(trim(v_day.req_jenis));
        IF v_raw_st = 'DINAS_LUAR' THEN
          v_emp_dl := v_emp_dl + 1;
          v_status := 'Dinas Luar';
          v_ket := left(coalesce(nullif(trim(v_day.req_alasan), ''), 'Dinas Luar disetujui'), 120);
        ELSIF v_raw_st = 'SAKIT' THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Sakit';
          v_ket := left(coalesce(nullif(trim(v_day.req_alasan), ''), 'Pengajuan sakit disetujui'), 120);
        ELSIF v_raw_st = 'CUTI' THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Cuti';
          v_ket := left(coalesce(nullif(trim(v_day.req_alasan), ''), 'Pengajuan cuti disetujui'), 120);
        ELSE
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Izin';
          v_ket := left(coalesce(nullif(trim(v_day.req_alasan), ''), 'Pengajuan izin disetujui'), 120);
        END IF;
      ELSE
        CONTINUE;
      END IF;

      v_daily_logs := v_daily_logs || jsonb_build_array(
        jsonb_build_object(
          'tanggal', v_day.tanggal,
          'status', v_status,
          'jam_masuk', v_jam_in,
          'jam_pulang', v_jam_out,
          'session_count', coalesce(v_day.session_count, 0),
          'pulang_lintas_hari', coalesce((v_day.jam_pulang AT TIME ZONE 'Asia/Jakarta')::date > v_day.tanggal, false),
          'keterangan', v_ket
        )
      );
    END LOOP;

    v_total_hadir := v_total_hadir + v_emp_hadir;
    v_total_dl := v_total_dl + v_emp_dl;
    v_total_izin_sakit := v_total_izin_sakit + v_emp_izin;

    v_employees := v_employees || jsonb_build_array(
      jsonb_build_object(
        'employee_id', v_emp.employee_id,
        'nama', v_emp.nama_lengkap,
        'jabatan', v_emp.jabatan,
        'location_name', v_emp.location_name,
        'count_hadir', v_emp_hadir,
        'count_dl', v_emp_dl,
        'count_izin_sakit', v_emp_izin,
        'daily_logs', v_daily_logs
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'company_name', coalesce(nullif(v_comp.branding->>'company_name', ''), v_comp.slug, 'Portal HRIS'),
    'logo_url', coalesce(v_comp.branding->>'logo_url', ''),
    'label', v_link.label,
    'role_type', v_link.role_type,
    'scope_type', v_link.scope_type,
    'korlap_names', coalesce(v_korlap_names, '{}'::text[]),
    'mode', v_mode,
    'date_from', v_date_from,
    'date_to', v_date_to,
    'locations', v_locations,
    'summary', jsonb_build_object(
      'total_personel', v_total_personel,
      'total_hadir', v_total_hadir,
      'total_dinas_luar', v_total_dl,
      'total_izin_sakit', v_total_izin_sakit
    ),
    'employees', v_employees
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_monitor_get_data(text, text, date, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_monitor_get_data(text, text, date, text, text) TO anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
