-- Align AP purchase-payment RPC with the tested Restore database.
-- Exact live Restore function body; this RPC remains Transfer-only and requires transfer evidence.
-- Cash payment mode is intentionally not invented here; it needs a separately verified workflow.
begin;

CREATE OR REPLACE FUNCTION public.pay_purchase_payment_with_audit(p_payment_request_id uuid, p_actor_user_id uuid, p_tax_component_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_payment public.purchase_payment_requests%rowtype;
  v_receipt public.purchase_receipts%rowtype;
  v_request public.purchase_requests%rowtype;
  v_balance numeric;
  v_additions numeric := 0;
  v_withheld numeric := 0;
  v_net numeric := 0;
  v_tax_count integer := 0;
begin
  select * into v_payment from public.purchase_payment_requests where id=p_payment_request_id for update;
  if not found or v_payment.status<>'Menunggu Pembayaran' then raise exception 'Payment request is not awaiting payment'; end if;
  if not exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id and t.status='active'
    where m.tenant_id=v_payment.tenant_id and m.user_id=p_actor_user_id and m.is_active=true)
    then raise exception 'Active tenant membership required'; end if;
  if not exists(select 1 from public.purchase_payment_documents where payment_request_id=p_payment_request_id)
    then raise exception 'Transfer evidence required'; end if;

  select * into v_receipt from public.purchase_receipts where id=v_payment.receipt_id and tenant_id=v_payment.tenant_id;
  if not found then raise exception 'Receipt not found'; end if;
  select * into v_request from public.purchase_requests where id=v_receipt.purchase_request_id and tenant_id=v_receipt.tenant_id;
  if not found then raise exception 'Purchase request not found'; end if;

  if coalesce(cardinality(p_tax_component_ids),0)>10 then raise exception 'At most 10 tax components may be applied'; end if;
  select count(distinct x) into v_tax_count from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) x;
  if coalesce(cardinality(p_tax_component_ids),0)<>v_tax_count then raise exception 'Duplicate tax component selection'; end if;
  if exists (
    select 1 from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
    where not exists (
      select 1 from public.sales_invoice_deduction_components c
      where c.tenant_id=v_payment.tenant_id and c.id=selected.id and c.is_active
        and c.applies_to @> array['AP']::text[] and c.ap_tax_treatment in ('add','withhold')
        and selected.id = any(coalesce(v_request.ap_tax_component_ids,array[]::uuid[]))
    )
  ) then raise exception 'Selected tax is not active or is not assigned to this supplier for AP'; end if;

  select
    coalesce(sum(case when c.ap_tax_treatment='add' then
      case when c.calculation_method='percent' then round(coalesce(v_receipt.gross_purchase_amount,v_payment.amount)*c.default_value/100,2) else c.default_value end else 0 end),0),
    coalesce(sum(case when c.ap_tax_treatment='withhold' then
      case when c.calculation_method='percent' then round(v_payment.amount*c.default_value/100,2) else c.default_value end else 0 end),0)
  into v_additions,v_withheld
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c on c.tenant_id=v_payment.tenant_id and c.id=selected.id;

  if v_withheld>v_payment.amount+v_additions then raise exception 'Withholding tax exceeds supplier payment amount'; end if;
  v_net:=round(v_payment.amount+v_additions-v_withheld,2);
  perform 1 from public.projects where id=v_request.project_id and is_active for update;
  if not found then raise exception 'Project unavailable'; end if;
  select coalesce(sum(amount),0) into v_balance from public.project_cash_ledger
    where tenant_id=v_payment.tenant_id and project_id=v_request.project_id;
  if v_balance<v_net then raise exception 'Insufficient project cash balance'; end if;

  update public.purchase_payment_requests set status='Lunas',paid_amount=amount,
    tax_withheld_amount=v_withheld,tax_added_amount=v_additions,net_paid_amount=v_net,
    paid_at=now(),paid_by=p_actor_user_id,payment_method='Transfer'
  where id=p_payment_request_id and tenant_id=v_payment.tenant_id;

  if v_net>0 then
    insert into public.project_cash_ledger(tenant_id,project_id,purchase_payment_request_id,entry_type,amount,description,created_by)
    values(v_payment.tenant_id,v_request.project_id,p_payment_request_id,'debit',-v_net,
      'Pembayaran Pembelian '||v_request.code||' / '||v_receipt.code,p_actor_user_id);
  end if;

  delete from public.purchase_payment_tax_lines where tenant_id=v_payment.tenant_id
    and purchase_payment_request_id=p_payment_request_id;
  insert into public.purchase_payment_tax_lines(
    tenant_id,purchase_payment_request_id,component_id,code_snapshot,name_snapshot,tax_type,tax_direction,
    ar_tax_treatment,ap_tax_treatment,calculation_method,calculation_value,base_amount,tax_amount,created_by
  )
  select v_payment.tenant_id,p_payment_request_id,c.id,c.code,c.name,c.tax_type,c.tax_direction,
    c.ar_tax_treatment,c.ap_tax_treatment,c.calculation_method,c.default_value,
    case when c.ap_tax_treatment='add' then coalesce(v_receipt.gross_purchase_amount,v_payment.amount) else v_payment.amount end,
    case when c.calculation_method='percent' then round((case when c.ap_tax_treatment='add' then coalesce(v_receipt.gross_purchase_amount,v_payment.amount) else v_payment.amount end)*c.default_value/100,2) else c.default_value end,
    p_actor_user_id
  from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
  join public.sales_invoice_deduction_components c on c.tenant_id=v_payment.tenant_id and c.id=selected.id;

  insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,after_data)
  values(v_payment.tenant_id,p_actor_user_id,'purchase_payment.paid','purchase_payment_request',
    p_payment_request_id::text,jsonb_build_object('gross_amount',v_payment.amount,
    'tax_added_amount',v_additions,'tax_withheld_amount',v_withheld,'net_paid_amount',v_net,
    'tax_lines',v_tax_count,'project_id',v_request.project_id,'purchase_request_id',v_request.id,
    'receipt_id',v_receipt.id,'paid_at',now(),'project_balance_before',v_balance,
    'project_balance_after',v_balance-v_net));
end;
$function$;

CREATE OR REPLACE FUNCTION public.pay_purchase_payment_with_audit(p_payment_request_id uuid, p_actor_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  perform public.pay_purchase_payment_with_audit(p_payment_request_id,p_actor_user_id,array[]::uuid[]);
end;
$function$;

revoke all on function public.pay_purchase_payment_with_audit(uuid,uuid,uuid[]) from public, anon, authenticated;
grant execute on function public.pay_purchase_payment_with_audit(uuid,uuid,uuid[]) to service_role;
revoke all on function public.pay_purchase_payment_with_audit(uuid,uuid) from public, anon, authenticated;
grant execute on function public.pay_purchase_payment_with_audit(uuid,uuid) to service_role;

commit;
