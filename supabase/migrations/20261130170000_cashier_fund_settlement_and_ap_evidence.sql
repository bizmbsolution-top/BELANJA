-- Cashier AP settlement: explicitly allocate each cash payment to one disbursed fund request.
alter table public.expense_payments
  add column if not exists fund_request_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'expense_payments_fund_request_id_fkey'
      and conrelid = 'public.expense_payments'::regclass
  ) then
    alter table public.expense_payments
      add constraint expense_payments_fund_request_id_fkey
      foreign key (fund_request_id) references public.fund_requests(id) on delete restrict;
  end if;
end $$;

create index if not exists expense_payments_tenant_fund_request_status_idx
  on public.expense_payments(tenant_id, fund_request_id, status)
  where fund_request_id is not null;

comment on column public.expense_payments.fund_request_id is
  'Fund Request explicitly selected by Cashier for settlement allocation; null for legacy/unallocated payments.';

create or replace function public.ap_post_cashier_payment_with_fund_settlement_and_audit(
  p_expense_id uuid,
  p_actor_user_id uuid,
  p_tenant_id uuid,
  p_fund_request_id uuid,
  p_payment_date date,
  p_amount numeric,
  p_payment_reference text,
  p_notes text,
  p_evidence_path text,
  p_evidence_file_name text,
  p_evidence_mime_type text,
  p_evidence_byte_size bigint,
  p_evidence_sha256 text
) returns uuid
language plpgsql
security definer
set search_path = 'pg_catalog', 'public'
as $function$
declare
  v_expense public.expenses%rowtype;
  v_fund_request public.fund_requests%rowtype;
  v_roles text[];
  v_tenant_role text;
  v_profile_active boolean;
  v_tenant_status text;
  v_scope_mode text;
  v_resource_ids text[];
  v_balance numeric;
  v_paid numeric;
  v_outstanding numeric;
  v_new_paid numeric;
  v_allocated numeric;
  v_fund_remaining numeric;
  v_payment_id uuid;
  v_new_status text;
begin
  if p_expense_id is null or p_actor_user_id is null or p_tenant_id is null
     or p_fund_request_id is null then
    raise exception 'Payment, actor, tenant and fund request are required';
  end if;
  if p_payment_date is null or p_payment_date > current_date then
    raise exception 'Payment date is invalid';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Payment amount must be a positive whole Rupiah amount';
  end if;
  if length(coalesce(p_payment_reference, '')) > 160
     or length(coalesce(p_notes, '')) > 500 then
    raise exception 'Payment reference or notes exceed the allowed length';
  end if;
  if p_evidence_path is null
     or p_evidence_path not like p_tenant_id::text || '/' || p_expense_id::text || '/%'
     or length(coalesce(p_evidence_file_name, '')) not between 1 and 255
     or p_evidence_mime_type is null
     or p_evidence_mime_type not in ('application/pdf', 'image/jpeg', 'image/png')
     or p_evidence_byte_size is null or p_evidence_byte_size <= 0
     or p_evidence_byte_size > 10485760
     or p_evidence_sha256 is null
     or p_evidence_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Payment evidence metadata is invalid';
  end if;
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'expense-payment-evidence' and name = p_evidence_path
  ) then
    raise exception 'Payment evidence file is missing from private storage';
  end if;

  select m.tenant_role, p.roles, p.is_active, t.status
    into v_tenant_role, v_roles, v_profile_active, v_tenant_status
  from public.tenant_memberships m
  join public.tenants t on t.id = m.tenant_id
  join public.tenant_user_access_profiles p
    on p.tenant_id = m.tenant_id and p.user_id = m.user_id
  where m.user_id = p_actor_user_id
    and m.tenant_id = p_tenant_id
    and m.is_active = true
  for share of m, t, p;

  if not found or v_profile_active is distinct from true or v_tenant_status <> 'active' then
    raise exception 'Payment actor or tenant is inactive';
  end if;
  if v_tenant_role <> 'superadmin' then
    if not ('Cashier' = any(coalesce(v_roles, '{}'::text[]))) then
      raise exception 'Cashier role is required for cash AP payment';
    end if;
    if not exists (
      select 1 from public.tenant_user_permission_overrides
      where tenant_id = p_tenant_id and user_id = p_actor_user_id
        and permission_key = 'payment.post' and effect = 'allow'
    ) then
      raise exception 'Explicit payment.post permission is required';
    end if;
  end if;

  select * into v_expense
  from public.expenses
  where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2
  for update;
  if not found or v_expense.status not in ('Menunggu Pembayaran', 'Partial') then
    raise exception 'AP is not awaiting payment';
  end if;

  select * into v_fund_request
  from public.fund_requests
  where id = p_fund_request_id
    and tenant_id = p_tenant_id
    and project_id = v_expense.project_id
    and status = 'Selesai'
  for update;
  if not found or v_fund_request.executed_amount is null then
    raise exception 'Selected fund request is not available for settlement';
  end if;

  if v_tenant_role <> 'superadmin' then
    select scope_mode, resource_ids into v_scope_mode, v_resource_ids
    from public.tenant_user_work_scopes
    where tenant_id = p_tenant_id and user_id = p_actor_user_id and dimension = 'project';
    if not found or v_scope_mode not in ('all', 'selected') then
      raise exception 'Cashier project scope is not configured';
    end if;
    if v_scope_mode = 'selected'
       and not (v_expense.project_id::text = any(coalesce(v_resource_ids, '{}'::text[]))) then
      raise exception 'AP project is outside Cashier work scope';
    end if;
  end if;

  select coalesce(sum(amount), 0) into v_paid
  from public.expense_payments
  where tenant_id = p_tenant_id and expense_id = p_expense_id and status = 'Posted';
  v_outstanding := v_expense.amount - v_paid;
  if v_outstanding <= 0 then raise exception 'AP has no outstanding balance'; end if;
  if p_amount > v_outstanding then raise exception 'Payment amount exceeds AP outstanding balance'; end if;

  select coalesce(sum(amount), 0) into v_allocated
  from public.expense_payments
  where tenant_id = p_tenant_id and fund_request_id = p_fund_request_id and status = 'Posted';
  v_fund_remaining := v_fund_request.executed_amount - v_allocated;
  if v_fund_remaining <= 0 then raise exception 'Selected fund request has already been fully settled'; end if;
  if p_amount > v_fund_remaining then raise exception 'Payment amount exceeds selected fund request remaining balance'; end if;

  select coalesce(sum(amount), 0) into v_balance
  from public.project_cash_ledger
  where tenant_id = p_tenant_id and project_id = v_expense.project_id;
  if v_balance < p_amount then raise exception 'Insufficient project cashier cash balance'; end if;

  insert into public.expense_payments(
    tenant_id, expense_id, payment_date, amount, payment_channel, payment_method,
    cashier_project_id, payment_reference, notes, status, created_by, fund_request_id
  ) values (
    p_tenant_id, p_expense_id, p_payment_date, p_amount, 'Cashier', 'Tunai',
    v_expense.project_id, nullif(btrim(p_payment_reference), ''),
    nullif(btrim(p_notes), ''), 'Posted', p_actor_user_id, p_fund_request_id
  ) returning id into v_payment_id;

  insert into public.expense_payment_evidence(
    tenant_id, expense_payment_id, object_path, original_file_name,
    mime_type, byte_size, sha256, uploaded_by
  ) values (
    p_tenant_id, v_payment_id, p_evidence_path, btrim(p_evidence_file_name),
    p_evidence_mime_type, p_evidence_byte_size, p_evidence_sha256, p_actor_user_id
  );

  insert into public.project_cash_ledger(
    tenant_id, project_id, fund_request_id, expense_id, purchase_payment_request_id,
    expense_payment_id, entry_type, amount, description, created_by
  ) values (
    p_tenant_id, v_expense.project_id, p_fund_request_id, null, null,
    v_payment_id, 'debit', -p_amount,
    'Settlement AP ' || v_expense.code || ' dari ' || v_fund_request.code, p_actor_user_id
  );

  v_new_paid := v_paid + p_amount;
  v_new_status := case when v_new_paid = v_expense.amount then 'Dibayar' else 'Partial' end;
  if v_new_status = 'Dibayar' then
    update public.expenses
    set status = 'Dibayar', paid_amount = amount, paid_at = now(),
        paid_by = p_actor_user_id, paid_method = 'Tunai',
        updated_at = now(), updated_by = p_actor_user_id
    where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2;
  else
    update public.expenses
    set status = 'Partial', paid_amount = null, paid_at = null,
        paid_by = null, paid_method = null,
        updated_at = now(), updated_by = p_actor_user_id
    where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2;
  end if;

  insert into public.audit_logs(
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'expense.ap_payment_posted', 'expense_payment',
    v_payment_id::text,
    jsonb_build_object(
      'expense_id', p_expense_id, 'expense_code', v_expense.code,
      'fund_request_id', p_fund_request_id, 'fund_request_code', v_fund_request.code,
      'payment_channel', 'Cashier', 'payment_method', 'Tunai',
      'payment_date', p_payment_date, 'amount', p_amount,
      'total_paid', v_new_paid, 'outstanding', v_expense.amount - v_new_paid,
      'status', v_new_status, 'project_id', v_expense.project_id,
      'evidence_file_name', btrim(p_evidence_file_name),
      'evidence_sha256', p_evidence_sha256
    )
  );
  return v_payment_id;
end;
$function$;

revoke all on function public.ap_post_cashier_payment_with_fund_settlement_and_audit(uuid,uuid,uuid,uuid,date,numeric,text,text,text,text,text,bigint,text) from public, anon, authenticated;
grant execute on function public.ap_post_cashier_payment_with_fund_settlement_and_audit(uuid,uuid,uuid,uuid,date,numeric,text,text,text,text,text,bigint,text) to service_role;
 then
    raise exception 'Payment evidence metadata is invalid';
  end if;
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'expense-payment-evidence' and name = p_evidence_path
  ) then
    raise exception 'Payment evidence file is missing from private storage';
  end if;

  select m.tenant_role, p.roles, p.is_active, t.status
    into v_tenant_role, v_roles, v_profile_active, v_tenant_status
  from public.tenant_memberships m
  join public.tenants t on t.id = m.tenant_id
  join public.tenant_user_access_profiles p
    on p.tenant_id = m.tenant_id and p.user_id = m.user_id
  where m.user_id = p_actor_user_id
    and m.tenant_id = p_tenant_id
    and m.is_active = true
  for share of m, t, p;

  if not found or v_profile_active is distinct from true or v_tenant_status <> 'active' then
    raise exception 'Payment actor or tenant is inactive';
  end if;
  if v_tenant_role <> 'superadmin' then
    if not ('Cashier' = any(coalesce(v_roles, '{}'::text[]))) then
      raise exception 'Cashier role is required for cash AP payment';
    end if;
    if not exists (
      select 1 from public.tenant_user_permission_overrides
      where tenant_id = p_tenant_id and user_id = p_actor_user_id
        and permission_key = 'payment.post' and effect = 'allow'
    ) then
      raise exception 'Explicit payment.post permission is required';
    end if;
  end if;

  select * into v_expense
  from public.expenses
  where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2
  for update;
  if not found or v_expense.status not in ('Menunggu Pembayaran', 'Partial') then
    raise exception 'AP is not awaiting payment';
  end if;

  select * into v_fund_request
  from public.fund_requests
  where id = p_fund_request_id
    and tenant_id = p_tenant_id
    and project_id = v_expense.project_id
    and status = 'Selesai'
  for update;
  if not found or v_fund_request.executed_amount is null then
    raise exception 'Selected fund request is not available for settlement';
  end if;

  if v_tenant_role <> 'superadmin' then
    select scope_mode, resource_ids into v_scope_mode, v_resource_ids
    from public.tenant_user_work_scopes
    where tenant_id = p_tenant_id and user_id = p_actor_user_id and dimension = 'project';
    if not found or v_scope_mode not in ('all', 'selected') then
      raise exception 'Cashier project scope is not configured';
    end if;
    if v_scope_mode = 'selected'
       and not (v_expense.project_id::text = any(coalesce(v_resource_ids, '{}'::text[]))) then
      raise exception 'AP project is outside Cashier work scope';
    end if;
  end if;

  select coalesce(sum(amount), 0) into v_paid
  from public.expense_payments
  where tenant_id = p_tenant_id and expense_id = p_expense_id and status = 'Posted';
  v_outstanding := v_expense.amount - v_paid;
  if v_outstanding <= 0 then raise exception 'AP has no outstanding balance'; end if;
  if p_amount > v_outstanding then raise exception 'Payment amount exceeds AP outstanding balance'; end if;

  select coalesce(sum(amount), 0) into v_allocated
  from public.expense_payments
  where tenant_id = p_tenant_id and fund_request_id = p_fund_request_id and status = 'Posted';
  v_fund_remaining := v_fund_request.executed_amount - v_allocated;
  if v_fund_remaining <= 0 then raise exception 'Selected fund request has already been fully settled'; end if;
  if p_amount > v_fund_remaining then raise exception 'Payment amount exceeds selected fund request remaining balance'; end if;

  select coalesce(sum(amount), 0) into v_balance
  from public.project_cash_ledger
  where tenant_id = p_tenant_id and project_id = v_expense.project_id;
  if v_balance < p_amount then raise exception 'Insufficient project cashier cash balance'; end if;

  insert into public.expense_payments(
    tenant_id, expense_id, payment_date, amount, payment_channel, payment_method,
    cashier_project_id, payment_reference, notes, status, created_by, fund_request_id
  ) values (
    p_tenant_id, p_expense_id, p_payment_date, p_amount, 'Cashier', 'Tunai',
    v_expense.project_id, nullif(btrim(p_payment_reference), ''),
    nullif(btrim(p_notes), ''), 'Posted', p_actor_user_id, p_fund_request_id
  ) returning id into v_payment_id;

  insert into public.expense_payment_evidence(
    tenant_id, expense_payment_id, object_path, original_file_name,
    mime_type, byte_size, sha256, uploaded_by
  ) values (
    p_tenant_id, v_payment_id, p_evidence_path, btrim(p_evidence_file_name),
    p_evidence_mime_type, p_evidence_byte_size, p_evidence_sha256, p_actor_user_id
  );

  insert into public.project_cash_ledger(
    tenant_id, project_id, fund_request_id, expense_id, purchase_payment_request_id,
    expense_payment_id, entry_type, amount, description, created_by
  ) values (
    p_tenant_id, v_expense.project_id, p_fund_request_id, null, null,
    v_payment_id, 'debit', -p_amount,
    'Settlement AP ' || v_expense.code || ' dari ' || v_fund_request.code, p_actor_user_id
  );

  v_new_paid := v_paid + p_amount;
  v_new_status := case when v_new_paid = v_expense.amount then 'Dibayar' else 'Partial' end;
  if v_new_status = 'Dibayar' then
    update public.expenses
    set status = 'Dibayar', paid_amount = amount, paid_at = now(),
        paid_by = p_actor_user_id, paid_method = 'Tunai',
        updated_at = now(), updated_by = p_actor_user_id
    where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2;
  else
    update public.expenses
    set status = 'Partial', paid_amount = null, paid_at = null,
        paid_by = null, paid_method = null,
        updated_at = now(), updated_by = p_actor_user_id
    where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2;
  end if;

  insert into public.audit_logs(
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'expense.ap_payment_posted', 'expense_payment',
    v_payment_id::text,
    jsonb_build_object(
      'expense_id', p_expense_id, 'expense_code', v_expense.code,
      'fund_request_id', p_fund_request_id, 'fund_request_code', v_fund_request.code,
      'payment_channel', 'Cashier', 'payment_method', 'Tunai',
      'payment_date', p_payment_date, 'amount', p_amount,
      'total_paid', v_new_paid, 'outstanding', v_expense.amount - v_new_paid,
      'status', v_new_status, 'project_id', v_expense.project_id,
      'evidence_file_name', btrim(p_evidence_file_name),
      'evidence_sha256', p_evidence_sha256
    )
  );
  return v_payment_id;
end;
$function$;

revoke all on function public.ap_post_cashier_payment_with_fund_settlement_and_audit(uuid,uuid,uuid,uuid,date,numeric,text,text,text,text,text,bigint,text) from public, anon, authenticated;
grant execute on function public.ap_post_cashier_payment_with_fund_settlement_and_audit(uuid,uuid,uuid,uuid,date,numeric,text,text,text,text,text,bigint,text) to service_role;
