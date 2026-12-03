-- Keep purchase-request creation server-side only.
-- The application calls this RPC through createAdminClient() after validating
-- the actor's tenant role, permission, project scope, and warehouse scope.
-- The 10-argument overload must not be callable directly by browser roles.
revoke all on function public.create_purchase_request_with_audit(
  uuid, date, uuid, uuid, uuid, uuid, numeric, numeric, numeric, text
) from public, anon, authenticated;

grant execute on function public.create_purchase_request_with_audit(
  uuid, date, uuid, uuid, uuid, uuid, numeric, numeric, numeric, text
) to service_role;
