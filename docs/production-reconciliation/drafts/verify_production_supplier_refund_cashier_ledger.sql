-- Structural assertions for Production Return-refund cashier ledger draft.
-- Run only on a disposable rehearsal database after Phases 1–3.
-- Read-only; no business data is inserted or modified.

do $assert$
declare
  v_def text;
  v_rls boolean;
begin
  if to_regclass('public.supplier_refund_receipts') is null then
    raise exception 'supplier_refund_receipts table is missing';
  end if;

  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid='public.project_cash_ledger'::regclass
    and conname='project_cash_ledger_source_check';
  if v_def is null or position('supplier_refund_receipt_id' in v_def)=0
     or position('purchase_down_payment_id' in v_def)=0 then
    raise exception 'Project cash ledger six-source check is missing';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid='public.project_cash_ledger'::regclass
      and conname='project_cash_ledger_supplier_refund_receipt_fk'
  ) then
    raise exception 'Project cash refund receipt tenant FK is missing';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname='public'
      and indexname='project_cash_ledger_supplier_refund_receipt_uidx'
  ) then
    raise exception 'Unique project cash refund receipt index is missing';
  end if;

  select c.relrowsecurity into v_rls
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relname='supplier_refund_receipts';
  if coalesce(v_rls,false)=false then
    raise exception 'RLS is not enabled on supplier_refund_receipts';
  end if;

  if exists (
    select 1 from information_schema.role_table_grants
    where table_schema='public' and table_name='supplier_refund_receipts'
      and grantee in ('anon','authenticated')
      and privilege_type in ('SELECT','INSERT','UPDATE','DELETE')
  ) then
    raise exception 'Browser role has direct grants on supplier_refund_receipts';
  end if;

  if not exists (
    select 1 from storage.buckets
    where id='expense-payment-evidence' and public=false
  ) then
    raise exception 'Existing private expense-payment-evidence bucket is missing or public';
  end if;

  if to_regprocedure('public.record_supplier_refund_receipt_with_audit(uuid,numeric,timestamptz,text,text,text,uuid)') is null then
    raise exception 'Refund receipt RPC signature is missing';
  end if;

  select pg_get_functiondef(p.oid) into v_def
  from pg_proc p
  where p.oid='public.record_supplier_refund_receipt_with_audit(uuid,numeric,timestamptz,text,text,text,uuid)'::regprocedure;
  if position('project_cash_ledger' in v_def)=0
     or position('supplier_refund_receipt_id' in v_def)=0
     or position('source_return_credit_id' in v_def)=0 then
    raise exception 'Refund receipt RPC does not atomically create project cash credit';
  end if;

  if has_function_privilege('anon','public.record_supplier_refund_receipt_with_audit(uuid,numeric,timestamptz,text,text,text,uuid)'::regprocedure,'EXECUTE')
     or has_function_privilege('authenticated','public.record_supplier_refund_receipt_with_audit(uuid,numeric,timestamptz,text,text,text,uuid)'::regprocedure,'EXECUTE')
     or not has_function_privilege('service_role','public.record_supplier_refund_receipt_with_audit(uuid,numeric,timestamptz,text,text,text,uuid)'::regprocedure,'EXECUTE') then
    raise exception 'Refund receipt RPC grants are not service-role-only';
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgrelid='public.purchase_return_supplier_credits'::regclass
      and tgname='trg_create_supplier_return_refund_receivable'
      and not tgisinternal
  ) then
    raise exception 'Return-to-supplier-receivable trigger is missing';
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgrelid='public.supplier_receivables'::regclass
      and tgname='trg_sync_supplier_return_refund_balance'
      and not tgisinternal
  ) then
    raise exception 'Supplier receivable to Return balance sync trigger is missing';
  end if;
end;
$assert$;

select jsonb_build_object(
 'result','passed',
 'checked_at',now(),
 'refund_receipt_table',true,
 'project_cash_six_source_constraint',true,
 'unique_cash_credit_per_refund_receipt',true,
 'private_evidence_bucket',true,
 'atomic_refund_receipt_rpc',true,
 'return_and_receivable_sync_triggers',true
) as refund_cashier_assertion_result;
