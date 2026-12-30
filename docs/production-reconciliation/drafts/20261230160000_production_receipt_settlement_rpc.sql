-- BELANJA Production-specific reconciliation draft: purchase receipt settlement RPC.
-- REVIEW ONLY. Do not apply until Phase 1 and this RPC pass disposable rehearsal.
-- Stored under docs/, not supabase/migrations/, to prevent accidental execution.
--
-- Depends on Phase 1:
--   purchase_down_payment_requests, supplier_receivables, supplier_receivable_allocations
--   project_cash_ledger.purchase_down_payment_id and audit allow-list extensions.
-- Preserves the Production six-argument RPC signature used by current server actions.
-- Real price is read from purchase_receipts.real_price_per_kg, which the app saves on Draft.

begin;

alter table public.purchase_receipts
  add column if not exists real_price_per_kg numeric(18,2);

do $column$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.purchase_receipts'::regclass
      and conname='purchase_receipts_real_price_per_kg_check'
  ) then
    alter table public.purchase_receipts
      add constraint purchase_receipts_real_price_per_kg_check
      check (real_price_per_kg is null or real_price_per_kg > 0);
  end if;
end;
$column$;

comment on column public.purchase_receipts.real_price_per_kg is
  'Actual accepted-goods price per kg, entered during warehouse inspection; distinct from PO estimate.';

-- Fully rejected receipt closes the PO and preserves the paid DP as a receivable.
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

-- Preserve the existing Production RPC identity and call contract.
-- All inventory, payment request, DP, Return-credit and receivable-offset effects
-- are committed atomically by this single transaction.
create or replace function public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(
  p_receipt_id uuid,
  p_actor_user_id uuid,
  p_accepted_weight_kg numeric,
  p_rejected_weight_kg numeric,
  p_rejection_reason text,
  p_supplier_credit_id uuid default null
) returns uuid
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_receipt public.purchase_receipts%rowtype;
  v_request public.purchase_requests%rowtype;
  v_credit public.purchase_return_supplier_credits%rowtype;
  v_dp public.purchase_down_payment_requests%rowtype;
  v_receivable public.supplier_receivables%rowtype;
  v_payment_id uuid;
  v_lot_id uuid;
  v_lot_code text;
  v_total_weight numeric;
  v_gross_cost numeric;
  v_return_credit_applied numeric := 0;
  v_dp_paid numeric := 0;
  v_receivable_applied numeric := 0;
  v_remaining_due numeric := 0;
  v_allocation_amount numeric := 0;
  v_dp_excess numeric := 0;
  v_net_cost numeric := 0;
  v_reason text := left(btrim(coalesce(p_rejection_reason, '')), 1000);
begin
  select * into v_receipt
  from public.purchase_receipts
  where id = p_receipt_id
  for update;

  if not found or v_receipt.status <> 'Draft' then
    raise exception 'Receipt is not editable';
  end if;

  if not exists (
    select 1 from public.purchase_receipt_documents
    where receipt_id = p_receipt_id and evidence_type = 'weight'
  ) then
    raise exception 'Weight evidence required';
  end if;

  if not exists (
    select 1 from public.purchase_receipt_documents
    where receipt_id = p_receipt_id and evidence_type = 'value'
  ) then
    raise exception 'Value evidence required';
  end if;

  select * into v_request
  from public.purchase_requests
  where id = v_receipt.purchase_request_id
    and tenant_id = v_receipt.tenant_id
  for update;

  if not found or v_request.status <> 'Menunggu Barang' then
    raise exception 'Purchase request is not open';
  end if;

  v_total_weight := case when v_receipt.weight_unit = 'ton'
    then v_receipt.weight * 1000 else v_receipt.weight end;

  if p_accepted_weight_kg is null or p_rejected_weight_kg is null
     or p_accepted_weight_kg < 0 or p_rejected_weight_kg < 0
     or abs(v_total_weight - p_accepted_weight_kg - p_rejected_weight_kg) > 0.0001
     or p_accepted_weight_kg + p_rejected_weight_kg <= 0 then
    raise exception 'Berat diterima dan ditolak harus sama dengan berat aktual';
  end if;

  if p_rejected_weight_kg > 0 and length(v_reason) < 3 then
    raise exception 'Alasan barang ditolak wajib diisi';
  end if;

  if p_accepted_weight_kg > 0
     and (v_receipt.real_price_per_kg is null or v_receipt.real_price_per_kg <= 0) then
    raise exception 'Harga real per kg wajib diisi untuk barang yang diterima';
  end if;

  -- One DP request per PO. Any DP must be paid before accepted goods are finalized.
  select * into v_dp
  from public.purchase_down_payment_requests
  where tenant_id = v_receipt.tenant_id
    and purchase_request_id = v_request.id
  for update;

  if found then
    if v_dp.supplier_id <> v_request.supplier_id
       or v_dp.project_id <> v_request.project_id then
      raise exception 'Relasi DP dan PO tidak valid';
    end if;
    if v_dp.status in ('Lunas', 'Selesai') then
      v_dp_paid := coalesce(v_dp.paid_amount, 0);
    elsif p_accepted_weight_kg > 0 then
      raise exception 'Permintaan DP harus disetujui dan dibayar sebelum penerimaan barang diterima';
    end if;
  end if;

  update public.purchase_receipts
  set status = case when p_accepted_weight_kg > 0 then 'Diterima' else 'Ditolak' end,
      real_price_per_kg = case when p_accepted_weight_kg > 0 then v_receipt.real_price_per_kg else null end,
      decision_reason = case when p_accepted_weight_kg = 0 then v_reason else null end,
      received_weight_kg = v_total_weight,
      accepted_weight_kg = p_accepted_weight_kg,
      rejected_weight_kg = p_rejected_weight_kg,
      rejection_reason = case when p_rejected_weight_kg > 0 then v_reason else null end,
      completed_at = now(), completed_by = p_actor_user_id,
      updated_at = now(), updated_by = p_actor_user_id
  where id = p_receipt_id and tenant_id = v_receipt.tenant_id;

  if p_accepted_weight_kg > 0 then
    v_gross_cost := round(p_accepted_weight_kg * v_receipt.real_price_per_kg, 2);

    -- Existing Return replacement credit remains a separate credit lifecycle.
    if p_supplier_credit_id is not null then
      select * into v_credit
      from public.purchase_return_supplier_credits
      where id = p_supplier_credit_id and tenant_id = v_receipt.tenant_id
      for update;

      if not found or v_credit.decision <> 'replacement'
         or v_credit.status not in ('available', 'partially_used')
         or v_credit.remaining_amount <= 0 then
        raise exception 'Kredit Return tidak tersedia untuk Penggantian Barang';
      end if;
      if v_credit.supplier_id <> v_request.supplier_id then
        raise exception 'Kredit Return hanya dapat digunakan untuk Supplier yang sama';
      end if;
      v_return_credit_applied := least(v_credit.remaining_amount, v_gross_cost);
    end if;

    v_dp_excess := greatest(v_dp_paid - greatest(v_gross_cost - v_return_credit_applied, 0), 0);
    v_remaining_due := greatest(v_gross_cost - v_return_credit_applied - v_dp_paid, 0);

    -- Offset only the same tenant and same supplier. Return-origin receivables
    -- have source_receipt_id NULL and are intentionally eligible here.
    if v_remaining_due > 0 then
      for v_receivable in
        select *
        from public.supplier_receivables
        where tenant_id = v_receipt.tenant_id
          and supplier_id = v_request.supplier_id
          and (source_receipt_id is null or source_receipt_id <> p_receipt_id)
          and remaining_amount > 0
        order by created_at, id
        for update
      loop
        exit when v_remaining_due <= 0;
        v_allocation_amount := least(v_receivable.remaining_amount, v_remaining_due);

        insert into public.supplier_receivable_allocations (
          tenant_id, supplier_receivable_id, receipt_id, purchase_request_id,
          amount, created_by, updated_at, updated_by
        ) values (
          v_receipt.tenant_id, v_receivable.id, p_receipt_id, v_request.id,
          v_allocation_amount, p_actor_user_id, now(), p_actor_user_id
        );

        update public.supplier_receivables
        set remaining_amount = remaining_amount - v_allocation_amount,
            status = case
              when remaining_amount - v_allocation_amount <= 0.0001 then 'Habis Digunakan'
              else v_receivable.status
            end,
            updated_at = now(), updated_by = p_actor_user_id
        where tenant_id = v_receipt.tenant_id and id = v_receivable.id;

        insert into public.audit_logs (
          tenant_id, actor_user_id, action, entity_type, entity_id, after_data
        ) values (
          v_receipt.tenant_id, p_actor_user_id, 'supplier_receivable.allocated',
          'supplier_receivable_allocation',
          (select a.id::text from public.supplier_receivable_allocations a
           where a.tenant_id = v_receipt.tenant_id
             and a.supplier_receivable_id = v_receivable.id
             and a.receipt_id = p_receipt_id and a.reversed_at is null),
          jsonb_build_object('supplier_receivable_id', v_receivable.id,
            'receipt_id', p_receipt_id, 'purchase_request_id', v_request.id,
            'supplier_id', v_request.supplier_id, 'amount', v_allocation_amount)
        );

        v_receivable_applied := v_receivable_applied + v_allocation_amount;
        v_remaining_due := v_remaining_due - v_allocation_amount;
      end loop;
    end if;

    v_net_cost := greatest(v_gross_cost - v_return_credit_applied - v_dp_paid - v_receivable_applied, 0);

    update public.purchase_requests
    set status = 'Selesai', updated_at = now(), updated_by = p_actor_user_id
    where id = v_request.id and tenant_id = v_receipt.tenant_id;

    insert into public.inventory_lots (
      source_receipt_id, purchase_request_id, supplier_id, inbound_date,
      project_id, warehouse_id, category_id, initial_weight_kg, grade_value,
      grade_unit, purchase_price_per_kg, total_purchase_cost, created_by
    ) values (
      p_receipt_id, v_request.id, v_request.supplier_id, v_receipt.receipt_date,
      v_request.project_id, v_request.warehouse_id, v_request.category_id,
      p_accepted_weight_kg, v_receipt.value, v_receipt.value_unit,
      v_receipt.real_price_per_kg, v_gross_cost, p_actor_user_id
    ) returning id, code into v_lot_id, v_lot_code;

    insert into public.inventory_movements (
      movement_type, receipt_id, lot_id, project_id, warehouse_id,
      category_id, weight_kg, value, value_unit, created_by
    ) values (
      'receipt', p_receipt_id, v_lot_id, v_request.project_id,
      v_request.warehouse_id, v_request.category_id, p_accepted_weight_kg,
      v_receipt.value, v_receipt.value_unit, p_actor_user_id
    );

    insert into public.purchase_payment_requests (
      receipt_id, amount, status, requested_by, paid_amount, paid_at,
      paid_by, payment_method, payment_note, tenant_id
    ) values (
      p_receipt_id, v_net_cost,
      case when v_net_cost = 0 then 'Lunas' else 'Menunggu Pembayaran' end,
      p_actor_user_id,
      case when v_net_cost = 0 then 0 else null end,
      case when v_net_cost = 0 then now() else null end,
      case when v_net_cost = 0 then p_actor_user_id else null end,
      case when v_net_cost = 0 and (v_return_credit_applied > 0 or v_receivable_applied > 0)
        then 'Supplier Credit' else null end,
      case when v_net_cost = 0
        then 'Dilunasi melalui DP, kredit Return Supplier, dan/atau piutang supplier yang dialokasikan'
        else null end,
      v_receipt.tenant_id
    ) returning id into v_payment_id;

    update public.purchase_receipts
    set gross_purchase_amount = v_gross_cost,
        supplier_credit_amount = v_return_credit_applied,
        net_purchase_amount = v_net_cost
    where id = p_receipt_id and tenant_id = v_receipt.tenant_id;

    if v_return_credit_applied > 0 then
      insert into public.purchase_receipt_credit_allocations (
        tenant_id, receipt_id, supplier_credit_id, amount, created_by
      ) values (
        v_receipt.tenant_id, p_receipt_id, v_credit.id,
        v_return_credit_applied, p_actor_user_id
      );

      update public.purchase_return_supplier_credits
      set remaining_amount = remaining_amount - v_return_credit_applied,
          status = case
            when remaining_amount - v_return_credit_applied <= 0.0001 then 'used'
            else 'partially_used'
          end
      where id = v_credit.id;

      insert into public.audit_logs (
        actor_user_id, action, entity_type, entity_id, after_data, tenant_id
      ) values (
        p_actor_user_id, 'purchase_receipt.credit_applied',
        'purchase_receipt', p_receipt_id::text,
        jsonb_build_object('supplier_credit_id', v_credit.id,
          'gross_amount', v_gross_cost, 'credit_applied', v_return_credit_applied,
          'net_amount', v_net_cost), v_receipt.tenant_id
      );
    end if;

    if v_dp_paid > 0 then
      update public.purchase_down_payment_requests
      set status = 'Selesai', updated_at = now(), updated_by = p_actor_user_id
      where tenant_id = v_receipt.tenant_id and id = v_dp.id;

      insert into public.audit_logs (
        tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
      ) values (
        v_receipt.tenant_id, p_actor_user_id, 'purchase_down_payment.completed',
        'purchase_down_payment_request', v_dp.id::text,
        jsonb_build_object('status', v_dp.status, 'paid_amount', v_dp_paid),
        jsonb_build_object('status', 'Selesai', 'receipt_id', p_receipt_id,
          'gross_amount', v_gross_cost, 'return_credit', v_return_credit_applied,
          'supplier_receivable_offset', v_receivable_applied, 'net_payable', v_net_cost)
      );
    end if;

    if v_dp_excess > 0 then
      insert into public.supplier_receivables (
        tenant_id, supplier_id, source_down_payment_id, source_receipt_id,
        original_amount, remaining_amount, status, created_by, updated_at, updated_by
      ) values (
        v_receipt.tenant_id, v_request.supplier_id, v_dp.id, p_receipt_id,
        v_dp_excess, v_dp_excess, 'Menunggu Konfirmasi Supplier',
        p_actor_user_id, now(), p_actor_user_id
      );

      insert into public.audit_logs (
        tenant_id, actor_user_id, action, entity_type, entity_id, after_data
      ) values (
        v_receipt.tenant_id, p_actor_user_id, 'supplier_receivable.created',
        'supplier_receivable',
        (select sr.id::text from public.supplier_receivables sr
         where sr.tenant_id = v_receipt.tenant_id
           and sr.source_down_payment_id = v_dp.id),
        jsonb_build_object('source_down_payment_id', v_dp.id,
          'source_receipt_id', p_receipt_id, 'supplier_id', v_request.supplier_id,
          'amount', v_dp_excess, 'status', 'Menunggu Konfirmasi Supplier')
      );
    end if;

    insert into public.audit_logs (
      actor_user_id, action, entity_type, entity_id, after_data, tenant_id
    ) values (
      p_actor_user_id, 'lot.created', 'inventory_lot', v_lot_id::text,
      jsonb_build_object('code', v_lot_code, 'source_receipt_id', p_receipt_id,
        'initial_weight_kg', p_accepted_weight_kg, 'grade_value', v_receipt.value,
        'grade_unit', v_receipt.value_unit, 'purchase_price_per_kg', v_receipt.real_price_per_kg,
        'total_purchase_cost', v_gross_cost), v_receipt.tenant_id
    );

    insert into public.audit_logs (
      actor_user_id, action, entity_type, entity_id, after_data, tenant_id
    ) values (
      p_actor_user_id,
      case when v_net_cost = 0 then 'purchase_payment.paid' else 'purchase_payment.requested' end,
      'purchase_payment_request', v_payment_id::text,
      jsonb_build_object('receipt_id', p_receipt_id, 'gross_amount', v_gross_cost,
        'return_supplier_credit_amount', v_return_credit_applied,
        'dp_paid_amount', v_dp_paid, 'supplier_receivable_offset', v_receivable_applied,
        'amount', v_net_cost), v_receipt.tenant_id
    );
  end if;

  -- If all received goods are rejected, the paid DP becomes an AR receivable.
  if p_accepted_weight_kg = 0 and v_dp_paid > 0 then
    update public.purchase_down_payment_requests
    set status = 'Selesai', updated_at = now(), updated_by = p_actor_user_id
    where tenant_id = v_receipt.tenant_id and id = v_dp.id;

    insert into public.supplier_receivables (
      tenant_id, supplier_id, source_down_payment_id, source_receipt_id,
      original_amount, remaining_amount, status, created_by, updated_at, updated_by
    ) values (
      v_receipt.tenant_id, v_request.supplier_id, v_dp.id, p_receipt_id,
      v_dp_paid, v_dp_paid, 'Menunggu Konfirmasi Supplier',
      p_actor_user_id, now(), p_actor_user_id
    );

    insert into public.audit_logs (
      tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
    ) values (
      v_receipt.tenant_id, p_actor_user_id, 'purchase_down_payment.completed',
      'purchase_down_payment_request', v_dp.id::text,
      jsonb_build_object('status', v_dp.status, 'paid_amount', v_dp_paid),
      jsonb_build_object('status', 'Selesai', 'receipt_id', p_receipt_id,
        'accepted_weight_kg', 0, 'rejected_weight_kg', v_total_weight,
        'supplier_receivable', v_dp_paid)
    );

    insert into public.audit_logs (
      tenant_id, actor_user_id, action, entity_type, entity_id, after_data
    ) values (
      v_receipt.tenant_id, p_actor_user_id, 'supplier_receivable.created',
      'supplier_receivable',
      (select sr.id::text from public.supplier_receivables sr
       where sr.tenant_id = v_receipt.tenant_id
         and sr.source_down_payment_id = v_dp.id),
      jsonb_build_object('source_down_payment_id', v_dp.id,
        'source_receipt_id', p_receipt_id, 'supplier_id', v_request.supplier_id,
        'amount', v_dp_paid, 'status', 'Menunggu Konfirmasi Supplier',
        'reason', 'Seluruh barang ditolak')
    );
  end if;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, after_data, tenant_id
  ) values (
    p_actor_user_id, 'purchase_receipt.inspected', 'purchase_receipt',
    p_receipt_id::text,
    jsonb_build_object('received_weight_kg', v_total_weight,
      'accepted_weight_kg', p_accepted_weight_kg,
      'rejected_weight_kg', p_rejected_weight_kg,
      'real_price_per_kg', case when p_accepted_weight_kg > 0 then v_receipt.real_price_per_kg else null end,
      'rejection_reason', case when p_rejected_weight_kg > 0 then v_reason else null end,
      'lot_id', v_lot_id, 'payment_request_id', v_payment_id,
      'gross_purchase_amount', v_gross_cost,
      'return_supplier_credit_amount', v_return_credit_applied,
      'dp_paid_amount', v_dp_paid,
      'supplier_receivable_offset', v_receivable_applied,
      'dp_overpayment_receivable', v_dp_excess,
      'net_purchase_amount', v_net_cost),
    v_receipt.tenant_id
  );

  return coalesce(v_payment_id, p_receipt_id);
end;
$function$;

-- Permit a supplier decision to be reconsidered after a previous refusal.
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

revoke all on function public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid) from public, anon, authenticated;
grant execute on function public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid) to service_role;
revoke all on function public.set_supplier_receivable_decision_with_audit(uuid,uuid,boolean,text) from public, anon, authenticated;
grant execute on function public.set_supplier_receivable_decision_with_audit(uuid,uuid,boolean,text) to service_role;
revoke all on function public.close_purchase_request_after_full_rejection() from public, anon, authenticated;

commit;
