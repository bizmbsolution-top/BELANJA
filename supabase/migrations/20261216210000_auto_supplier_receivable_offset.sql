-- Automatically offset all open supplier receivables on the next accepted receipt.
-- Partial balances carry forward. Supplier decision status never blocks an automatic offset.
begin;

do $migration$
declare
  v_def text;
  v_payment_def text;
  v_old_filter text := E'          and status = ''Disetujui''\n          and remaining_amount > 0';
  v_old_status text := E'              else ''Disetujui''\n            end,';
  v_payment_guard text := $guard$  if exists (
    select 1 from public.supplier_receivables sr
    where sr.tenant_id = v_payment.tenant_id
      and sr.supplier_id = v_request.supplier_id
      and sr.remaining_amount > 0
      and sr.status in ('Menunggu Konfirmasi Supplier', 'Ditolak')
  ) then
    raise exception 'Pembayaran diblokir: Procurement harus menyelesaikan konfirmasi pemotongan piutang supplier terlebih dahulu';
  end if;

$guard$;
begin
  v_def := pg_get_functiondef('public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid)'::regprocedure);
  if position(v_old_filter in v_def) = 0 then
    raise exception 'Supplier receivable status filter not found; migration stopped';
  end if;
  v_def := replace(v_def, v_old_filter, E'          and remaining_amount > 0');
  if position(v_old_status in v_def) = 0 then
    raise exception 'Supplier receivable partial status update not found; migration stopped';
  end if;
  v_def := replace(v_def, v_old_status, E'              else v_receivable.status\n            end,');
  execute v_def;

  v_payment_def := pg_get_functiondef('public.pay_purchase_payment_with_audit(uuid,uuid)'::regprocedure);
  -- Older deployments kept the payment guard in the two-argument RPC.
  -- Newer tax-aware deployments delegate this overload to the three-argument
  -- RPC, where the guard may already have been removed. Only replace it when present.
  if position(v_payment_guard in v_payment_def) > 0 then
    v_payment_def := replace(v_payment_def, v_payment_guard, '');
    execute v_payment_def;
  end if;
end;
$migration$;

revoke all on function public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid) from public, anon, authenticated;
grant execute on function public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid) to service_role;
revoke all on function public.pay_purchase_payment_with_audit(uuid,uuid) from public, anon, authenticated;
grant execute on function public.pay_purchase_payment_with_audit(uuid,uuid) to service_role;

commit;
