-- AR foundation: buyer BA creates receivable; receipts are independent and may be partial.
begin;

alter table public.sales_orders
  add column if not exists payment_terms_days integer,
  add column if not exists pph_component_id uuid references public.sales_invoice_deduction_components(id),
  add column if not exists pph_rate numeric(12,6),
  add column if not exists pph_amount numeric(18,2),
  add column if not exists initial_ar_amount numeric(18,2),
  add column if not exists due_date date;

alter table public.sales_orders
  add constraint sales_orders_tenant_id_id_key unique (tenant_id,id);

alter table public.sales_orders
  add constraint sales_orders_payment_terms_days_check
  check (payment_terms_days is null or payment_terms_days between 0 and 3650),
  add constraint sales_orders_ar_amounts_check
  check (
    (
      initial_ar_amount is null and pph_component_id is null and pph_rate is null
      and pph_amount is null and due_date is null and payment_terms_days is null
    )
    or
    (
      initial_ar_amount is not null and initial_ar_amount >= 0
      and pph_component_id is not null
      and pph_rate is not null and pph_rate between 0 and 100
      and pph_amount is not null and pph_amount >= 0
      and final_amount is not null and pph_amount <= final_amount
      and initial_ar_amount = round(final_amount - pph_amount, 2)
      and pph_amount = round(final_amount * pph_rate / 100, 2)
      and due_date is not null and ba_date is not null
      and payment_terms_days is not null
      and due_date = ba_date + payment_terms_days
    )
  );

create table if not exists public.sales_order_receipts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  request_id uuid not null,
  sales_order_id uuid not null,
  amount numeric(18,2) not null check (amount > 0 and amount = round(amount, 2)),
  received_at timestamptz not null,
  payment_method text not null check (payment_method in ('Transfer','Tunai')),
  payment_reference text,
  notes text,
  evidence_storage_path text,
  evidence_file_name text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint sales_order_receipts_tenant_order_fkey
    foreign key (tenant_id,sales_order_id)
    references public.sales_orders(tenant_id,id) on delete cascade,
  constraint sales_order_receipts_tenant_request_key unique (tenant_id,request_id)
);
create index if not exists sales_order_receipts_tenant_order_time_idx
  on public.sales_order_receipts(tenant_id,sales_order_id,received_at desc);
create index if not exists sales_order_receipts_tenant_time_idx
  on public.sales_order_receipts(tenant_id,received_at desc);

alter table public.sales_order_receipts enable row level security;
revoke all on public.sales_order_receipts from anon, authenticated;
grant all on public.sales_order_receipts to service_role;

alter table public.finance_cash_ledger drop constraint if exists finance_cash_ledger_entry_source_check;
alter table public.finance_cash_ledger add constraint finance_cash_ledger_entry_source_check
check (
  ((entry_type = 'opening_balance') and (source_type = 'opening_balance') and (source_id is null))
  or ((entry_type = 'credit') and (source_type = any(array['sales_order_settlement','sales_order_receipt','project_cash_reversal','bank_ap_payment_reversal'])))
  or ((entry_type = 'debit') and (source_type = any(array['fund_request','bank_ap_payment'])))
);
alter table public.finance_cash_ledger drop constraint if exists finance_cash_ledger_source_type_check;
alter table public.finance_cash_ledger add constraint finance_cash_ledger_source_type_check
check (source_type = any(array['opening_balance','fund_request','sales_order_settlement','sales_order_receipt','project_cash_reversal','bank_ap_payment','bank_ap_payment_reversal']));

create or replace function public.record_sales_order_receipt(
  p_sales_order_id uuid,
  p_actor_user_id uuid,
  p_amount numeric,
  p_received_at timestamptz,
  p_payment_method text,
  p_payment_reference text,
  p_notes text,
  p_evidence_storage_path text,
  p_evidence_file_name text,
  p_request_id uuid
) returns uuid
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_order public.sales_orders%rowtype;
  v_received numeric(18,2);
  v_outstanding numeric(18,2);
  v_receipt_id uuid;
  v_existing public.sales_order_receipts%rowtype;
begin
  select * into v_order from public.sales_orders
  where id=p_sales_order_id for update;
  if not found or v_order.status <> 'Selesai' then
    raise exception 'Final buyer BA not found';
  end if;
  if v_order.initial_ar_amount is null or v_order.due_date is null then
    raise exception 'AR has not been initialized for this BA';
  end if;
  if not exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id and t.status='active'
    where m.tenant_id=v_order.tenant_id and m.user_id=p_actor_user_id and m.is_active=true
      and (
        m.tenant_role='superadmin'
        or (
          exists (
            select 1 from public.tenant_user_access_profiles ap
            where ap.tenant_id=v_order.tenant_id and ap.user_id=p_actor_user_id
              and ap.is_active=true and ap.roles @> array['Finance']::text[]
          )
          and exists (
            select 1 from public.tenant_user_permission_overrides po
            where po.tenant_id=v_order.tenant_id and po.user_id=p_actor_user_id
              and po.permission_key='payment.post' and po.effect='allow'
          )
        )
      )
  ) then raise exception 'Active Finance membership and payment.post permission are required'; end if;
  if p_request_id is null then raise exception 'Receipt request ID is required'; end if;
  if p_amount is null or p_amount <= 0 or p_amount<>round(p_amount,2) then raise exception 'Receipt amount must be positive and have at most two decimals'; end if;
  if p_received_at is null then raise exception 'Receipt date is required'; end if;
  if p_payment_method is null or p_payment_method not in ('Transfer','Tunai') then raise exception 'Invalid payment method'; end if;
  if p_evidence_storage_path is null
     or p_evidence_storage_path not like v_order.tenant_id::text||'/'||v_order.id::text||'/%'
     or p_evidence_file_name is null or length(btrim(p_evidence_file_name))=0
     or length(p_evidence_file_name)>255 then
    raise exception 'Valid receipt evidence is required';
  end if;

  select * into v_existing
  from public.sales_order_receipts
  where tenant_id=v_order.tenant_id and request_id=p_request_id;
  if found then
    if v_existing.sales_order_id<>v_order.id
       or v_existing.amount<>round(p_amount,2)
       or v_existing.received_at<>p_received_at
       or v_existing.payment_method<>p_payment_method
       or v_existing.payment_reference is distinct from nullif(btrim(coalesce(p_payment_reference,'')),'')
       or v_existing.notes is distinct from nullif(btrim(coalesce(p_notes,'')),'') then
      raise exception 'Receipt request ID was already used with different data';
    end if;
    return v_existing.id;
  end if;

  select coalesce(sum(amount),0) into v_received
  from public.sales_order_receipts
  where tenant_id=v_order.tenant_id and sales_order_id=v_order.id;
  v_outstanding := round(v_order.initial_ar_amount-v_received,2);
  if p_amount > v_outstanding then raise exception 'Receipt exceeds outstanding AR'; end if;

  insert into public.sales_order_receipts(
    tenant_id,request_id,sales_order_id,amount,received_at,payment_method,
    payment_reference,notes,evidence_storage_path,evidence_file_name,created_by
  ) values (
    v_order.tenant_id,p_request_id,v_order.id,round(p_amount,2),p_received_at,p_payment_method,
    nullif(btrim(coalesce(p_payment_reference,'')),''),nullif(btrim(coalesce(p_notes,'')),''), 
    p_evidence_storage_path,p_evidence_file_name,p_actor_user_id
  ) returning id into v_receipt_id;

  insert into public.finance_cash_ledger(
    tenant_id,entry_type,amount,transaction_at,description,reference_code,source_type,source_id,created_by
  ) values (
    v_order.tenant_id,'credit',round(p_amount,2),p_received_at,
    'Penerimaan piutang BA '||coalesce(v_order.ba_number,v_order.code),
    v_order.ba_number,'sales_order_receipt',v_receipt_id,p_actor_user_id
  );

  -- Reuse the established audit action/entity pair. The tenant-isolation trigger
  -- resolves tenant_id for entity_type='sales_order'; new entity types require
  -- an explicit trigger-map migration and must not be introduced implicitly.
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,'sales.settlement_received','sales_order',v_order.id::text,
    jsonb_build_object('outstanding_before',v_outstanding),
    jsonb_build_object('receipt_id',v_receipt_id,'amount',round(p_amount,2),
      'received_at',p_received_at,'outstanding_after',round(v_outstanding-p_amount,2)));
  return v_receipt_id;
end;
$function$;

revoke all on function public.record_sales_order_receipt(uuid,uuid,numeric,timestamptz,text,text,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.record_sales_order_receipt(uuid,uuid,numeric,timestamptz,text,text,text,text,text,uuid) to service_role;

create or replace function public.finalize_sales_order_with_audit(
  p_sales_order_id uuid,
  p_actor_user_id uuid,
  p_received_weight_kg numeric,
  p_final_grade_value numeric,
  p_final_grade_unit text,
  p_final_price_per_kg numeric,
  p_ba_number text,
  p_ba_date date,
  p_discrepancy_notes text,
  p_payment_terms_days integer
) returns uuid
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_order public.sales_orders%rowtype;
  v_cost numeric;
  v_amount numeric;
  v_pph public.sales_invoice_deduction_components%rowtype;
  v_pph_count integer;
  v_pph_amount numeric(18,2);
  v_initial_ar numeric(18,2);
  v_due_date date;
begin
  select * into v_order from public.sales_orders where id=p_sales_order_id for update;
  if not found then raise exception 'Sales order not found'; end if;
  if not exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id and t.status='active'
    where m.tenant_id=v_order.tenant_id and m.user_id=p_actor_user_id and m.is_active=true
      and (
        m.tenant_role='superadmin'
        or (
          exists (
            select 1 from public.tenant_user_access_profiles ap
            where ap.tenant_id=v_order.tenant_id and ap.user_id=p_actor_user_id
              and ap.is_active=true and ap.roles @> array['Sales']::text[]
          )
          and exists (
            select 1 from public.tenant_user_permission_overrides po
            where po.tenant_id=v_order.tenant_id and po.user_id=p_actor_user_id
              and po.permission_key='transaction.post_recognition' and po.effect='allow'
          )
        )
      )
  ) then raise exception 'Active Sales membership and transaction.post_recognition permission are required'; end if;
  if v_order.status<>'Dikirim' then raise exception 'Only dispatched sales can be finalized'; end if;
  if p_received_weight_kg is null or p_received_weight_kg<=0 or p_received_weight_kg>v_order.dispatched_weight_kg then raise exception 'Invalid buyer received weight'; end if;
  if p_final_grade_value is null or p_final_grade_value<0 or length(btrim(coalesce(p_final_grade_unit,''))) not between 1 and 20 then raise exception 'Invalid final grade'; end if;
  if p_final_price_per_kg is null or p_final_price_per_kg<=0 then raise exception 'Invalid final sale price'; end if;
  if length(btrim(coalesce(p_ba_number,''))) not between 1 and 100 or p_ba_date is null then raise exception 'BA number and date are required'; end if;
  if p_payment_terms_days is null or p_payment_terms_days<0 or p_payment_terms_days>3650 then raise exception 'TOP must be an integer from 0 to 3650 days'; end if;
  if length(coalesce(p_discrepancy_notes,''))>1000 then raise exception 'Discrepancy notes too long'; end if;
  if not exists(select 1 from public.sales_order_documents where sales_order_id=p_sales_order_id and document_type='buyer_ba') then raise exception 'Buyer BA document is required'; end if;

  select count(*) into v_pph_count
  from public.sales_invoice_deduction_components c
  where c.tenant_id=v_order.tenant_id and c.is_active=true and upper(c.code)='PPH'
    and (c.customer_id=v_order.customer_id or c.customer_id is null);
  if v_pph_count=0 then raise exception 'PPh wajib belum dikonfigurasi untuk pelanggan ini. Hubungi Owner.'; end if;

  select c.* into v_pph
  from public.sales_invoice_deduction_components c
  where c.tenant_id=v_order.tenant_id and c.is_active=true and upper(c.code)='PPH'
    and (c.customer_id=v_order.customer_id or c.customer_id is null)
  order by (c.customer_id is not null) desc
  limit 1;
  if exists (
    select 1 from public.sales_invoice_deduction_components c
    where c.tenant_id=v_order.tenant_id and c.is_active=true and upper(c.code)='PPH'
      and c.customer_id is not distinct from v_pph.customer_id
      and (c.customer_id=v_order.customer_id or c.customer_id is null)
    having count(*)>1
  ) then raise exception 'Konfigurasi PPh ganda. Minta Owner merapikan master PPh.'; end if;
  if v_pph.calculation_method<>'percent' or v_pph.default_value is null or v_pph.default_value<0 or v_pph.default_value>100 then
    raise exception 'Konfigurasi PPh harus berupa persentase yang valid.';
  end if;

  select coalesce(sum(allocated_purchase_cost),0) into v_cost
  from public.sales_order_lot_allocations where sales_order_id=p_sales_order_id;
  v_amount:=round(p_received_weight_kg*p_final_price_per_kg,2);
  v_pph_amount:=round(v_amount*v_pph.default_value/100,2);
  v_initial_ar:=round(v_amount-v_pph_amount,2);
  v_due_date:=p_ba_date+p_payment_terms_days;

  update public.sales_orders set status='Selesai',received_weight_kg=p_received_weight_kg,
    final_grade_value=p_final_grade_value,final_grade_unit=btrim(p_final_grade_unit),
    final_price_per_kg=p_final_price_per_kg,final_amount=v_amount,ba_number=btrim(p_ba_number),
    ba_date=p_ba_date,discrepancy_notes=nullif(btrim(coalesce(p_discrepancy_notes,'')),''),
    payment_terms_days=p_payment_terms_days,pph_component_id=v_pph.id,pph_rate=v_pph.default_value,
    pph_amount=v_pph_amount,initial_ar_amount=v_initial_ar,due_date=v_due_date,
    finalized_at=now(),finalized_by=p_actor_user_id,updated_at=now(),updated_by=p_actor_user_id
  where id=p_sales_order_id;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,'sales.finalized','sales_order',p_sales_order_id::text,
    jsonb_build_object('status','Dikirim','dispatched_weight_kg',v_order.dispatched_weight_kg),
    jsonb_build_object('status','Selesai','received_weight_kg',p_received_weight_kg,
      'final_grade_value',p_final_grade_value,'final_grade_unit',btrim(p_final_grade_unit),
      'final_price_per_kg',p_final_price_per_kg,'gross_amount',v_amount,'pph_component_id',v_pph.id,
      'pph_rate',v_pph.default_value,'pph_amount',v_pph_amount,'initial_ar_amount',v_initial_ar,
      'payment_terms_days',p_payment_terms_days,'due_date',v_due_date,
      'ba_number',btrim(p_ba_number),'ba_date',p_ba_date,'purchase_cost',round(v_cost,2),
      'gross_profit_before_receipts',round(v_amount-v_cost,2),
      'discrepancy_notes',nullif(btrim(coalesce(p_discrepancy_notes,'')),'')));
  return p_sales_order_id;
end;
$function$;

revoke all on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer) from public,anon,authenticated;
grant execute on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer) to service_role;

-- The legacy overload must not remain callable by service_role: it finalizes a BA without mandatory PPh/TOP snapshots.
revoke all on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text) from public,anon,authenticated,service_role;
commit;
