begin;

create unique index if not exists purchase_payment_requests_tenant_id_id_uidx
  on public.purchase_payment_requests(tenant_id,id);

alter table public.purchase_payment_requests
  add column if not exists tax_withheld_amount numeric not null default 0,
  add column if not exists net_paid_amount numeric not null default 0;

update public.purchase_payment_requests
set net_paid_amount=coalesce(paid_amount,0)
where status='Lunas' and net_paid_amount=0 and coalesce(paid_amount,0)>0;

create table if not exists public.purchase_payment_tax_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  purchase_payment_request_id uuid not null,
  component_id uuid not null,
  code_snapshot text not null,
  name_snapshot text not null,
  tax_type text not null check (tax_type in ('PPH','PPN','OTHER')),
  tax_direction text not null check (tax_direction in ('withholding','output','input','collection')),
  calculation_method text not null check (calculation_method in ('percent','fixed')),
  calculation_value numeric not null check (calculation_value >= 0),
  base_amount numeric not null check (base_amount >= 0),
  tax_amount numeric not null check (tax_amount >= 0),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint purchase_payment_tax_lines_payment_fk
    foreign key (tenant_id,purchase_payment_request_id) references public.purchase_payment_requests(tenant_id,id) on delete cascade,
  constraint purchase_payment_tax_lines_component_fk
    foreign key (tenant_id,component_id) references public.sales_invoice_deduction_components(tenant_id,id) on delete restrict,
  constraint purchase_payment_tax_lines_unique unique (tenant_id,purchase_payment_request_id,component_id)
);

create index if not exists purchase_payment_tax_lines_payment_idx
  on public.purchase_payment_tax_lines(tenant_id,purchase_payment_request_id);

alter table public.purchase_payment_tax_lines enable row level security;
drop policy if exists purchase_payment_tax_lines_tenant_member_select on public.purchase_payment_tax_lines;
create policy purchase_payment_tax_lines_tenant_member_select
  on public.purchase_payment_tax_lines for select to authenticated
  using (exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id
    where m.user_id=(select auth.uid()) and m.tenant_id=purchase_payment_tax_lines.tenant_id
      and m.is_active=true and t.status='active'
  ));

create or replace function public.pay_purchase_payment_with_audit(
  p_payment_request_id uuid,
  p_actor_user_id uuid,
  p_tax_component_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_payment public.purchase_payment_requests%rowtype;
  v_receipt public.purchase_receipts%rowtype;
  v_request public.purchase_requests%rowtype;
  v_balance numeric;
  v_tax_amount numeric := 0;
  v_net_amount numeric := 0;
  v_tax_count integer := 0;
begin
  select * into v_payment
  from public.purchase_payment_requests
  where id=p_payment_request_id
  for update;

  if not found or v_payment.status<>'Menunggu Pembayaran' then
    raise exception 'Payment request is not awaiting payment';
  end if;

  if not exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id and t.status='active'
    where m.tenant_id=v_payment.tenant_id and m.user_id=p_actor_user_id and m.is_active=true
  ) then raise exception 'Active tenant membership required'; end if;

  if not exists (
    select 1 from public.purchase_payment_documents
    where payment_request_id=p_payment_request_id
  ) then raise exception 'Transfer evidence required'; end if;

  select * into v_receipt
  from public.purchase_receipts
  where id=v_payment.receipt_id and tenant_id=v_payment.tenant_id;
  if not found then raise exception 'Receipt not found'; end if;

  select * into v_request
  from public.purchase_requests
  where id=v_receipt.purchase_request_id and tenant_id=v_receipt.tenant_id;
  if not found then raise exception 'Purchase request not found'; end if;

  if coalesce(cardinality(p_tax_component_ids),0)>10 then raise exception 'At most 10 tax components may be applied'; end if;
  select count(distinct x) into v_tax_count
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) x;
  if coalesce(cardinality(p_tax_component_ids),0)<>v_tax_count then raise exception 'Duplicate tax component selection'; end if;

  if exists (
    select 1 from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
    where not exists (
      select 1 from public.supplier_tax_components a
      join public.sales_invoice_deduction_components c on c.tenant_id=a.tenant_id and c.id=a.component_id
      where a.tenant_id=v_payment.tenant_id and a.supplier_id=v_request.supplier_id
        and a.component_id=selected.id and c.is_active
        and c.applies_to @> array['AP']::text[]
        and c.tax_type='PPH' and c.tax_direction='withholding'
    )
  ) then raise exception 'Selected withholding tax is not active or is not assigned to this supplier for AP'; end if;

  select coalesce(sum(case when c.calculation_method='percent'
    then round(v_payment.amount*c.default_value/100,2) else c.default_value end),0)
  into v_tax_amount
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c
    on c.tenant_id=v_payment.tenant_id and c.id=selected.id;

  if v_tax_amount>v_payment.amount then raise exception 'Withholding tax exceeds supplier payment amount'; end if;
  v_net_amount:=round(v_payment.amount-v_tax_amount,2);

  perform 1 from public.projects where id=v_request.project_id and is_active for update;
  if not found then raise exception 'Project unavailable'; end if;

  select coalesce(sum(amount),0) into v_balance
  from public.project_cash_ledger
  where tenant_id=v_payment.tenant_id and project_id=v_request.project_id;

  if v_balance<v_net_amount then raise exception 'Insufficient project cash balance'; end if;

  update public.purchase_payment_requests
  set status='Lunas',paid_amount=amount,tax_withheld_amount=v_tax_amount,
      net_paid_amount=v_net_amount,paid_at=now(),paid_by=p_actor_user_id,payment_method='Transfer'
  where id=p_payment_request_id and tenant_id=v_payment.tenant_id;

  if v_net_amount>0 then
    insert into public.project_cash_ledger(
      tenant_id,project_id,purchase_payment_request_id,entry_type,amount,description,created_by
    ) values (
      v_payment.tenant_id,v_request.project_id,p_payment_request_id,'debit',-v_net_amount,
      'Pembayaran Pembelian '||v_request.code||' / '||v_receipt.code,p_actor_user_id
    );
  end if;

  delete from public.purchase_payment_tax_lines
  where tenant_id=v_payment.tenant_id and purchase_payment_request_id=p_payment_request_id;
  insert into public.purchase_payment_tax_lines(
    tenant_id,purchase_payment_request_id,component_id,code_snapshot,name_snapshot,tax_type,tax_direction,
    calculation_method,calculation_value,base_amount,tax_amount,created_by
  )
  select v_payment.tenant_id,p_payment_request_id,c.id,c.code,c.name,c.tax_type,c.tax_direction,
    c.calculation_method,c.default_value,v_payment.amount,
    case when c.calculation_method='percent' then round(v_payment.amount*c.default_value/100,2) else c.default_value end,
    p_actor_user_id
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c
    on c.tenant_id=v_payment.tenant_id and c.id=selected.id;

  insert into public.audit_logs(
    tenant_id,actor_user_id,action,entity_type,entity_id,after_data
  ) values (
    v_payment.tenant_id,p_actor_user_id,'purchase_payment.paid',
    'purchase_payment_request',p_payment_request_id::text,
    jsonb_build_object('gross_amount',v_payment.amount,'tax_withheld_amount',v_tax_amount,
      'net_paid_amount',v_net_amount,'tax_lines',v_tax_count,'project_id',v_request.project_id,
      'purchase_request_id',v_request.id,'receipt_id',v_receipt.id,'paid_at',now(),
      'project_balance_before',v_balance,'project_balance_after',v_balance-v_net_amount)
  );
end;
$function$;

create or replace function public.pay_purchase_payment_with_audit(
  p_payment_request_id uuid,
  p_actor_user_id uuid
)
returns void
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
begin
  perform public.pay_purchase_payment_with_audit(p_payment_request_id,p_actor_user_id,array[]::uuid[]);
end;
$function$;

commit;
