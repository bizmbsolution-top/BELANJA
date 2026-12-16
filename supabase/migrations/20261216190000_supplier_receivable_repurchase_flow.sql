-- BELANJA: close fully rejected purchase orders and support supplier receivable reuse on the next PO.
begin;

-- A fully rejected delivery closes its PO immediately. The paid DP remains
-- recorded as a supplier receivable and can be offset against a later PO.
do $$
declare v_def text;
begin
  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid = 'public.audit_logs'::regclass
    and conname = 'audit_logs_action_check';
  if v_def is null then raise exception 'audit_logs_action_check not found'; end if;
  if position('purchase_request.closed_after_full_rejection' in v_def) = 0 then
    v_def := replace(v_def, '''purchase_request.cancelled''::text',
      '''purchase_request.cancelled''::text, ''purchase_request.closed_after_full_rejection''::text');
    execute 'alter table public.audit_logs drop constraint audit_logs_action_check';
    execute 'alter table public.audit_logs add constraint audit_logs_action_check ' || v_def;
  end if;
end $$;

create or replace function public.close_purchase_request_after_full_rejection()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_po public.purchase_requests%rowtype;
begin
  if new.status = 'Ditolak'
     and old.status is distinct from new.status
     and coalesce(new.accepted_weight_kg, 0) = 0
     and coalesce(new.rejected_weight_kg, 0) > 0 then
    update public.purchase_requests
    set status = 'Selesai',
        updated_at = now(),
        updated_by = coalesce(new.completed_by, new.updated_by)
    where tenant_id = new.tenant_id
      and id = new.purchase_request_id
      and status = 'Menunggu Barang'
    returning * into v_po;

    if found then
      insert into public.audit_logs (
        tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
      ) values (
        new.tenant_id, coalesce(new.completed_by, new.updated_by),
        'purchase_request.closed_after_full_rejection',
        'purchase_request', v_po.id::text,
        jsonb_build_object('status', 'Menunggu Barang'),
        jsonb_build_object('status', 'Selesai', 'reason', 'Seluruh barang ditolak',
          'receipt_id', new.id)
      );
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_close_purchase_request_after_full_rejection on public.purchase_receipts;
create trigger trg_close_purchase_request_after_full_rejection
after update of status on public.purchase_receipts
for each row execute function public.close_purchase_request_after_full_rejection();

-- Close any already-tested PO whose only completed receipt was fully rejected.
with closed as (
  update public.purchase_requests pr
  set status = 'Selesai', updated_at = now()
  where pr.status = 'Menunggu Barang'
    and exists (
      select 1 from public.purchase_receipts r
      where r.tenant_id = pr.tenant_id
        and r.purchase_request_id = pr.id
        and r.status = 'Ditolak'
        and coalesce(r.accepted_weight_kg, 0) = 0
        and coalesce(r.rejected_weight_kg, 0) > 0
    )
  returning pr.id, pr.tenant_id, pr.code, pr.updated_by
)
insert into public.audit_logs (
  tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
)
select tenant_id, updated_by, 'purchase_request.closed_after_full_rejection',
  'purchase_request', id::text,
  jsonb_build_object('status', 'Menunggu Barang'),
  jsonb_build_object('status', 'Selesai', 'reason', 'Seluruh barang ditolak; penutupan otomatis')
from closed;

-- A prior refusal can be reconsidered when the same supplier agrees to offset
-- the remaining receivable against a later purchase from that supplier.
create or replace function public.set_supplier_receivable_decision_with_audit(
  p_supplier_receivable_id uuid,
  p_actor_user_id uuid,
  p_accept_offset boolean,
  p_decision_note text default null
) returns void
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_receivable public.supplier_receivables%rowtype;
  v_new_status text;
begin
  if p_actor_user_id is null then
    raise exception 'Aktor keputusan tidak valid';
  end if;

  select * into v_receivable
  from public.supplier_receivables
  where id = p_supplier_receivable_id
  for update;

  if not found
     or v_receivable.status not in ('Menunggu Konfirmasi Supplier', 'Ditolak')
     or v_receivable.remaining_amount <= 0 then
    raise exception 'Piutang supplier tidak dapat diproses atau saldonya sudah habis';
  end if;

  v_new_status := case when p_accept_offset then 'Disetujui' else 'Ditolak' end;

  update public.supplier_receivables
  set status = v_new_status,
      supplier_decision_note = nullif(left(btrim(coalesce(p_decision_note, '')), 1000), ''),
      decided_at = now(), decided_by = p_actor_user_id,
      updated_at = now(), updated_by = p_actor_user_id
  where tenant_id = v_receivable.tenant_id and id = v_receivable.id;

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
  ) values (
    v_receivable.tenant_id, p_actor_user_id, 'supplier_receivable.decision_recorded',
    'supplier_receivable', v_receivable.id::text,
    jsonb_build_object('status', v_receivable.status, 'remaining_amount', v_receivable.remaining_amount),
    jsonb_build_object('status', v_new_status, 'accept_offset', p_accept_offset,
      'decision_note', p_decision_note, 'supplier_id', v_receivable.supplier_id,
      'reconsidered_after_refusal', v_receivable.status = 'Ditolak')
  );
end;
$function$;

revoke all on function public.close_purchase_request_after_full_rejection() from public, anon, authenticated;
revoke all on function public.set_supplier_receivable_decision_with_audit(uuid,uuid,boolean,text) from public, anon, authenticated;
grant execute on function public.set_supplier_receivable_decision_with_audit(uuid,uuid,boolean,text) to service_role;

commit;
