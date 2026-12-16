-- BELANJA: DP-aware receipt settlement and supplier-offset payment guard.
-- Branch-only migration; not applied to Staging or Production.
begin;

-- Extend strict audit allow-lists for the new DP entities and lifecycle events.
alter table public.audit_logs drop constraint if exists audit_logs_action_check;
alter table public.audit_logs add constraint audit_logs_action_check check (
  action = any (array[
    'user.created','user.access_updated','user.email_update_requested','user.email_updated','user.email_update_failed','user.password_reset_requested','user.password_reset','user.password_reset_failed',
    'supplier.created','supplier.updated','purchase_category.created','purchase_category.updated','warehouse.created','warehouse.updated','warehouse.projects_updated','expense_category.created','expense_category.updated','uom.created','uom.updated',
    'expense.created','expense.updated','expense.submitted','expense.paid','expense.cancelled','expense.rejected','expense_document.uploaded','expense_document.deleted','expense.payment_evidence_uploaded',
    'project.created','project.updated','fund_request.created','fund_request.executed','fund_request.corrected','fund_request_document.uploaded','fund_request.rejected','fund_request.cancelled',
    'purchase_request.created','purchase_request.cancelled','purchase_receipt.created','purchase_receipt.updated','purchase_receipt.accepted','purchase_receipt.rejected','purchase_receipt.cancelled','purchase_receipt.inspected',
    'purchase_payment.requested','purchase_payment.paid','purchase_payment.cancelled','purchase_payment.rejected','purchase_receipt_document.uploaded','purchase_payment_document.uploaded',
    'lot.created','lot.marked_problematic','lot.restored_normal','lot.cancelled','lot.returned','lot.quarantined','customer.created','customer.updated',
    'sales_draft.created','sales.dispatched','sales.finalized','sales.ba_document_uploaded','sales_expense_master.created','sales_expense_master.updated','sales.expenses_generated',
    'expense.sales_ba_draft_created','expense.sales_ba_submitted','sales_expense_period.closed','sales.settlement_received','sales.invoice_deduction_created','sales.invoice_deduction_updated',
    'purchase_return.draft_created','purchase_return.posted','purchase_return.cancelled','purchase_return.credit_decision_set','purchase_receipt.credit_applied','purchase_receipt.credit_reversed',
    'expense.ap_payment_posted','finance.opening_balance.set',
    'purchase_down_payment.requested','purchase_down_payment.approved','purchase_down_payment.rejected','purchase_down_payment.paid','purchase_down_payment.completed',
    'purchase_request.cancelled_after_dp_rejection','supplier_receivable.decision_recorded','supplier_receivable.created','supplier_receivable.allocated','supplier_receivable.allocation_reversed'
  ]::text[])
);

alter table public.audit_logs drop constraint if exists audit_logs_entity_type_check;
alter table public.audit_logs add constraint audit_logs_entity_type_check check (
  entity_type = any (array[
    'user_access','auth_user','supplier','purchase_category','warehouse','expense_category','uom','expense','expense_document','expense_payment_document',
    'project','fund_request','fund_request_document','purchase_request','purchase_receipt','purchase_payment_request','purchase_receipt_document','purchase_payment_document',
    'inventory_lot','customer','sales_order','sales_expense_master','sales_expense_closing','sales_order_settlement','sales_invoice_deduction_component','purchase_return','expense_payment','finance_cash_ledger',
    'purchase_down_payment_request','supplier_receivable','supplier_receivable_allocation'
  ]::text[])
);

-- Preserve the existing receipt inspection, lot creation, movement, Return-credit,
-- and settlement-request behavior. Add DP deduction and agreed supplier offsets
-- inside the same transaction.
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

  -- A DP request must be fully paid before its PO can be received.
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
      decision_reason = case when p_accepted_weight_kg = 0 then v_reason else null end,
      received_weight_kg = v_total_weight,
      accepted_weight_kg = p_accepted_weight_kg,
      rejected_weight_kg = p_rejected_weight_kg,
      rejection_reason = case when p_rejected_weight_kg > 0 then v_reason else null end,
      completed_at = now(), completed_by = p_actor_user_id,
      updated_at = now(), updated_by = p_actor_user_id
  where id = p_receipt_id and tenant_id = v_receipt.tenant_id;

  if p_accepted_weight_kg > 0 then
    v_gross_cost := round(p_accepted_weight_kg * v_request.price_per_kg, 2);

    -- Existing Return Supplier credit lifecycle remains separate and unchanged.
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

    -- DP reduces the amount due before older agreed receivables are allocated.
    v_dp_excess := greatest(v_dp_paid - greatest(v_gross_cost - v_return_credit_applied, 0), 0);
    v_remaining_due := greatest(v_gross_cost - v_return_credit_applied - v_dp_paid, 0);

    -- Apply only explicit, accepted receivables belonging to this tenant and supplier.
    -- Do not consume more receivable than the current cash amount still due.
    if v_remaining_due > 0 then
      for v_receivable in
        select *
        from public.supplier_receivables
        where tenant_id = v_receipt.tenant_id
          and supplier_id = v_request.supplier_id
          and source_receipt_id <> p_receipt_id
          and status = 'Disetujui'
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
              else 'Disetujui'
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
      v_request.price_per_kg, v_gross_cost, p_actor_user_id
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
      case when v_net_cost = 0 and (v_return_credit_applied > 0 or v_receivable_applied > 0) then 'Supplier Credit' else null end,
      case when v_net_cost = 0 then
        'Dilunasi melalui DP, kredit Return Supplier, dan/atau piutang supplier yang disetujui'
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
        'grade_unit', v_receipt.value_unit, 'purchase_price_per_kg', v_request.price_per_kg,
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

  -- If every delivered item is rejected, the full paid DP becomes a supplier
  -- receivable. It must not remain as an untracked completed cash advance.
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

-- Block cash settlement while any supplier receivable for that supplier remains
-- pending confirmation or was refused. Procurement must record acceptance first.
create or replace function public.pay_purchase_payment_with_audit(
  p_payment_request_id uuid,
  p_actor_user_id uuid
) returns void
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_payment public.purchase_payment_requests%rowtype;
  v_receipt public.purchase_receipts%rowtype;
  v_request public.purchase_requests%rowtype;
  v_balance numeric;
begin
  select * into v_payment
  from public.purchase_payment_requests
  where id = p_payment_request_id
  for update;

  if not found or v_payment.status <> 'Menunggu Pembayaran' then
    raise exception 'Payment request is not awaiting payment';
  end if;

  if not exists (
    select 1 from public.purchase_payment_documents
    where payment_request_id = p_payment_request_id
  ) then
    raise exception 'Transfer evidence required';
  end if;

  select * into v_receipt
  from public.purchase_receipts
  where id = v_payment.receipt_id and tenant_id = v_payment.tenant_id;

  if not found then
    raise exception 'Receipt not found';
  end if;

  select * into v_request
  from public.purchase_requests
  where id = v_receipt.purchase_request_id and tenant_id = v_receipt.tenant_id;

  if not found then
    raise exception 'Purchase request not found';
  end if;

  if exists (
    select 1 from public.supplier_receivables sr
    where sr.tenant_id = v_payment.tenant_id
      and sr.supplier_id = v_request.supplier_id
      and sr.remaining_amount > 0
      and sr.status in ('Menunggu Konfirmasi Supplier', 'Ditolak')
  ) then
    raise exception 'Pembayaran diblokir: Procurement harus menyelesaikan konfirmasi pemotongan piutang supplier terlebih dahulu';
  end if;

  perform 1 from public.projects
  where id = v_request.project_id and is_active
  for update;

  if not found then
    raise exception 'Project unavailable';
  end if;

  select coalesce(sum(amount), 0) into v_balance
  from public.project_cash_ledger
  where tenant_id = v_payment.tenant_id and project_id = v_request.project_id;

  if v_balance < v_payment.amount then
    raise exception 'Insufficient project cash balance';
  end if;

  update public.purchase_payment_requests
  set status = 'Lunas', paid_amount = amount, paid_at = now(),
      paid_by = p_actor_user_id, payment_method = 'Transfer'
  where id = p_payment_request_id and tenant_id = v_payment.tenant_id;

  insert into public.project_cash_ledger (
    tenant_id, project_id, purchase_payment_request_id,
    entry_type, amount, description, created_by
  ) values (
    v_payment.tenant_id, v_request.project_id, p_payment_request_id,
    'debit', -v_payment.amount,
    'Pembayaran Pembelian ' || v_request.code || ' / ' || v_receipt.code,
    p_actor_user_id
  );

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    v_payment.tenant_id, p_actor_user_id, 'purchase_payment.paid',
    'purchase_payment_request', p_payment_request_id::text,
    jsonb_build_object('amount', v_payment.amount, 'project_id', v_request.project_id,
      'purchase_request_id', v_request.id, 'receipt_id', v_receipt.id,
      'paid_at', now(), 'project_balance_before', v_balance,
      'project_balance_after', v_balance - v_payment.amount)
  );
end;
$function$;

revoke all on function public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid) from public, anon, authenticated;
grant execute on function public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid) to service_role;
revoke all on function public.pay_purchase_payment_with_audit(uuid,uuid) from public, anon, authenticated;
grant execute on function public.pay_purchase_payment_with_audit(uuid,uuid) to service_role;

commit;
