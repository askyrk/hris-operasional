-- Batch 1B, setelah Batch 1A. core_rpcs_snapshot_20261229 hanya sebagai referensi.
-- Jalankan utuh sebagai pemilik skema. Pastikan setiap tenant memiliki owner/super_admin
-- terverifikasi. Peran admin biasa yang belum dikonfigurasi tidak memperoleh akses otomatis.
BEGIN;

-- Hanya pemilik dan super_admin aktif dengan akun Auth yang ada yang dimigrasikan.
-- Tidak ada fallback saat runtime, termasuk untuk akun baru.
CREATE OR REPLACE FUNCTION public.hr_permissions(p jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT jsonb_build_object(
    'menus', CASE WHEN jsonb_typeof(p->'menus')='array' THEN p->'menus' ELSE '[]'::jsonb END,
    'actions', CASE WHEN jsonb_typeof(p->'actions')='array' THEN p->'actions' ELSE '[]'::jsonb END,
    'allowed_location_ids', CASE WHEN jsonb_typeof(p->'allowed_location_ids') IN ('array','null')
      THEN p->'allowed_location_ids' ELSE '[]'::jsonb END);
$$;

ALTER TABLE public.user_roles ALTER COLUMN permissions SET DEFAULT
  '{"menus":[],"actions":[],"allowed_location_ids":[]}'::jsonb;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.user_roles FROM PUBLIC, anon, authenticated;
UPDATE public.user_roles r SET permissions =
  '{"menus":["dashboard","presensi","pengajuan","bpjs","evaluasi","karyawan","lokasi","pengaturan"],
    "actions":["finalize_eval","deactivate_emp","export_sensitive","manage_admins"],"allowed_location_ids":null}'
WHERE to_regprocedure('public.hr_explicit_super(text,jsonb)') IS NULL
  AND r.is_active IS TRUE AND lower(r.role) IN ('super_admin','owner')
  AND r.company_id IS NOT NULL AND coalesce(r.permissions,'{}')='{}'
  AND EXISTS (SELECT FROM auth.users u WHERE u.id=r.user_id);
CREATE OR REPLACE FUNCTION public.hr_explicit_super(p_role text, p jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT coalesce(lower(p_role) IN ('owner','super_admin','admin')
    AND p @> '{"menus":["pengaturan"],"actions":["manage_admins"],"allowed_location_ids":null}',false);
$$;

-- Jangan mengunci tenant lama yang hanya punya admin implisit. Hentikan seluruh
-- transaksi sampai operator menetapkan pemilik yang sah dengan izin eksplisit.
DO $$
DECLARE missing uuid;
BEGIN
  SELECT r.company_id INTO missing FROM public.user_roles r JOIN auth.users u ON u.id=r.user_id
    JOIN public.companies c ON c.id=r.company_id
    WHERE r.is_active AND c.status='ACTIVE'
      AND (coalesce(r.permissions,'{}')='{}' OR r.permissions->'actions' ? 'manage_admins')
    GROUP BY r.company_id HAVING NOT bool_or(public.hr_explicit_super(r.role,r.permissions))
    LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Perusahaan % memerlukan Super Admin aktif dengan menu pengaturan, manage_admins dan seluruh lokasi.', missing;
  END IF;
END;
$$;
UPDATE public.user_roles SET permissions = public.hr_permissions(permissions)
WHERE company_id IS NOT NULL AND (permissions IS NULL OR permissions='{}');

CREATE OR REPLACE FUNCTION public.hr_is_company_super_admin(p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT FROM public.user_roles r WHERE r.user_id=auth.uid()
    AND r.company_id=p_company_id AND r.is_active AND public.hr_explicit_super(r.role,r.permissions));
$$;

CREATE OR REPLACE FUNCTION public.hr_admin_get_my_access(p_company_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT jsonb_build_object(
    'ok',true,'id',r.id,'company_id',r.company_id,'user_id',r.user_id,'email',u.email,
    'role',r.role,'raw_role',r.role,'display_name',coalesce(nullif(trim(r.display_name),''),split_part(u.email,'@',1)),
    'permissions',public.hr_permissions(r.permissions),'is_active',true,
    'is_super_admin',public.hr_explicit_super(r.role,r.permissions),'is_legacy_full',false)
    FROM public.user_roles r JOIN auth.users u ON u.id=r.user_id
    WHERE r.user_id=auth.uid() AND r.company_id=p_company_id AND r.is_active),
    '{"ok":false,"is_active":false,"is_super_admin":false,"message":"Akses ditolak."}'::jsonb);
$$;

-- Jangan izinkan pengelola terbatas mengedit akun yang sudah lebih tinggi.
CREATE OR REPLACE FUNCTION public.hr_can_delegate(actor jsonb, target_role text, target jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT coalesce(actor @> '{"ok":true,"is_active":true,"permissions":{"menus":["pengaturan"],"actions":["manage_admins"]}}'
    AND actor#>'{permissions,allowed_location_ids}' <> '[]'::jsonb
    AND (actor->>'is_super_admin'='true' OR target_role IN ('custom',lower(actor->>'role')))
    AND (actor#>'{permissions,menus}') @> (target->'menus')
    AND (actor#>'{permissions,actions}') @> (target->'actions')
    AND (actor#>'{permissions,allowed_location_ids}'='null'::jsonb OR
         actor#>'{permissions,allowed_location_ids}' @> (target->'allowed_location_ids')),false);
$$;

CREATE OR REPLACE FUNCTION public.hr_admin_list_users(p_company_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a jsonb := public.hr_admin_get_my_access(p_company_id);
BEGIN
  IF NOT public.hr_can_delegate(a,'custom',public.hr_permissions(NULL)) THEN
    RETURN jsonb_build_object('ok',false,'message','Akses ditolak.');
  END IF;
  RETURN jsonb_build_object('ok',true,'users',coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',r.id,'user_id',r.user_id,'email',u.email,
      'last_sign_in_at',u.last_sign_in_at,'display_name',r.display_name,'role',r.role,
      'is_active',r.is_active,'created_at',r.created_at,'updated_at',r.updated_at,
      'permissions',public.hr_permissions(r.permissions),
      'is_super_admin',r.is_active AND public.hr_explicit_super(r.role,r.permissions))
      ORDER BY r.is_active DESC,r.created_at)
    FROM public.user_roles r LEFT JOIN auth.users u ON u.id=r.user_id
    WHERE r.company_id=p_company_id AND public.hr_can_delegate(a,r.role,public.hr_permissions(r.permissions))
  ),'[]'::jsonb));
END;
$$;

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
  actor jsonb;
BEGIN
  -- Satu antrean mutasi per perusahaan. Baca ulang izin setelah mendapat kunci.
  PERFORM 1 FROM public.companies WHERE id=p_company_id AND EXISTS (
    SELECT FROM public.user_roles WHERE user_id=auth.uid() AND company_id=p_company_id AND is_active
  ) FOR UPDATE;
  actor := public.hr_admin_get_my_access(p_company_id);
  IF NOT public.hr_can_delegate(actor,'custom',public.hr_permissions(NULL)) THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses ditolak: tidak diizinkan untuk menambah atau mengubah admin.');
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

  IF v_role NOT IN ('super_admin','hr_ops','bpjs_admin','pic_wilayah','custom')
    OR v_perms IS DISTINCT FROM public.hr_permissions(v_perms)
    OR NOT public.hr_can_delegate(actor,v_role,v_perms)
    OR (v_existing.id IS NOT NULL AND NOT public.hr_can_delegate(actor,v_existing.role,public.hr_permissions(v_existing.permissions)))
    OR (v_role='super_admin' AND NOT public.hr_explicit_super(v_role,v_perms)) THEN
    RETURN jsonb_build_object('ok',false,'message','Peran, izin atau cakupan tidak sesuai kewenangan.');
  END IF;
  IF EXISTS (SELECT FROM jsonb_array_elements_text(v_perms->'menus') m
       WHERE m IS NULL OR m NOT IN ('dashboard','presensi','pengajuan','bpjs','evaluasi','karyawan','lokasi','pengaturan'))
    OR EXISTS (SELECT FROM jsonb_array_elements_text(v_perms->'actions') x
       WHERE x IS NULL OR x NOT IN ('manage_admins','export_sensitive','finalize_eval','deactivate_emp'))
    OR EXISTS (SELECT FROM jsonb_array_elements_text(nullif(v_perms->'allowed_location_ids','null')) loc
       WHERE NOT EXISTS (SELECT FROM public.hris_locations l WHERE l.company_id=p_company_id AND l.id::text=loc)) THEN
    RETURN jsonb_build_object('ok',false,'message','Menu, aksi atau lokasi tidak valid.');
  END IF;
  v_will_be_super := v_active AND public.hr_explicit_super(v_role,v_perms);

  -- Cegah mencabut izin manage_admins atau menonaktifkan satu-satunya Super Admin aktif
  IF NOT v_will_be_super AND v_existing.id IS NOT NULL AND v_existing.is_active
     AND public.hr_explicit_super(v_existing.role,v_existing.permissions) THEN
    SELECT count(*)
    INTO v_other_supers
    FROM public.user_roles ur
    WHERE ur.company_id = p_company_id
      AND ur.user_id <> v_target_uid
      AND ur.is_active IS TRUE AND public.hr_explicit_super(ur.role,ur.permissions)
      AND EXISTS (SELECT FROM auth.users u WHERE u.id=ur.user_id);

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
  actor jsonb;
BEGIN
  -- Satu antrean mutasi per perusahaan. Baca ulang izin setelah mendapat kunci.
  PERFORM 1 FROM public.companies WHERE id=p_company_id AND EXISTS (
    SELECT FROM public.user_roles WHERE user_id=auth.uid() AND company_id=p_company_id AND is_active
  ) FOR UPDATE;
  actor := public.hr_admin_get_my_access(p_company_id);
  IF NOT public.hr_can_delegate(actor,'custom',public.hr_permissions(NULL)) THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses ditolak: tidak diizinkan untuk menghapus admin.');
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

  IF NOT public.hr_can_delegate(actor,v_target.role,public.hr_permissions(v_target.permissions)) THEN
    RETURN jsonb_build_object('ok',false,'message','Tidak dapat menghapus admin di luar kewenangan.');
  END IF;
  v_target_is_super := v_target.is_active AND public.hr_explicit_super(v_target.role,v_target.permissions);

  IF v_target_is_super THEN
    SELECT count(*)
    INTO v_other_supers
    FROM public.user_roles ur
    WHERE ur.company_id = p_company_id
      AND ur.id <> p_user_role_id
      AND ur.is_active IS TRUE AND public.hr_explicit_super(ur.role,ur.permissions)
      AND EXISTS (SELECT FROM auth.users u WHERE u.id=ur.user_id);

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

CREATE OR REPLACE FUNCTION public.os_monitor_can_manage_korlap(p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.company_id = p_company_id AND ur.is_active
      AND ((
        ur.permissions @> '{"menus":["presensi"],"actions":["export_sensitive"]}'::jsonb
        AND (ur.permissions->'allowed_location_ids') = 'null'::jsonb
      ))
  );
$$;

DROP POLICY IF EXISTS os_monitoring_links_scoped ON public.os_monitoring_links;

-- FOR ALL memakai USING juga untuk WITH CHECK, termasuk lokasi baru pada UPDATE.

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
          (
            ur.permissions @> '{"menus":["presensi"],"actions":["export_sensitive"]}'::jsonb
            AND (
              (ur.permissions->'allowed_location_ids') = 'null'::jsonb
              OR (ur.permissions->'allowed_location_ids') @> to_jsonb(os_monitoring_links.location_ids)
            )
          )
        )
    )
  );


-- Periksa cakupan dari baris server. NULL berarti semua, [] selalu ditolak.
CREATE OR REPLACE FUNCTION public.hr_scope_ok(p_company uuid, p_menu text, p_location uuid,
  p_action text DEFAULT NULL, p_global boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT FROM public.user_roles r
    WHERE r.company_id=p_company AND r.user_id=auth.uid() AND r.is_active
      AND lower(r.role) IN ('owner','super_admin','admin','hr','hr_ops','bpjs_admin','pic_wilayah','custom')
      AND r.permissions->'menus' @> jsonb_build_array(p_menu)
      AND (p_action IS NULL OR r.permissions->'actions' @> jsonb_build_array(p_action))
      AND (r.permissions->'allowed_location_ids'='null'::jsonb OR
        (jsonb_typeof(r.permissions->'allowed_location_ids')='array' AND
          CASE WHEN p_global THEN r.permissions->'allowed_location_ids'<>'[]'::jsonb
          ELSE r.permissions->'allowed_location_ids' ? p_location::text END))
      AND (p_location IS NULL OR EXISTS (SELECT FROM public.hris_locations l
           WHERE l.id=p_location AND l.company_id=p_company)));
$$;

CREATE OR REPLACE FUNCTION public.os_user_has_company_access(p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT FROM public.user_roles r WHERE r.company_id=p_company_id
    AND r.user_id=auth.uid() AND r.is_active AND r.permissions->'menus' ?| ARRAY[
      'dashboard','presensi','pengajuan','bpjs','evaluasi','karyawan','lokasi','pengaturan']
    AND public.hr_permissions(r.permissions)->'allowed_location_ids'<>'[]'::jsonb);
$$;

-- Hanya RPC keputusan yang dapat membuat entri persetujuan atau penolakan.
DROP POLICY IF EXISTS hris_audit_logs_insert ON public.hris_audit_logs;
CREATE POLICY hris_audit_logs_insert ON public.hris_audit_logs FOR INSERT TO authenticated
  WITH CHECK (public.os_user_has_company_access(company_id) AND actor_user_id=auth.uid()
    AND action NOT IN ('APPROVE_REQUEST','REJECT_REQUEST'));

CREATE OR REPLACE FUNCTION public.hr_eval_targets(c uuid, ids uuid[], writing boolean, act text DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN coalesce(cardinality(ids),0)=0 THEN public.hr_scope_ok(c,'evaluasi',NULL,act,NOT writing)
    WHEN writing THEN NOT EXISTS (SELECT FROM unnest(ids) l WHERE l IS NULL OR NOT public.hr_scope_ok(c,'evaluasi',l,act))
    ELSE EXISTS (SELECT FROM unnest(ids) l WHERE public.hr_scope_ok(c,'evaluasi',l,act)) END;
$$;

CREATE OR REPLACE FUNCTION public.hr_eval_employee(c uuid, emp uuid, period uuid DEFAULT NULL,
  act text DEFAULT NULL, loc uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT FROM public.hris_employees e WHERE e.id=emp AND e.company_id=c
    AND public.hr_scope_ok(c,'evaluasi',e.location_id,act)
    AND (loc IS NULL OR public.hr_scope_ok(c,'evaluasi',loc,act))
    AND (period IS NULL OR EXISTS (SELECT FROM public.os_eval_periods p WHERE p.id=period
      AND p.company_id=c AND public.os_period_includes_location(p.target_location_ids,coalesce(loc,e.location_id)))));
$$;

CREATE OR REPLACE FUNCTION public.hr_eval_link_scope(c uuid, ids uuid[], employees uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT cardinality(ids)>0 AND public.hr_eval_targets(c,ids,true,'export_sensitive')
    AND NOT EXISTS (SELECT FROM unnest(employees) uid WHERE NOT EXISTS (
      SELECT FROM public.hris_employees e WHERE e.id=uid AND e.company_id=c AND e.location_id=ANY(ids)));
$$;

-- Kunci bersama pada periode mencegah penulisan yang berjalan bersamaan dengan finalisasi.
-- Berlaku juga untuk jalur SECURITY DEFINER anggota/Korlap/pejabat.
CREATE OR REPLACE FUNCTION public.hr_guard_final_period()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE row_data record; period_status text;
BEGIN
  IF TG_TABLE_NAME='os_eval_periods' THEN
    IF TG_OP <> 'INSERT' AND OLD.status='finalized' THEN
      RAISE EXCEPTION 'Periode sudah final.' USING ERRCODE='42501';
    END IF;
    IF TG_OP='INSERT' AND NEW.status IS DISTINCT FROM 'open' THEN
      RAISE EXCEPTION 'Periode baru harus terbuka.' USING ERRCODE='42501';
    END IF;
    IF TG_OP='UPDATE' AND (NEW.id,NEW.company_id) IS DISTINCT FROM (OLD.id,OLD.company_id) THEN
      RAISE EXCEPTION 'Identitas periode tidak dapat diubah.' USING ERRCODE='42501';
    END IF;
  ELSE
    IF TG_OP='UPDATE' AND (NEW.company_id,NEW.period_id) IS DISTINCT FROM (OLD.company_id,OLD.period_id) THEN
      RAISE EXCEPTION 'Data tidak dapat dipindahkan antarperiode.' USING ERRCODE='42501';
    END IF;
    IF TG_OP='DELETE' THEN row_data:=OLD; ELSE row_data:=NEW; END IF;
    SELECT status INTO period_status FROM public.os_eval_periods
      WHERE id=row_data.period_id AND company_id=row_data.company_id FOR SHARE;
    IF period_status IS DISTINCT FROM 'open' AND NOT (TG_OP='DELETE' AND pg_trigger_depth()>1 AND NOT FOUND) THEN
      RAISE EXCEPTION 'Periode tidak terbuka.' USING ERRCODE='42501';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['os_eval_periods','os_eval_tokens','os_evaluations','os_eval_snapshots','os_eval_adjustments'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS guard_final_period ON public.%I',t);
    EXECUTE format('CREATE TRIGGER guard_final_period BEFORE INSERT OR UPDATE OR DELETE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION public.hr_guard_final_period()',t);
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.os_seed_default_criteria(uuid), public.os_get_effective_criteria(uuid,uuid,text)
  FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION public.os_hr_ensure_default_criteria(p_company_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.hr_scope_ok(p_company_id,'evaluasi',NULL,NULL,true) THEN
    RETURN jsonb_build_object('ok',false,'message','Akses ditolak.');
  END IF;
  IF public.hr_scope_ok(p_company_id,'evaluasi',NULL,'finalize_eval') THEN
    PERFORM public.os_seed_default_criteria(p_company_id);
  END IF;
  RETURN jsonb_build_object('ok',true);
END;
$$;
-- Pada UPDATE, PostgreSQL juga menerapkan USING pada baris baru jika WITH CHECK
-- tidak disebutkan. Baris asal dan tujuan wajib memenuhi batas yang sama.
ALTER TABLE public.os_eval_periods ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_eval_periods FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS os_eval_periods_tenant_all ON public.os_eval_periods;
DROP POLICY IF EXISTS hr_read ON public.os_eval_periods;
DROP POLICY IF EXISTS hr_add ON public.os_eval_periods;
DROP POLICY IF EXISTS hr_edit ON public.os_eval_periods;
DROP POLICY IF EXISTS hr_remove ON public.os_eval_periods;
CREATE POLICY hr_read ON public.os_eval_periods FOR SELECT TO authenticated USING (public.hr_eval_targets(company_id,target_location_ids,false));
CREATE POLICY hr_add ON public.os_eval_periods FOR INSERT TO authenticated WITH CHECK (public.hr_eval_targets(company_id,target_location_ids,true,'finalize_eval'));
CREATE POLICY hr_edit ON public.os_eval_periods FOR UPDATE TO authenticated USING (public.hr_eval_targets(company_id,target_location_ids,true,'finalize_eval'));
CREATE POLICY hr_remove ON public.os_eval_periods FOR DELETE TO authenticated USING (public.hr_eval_targets(company_id,target_location_ids,true,'finalize_eval'));

ALTER TABLE public.os_eval_criteria ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_eval_criteria FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS os_eval_criteria_tenant_all ON public.os_eval_criteria;
DROP POLICY IF EXISTS hr_read ON public.os_eval_criteria;
DROP POLICY IF EXISTS hr_add ON public.os_eval_criteria;
DROP POLICY IF EXISTS hr_edit ON public.os_eval_criteria;
DROP POLICY IF EXISTS hr_remove ON public.os_eval_criteria;
CREATE POLICY hr_read ON public.os_eval_criteria FOR SELECT TO authenticated USING (public.hr_scope_ok(company_id,'evaluasi',NULL,NULL,true));
CREATE POLICY hr_add ON public.os_eval_criteria FOR INSERT TO authenticated WITH CHECK (public.hr_scope_ok(company_id,'evaluasi',NULL,'finalize_eval'));
CREATE POLICY hr_edit ON public.os_eval_criteria FOR UPDATE TO authenticated USING (public.hr_scope_ok(company_id,'evaluasi',NULL,'finalize_eval'));
CREATE POLICY hr_remove ON public.os_eval_criteria FOR DELETE TO authenticated USING (public.hr_scope_ok(company_id,'evaluasi',NULL,'finalize_eval'));

ALTER TABLE public.os_eval_tokens ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_eval_tokens FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS os_eval_tokens_tenant_all ON public.os_eval_tokens;
DROP POLICY IF EXISTS hr_read ON public.os_eval_tokens;
DROP POLICY IF EXISTS hr_add ON public.os_eval_tokens;
DROP POLICY IF EXISTS hr_edit ON public.os_eval_tokens;
DROP POLICY IF EXISTS hr_remove ON public.os_eval_tokens;
CREATE POLICY hr_read ON public.os_eval_tokens FOR SELECT TO authenticated USING (public.hr_scope_ok(company_id,'evaluasi',location_id,'export_sensitive') AND EXISTS (SELECT FROM public.os_eval_periods p WHERE p.id=os_eval_tokens.period_id AND p.company_id=os_eval_tokens.company_id AND public.os_period_includes_location(p.target_location_ids,os_eval_tokens.location_id)));
CREATE POLICY hr_add ON public.os_eval_tokens FOR INSERT TO authenticated WITH CHECK (public.hr_scope_ok(company_id,'evaluasi',location_id,'export_sensitive') AND EXISTS (SELECT FROM public.os_eval_periods p WHERE p.id=os_eval_tokens.period_id AND p.company_id=os_eval_tokens.company_id AND public.os_period_includes_location(p.target_location_ids,os_eval_tokens.location_id)));
CREATE POLICY hr_edit ON public.os_eval_tokens FOR UPDATE TO authenticated USING (public.hr_scope_ok(company_id,'evaluasi',location_id,'export_sensitive') AND EXISTS (SELECT FROM public.os_eval_periods p WHERE p.id=os_eval_tokens.period_id AND p.company_id=os_eval_tokens.company_id AND public.os_period_includes_location(p.target_location_ids,os_eval_tokens.location_id)));
CREATE POLICY hr_remove ON public.os_eval_tokens FOR DELETE TO authenticated USING (public.hr_scope_ok(company_id,'evaluasi',location_id,'export_sensitive') AND EXISTS (SELECT FROM public.os_eval_periods p WHERE p.id=os_eval_tokens.period_id AND p.company_id=os_eval_tokens.company_id AND public.os_period_includes_location(p.target_location_ids,os_eval_tokens.location_id)));

ALTER TABLE public.os_evaluations ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_evaluations FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS os_evaluations_tenant_all ON public.os_evaluations;
DROP POLICY IF EXISTS hr_read ON public.os_evaluations;
DROP POLICY IF EXISTS hr_add ON public.os_evaluations;
DROP POLICY IF EXISTS hr_edit ON public.os_evaluations;
DROP POLICY IF EXISTS hr_remove ON public.os_evaluations;
CREATE POLICY hr_read ON public.os_evaluations FOR SELECT TO authenticated USING (public.hr_eval_employee(company_id,employee_id,period_id) AND (evaluator_employee_id IS NULL OR public.hr_eval_employee(company_id,evaluator_employee_id)) AND (token_id IS NULL OR EXISTS (SELECT FROM public.os_eval_tokens t WHERE t.company_id=os_evaluations.company_id AND t.period_id=os_evaluations.period_id AND t.id=os_evaluations.token_id)));
CREATE POLICY hr_add ON public.os_evaluations FOR INSERT TO authenticated WITH CHECK (public.hr_eval_employee(company_id,employee_id,period_id,'finalize_eval') AND (evaluator_employee_id IS NULL OR public.hr_eval_employee(company_id,evaluator_employee_id)) AND (token_id IS NULL OR EXISTS (SELECT FROM public.os_eval_tokens t WHERE t.company_id=os_evaluations.company_id AND t.period_id=os_evaluations.period_id AND t.id=os_evaluations.token_id)));
CREATE POLICY hr_edit ON public.os_evaluations FOR UPDATE TO authenticated USING (public.hr_eval_employee(company_id,employee_id,period_id,'finalize_eval') AND (evaluator_employee_id IS NULL OR public.hr_eval_employee(company_id,evaluator_employee_id)) AND (token_id IS NULL OR EXISTS (SELECT FROM public.os_eval_tokens t WHERE t.company_id=os_evaluations.company_id AND t.period_id=os_evaluations.period_id AND t.id=os_evaluations.token_id)));
CREATE POLICY hr_remove ON public.os_evaluations FOR DELETE TO authenticated USING (public.hr_eval_employee(company_id,employee_id,period_id,'finalize_eval') AND (evaluator_employee_id IS NULL OR public.hr_eval_employee(company_id,evaluator_employee_id)) AND (token_id IS NULL OR EXISTS (SELECT FROM public.os_eval_tokens t WHERE t.company_id=os_evaluations.company_id AND t.period_id=os_evaluations.period_id AND t.id=os_evaluations.token_id)));

ALTER TABLE public.os_eval_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_eval_snapshots FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS os_eval_snapshots_tenant_all ON public.os_eval_snapshots;
DROP POLICY IF EXISTS hr_read ON public.os_eval_snapshots;
DROP POLICY IF EXISTS hr_add ON public.os_eval_snapshots;
DROP POLICY IF EXISTS hr_edit ON public.os_eval_snapshots;
DROP POLICY IF EXISTS hr_remove ON public.os_eval_snapshots;
CREATE POLICY hr_read ON public.os_eval_snapshots FOR SELECT TO authenticated USING (public.hr_eval_employee(company_id,employee_id,period_id,NULL,location_id));
CREATE POLICY hr_add ON public.os_eval_snapshots FOR INSERT TO authenticated WITH CHECK (public.hr_eval_employee(company_id,employee_id,period_id,'finalize_eval',location_id));
CREATE POLICY hr_edit ON public.os_eval_snapshots FOR UPDATE TO authenticated USING (public.hr_eval_employee(company_id,employee_id,period_id,'finalize_eval',location_id));
CREATE POLICY hr_remove ON public.os_eval_snapshots FOR DELETE TO authenticated USING (public.hr_eval_employee(company_id,employee_id,period_id,'finalize_eval',location_id));

ALTER TABLE public.os_eval_adjustments ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_eval_adjustments FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS os_eval_adjustments_tenant_all ON public.os_eval_adjustments;
DROP POLICY IF EXISTS hr_read ON public.os_eval_adjustments;
DROP POLICY IF EXISTS hr_add ON public.os_eval_adjustments;
DROP POLICY IF EXISTS hr_edit ON public.os_eval_adjustments;
DROP POLICY IF EXISTS hr_remove ON public.os_eval_adjustments;
CREATE POLICY hr_read ON public.os_eval_adjustments FOR SELECT TO authenticated USING (public.hr_eval_employee(company_id,employee_id,period_id));
CREATE POLICY hr_add ON public.os_eval_adjustments FOR INSERT TO authenticated WITH CHECK (public.hr_eval_employee(company_id,employee_id,period_id,'finalize_eval'));
CREATE POLICY hr_edit ON public.os_eval_adjustments FOR UPDATE TO authenticated USING (public.hr_eval_employee(company_id,employee_id,period_id,'finalize_eval'));
CREATE POLICY hr_remove ON public.os_eval_adjustments FOR DELETE TO authenticated USING (public.hr_eval_employee(company_id,employee_id,period_id,'finalize_eval'));

ALTER TABLE public.os_korlap_members ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_korlap_members FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS os_korlap_members_tenant_all ON public.os_korlap_members;
DROP POLICY IF EXISTS hr_read ON public.os_korlap_members;
DROP POLICY IF EXISTS hr_add ON public.os_korlap_members;
DROP POLICY IF EXISTS hr_edit ON public.os_korlap_members;
DROP POLICY IF EXISTS hr_remove ON public.os_korlap_members;
CREATE POLICY hr_read ON public.os_korlap_members FOR SELECT TO authenticated USING (public.hr_eval_employee(company_id,korlap_id) AND public.hr_eval_employee(company_id,member_id));
CREATE POLICY hr_add ON public.os_korlap_members FOR INSERT TO authenticated WITH CHECK (public.hr_eval_employee(company_id,korlap_id) AND public.hr_eval_employee(company_id,member_id));
CREATE POLICY hr_edit ON public.os_korlap_members FOR UPDATE TO authenticated USING (public.hr_eval_employee(company_id,korlap_id) AND public.hr_eval_employee(company_id,member_id));
CREATE POLICY hr_remove ON public.os_korlap_members FOR DELETE TO authenticated USING (public.hr_eval_employee(company_id,korlap_id) AND public.hr_eval_employee(company_id,member_id));

ALTER TABLE public.os_incidents ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_incidents FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS os_incidents_tenant_all ON public.os_incidents;
DROP POLICY IF EXISTS hr_read ON public.os_incidents;
DROP POLICY IF EXISTS hr_add ON public.os_incidents;
DROP POLICY IF EXISTS hr_edit ON public.os_incidents;
DROP POLICY IF EXISTS hr_remove ON public.os_incidents;
CREATE POLICY hr_read ON public.os_incidents FOR SELECT TO authenticated USING (public.hr_eval_employee(company_id,employee_id,NULL,NULL,location_id));
CREATE POLICY hr_add ON public.os_incidents FOR INSERT TO authenticated WITH CHECK (public.hr_eval_employee(company_id,employee_id,NULL,NULL,location_id));
CREATE POLICY hr_edit ON public.os_incidents FOR UPDATE TO authenticated USING (public.hr_eval_employee(company_id,employee_id,NULL,NULL,location_id));
CREATE POLICY hr_remove ON public.os_incidents FOR DELETE TO authenticated USING (public.hr_eval_employee(company_id,employee_id,NULL,NULL,location_id));

ALTER TABLE public.os_public_feedback ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_public_feedback FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS os_public_feedback_tenant_all ON public.os_public_feedback;
DROP POLICY IF EXISTS hr_read ON public.os_public_feedback;
DROP POLICY IF EXISTS hr_add ON public.os_public_feedback;
DROP POLICY IF EXISTS hr_edit ON public.os_public_feedback;
DROP POLICY IF EXISTS hr_remove ON public.os_public_feedback;
CREATE POLICY hr_read ON public.os_public_feedback FOR SELECT TO authenticated USING (public.hr_scope_ok(company_id,'evaluasi',location_id) AND (linked_incident_id IS NULL OR EXISTS (SELECT FROM public.os_incidents i WHERE i.company_id=os_public_feedback.company_id AND i.id=linked_incident_id AND i.location_id=os_public_feedback.location_id)));
CREATE POLICY hr_add ON public.os_public_feedback FOR INSERT TO authenticated WITH CHECK (public.hr_scope_ok(company_id,'evaluasi',location_id) AND (linked_incident_id IS NULL OR EXISTS (SELECT FROM public.os_incidents i WHERE i.company_id=os_public_feedback.company_id AND i.id=linked_incident_id AND i.location_id=os_public_feedback.location_id)));
CREATE POLICY hr_edit ON public.os_public_feedback FOR UPDATE TO authenticated USING (public.hr_scope_ok(company_id,'evaluasi',location_id) AND (linked_incident_id IS NULL OR EXISTS (SELECT FROM public.os_incidents i WHERE i.company_id=os_public_feedback.company_id AND i.id=linked_incident_id AND i.location_id=os_public_feedback.location_id)));
CREATE POLICY hr_remove ON public.os_public_feedback FOR DELETE TO authenticated USING (public.hr_scope_ok(company_id,'evaluasi',location_id) AND (linked_incident_id IS NULL OR EXISTS (SELECT FROM public.os_incidents i WHERE i.company_id=os_public_feedback.company_id AND i.id=linked_incident_id AND i.location_id=os_public_feedback.location_id)));

ALTER TABLE public.os_quick_eval_links ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_quick_eval_links FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS quick_links_admin ON public.os_quick_eval_links;
DROP POLICY IF EXISTS hr_read ON public.os_quick_eval_links;
DROP POLICY IF EXISTS hr_add ON public.os_quick_eval_links;
DROP POLICY IF EXISTS hr_edit ON public.os_quick_eval_links;
DROP POLICY IF EXISTS hr_remove ON public.os_quick_eval_links;
CREATE POLICY hr_read ON public.os_quick_eval_links FOR SELECT TO authenticated USING (public.hr_eval_link_scope(company_id,location_ids,employee_ids));
CREATE POLICY hr_add ON public.os_quick_eval_links FOR INSERT TO authenticated WITH CHECK (public.hr_eval_link_scope(company_id,location_ids,employee_ids));
CREATE POLICY hr_edit ON public.os_quick_eval_links FOR UPDATE TO authenticated USING (public.hr_eval_link_scope(company_id,location_ids,employee_ids));
CREATE POLICY hr_remove ON public.os_quick_eval_links FOR DELETE TO authenticated USING (public.hr_eval_link_scope(company_id,location_ids,employee_ids));

ALTER TABLE public.os_quick_eval_entries ENABLE ROW LEVEL SECURITY;
REVOKE TRUNCATE ON public.os_quick_eval_entries FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS quick_entries_admin ON public.os_quick_eval_entries;
DROP POLICY IF EXISTS hr_read ON public.os_quick_eval_entries;
DROP POLICY IF EXISTS hr_add ON public.os_quick_eval_entries;
DROP POLICY IF EXISTS hr_edit ON public.os_quick_eval_entries;
DROP POLICY IF EXISTS hr_remove ON public.os_quick_eval_entries;
CREATE POLICY hr_read ON public.os_quick_eval_entries FOR SELECT TO authenticated USING (EXISTS (SELECT FROM public.os_quick_eval_links q JOIN public.hris_employees e ON e.company_id=q.company_id AND e.location_id=ANY(q.location_ids)
    WHERE q.id=os_quick_eval_entries.link_id AND q.company_id=os_quick_eval_entries.company_id
      AND os_quick_eval_entries.location_id=ANY(q.location_ids) AND e.id=os_quick_eval_entries.employee_id
      AND (coalesce(cardinality(q.employee_ids),0)=0 OR e.id=ANY(q.employee_ids))));
CREATE POLICY hr_add ON public.os_quick_eval_entries FOR INSERT TO authenticated WITH CHECK (EXISTS (SELECT FROM public.os_quick_eval_links q JOIN public.hris_employees e ON e.company_id=q.company_id AND e.location_id=ANY(q.location_ids)
    WHERE q.id=os_quick_eval_entries.link_id AND q.company_id=os_quick_eval_entries.company_id
      AND os_quick_eval_entries.location_id=ANY(q.location_ids) AND e.id=os_quick_eval_entries.employee_id
      AND (coalesce(cardinality(q.employee_ids),0)=0 OR e.id=ANY(q.employee_ids))));
CREATE POLICY hr_edit ON public.os_quick_eval_entries FOR UPDATE TO authenticated USING (EXISTS (SELECT FROM public.os_quick_eval_links q JOIN public.hris_employees e ON e.company_id=q.company_id AND e.location_id=ANY(q.location_ids)
    WHERE q.id=os_quick_eval_entries.link_id AND q.company_id=os_quick_eval_entries.company_id
      AND os_quick_eval_entries.location_id=ANY(q.location_ids) AND e.id=os_quick_eval_entries.employee_id
      AND (coalesce(cardinality(q.employee_ids),0)=0 OR e.id=ANY(q.employee_ids))));
CREATE POLICY hr_remove ON public.os_quick_eval_entries FOR DELETE TO authenticated USING (EXISTS (SELECT FROM public.os_quick_eval_links q JOIN public.hris_employees e ON e.company_id=q.company_id AND e.location_id=ANY(q.location_ids)
    WHERE q.id=os_quick_eval_entries.link_id AND q.company_id=os_quick_eval_entries.company_id
      AND os_quick_eval_entries.location_id=ANY(q.location_ids) AND e.id=os_quick_eval_entries.employee_id
      AND (coalesce(cardinality(q.employee_ids),0)=0 OR e.id=ANY(q.employee_ids))));
GRANT EXECUTE ON FUNCTION public.os_period_includes_location(uuid[],uuid) TO authenticated;
REVOKE UPDATE ON public.hris_requests FROM PUBLIC, anon, authenticated;

-- Rahasia dan URL tujuan berpasangan hanya dapat dikelola oleh operator server.
-- Perubahan provider dari UI tidak boleh mengalihkan rahasia ke skrip lain.
CREATE TABLE IF NOT EXISTS public.hris_drive_private (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  webhook text NOT NULL, secret text NOT NULL
);
ALTER TABLE public.hris_drive_private ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hris_drive_private FROM PUBLIC, anon, authenticated;
INSERT INTO public.hris_drive_private(company_id,webhook,secret)
  SELECT id,coalesce(integrations->>'people_drive_webhook',''),coalesce(integrations->>'people_drive_secret','')
  FROM public.companies WHERE integrations ?| ARRAY['people_drive_webhook','people_drive_secret']
  ON CONFLICT (company_id) DO NOTHING;
UPDATE public.companies SET integrations=(integrations-'people_drive_secret'-'people_drive_webhook')
  || jsonb_build_object('drive_configured',EXISTS (SELECT FROM public.hris_drive_private d
      WHERE d.company_id=companies.id AND d.webhook LIKE 'https://script.google.com/%'))
  WHERE integrations ?| ARRAY['people_drive_webhook','people_drive_secret'];
CREATE OR REPLACE FUNCTION public.hr_drive_config(p_company_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('webhook',webhook,'secret',secret)
  FROM public.hris_drive_private WHERE company_id=p_company_id;
$$;
REVOKE ALL ON FUNCTION public.hr_drive_config(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hr_drive_config(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.hr_safe_photo(raw text, slug text, category text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT coalesce(length(trim(raw)) BETWEEN 1 AND 2048 AND trim(raw) !~ '[[:cntrl:][:space:]\\]' AND (
    trim(raw) ~ '^https://[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]{1,5})?([/?#].*)?$'
    OR (slug ~ '^[a-z0-9][a-z0-9_-]{0,63}$' AND category IN ('presensi','pengajuan')
      AND regexp_replace(trim(raw),'%2[fF]','/','g') ~
        ('^/api/photo\?key='||slug||'/'||category||'/[0-9]{4}/(0[1-9]|1[0-2])/[a-f0-9][a-f0-9-]{7,63}\.(jpg|jpeg|png|webp)$'))),false);
$$;

CREATE OR REPLACE FUNCTION public.hris_emp_attach_photo(p_nik text, p_pin text, p_att_id uuid, p_tipe text, p_foto_url text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_comp public.companies;
  v_emp RECORD;
  affected integer;
BEGIN
  IF NULLIF(TRIM(COALESCE(p_pin, '')), '') IS NULL OR p_pin !~ '[^[:space:]]'
     OR NULLIF(TRIM(p_nik),'') IS NULL THEN
    RETURN jsonb_build_object('ok',false,'message','NIK dan PIN wajib diisi.');
  END IF;
  IF p_att_id IS NULL OR NULLIF(TRIM(COALESCE(p_foto_url, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Data foto kosong.');
  END IF;

  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal tidak aktif.');
  END IF;

  SELECT * INTO v_emp FROM public.hris_employees
  WHERE company_id = v_comp.id
    AND (UPPER(TRIM(nik_karyawan)) = UPPER(TRIM(p_nik)) OR TRIM(COALESCE(nik_ktp, '')) = TRIM(p_nik))
    AND (NULLIF(TRIM(pin_code), '') = TRIM(p_pin) OR NULLIF(TRIM(pin), '') = TRIM(p_pin))
    AND status_kerja = 'AKTIF'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi tidak valid.');
  END IF;

  IF coalesce(upper(p_tipe),'') NOT IN ('MASUK','KELUAR','PULANG')
     OR NOT public.hr_safe_photo(p_foto_url,v_comp.slug,'presensi') THEN
    RETURN jsonb_build_object('ok',false,'message','Tipe atau URL foto tidak valid.');
  END IF;
  IF UPPER(p_tipe) = 'MASUK' THEN
    UPDATE public.hris_attendance SET foto_masuk_url = TRIM(p_foto_url)
    WHERE id = p_att_id AND company_id = v_comp.id AND employee_id = v_emp.id;
  ELSE
    UPDATE public.hris_attendance SET foto_pulang_url = TRIM(p_foto_url)
    WHERE id = p_att_id AND company_id = v_comp.id AND employee_id = v_emp.id;
  END IF;

  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected = 0 THEN
    RETURN jsonb_build_object('ok',false,'message','Presensi tidak ditemukan.');
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.hris_emp_change_pin(p_nik text, p_old_pin text, p_new_pin text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_comp public.companies;
  v_emp RECORD;
BEGIN
  IF NULLIF(TRIM(COALESCE(p_old_pin, '')), '') IS NULL OR p_old_pin !~ '[^[:space:]]'
     OR NULLIF(TRIM(p_nik),'') IS NULL THEN
    RETURN jsonb_build_object('ok',false,'message','NIK dan PIN wajib diisi.');
  END IF;
  IF coalesce(length(trim(p_new_pin)),0) NOT BETWEEN 4 AND 12 OR p_new_pin !~ '[^[:space:]]' THEN
    RETURN jsonb_build_object('ok',false,'message','PIN baru harus 4 hingga 12 karakter.');
  END IF;
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak aktif.');
  END IF;

  SELECT * INTO v_emp FROM public.hris_employees
  WHERE company_id = v_comp.id
    AND (UPPER(TRIM(nik_karyawan)) = UPPER(TRIM(p_nik)) OR TRIM(COALESCE(nik_ktp, '')) = TRIM(p_nik))
    AND (NULLIF(TRIM(pin_code), '') = TRIM(p_old_pin) OR NULLIF(TRIM(pin), '') = TRIM(p_old_pin))
    AND status_kerja = 'AKTIF'
  LIMIT 1 FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'PIN lama salah.');
  END IF;

  UPDATE public.hris_employees SET pin = TRIM(p_new_pin), pin_code = TRIM(p_new_pin) WHERE id = v_emp.id;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.hris_emp_login(p_nik text, p_pin text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_comp public.companies;
  v_emp RECORD;
  v_loc RECORD;
  v_locs JSONB;
  v_active RECORD;
  v_today_done INT;
  v_reqs JSONB;
  v_hist JSONB;
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Jakarta')::date;
  v_max_shift INTERVAL;
BEGIN
  IF NULLIF(TRIM(COALESCE(p_pin, '')), '') IS NULL OR p_pin !~ '[^[:space:]]'
     OR NULLIF(TRIM(p_nik),'') IS NULL THEN
    RETURN jsonb_build_object('ok',false,'message','NIK dan PIN wajib diisi.');
  END IF;
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak ditemukan.');
  END IF;
  IF v_comp.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Akses portal perusahaan sedang dinonaktifkan.');
  END IF;
  IF COALESCE((v_comp.features->>'people_presensi')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Modul Presensi belum aktif untuk perusahaan ini.');
  END IF;

  SELECT * INTO v_emp FROM public.hris_employees
  WHERE company_id = v_comp.id
    AND (UPPER(TRIM(nik_karyawan)) = UPPER(TRIM(p_nik)) OR TRIM(COALESCE(nik_ktp, '')) = TRIM(p_nik))
    AND (NULLIF(TRIM(pin_code), '') = TRIM(p_pin) OR NULLIF(TRIM(pin), '') = TRIM(p_pin))
    AND status_kerja = 'AKTIF'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'NIK atau PIN salah, atau status tidak aktif.');
  END IF;

  v_max_shift := CASE WHEN COALESCE(v_emp.is_shift_24h, false) THEN INTERVAL '28 hours' ELSE INTERVAL '16 hours' END;

  SELECT * INTO v_loc FROM public.hris_locations WHERE is_active AND id = v_emp.location_id AND company_id = v_comp.id;

  IF COALESCE((v_comp.features->>'people_multi_lokasi')::boolean, false) AND COALESCE(v_emp.allow_all_locations, false) THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'nama_lokasi', nama_lokasi, 'kota', kota,
      'latitude', latitude, 'longitude', longitude, 'radius_meter', radius_meter
    )), '[]'::jsonb) INTO v_locs FROM public.hris_locations WHERE is_active AND company_id = v_comp.id;
  ELSIF COALESCE((v_comp.features->>'people_multi_lokasi')::boolean, false) THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'nama_lokasi', nama_lokasi, 'kota', kota,
      'latitude', latitude, 'longitude', longitude, 'radius_meter', radius_meter
    )), '[]'::jsonb) INTO v_locs FROM public.hris_locations
    WHERE is_active AND company_id = v_comp.id AND (id = v_emp.location_id OR id = ANY(COALESCE(v_emp.extra_location_ids, ARRAY[]::UUID[])));
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'nama_lokasi', nama_lokasi, 'kota', kota,
      'latitude', latitude, 'longitude', longitude, 'radius_meter', radius_meter
    )), '[]'::jsonb) INTO v_locs FROM public.hris_locations
    WHERE is_active AND company_id = v_comp.id AND id = v_emp.location_id;
  END IF;

  SELECT * INTO v_active FROM public.hris_attendance
  WHERE company_id = v_comp.id AND employee_id = v_emp.id
    AND jam_pulang IS NULL AND jam_masuk >= NOW() - v_max_shift
  ORDER BY jam_masuk DESC LIMIT 1;

  SELECT COUNT(*) INTO v_today_done FROM public.hris_attendance
  WHERE company_id = v_comp.id AND employee_id = v_emp.id AND tanggal = v_today AND jam_pulang IS NOT NULL;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'jenis', jenis, 'tanggal', tanggal, 'tanggal_selesai', tanggal_selesai, 'status', status, 'alasan', alasan
  ) ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_reqs
  FROM (SELECT * FROM public.hris_requests WHERE company_id = v_comp.id AND employee_id = v_emp.id ORDER BY created_at DESC LIMIT 5) sub;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'tanggal', tanggal, 'jam_masuk', jam_masuk, 'jam_pulang', jam_pulang, 'status', status
  ) ORDER BY tanggal DESC, jam_masuk DESC), '[]'::jsonb)
  INTO v_hist
  FROM public.hris_attendance
  WHERE company_id = v_comp.id AND employee_id = v_emp.id AND tanggal >= v_today - 14;

  RETURN jsonb_build_object(
    'ok', true,
    'company', jsonb_build_object('id', v_comp.id, 'slug', v_comp.slug, 'status', v_comp.status),
    'features', to_jsonb(v_comp.features)-'people_drive_secret'-'drive_secret',
    'employee', jsonb_build_object(
      'id', v_emp.id, 'nik_karyawan', v_emp.nik_karyawan, 'nik_ktp', v_emp.nik_ktp,
      'nama_lengkap', v_emp.nama_lengkap, 'jabatan', v_emp.jabatan,
      'allow_all_locations', COALESCE(v_emp.allow_all_locations, false),
      'is_shift_24h', COALESCE(v_emp.is_shift_24h, false),
      'face_rec_enabled', COALESCE(v_emp.face_rec_enabled, true),
      'face_descriptor', v_emp.face_descriptor
    ),
    'location', CASE WHEN v_loc.id IS NOT NULL THEN jsonb_build_object(
      'id', v_loc.id, 'nama_lokasi', v_loc.nama_lokasi, 'kota', v_loc.kota,
      'latitude', v_loc.latitude, 'longitude', v_loc.longitude, 'radius_meter', v_loc.radius_meter
    ) ELSE NULL END,
    'allowed_locations', v_locs,
    'settings', jsonb_build_object(
      'company_name', COALESCE(v_comp.branding->>'company_name', 'PORTAL PRESENSI'),
      'app_subtitle', COALESCE(v_comp.branding->>'app_subtitle', 'Veropsa People'),
      'primary_color', COALESCE(v_comp.branding->>'primary_color', '#EA580C'),
      'logo_url', COALESCE(v_comp.branding->>'logo_url', ''),
      'admin_wa', COALESCE(v_comp.branding->>'admin_wa', ''),
      'drive_configured', EXISTS (SELECT FROM public.hris_drive_private d WHERE d.company_id=v_comp.id AND d.webhook LIKE 'https://script.google.com/%'),
      'storage_provider', v_comp.integrations->>'storage_provider'
    ),
    'active_shift', CASE WHEN v_active.id IS NOT NULL THEN jsonb_build_object('id', v_active.id, 'jam_masuk', v_active.jam_masuk, 'status', v_active.status) ELSE NULL END,
    'today_done', v_today_done,
    'recent_requests', v_reqs,
    'recent_attendance', v_hist
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.hris_emp_submit_attendance(p_nik text, p_pin text, p_tipe text, p_lat double precision, p_lng double precision, p_jarak integer, p_foto_url text, p_keterangan text DEFAULT NULL::text, p_location_id uuid DEFAULT NULL::uuid, p_face_status text DEFAULT 'DISABLED'::text, p_face_distance double precision DEFAULT NULL::double precision, p_new_descriptor jsonb DEFAULT NULL::jsonb, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_comp public.companies;
  v_emp RECORD;
  v_now TIMESTAMPTZ := NOW();
  v_today DATE := (v_now AT TIME ZONE 'Asia/Jakarta')::date;
  v_status TEXT := 'HADIR';
  v_active RECORD;
  v_max_shift INTERVAL;
  v_att_id UUID;
  v_is_dl BOOLEAN := (p_keterangan IS NOT NULL AND p_keterangan LIKE '[DINAS LUAR]%');
BEGIN
  IF NULLIF(TRIM(COALESCE(p_pin, '')), '') IS NULL OR p_pin !~ '[^[:space:]]'
     OR NULLIF(TRIM(p_nik),'') IS NULL THEN
    RETURN jsonb_build_object('ok',false,'message','NIK dan PIN wajib diisi.');
  END IF;
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak aktif.');
  END IF;
  IF COALESCE((v_comp.features->>'people_presensi')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Modul Presensi tidak aktif.');
  END IF;
  IF v_is_dl AND COALESCE((v_comp.features->>'people_dinas_luar')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Fitur Dinas Luar tidak aktif untuk perusahaan ini.');
  END IF;

  SELECT * INTO v_emp FROM public.hris_employees
  WHERE company_id = v_comp.id
    AND (UPPER(TRIM(nik_karyawan)) = UPPER(TRIM(p_nik)) OR TRIM(COALESCE(nik_ktp, '')) = TRIM(p_nik))
    AND (NULLIF(TRIM(pin_code), '') = TRIM(p_pin) OR NULLIF(TRIM(pin), '') = TRIM(p_pin))
    AND status_kerja = 'AKTIF'
  LIMIT 1 FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi tidak valid. Silakan login ulang.');
  END IF;

  IF nullif(trim(p_foto_url),'') IS NOT NULL AND NOT public.hr_safe_photo(p_foto_url,v_comp.slug,'presensi') THEN
    RETURN jsonb_build_object('ok',false,'message','URL foto tidak valid.');
  END IF;
  IF coalesce(upper(p_tipe),'') NOT IN ('MASUK','KELUAR') THEN
    RETURN jsonb_build_object('ok',false,'message','Tipe presensi tidak valid.');
  END IF;
  IF (p_location_id IS NOT NULL OR (upper(p_tipe)='MASUK' AND v_emp.location_id IS NOT NULL))
    AND NOT EXISTS (SELECT FROM public.hris_locations l WHERE l.id=coalesce(p_location_id,v_emp.location_id)
      AND l.company_id=v_comp.id AND l.is_active AND (v_is_dl OR l.id=v_emp.location_id
        OR ((v_comp.features->>'people_multi_lokasi')::boolean IS TRUE
          AND (v_emp.allow_all_locations OR l.id=ANY(v_emp.extra_location_ids))))) THEN
    RETURN jsonb_build_object('ok',false,'message','Lokasi tidak diizinkan.');
  END IF;

  v_max_shift := CASE WHEN COALESCE(v_emp.is_shift_24h, false) THEN INTERVAL '28 hours' ELSE INTERVAL '16 hours' END;

  IF p_new_descriptor IS NOT NULL AND v_emp.face_descriptor IS NULL THEN
    UPDATE public.hris_employees SET face_descriptor = p_new_descriptor WHERE id = v_emp.id;
  END IF;

  SELECT * INTO v_active FROM public.hris_attendance
  WHERE company_id = v_comp.id AND employee_id = v_emp.id
    AND jam_pulang IS NULL AND jam_masuk >= v_now - v_max_shift
  ORDER BY jam_masuk DESC LIMIT 1;

  IF UPPER(p_tipe) = 'MASUK' THEN
    IF FOUND THEN RETURN jsonb_build_object('ok', false, 'message', 'Anda masih punya shift aktif. Presensi Pulang dulu.'); END IF;
    IF v_is_dl THEN v_status := 'DINAS_LUAR'; END IF;
    INSERT INTO public.hris_attendance (
      company_id, employee_id, location_id, tanggal, jam_masuk, lat_masuk, lng_masuk,
      jarak_masuk_meter, foto_masuk_url, status, keterangan,
      face_status, face_status_masuk, face_distance
    ) VALUES (
      v_comp.id, v_emp.id, COALESCE(p_location_id, v_emp.location_id), v_today, v_now, p_lat, p_lng,
      p_jarak, NULLIF(TRIM(COALESCE(p_foto_url, '')), ''), v_status, NULLIF(TRIM(COALESCE(p_keterangan, '')), ''),
      COALESCE(p_face_status, 'DISABLED'), COALESCE(p_face_status, 'DISABLED'), p_face_distance
    ) RETURNING id INTO v_att_id;
  ELSIF UPPER(p_tipe) = 'KELUAR' THEN
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'message', 'Belum ada Presensi Masuk yang aktif.'); END IF;
    v_att_id := v_active.id;
    UPDATE public.hris_attendance
    SET jam_pulang = v_now, lat_pulang = p_lat, lng_pulang = p_lng, jarak_pulang_meter = p_jarak,
        foto_pulang_url = COALESCE(NULLIF(TRIM(COALESCE(p_foto_url, '')), ''), foto_pulang_url),
        status = CASE WHEN v_is_dl THEN 'DINAS_LUAR' ELSE status END,
        face_status_pulang = COALESCE(p_face_status, 'DISABLED'),
        face_status = CASE WHEN p_face_status IN ('MISMATCH', 'NO_FACE') THEN p_face_status ELSE COALESCE(face_status, p_face_status) END,
        face_distance = COALESCE(p_face_distance, face_distance),
        keterangan = CASE WHEN NULLIF(TRIM(COALESCE(p_keterangan, '')), '') IS NOT NULL THEN COALESCE(keterangan || ' | ', '') || TRIM(p_keterangan) ELSE keterangan END
    WHERE id = v_active.id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'attendance_id', v_att_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.hris_emp_submit_request(p_nik text, p_pin text, p_jenis text, p_tanggal text, p_jam text DEFAULT ''::text, p_alasan text DEFAULT ''::text, p_foto_url text DEFAULT ''::text, p_company_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text, p_tanggal_selesai text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_comp public.companies;
  v_emp RECORD;
  v_jenis TEXT := UPPER(TRIM(p_jenis));
  v_start DATE;
  v_end DATE;
BEGIN
  IF NULLIF(TRIM(COALESCE(p_pin, '')), '') IS NULL OR p_pin !~ '[^[:space:]]'
     OR NULLIF(TRIM(p_nik),'') IS NULL THEN
    RETURN jsonb_build_object('ok',false,'message','NIK dan PIN wajib diisi.');
  END IF;
  IF v_jenis IS NULL OR v_jenis NOT IN ('IZIN','SAKIT','CUTI','LUPA_MASUK','LUPA_PULANG') THEN
    RETURN jsonb_build_object('ok',false,'message','Jenis pengajuan tidak valid.');
  END IF;
  v_comp := public.veropsa_resolve_company(p_company_slug, p_domain);
  IF v_comp.id IS NULL OR v_comp.status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Portal perusahaan tidak aktif.');
  END IF;
  IF COALESCE((v_comp.features->>'people_pengajuan')::boolean, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Modul Pengajuan Izin tidak aktif.');
  END IF;

  SELECT * INTO v_emp FROM public.hris_employees
  WHERE company_id = v_comp.id
    AND (UPPER(TRIM(nik_karyawan)) = UPPER(TRIM(p_nik)) OR TRIM(COALESCE(nik_ktp, '')) = TRIM(p_nik))
    AND (NULLIF(TRIM(pin_code), '') = TRIM(p_pin) OR NULLIF(TRIM(pin), '') = TRIM(p_pin))
    AND status_kerja = 'AKTIF'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Sesi tidak valid.');
  END IF;

  IF nullif(trim(p_foto_url),'') IS NOT NULL AND NOT public.hr_safe_photo(p_foto_url,v_comp.slug,'pengajuan') THEN
    RETURN jsonb_build_object('ok',false,'message','URL foto tidak valid.');
  END IF;
  v_start := p_tanggal::date;
  IF v_jenis IN ('IZIN', 'SAKIT', 'CUTI') AND NULLIF(TRIM(COALESCE(p_tanggal_selesai, '')), '') IS NOT NULL THEN
    v_end := TRIM(p_tanggal_selesai)::date;
    IF v_end < v_start THEN
      RETURN jsonb_build_object('ok', false, 'message', 'Tanggal selesai tidak boleh lebih awal dari tanggal mulai.');
    END IF;
    IF (v_end - v_start) > 30 THEN
      RETURN jsonb_build_object('ok', false, 'message', 'Maksimal pengajuan sekaligus adalah 31 hari.');
    END IF;
  ELSE
    v_end := v_start;
  END IF;

  INSERT INTO public.hris_requests (
    company_id, employee_id, jenis, tanggal, tanggal_selesai, jam_koreksi, alasan, foto_bukti_url, status
  ) VALUES (
    v_comp.id, v_emp.id, v_jenis, v_start, v_end,
    NULLIF(TRIM(COALESCE(p_jam, '')), '')::time,
    TRIM(p_alasan), NULLIF(TRIM(COALESCE(p_foto_url, '')), ''), 'PENDING'
  );

  RETURN jsonb_build_object('ok', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.hris_get_public_branding(p_slug text DEFAULT NULL::text, p_domain text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE v_comp public.companies;
BEGIN
  v_comp := public.veropsa_resolve_company(p_slug, p_domain);
  IF v_comp.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', 'Perusahaan tidak ditemukan.');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_comp.id,
    'slug', v_comp.slug,
    'status', v_comp.status,
    'company_name', COALESCE(v_comp.branding->>'company_name', 'PORTAL PRESENSI'),
    'app_subtitle', COALESCE(v_comp.branding->>'app_subtitle', 'Veropsa People'),
    'primary_color', COALESCE(v_comp.branding->>'primary_color', '#EA580C'),
    'logo_url', COALESCE(v_comp.branding->>'logo_url', ''),
    'admin_wa', COALESCE(v_comp.branding->>'admin_wa', ''),
    'custom_whitelabel', COALESCE((v_comp.features->>'custom_whitelabel')::boolean, false)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.hris_hr_decide_request(p_req_id uuid, p_decision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_req RECORD;
  v_emp RECORD;
  v_ts TIMESTAMPTZ;
  v_att RECORD;
  v_d DATE;
  v_end DATE;
  a jsonb;
BEGIN
  IF auth.uid() IS NULL OR coalesce(upper(p_decision),'') NOT IN ('DISETUJUI','DITOLAK') THEN
    RETURN jsonb_build_object('ok',false,'message','Keputusan tidak valid.');
  END IF;
  SELECT r.* INTO v_req FROM public.hris_requests r JOIN public.user_roles u
    ON u.company_id=r.company_id AND u.user_id=auth.uid() AND u.is_active
    WHERE r.id=p_req_id FOR UPDATE OF r FOR SHARE OF u;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'message','Akses ditolak.'); END IF;
  SELECT * INTO v_emp FROM public.hris_employees
    WHERE id=v_req.employee_id AND company_id=v_req.company_id FOR UPDATE;
  IF NOT FOUND OR NOT public.hr_scope_ok(v_req.company_id,'pengajuan',v_emp.location_id) THEN
    RETURN jsonb_build_object('ok',false,'message','Akses ditolak.');
  END IF;
  IF v_req.status IS DISTINCT FROM 'PENDING' THEN
    RETURN jsonb_build_object('ok',false,'message','Pengajuan sudah diproses.');
  END IF;
  a := public.hr_admin_get_my_access(v_req.company_id);
  IF coalesce(v_req.jenis,'') NOT IN ('IZIN','SAKIT','CUTI','LUPA_MASUK','LUPA_PULANG') AND upper(p_decision)='DISETUJUI' THEN
    RETURN jsonb_build_object('ok',false,'message','Jenis pengajuan tidak valid.');
  END IF;
  IF upper(p_decision)='DISETUJUI' AND v_req.jenis='LUPA_PULANG' THEN
    SELECT * INTO v_att FROM public.hris_attendance
      WHERE company_id=v_req.company_id AND employee_id=v_req.employee_id AND tanggal=v_req.tanggal
      ORDER BY jam_masuk DESC LIMIT 1 FOR UPDATE;
    IF FOUND AND NOT public.hr_scope_ok(v_req.company_id,'pengajuan',coalesce(v_att.location_id,v_emp.location_id)) THEN
      RETURN jsonb_build_object('ok',false,'message','Lokasi presensi di luar cakupan.');
    END IF;
  END IF;

  UPDATE public.hris_requests SET status = UPPER(p_decision) WHERE id = p_req_id;

  IF UPPER(p_decision) = 'DISETUJUI' THEN


    IF v_req.jenis IN ('IZIN', 'SAKIT', 'CUTI') THEN
      v_d := v_req.tanggal;
      v_end := GREATEST(v_req.tanggal, COALESCE(v_req.tanggal_selesai, v_req.tanggal));
      WHILE v_d <= v_end LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.hris_attendance
          WHERE company_id = v_req.company_id AND employee_id = v_req.employee_id
            AND tanggal = v_d AND status = v_req.jenis
        ) THEN
          INSERT INTO public.hris_attendance (company_id, employee_id, location_id, tanggal, status, keterangan, foto_masuk_url)
          VALUES (v_req.company_id, v_req.employee_id, v_emp.location_id, v_d, v_req.jenis, '[' || v_req.jenis || '] ' || COALESCE(v_req.alasan, ''), v_req.foto_bukti_url);
        END IF;
        v_d := v_d + 1;
      END LOOP;
    ELSIF v_req.jenis = 'LUPA_MASUK' THEN
      v_ts := (v_req.tanggal::text || ' ' || COALESCE(v_req.jam_koreksi::text, '08:00:00') || '+07')::timestamptz;
      INSERT INTO public.hris_attendance (company_id, employee_id, location_id, tanggal, jam_masuk, status, keterangan, foto_masuk_url)
      VALUES (v_req.company_id, v_req.employee_id, v_emp.location_id, v_req.tanggal, v_ts, 'HADIR', '[KOREKSI MASUK] ' || COALESCE(v_req.alasan, ''), v_req.foto_bukti_url);
    ELSIF v_req.jenis = 'LUPA_PULANG' THEN
      v_ts := (v_req.tanggal::text || ' ' || COALESCE(v_req.jam_koreksi::text, '17:00:00') || '+07')::timestamptz;
      IF v_att.id IS NOT NULL THEN
        UPDATE public.hris_attendance
        SET jam_pulang = v_ts, keterangan = COALESCE(keterangan || ' | ', '') || '[KOREKSI PULANG] ' || COALESCE(v_req.alasan, '')
        WHERE id = v_att.id;
      ELSE
        INSERT INTO public.hris_attendance (company_id, employee_id, location_id, tanggal, jam_pulang, status, keterangan)
        VALUES (v_req.company_id, v_req.employee_id, v_emp.location_id, v_req.tanggal, v_ts, 'HADIR', '[KOREKSI PULANG] ' || COALESCE(v_req.alasan, ''));
      END IF;
    END IF;
  END IF;

  INSERT INTO public.hris_audit_logs(company_id,actor_user_id,actor_email,actor_name,module,action,target_label,details)
  VALUES (v_req.company_id, auth.uid(),a->>'email',a->>'display_name','PENGAJUAN',
    CASE WHEN upper(p_decision)='DISETUJUI' THEN 'APPROVE_REQUEST' ELSE 'REJECT_REQUEST' END,
    v_emp.nama_lengkap,jsonb_build_object('request_id',p_req_id,'decision',upper(p_decision),'tanggal',v_req.tanggal));
  IF NOT FOUND THEN RAISE EXCEPTION 'Log tidak tersimpan.'; END IF;
  RETURN jsonb_build_object('ok', true);
END;
$function$;
REVOKE ALL ON FUNCTION public.hris_hr_decide_request(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hris_hr_decide_request(uuid,text) TO authenticated;


-- Bekukan pemetaan lama sekali saja. Jangan anggap tautan yang ditambahkan setelah
-- migrasi sebagai bukti kepemilikan. Objek baru memakai metadata dari Worker.
DO $$
BEGIN
  IF to_regclass('public.hris_photo_legacy') IS NULL THEN
    CREATE TABLE public.hris_photo_legacy(
      company_id uuid NOT NULL, object_key text NOT NULL, location_id uuid, employee_id uuid,
      PRIMARY KEY(company_id,object_key));
    WITH photos AS (
      SELECT a.company_id,coalesce(a.location_id,e.location_id) loc,a.employee_id emp, u.url
        FROM public.hris_attendance a JOIN public.hris_employees e
          ON e.company_id=a.company_id AND e.id=a.employee_id
        CROSS JOIN LATERAL (VALUES (a.foto_masuk_url),(a.foto_pulang_url)) u(url)
      UNION ALL SELECT r.company_id,e.location_id,e.id,r.foto_bukti_url FROM public.hris_requests r
        JOIN public.hris_employees e ON e.company_id=r.company_id AND e.id=r.employee_id
      UNION ALL SELECT v.company_id,e.location_id,v.evaluator_employee_id,v.photo_url FROM public.os_evaluations v
        JOIN public.hris_employees e ON e.company_id=v.company_id AND e.id=v.employee_id
      UNION ALL SELECT company_id,location_id,NULL,photo_url FROM public.os_incidents
      UNION ALL SELECT company_id,location_id,NULL,photo_url FROM public.os_public_feedback
    ), refs AS (
      SELECT company_id,loc,emp,regexp_replace(split_part(url,'?key=',2),'%2[fF]','/','g') k
      FROM photos WHERE url LIKE '/api/photo?key=%'
    )
    INSERT INTO public.hris_photo_legacy
      SELECT company_id,k,
        CASE WHEN count(DISTINCT loc)=1 AND count(*)=count(loc) THEN min(loc::text)::uuid END,
        CASE WHEN count(DISTINCT emp)=1 AND count(*)=count(emp) THEN min(emp::text)::uuid END
      FROM refs GROUP BY company_id,k;
  END IF;
END;
$$;
ALTER TABLE public.hris_photo_legacy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hris_photo_legacy FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.hr_photo_legacy_map(p_company_id uuid,p_keys text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_object_agg(object_key,location_id),'{}'::jsonb)
    FROM public.hris_photo_legacy WHERE company_id=p_company_id AND object_key=ANY(p_keys)
      AND cardinality(p_keys)<=1000 AND public.hr_scope_ok(p_company_id,'pengaturan',location_id);
$$;
REVOKE ALL ON FUNCTION public.hr_photo_legacy_map(uuid,text[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hr_photo_legacy_map(uuid,text[]) TO authenticated;

-- Tiket acak khusus gambar admin, bukan JWT atau sesi karyawan. Hanya hash disimpan.
CREATE TABLE IF NOT EXISTS public.hris_photo_tickets (
  fingerprint bytea PRIMARY KEY, role_id uuid NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS hris_photo_expiry ON public.hris_photo_tickets(expires_at);
ALTER TABLE public.hris_photo_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hris_photo_tickets FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.hr_photo_issue(p_company_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ticket uuid:=gen_random_uuid(); rid uuid;
BEGIN
  SELECT id INTO rid FROM public.user_roles WHERE company_id=p_company_id AND user_id=auth.uid()
    AND is_active AND permissions->'menus' ?| ARRAY['presensi','pengajuan','evaluasi','pengaturan'];
  IF rid IS NULL THEN RETURN NULL; END IF;
  DELETE FROM public.hris_photo_tickets WHERE expires_at<=now();
  INSERT INTO public.hris_photo_tickets VALUES(sha256(uuid_send(ticket)),rid,now()+interval '5 minutes');
  RETURN ticket;
END;
$$;
REVOKE ALL ON FUNCTION public.hr_photo_issue(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hr_photo_issue(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.hr_photo_check(p_ticket uuid,p_slug text,p_key text,p_location uuid,p_legacy boolean,p_company uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE p jsonb; cid uuid; loc uuid:=p_location; menu text;
BEGIN
  SELECT public.hr_permissions(r.permissions),r.company_id INTO p,cid
    FROM public.hris_photo_tickets t JOIN public.user_roles r ON r.id=t.role_id
    JOIN public.companies c ON c.id=r.company_id
    WHERE t.fingerprint=sha256(uuid_send(p_ticket)) AND t.expires_at>now() AND r.is_active
      AND (p_legacy OR c.id=p_company) AND c.slug=p_slug AND c.status='ACTIVE' AND split_part(p_key,'/',1)=p_slug;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_legacy THEN
    SELECT location_id INTO loc FROM public.hris_photo_legacy WHERE company_id=cid AND object_key=p_key;
  END IF;
  menu:=CASE split_part(p_key,'/',2) WHEN 'presensi' THEN 'presensi' WHEN 'pengajuan' THEN 'pengajuan'
    WHEN 'insiden' THEN 'evaluasi' WHEN 'evaluasi' THEN 'evaluasi' WHEN 'saran_publik' THEN 'evaluasi' END;
  RETURN coalesce((p->'menus' ? menu OR p @> '{"menus":["pengaturan"],"actions":["export_sensitive"]}')
    AND (p->'allowed_location_ids'='null'::jsonb OR p->'allowed_location_ids' ? loc::text),false);
END;
$$;
REVOKE ALL ON FUNCTION public.hr_photo_check(uuid,text,text,uuid,boolean,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hr_photo_check(uuid,text,text,uuid,boolean,uuid) TO anon,authenticated;

-- Hanya identitas yang diverifikasi yang boleh menentukan lokasi metadata R2.
CREATE OR REPLACE FUNCTION public.hr_photo_context(p_slug text,p_category text,p_proof jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.companies; e public.hris_employees; loc uuid; legacy boolean:=false;
  pin_input text:=nullif(trim(p_proof->>'pin'),''); nik_input text:=nullif(trim(p_proof->>'nik'),'');
BEGIN
  SELECT * INTO c FROM public.companies WHERE slug=p_slug AND status='ACTIVE';
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_category='saran_publik' THEN
    SELECT id INTO loc FROM public.hris_locations WHERE company_id=c.id AND is_active AND
      (id::text=p_proof->>'code' OR upper(kode_lokasi)=upper(nullif(trim(p_proof->>'code'),'')));
  ELSIF p_category='evaluasi' AND p_proof ? 'token' THEN
    SELECT t.location_id INTO loc FROM public.os_eval_tokens t JOIN public.os_eval_periods p
      ON p.id=t.period_id AND p.company_id=t.company_id
      WHERE t.company_id=c.id AND t.token=nullif(trim(p_proof->>'token'),'') AND t.used_at IS NULL
        AND t.revoked_at IS NULL AND t.expires_at>now() AND p.status='open'
        AND public.os_period_includes_location(p.target_location_ids,t.location_id);
  ELSIF p_category='insiden' THEN
    SELECT location_id INTO loc FROM public.hris_employees WHERE company_id=c.id AND id::text=p_proof->>'target'
      AND public.hr_scope_ok(c.id,'evaluasi',location_id);
  ELSIF p_category IN ('presensi','pengajuan','evaluasi') AND pin_input ~ '[^[:space:]]' THEN
    SELECT * INTO e FROM public.hris_employees WHERE company_id=c.id AND status_kerja='AKTIF'
      AND (upper(trim(nik_karyawan))=upper(nik_input) OR trim(nik_ktp)=nik_input)
      AND (nullif(trim(pin_code),'')=pin_input OR nullif(trim(pin),'')=pin_input) LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_proof ? 'read_key' THEN
      SELECT EXISTS (SELECT FROM public.hris_photo_legacy WHERE company_id=c.id AND employee_id=e.id
        AND object_key=p_proof->>'read_key') INTO legacy;
      RETURN jsonb_build_object('company_id',c.id,'employee_id',e.id,'legacy',legacy,'read_only',true);
    ELSIF p_category='presensi' AND (c.features->>'people_presensi')::boolean THEN
      SELECT coalesce(a.location_id,e.location_id) INTO loc FROM public.hris_attendance a
        WHERE a.company_id=c.id AND a.employee_id=e.id AND a.id::text=p_proof->>'attendance';
      IF NOT FOUND THEN RETURN NULL; END IF;
    ELSIF p_category='pengajuan' AND (c.features->>'people_pengajuan')::boolean THEN
      loc:=e.location_id;
    ELSIF p_category='evaluasi' AND e.is_korlap THEN
      SELECT m.location_id INTO loc FROM public.os_korlap_members k JOIN public.hris_employees m
        ON m.id=k.member_id AND m.company_id=k.company_id
        WHERE k.company_id=c.id AND k.korlap_id=e.id AND m.id::text=p_proof->>'target';
      IF NOT FOUND THEN RETURN NULL; END IF;
    ELSE RETURN NULL;
    END IF;
  ELSE RETURN NULL;
  END IF;
  IF loc IS NULL AND e.id IS NULL THEN RETURN NULL; END IF;
  IF loc IS NOT NULL AND NOT EXISTS(SELECT FROM public.hris_locations WHERE id=loc AND company_id=c.id) THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('company_id',c.id,'employee_id',e.id,'location_id',loc,
    'provider',coalesce(c.features->>'storage_provider',c.integrations->>'storage_provider','google_apps_script'));
END;
$$;
REVOKE ALL ON FUNCTION public.hr_photo_context(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hr_photo_context(text,text,jsonb) TO anon,authenticated;
COMMIT;
NOTIFY pgrst, 'reload schema';
