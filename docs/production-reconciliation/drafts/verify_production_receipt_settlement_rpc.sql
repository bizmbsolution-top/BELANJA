-- Structural assertions for Production receipt-settlement RPC draft.
-- Run only on a disposable rehearsal database after Phase 1 + Phase 2 drafts.
-- Read-only; no transaction data is created or changed.

do $assert$
declare
  v_def text;
  v_security_definer boolean;
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='purchase_receipts'
      and column_name='real_price_per_kg'
      and data_type='numeric' and numeric_precision=18 and numeric_scale=2
      and is_nullable='YES'
  ) then
    raise exception 'purchase_receipts.real_price_per_kg numeric(18,2) is missing';
  end if;

  if to_regprocedure('public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid)') is null then
    raise exception 'Expected six-argument receipt RPC signature is missing';
  end if;

  select pg_get_functiondef(p.oid),p.prosecdef
    into v_def,v_security_definer
  from pg_proc p
  where p.oid='public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid)'::regprocedure;

  if position('real_price_per_kg' in v_def)=0
     or position('supplier_receivable_allocations' in v_def)=0
     or position('purchase_down_payment_requests' in v_def)=0
     or position('purchase_return_supplier_credits' in v_def)=0 then
    raise exception 'Receipt RPC is missing real price, DP, Return-credit, or receivable logic';
  end if;

  if position('supplier_id = v_request.supplier_id' in v_def)=0 then
    raise exception 'Receipt RPC is missing same-supplier receivable filter';
  end if;

  if v_security_definer then
    raise exception 'Receipt RPC unexpectedly became SECURITY DEFINER; review privileges/search_path';
  end if;

  if not exists (
    select 1 from pg_proc p
    where p.oid='public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid)'::regprocedure
      and has_function_privilege('service_role',p.oid,'EXECUTE')
  ) then
    raise exception 'service_role lacks execute on receipt RPC';
  end if;

  if exists (
    select 1 from pg_proc p
    where p.oid='public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid)'::regprocedure
      and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))
  ) then
    raise exception 'Browser role has execute on receipt RPC';
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgrelid='public.purchase_receipts'::regclass
      and tgname='trg_close_purchase_request_after_full_rejection'
      and not tgisinternal
  ) then
    raise exception 'Full-rejection PO close trigger is missing';
  end if;
end;
$assert$;

select jsonb_build_object(
 'result','passed',
 'checked_at',now(),
 'real_price_column',true,
 'six_argument_receipt_rpc',true,
 'dp_return_and_same_supplier_offset',true,
 'service_role_only_execute',true,
 'full_rejection_close_trigger',true
) as receipt_rpc_assertion_result;
