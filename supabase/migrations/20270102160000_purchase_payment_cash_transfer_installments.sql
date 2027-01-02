begin;

create table if not exists public.purchase_payment_transactions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  payment_request_id uuid not null references public.purchase_payment_requests(id) on delete restrict,
  amount numeric(18,2) not null check (amount > 0),
  payment_method text not null check (payment_method in ('Tunai','Transfer')),
  paid_at timestamptz not null,
  source_bank_account text,
  supplier_bank_account_id uuid,
  supplier_bank_name text,
  supplier_account_name text,
  supplier_account_number text,
  transfer_reference text,
  tax_component_ids uuid[] not null default '{}',
  tax_added_amount numeric(18,2) not null default 0,
  tax_withheld_amount numeric(18,2) not null default 0,
  net_paid_amount numeric(18,2) not null default 0,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  constraint purchase_payment_transactions_tenant_id_id_key unique(tenant_id,id),
  constraint purchase_payment_transactions_method_fields_check check (
    (payment_method='Tunai' and supplier_bank_account_id is null and source_bank_account is null and transfer_reference is null)
    or
    (payment_method='Transfer' and supplier_bank_account_id is not null and length(trim(coalesce(source_bank_account,'')))>0)
  )
);

create index if not exists purchase_payment_transactions_request_idx
  on public.purchase_payment_transactions(tenant_id,payment_request_id,paid_at desc);

alter table public.purchase_payment_transactions enable row level security;
revoke all on public.purchase_payment_transactions from anon,authenticated;
grant select,insert,update,delete on public.purchase_payment_transactions to service_role;

alter table public.purchase_payment_documents
  add column if not exists transaction_id uuid;

do $$
begin
  if not exists(select 1 from pg_constraint where conname='purchase_payment_documents_transaction_fk') then
    alter table public.purchase_payment_documents
      add constraint purchase_payment_documents_transaction_fk
      foreign key(transaction_id) references public.purchase_payment_transactions(id) on delete set null;
  end if;
end $$;

create or replace function public.pay_purchase_payment_with_audit(
  p_payment_request_id uuid,
  p_actor_user_id uuid,
  p_amount numeric,
  p_payment_method text,
  p_paid_at timestamptz,
  p_source_bank_account text default null,
  p_supplier_bank_account_id uuid default null,
  p_transfer_reference text default null,
  p_tax_component_ids uuid[] default '{}'
) returns uuid
language plpgsql
security definer
set search_path=public,pg_temp
as $function$
declare
  v_payment public.purchase_payment_requests%rowtype;
  v_receipt public.purchase_receipts%rowtype;
  v_request public.purchase_requests%rowtype;
  v_supplier_account public.supplier_bank_accounts%rowtype;
  v_balance numeric := 0;
  v_paid_before numeric := 0;
  v_additions numeric := 0;
  v_withheld numeric := 0;
  v_net numeric := 0;
  v_transaction_id uuid;
  v_tax_count integer := 0;
begin
  if p_amount is null or p_amount<=0 then raise exception 'Payment amount must be greater than zero'; end if;
  if p_payment_method not in ('Tunai','Transfer') then raise exception 'Invalid payment method'; end if;
  if p_paid_at is null then raise exception 'Payment date is required'; end if;

  select * into v_payment from public.purchase_payment_requests
    where id=p_payment_request_id for update;
  if not found or v_payment.status<>'Menunggu Pembayaran' then
    raise exception 'Payment request is not awaiting payment';
  end if;
  if not exists(select 1 from public.tenant_memberships m join public.tenants t
    on t.id=m.tenant_id and t.status='active'
    where m.tenant_id=v_payment.tenant_id and m.user_id=p_actor_user_id and m.is_active=true) then
    raise exception 'Active tenant membership required';
  end if;

  select * into v_receipt from public.purchase_receipts
    where id=v_payment.receipt_id and tenant_id=v_payment.tenant_id;
  if not found then raise exception 'Receipt not found'; end if;
  select * into v_request from public.purchase_requests
    where id=v_receipt.purchase_request_id and tenant_id=v_receipt.tenant_id;
  if not found then raise exception 'Purchase request not found'; end if;

  v_paid_before:=coalesce(v_payment.paid_amount,0);
  if p_amount>v_payment.amount-v_paid_before+0.01 then
    raise exception 'Payment exceeds remaining supplier bill';
  end if;

  if p_payment_method='Transfer' then
    if length(trim(coalesce(p_source_bank_account,'')))=0 then
      raise exception 'Source company bank account is required for transfer';
    end if;
    select * into v_supplier_account from public.supplier_bank_accounts
      where id=p_supplier_bank_account_id and tenant_id=v_payment.tenant_id
        and supplier_id=v_request.supplier_id and is_active=true;
    if not found then raise exception 'Active supplier bank account is required'; end if;
    if not exists(select 1 from public.purchase_payment_documents
      where payment_request_id=p_payment_request_id) then
      raise exception 'Transfer evidence required';
    end if;
  elsif p_supplier_bank_account_id is not null or p_source_bank_account is not null
      or p_transfer_reference is not null then
    raise exception 'Bank details are only allowed for transfer';
  end if;

  if coalesce(cardinality(p_tax_component_ids),0)>10 then
    raise exception 'At most 10 tax components may be applied';
  end if;
  select count(distinct x) into v_tax_count
    from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) x;
  if coalesce(cardinality(p_tax_component_ids),0)<>v_tax_count then
    raise exception 'Duplicate tax component selection';
  end if;
  if exists (
    select 1 from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
    where not exists (
      select 1 from public.sales_invoice_deduction_components c
      where c.tenant_id=v_payment.tenant_id and c.id=selected.id and c.is_active
        and c.applies_to @> array['AP']::text[]
        and c.ap_tax_treatment in ('add','withhold')
        and selected.id=any(coalesce(v_request.ap_tax_component_ids,array[]::uuid[]))
    )
  ) then raise exception 'Selected tax is not active or assigned to this PO'; end if;

  select
    coalesce(sum(case when c.ap_tax_treatment='add' then
      case when c.calculation_method='percent' then round(p_amount*c.default_value/100,2)
      else c.default_value end else 0 end),0),
    coalesce(sum(case when c.ap_tax_treatment='withhold' then
      case when c.calculation_method='percent' then round(p_amount*c.default_value/100,2)
      else c.default_value end else 0 end),0)
  into v_additions,v_withheld
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c
    on c.tenant_id=v_payment.tenant_id and c.id=selected.id;

  if v_withheld>p_amount+v_additions then raise exception 'Withholding exceeds payment amount'; end if;
  v_net:=round(p_amount+v_additions-v_withheld,2);

  if p_payment_method='Tunai' then
    perform 1 from public.projects where id=v_request.project_id
      and tenant_id=v_payment.tenant_id and is_active for update;
    if not found then raise exception 'Project unavailable'; end if;
    select coalesce(sum(amount),0) into v_balance
      from public.project_cash_ledger
      where tenant_id=v_payment.tenant_id and project_id=v_request.project_id;
    if v_balance<v_net then raise exception 'Insufficient project cash balance'; end if;
  end if;

  insert into public.purchase_payment_transactions(
    tenant_id,payment_request_id,amount,payment_method,paid_at,
    source_bank_account,supplier_bank_account_id,supplier_bank_name,
    supplier_account_name,supplier_account_number,transfer_reference,
    tax_component_ids,tax_added_amount,tax_withheld_amount,net_paid_amount,created_by
  ) values (
    v_payment.tenant_id,p_payment_request_id,p_amount,p_payment_method,p_paid_at,
    nullif(trim(p_source_bank_account),''),p_supplier_bank_account_id,
    case when p_payment_method='Transfer' then v_supplier_account.bank_name end,
    case when p_payment_method='Transfer' then v_supplier_account.account_name end,
    case when p_payment_method='Transfer' then v_supplier_account.account_number end,
    nullif(trim(p_transfer_reference),''),
    coalesce(p_tax_component_ids,array[]::uuid[]),v_additions,v_withheld,v_net,p_actor_user_id
  ) returning id into v_transaction_id;

  if p_payment_method='Tunai' and v_net>0 then
    insert into public.project_cash_ledger(
      tenant_id,project_id,purchase_payment_request_id,entry_type,amount,description,created_by
    ) values (
      v_payment.tenant_id,v_request.project_id,p_payment_request_id,'debit',-v_net,
      'Pembayaran Tunai Pembelian '||v_request.code||' / '||v_receipt.code,p_actor_user_id
    );
  end if;

  update public.purchase_payment_documents set transaction_id=v_transaction_id
    where payment_request_id=p_payment_request_id and transaction_id is null
      and p_payment_method='Transfer';

  update public.purchase_payment_requests set
    paid_amount=v_paid_before+p_amount,
    tax_added_amount=coalesce(tax_added_amount,0)+v_additions,
    tax_withheld_amount=coalesce(tax_withheld_amount,0)+v_withheld,
    net_paid_amount=coalesce(net_paid_amount,0)+v_net,
    status=case when v_paid_before+p_amount>=amount-0.01 then 'Lunas' else 'Menunggu Pembayaran' end,
    paid_at=case when v_paid_before+p_amount>=amount-0.01 then p_paid_at else null end,
    paid_by=p_actor_user_id,
    payment_method=case when v_paid_before=0 then p_payment_method
      when payment_method=p_payment_method then p_payment_method else 'Campuran' end
  where id=p_payment_request_id and tenant_id=v_payment.tenant_id;

  insert into public.audit_logs(
    tenant_id,actor_user_id,action,entity_type,entity_id,after_data
  ) values (
    v_payment.tenant_id,p_actor_user_id,'purchase_payment.installment_paid',
    'purchase_payment_request',p_payment_request_id::text,
    jsonb_build_object('transaction_id',v_transaction_id,'amount',p_amount,
      'payment_method',p_payment_method,'paid_at',p_paid_at,
      'tax_added_amount',v_additions,'tax_withheld_amount',v_withheld,
      'net_paid_amount',v_net,'remaining_amount',v_payment.amount-v_paid_before-p_amount,
      'project_balance_before',v_balance,
      'project_balance_after',case when p_payment_method='Tunai' then v_balance-v_net else v_balance end)
  );
  return v_transaction_id;
end;
$function$;

revoke all on function public.pay_purchase_payment_with_audit(uuid,uuid,numeric,text,timestamptz,text,uuid,text,uuid[]) from public,anon,authenticated;
grant execute on function public.pay_purchase_payment_with_audit(uuid,uuid,numeric,text,timestamptz,text,uuid,text,uuid[]) to service_role;

commit;