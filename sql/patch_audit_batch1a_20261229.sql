-- Batch 1A. Jalankan seluruh berkas sebelum merilis admin.html dan monitor.html.
-- Prasyarat: HRIS, hr_settings_rbac_audit, evaluasi V2.4, saran, Quick Eval,
-- patch_hardening_20261212 dan patch_monitoring_korlap_20261221.
BEGIN;

ALTER TABLE public.hris_locations ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

-- Aplikasi lama tidak boleh melewati pemeriksaan riwayat dengan DELETE langsung.
REVOKE DELETE ON public.hris_locations, public.hris_employees FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hr_admin_manage_master(
  p_company_id uuid, p_kind text, p_id uuid, p_action text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_access jsonb;
  v_label text;
  v_status text;
  v_active boolean;
  v_action text;
  v_blocked constant jsonb := jsonb_build_object('ok', false, 'message',
    'Masih ada riwayat atau referensi terkait. Pertahankan data dalam status nonaktif.');
BEGIN
  IF v_actor IS NULL OR p_company_id IS NULL OR p_id IS NULL
     OR p_kind IS NULL OR p_action IS NULL OR NOT (
       (p_kind = 'employee' AND p_action = 'delete') OR
       (p_kind = 'location' AND p_action IN ('activate','deactivate','delete'))
     ) THEN
    RAISE EXCEPTION 'Permintaan tidak valid.' USING ERRCODE = '22023';
  END IF;

  -- Kunci peran hingga transaksi selesai, termasuk saat kewenangan sedang diubah.
  PERFORM 1 FROM public.user_roles
    WHERE company_id = p_company_id AND user_id = v_actor AND is_active IS TRUE FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Akses ditolak.' USING ERRCODE = '42501';
  END IF;
  v_access := public.hr_admin_get_my_access(p_company_id);
  IF (v_access @> '{"ok":true,"is_active":true,"permissions":{"allowed_location_ids":null}}'
      AND v_access->>'user_id' = v_actor::text
      AND CASE WHEN p_kind = 'employee'
        THEN v_access @> '{"permissions":{"menus":["karyawan"],"actions":["deactivate_emp"]}}'
        ELSE v_access @> '{"permissions":{"menus":["lokasi"]}}'
      END
      AND (p_action <> 'delete' OR v_access @>
        '{"is_super_admin":true,"is_legacy_full":false,"permissions":{"actions":["manage_admins"]}}')
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Akses ditolak.' USING ERRCODE = '42501';
  END IF;

  -- Kunci induk dahulu agar penambahan referensi FK menunggu hasil transaksi.
  -- ID induk unik global. Periksa juga referensi lama yang salah company_id
  -- agar CASCADE / SET NULL tidak menyentuh riwayat perusahaan lain.
  IF p_kind = 'employee' THEN
    SELECT nama_lengkap, status_kerja INTO v_label, v_status
      FROM public.hris_employees WHERE company_id = p_company_id AND id = p_id FOR UPDATE;
    IF NOT FOUND OR v_status IS DISTINCT FROM 'NONAKTIF' THEN
      RETURN jsonb_build_object('ok',false,'message','Pilih karyawan nonaktif di perusahaan ini.');
    END IF;
    IF EXISTS (SELECT FROM public.hris_attendance WHERE employee_id = p_id)
       OR EXISTS (SELECT FROM public.hris_requests WHERE employee_id = p_id)
       OR EXISTS (SELECT FROM public.hris_bpjs WHERE employee_id = p_id)
       OR EXISTS (SELECT FROM public.os_evaluations WHERE employee_id = p_id OR evaluator_employee_id = p_id)
       OR EXISTS (SELECT FROM public.os_eval_snapshots WHERE employee_id = p_id)
       OR EXISTS (SELECT FROM public.os_eval_adjustments WHERE employee_id = p_id)
       OR EXISTS (SELECT FROM public.os_incidents WHERE employee_id = p_id)
       OR EXISTS (SELECT FROM public.os_quick_eval_entries WHERE employee_id = p_id)
       OR EXISTS (SELECT FROM public.os_quick_eval_links WHERE p_id = ANY(employee_ids))
       OR EXISTS (SELECT FROM public.os_monitoring_links WHERE p_id = ANY(korlap_ids))
       OR EXISTS (SELECT FROM public.os_korlap_members WHERE company_id IS DISTINCT FROM p_company_id
                  AND (member_id = p_id OR korlap_id = p_id)) THEN
      RETURN v_blocked;
    END IF;

    DELETE FROM public.os_korlap_members WHERE company_id = p_company_id
      AND (member_id = p_id OR korlap_id = p_id);
    DELETE FROM public.hris_employees WHERE id = p_id AND company_id = p_company_id;
    v_action := 'DELETE_EMP_PERMANENT';
  ELSE
    SELECT nama_lokasi, is_active INTO v_label, v_active
      FROM public.hris_locations WHERE company_id = p_company_id AND id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok',false,'message','Lokasi tidak ditemukan di perusahaan ini.');
    END IF;

    IF p_action = 'delete' THEN
      IF v_active IS DISTINCT FROM false THEN
        RETURN jsonb_build_object('ok',false,'message','Nonaktifkan lokasi terlebih dahulu.');
      END IF;
      IF EXISTS (SELECT FROM public.hris_employees e WHERE e.location_id = p_id
                 OR (to_jsonb(e)->'extra_location_ids') ? p_id::text)
         OR EXISTS (SELECT FROM public.hris_attendance WHERE location_id = p_id)
         OR EXISTS (SELECT FROM public.hris_requests r WHERE to_jsonb(r)->>'location_id' = p_id::text)
         OR EXISTS (SELECT FROM public.hris_bpjs b WHERE to_jsonb(b)->>'location_id' = p_id::text)
         OR EXISTS (SELECT FROM public.os_eval_periods WHERE p_id = ANY(target_location_ids))
         OR EXISTS (SELECT FROM public.os_eval_tokens WHERE location_id = p_id)
         OR EXISTS (SELECT FROM public.os_eval_snapshots WHERE location_id = p_id)
         OR EXISTS (SELECT FROM public.os_incidents WHERE location_id = p_id)
         OR EXISTS (SELECT FROM public.os_public_feedback WHERE location_id = p_id)
         OR EXISTS (SELECT FROM public.os_quick_eval_entries WHERE location_id = p_id)
         OR EXISTS (SELECT FROM public.os_quick_eval_links WHERE p_id = ANY(location_ids))
         OR EXISTS (SELECT FROM public.os_monitoring_links WHERE p_id = ANY(location_ids))
         OR EXISTS (SELECT FROM public.user_roles WHERE (permissions->'allowed_location_ids') ? p_id::text) THEN
        RETURN v_blocked;
      END IF;
      DELETE FROM public.hris_locations WHERE id = p_id AND company_id = p_company_id;
      v_action := 'DELETE_LOCATION_PERMANENT';
    ELSE
      IF p_action = 'deactivate' AND EXISTS (
        SELECT FROM public.hris_employees e WHERE e.company_id = p_company_id AND e.status_kerja = 'AKTIF'
          AND (e.location_id = p_id OR (to_jsonb(e)->'extra_location_ids') ? p_id::text)
      ) THEN
        RETURN jsonb_build_object('ok',false,'message','Pindahkan penempatan utama dan tambahan karyawan aktif terlebih dahulu.');
      END IF;
      UPDATE public.hris_locations SET is_active = (p_action = 'activate')
        WHERE id = p_id AND company_id = p_company_id AND is_active IS DISTINCT FROM (p_action = 'activate');
      v_action := CASE WHEN p_action = 'activate' THEN 'ACTIVATE_LOCATION' ELSE 'DEACTIVATE_LOCATION' END;
    END IF;
  END IF;

  -- Penugasan variabel tidak mengubah FOUND. Gagal mutasi atau log membatalkan seluruh transaksi.
  IF NOT FOUND THEN RAISE EXCEPTION 'Data sudah berubah. Muat ulang.'; END IF;
  INSERT INTO public.hris_audit_logs
    (company_id, actor_user_id, actor_email, actor_name, module, action, target_label, details)
  VALUES (p_company_id, v_actor, v_access->>'email', v_access->>'display_name',
          CASE WHEN p_kind = 'employee' THEN 'KARYAWAN' ELSE 'LOKASI' END,
          v_action, v_label, jsonb_build_object(p_kind || '_id', p_id));
  IF NOT FOUND THEN RAISE EXCEPTION 'Log aktivitas gagal dicatat.'; END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.hr_admin_manage_master(uuid,text,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_admin_manage_master(uuid,text,uuid,text) TO authenticated;

-- Pertahankan cakupan, token dan agregasi 21 Desember. Jangan baca teks bebas
-- dari presensi atau pengajuan untuk respons publik, termasuk rekap periodik.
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
SET search_path = public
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
        req.jenis AS req_jenis
      FROM public.hris_employees e
      LEFT JOIN public.hris_locations l
        ON l.id = e.location_id
       AND l.company_id = e.company_id
      LEFT JOIN LATERAL (
        -- Jam mencakup semua sesi. Status mengikuti satu rekaman terbaru.
        SELECT
          min(a.jam_masuk) AS jam_masuk,
          max(a.jam_pulang) AS jam_pulang,
          count(*) AS session_count,
          (array_agg(a.status ORDER BY a.created_at DESC NULLS LAST, a.id DESC))[1] AS att_status
        FROM public.hris_attendance a
        WHERE a.company_id = v_link.company_id
          AND ((v_by_korlap AND v_req_loc_id IS NULL) OR a.location_id IS NULL OR a.location_id = ANY(v_target_loc_ids))
          AND a.employee_id = e.id
          AND a.tanggal = v_date_from
      ) att ON true
      LEFT JOIN LATERAL (
        SELECT r.jenis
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
        ELSIF v_raw_st IN ('IZIN', 'SAKIT', 'CUTI') THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := initcap(lower(v_raw_st));
        ELSIF v_raw_st IN ('OFF', 'LIBUR') THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Izin';
        ELSIF v_raw_st IN ('ALPA', 'ALPHA') THEN
          v_belum_absen := v_belum_absen + 1;
          v_status := 'Belum Absen';
        ELSE
          -- HADIR maupun TERLAMBAT keduanya dihitung sebagai 'Hadir' (tanpa label Terlambat)
          v_hadir := v_hadir + 1;
          v_status := 'Hadir';
        END IF;
      ELSIF v_rec.req_jenis IS NOT NULL THEN
        v_raw_st := upper(trim(v_rec.req_jenis));
        IF v_raw_st = 'DINAS_LUAR' THEN
          v_dl := v_dl + 1;
          v_status := 'Dinas Luar';
        ELSIF v_raw_st = 'SAKIT' THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Sakit';
        ELSIF v_raw_st = 'CUTI' THEN
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Cuti';
        ELSE
          v_izin_sakit := v_izin_sakit + 1;
          v_status := 'Izin';
        END IF;
      ELSE
        v_belum_absen := v_belum_absen + 1;
        v_status := 'Belum Absen';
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
          'status', v_status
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
          (array_agg(a.status ORDER BY a.created_at DESC NULLS LAST, a.id DESC))[1] AS att_status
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
          r.jenis AS req_jenis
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
          r.req_jenis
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
        ELSIF v_raw_st IN ('IZIN', 'SAKIT', 'CUTI') THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := initcap(lower(v_raw_st));
        ELSIF v_raw_st IN ('OFF', 'LIBUR') THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Izin';
        ELSIF v_raw_st IN ('ALPA', 'ALPHA') THEN
          v_status := 'Belum Absen';
        ELSE
          v_emp_hadir := v_emp_hadir + 1;
          v_status := 'Hadir';
        END IF;
      ELSIF v_day.req_jenis IS NOT NULL THEN
        v_raw_st := upper(trim(v_day.req_jenis));
        IF v_raw_st = 'DINAS_LUAR' THEN
          v_emp_dl := v_emp_dl + 1;
          v_status := 'Dinas Luar';
        ELSIF v_raw_st = 'SAKIT' THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Sakit';
        ELSIF v_raw_st = 'CUTI' THEN
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Cuti';
        ELSE
          v_emp_izin := v_emp_izin + 1;
          v_status := 'Izin';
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
          'pulang_lintas_hari', coalesce((v_day.jam_pulang AT TIME ZONE 'Asia/Jakarta')::date > v_day.tanggal, false)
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
