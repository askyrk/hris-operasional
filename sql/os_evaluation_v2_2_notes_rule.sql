-- =============================================================================
-- REVISI V2.2 — ATURAN CATATAN WAJIB HANYA UNTUK SKOR 1 & 2 (HRIS PAMUJA)
-- File: sql/os_evaluation_v2_2_notes_rule.sql
-- Aman dijalankan di atas V2 / V2.1 (non-destruktif, idempotent)
-- Berlaku otomatis untuk seluruh RPC submit (Korlap, Anggota->Korlap, Pejabat)
-- =============================================================================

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
    IF v_val IN (1, 2) THEN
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
    RETURN QUERY SELECT false, NULL::numeric(4,2), '{}'::jsonb, 'Wajib mengisi catatan singkat jika memberi skor 1 atau 2.'::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, round((v_sum::numeric / v_cnt::numeric), 2), v_clean, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.os_validate_dynamic_scores(jsonb, jsonb, text) FROM PUBLIC;
