-- Keep the movement constraint aligned with stock calculations and existing
-- inventory movement semantics. issue and transfer_out are valid outbound movements.
alter table public.inventory_movements
  drop constraint if exists inventory_movements_movement_type_check;
alter table public.inventory_movements
  add constraint inventory_movements_movement_type_check
  check (movement_type = any (array[
    'receipt'::text,
    'sale_dispatch'::text,
    'issue'::text,
    'transfer_out'::text,
    'purchase_return'::text
  ]));

-- Treat every physically received kilogram as stock.
-- The rejected/quarantined portion remains in the Lot and is blocked from Sales.
-- Supplier payable is based on the full received weight; only Posted Return creates credit.

create or replace function public.complete_purchase_receipt_with_credit_split_audit(
  p_receipt_id uuid,
  p_actor_user_id uuid,
  p_accepted_weight_kg numeric,
  p_rejected_weight_kg numeric,
  p_rejection_reason text,
  p_supplier_credit_id uuid default null
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_receipt public.purchase_receipts%rowtype;
  v_request public.purchase_requests%rowtype;
  v_credit public.purchase_return_supplier_credits%rowtype;
  v_payment_id uuid;
  v_lot_id uuid;
  v_lot_code text;
  v_total_weight numeric;
  v_gross_cost numeric;
  v_credit_applied numeric := 0;
  v_net_cost numeric;
  v_quarantine_id uuid;
  v_reason text := left(btrim(coalesce(p_rejection_reason,'')),1000);
begin
  select * into v_receipt from public.purchase_receipts where id=p_receipt_id for update;
  if not found or v_receipt.status<>'Draft' then raise exception 'Receipt is not editable'; end if;
  if not exists(select 1 from public.purchase_receipt_documents where receipt_id=p_receipt_id and evidence_type='weight') then raise exception 'Weight evidence required'; end if;
  if not exists(select 1 from public.purchase_receipt_documents where receipt_id=p_receipt_id and evidence_type='value') then raise exception 'Value evidence required'; end if;
  select * into v_request
  from public.purchase_requests
  where id=v_receipt.purchase_request_id
  for update;
  if not found or v_request.status<>'Menunggu Barang' then
    raise exception 'Purchase request is not open';
  end if;

  -- The privileged RPC independently verifies the actor and tenant.
  -- Do not rely only on the calling Server Action because service_role bypasses RLS.
  if v_receipt.tenant_id is null or v_request.tenant_id is distinct from v_receipt.tenant_id then
    raise exception 'Receipt and purchase request tenant mismatch';
  end if;

  if not exists (
    select 1
    from public.tenant_memberships m
    join public.tenants t
      on t.id=m.tenant_id and t.status='active'
    join public.tenant_user_access_profiles p
      on p.tenant_id=m.tenant_id and p.user_id=m.user_id and p.is_active=true
    where m.user_id=p_actor_user_id
      and m.tenant_id=v_receipt.tenant_id
      and m.is_active=true
      and not exists (
        select 1
        from public.tenant_user_permission_overrides denied
        where denied.tenant_id=m.tenant_id
          and denied.user_id=m.user_id
          and denied.permission_key='transaction.post_recognition'
          and denied.effect='deny'
      )
      and (
        m.tenant_role='superadmin'
        or (
          'Procurement' = ANY(p.roles)
          and exists (
            select 1
            from public.tenant_user_permission_overrides o
            where o.tenant_id=m.tenant_id
              and o.user_id=m.user_id
              and o.permission_key='transaction.post_recognition'
              and o.effect='allow'
          )
        )
      )
  ) then
    raise exception 'Actor is not authorized for this tenant purchase receipt';
  end if;

  v_total_weight:=case when v_receipt.weight_unit='ton' then v_receipt.weight*1000 else v_receipt.weight end;
  if p_accepted_weight_kg is null or p_rejected_weight_kg is null
    or p_accepted_weight_kg<0 or p_rejected_weight_kg<0
    or abs(v_total_weight-p_accepted_weight_kg-p_rejected_weight_kg)>0.0001
    or p_accepted_weight_kg+p_rejected_weight_kg<=0 then
    raise exception 'Berat Stock Normal dan Karantina harus sama dengan berat aktual';
  end if;
  if p_rejected_weight_kg>0 and length(v_reason)<3 then
    raise exception 'Alasan Karantina wajib diisi';
  end if;

  -- Every physically received receipt is accepted into inventory; rejected_weight is the quarantined portion.
  update public.purchase_receipts set
    status='Diterima',
    decision_reason=null,
    received_weight_kg=v_total_weight,
    accepted_weight_kg=p_accepted_weight_kg,
    rejected_weight_kg=p_rejected_weight_kg,
    rejection_reason=case when p_rejected_weight_kg>0 then v_reason else null end,
    completed_at=now(),completed_by=p_actor_user_id,updated_at=now(),updated_by=p_actor_user_id
  where id=p_receipt_id;

  v_gross_cost:=round(v_total_weight*v_request.price_per_kg,2);
  if p_supplier_credit_id is not null then
    select * into v_credit
    from public.purchase_return_supplier_credits
    where id=p_supplier_credit_id and tenant_id=v_receipt.tenant_id
    for update;
    if not found or v_credit.decision<>'replacement'
      or v_credit.status not in ('available','partially_used')
      or v_credit.remaining_amount<=0 then
      raise exception 'Kredit Return tidak tersedia untuk Penggantian Barang';
    end if;
    if v_credit.supplier_id<>v_request.supplier_id then
      raise exception 'Kredit Return hanya dapat digunakan untuk Supplier yang sama';
    end if;
    v_credit_applied:=least(v_credit.remaining_amount,v_gross_cost);
  end if;
  v_net_cost:=v_gross_cost-v_credit_applied;

  update public.purchase_requests set status='Selesai',updated_at=now(),updated_by=p_actor_user_id where id=v_request.id;

  insert into public.inventory_lots(
    source_receipt_id,purchase_request_id,supplier_id,inbound_date,project_id,warehouse_id,category_id,
    initial_weight_kg,grade_value,grade_unit,purchase_price_per_kg,total_purchase_cost,created_by
  ) values(
    p_receipt_id,v_request.id,v_request.supplier_id,v_receipt.receipt_date,v_request.project_id,v_request.warehouse_id,v_request.category_id,
    v_total_weight,v_receipt.value,v_receipt.value_unit,v_request.price_per_kg,v_gross_cost,p_actor_user_id
  ) returning id,code into v_lot_id,v_lot_code;

  insert into public.inventory_movements(movement_type,receipt_id,lot_id,project_id,warehouse_id,category_id,weight_kg,value,value_unit,created_by)
    values('receipt',p_receipt_id,v_lot_id,v_request.project_id,v_request.warehouse_id,v_request.category_id,v_total_weight,v_receipt.value,v_receipt.value_unit,p_actor_user_id);

  if p_rejected_weight_kg>0 then
    v_quarantine_id:=public.quarantine_inventory_lot_with_audit(v_lot_id,p_actor_user_id,p_rejected_weight_kg,v_reason);
  end if;

  insert into public.purchase_payment_requests(
    receipt_id,amount,status,requested_by,paid_amount,paid_at,paid_by,payment_method,payment_note,tenant_id
  ) values(
    p_receipt_id,v_net_cost,
    case when v_net_cost=0 then 'Lunas' else 'Menunggu Pembayaran' end,
    p_actor_user_id,
    case when v_net_cost=0 then 0 else null end,
    case when v_net_cost=0 then now() else null end,
    case when v_net_cost=0 then p_actor_user_id else null end,
    case when v_net_cost=0 then 'Supplier Credit' else null end,
    case when v_net_cost=0 then 'Dilunasi menggunakan kredit Return Supplier' else null end,
    v_receipt.tenant_id
  ) returning id into v_payment_id;

  update public.purchase_receipts set
    gross_purchase_amount=v_gross_cost,
    supplier_credit_amount=v_credit_applied,
    net_purchase_amount=v_net_cost
  where id=p_receipt_id;

  if v_credit_applied>0 then
    insert into public.purchase_receipt_credit_allocations(tenant_id,receipt_id,supplier_credit_id,amount,created_by)
      values(v_receipt.tenant_id,p_receipt_id,v_credit.id,v_credit_applied,p_actor_user_id);
    update public.purchase_return_supplier_credits
    set remaining_amount=remaining_amount-v_credit_applied,
        status=case when remaining_amount-v_credit_applied<=0.0001 then 'used' else 'partially_used' end
    where id=v_credit.id;
    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id)
      values(p_actor_user_id,'purchase_receipt.credit_applied','purchase_receipt',p_receipt_id::text,
        jsonb_build_object('supplier_credit_id',v_credit.id,'gross_amount',v_gross_cost,
          'credit_applied',v_credit_applied,'net_amount',v_net_cost),v_receipt.tenant_id);
  end if;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id)
    values(p_actor_user_id,'lot.created','inventory_lot',v_lot_id::text,
      jsonb_build_object('code',v_lot_code,'source_receipt_id',p_receipt_id,'initial_weight_kg',v_total_weight,
        'normal_stock_kg',p_accepted_weight_kg,'quarantined_stock_kg',p_rejected_weight_kg,
        'quarantine_id',v_quarantine_id,'grade_value',v_receipt.value,'grade_unit',v_receipt.value_unit,
        'purchase_price_per_kg',v_request.price_per_kg,'total_purchase_cost',v_gross_cost),v_receipt.tenant_id);

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id)
    values(p_actor_user_id,
      case when v_net_cost=0 then 'purchase_payment.paid' else 'purchase_payment.requested' end,
      'purchase_payment_request',v_payment_id::text,
      jsonb_build_object('receipt_id',p_receipt_id,'gross_amount',v_gross_cost,
        'supplier_credit_amount',v_credit_applied,'amount',v_net_cost),v_receipt.tenant_id);

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id)
    values(p_actor_user_id,'purchase_receipt.inspected','purchase_receipt',p_receipt_id::text,
      jsonb_build_object('received_weight_kg',v_total_weight,'accepted_weight_kg',p_accepted_weight_kg,
        'rejected_weight_kg',p_rejected_weight_kg,'rejection_reason',case when p_rejected_weight_kg>0 then v_reason else null end,
        'lot_id',v_lot_id,'quarantine_id',v_quarantine_id,'payment_request_id',v_payment_id,
        'gross_purchase_amount',v_gross_cost,'supplier_credit_amount',v_credit_applied,'net_purchase_amount',v_net_cost),
      v_receipt.tenant_id);

  return v_payment_id;
end;
$$;

revoke all on function public.complete_purchase_receipt_with_credit_split_audit(uuid,uuid,numeric,numeric,text,uuid) from public,anon,authenticated;
grant execute on function public.complete_purchase_receipt_with_credit_split_audit(uuid,uuid,numeric,numeric,text,uuid) to service_role;

-- Disable the legacy direct Lot Return RPC; all returns must originate from quarantine.
revoke all on function public.return_purchase_lot_with_audit(uuid,uuid,numeric,text) from public,anon,authenticated,service_role;

-- Keep quarantine and Return physical-stock calculations aligned with inventory movements.
do $block$
declare
  v_def text;
  v_old text := 'movement_type in (''sale_dispatch'',''purchase_return'')';
  v_new text := 'movement_type in (''sale_dispatch'',''issue'',''transfer_out'',''purchase_return'')';
begin
  select pg_get_functiondef('public.quarantine_inventory_lot_with_audit(uuid,uuid,numeric,text)'::regprocedure) into v_def;
  if position(v_old in v_def)=0 then raise exception 'Quarantine stock calculation signature changed; migration stopped'; end if;
  execute replace(v_def,v_old,v_new);

  select pg_get_functiondef('public.post_purchase_return_with_audit(uuid,uuid,uuid)'::regprocedure) into v_def;
  if position(v_old in v_def)=0 then raise exception 'Purchase Return stock calculation signature changed; migration stopped'; end if;
  execute replace(v_def,v_old,v_new);
end $block$;

-- Keep allocation-trigger stock calculations aligned with the Sales RPCs.
do $block$
declare
  v_def text;
  v_old text := 'movement_type in (''sale_dispatch'',''purchase_return'')';
  v_new text := 'movement_type in (''sale_dispatch'',''issue'',''transfer_out'',''purchase_return'')';
begin
  select pg_get_functiondef(
    'public.enforce_sales_allocation_excludes_quarantine()'::regprocedure
  ) into v_def;

  if position(v_old in v_def)=0 then
    raise exception 'Sales allocation quarantine guard signature changed; migration stopped';
  end if;

  execute replace(v_def,v_old,v_new);
end
$block$;

-- Enforce quarantine exclusion inside the privileged Sales RPCs, not only in the UI.
do $$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef('public.create_sales_draft_with_audit(uuid,uuid,uuid,text,numeric,text,jsonb)'::regprocedure) into v_def;
  v_old := 'if v_alloc.weight_kg>v_available then raise exception ''Allocated weight exceeds available Lot stock''; end if;';
  v_new := 'if v_alloc.weight_kg > v_available - (select coalesce(sum(q.quarantined_weight_kg-q.returned_weight_kg-q.released_weight_kg),0) from public.inventory_lot_quarantines q where q.lot_id=v_lot.id and q.tenant_id=v_lot.tenant_id and q.status=''Active'') then raise exception ''Allocated weight exceeds available non-quarantined Lot stock''; end if;';
  if position(v_old in v_def)=0 then raise exception 'Sales draft stock validation signature changed; migration stopped'; end if;
  execute replace(v_def,v_old,v_new);

  select pg_get_functiondef('public.confirm_sales_dispatch_with_audit(uuid,uuid)'::regprocedure) into v_def;
  v_old := 'if v_alloc.allocated_weight_kg>v_available then';
  v_new := 'if v_alloc.allocated_weight_kg > v_available - (select coalesce(sum(q.quarantined_weight_kg-q.returned_weight_kg-q.released_weight_kg),0) from public.inventory_lot_quarantines q where q.lot_id=v_alloc.lot_id and q.tenant_id=(select l2.tenant_id from public.inventory_lots l2 where l2.id=v_alloc.lot_id) and q.status=''Active'') then';
  if position(v_old in v_def)=0 then raise exception 'Sales dispatch stock validation signature changed; migration stopped'; end if;
  execute replace(v_def,v_old,v_new);
end $$;

-- Restrict quarantine and supplier-return records to trusted server-side access.
-- The application reads and mutates these records through server actions using
-- the service_role client. RLS remains enabled with no direct client policies.
-- Remove broad default table grants from browser-facing roles.
revoke all on table
  public.inventory_lot_quarantines,
  public.inventory_lot_quarantine_documents,
  public.purchase_returns,
  public.purchase_return_items,
  public.purchase_return_supplier_credits,
  public.purchase_receipt_credit_allocations
from public, anon, authenticated;

-- Preserve the required trusted backend access.
grant select, insert, update, delete on table
  public.inventory_lot_quarantines,
  public.inventory_lot_quarantine_documents,
  public.purchase_returns,
  public.purchase_return_items,
  public.purchase_return_supplier_credits,
  public.purchase_receipt_credit_allocations
to service_role;
-- Enforce tenant membership, active Procurement role, and transaction permission
-- inside every privileged quarantine/return RPC. Server Action checks remain in place.

create or replace function public.assert_purchase_procurement_actor(
  p_actor_user_id uuid,
  p_tenant_id uuid
) returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_user_id is null or p_tenant_id is null or not exists (
    select 1
    from public.tenant_memberships m
    join public.tenants t
      on t.id = m.tenant_id and t.status = 'active'
    join public.tenant_user_access_profiles p
      on p.tenant_id = m.tenant_id
     and p.user_id = m.user_id
     and p.is_active = true
    where m.user_id = p_actor_user_id
      and m.tenant_id = p_tenant_id
      and m.is_active = true
      and not exists (
        select 1
        from public.tenant_user_permission_overrides denied
        where denied.tenant_id = m.tenant_id
          and denied.user_id = m.user_id
          and denied.permission_key = 'transaction.post_recognition'
          and denied.effect = 'deny'
      )
      and (
        m.tenant_role = 'superadmin'
        or (
          'Procurement' = ANY(p.roles)
          and exists (
            select 1
            from public.tenant_user_permission_overrides o
            where o.tenant_id = m.tenant_id
              and o.user_id = m.user_id
              and o.permission_key = 'transaction.post_recognition'
              and o.effect = 'allow'
          )
        )
      )
  ) then
    raise exception 'Actor is not authorized for this tenant purchase operation';
  end if;
end;
$$;

revoke all on function public.assert_purchase_procurement_actor(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.assert_purchase_procurement_actor(uuid,uuid)
  to service_role;

-- Quarantine derives tenant from the locked Lot, then validates the actor.
do $$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef(
    'public.quarantine_inventory_lot_with_audit(uuid,uuid,numeric,text)'::regprocedure
  ) into v_def;
  v_old := 'if not found or v_lot.is_cancelled or v_lot.is_returned then raise exception ''Lot tidak tersedia untuk karantina''; end if;';
  v_new := v_old || E'\n  perform public.assert_purchase_procurement_actor(p_actor_user_id,v_lot.tenant_id);';
  if position(v_old in v_def)=0 then
    raise exception 'Quarantine actor-validation insertion point changed; migration stopped';
  end if;
  execute replace(v_def,v_old,v_new);
end
$$;

-- Return Draft creation, cancellation, posting, and credit decision each
-- validate the supplied actor against the same tenant and permission boundary.
do $$
declare
  v_signature text;
  v_def text;
  v_old text;
  v_new text;
  v_signatures text[] := array[
    'public.create_purchase_return_draft_with_audit(uuid,uuid,date,text,text,jsonb)',
    'public.cancel_purchase_return_draft_with_audit(uuid,uuid,uuid)',
    'public.post_purchase_return_with_audit(uuid,uuid,uuid)',
    'public.set_purchase_return_supplier_credit_decision_with_audit(uuid,text,uuid,uuid)'
  ];
begin
  foreach v_signature in array v_signatures loop
    execute format('select pg_get_functiondef(%L::regprocedure)',v_signature) into v_def;
    v_old := E'begin\n';
    v_new := E'begin\n  perform public.assert_purchase_procurement_actor(p_actor_user_id,p_tenant_id);\n';
    if position(v_old in v_def)=0 then
      raise exception 'Actor-validation insertion point changed for %; migration stopped',v_signature;
    end if;
    execute replace(v_def,v_old,v_new);
  end loop;
end
$$;
-- Harden Supplier Credit creation and reversal against cross-tenant records and forged actors.

create or replace function public.create_purchase_return_supplier_credits_after_post()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.status is distinct from new.status and new.status = 'Posted' then
    insert into public.purchase_return_supplier_credits(
      tenant_id,purchase_return_id,purchase_return_item_id,supplier_id,
      source_purchase_request_id,source_lot_id,returned_weight_kg,
      unit_price_per_kg,credit_amount,remaining_amount,created_by
    )
    select
      new.tenant_id,i.purchase_return_id,i.id,l.supplier_id,l.purchase_request_id,l.id,
      i.weight_kg,l.purchase_price_per_kg,
      round(i.weight_kg*l.purchase_price_per_kg,2),
      round(i.weight_kg*l.purchase_price_per_kg,2),
      new.posted_by
    from public.purchase_return_items i
    join public.inventory_lots l
      on l.id=i.lot_id and l.tenant_id=i.tenant_id
    join public.purchase_returns r
      on r.id=i.purchase_return_id and r.tenant_id=i.tenant_id
    where i.purchase_return_id=new.id
      and i.tenant_id=new.tenant_id
      and r.id=new.id
      and r.tenant_id=new.tenant_id
      and r.status='Posted'
      and round(i.weight_kg*l.purchase_price_per_kg,2)>0
    on conflict (purchase_return_item_id) do nothing;
  end if;
  return new;
end;
$$;

-- The cancellation RPC is also privileged and restores Supplier Credit.
-- Validate its actor and every linked record against one tenant before mutation.
do $$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef(
    'public.cancel_received_purchase_with_audit(uuid,uuid,text)'::regprocedure
  ) into v_def;

  v_old := 'if not found then raise exception ''Purchase Lot tidak ditemukan''; end if;';
  v_new := v_old || E'
  if v_payment.tenant_id is distinct from v_receipt.tenant_id
     or v_request.tenant_id is distinct from v_receipt.tenant_id
     or v_lot.tenant_id is distinct from v_receipt.tenant_id then
    raise exception ''Purchase cancellation tenant mismatch'';
  end if;
  perform public.assert_purchase_procurement_actor(p_actor_user_id,v_receipt.tenant_id);';

  if position(v_old in v_def)=0 then
    raise exception 'Purchase cancellation validation insertion point changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  -- A receipt with quarantine history must not be cancelled while leaving
  -- orphaned quarantine records attached to a cancelled Lot.
  v_old := $re$if exists\s*\(\s*select 1 from public\.inventory_movements\s+where lot_id=v_lot\.id\s+and movement_type='sale_dispatch'\s*\)\s+then$re$;
  v_new := 'if exists(select 1 from public.inventory_movements where lot_id=v_lot.id and movement_type=''sale_dispatch'') or exists(select 1 from public.inventory_lot_quarantines where lot_id=v_lot.id and tenant_id=v_receipt.tenant_id) then';
  if v_def !~ v_old then
    raise exception 'Purchase cancellation quarantine guard insertion point changed; migration stopped';
  end if;
  v_def := regexp_replace(v_def,v_old,v_new,'');

  execute v_def;
end
$$;

-- Keep Lot return-state and receipt-cancellation guards aligned with every
-- outbound inventory movement, not only Sales dispatch and Purchase Return.
do $$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef(
    'public.cancel_received_purchase_with_audit(uuid,uuid,text)'::regprocedure
  ) into v_def;

  v_old := 'movement_type=''sale_dispatch''';
  v_new := 'movement_type in (''sale_dispatch'',''issue'',''transfer_out'',''purchase_return'')';
  if position(v_old in v_def)=0 then
    raise exception 'Purchase cancellation outbound-movement guard signature changed; migration stopped';
  end if;
  execute replace(v_def,v_old,v_new);
end
$$;

revoke all on function public.create_purchase_return_supplier_credits_after_post()
  from public, anon, authenticated;
-- Scope Supplier Credit reversal reads and writes to the receipt tenant.

do $$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef(
    'public.cancel_received_purchase_with_audit(uuid,uuid,text)'::regprocedure
  ) into v_def;

  -- Match SQL whitespace/newlines flexibly while still requiring the exact
  -- allocation lookup shape before adding the receipt-tenant boundary.
  v_old := $re$select\s+\*\s+into\s+v_allocation\s+from\s+public\.purchase_receipt_credit_allocations\s+where\s+receipt_id\s*=\s*v_receipt\.id\s+and\s+is_reversed\s*=\s*false\s+for\s+update;$re$;
  v_new := 'select * into v_allocation from public.purchase_receipt_credit_allocations where receipt_id=v_receipt.id and tenant_id=v_receipt.tenant_id and is_reversed=false for update;';
  if v_def !~ v_old then
    raise exception 'Supplier Credit allocation lookup signature changed; migration stopped';
  end if;
  v_def := regexp_replace(v_def,v_old,v_new,'');

  -- Restrict the matching allocation update to the same receipt tenant.
  v_old := $re$where\s+id\s*=\s*v_allocation\.id\s*;$re$;
  v_new := 'where id=v_allocation.id and tenant_id=v_receipt.tenant_id;';
  if v_def !~ v_old then
    raise exception 'Supplier Credit allocation update signature changed; migration stopped';
  end if;
  v_def := regexp_replace(v_def,v_old,v_new,'');

  execute v_def;
end
$$;


-- Record the quarantine case and its evidence metadata in one database transaction.
-- Files are uploaded to private Storage first; this RPC commits the quarantine
-- and all document rows together, so metadata failure rolls back the quarantine.
create or replace function public.quarantine_inventory_lot_with_documents_and_audit(
  p_lot_id uuid,
  p_actor_user_id uuid,
  p_weight_kg numeric,
  p_reason text,
  p_documents jsonb
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tenant_id uuid;
  v_quarantine_id uuid;
  v_document_count integer;
begin
  if p_documents is null
     or jsonb_typeof(p_documents) is distinct from 'array'
     or jsonb_array_length(p_documents) < 1
     or jsonb_array_length(p_documents) > 15 then
    raise exception 'Quarantine evidence must contain between 1 and 15 documents';
  end if;

  select l.tenant_id
    into v_tenant_id
  from public.inventory_lots l
  where l.id = p_lot_id
  for update;

  if not found or v_tenant_id is null then
    raise exception 'Purchase Lot tidak ditemukan';
  end if;

  -- Reject malformed metadata and paths outside this tenant/Lot's evidence prefix.
  if exists (
    select 1
    from jsonb_to_recordset(p_documents) as d(
      storage_path text,
      file_name text,
      mime_type text,
      file_size bigint
    )
    where d.storage_path is null
       or d.file_name is null
       or length(d.file_name) < 1
       or length(d.file_name) > 255
       or d.mime_type is null
       or d.mime_type not in ('image/jpeg','image/png','image/webp')
       or d.file_size is null
       or d.file_size <= 0
       or d.file_size > 10485760
       or left(d.storage_path, length(v_tenant_id::text || '/' || p_lot_id::text || '/'))
          <> (v_tenant_id::text || '/' || p_lot_id::text || '/')
  ) then
    raise exception 'Invalid quarantine evidence metadata';
  end if;

  select count(*) into v_document_count
  from jsonb_to_recordset(p_documents) as d(
    storage_path text,
    file_name text,
    mime_type text,
    file_size bigint
  );

  if v_document_count <> jsonb_array_length(p_documents) then
    raise exception 'Invalid quarantine evidence document payload';
  end if;

  v_quarantine_id := public.quarantine_inventory_lot_with_audit(
    p_lot_id, p_actor_user_id, p_weight_kg, p_reason
  );

  insert into public.inventory_lot_quarantine_documents(
    tenant_id, quarantine_id, storage_path, file_name, mime_type, file_size, created_by
  )
  select
    v_tenant_id, v_quarantine_id, d.storage_path, d.file_name, d.mime_type, d.file_size, p_actor_user_id
  from jsonb_to_recordset(p_documents) as d(
    storage_path text,
    file_name text,
    mime_type text,
    file_size bigint
  );

  get diagnostics v_document_count = row_count;
  if v_document_count <> jsonb_array_length(p_documents) then
    raise exception 'Not all quarantine evidence metadata rows were saved';
  end if;

  return v_quarantine_id;
end;
$$;

revoke all on function public.quarantine_inventory_lot_with_documents_and_audit(uuid,uuid,numeric,text,jsonb)
  from public, anon, authenticated;
grant execute on function public.quarantine_inventory_lot_with_documents_and_audit(uuid,uuid,numeric,text,jsonb)
  to service_role;


-- Make this migration self-contained with respect to browser-facing RPC grants.
-- These functions are called by authenticated Next.js Server Actions using
-- the server-only service_role client. The actor UUID is checked against active
-- tenant membership/profile and the individual-only permission above; browser
-- roles must never execute these RPCs directly.
revoke all on function public.cancel_received_purchase_with_audit(uuid,uuid,text)
  from public, anon, authenticated;
grant execute on function public.cancel_received_purchase_with_audit(uuid,uuid,text)
  to service_role;

revoke all on function public.set_purchase_return_supplier_credit_decision_with_audit(uuid,text,uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.set_purchase_return_supplier_credit_decision_with_audit(uuid,text,uuid,uuid)
  to service_role;

revoke all on function public.quarantine_inventory_lot_with_audit(uuid,uuid,numeric,text)
  from public, anon, authenticated;
grant execute on function public.quarantine_inventory_lot_with_audit(uuid,uuid,numeric,text)
  to service_role;

revoke all on function public.create_purchase_return_draft_with_audit(uuid,uuid,date,text,text,jsonb)
  from public, anon, authenticated;
grant execute on function public.create_purchase_return_draft_with_audit(uuid,uuid,date,text,text,jsonb)
  to service_role;

revoke all on function public.cancel_purchase_return_draft_with_audit(uuid,uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.cancel_purchase_return_draft_with_audit(uuid,uuid,uuid)
  to service_role;

revoke all on function public.post_purchase_return_with_audit(uuid,uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.post_purchase_return_with_audit(uuid,uuid,uuid)
  to service_role;


-- Defense-in-depth: scope purchase-return child reads and writes by tenant.
-- These replacements intentionally fail closed if the legacy RPC signatures drift.
do $tenant_scope$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef('public.create_purchase_return_draft_with_audit(uuid,uuid,date,text,text,jsonb)'::regprocedure) into v_def;
  v_old := 'where i.quarantine_id=v_q.id and r.status=''Draft'';';
  v_new := 'where i.quarantine_id=v_q.id and i.tenant_id=p_tenant_id and r.tenant_id=p_tenant_id and r.status=''Draft'';';
  if position(v_old in v_def)=0 then raise exception 'Return draft reservation tenant guard signature changed'; end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;

  select pg_get_functiondef('public.post_purchase_return_with_audit(uuid,uuid,uuid)'::regprocedure) into v_def;
  v_old := 'where i.quarantine_id=v_q.id and r.status=''Draft'' and r.id<>p_return_id;';
  v_new := 'where i.quarantine_id=v_q.id and i.tenant_id=p_tenant_id and r.tenant_id=p_tenant_id and r.status=''Draft'' and r.id<>p_return_id;';
  if position(v_old in v_def)=0 then raise exception 'Return posting reservation tenant guard signature changed'; end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where lot_id=v_item.lot_id;';
  v_new := 'where lot_id=v_item.lot_id and tenant_id=p_tenant_id;';
  if position(v_old in v_def)=0 then raise exception 'Return posting stock lookup tenant guard signature changed'; end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where id=v_q.id;';
  v_new := 'where id=v_q.id and tenant_id=p_tenant_id;';
  if position(v_old in v_def)=0 then raise exception 'Return posting quarantine update tenant guard signature changed'; end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where l.id=v_item.lot_id and not exists(';
  v_new := 'where l.id=v_item.lot_id and l.tenant_id=p_tenant_id and not exists(';
  if position(v_old in v_def)=0 then raise exception 'Return posting Lot update tenant guard signature changed'; end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where id=p_return_id;';
  v_new := 'where id=p_return_id and tenant_id=p_tenant_id;';
  if position(v_old in v_def)=0 then raise exception 'Return posting header update tenant guard signature changed'; end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;

  select pg_get_functiondef('public.set_purchase_return_supplier_credit_decision_with_audit(uuid,text,uuid,uuid)'::regprocedure) into v_def;
  v_old := 'where a.supplier_credit_id=v_credit.id and a.is_reversed=false';
  v_new := 'where a.supplier_credit_id=v_credit.id and a.tenant_id=p_tenant_id and a.is_reversed=false';
  if position(v_old in v_def)=0 then raise exception 'Supplier Credit allocation tenant guard signature changed'; end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where id=v_credit.id;';
  v_new := 'where id=v_credit.id and tenant_id=p_tenant_id;';
  if position(v_old in v_def)=0 then raise exception 'Supplier Credit update tenant guard signature changed'; end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;
end
$tenant_scope$;


-- Final tenant-isolation hardening based on isolated test8 function-definition audit.
-- Every replacement is exact and fail-closed: schema drift aborts the migration.
do $tenant_isolation_audit$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  -- Receipt completion: tenant-scope every row mutation after the receipt tenant is established.
  select pg_get_functiondef(
    'public.complete_purchase_receipt_with_credit_split_audit(uuid,uuid,numeric,numeric,text,uuid)'::regprocedure
  ) into v_def;

  v_old := 'where id=p_receipt_id;';
  v_new := 'where id=p_receipt_id and tenant_id=v_receipt.tenant_id;';
  if length(v_def)-length(replace(v_def,v_old,'')) <> 2*length(v_old) then
    raise exception 'Receipt completion tenant update signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where id=v_request.id;';
  v_new := 'where id=v_request.id and tenant_id=v_receipt.tenant_id;';
  if position(v_old in v_def)=0 then
    raise exception 'Purchase request tenant update signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where id=v_credit.id;';
  v_new := 'where id=v_credit.id and tenant_id=v_receipt.tenant_id;';
  if position(v_old in v_def)=0 then
    raise exception 'Supplier Credit tenant update signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;

  -- Quarantine: all stock, quarantine, and Sales reservation reads stay in the Lot tenant.
  select pg_get_functiondef(
    'public.quarantine_inventory_lot_with_audit(uuid,uuid,numeric,text)'::regprocedure
  ) into v_def;

  v_old := 'where lot_id=p_lot_id;';
  v_new := 'where lot_id=p_lot_id and tenant_id=v_lot.tenant_id;';
  if position(v_old in v_def)=0 then
    raise exception 'Quarantine movement tenant lookup signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where lot_id=p_lot_id and status=''Active'';';
  v_new := 'where lot_id=p_lot_id and tenant_id=v_lot.tenant_id and status=''Active'';';
  if position(v_old in v_def)=0 then
    raise exception 'Quarantine balance tenant lookup signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where a.lot_id=p_lot_id and s.status=''Draft''';
  v_new := 'where a.lot_id=p_lot_id and a.tenant_id=v_lot.tenant_id and s.tenant_id=v_lot.tenant_id and s.status=''Draft''';
  if position(v_old in v_def)=0 then
    raise exception 'Quarantine Sales reservation tenant lookup signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;

  -- Posting: scope the item loop, source Lot, remaining-stock calculation,
  -- and audit snapshot to the supplied tenant.
  select pg_get_functiondef(
    'public.post_purchase_return_with_audit(uuid,uuid,uuid)'::regprocedure
  ) into v_def;

  v_old := 'where purchase_return_id=p_return_id order by quarantine_id';
  v_new := 'where purchase_return_id=p_return_id and tenant_id=p_tenant_id order by quarantine_id';
  if position(v_old in v_def)=0 then
    raise exception 'Return item loop tenant signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where l.id=v_item.lot_id;';
  v_new := 'where l.id=v_item.lot_id and l.tenant_id=p_tenant_id;';
  if position(v_old in v_def)=0 then
    raise exception 'Return movement source Lot tenant signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where m.lot_id=l.id';
  v_new := 'where m.lot_id=l.id and m.tenant_id=p_tenant_id';
  if position(v_old in v_def)=0 then
    raise exception 'Return remaining stock tenant signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'from public.purchase_return_items where purchase_return_id=p_return_id))';
  v_new := 'from public.purchase_return_items where purchase_return_id=p_return_id and tenant_id=p_tenant_id))';
  if position(v_old in v_def)=0 then
    raise exception 'Return audit item snapshot tenant signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;
end
$tenant_isolation_audit$;


-- Final cancellation hardening: explicitly tenant-scope every linked read/write
-- and attach tenant_id to all cancellation audit records.
do $cancel_tenant_scope$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef(
    'public.cancel_received_purchase_with_audit(uuid,uuid,text)'::regprocedure
  ) into v_def;

  v_old := 'where lot_id=v_lot.id and movement_type in (''sale_dispatch'',''issue'',''transfer_out'',''purchase_return'')';
  v_new := 'where lot_id=v_lot.id and tenant_id=v_receipt.tenant_id and movement_type in (''sale_dispatch'',''issue'',''transfer_out'',''purchase_return'')';
  if position(v_old in v_def)=0 then
    raise exception 'Cancellation movement tenant guard signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where id=v_credit.id;';
  v_new := 'where id=v_credit.id and tenant_id=v_receipt.tenant_id;';
  if position(v_old in v_def)=0 then
    raise exception 'Cancellation Supplier Credit update signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'update public.purchase_payment_requests set status=''Dibatalkan'' where id=v_payment.id;';
  v_new := 'update public.purchase_payment_requests set status=''Dibatalkan'' where id=v_payment.id and tenant_id=v_receipt.tenant_id;';
  if position(v_old in v_def)=0 then
    raise exception 'Cancellation payment update signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where id=v_receipt.id;';
  v_new := 'where id=v_receipt.id and tenant_id=v_receipt.tenant_id;';
  if position(v_old in v_def)=0 then
    raise exception 'Cancellation receipt update signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where id=v_request.id;';
  v_new := 'where id=v_request.id and tenant_id=v_receipt.tenant_id;';
  if position(v_old in v_def)=0 then
    raise exception 'Cancellation request update signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'where id=v_lot.id;';
  v_new := 'where id=v_lot.id and tenant_id=v_receipt.tenant_id;';
  if position(v_old in v_def)=0 then
    raise exception 'Cancellation Lot update signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  -- Add tenant_id to each of the four cancellation audit rows.
  v_old := 'insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)';
  v_new := 'insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data,tenant_id)';
  if length(v_def)-length(replace(v_def,v_old,'')) <> 4*length(v_old) then
    raise exception 'Cancellation audit insert count changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'jsonb_build_object(''supplier_credit_id'',v_credit.id,''amount'',v_allocation.amount,''is_reversed'',true,''reason'',left(btrim(p_reason),1000)));';
  v_new := 'jsonb_build_object(''supplier_credit_id'',v_credit.id,''amount'',v_allocation.amount,''is_reversed'',true,''reason'',left(btrim(p_reason),1000)),v_receipt.tenant_id);';
  if position(v_old in v_def)=0 then
    raise exception 'Cancellation credit-reversal audit tenant signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'jsonb_build_object(''receipt_status'',''Dibatalkan'',''payment_status'',''Dibatalkan'',''request_status'',''Dibatalkan'',''lot_id'',v_lot.id,''lot_code'',v_lot.code,''reason'',left(btrim(p_reason),1000)));';
  v_new := 'jsonb_build_object(''receipt_status'',''Dibatalkan'',''payment_status'',''Dibatalkan'',''request_status'',''Dibatalkan'',''lot_id'',v_lot.id,''lot_code'',v_lot.code,''reason'',left(btrim(p_reason),1000)),v_receipt.tenant_id);';
  if position(v_old in v_def)=0 then
    raise exception 'Cancellation receipt audit tenant signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'jsonb_build_object(''status'',''Dibatalkan'',''amount'',v_payment.amount,''reason'',left(btrim(p_reason),1000)));';
  v_new := 'jsonb_build_object(''status'',''Dibatalkan'',''amount'',v_payment.amount,''reason'',left(btrim(p_reason),1000)),v_receipt.tenant_id);';
  if position(v_old in v_def)=0 then
    raise exception 'Cancellation payment audit tenant signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  v_old := 'jsonb_build_object(''is_cancelled'',true,''reason'',left(btrim(p_reason),1000),''source_receipt_id'',v_receipt.id));';
  v_new := 'jsonb_build_object(''is_cancelled'',true,''reason'',left(btrim(p_reason),1000),''source_receipt_id'',v_receipt.id),v_receipt.tenant_id);';
  if position(v_old in v_def)=0 then
    raise exception 'Cancellation Lot audit tenant signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);

  execute v_def;
end
$cancel_tenant_scope$;

-- Receipt evidence is also constrained to the same tenant as its parent receipt.
do $receipt_evidence_scope$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef(
    'public.complete_purchase_receipt_with_credit_split_audit(uuid,uuid,numeric,numeric,text,uuid)'::regprocedure
  ) into v_def;

  v_old := 'where receipt_id=p_receipt_id and evidence_type=';
  v_new := 'where receipt_id=p_receipt_id and tenant_id=v_receipt.tenant_id and evidence_type=';
  if length(v_def)-length(replace(v_def,v_old,'')) <> 2*length(v_old) then
    raise exception 'Receipt evidence tenant lookup signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;
end
$receipt_evidence_scope$;

-- Final RPC input and tenant-scope guards found during isolated test10 review.
-- Keep these changes in the migration so fresh databases receive the same fixes.
do $pr8_final_validation$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef(
    'public.create_purchase_return_draft_with_audit(uuid,uuid,date,text,text,jsonb)'::regprocedure
  ) into v_def;
  v_old := 'jsonb_typeof(p_items)<>''array''';
  v_new := 'p_items is null or jsonb_typeof(p_items) is distinct from ''array''';
  if position(v_old in v_def)=0 then
    raise exception 'Return Draft NULL-array validation signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;

  select pg_get_functiondef(
    'public.cancel_purchase_return_draft_with_audit(uuid,uuid,uuid)'::regprocedure
  ) into v_def;
  v_old := 'where id=p_return_id;';
  v_new := 'where id=p_return_id and tenant_id=p_tenant_id;';
  if position(v_old in v_def)=0 then
    raise exception 'Return Draft cancellation tenant update signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;

  select pg_get_functiondef(
    'public.set_purchase_return_supplier_credit_decision_with_audit(uuid,text,uuid,uuid)'::regprocedure
  ) into v_def;
  v_old := 'if p_decision not in (''replacement'',''refund'') then';
  v_new := 'if p_decision is null or p_decision not in (''replacement'',''refund'') then';
  if position(v_old in v_def)=0 then
    raise exception 'Supplier Credit decision NULL validation signature changed; migration stopped';
  end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;
end
$pr8_final_validation$;

-- Final PR #8 Supplier Credit hardening.
-- The application now calls complete_purchase_receipt_with_credit_split_audit.
-- Retire the legacy RPC so browser roles and the service backend cannot invoke
-- its weaker tenant-scoped implementation.
revoke all on function
  public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(
    uuid, uuid, numeric, numeric, text, uuid
  )
  from public, anon, authenticated, service_role;

-- Enforce the upper bound for all new/updated credit rows immediately.
-- NOT VALID avoids blocking deployment if historical rows need a separate audit;
-- PostgreSQL still enforces this CHECK on every subsequent insert or update.
alter table public.purchase_return_supplier_credits
  add constraint purchase_return_supplier_credits_remaining_lte_credit_check
  check (remaining_amount <= credit_amount)
  not valid;


-- SECURITY HARDENING:
-- These functions are invoked only by the trusted server-side service_role.
-- Their actor/tenant checks are enforced inside the functions; SECURITY DEFINER
-- is required because service_role intentionally has no direct privileges on
-- several protected tables (including audit_logs and inventory stock tables).
-- Keep the pinned search_path already present on each function.
alter function public.quarantine_inventory_lot_with_audit(uuid, uuid, numeric, text)
  security definer;

alter function public.create_purchase_return_draft_with_audit(uuid, uuid, date, text, text, jsonb)
  security definer;

alter function public.cancel_purchase_return_draft_with_audit(uuid, uuid, uuid)
  security definer;

alter function public.post_purchase_return_with_audit(uuid, uuid, uuid)
  security definer;
