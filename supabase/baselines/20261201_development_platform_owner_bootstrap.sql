-- Bootstrap the BELANJA Platform Owner in Development.
-- Run only after the public schema baseline AND rebuild overlay are restored.
-- Create/confirm the designated Local/Development Auth identity first using Auth
-- administration; this script never creates Auth users or requires a tenant.
-- Does not create a tenant or tenant Superadmin. Those are created from /platform.
-- Safe to re-run for this single designated Development bootstrap identity.

DO $bootstrap$
DECLARE
  v_user_id uuid;
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'Platform Owner bootstrap requires a trusted database role';
  END IF;

  BEGIN
    SELECT id
      INTO STRICT v_user_id
    FROM auth.users
    WHERE lower(email) = lower('sentralogis@gmail.com');
  EXCEPTION
    WHEN no_data_found THEN
      RAISE EXCEPTION 'Local/Development Auth user sentralogis@gmail.com was not found';
    WHEN too_many_rows THEN
      RAISE EXCEPTION 'Platform Owner Auth identity is ambiguous';
  END;

  -- Fail closed instead of converting a tenant account into a platform identity.
  IF EXISTS (SELECT 1 FROM public.tenant_memberships WHERE user_id = v_user_id)
     OR EXISTS (SELECT 1 FROM public.tenant_user_access_profiles WHERE user_id = v_user_id)
     OR EXISTS (
       SELECT 1 FROM public.user_access_profiles
       WHERE user_id = v_user_id
         AND (tenant_id IS NOT NULL OR cardinality(roles) <> 0)
     ) THEN
    RAISE EXCEPTION 'Platform Owner must use a separate identity from tenant users';
  END IF;

  INSERT INTO public.platform_owners (user_id, created_by)
  VALUES (v_user_id, v_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  -- Platform Owner identity is separate from tenant operational roles.
  -- Empty roles are intentional; authorization checks the platform_owners row.
  INSERT INTO public.user_access_profiles (
    user_id, roles, is_active, created_by, updated_by, tenant_id
  )
  VALUES (
    v_user_id, ARRAY[]::text[], true, v_user_id, v_user_id, NULL
  )
  ON CONFLICT (user_id) DO UPDATE
  SET roles = ARRAY[]::text[],
      is_active = true,
      updated_by = EXCLUDED.updated_by,
      tenant_id = NULL;
END;
$bootstrap$;
