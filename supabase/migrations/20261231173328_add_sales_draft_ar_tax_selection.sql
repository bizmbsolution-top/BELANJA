begin;

alter table public.sales_orders
  add column if not exists selected_ar_tax_component_ids uuid[] not null default '{}'::uuid[];

create or replace function public.create_sales_draft_with_audit(
  p_actor_user_id uuid,
  p_customer_id uuid,
  p_project_id uuid,
  p_destination text,
  p_sale_price_per_kg numeric,
  p_notes text,
  p_allocations jsonb,
  p_tax_component_ids uuid[]
) returns uuid
language plpgsql
set search_path to 'public','pg_temp'
as $function$
declare
  v_id uuid;
  v_alloc record;
  v_lot public.inventory_lots%rowtype;
  v_available numeric;
  v_unit_cost numeric;
  v_count integer;
  v_tax_count integer;
begin
  if not exists(select 1 from public.customers where id=p_customer_id and is_active) then raise exception 'Customer unavailable'; end if;
  if not exists(select 1 from public.projects where id=p_project_id and is_active) then raise exception 'Project unavailable'; end if;
  if length(btrim(coalesce(p_destination,''))) not between 2 and 500 then raise exception 'Invalid destination'; end if;
  if p_sale_price_per_kg is null or p_sale_price_per_kg<=0 then raise exception 'Invalid sale price'; end if;
  if p_allocations is null or jsonb_typeof(p_allocations)<>'array' or jsonb_array_length(p_allocations)<1 or jsonb_array_length(p_allocations)>100 then raise exception 'Select at least one Lot'; end if;
  if p_tax_component_ids is null or cardinality(p_tax_component_ids)>10 then raise exception 'Pilihan pajak transaksi tidak valid'; end if;
  if cardinality(p_tax_component_ids)<>(select count(distinct x) from unnest(p_tax_component_ids) x) then raise exception 'Pilihan pajak transaksi duplikat'; end if;
  select count(*) into v_tax_count
  from public.sales_invoice_deduction_components c
  join public.customer_tax_components l on l.tenant_id=c.tenant_id and l.component_id=c.id and l.customer_id=p_customer_id
  where c.tenant_id=(select tenant_id from public.customers where id=p_customer_id)
    and c.id=any(p_tax_component_ids) and c.is_active=true
    and c.customer_id is null and c.applies_to @> array['AR']::text[]
    and c.code in ('PPN','PPH21','PPH23','PPH4(2)','PPNBM','BM')
    and c.ar_tax_treatment in ('add','withhold');
  if v_tax_count<>cardinality(p_tax_component_ids) then raise exception 'Pajak harus aktif, tersedia untuk AR, dan dipilih pada Master Pelanggan'; end if;

  select count(*) into v_count from jsonb_to_recordset(p_allocations) as x(lot_id uuid,weight_kg numeric);
  if v_count<>(select count(distinct x.lot_id) from jsonb_to_recordset(p_allocations) as x(lot_id uuid,weight_kg numeric)) then raise exception 'Duplicate Lot selection'; end if;
  perform l.id from public.inventory_lots l join (select distinct x.lot_id from jsonb_to_recordset(p_allocations) as x(lot_id uuid,weight_kg numeric)) s on s.lot_id=l.id order by l.id for update of l;
  for v_alloc in select x.lot_id,x.weight_kg from jsonb_to_recordset(p_allocations) as x(lot_id uuid,weight_kg numeric) order by x.lot_id loop
    if v_alloc.weight_kg is null or v_alloc.weight_kg<=0 then raise exception 'Invalid allocated weight'; end if;
    select * into v_lot from public.inventory_lots where id=v_alloc.lot_id;
    if not found or v_lot.project_id<>p_project_id then raise exception 'Lot does not belong to selected Project'; end if;
    if not exists(select 1 from public.warehouse_projects where project_id=p_project_id and warehouse_id=v_lot.warehouse_id) then raise exception 'Lot Warehouse is not assigned to Project'; end if;
    if v_lot.is_problematic or v_lot.is_cancelled or v_lot.is_returned or exists(select 1 from public.purchase_receipts r where r.id=v_lot.source_receipt_id and r.status in ('Ditolak','Dibatalkan')) then raise exception 'Lot berstatus Reject/Ditolak, Karantina, Dibatalkan, atau sudah di-Return; tidak dapat ditambahkan ke Sales'; end if;
    select coalesce(sum(case when movement_type in ('sale_dispatch','issue','transfer_out','purchase_return') then -weight_kg else weight_kg end),0) into v_available from public.inventory_movements where lot_id=v_lot.id;
    if v_alloc.weight_kg>v_available then raise exception 'Allocated weight exceeds available Lot stock'; end if;
  end loop;

  insert into public.sales_orders(customer_id,project_id,destination,sale_price_per_kg,notes,selected_ar_tax_component_ids,created_by,updated_by)
  values(p_customer_id,p_project_id,btrim(p_destination),p_sale_price_per_kg,nullif(left(btrim(coalesce(p_notes,'')),1000),''),p_tax_component_ids,p_actor_user_id,p_actor_user_id)
  returning id into v_id;

  for v_alloc in select x.lot_id,x.weight_kg from jsonb_to_recordset(p_allocations) as x(lot_id uuid,weight_kg numeric) order by x.lot_id loop
    select * into v_lot from public.inventory_lots where id=v_alloc.lot_id;
    v_unit_cost:=v_lot.total_purchase_cost/v_lot.initial_weight_kg;
    insert into public.sales_order_lot_allocations(sales_order_id,lot_id,source_warehouse_id,category_id,allocated_weight_kg,grade_value,grade_unit,purchase_cost_per_kg,allocated_purchase_cost,created_by)
    values(v_id,v_lot.id,v_lot.warehouse_id,v_lot.category_id,v_alloc.weight_kg,v_lot.grade_value,v_lot.grade_unit,v_unit_cost,round(v_unit_cost*v_alloc.weight_kg,2),p_actor_user_id);
  end loop;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
  values(p_actor_user_id,'sales_draft.created','sales_order',v_id::text,jsonb_build_object('customer_id',p_customer_id,'project_id',p_project_id,'destination',btrim(p_destination),'sale_price_per_kg',p_sale_price_per_kg,'selected_ar_tax_component_ids',p_tax_component_ids,'allocations',p_allocations));
  return v_id;
end;
$function$;

revoke all on function public.create_sales_draft_with_audit(uuid,uuid,uuid,text,numeric,text,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.create_sales_draft_with_audit(uuid,uuid,uuid,text,numeric,text,jsonb,uuid[]) from public,anon,authenticated;
grant execute on function public.create_sales_draft_with_audit(uuid,uuid,uuid,text,numeric,text,jsonb,uuid[]) to service_role;

commit;
