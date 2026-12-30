-- Batch 3, sesudah Batch 2B. Pertahankan indeks evaluasi (company_id, period_id)
-- dan indeks per karyawan dari 2B. Indeks device_id hanya mencakup sebagian sesi.
BEGIN;

CREATE INDEX IF NOT EXISTS hris_att_company_date_id
  ON public.hris_attendance (company_id, tanggal, id);
-- Mulai dari batas akhir pengajuan agar riwayat lama tidak ikut dipindai.
CREATE INDEX IF NOT EXISTS hris_req_approved_dates
  ON public.hris_requests (company_id, (coalesce(tanggal_selesai, tanggal)), tanggal)
  WHERE status = 'DISETUJUI';
CREATE INDEX IF NOT EXISTS hris_req_company_created_id
  ON public.hris_requests (company_id, created_at DESC, id);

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

  v_rows jsonb;
  v_summary jsonb;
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

  IF v_mode = 'today' THEN
    v_date_from := coalesce(p_date, v_today_wib);
    v_date_to := v_date_from;
  ELSIF v_mode = '7d' THEN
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

  -- Batasi kedua sumber sebelum agregasi. Pertahankan anggota tanpa log.
  WITH people AS MATERIALIZED (
    SELECT e.id AS employee_id, e.nama_lengkap, e.is_korlap, l.nama_lokasi,
      coalesce(nullif(trim(e.jabatan), ''), 'Tenaga OS') AS jabatan
    FROM public.hris_employees e
    LEFT JOIN public.hris_locations l ON l.id = e.location_id AND l.company_id = e.company_id
    WHERE e.company_id = v_link.company_id AND e.status_kerja = 'AKTIF'
      AND CASE WHEN v_by_korlap THEN
        e.id = ANY(v_member_ids) AND (v_req_loc_id IS NULL OR e.location_id = v_req_loc_id)
      ELSE e.location_id = ANY(v_target_loc_ids) END
  ), sessions AS (
    -- Rentang tanggal mentah memakai indeks. Jam masuk menentukan hari WIB,
    -- termasuk sesi pada tanggal UTC sebelahnya dan koreksi tanpa jam.
    SELECT a.employee_id, a.id, a.created_at, a.status, a.jam_masuk, a.jam_pulang,
      coalesce((a.jam_masuk AT TIME ZONE 'Asia/Jakarta')::date, a.tanggal) AS work_day
    FROM public.hris_attendance a JOIN people USING (employee_id)
    WHERE a.company_id = v_link.company_id
      AND a.tanggal BETWEEN v_date_from - 1 AND v_date_to + 1
      AND ((v_by_korlap AND v_req_loc_id IS NULL) OR a.location_id IS NULL OR a.location_id = ANY(v_target_loc_ids))
  ), att AS (
    SELECT employee_id, work_day,
      coalesce(max(jam_masuk) FILTER (WHERE jam_pulang IS NULL), min(jam_masuk)) AS jam_masuk,
      CASE WHEN bool_or(jam_masuk IS NOT NULL AND jam_pulang IS NULL)
        THEN NULL ELSE max(jam_pulang) END AS jam_pulang,
      count(*) AS session_count,
      (array_agg(coalesce(status,'') ORDER BY (jam_masuk IS NOT NULL AND jam_pulang IS NULL) DESC,
        created_at DESC NULLS LAST, id DESC))[1] AS att_status
    FROM sessions WHERE work_day BETWEEN v_date_from AND v_date_to
    GROUP BY employee_id, work_day
  ), requests AS (
    SELECT DISTINCT ON (r.employee_id, work_day)
      r.employee_id, v_date_from + n AS work_day, r.jenis
    FROM public.hris_requests r JOIN people USING (employee_id)
    CROSS JOIN LATERAL generate_series(
      greatest(r.tanggal, v_date_from) - v_date_from,
      least(coalesce(r.tanggal_selesai, r.tanggal), v_date_to) - v_date_from
    ) AS days(n)
    WHERE r.company_id = v_link.company_id AND r.status = 'DISETUJUI'
      AND r.tanggal <= v_date_to AND coalesce(r.tanggal_selesai, r.tanggal) >= v_date_from
    ORDER BY r.employee_id, work_day, r.created_at DESC NULLS LAST, r.id DESC
  ), daily AS MATERIALIZED (
    SELECT employee_id, work_day, jam_masuk, jam_pulang, session_count,
      public.hr_monitor_status(coalesce(att_status, jenis)) AS label
    FROM att FULL JOIN requests USING (employee_id, work_day)
  ), totals AS (
    SELECT employee_id,
      count(*) FILTER (WHERE label = 'Hadir') AS hadir,
      count(*) FILTER (WHERE label = 'Dinas Luar') AS dl,
      count(*) FILTER (WHERE label IN ('Izin','Sakit','Cuti')) AS izin,
      count(*) FILTER (WHERE label IN ('OFF','LIBUR')) AS libur,
      count(*) FILTER (WHERE label = 'Tidak dikenal') AS unknown_count,
      count(*) FILTER (WHERE label = 'Belum Absen' OR work_day IS NULL) AS belum,
      jsonb_agg(jsonb_build_object(
        'tanggal', work_day, 'status', coalesce(label, 'Belum Absen'),
        'jam_masuk', to_char(jam_masuk AT TIME ZONE 'Asia/Jakarta', 'HH24:MI'),
        'jam_pulang', to_char(jam_pulang AT TIME ZONE 'Asia/Jakarta', 'HH24:MI'),
        'session_count', coalesce(session_count, 0),
        'pulang_lintas_hari', coalesce((jam_pulang AT TIME ZONE 'Asia/Jakarta')::date > work_day, false)
      ) ORDER BY work_day DESC) FILTER (WHERE work_day IS NOT NULL OR v_mode = 'today') AS logs
    FROM people LEFT JOIN daily USING (employee_id)
    GROUP BY employee_id
  )
  SELECT coalesce(jsonb_agg(
    jsonb_build_object('employee_id', employee_id, 'nama', nama_lengkap,
      'jabatan', jabatan, 'location_name', coalesce(nama_lokasi, '-')) ||
    CASE WHEN v_mode = 'today' THEN (logs->0) - 'tanggal'
    ELSE jsonb_build_object('count_hadir', hadir, 'count_dl', dl, 'count_izin_sakit', izin,
      'count_off_libur', libur, 'count_tidak_dikenal', unknown_count,
      'daily_logs', coalesce(logs, '[]'::jsonb)) END
    ORDER BY nama_lokasi ASC NULLS LAST, is_korlap DESC, nama_lengkap, employee_id
  ), '[]'::jsonb),
  jsonb_build_object('total_personel', count(*)) ||
    CASE WHEN v_mode = 'today' THEN jsonb_build_object(
      'hadir', coalesce(sum(hadir),0), 'dinas_luar', coalesce(sum(dl),0),
      'izin_sakit', coalesce(sum(izin),0), 'off_libur', coalesce(sum(libur),0),
      'tidak_dikenal', coalesce(sum(unknown_count),0), 'belum_absen', coalesce(sum(belum),0))
    ELSE jsonb_build_object(
      'total_hadir', coalesce(sum(hadir),0), 'total_dinas_luar', coalesce(sum(dl),0),
      'total_izin_sakit', coalesce(sum(izin),0), 'total_off_libur', coalesce(sum(libur),0),
      'total_tidak_dikenal', coalesce(sum(unknown_count),0)) END
  INTO v_rows, v_summary
  FROM people JOIN totals USING (employee_id);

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
    'summary', v_summary,
    CASE WHEN v_mode = 'today' THEN 'records' ELSE 'employees' END, v_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.os_monitor_get_data(text, text, date, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_monitor_get_data(text, text, date, text, text) TO anon, authenticated;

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
  v_criteria_os jsonb;
  v_criteria_korlap jsonb;
  v_error text;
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
    AND public.os_period_includes_location(p.target_location_ids, v_tok.location_id) FOR SHARE OF p;
  IF v_period.id IS NULL OR v_period.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Periode penilaian sudah difinalisasi oleh HR.');
  END IF;

  v_criteria_os := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_os');
  v_criteria_korlap := public.os_get_effective_criteria(v_tok.company_id, v_period.id, 'pejabat_to_korlap');
  v_is_late := ((now() AT TIME ZONE 'Asia/Jakarta')::date > v_period.cut_off_date);

  PERFORM 1 FROM public.hris_employees e WHERE e.company_id=v_tok.company_id
    AND e.location_id=v_tok.location_id ORDER BY e.id FOR SHARE;
  IF EXISTS (
    WITH required AS (
      SELECT e.id FROM public.hris_employees e WHERE e.company_id=v_tok.company_id
        AND e.location_id=v_tok.location_id AND public.hr_pejabat_eligible(e,v_period.start_date,v_period.end_date)
    ), supplied AS (
      SELECT item->>'employee_id' AS id,count(*) AS n FROM jsonb_array_elements(p_items) item GROUP BY 1
    )
    SELECT FROM required r FULL JOIN supplied s ON r.id::text=s.id
      WHERE r.id IS NULL OR s.id IS NULL OR s.n<>1
  ) THEN
    RETURN jsonb_build_object('ok',false,'message','Daftar personel berubah, ganda atau belum lengkap. Muat ulang tautan.');
  END IF;

  -- Validasi seluruh daftar yang terkunci sebelum menulis. Urutan pesan
  -- kesalahan mengikuti urutan formulir, tanpa SELECT per personel.
  WITH inputs AS (
    SELECT e.id, e.nama_lengkap, seq, item->'scores' AS scores,
      trim(coalesce(item->>'notes','')) AS notes,
      public.os_sanitize_photo_url(item->>'photo_url') AS photo_url,
      CASE WHEN e.is_korlap THEN v_criteria_korlap ELSE v_criteria_os END AS criteria
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS form(item, seq)
    JOIN public.hris_employees e ON e.id = (item->>'employee_id')::uuid
    WHERE e.company_id = v_tok.company_id AND e.location_id = v_tok.location_id
      AND public.hr_pejabat_eligible(e, v_period.start_date, v_period.end_date)
  ), validated AS MATERIALIZED (
    SELECT i.*, v.ok, v.err_message, v.clean_scores, v.avg_score
    FROM inputs i
    CROSS JOIN LATERAL public.os_validate_dynamic_scores(i.criteria, i.scores, i.notes) v
  ), invalid AS (
    SELECT format('%s (Personel: %s)', err_message, nama_lengkap) AS message
    FROM validated WHERE ok IS NOT TRUE ORDER BY seq LIMIT 1
  ), saved AS (
    INSERT INTO public.os_evaluations (
      company_id, period_id, employee_id, evaluator_type, evaluator_name, token_id,
      scores, criteria_snapshot, avg_score, notes, photo_url, submitted_at, is_late, updated_at
    )
    SELECT v_tok.company_id, v_period.id, id, 'PEJABAT',
      CASE WHEN v_pjab <> '' THEN v_pname || ' (' || v_pjab || ')' ELSE v_pname END,
      v_tok.id, clean_scores, criteria, avg_score, nullif(notes,''), photo_url, now(), v_is_late, now()
    FROM validated WHERE NOT EXISTS (SELECT FROM invalid)
    ON CONFLICT (period_id, employee_id)
    WHERE evaluator_type = 'PEJABAT'
    DO UPDATE SET
      evaluator_name = EXCLUDED.evaluator_name,
      token_id = EXCLUDED.token_id,
      scores = EXCLUDED.scores,
      criteria_snapshot = EXCLUDED.criteria_snapshot,
      avg_score = EXCLUDED.avg_score,
      notes = EXCLUDED.notes,
      photo_url = coalesce(EXCLUDED.photo_url, os_evaluations.photo_url),
      submitted_at = now(),
      is_late = EXCLUDED.is_late,
      updated_at = now()
    RETURNING 1
  )
  SELECT count(*), (SELECT message FROM invalid) INTO v_count, v_error FROM saved;

  IF v_error IS NOT NULL THEN
    RAISE EXCEPTION '%', v_error;
  END IF;
  IF v_count <> jsonb_array_length(p_items) THEN
    RAISE EXCEPTION 'Terdapat personel yang tidak terdaftar aktif di lokasi ini.';
  END IF;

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

NOTIFY pgrst, 'reload schema';
COMMIT;
