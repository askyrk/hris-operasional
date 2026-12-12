-- =============================================================================
-- HRIS PAMUJA (VEROPSA) — PENGATURAN ENTERPRISE, RBAC GRANULAR & AUDIT TRAIL
-- File: sql/hr_settings_rbac_audit.sql
-- Target: Supabase PostgreSQL (Non-Destruktif & Idempotent)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. PERLUAS TABEL public.user_roles UNTUK RBAC GRANULAR
--    Anti-Lockout: baris lama tetap is_active = true & permissions = '{}'
--    yang otomatis diperlakukan sebagai akses penuh (super_admin).
-- -----------------------------------------------------------------------------
ALTER TABLE public.user_roles
  ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Pastikan ada unique index pada (user_id, company_id) agar ON CONFLICT aman
-- (hanya dibuat jika belum ada unique index/constraint yang mencakup 2 kolom tsb)
DO $$
DECLARE
  v_has_unique boolean := false;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_index ix
    JOIN pg_class tbl ON tbl.oid = ix.indrelid
    JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
    WHERE ns.nspname = 'public'
      AND tbl.relname = 'user_roles'
      AND ix.indisunique = true
      AND ix.indpred IS NULL
      AND (
        SELECT array_agg(a.attname::text ORDER BY a.attname)
        FROM pg_attribute a
        WHERE a.attrelid = tbl.oid
          AND a.attnum = ANY(ix.indkey)
      ) = ARRAY['company_id', 'user_id']
  ) INTO v_has_unique;

  IF NOT v_has_unique THEN
    CREATE UNIQUE INDEX uq_user_roles_user_company
      ON public.user_roles (user_id, company_id);
  END IF;
END
$$;

-- Kompatibilitas CHECK constraint pada user_roles.role (jika ada):
-- Pastikan role preset RBAC (super_admin, hr_ops, bpjs_admin, pic_wilayah, custom) diizinkan.
DO $$
DECLARE
  r record;
  v_dropped boolean := false;
  v_values text;
BEGIN
  FOR r IN
    SELECT c.conname, pg_get_constraintdef(c.oid) AS def
    FROM pg_constraint c
    WHERE c.conrelid = 'public.user_roles'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%role%'
      AND pg_get_constraintdef(c.oid) NOT ILIKE '%pic_wilayah%'
  LOOP
    EXECUTE format('ALTER TABLE public.user_roles DROP CONSTRAINT %I', r.conname);
    RAISE NOTICE 'Constraint % pada user_roles diganti agar mendukung role RBAC baru: %', r.conname, r.def;
    v_dropped := true;
  END LOOP;

  IF v_dropped THEN
    SELECT string_agg(quote_literal(v), ', ' ORDER BY v)
      INTO v_values
      FROM (
        SELECT unnest(ARRAY['super_admin', 'owner', 'admin', 'hr', 'hr_ops', 'bpjs_admin', 'pic_wilayah', 'custom']) AS v
        UNION
        SELECT DISTINCT role::text FROM public.user_roles WHERE role IS NOT NULL
      ) s;

    EXECUTE format(
      'ALTER TABLE public.user_roles ADD CONSTRAINT user_roles_role_check CHECK (role IN (%s)) NOT VALID',
      v_values
    );
  END IF;
END
$$;

-- Perbarui helper multi-tenant agar akun admin yang dinonaktifkan (is_active = false)
-- otomatis tidak memiliki akses RLS ke data perusahaan.
CREATE OR REPLACE FUNCTION public.os_user_has_company_access(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.company_id = p_company_id
      AND coalesce(ur.is_active, true) = true
  );
$$;

REVOKE ALL ON FUNCTION public.os_user_has_company_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.os_user_has_company_access(uuid) TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. TABEL APPEND-ONLY AUDIT TRAIL: public.hris_audit_logs
--    Read-only / tamper-evident: hanya SELECT dan INSERT untuk authenticated.
--    TIDAK ADA policy atau GRANT untuk UPDATE maupun DELETE.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hris_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  actor_user_id uuid,
  actor_email text,
  actor_name text,
  module text NOT NULL,
  action text NOT NULL,
  target_label text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hris_audit_logs_company_created
  ON public.hris_audit_logs (company_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_hris_audit_logs_company_module
  ON public.hris_audit_logs (company_id, module, created_at DESC);

ALTER TABLE public.hris_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS hris_audit_logs_select ON public.hris_audit_logs;
CREATE POLICY hris_audit_logs_select
  ON public.hris_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.os_user_has_company_access(company_id));

DROP POLICY IF EXISTS hris_audit_logs_insert ON public.hris_audit_logs;
CREATE POLICY hris_audit_logs_insert
  ON public.hris_audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (public.os_user_has_company_access(company_id));

REVOKE ALL ON TABLE public.hris_audit_logs FROM PUBLIC, anon;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.hris_audit_logs FROM authenticated;
GRANT SELECT, INSERT ON TABLE public.hris_audit_logs TO authenticated;

-- -----------------------------------------------------------------------------
-- 3. HELPER & 4 RPC SECURITY DEFINER UNTUK KELOLA ADMIN AMAN
-- -----------------------------------------------------------------------------

-- 3a. Helper internal: apakah auth.uid() adalah Super Admin aktif di p_company_id
--     Anti-lockout: baris eksisting dengan permissions = '{}' otomatis dianggap super admin.
CREATE OR REPLACE FUNCTION public.hr_is_company_super_admin(p_company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.company_id = p_company_id
      AND coalesce(ur.is_active, true) = true
      AND (
        -- Akun eksisting sebelum migrasi RBAC (permissions kosong '{}') -> anti-lockout akses penuh
        (ur.permissions IS NULL OR ur.permissions = '{}'::jsonb)
        -- Akun dengan role super_admin/owner/admin atau memiliki izin eksplisit manage_admins
        OR (
          lower(coalesce(ur.role, '')) IN ('super_admin', 'owner', 'admin')
          AND coalesce(ur.permissions->'actions', '[]'::jsonb) ? 'manage_admins'
        )
        OR (
          coalesce(ur.permissions->'actions', '[]'::jsonb) ? 'manage_admins'
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION public.hr_is_company_super_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hr_is_company_super_admin(uuid) TO authenticated;

-- 3b. RPC: public.hr_admin_get_my_access(p_company_id uuid)
--     Mengembalikan hak akses user saat ini (dengan fallback anti-lockout jika permissions = '{}')
CREATE OR REPLACE FUNCTION public.hr_admin_get_my_access(p_company_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ur record;
  v_email text;
  v_full_perms jsonb := jsonb_build_object(
    'menus', jsonb_build_array('dashboard', 'presensi', 'pengajuan', 'bpjs', 'evaluasi', 'karyawan', 'lokasi', 'pengaturan'),
    'actions', jsonb_build_array('finalize_eval', 'deactivate_emp', 'export_sensitive', 'manage_admins'),
    'allowed_location_ids', NULL
  );
  v_is_legacy boolean := false;
  v_is_active boolean := false;
  v_is_super boolean := false;
  v_eff_perms jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'is_active', false, 'is_super_admin', false, 'message', 'Sesi login tidak ditemukan.');
  END IF;

  SELECT ur.id, ur.user_id, ur.company_id, ur.role, ur.display_name, ur.permissions, coalesce(ur.is_active, true) AS is_active
  INTO v_ur
  FROM public.user_roles ur
  WHERE ur.user_id = auth.uid()
    AND ur.company_id = p_company_id
  LIMIT 1;

  IF v_ur.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'is_active', false, 'is_super_admin', false, 'message', 'Akun tidak memiliki akses ke perusahaan ini.');
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = auth.uid();

  v_is_active := v_ur.is_active;
  v_is_legacy := (v_ur.permissions IS NULL OR v_ur.permissions = '{}'::jsonb);

  IF v_is_legacy THEN
    v_eff_perms := v_full_perms;
    v_is_super := v_is_active;
  ELSE
    v_eff_perms := jsonb_build_object(
      'menus', coalesce(v_ur.permissions->'menus', '["dashboard"]'::jsonb),
      'actions', coalesce(v_ur.permissions->'actions', '[]'::jsonb),
      'allowed_location_ids', CASE
        WHEN coalesce(v_ur.permissions->'allowed_location_ids', 'null'::jsonb) = 'null'::jsonb THEN NULL
        WHEN jsonb_typeof(v_ur.permissions->'allowed_location_ids') = 'array' THEN v_ur.permissions->'allowed_location_ids'
        ELSE '[]'::jsonb
      END
    );
    v_is_super := v_is_active AND (coalesce(v_eff_perms->'actions', '[]'::jsonb) ? 'manage_admins');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_ur.id,
    'user_id', v_ur.user_id,
    'email', v_email,
    'role', CASE WHEN v_is_legacy THEN 'super_admin' ELSE coalesce(v_ur.role, 'custom') END,
    'raw_role', v_ur.role,
    'display_name', coalesce(nullif(trim(v_ur.display_name), ''), split_part(coalesce(v_email, ''), '@', 1)),
    'permissions', v_eff_perms,
    'is_active', v_is_active,
    'is_super_admin', v_is_super,
    'is_legacy_full', v_is_legacy
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hr_admin_get_my_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hr_admin_get_my_access(uuid) TO authenticated;

-- 3c. RPC: public.hr_admin_list_users(p_company_id uuid)
--     Daftar admin perusahaan dengan join aman ke auth.users (khusus super admin)
CREATE OR REPLACE FUNCTION public.hr_admin_list_users(p_company_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  IF NOT public.hr_is_company_super_admin(p_company_id) THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses ditolak: hanya Super Admin yang dapat mengelola daftar admin.');
  END IF;

  SELECT coalesce(jsonb_agg(item ORDER BY is_active DESC, created_at ASC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      jsonb_build_object(
        'id', ur.id,
        'user_id', ur.user_id,
        'email', u.email,
        'last_sign_in_at', u.last_sign_in_at,
        'role', ur.role,
        'display_name', ur.display_name,
        'permissions', coalesce(ur.permissions, '{}'::jsonb),
        'is_active', coalesce(ur.is_active, true),
        'is_super_admin', (
          coalesce(ur.is_active, true) = true
          AND (
            ur.permissions IS NULL
            OR ur.permissions = '{}'::jsonb
            OR coalesce(ur.permissions->'actions', '[]'::jsonb) ? 'manage_admins'
          )
        ),
        'created_at', ur.created_at,
        'updated_at', ur.updated_at
      ) AS item,
      coalesce(ur.is_active, true) AS is_active,
      ur.created_at
    FROM public.user_roles ur
    LEFT JOIN auth.users u ON u.id = ur.user_id
    WHERE ur.company_id = p_company_id
  ) t;

  RETURN jsonb_build_object('ok', true, 'users', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.hr_admin_list_users(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hr_admin_list_users(uuid) TO authenticated;

-- 3d. RPC: public.hr_admin_upsert_user_by_email(...)
--     Tambah atau perbarui admin perusahaan berdasarkan email auth.users + audit log otomatis
CREATE OR REPLACE FUNCTION public.hr_admin_upsert_user_by_email(
  p_company_id uuid,
  p_email text,
  p_role text,
  p_display_name text,
  p_permissions jsonb,
  p_is_active boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(trim(coalesce(p_email, '')));
  v_role text := lower(trim(coalesce(p_role, 'custom')));
  v_display text := nullif(trim(coalesce(p_display_name, '')), '');
  v_perms jsonb := coalesce(p_permissions, '{}'::jsonb);
  v_active boolean := coalesce(p_is_active, true);
  v_target_uid uuid;
  v_target_email text;
  v_existing record;
  v_will_be_super boolean := false;
  v_other_supers integer := 0;
  v_role_id uuid;
  v_actor_email text;
  v_actor_name text;
  v_action_label text;
BEGIN
  IF NOT public.hr_is_company_super_admin(p_company_id) THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses ditolak: hanya Super Admin yang dapat menambah atau mengubah admin.');
  END IF;

  IF v_email = '' OR position('@' IN v_email) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Masukkan alamat email yang valid.');
  END IF;

  SELECT u.id, u.email
  INTO v_target_uid, v_target_email
  FROM auth.users u
  WHERE lower(u.email) = v_email
  LIMIT 1;

  IF v_target_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Email belum terdaftar di sistem akun. Minta rekan Anda mendaftar/login akun terlebih dahulu.');
  END IF;

  -- Cegah admin menonaktifkan dirinya sendiri
  IF v_target_uid = auth.uid() AND NOT v_active THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Anda tidak dapat menonaktifkan akun Anda sendiri.');
  END IF;

  SELECT ur.id, ur.role, ur.permissions, coalesce(ur.is_active, true) AS is_active
  INTO v_existing
  FROM public.user_roles ur
  WHERE ur.user_id = v_target_uid
    AND ur.company_id = p_company_id
  LIMIT 1;

  v_will_be_super := v_active AND (
    v_perms = '{}'::jsonb
    OR coalesce(v_perms->'actions', '[]'::jsonb) ? 'manage_admins'
  );

  -- Cegah mencabut izin manage_admins atau menonaktifkan satu-satunya Super Admin aktif
  IF NOT v_will_be_super AND v_existing.id IS NOT NULL THEN
    SELECT count(*)
    INTO v_other_supers
    FROM public.user_roles ur
    WHERE ur.company_id = p_company_id
      AND ur.user_id <> v_target_uid
      AND coalesce(ur.is_active, true) = true
      AND (
        ur.permissions IS NULL
        OR ur.permissions = '{}'::jsonb
        OR coalesce(ur.permissions->'actions', '[]'::jsonb) ? 'manage_admins'
      );

    IF v_other_supers = 0 THEN
      RETURN jsonb_build_object('ok', false, 'message', 'Tidak dapat mencabut izin kelola admin atau menonaktifkan satu-satunya Super Admin aktif di perusahaan ini.');
    END IF;
  END IF;

  INSERT INTO public.user_roles (
    user_id,
    company_id,
    role,
    display_name,
    permissions,
    is_active,
    updated_at
  )
  VALUES (
    v_target_uid,
    p_company_id,
    CASE WHEN v_role = '' THEN 'custom' ELSE v_role END,
    v_display,
    v_perms,
    v_active,
    now()
  )
  ON CONFLICT (user_id, company_id) DO UPDATE
  SET
    role = EXCLUDED.role,
    display_name = EXCLUDED.display_name,
    permissions = EXCLUDED.permissions,
    is_active = EXCLUDED.is_active,
    updated_at = now()
  RETURNING id INTO v_role_id;

  SELECT u.email INTO v_actor_email FROM auth.users u WHERE u.id = auth.uid();
  SELECT coalesce(nullif(trim(ur.display_name), ''), split_part(coalesce(v_actor_email, ''), '@', 1))
  INTO v_actor_name
  FROM public.user_roles ur
  WHERE ur.user_id = auth.uid() AND ur.company_id = p_company_id
  LIMIT 1;

  v_action_label := CASE WHEN v_existing.id IS NULL THEN 'ADD_ADMIN' ELSE 'UPDATE_ADMIN' END;

  INSERT INTO public.hris_audit_logs (
    company_id, actor_user_id, actor_email, actor_name, module, action, target_label, details
  )
  VALUES (
    p_company_id,
    auth.uid(),
    v_actor_email,
    coalesce(v_actor_name, v_actor_email),
    'ADMIN_RBAC',
    v_action_label,
    coalesce(v_display, v_target_email),
    jsonb_build_object(
      'target_email', v_target_email,
      'role', v_role,
      'is_active', v_active,
      'menus', coalesce(v_perms->'menus', '[]'::jsonb),
      'actions', coalesce(v_perms->'actions', '[]'::jsonb),
      'allowed_location_ids', v_perms->'allowed_location_ids'
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_role_id,
    'user_id', v_target_uid,
    'email', v_target_email,
    'message', CASE WHEN v_existing.id IS NULL THEN 'Admin baru berhasil ditambahkan.' ELSE 'Hak akses admin berhasil diperbarui.' END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hr_admin_upsert_user_by_email(uuid, text, text, text, jsonb, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hr_admin_upsert_user_by_email(uuid, text, text, text, jsonb, boolean) TO authenticated;

-- 3e. RPC: public.hr_admin_remove_user(p_company_id uuid, p_user_role_id uuid)
--     Hapus akses admin dari perusahaan + cegah hapus diri sendiri / super admin terakhir + audit log
CREATE OR REPLACE FUNCTION public.hr_admin_remove_user(
  p_company_id uuid,
  p_user_role_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target record;
  v_target_email text;
  v_target_is_super boolean := false;
  v_other_supers integer := 0;
  v_actor_email text;
  v_actor_name text;
BEGIN
  IF NOT public.hr_is_company_super_admin(p_company_id) THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses ditolak: hanya Super Admin yang dapat menghapus admin.');
  END IF;

  SELECT ur.id, ur.user_id, ur.role, ur.display_name, ur.permissions, coalesce(ur.is_active, true) AS is_active
  INTO v_target
  FROM public.user_roles ur
  WHERE ur.id = p_user_role_id
    AND ur.company_id = p_company_id
  LIMIT 1;

  IF v_target.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Data admin tidak ditemukan.');
  END IF;

  IF v_target.user_id = auth.uid() THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Anda tidak dapat menghapus akses akun Anda sendiri.');
  END IF;

  v_target_is_super := v_target.is_active AND (
    v_target.permissions IS NULL
    OR v_target.permissions = '{}'::jsonb
    OR coalesce(v_target.permissions->'actions', '[]'::jsonb) ? 'manage_admins'
  );

  IF v_target_is_super THEN
    SELECT count(*)
    INTO v_other_supers
    FROM public.user_roles ur
    WHERE ur.company_id = p_company_id
      AND ur.id <> p_user_role_id
      AND coalesce(ur.is_active, true) = true
      AND (
        ur.permissions IS NULL
        OR ur.permissions = '{}'::jsonb
        OR coalesce(ur.permissions->'actions', '[]'::jsonb) ? 'manage_admins'
      );

    IF v_other_supers = 0 THEN
      RETURN jsonb_build_object('ok', false, 'message', 'Tidak dapat menghapus satu-satunya Super Admin aktif.');
    END IF;
  END IF;

  SELECT u.email INTO v_target_email FROM auth.users u WHERE u.id = v_target.user_id;

  DELETE FROM public.user_roles
  WHERE id = p_user_role_id
    AND company_id = p_company_id;

  SELECT u.email INTO v_actor_email FROM auth.users u WHERE u.id = auth.uid();
  SELECT coalesce(nullif(trim(ur.display_name), ''), split_part(coalesce(v_actor_email, ''), '@', 1))
  INTO v_actor_name
  FROM public.user_roles ur
  WHERE ur.user_id = auth.uid() AND ur.company_id = p_company_id
  LIMIT 1;

  INSERT INTO public.hris_audit_logs (
    company_id, actor_user_id, actor_email, actor_name, module, action, target_label, details
  )
  VALUES (
    p_company_id,
    auth.uid(),
    v_actor_email,
    coalesce(v_actor_name, v_actor_email),
    'ADMIN_RBAC',
    'REMOVE_ADMIN',
    coalesce(nullif(trim(v_target.display_name), ''), v_target_email, p_user_role_id::text),
    jsonb_build_object(
      'target_email', v_target_email,
      'removed_role', v_target.role
    )
  );

  RETURN jsonb_build_object('ok', true, 'message', 'Akses admin berhasil dihapus dari perusahaan.');
END;
$$;

REVOKE ALL ON FUNCTION public.hr_admin_remove_user(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hr_admin_remove_user(uuid, uuid) TO authenticated;
