-- AP simple bank transfer support.
-- Additive: cash payment RPC and project cash ledger behavior remain unchanged.
begin;

create unique index if not exists suppliers_tenant_id_id_uidx
  on public.suppliers(tenant_id, id);

create table if not exists public.supplier_bank_accounts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  supplier_id uuid not null,
  bank_name text not null,
  account_name text not null,
  account_number text not null,
  is_primary boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  constraint supplier_bank_accounts_supplier_fk
    foreign key (tenant_id, supplier_id)
    references public.suppliers(tenant_id, id) on delete restrict,
  constraint supplier_bank_accounts_bank_name_check
    check (length(btrim(bank_name)) between 2 and 100),
  constraint supplier_bank_accounts_account_name_check
    check (length(btrim(account_name)) between 2 and 160),
  constraint supplier_bank_accounts_account_number_check
    check (length(btrim(account_number)) between 3 and 60)
);

create index if not exists supplier_bank_accounts_supplier_idx
  on public.supplier_bank_accounts(tenant_id, supplier_id, is_active);

create unique index if not exists supplier_bank_accounts_one_primary_idx
  on public.supplier_bank_accounts(tenant_id, supplier_id)
  where is_primary = true and is_active = true;

alter table public.supplier_bank_accounts enable row level security;
revoke all on public.supplier_bank_accounts from public, anon, authenticated;
grant select, insert, update on public.supplier_bank_accounts to service_role;

alter table public.expense_payments
  add column if not exists supplier_bank_account_id uuid,
  add column if not exists source_bank_name text,
  add column if not exists source_account_name text,
  add column if not exists source_account_number text,
  add column if not exists recipient_bank_name text,
  add column if not exists recipient_account_name text,
  add column if not exists recipient_account_number text;

alter table public.expense_payments
  drop constraint if exists expense_payments_payment_method_check,
  add constraint expense_payments_payment_method_check
    check (payment_method = any (array['Tunai'::text, 'Transfer Bank'::text]));

alter table public.expense_payments
  add constraint expense_payments_supplier_bank_account_fk
  foreign key (supplier_bank_account_id)
  references public.supplier_bank_accounts(id) on delete restrict;

alter table public.expense_payments
  add constraint expense_payments_bank_snapshot_check check (
    (payment_method = 'Tunai'
      and supplier_bank_account_id is null
      and source_bank_name is null and source_account_name is null and source_account_number is null
      and recipient_bank_name is null and recipient_account_name is null and recipient_account_number is null)
    or
    (payment_method = 'Transfer Bank'
      and supplier_bank_account_id is not null
      and length(btrim(coalesce(source_bank_name, ''))) > 0
      and length(btrim(coalesce(source_account_name, ''))) > 0
      and length(btrim(coalesce(source_account_number, ''))) > 0
      and length(btrim(coalesce(recipient_bank_name, ''))) > 0
      and length(btrim(coalesce(recipient_account_name, ''))) > 0
      and length(btrim(coalesce(recipient_account_number, ''))) > 0)
  );

create or replace function public.ap_post_cashier_bank_payment_with_audit(
  p_expense_id uuid,
  p_actor_user_id uuid,
  p_tenant_id uuid,
  p_payment_date date,
  p_amount numeric,
  p_supplier_bank_account_id uuid,
  p_source_bank_name text,
  p_source_account_name text,
  p_source_account_number text,
  p_payment_reference text default null,
  p_notes text default null
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_expense public.expenses%rowtype;
  v_roles text[];
  v_tenant_role text;
  v_profile_active boolean;
  v_tenant_status text;
  v_scope_mode text;
  v_resource_ids text[];
  v_supplier_bank public.supplier_bank_accounts%rowtype;
  v_paid numeric;
  v_outstanding numeric;
  v_new_paid numeric;
  v_payment_id uuid;
  v_new_status text;
begin
  if p_expense_id is null or p_actor_user_id is null or p_tenant_id is null
     or p_supplier_bank_account_id is null then
    raise exception 'Payment context or recipient bank account is incomplete';
  end if;
  if p_payment_date is null or p_payment_date > current_date then
    raise exception 'Payment date is invalid';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Payment amount must be a positive whole Rupiah amount';
  end if;
  if length(btrim(coalesce(p_source_bank_name,''))) not between 2 and 100
     or length(btrim(coalesce(p_source_account_name,''))) not between 2 and 160
     or length(btrim(coalesce(p_source_account_number,''))) not between 3 and 60
     or length(coalesce(p_payment_reference,'')) > 160
     or length(coalesce(p_notes,'')) > 500 then
    raise exception 'Bank account details or payment notes are invalid';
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
      raise exception 'Cashier role is required for bank AP payment';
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
  if v_expense.recipient_supplier_id is null then
    raise exception 'AP must reference a supplier to use supplier bank transfer';
  end if;

  if not exists (
    select 1 from public.projects
    where id = v_expense.project_id and tenant_id = p_tenant_id and is_active = true
  ) then
    raise exception 'AP project is unavailable';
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

  select * into v_supplier_bank
  from public.supplier_bank_accounts
  where id = p_supplier_bank_account_id
    and tenant_id = p_tenant_id
    and supplier_id = v_expense.recipient_supplier_id
    and is_active = true
  for share;
  if not found then
    raise exception 'Supplier bank account is inactive or does not belong to this AP supplier';
  end if;

  select coalesce(sum(amount), 0) into v_paid
  from public.expense_payments
  where tenant_id = p_tenant_id and expense_id = p_expense_id and status = 'Posted';
  v_outstanding := v_expense.amount - v_paid;
  if v_outstanding <= 0 then raise exception 'AP has no outstanding balance'; end if;
  if p_amount > v_outstanding then raise exception 'Payment amount exceeds AP outstanding balance'; end if;

  insert into public.expense_payments(
    tenant_id, expense_id, payment_date, amount, payment_channel, payment_method,
    cashier_project_id, payment_reference, notes, status, created_by,
    supplier_bank_account_id, source_bank_name, source_account_name, source_account_number,
    recipient_bank_name, recipient_account_name, recipient_account_number
  ) values (
    p_tenant_id, p_expense_id, p_payment_date, p_amount, 'Cashier', 'Transfer Bank',
    v_expense.project_id, nullif(btrim(p_payment_reference), ''),
    nullif(btrim(p_notes), ''), 'Posted', p_actor_user_id,
    v_supplier_bank.id, btrim(p_source_bank_name), btrim(p_source_account_name),
    btrim(p_source_account_number), v_supplier_bank.bank_name,
    v_supplier_bank.account_name, v_supplier_bank.account_number
  ) returning id into v_payment_id;

  v_new_paid := v_paid + p_amount;
  v_new_status := case when v_new_paid = v_expense.amount then 'Dibayar' else 'Partial' end;

  if v_new_status = 'Dibayar' then
    update public.expenses
    set status = 'Dibayar', paid_amount = amount, paid_at = now(),
        paid_by = p_actor_user_id, paid_method = 'Transfer Bank',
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
      'payment_channel', 'Cashier', 'payment_method', 'Transfer Bank',
      'payment_date', p_payment_date, 'amount', p_amount,
      'total_paid', v_new_paid, 'outstanding', v_expense.amount - v_new_paid,
      'status', v_new_status, 'project_id', v_expense.project_id,
      'supplier_bank_account_id', v_supplier_bank.id,
      'source_bank_name', btrim(p_source_bank_name),
      'source_account_name', btrim(p_source_account_name),
      'source_account_number_last4', right(btrim(p_source_account_number), 4),
      'recipient_bank_name', v_supplier_bank.bank_name,
      'recipient_account_name', v_supplier_bank.account_name,
      'recipient_account_number_last4', right(v_supplier_bank.account_number, 4)
    )
  );

  return v_payment_id;
end;
$function$;

revoke all on function public.ap_post_cashier_bank_payment_with_audit(uuid,uuid,uuid,date,numeric,uuid,text,text,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.ap_post_cashier_bank_payment_with_audit(uuid,uuid,uuid,date,numeric,uuid,text,text,text,text,text)
  to service_role;

commit;
