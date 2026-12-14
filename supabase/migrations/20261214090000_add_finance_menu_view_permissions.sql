begin;

-- Extend the existing tenant-scoped individual permission allow-list.
-- Existing permission rows and effects are preserved unchanged.
alter table public.tenant_user_permission_overrides
  drop constraint if exists tenant_user_permission_overrides_key_check;

alter table public.tenant_user_permission_overrides
  add constraint tenant_user_permission_overrides_key_check
  check (permission_key in (
    'transaction.post_recognition',
    'fund_utilization.post_recognition',
    'payment.post',
    'payment.allocate',
    'ap.view',
    'ap.create',
    'ap.update',
    'ap.submit',
    'supplier.view',
    'supplier.create',
    'supplier.update',
    'supplier.archive',
    'cash_bank.view',
    'cashier_funds.view',
    'expenses.view'
  ));

-- One-time compatibility seed: keep the legacy role-based menu access for
-- every user already configured in an active tenant. New users are not seeded.
insert into public.tenant_user_permission_overrides
  (tenant_id,user_id,permission_key,effect,created_by,updated_by)
select p.tenant_id,p.user_id,v.permission_key,'allow',p.user_id,p.user_id
from public.tenant_user_access_profiles p
cross join lateral (values
  ('cash_bank.view'::text, array['Cashier','Finance','Management']::text[]),
  ('cashier_funds.view'::text, array['Cashier','Finance','Management']::text[]),
  ('expenses.view'::text, array['Procurement','Sales','Cashier','Finance','Warehouse','Management']::text[])
) as v(permission_key, eligible_roles)
where p.roles && v.eligible_roles
on conflict (tenant_id,user_id,permission_key) do nothing;

-- Extend only the accepted permission-key arrays in the existing RPC.
-- Reuse the live function definition so all current tenant, project and
-- warehouse-scope validations remain byte-for-byte intact.
do $migration$
declare
  v_definition text;
  v_old text := 'array[''transaction.post_recognition'',''fund_utilization.post_recognition'',''payment.post'',''payment.allocate'',''ap.view'',''ap.create'',''ap.update'',''ap.submit'',''supplier.view'',''supplier.create'',''supplier.update'',''supplier.archive'']';
  v_new text := 'array[''transaction.post_recognition'',''fund_utilization.post_recognition'',''payment.post'',''payment.allocate'',''ap.view'',''ap.create'',''ap.update'',''ap.submit'',''supplier.view'',''supplier.create'',''supplier.update'',''supplier.archive'',''cash_bank.view'',''cashier_funds.view'',''expenses.view'']';
begin
  select pg_get_functiondef(
    'public.save_tenant_user_access_profile_with_audit(uuid,uuid,uuid,text[],boolean,jsonb,jsonb,text[],text[])'::regprocedure
  ) into v_definition;
  if position(v_old in v_definition)=0 then
    raise exception 'Expected permission allow-list not found in access-profile RPC; migration stopped without changing the function.';
  end if;
  v_definition := replace(v_definition, v_old, v_new);
  execute v_definition;
end
$migration$;


commit;
