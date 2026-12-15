-- Purchase workflow: requester cancellation before receipt and Finance rejection of payment requests.
alter table public.purchase_requests
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancelled_by uuid references auth.users(id) on delete set null,
  add column if not exists cancellation_reason text;

alter table public.purchase_payment_requests
  add column if not exists rejected_at timestamptz,
  add column if not exists rejected_by uuid references auth.users(id) on delete set null,
  add column if not exists rejection_reason text;

alter table public.purchase_payment_requests
  drop constraint if exists purchase_payment_requests_status_check;
alter table public.purchase_payment_requests
  add constraint purchase_payment_requests_status_check
  check (status = any (array['Menunggu Pembayaran','Lunas','Dibatalkan','Ditolak']::text[]));

alter table public.audit_logs drop constraint if exists audit_logs_action_check;
alter table public.audit_logs add constraint audit_logs_action_check check (action = any (array[
'user.created','user.access_updated','user.email_update_requested','user.email_updated','user.email_update_failed','user.password_reset_requested','user.password_reset','user.password_reset_failed',
'supplier.created','supplier.updated','purchase_category.created','purchase_category.updated','warehouse.created','warehouse.updated','warehouse.projects_updated',
'expense_category.created','expense_category.updated','uom.created','uom.updated','expense.created','expense.updated','expense.submitted','expense.paid','expense.cancelled',
'expense_document.uploaded','expense_document.deleted','expense.payment_evidence_uploaded','project.created','project.updated','fund_request.created','fund_request.executed','fund_request.corrected','fund_request_document.uploaded',
'fund_request.rejected','fund_request.cancelled',
'purchase_request.created','purchase_request.cancelled','purchase_receipt.created','purchase_receipt.updated','purchase_receipt.accepted','purchase_receipt.rejected','purchase_receipt.cancelled','purchase_receipt.inspected',
'purchase_payment.requested','purchase_payment.paid','purchase_payment.cancelled','purchase_payment.rejected','purchase_receipt_document.uploaded','purchase_payment_document.uploaded',
'lot.created','lot.marked_problematic','lot.restored_normal','lot.cancelled','lot.returned','lot.quarantined',
'customer.created','customer.updated','sales_draft.created','sales.dispatched','sales.finalized','sales.ba_document_uploaded',
'sales_expense_master.created','sales_expense_master.updated','sales.expenses_generated','expense.sales_ba_draft_created','expense.sales_ba_submitted','sales_expense_period.closed','sales.settlement_received','sales.invoice_deduction_created','sales.invoice_deduction_updated',
'purchase_return.draft_created','purchase_return.posted','purchase_return.cancelled','purchase_return.credit_decision_set','purchase_receipt.credit_applied','purchase_receipt.credit_reversed',
'expense.ap_payment_posted','finance.opening_balance.set'
]::text[]));

create or replace function public.cancel_purchase_request_by_requester_with_audit(
  p_purchase_request_id uuid,
  p_actor_user_id uuid,
  p_tenant_id uuid,
  p_reason text
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_request public.purchase_requests%rowtype;
begin
  if length(btrim(coalesce(p_reason,''))) < 3 or length(btrim(p_reason)) > 1000 then
    raise exception 'Alasan pembatalan wajib diisi (3-1000 karakter)';
  end if;

  select * into v_request
  from public.purchase_requests
  where id=p_purchase_request_id and tenant_id=p_tenant_id
  for update;

  if not found then raise exception 'Permintaan pembelian tidak ditemukan'; end if;
  if v_request.created_by is distinct from p_actor_user_id then
    raise exception 'Hanya Pengaju yang dapat membatalkan permintaan ini';
  end if;
  if v_request.status <> 'Menunggu Barang' then
    raise exception 'Hanya permintaan yang masih menunggu barang yang dapat dibatalkan';
  end if;
  if exists (
    select 1 from public.purchase_receipts r
    where r.tenant_id=p_tenant_id and r.purchase_request_id=v_request.id
  ) then
    raise exception 'Penerimaan sudah mulai dicatat; permintaan tidak dapat dibatalkan dari tahap ini';
  end if;

  update public.purchase_requests
  set status='Dibatalkan',
      cancelled_at=now(),
      cancelled_by=p_actor_user_id,
      cancellation_reason=left(btrim(p_reason),1000),
      updated_at=now(),
      updated_by=p_actor_user_id
  where id=v_request.id;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data,tenant_id)
  values (
    p_actor_user_id,'purchase_request.cancelled','purchase_request',v_request.id::text,
    jsonb_build_object('status',v_request.status),
    jsonb_build_object('status','Dibatalkan','reason',left(btrim(p_reason),1000),'project_id',v_request.project_id),
    p_tenant_id
  );
  return v_request.id;
end;
$$;

create or replace function public.reject_purchase_payment_with_audit(
  p_payment_request_id uuid,
  p_actor_user_id uuid,
  p_tenant_id uuid,
  p_reason text
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.purchase_payment_requests%rowtype;
  v_receipt public.purchase_receipts%rowtype;
  v_request public.purchase_requests%rowtype;
begin
  if length(btrim(coalesce(p_reason,''))) < 3 or length(btrim(p_reason)) > 1000 then
    raise exception 'Alasan penolakan wajib diisi (3-1000 karakter)';
  end if;

  select * into v_payment
  from public.purchase_payment_requests
  where id=p_payment_request_id and tenant_id=p_tenant_id
  for update;

  if not found or v_payment.status <> 'Menunggu Pembayaran' then
    raise exception 'Hanya pengajuan pembayaran yang masih menunggu yang dapat ditolak';
  end if;
  if coalesce(v_payment.paid_amount,0) > 0 then
    raise exception 'Pembayaran sudah pernah dilakukan dan tidak dapat ditolak';
  end if;

  select * into v_receipt
  from public.purchase_receipts
  where id=v_payment.receipt_id and tenant_id=p_tenant_id;
  if not found then raise exception 'Data penerimaan tidak ditemukan'; end if;

  select * into v_request
  from public.purchase_requests
  where id=v_receipt.purchase_request_id and tenant_id=p_tenant_id;
  if not found then raise exception 'Permintaan pembelian tidak ditemukan'; end if;

  update public.purchase_payment_requests
  set status='Ditolak',
      rejected_at=now(),
      rejected_by=p_actor_user_id,
      rejection_reason=left(btrim(p_reason),1000)
  where id=v_payment.id;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data,tenant_id)
  values (
    p_actor_user_id,'purchase_payment.rejected','purchase_payment_request',v_payment.id::text,
    jsonb_build_object('status',v_payment.status,'amount',v_payment.amount),
    jsonb_build_object('status','Ditolak','amount',v_payment.amount,'reason',left(btrim(p_reason),1000),
      'purchase_request_id',v_request.id,'receipt_id',v_receipt.id,'project_id',v_request.project_id),
    p_tenant_id
  );
  return v_payment.id;
end;
$$;

revoke all on function public.cancel_purchase_request_by_requester_with_audit(uuid,uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.reject_purchase_payment_with_audit(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.cancel_purchase_request_by_requester_with_audit(uuid,uuid,uuid,text) to service_role;
grant execute on function public.reject_purchase_payment_with_audit(uuid,uuid,uuid,text) to service_role;
