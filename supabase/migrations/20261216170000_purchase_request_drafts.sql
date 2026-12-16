-- BELANJA: procurement purchase drafts (Staging-first)
begin;

do $$
declare v_def text;
begin
  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid = 'public.purchase_requests'::regclass
    and conname = 'purchase_requests_status_check';
  if v_def is null then raise exception 'purchase_requests_status_check not found'; end if;
  v_def := replace(v_def, '''Menunggu Barang''::text', '''Menunggu Barang''::text, ''Draft''::text');
  execute 'alter table public.purchase_requests drop constraint purchase_requests_status_check';
  execute 'alter table public.purchase_requests add constraint purchase_requests_status_check ' || v_def;
end $$;

do $$
declare v_def text;
begin
  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid = 'public.audit_logs'::regclass
    and conname = 'audit_logs_action_check';
  if v_def is null then raise exception 'audit_logs_action_check not found'; end if;
  v_def := replace(v_def, '''purchase_request.created''::text',
    '''purchase_request.created''::text, ''purchase_request.draft_saved''::text, ''purchase_request.submitted''::text');
  execute 'alter table public.audit_logs drop constraint audit_logs_action_check';
  execute 'alter table public.audit_logs add constraint audit_logs_action_check ' || v_def;
end $$;

create or replace function public.create_purchase_request_draft_with_audit(
  p_actor_user_id uuid,
  p_request_date date,
  p_project_id uuid,
  p_supplier_id uuid,
  p_warehouse_id uuid,
  p_category_id uuid,
  p_estimated_weight_kg numeric,
  p_estimated_value numeric,
  p_price_per_kg numeric,
  p_notes text
) returns uuid
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare v_id uuid;
begin
  if p_actor_user_id is null or p_request_date is null
    or p_estimated_weight_kg is null or p_estimated_weight_kg <= 0
    or p_estimated_value is null or p_estimated_value < 0 or p_estimated_value > 100
    or p_price_per_kg is null or p_price_per_kg <= 0 then
    raise exception 'Data draft pembelian tidak valid';
  end if;
  if not exists(select 1 from public.projects where id=p_project_id and is_active) then raise exception 'Project unavailable'; end if;
  if not exists(select 1 from public.suppliers where id=p_supplier_id and is_active) then raise exception 'Supplier unavailable'; end if;
  if not exists(select 1 from public.purchase_categories where id=p_category_id and is_active) then raise exception 'Category unavailable'; end if;
  if not exists(select 1 from public.warehouses w join public.warehouse_projects wp on wp.warehouse_id=w.id where w.id=p_warehouse_id and w.is_active and wp.project_id=p_project_id) then raise exception 'Warehouse is not assigned to Project'; end if;

  insert into public.purchase_requests(
    request_date, project_id, supplier_id, warehouse_id, category_id,
    estimated_weight_kg, estimated_value, price_per_kg, notes, status, created_by, updated_by
  ) values (
    p_request_date, p_project_id, p_supplier_id, p_warehouse_id, p_category_id,
    p_estimated_weight_kg, p_estimated_value, p_price_per_kg,
    nullif(left(btrim(coalesce(p_notes,'')),1000),''), 'Draft', p_actor_user_id, p_actor_user_id
  ) returning id into v_id;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
  values(p_actor_user_id,'purchase_request.draft_saved','purchase_request',v_id::text,
    jsonb_build_object('status','Draft','project_id',p_project_id,'supplier_id',p_supplier_id,
      'warehouse_id',p_warehouse_id,'category_id',p_category_id,'estimated_weight_kg',p_estimated_weight_kg,
      'estimated_value',p_estimated_value,'price_per_kg',p_price_per_kg));
  return v_id;
end;
$function$;

create or replace function public.submit_purchase_request_draft_with_audit(
  p_purchase_request_id uuid,
  p_actor_user_id uuid
) returns void
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare v_po public.purchase_requests%rowtype;
begin
  if p_actor_user_id is null then raise exception 'Actor tidak valid'; end if;
  select * into v_po from public.purchase_requests where id=p_purchase_request_id for update;
  if not found or v_po.status <> 'Draft' then raise exception 'Draft tidak tersedia atau sudah dikirim'; end if;
  update public.purchase_requests
    set status='Menunggu Barang', updated_at=now(), updated_by=p_actor_user_id
    where id=v_po.id and tenant_id=v_po.tenant_id;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,'purchase_request.submitted','purchase_request',v_po.id::text,
    jsonb_build_object('status','Draft'),
    jsonb_build_object('status','Menunggu Barang','code',v_po.code));
end;
$function$;

revoke all on function public.create_purchase_request_draft_with_audit(uuid,date,uuid,uuid,uuid,uuid,numeric,numeric,numeric,text) from public, anon, authenticated;
revoke all on function public.submit_purchase_request_draft_with_audit(uuid,uuid) from public, anon, authenticated;
grant execute on function public.create_purchase_request_draft_with_audit(uuid,date,uuid,uuid,uuid,uuid,numeric,numeric,numeric,text) to service_role;
grant execute on function public.submit_purchase_request_draft_with_audit(uuid,uuid) to service_role;

commit;
