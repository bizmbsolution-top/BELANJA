begin;

-- AR finalization must not infer or force tax from the customer master.
-- Tax will be attached only from explicit transaction-level selections.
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

  select coalesce(sum(allocated_purchase_cost),0) into v_cost
  from public.sales_order_lot_allocations where sales_order_id=p_sales_order_id;
  v_amount:=round(p_received_weight_kg*p_final_price_per_kg,2);
  v_due_date:=p_ba_date+p_payment_terms_days;

  update public.sales_orders set status='Selesai',received_weight_kg=p_received_weight_kg,
    final_grade_value=p_final_grade_value,final_grade_unit=btrim(p_final_grade_unit),
    final_price_per_kg=p_final_price_per_kg,final_amount=v_amount,ba_number=btrim(p_ba_number),
    ba_date=p_ba_date,discrepancy_notes=nullif(btrim(coalesce(p_discrepancy_notes,'')),''),
    payment_terms_days=p_payment_terms_days,pph_component_id=null,pph_rate=null,
    pph_amount=null,initial_ar_amount=v_amount,due_date=v_due_date,
    finalized_at=now(),finalized_by=p_actor_user_id,updated_at=now(),updated_by=p_actor_user_id
  where id=p_sales_order_id;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,'sales.finalized','sales_order',p_sales_order_id::text,
    jsonb_build_object('status','Dikirim','dispatched_weight_kg',v_order.dispatched_weight_kg),
    jsonb_build_object('status','Selesai','received_weight_kg',p_received_weight_kg,
      'final_grade_value',p_final_grade_value,'final_grade_unit',btrim(p_final_grade_unit),
      'final_price_per_kg',p_final_price_per_kg,'gross_amount',v_amount,
      'tax_applied',false,'initial_ar_amount',v_amount,
      'payment_terms_days',p_payment_terms_days,'due_date',v_due_date,
      'ba_number',btrim(p_ba_number),'ba_date',p_ba_date,'purchase_cost',round(v_cost,2),
      'gross_profit_before_receipts',round(v_amount-v_cost,2),
      'discrepancy_notes',nullif(btrim(coalesce(p_discrepancy_notes,'')),'')));
  return p_sales_order_id;
end;
$function$;

commit;
