begin;

-- Keep the existing AR balance invariant while making tax selection optional.
update public.sales_orders set tax_deductions_amount=coalesce(pph_amount,0)
where initial_ar_amount is not null and tax_deductions_amount=0 and coalesce(pph_amount,0)>0;

alter table public.sales_orders
  drop constraint if exists sales_orders_ar_amounts_check;
alter table public.sales_orders
  add constraint sales_orders_ar_amounts_check check (
    (
      initial_ar_amount is null
      and pph_component_id is null and pph_rate is null and pph_amount is null
      and due_date is null and payment_terms_days is null
      and tax_additions_amount = 0 and tax_deductions_amount = 0
    )
    or
    (
      initial_ar_amount is not null and initial_ar_amount >= 0
      and final_amount is not null and due_date is not null and ba_date is not null
      and payment_terms_days is not null and due_date = ba_date + payment_terms_days
      and tax_additions_amount >= 0 and tax_deductions_amount >= 0
      and initial_ar_amount = round(final_amount + tax_additions_amount - tax_deductions_amount, 2)
      and (
        (pph_component_id is null and pph_rate is null and pph_amount is null)
        or
        (pph_component_id is not null and pph_rate between 0 and 100
          and pph_amount is not null and pph_amount >= 0 and pph_amount <= final_amount
          and pph_amount = round(final_amount * pph_rate / 100, 2))
      )
    )
  );

create or replace function public.finalize_sales_order_with_audit(
  p_sales_order_id uuid, p_actor_user_id uuid, p_received_weight_kg numeric,
  p_final_grade_value numeric, p_final_grade_unit text, p_final_price_per_kg numeric,
  p_ba_number text, p_ba_date date, p_discrepancy_notes text,
  p_payment_terms_days integer, p_tax_component_ids uuid[]
)
returns uuid
language plpgsql
security definer
set search_path to 'public','pg_temp'
as $function$
declare
  v_order public.sales_orders%rowtype;
  v_cost numeric;
  v_amount numeric;
  v_due_date date;
  v_additions numeric := 0;
  v_deductions numeric := 0;
  v_initial_ar numeric := 0;
  v_tax_count integer := 0;
  v_pph_count integer := 0;
  v_pph_component_id uuid := null;
  v_pph_rate numeric := null;
  v_pph_amount numeric := null;
begin
  select * into v_order from public.sales_orders where id=p_sales_order_id for update;
  if not found then raise exception 'Sales order not found'; end if;
  if not exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id and t.status='active'
    where m.tenant_id=v_order.tenant_id and m.user_id=p_actor_user_id and m.is_active=true
      and (m.tenant_role='superadmin' or (
        exists (select 1 from public.tenant_user_access_profiles ap
          where ap.tenant_id=v_order.tenant_id and ap.user_id=p_actor_user_id
            and ap.is_active=true and ap.roles @> array['Sales']::text[])
        and exists (select 1 from public.tenant_user_permission_overrides po
          where po.tenant_id=v_order.tenant_id and po.user_id=p_actor_user_id
            and po.permission_key='transaction.post_recognition' and po.effect='allow')
      ))
  ) then raise exception 'Active Sales membership and transaction.post_recognition permission are required'; end if;
  if v_order.status<>'Dikirim' then raise exception 'Only dispatched sales can be finalized'; end if;
  if p_received_weight_kg is null or p_received_weight_kg<=0 or p_received_weight_kg>v_order.dispatched_weight_kg then raise exception 'Invalid buyer received weight'; end if;
  if p_final_grade_value is null or p_final_grade_value<0 or length(btrim(coalesce(p_final_grade_unit,''))) not between 1 and 20 then raise exception 'Invalid final grade'; end if;
  if p_final_price_per_kg is null or p_final_price_per_kg<=0 then raise exception 'Invalid final sale price'; end if;
  if length(btrim(coalesce(p_ba_number,''))) not between 1 and 100 or p_ba_date is null then raise exception 'BA number and date are required'; end if;
  if p_payment_terms_days is null or p_payment_terms_days<0 or p_payment_terms_days>3650 then raise exception 'TOP must be an integer from 0 to 3650 days'; end if;
  if length(coalesce(p_discrepancy_notes,''))>1000 then raise exception 'Discrepancy notes too long'; end if;
  if not exists(select 1 from public.sales_order_documents where sales_order_id=p_sales_order_id and document_type='buyer_ba') then raise exception 'Buyer BA document is required'; end if;

  if coalesce(cardinality(p_tax_component_ids),0)>10 then raise exception 'At most 10 tax components may be applied'; end if;
  select count(distinct x) into v_tax_count from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) x;
  if coalesce(cardinality(p_tax_component_ids),0)<>v_tax_count then raise exception 'Duplicate tax component selection'; end if;
  if exists (
    select 1 from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
    where not exists (
      select 1 from public.customer_tax_components a
      join public.sales_invoice_deduction_components c on c.tenant_id=a.tenant_id and c.id=a.component_id
      where a.tenant_id=v_order.tenant_id and a.customer_id=v_order.customer_id
        and a.component_id=selected.id and c.is_active and c.applies_to @> array['AR']::text[]
        and c.ar_tax_treatment in ('add','withhold')
    )
  ) then raise exception 'Selected tax is not active or is not assigned to this customer for AR'; end if;

  v_amount:=round(p_received_weight_kg*p_final_price_per_kg,2);
  v_due_date:=p_ba_date+p_payment_terms_days;
  select
    coalesce(sum(case when c.ar_tax_treatment='add' then
      case when c.calculation_method='percent' then round(v_amount*c.default_value/100,2) else c.default_value end else 0 end),0),
    coalesce(sum(case when c.ar_tax_treatment='withhold' then
      case when c.calculation_method='percent' then round(v_amount*c.default_value/100,2) else c.default_value end else 0 end),0),
    count(*),
    count(*) filter(where c.tax_type='PPH' and c.ar_tax_treatment='withhold')
  into v_additions,v_deductions,v_tax_count,v_pph_count
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c on c.tenant_id=v_order.tenant_id and c.id=selected.id;
  if v_deductions>v_amount+v_additions then raise exception 'Tax deductions exceed invoice amount'; end if;
  v_initial_ar:=round(v_amount+v_additions-v_deductions,2);

  if v_pph_count=1 and v_tax_count=1 then
    select c.id,c.default_value,round(v_amount*c.default_value/100,2)
    into v_pph_component_id,v_pph_rate,v_pph_amount
    from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
    join public.sales_invoice_deduction_components c on c.tenant_id=v_order.tenant_id and c.id=selected.id
    where c.tax_type='PPH' and c.ar_tax_treatment='withhold' and c.calculation_method='percent';
  end if;

  select coalesce(sum(allocated_purchase_cost),0) into v_cost
  from public.sales_order_lot_allocations where sales_order_id=p_sales_order_id;
  update public.sales_orders set status='Selesai',received_weight_kg=p_received_weight_kg,
    final_grade_value=p_final_grade_value,final_grade_unit=btrim(p_final_grade_unit),
    final_price_per_kg=p_final_price_per_kg,final_amount=v_amount,ba_number=btrim(p_ba_number),
    ba_date=p_ba_date,discrepancy_notes=nullif(btrim(coalesce(p_discrepancy_notes,'')),''),
    payment_terms_days=p_payment_terms_days,pph_component_id=v_pph_component_id,
    pph_rate=v_pph_rate,pph_amount=v_pph_amount,tax_additions_amount=v_additions,
    tax_deductions_amount=v_deductions,initial_ar_amount=v_initial_ar,due_date=v_due_date,
    finalized_at=now(),finalized_by=p_actor_user_id,updated_at=now(),updated_by=p_actor_user_id
  where id=p_sales_order_id;

  delete from public.sales_order_tax_lines where tenant_id=v_order.tenant_id and sales_order_id=p_sales_order_id;
  insert into public.sales_order_tax_lines(
    tenant_id,sales_order_id,component_id,code_snapshot,name_snapshot,tax_type,tax_direction,
    ar_tax_treatment,ap_tax_treatment,calculation_method,calculation_value,base_amount,tax_amount,created_by
  )
  select v_order.tenant_id,p_sales_order_id,c.id,c.code,c.name,c.tax_type,c.tax_direction,
    c.ar_tax_treatment,c.ap_tax_treatment,c.calculation_method,c.default_value,v_amount,
    case when c.calculation_method='percent' then round(v_amount*c.default_value/100,2) else c.default_value end,
    p_actor_user_id
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c on c.tenant_id=v_order.tenant_id and c.id=selected.id;

  insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(v_order.tenant_id,p_actor_user_id,'sales.finalized','sales_order',p_sales_order_id::text,
    jsonb_build_object('status','Dikirim','dispatched_weight_kg',v_order.dispatched_weight_kg),
    jsonb_build_object('status','Selesai','received_weight_kg',p_received_weight_kg,
      'final_grade_value',p_final_grade_value,'final_grade_unit',btrim(p_final_grade_unit),
      'final_price_per_kg',p_final_price_per_kg,'gross_amount',v_amount,
      'tax_applied',v_tax_count>0,'tax_additions_amount',v_additions,'tax_deductions_amount',v_deductions,
      'tax_lines',v_tax_count,'initial_ar_amount',v_initial_ar,'payment_terms_days',p_payment_terms_days,
      'due_date',v_due_date,'ba_number',btrim(p_ba_number),'ba_date',p_ba_date,
      'purchase_cost',round(v_cost,2),'gross_profit_before_receipts',round(v_initial_ar-v_cost,2),
      'discrepancy_notes',nullif(btrim(coalesce(p_discrepancy_notes,'')),'')));
  return p_sales_order_id;
end;
$function$;

create or replace function public.finalize_sales_order_with_audit(
  p_sales_order_id uuid,p_actor_user_id uuid,p_received_weight_kg numeric,p_final_grade_value numeric,
  p_final_grade_unit text,p_final_price_per_kg numeric,p_ba_number text,p_ba_date date,
  p_discrepancy_notes text,p_payment_terms_days integer
)
returns uuid language plpgsql security definer
set search_path to 'public','pg_temp'
as $function$
begin
  return public.finalize_sales_order_with_audit(p_sales_order_id,p_actor_user_id,p_received_weight_kg,
    p_final_grade_value,p_final_grade_unit,p_final_price_per_kg,p_ba_number,p_ba_date,
    p_discrepancy_notes,p_payment_terms_days,array[]::uuid[]);
end;
$function$;

-- AP settlement supports both additions and withholdings. The cash ledger records
-- the net amount actually transferred; tax lines retain the gross calculation snapshot.
create or replace function public.pay_purchase_payment_with_audit(
  p_payment_request_id uuid,p_actor_user_id uuid,p_tax_component_ids uuid[]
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
  v_additions numeric := 0;
  v_withheld numeric := 0;
  v_net numeric := 0;
  v_tax_count integer := 0;
begin
  select * into v_payment from public.purchase_payment_requests where id=p_payment_request_id for update;
  if not found or v_payment.status<>'Menunggu Pembayaran' then raise exception 'Payment request is not awaiting payment'; end if;
  if not exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id and t.status='active'
    where m.tenant_id=v_payment.tenant_id and m.user_id=p_actor_user_id and m.is_active=true)
    then raise exception 'Active tenant membership required'; end if;
  if not exists(select 1 from public.purchase_payment_documents where payment_request_id=p_payment_request_id)
    then raise exception 'Transfer evidence required'; end if;

  select * into v_receipt from public.purchase_receipts where id=v_payment.receipt_id and tenant_id=v_payment.tenant_id;
  if not found then raise exception 'Receipt not found'; end if;
  select * into v_request from public.purchase_requests where id=v_receipt.purchase_request_id and tenant_id=v_receipt.tenant_id;
  if not found then raise exception 'Purchase request not found'; end if;

  if coalesce(cardinality(p_tax_component_ids),0)>10 then raise exception 'At most 10 tax components may be applied'; end if;
  select count(distinct x) into v_tax_count from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) x;
  if coalesce(cardinality(p_tax_component_ids),0)<>v_tax_count then raise exception 'Duplicate tax component selection'; end if;
  if exists (
    select 1 from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
    where not exists (
      select 1 from public.sales_invoice_deduction_components c
      where c.tenant_id=v_payment.tenant_id and c.id=selected.id and c.is_active
        and c.applies_to @> array['AP']::text[] and c.ap_tax_treatment in ('add','withhold')
        and selected.id = any(coalesce(v_request.ap_tax_component_ids,array[]::uuid[]))
    )
  ) then raise exception 'Selected tax is not active or is not assigned to this supplier for AP'; end if;

  select
    coalesce(sum(case when c.ap_tax_treatment='add' then
      case when c.calculation_method='percent' then round(coalesce(v_receipt.gross_purchase_amount,v_payment.amount)*c.default_value/100,2) else c.default_value end else 0 end),0),
    coalesce(sum(case when c.ap_tax_treatment='withhold' then
      case when c.calculation_method='percent' then round(v_payment.amount*c.default_value/100,2) else c.default_value end else 0 end),0)
  into v_additions,v_withheld
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c on c.tenant_id=v_payment.tenant_id and c.id=selected.id;

  if v_withheld>v_payment.amount+v_additions then raise exception 'Withholding tax exceeds supplier payment amount'; end if;
  v_net:=round(v_payment.amount+v_additions-v_withheld,2);
  perform 1 from public.projects where id=v_request.project_id and is_active for update;
  if not found then raise exception 'Project unavailable'; end if;
  select coalesce(sum(amount),0) into v_balance from public.project_cash_ledger
    where tenant_id=v_payment.tenant_id and project_id=v_request.project_id;
  if v_balance<v_net then raise exception 'Insufficient project cash balance'; end if;

  update public.purchase_payment_requests set status='Lunas',paid_amount=amount,
    tax_withheld_amount=v_withheld,tax_added_amount=v_additions,net_paid_amount=v_net,
    paid_at=now(),paid_by=p_actor_user_id,payment_method='Transfer'
  where id=p_payment_request_id and tenant_id=v_payment.tenant_id;

  if v_net>0 then
    insert into public.project_cash_ledger(tenant_id,project_id,purchase_payment_request_id,entry_type,amount,description,created_by)
    values(v_payment.tenant_id,v_request.project_id,p_payment_request_id,'debit',-v_net,
      'Pembayaran Pembelian '||v_request.code||' / '||v_receipt.code,p_actor_user_id);
  end if;

  delete from public.purchase_payment_tax_lines where tenant_id=v_payment.tenant_id
    and purchase_payment_request_id=p_payment_request_id;
  insert into public.purchase_payment_tax_lines(
    tenant_id,purchase_payment_request_id,component_id,code_snapshot,name_snapshot,tax_type,tax_direction,
    ar_tax_treatment,ap_tax_treatment,calculation_method,calculation_value,base_amount,tax_amount,created_by
  )
  select v_payment.tenant_id,p_payment_request_id,c.id,c.code,c.name,c.tax_type,c.tax_direction,
    c.ar_tax_treatment,c.ap_tax_treatment,c.calculation_method,c.default_value,
    case when c.ap_tax_treatment='add' then coalesce(v_receipt.gross_purchase_amount,v_payment.amount) else v_payment.amount end,
    case when c.calculation_method='percent' then round((case when c.ap_tax_treatment='add' then coalesce(v_receipt.gross_purchase_amount,v_payment.amount) else v_payment.amount end)*c.default_value/100,2) else c.default_value end,
    p_actor_user_id
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c on c.tenant_id=v_payment.tenant_id and c.id=selected.id;

  insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,after_data)
  values(v_payment.tenant_id,p_actor_user_id,'purchase_payment.paid','purchase_payment_request',
    p_payment_request_id::text,jsonb_build_object('gross_amount',v_payment.amount,
    'tax_added_amount',v_additions,'tax_withheld_amount',v_withheld,'net_paid_amount',v_net,
    'tax_lines',v_tax_count,'project_id',v_request.project_id,'purchase_request_id',v_request.id,
    'receipt_id',v_receipt.id,'paid_at',now(),'project_balance_before',v_balance,
    'project_balance_after',v_balance-v_net));
end;
$function$;

create or replace function public.pay_purchase_payment_with_audit(p_payment_request_id uuid,p_actor_user_id uuid)
returns void language plpgsql security definer
set search_path to 'public','pg_temp'
as $function$
begin
  perform public.pay_purchase_payment_with_audit(p_payment_request_id,p_actor_user_id,array[]::uuid[]);
end;
$function$;

-- RPCs are server-only. Application server uses the service role after session checks.
revoke all on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer,uuid[]) from public, anon, authenticated;
revoke all on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer) from public, anon, authenticated;
revoke all on function public.pay_purchase_payment_with_audit(uuid,uuid,uuid[]) from public, anon, authenticated;
revoke all on function public.pay_purchase_payment_with_audit(uuid,uuid) from public, anon, authenticated;
grant execute on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer,uuid[]) to service_role;
grant execute on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer) to service_role;
grant execute on function public.pay_purchase_payment_with_audit(uuid,uuid,uuid[]) to service_role;
grant execute on function public.pay_purchase_payment_with_audit(uuid,uuid) to service_role;

commit;
