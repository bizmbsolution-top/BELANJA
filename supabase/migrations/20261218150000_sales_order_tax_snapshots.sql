begin;

alter table public.sales_orders
  add column if not exists tax_additions_amount numeric not null default 0,
  add column if not exists tax_deductions_amount numeric not null default 0;

create table if not exists public.sales_order_tax_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  sales_order_id uuid not null,
  component_id uuid not null,
  code_snapshot text not null,
  name_snapshot text not null,
  tax_type text not null check (tax_type in ('PPN','PPH','OTHER')),
  tax_direction text not null check (tax_direction in ('output','input','withholding','collection')),
  calculation_method text not null check (calculation_method in ('percent','fixed')),
  calculation_value numeric not null check (calculation_value >= 0),
  base_amount numeric not null check (base_amount >= 0),
  tax_amount numeric not null check (tax_amount >= 0),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint sales_order_tax_lines_order_fk
    foreign key (tenant_id,sales_order_id) references public.sales_orders(tenant_id,id) on delete cascade,
  constraint sales_order_tax_lines_component_fk
    foreign key (tenant_id,component_id) references public.sales_invoice_deduction_components(tenant_id,id) on delete restrict,
  constraint sales_order_tax_lines_unique unique (tenant_id,sales_order_id,component_id)
);

create index if not exists sales_order_tax_lines_order_idx
  on public.sales_order_tax_lines(tenant_id,sales_order_id);
create index if not exists sales_order_tax_lines_component_idx
  on public.sales_order_tax_lines(tenant_id,component_id);

alter table public.sales_order_tax_lines enable row level security;
drop policy if exists sales_order_tax_lines_tenant_member_select on public.sales_order_tax_lines;
create policy sales_order_tax_lines_tenant_member_select
  on public.sales_order_tax_lines for select to authenticated
  using (exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id
    where m.user_id=(select auth.uid()) and m.tenant_id=sales_order_tax_lines.tenant_id
      and m.is_active=true and t.status='active'
  ));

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
  p_sales_order_id uuid,
  p_actor_user_id uuid,
  p_received_weight_kg numeric,
  p_final_grade_value numeric,
  p_final_grade_unit text,
  p_final_price_per_kg numeric,
  p_ba_number text,
  p_ba_date date,
  p_discrepancy_notes text,
  p_payment_terms_days integer,
  p_tax_component_ids uuid[]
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

  if coalesce(cardinality(p_tax_component_ids),0)>10 then raise exception 'At most 10 tax components may be applied'; end if;
  select count(distinct x) into v_tax_count
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) x;
  if coalesce(cardinality(p_tax_component_ids),0)<>v_tax_count then
    raise exception 'Duplicate tax component selection';
  end if;
  if exists (
    select 1 from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
    where not exists (
      select 1 from public.customer_tax_components a
      join public.sales_invoice_deduction_components c
        on c.tenant_id=a.tenant_id and c.id=a.component_id
      where a.tenant_id=v_order.tenant_id and a.customer_id=v_order.customer_id
        and a.component_id=selected.id and c.is_active
        and c.applies_to @> array['AR']::text[]
        and c.tax_direction in ('output','withholding','collection')
    )
  ) then raise exception 'Selected tax is not active or is not assigned to this customer for AR'; end if;

  v_amount:=round(p_received_weight_kg*p_final_price_per_kg,2);
  v_due_date:=p_ba_date+p_payment_terms_days;

  select
    coalesce(sum(case when c.tax_direction in ('output','collection')
      then case when c.calculation_method='percent' then round(v_amount*c.default_value/100,2) else c.default_value end else 0 end),0),
    coalesce(sum(case when c.tax_direction='withholding'
      then case when c.calculation_method='percent' then round(v_amount*c.default_value/100,2) else c.default_value end else 0 end),0),
    count(*),
    count(*) filter(where c.tax_type='PPH' and c.tax_direction='withholding')
  into v_additions,v_deductions,v_tax_count,v_pph_count
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c
    on c.tenant_id=v_order.tenant_id and c.id=selected.id;

  if v_deductions>v_amount+v_additions then raise exception 'Tax deductions exceed invoice amount'; end if;
  v_initial_ar:=round(v_amount+v_additions-v_deductions,2);

  if v_pph_count=1 and v_tax_count=1 then
    select c.id,c.default_value,
      case when c.calculation_method='percent' then round(v_amount*c.default_value/100,2) else null end
    into v_pph_component_id,v_pph_rate,v_pph_amount
    from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
    join public.sales_invoice_deduction_components c
      on c.tenant_id=v_order.tenant_id and c.id=selected.id
    where c.tax_type='PPH' and c.tax_direction='withholding' and c.calculation_method='percent';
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
    calculation_method,calculation_value,base_amount,tax_amount,created_by
  )
  select v_order.tenant_id,p_sales_order_id,c.id,c.code,c.name,c.tax_type,c.tax_direction,
    c.calculation_method,c.default_value,v_amount,
    case when c.calculation_method='percent' then round(v_amount*c.default_value/100,2) else c.default_value end,
    p_actor_user_id
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c
    on c.tenant_id=v_order.tenant_id and c.id=selected.id;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,'sales.finalized','sales_order',p_sales_order_id::text,
    jsonb_build_object('status','Dikirim','dispatched_weight_kg',v_order.dispatched_weight_kg),
    jsonb_build_object('status','Selesai','received_weight_kg',p_received_weight_kg,
      'final_grade_value',p_final_grade_value,'final_grade_unit',btrim(p_final_grade_unit),
      'final_price_per_kg',p_final_price_per_kg,'gross_amount',v_amount,
      'tax_applied',v_tax_count>0,'tax_additions_amount',v_additions,
      'tax_deductions_amount',v_deductions,'tax_lines',v_tax_count,
      'initial_ar_amount',v_initial_ar,'payment_terms_days',p_payment_terms_days,
      'due_date',v_due_date,'ba_number',btrim(p_ba_number),'ba_date',p_ba_date,
      'purchase_cost',round(v_cost,2),'gross_profit_before_receipts',round(v_initial_ar-v_cost,2),
      'discrepancy_notes',nullif(btrim(coalesce(p_discrepancy_notes,'')),'')));
  return p_sales_order_id;
end;
$function$;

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
begin
  return public.finalize_sales_order_with_audit(
    p_sales_order_id,p_actor_user_id,p_received_weight_kg,p_final_grade_value,p_final_grade_unit,
    p_final_price_per_kg,p_ba_number,p_ba_date,p_discrepancy_notes,p_payment_terms_days,array[]::uuid[]
  );
end;
$function$;

commit;
