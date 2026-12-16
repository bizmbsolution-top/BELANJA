-- Complete remaining Production RLS policies, triggers, and AP schema metadata.
CREATE OR REPLACE FUNCTION public.enforce_sales_allocation_excludes_quarantine()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_lot public.inventory_lots%rowtype;
  v_order_status text;
  v_stock numeric;
  v_quarantine numeric;
  v_reserved numeric;
begin
  select * into v_lot from public.inventory_lots where id=new.lot_id for update;
  if not found then raise exception 'Inventory Lot tidak ditemukan'; end if;
  select status into v_order_status from public.sales_orders where id=new.sales_order_id and tenant_id=new.tenant_id;
  if v_order_status is distinct from 'Draft' then raise exception 'Alokasi hanya dapat dibuat untuk Draft Penjualan'; end if;
  select coalesce(sum(case when movement_type in ('sale_dispatch','purchase_return') then -weight_kg else weight_kg end),0)
    into v_stock from public.inventory_movements where lot_id=new.lot_id;
  select coalesce(sum(quarantined_weight_kg-returned_weight_kg-released_weight_kg),0)
    into v_quarantine from public.inventory_lot_quarantines where lot_id=new.lot_id and status='Active';
  if v_lot.is_problematic then v_quarantine:=greatest(v_quarantine,v_stock); end if;
  select coalesce(sum(a.allocated_weight_kg),0) into v_reserved
    from public.sales_order_lot_allocations a
    join public.sales_orders s on s.id=a.sales_order_id
    where a.lot_id=new.lot_id and s.status='Draft'
      and (tg_op='INSERT' or a.id<>new.id);
  if v_reserved+new.allocated_weight_kg > greatest(v_stock-v_quarantine,0)+0.0001 then
    raise exception 'Stok normal Lot tidak mencukupi setelah dikurangi Karantina';
  end if;
  return new;
end; $function$;

REVOKE ALL ON FUNCTION public.enforce_sales_allocation_excludes_quarantine() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.enforce_sales_allocation_excludes_quarantine() TO service_role;

CREATE OR REPLACE FUNCTION public.finance_cash_sync_fund_request()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if new.executed_at is not null and coalesce(new.executed_amount, 0) > 0 then
    insert into public.finance_cash_ledger
      (tenant_id, entry_type, amount, transaction_at, description, reference_code, source_type, source_id, created_by)
    select new.tenant_id, 'debit', new.executed_amount, new.executed_at,
      'Transfer dana ke Project ' || coalesce(pr.code || ' · ' || pr.name, pr.name, 'Project'),
      new.code, 'fund_request', new.id, new.executed_by
    from public.projects pr
    where pr.id = new.project_id
    on conflict (tenant_id, source_type, source_id) where source_id is not null do nothing;
  end if;
  return new;
end;
$function$;

REVOKE ALL ON FUNCTION public.finance_cash_sync_fund_request() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.finance_cash_sync_fund_request() TO service_role;

CREATE OR REPLACE FUNCTION public.finance_cash_sync_project_reversal()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if new.reversal_of is not null and new.amount < 0 then
    insert into public.finance_cash_ledger
      (tenant_id, entry_type, amount, transaction_at, description, reference_code, source_type, source_id, created_by)
    select new.tenant_id, 'credit', abs(new.amount), new.created_at,
      'Pengembalian dana dari Project: ' || coalesce(new.description, 'Koreksi saldo Project'),
      fr.code, 'project_cash_reversal', new.id, new.created_by
    from public.fund_requests fr
    where fr.id = new.fund_request_id
    on conflict (tenant_id, source_type, source_id) where source_id is not null do nothing;
  end if;
  return new;
end;
$function$;

REVOKE ALL ON FUNCTION public.finance_cash_sync_project_reversal() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.finance_cash_sync_project_reversal() TO service_role;

DROP TRIGGER IF EXISTS "finance_cash_sync_project_reversal_trigger" ON public."project_cash_ledger";

CREATE TRIGGER finance_cash_sync_project_reversal_trigger AFTER INSERT ON public."project_cash_ledger" FOR EACH ROW WHEN (new.reversal_of IS NOT NULL) EXECUTE FUNCTION finance_cash_sync_project_reversal();

DROP TRIGGER IF EXISTS "sales_allocation_quarantine_guard" ON public."sales_order_lot_allocations";

CREATE TRIGGER sales_allocation_quarantine_guard BEFORE INSERT OR UPDATE OF lot_id, allocated_weight_kg, sales_order_id ON public."sales_order_lot_allocations" FOR EACH ROW EXECUTE FUNCTION enforce_sales_allocation_excludes_quarantine();

DROP TRIGGER IF EXISTS "finance_cash_sync_fund_request_trigger" ON public."fund_requests";

CREATE TRIGGER finance_cash_sync_fund_request_trigger AFTER INSERT OR UPDATE OF status, executed_amount, executed_at ON public."fund_requests" FOR EACH ROW WHEN (new.executed_at IS NOT NULL AND new.executed_amount > 0::numeric) EXECUTE FUNCTION finance_cash_sync_fund_request();

CREATE POLICY "expenses_legacy_only_delete" ON public."expenses" AS RESTRICTIVE FOR DELETE TO authenticated USING ((ap_version <> 2));

CREATE POLICY "expenses_legacy_only_insert" ON public."expenses" AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((ap_version <> 2));

CREATE POLICY "expenses_legacy_only_select" ON public."expenses" AS RESTRICTIVE FOR SELECT TO authenticated USING ((ap_version <> 2));

CREATE POLICY "expenses_legacy_only_update" ON public."expenses" AS RESTRICTIVE FOR UPDATE TO authenticated USING ((ap_version <> 2)) WITH CHECK ((ap_version <> 2));

CREATE POLICY "project_cash_ledger_no_direct_ap_payment_delete" ON public."project_cash_ledger" AS RESTRICTIVE FOR DELETE TO authenticated USING ((expense_payment_id IS NULL));

CREATE POLICY "project_cash_ledger_no_direct_ap_payment_insert" ON public."project_cash_ledger" AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((expense_payment_id IS NULL));

CREATE POLICY "project_cash_ledger_no_direct_ap_payment_update" ON public."project_cash_ledger" AS RESTRICTIVE FOR UPDATE TO authenticated USING ((expense_payment_id IS NULL)) WITH CHECK ((expense_payment_id IS NULL));

INSERT INTO public.ap_schema_versions(version) VALUES ('stage_b_draft_v1') ON CONFLICT (version) DO NOTHING;
