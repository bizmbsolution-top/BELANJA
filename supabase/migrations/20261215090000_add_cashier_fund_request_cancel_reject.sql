begin;

alter table public.fund_requests
  add column if not exists rejected_at timestamptz,
  add column if not exists rejected_by uuid references auth.users(id) on delete restrict,
  add column if not exists rejection_reason text,
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancelled_by uuid references auth.users(id) on delete restrict,
  add column if not exists cancellation_reason text;

alter table public.fund_requests
  drop constraint if exists fund_requests_status_check;
alter table public.fund_requests
  add constraint fund_requests_status_check
  check (status in ('Menunggu Eksekusi','Selesai','Ditolak','Dibatalkan'));

alter table public.fund_requests
  drop constraint if exists fund_requests_check;
alter table public.fund_requests
  drop constraint if exists fund_requests_decision_fields_check;
alter table public.fund_requests
  add constraint fund_requests_check check (
    (
      status = 'Menunggu Eksekusi'
      and executed_amount is null and payment_method is null and executed_at is null and executed_by is null
      and rejected_at is null and rejected_by is null and rejection_reason is null
      and cancelled_at is null and cancelled_by is null and cancellation_reason is null
    )
    or
    (
      status = 'Selesai'
      and executed_amount >= request_amount and payment_method is not null and executed_at is not null and executed_by is not null
      and rejected_at is null and rejected_by is null and rejection_reason is null
      and cancelled_at is null and cancelled_by is null and cancellation_reason is null
    )
    or
    (
      status = 'Ditolak'
      and executed_amount is null and payment_method is null and executed_at is null and executed_by is null
      and rejected_at is not null and rejected_by is not null
      and length(btrim(coalesce(rejection_reason,''))) between 1 and 1000
      and cancelled_at is null and cancelled_by is null and cancellation_reason is null
    )
    or
    (
      status = 'Dibatalkan'
      and (
        (cancelled_at is null and cancelled_by is null and cancellation_reason is null)
        or
        (cancelled_at is not null and cancelled_by is not null
          and length(btrim(coalesce(cancellation_reason,''))) between 1 and 1000)
      )
    )
  );

alter table public.audit_logs drop constraint if exists audit_logs_action_check;
alter table public.audit_logs add constraint audit_logs_action_check check (action = any (array[
'user.created','user.access_updated','user.email_update_requested','user.email_updated','user.email_update_failed','user.password_reset_requested','user.password_reset','user.password_reset_failed',
'supplier.created','supplier.updated','purchase_category.created','purchase_category.updated','warehouse.created','warehouse.updated','warehouse.projects_updated','expense_category.created','expense_category.updated','uom.created','uom.updated',
'expense.created','expense.updated','expense.submitted','expense.paid','expense.cancelled','expense_document.uploaded','expense_document.deleted','expense.payment_evidence_uploaded',
'project.created','project.updated','fund_request.created','fund_request.executed','fund_request.corrected','fund_request_document.uploaded','fund_request.rejected','fund_request.cancelled',
'purchase_request.created','purchase_receipt.created','purchase_receipt.updated','purchase_receipt.accepted','purchase_receipt.rejected','purchase_receipt.cancelled','purchase_receipt.inspected',
'purchase_payment.requested','purchase_payment.paid','purchase_payment.cancelled','purchase_receipt_document.uploaded','purchase_payment_document.uploaded',
'lot.created','lot.marked_problematic','lot.restored_normal','lot.cancelled','lot.returned','lot.quarantined',
'customer.created','customer.updated','sales_draft.created','sales.dispatched','sales.finalized','sales.ba_document_uploaded','sales_expense_master.created','sales_expense_master.updated',
'sales.expenses_generated','expense.sales_ba_draft_created','expense.sales_ba_submitted','sales_expense_period.closed','sales.settlement_received','sales.invoice_deduction_created','sales.invoice_deduction_updated',
'purchase_return.draft_created','purchase_return.posted','purchase_return.cancelled','purchase_return.credit_decision_set','purchase_receipt.credit_applied','purchase_receipt.credit_reversed','expense.ap_payment_posted','finance.opening_balance.set'
]::text[]));

alter table public.audit_logs drop constraint if exists audit_logs_entity_type_check;
alter table public.audit_logs add constraint audit_logs_entity_type_check check (entity_type = any (array[
'user_access','auth_user','supplier','purchase_category','warehouse','expense_category','uom',
'expense','expense_document','expense_payment_document','project','fund_request','fund_request_document',
'purchase_request','purchase_receipt','purchase_payment_request','purchase_receipt_document',
'purchase_payment_document','inventory_lot','customer','sales_order','sales_expense_master',
'sales_expense_closing','sales_order_settlement','sales_invoice_deduction_component','purchase_return','expense_payment','finance_cash_ledger'
]::text[]));

create or replace function public.reject_fund_request_with_audit(
  p_fund_request_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_reason text
) returns void
language plpgsql security invoker set search_path=public,pg_temp as $$
declare v_request public.fund_requests%rowtype; v_is_finance boolean; v_is_superadmin boolean;
begin
  if p_fund_request_id is null or p_actor_user_id is null or p_tenant_id is null
     or length(btrim(coalesce(p_reason,''))) not between 1 and 1000 then
    raise exception 'Invalid rejection request';
  end if;
  select exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id
    where m.tenant_id=p_tenant_id and m.user_id=p_actor_user_id and m.is_active and t.status='active' and m.tenant_role='superadmin'),
    exists(select 1 from public.tenant_user_access_profiles p join public.tenant_memberships m on m.tenant_id=p.tenant_id and m.user_id=p.user_id
      join public.tenants t on t.id=m.tenant_id
      where p.tenant_id=p_tenant_id and p.user_id=p_actor_user_id and p.is_active and m.is_active and t.status='active' and 'Finance'=any(p.roles))
  into v_is_superadmin,v_is_finance;
  if not (v_is_superadmin or v_is_finance) then raise exception 'Finance role required'; end if;

  select * into v_request from public.fund_requests
    where id=p_fund_request_id and tenant_id=p_tenant_id for update;
  if not found then raise exception 'Fund request not found'; end if;
  if v_request.status <> 'Menunggu Eksekusi' then raise exception 'Fund request is no longer pending'; end if;

  update public.fund_requests set status='Ditolak', rejected_at=now(), rejected_by=p_actor_user_id,
    rejection_reason=btrim(p_reason), updated_at=now()
  where id=p_fund_request_id;

  insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_tenant_id,p_actor_user_id,'fund_request.rejected','fund_request',p_fund_request_id::text,
    jsonb_build_object('status',v_request.status),
    jsonb_build_object('code',v_request.code,'status','Ditolak','reason',btrim(p_reason),'project_id',v_request.project_id,'requester_id',v_request.requested_by,'rejected_at',now()));
end; $$;

create or replace function public.cancel_fund_request_with_audit(
  p_fund_request_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_reason text
) returns void
language plpgsql security invoker set search_path=public,pg_temp as $$
declare v_request public.fund_requests%rowtype; v_is_cashier boolean; v_is_superadmin boolean;
begin
  if p_fund_request_id is null or p_actor_user_id is null or p_tenant_id is null
     or length(btrim(coalesce(p_reason,''))) not between 1 and 1000 then
    raise exception 'Invalid cancellation request';
  end if;
  select exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id
    where m.tenant_id=p_tenant_id and m.user_id=p_actor_user_id and m.is_active and t.status='active' and m.tenant_role='superadmin'),
    exists(select 1 from public.tenant_user_access_profiles p join public.tenant_memberships m on m.tenant_id=p.tenant_id and m.user_id=p.user_id
      join public.tenants t on t.id=m.tenant_id
      where p.tenant_id=p_tenant_id and p.user_id=p_actor_user_id and p.is_active and m.is_active and t.status='active' and 'Cashier'=any(p.roles))
  into v_is_superadmin,v_is_cashier;
  if not (v_is_superadmin or v_is_cashier) then raise exception 'Cashier role required'; end if;

  select * into v_request from public.fund_requests
    where id=p_fund_request_id and tenant_id=p_tenant_id for update;
  if not found then raise exception 'Fund request not found'; end if;
  if v_request.requested_by <> p_actor_user_id and not v_is_superadmin then raise exception 'Only the requester may cancel'; end if;
  if v_request.status <> 'Menunggu Eksekusi' then raise exception 'Fund request is no longer pending'; end if;

  update public.fund_requests set status='Dibatalkan', cancelled_at=now(), cancelled_by=p_actor_user_id,
    cancellation_reason=btrim(p_reason), updated_at=now()
  where id=p_fund_request_id;

  insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_tenant_id,p_actor_user_id,'fund_request.cancelled','fund_request',p_fund_request_id::text,
    jsonb_build_object('status',v_request.status),
    jsonb_build_object('code',v_request.code,'status','Dibatalkan','reason',btrim(p_reason),'project_id',v_request.project_id,'requester_id',v_request.requested_by,'cancelled_at',now()));
end; $$;

revoke all on function public.reject_fund_request_with_audit(uuid,uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.cancel_fund_request_with_audit(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.reject_fund_request_with_audit(uuid,uuid,uuid,text) to service_role;
grant execute on function public.cancel_fund_request_with_audit(uuid,uuid,uuid,text) to service_role;

commit;
