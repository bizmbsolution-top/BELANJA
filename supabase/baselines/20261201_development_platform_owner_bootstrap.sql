-- Bootstrap the BELANJA Platform Owner in Development.
-- Run only after the public schema baseline is restored.
-- Does not create a tenant or tenant Superadmin. Those are created from /platform.
-- Safe to re-run for this single designated Development bootstrap identity.

DO $bootstrap$
DECLARE
  v_user_id uuid;
BEGIN
  SELECT id
    INTO v_user_id
  FROM auth.users
  WHERE lower(email) = lower('sentralogis@gmail.com')
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Development Auth user sentralogis@gmail.com was not found';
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
