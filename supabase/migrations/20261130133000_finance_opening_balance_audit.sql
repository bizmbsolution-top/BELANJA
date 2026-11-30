alter table public.audit_logs drop constraint if exists audit_logs_action_check;
alter table public.audit_logs add constraint audit_logs_action_check check (action = any (array[
'user.created','user.access_updated','user.email_update_requested','user.email_updated','user.email_update_failed',
'user.password_reset_requested','user.password_reset','user.password_reset_failed','supplier.created','supplier.updated',
'purchase_category.created','purchase_category.updated','warehouse.created','warehouse.updated','warehouse.projects_updated',
'expense_category.created','expense_category.updated','uom.created','uom.updated','expense.created','expense.updated',
'expense.submitted','expense.paid','expense.cancelled','expense_document.uploaded','expense_document.deleted',
'expense.payment_evidence_uploaded','project.created','project.updated','fund_request.created','fund_request.executed',
'fund_request.corrected','fund_request_document.uploaded','purchase_request.created','purchase_receipt.created',
'purchase_receipt.updated','purchase_receipt.accepted','purchase_receipt.rejected','purchase_receipt.cancelled','purchase_receipt.inspected',
'purchase_payment.requested','purchase_payment.paid','purchase_payment.cancelled','purchase_receipt_document.uploaded',
'purchase_payment_document.uploaded','lot.created','lot.marked_problematic','lot.restored_normal','lot.cancelled',
'lot.returned','lot.quarantined','customer.created','customer.updated','sales_draft.created','sales.dispatched',
'sales.finalized','sales.ba_document_uploaded','sales_expense_master.created','sales_expense_master.updated',
'sales.expenses_generated','expense.sales_ba_draft_created','expense.sales_ba_submitted','sales_expense_period.closed',
'sales.settlement_received','sales.invoice_deduction_created','sales.invoice_deduction_updated',
'purchase_return.draft_created','purchase_return.posted','purchase_return.cancelled','purchase_return.credit_decision_set',
'purchase_receipt.credit_applied','purchase_receipt.credit_reversed','expense.ap_payment_posted',
'finance.opening_balance.set'
]::text[]));

alter table public.audit_logs drop constraint if exists audit_logs_entity_type_check;
alter table public.audit_logs add constraint audit_logs_entity_type_check check (entity_type = any (array[
'user_access','auth_user','supplier','purchase_category','warehouse','expense_category','uom','expense',
'expense_document','expense_payment_document','project','fund_request','fund_request_document','purchase_request',
'purchase_receipt','purchase_payment_request','purchase_receipt_document','purchase_payment_document','inventory_lot',
'customer','sales_order','sales_expense_master','sales_expense_closing','sales_order_settlement',
'sales_invoice_deduction_component','purchase_return','expense_payment','finance_cash_ledger'
]::text[]));

create or replace function public.set_finance_opening_balance_with_audit(
  p_tenant_id uuid,
  p_actor_user_id uuid,
  p_opening_date date,
  p_amount numeric,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_opening_id uuid;
  v_opening_at timestamptz;
  v_first_movement timestamptz;
begin
  if p_tenant_id is null or p_actor_user_id is null or p_opening_date is null then
    raise exception 'Tenant, pengguna, dan tanggal saldo awal wajib diisi.';
  end if;
  if p_opening_date > (now() at time zone 'Asia/Jakarta')::date then
    raise exception 'Tanggal saldo awal tidak boleh di masa depan.';
  end if;
  if p_amount is null or p_amount < 0 then
    raise exception 'Saldo awal tidak boleh negatif.';
  end if;
  if length(coalesce(p_notes, '')) > 500 then
    raise exception 'Catatan maksimal 500 karakter.';
  end if;

  if not exists (
    select 1
    from public.tenant_memberships m
    join public.tenants t on t.id = m.tenant_id
    where m.tenant_id = p_tenant_id
      and m.user_id = p_actor_user_id
      and m.is_active = true
      and t.status = 'active'
      and (
        m.tenant_role = 'superadmin'
        or exists (
          select 1
          from public.tenant_user_access_profiles ap
          where ap.tenant_id = p_tenant_id
            and ap.user_id = p_actor_user_id
            and ap.is_active = true
            and ap.roles @> '["Finance"]'::jsonb
        )
      )
  ) then
    raise exception 'Hanya Finance atau Superadmin aktif yang dapat menetapkan saldo awal Finance.';
  end if;

  if exists (
    select 1 from public.finance_cash_ledger
    where tenant_id = p_tenant_id and entry_type = 'opening_balance'
  ) then
    raise exception 'Saldo awal Finance sudah pernah ditetapkan.';
  end if;

  v_opening_at := p_opening_date::timestamp at time zone 'Asia/Jakarta';
  select min(transaction_at) into v_first_movement
  from public.finance_cash_ledger
  where tenant_id = p_tenant_id and entry_type <> 'opening_balance';

  if v_first_movement is not null and v_opening_at >= v_first_movement then
    raise exception 'Tanggal saldo awal harus lebih awal dari transaksi Finance pertama (%).', v_first_movement at time zone 'Asia/Jakarta';
  end if;

  insert into public.finance_cash_ledger
    (tenant_id, entry_type, amount, transaction_at, description, source_type, created_by)
  values
    (p_tenant_id, 'opening_balance', p_amount, v_opening_at,
     'Saldo awal Finance' || case when nullif(btrim(p_notes), '') is not null then ' — ' || btrim(p_notes) else '' end,
     'opening_balance', p_actor_user_id)
  returning id into v_opening_id;

  insert into public.audit_logs
    (tenant_id, actor_user_id, action, entity_type, entity_id, after_data)
  values
    (p_tenant_id, p_actor_user_id, 'finance.opening_balance.set', 'finance_cash_ledger', v_opening_id::text,
     jsonb_build_object('opening_date', p_opening_date, 'amount', p_amount, 'notes', nullif(btrim(p_notes), '')));

  return v_opening_id;
end;
$$;
