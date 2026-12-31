-- Allow payment evidence registration for both legacy Expenses (AP v1)
-- and the current AP workflow (AP v2). Payment itself remains guarded by
-- pay_expense_with_audit / the AP payment RPC and its server-side balance check.

begin;

create or replace function public.register_expense_payment_document_with_audit(
  p_expense_id uuid, p_actor_user_id uuid, p_storage_path text,
  p_file_name text, p_mime_type text, p_file_size bigint
) returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id uuid;
  v_tenant_id uuid;
begin
  if p_mime_type not in ('application/pdf', 'image/jpeg', 'image/png')
     or p_file_size is null or p_file_size <= 0 or p_file_size > 10485760 then
    raise exception 'Invalid payment evidence file';
  end if;

  select tenant_id into v_tenant_id
  from public.expenses
  where id = p_expense_id
    and status = 'Menunggu Pembayaran'
    and ap_version in (1, 2)
  for update;

  if not found then
    raise exception 'Expense is not awaiting payment';
  end if;

  if not exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id = m.tenant_id
    where m.user_id = p_actor_user_id
      and m.tenant_id = v_tenant_id
      and m.is_active = true
      and t.status = 'active'
  ) and not exists (
    select 1 from public.platform_owners po
    where po.user_id = p_actor_user_id
  ) then
    raise exception 'Actor is not an active member of the expense tenant';
  end if;

  insert into public.expense_payment_documents(
    expense_id, storage_path, file_name, mime_type, file_size, uploaded_by, tenant_id
  )
  values (
    p_expense_id, p_storage_path, left(p_file_name, 255),
    p_mime_type, p_file_size, p_actor_user_id, v_tenant_id
  )
  returning id into v_id;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, after_data)
  values (
    p_actor_user_id, 'expense.payment_evidence_uploaded', 'expense_payment_document', v_id::text,
    jsonb_build_object(
      'expense_id', p_expense_id, 'file_name', left(p_file_name, 255),
      'mime_type', p_mime_type, 'file_size', p_file_size,
      'ap_version', (select ap_version from public.expenses where id = p_expense_id)
    )
  );

  return v_id;
end;
$function$;

revoke all on function public.register_expense_payment_document_with_audit(uuid,uuid,text,text,text,bigint)
  from public, anon, authenticated;
grant execute on function public.register_expense_payment_document_with_audit(uuid,uuid,text,text,text,bigint)
  to service_role;

commit;
