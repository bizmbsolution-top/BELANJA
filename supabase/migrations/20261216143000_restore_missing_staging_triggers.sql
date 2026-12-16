-- Restore Production trigger functions and triggers for new Staging tables.
CREATE OR REPLACE FUNCTION public.ap_capture_expense_item_formula()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_category public.expense_categories%rowtype;
  v_header public.expenses%rowtype;
  v_ba public.sales_orders%rowtype;
  v_base numeric(18,6);
  v_result numeric(18,2);
  v_missing text;
begin
  select * into v_category
  from public.expense_categories
  where id = new.expense_category_id and tenant_id = new.tenant_id and is_active = true;
  if not found then raise exception 'Expense category is unavailable in the active tenant'; end if;
  if v_category.expense_type = 'transaction_deduction' then
    raise exception 'Transaction deduction categories cannot be recorded as company AP'; 
  end if;

  select * into v_header
  from public.expenses
  where id = new.expense_id and tenant_id = new.tenant_id and ap_version = 2;
  if not found then raise exception 'AP document not found'; end if;

  if v_category.calculation_method = 'manual' then
    new.formula_method := 'manual';
    new.formula_basis := 'manual';
    new.formula_rate := null;
    new.formula_base_value := null;
    new.formula_result := null;
    new.formula_snapshot := jsonb_build_object('method','manual','amount_entered',new.amount);
    return new;
  end if;

  if v_header.sales_order_id is null then
    raise exception 'Kategori ini memerlukan referensi BA untuk menghitung formula';
  end if;
  select * into v_ba from public.sales_orders
  where id = v_header.sales_order_id and tenant_id = new.tenant_id
    and project_id = v_header.project_id;
  if not found then raise exception 'Referensi BA tidak tersedia untuk formula'; end if;

  case v_category.calculation_method
    when 'percentage' then
      if v_category.calculation_basis = 'final_amount' then v_base := v_ba.final_amount;
      elsif v_category.calculation_basis = 'purchase_cost' then v_base := v_ba.dispatched_purchase_cost;
      end if;
      if v_base is null then v_missing := 'Nilai dasar persentase belum tersedia pada BA'; end if;
      v_result := round(v_base * v_category.calculation_rate / 100, 0);
    when 'per_kg' then
      v_base := v_ba.received_weight_kg;
      if v_base is null then v_missing := 'Berat diterima belum tersedia pada BA'; end if;
      v_result := round(v_base * v_category.calculation_rate, 0);
    when 'per_grade_point' then
      v_base := v_ba.final_grade_value;
      if v_base is null then v_missing := 'Nilai grade final belum tersedia pada BA'; end if;
      v_result := round(v_base * v_category.calculation_rate, 0);
    when 'per_kg_grade' then
      if v_ba.received_weight_kg is null or v_ba.final_grade_value is null then
        v_missing := 'Berat diterima atau grade final belum tersedia pada BA';
      else
        v_base := v_ba.received_weight_kg * v_ba.final_grade_value / 100;
      end if;
      v_result := round(v_base * v_category.calculation_rate, 0);
    when 'per_transaction' then
      v_base := 1;
      v_result := round(v_category.calculation_rate, 0);
    when 'fixed' then
      v_base := 1;
      v_result := round(v_category.calculation_rate, 2);
    else
      raise exception 'Unsupported expense calculation method';
  end case;
  if v_missing is not null or v_result is null or v_result <= 0 then
    raise exception '%', coalesce(v_missing,'Formula menghasilkan nominal nol atau tidak valid');
  end if;

  new.formula_method := v_category.calculation_method;
  new.formula_basis := v_category.calculation_basis;
  new.formula_rate := v_category.calculation_rate;
  new.formula_base_value := v_base;
  new.formula_result := v_result;
  new.formula_snapshot := jsonb_build_object(
    'method',v_category.calculation_method,'basis',v_category.calculation_basis,
    'rate',v_category.calculation_rate,'base_value',v_base,'calculated_result',v_result,
    'ba_id',v_ba.id,'ba_code',v_ba.code,'ba_final_amount',v_ba.final_amount,
    'ba_purchase_cost',v_ba.dispatched_purchase_cost,'received_weight_kg',v_ba.received_weight_kg,
    'final_grade_value',v_ba.final_grade_value,'amount_entered',new.amount,
    'amount_overridden',(new.amount <> v_result)
  );
  return new;
end;
$function$


REVOKE ALL ON FUNCTION public.ap_capture_expense_item_formula() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.ap_capture_expense_item_formula() TO service_role;

CREATE OR REPLACE FUNCTION public.create_purchase_return_supplier_credits_after_post()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
 if old.status is distinct from new.status and new.status='Posted' then
  insert into public.purchase_return_supplier_credits(tenant_id,purchase_return_id,purchase_return_item_id,supplier_id,source_purchase_request_id,source_lot_id,returned_weight_kg,unit_price_per_kg,credit_amount,remaining_amount,created_by)
  select i.tenant_id,i.purchase_return_id,i.id,l.supplier_id,l.purchase_request_id,l.id,i.weight_kg,l.purchase_price_per_kg,round(i.weight_kg*l.purchase_price_per_kg,2),round(i.weight_kg*l.purchase_price_per_kg,2),new.posted_by
  from public.purchase_return_items i join public.inventory_lots l on l.id=i.lot_id and l.tenant_id=i.tenant_id
  where i.purchase_return_id=new.id and round(i.weight_kg*l.purchase_price_per_kg,2)>0
  on conflict (purchase_return_item_id) do nothing;
 end if;
 return new;
end; $function$


REVOKE ALL ON FUNCTION public.create_purchase_return_supplier_credits_after_post() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_purchase_return_supplier_credits_after_post() TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_expense_item_description_rule()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_ap_version integer;
begin
  select e.ap_version
    into v_ap_version
  from public.expenses e
  where e.id = new.expense_id
    and e.tenant_id = new.tenant_id;

  if not found then
    raise exception 'Expense header not found for expense item';
  end if;

  if v_ap_version = 2 then
    new.description := coalesce(btrim(new.description), '');
    if length(new.description) > 500 then
      raise exception 'AP line description is limited to 500 characters';
    end if;
  else
    if new.description is null or length(btrim(new.description)) = 0 then
      raise exception 'Expense item description is required for legacy expenses';
    end if;
  end if;

  return new;
end;
$function$


REVOKE ALL ON FUNCTION public.enforce_expense_item_description_rule() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.enforce_expense_item_description_rule() TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_tenant_row_isolation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_row jsonb;
  v_old jsonb;
  v_key text;
  v_actor_text text;
  v_actor_id uuid;
  v_actor_tenant uuid;
  v_actor_is_platform_owner boolean := false;
  v_actor_is_member boolean := false;
  v_parent record;
  v_parent_tenant uuid;
  v_entity_table text;
  v_membership_count integer;
  v_membership_tenant uuid;
begin
  v_row := to_jsonb(new);
  if tg_op = 'UPDATE' then
    v_old := to_jsonb(old);
    if new.tenant_id is distinct from old.tenant_id then
      raise exception 'tenant_id is immutable';
    end if;
  end if;

  if new.tenant_id is not null then v_actor_tenant := new.tenant_id; end if;

  for v_parent in
    select parent_ns.nspname as parent_schema, parent_table.relname as parent_table,
      parent_column.attname as parent_column, child_column.attname as child_column
    from pg_constraint fk
    join pg_class child_table on child_table.oid = fk.conrelid
    join pg_class parent_table on parent_table.oid = fk.confrelid
    join pg_namespace parent_ns on parent_ns.oid = parent_table.relnamespace
    join pg_attribute child_column on child_column.attrelid = fk.conrelid and child_column.attnum = fk.conkey[1]
    join pg_attribute parent_column on parent_column.attrelid = fk.confrelid and parent_column.attnum = fk.confkey[1]
    where fk.contype = 'f' and fk.conrelid = tg_relid
      and array_length(fk.conkey,1) = 1 and array_length(fk.confkey,1) = 1
      and parent_ns.nspname = 'public'
      and exists (select 1 from information_schema.columns c
        where c.table_schema = parent_ns.nspname and c.table_name = parent_table.relname and c.column_name = 'tenant_id')
  loop
    v_actor_text := v_row ->> v_parent.child_column;
    if v_actor_text is not null then
      execute format('select tenant_id from %I.%I where %I::text = $1 limit 1',
        v_parent.parent_schema, v_parent.parent_table, v_parent.parent_column)
        into v_parent_tenant using v_actor_text;
      if v_parent_tenant is not null then
        if v_actor_tenant is null then v_actor_tenant := v_parent_tenant;
        elsif v_actor_tenant <> v_parent_tenant then
          raise exception 'Cross-tenant relationship rejected for %.%', tg_table_schema, tg_table_name;
        end if;
      end if;
    end if;
  end loop;

  if v_actor_tenant is null and tg_table_schema = 'public' and tg_table_name = 'audit_logs' then
    v_entity_table := case new.entity_type
      when 'expense_category' then 'expense_categories'
      when 'uom' then 'units_of_measure'
      when 'customer' then 'customers'
      when 'expense' then 'expenses'
      when 'expense_document' then 'expense_documents'
      when 'expense_payment_document' then 'expense_payment_documents'
      when 'fund_request' then 'fund_requests'
      when 'fund_request_document' then 'fund_request_documents'
      when 'inventory_lot' then 'inventory_lots'
      when 'project' then 'projects'
      when 'purchase_category' then 'purchase_categories'
      when 'purchase_payment_document' then 'purchase_payment_documents'
      when 'purchase_payment_request' then 'purchase_payment_requests'
      when 'purchase_receipt' then 'purchase_receipts'
      when 'purchase_receipt_document' then 'purchase_receipt_documents'
      when 'purchase_request' then 'purchase_requests'
      when 'sales_expense_closing' then 'sales_expense_period_closings'
      when 'sales_expense_master' then 'sales_expense_masters'
      when 'sales_order' then 'sales_orders'
      when 'sales_order_settlement' then 'sales_order_settlements'
      when 'supplier' then 'suppliers'
      when 'warehouse' then 'warehouses'
      else null end;
    if v_entity_table is not null and new.entity_id is not null then
      execute format('select tenant_id from public.%I where id::text = $1 limit 1', v_entity_table)
        into v_actor_tenant using new.entity_id;
    end if;
  end if;

  if tg_op = 'INSERT' then
    foreach v_key in array array['created_by','actor_user_id','updated_by','requested_by','uploaded_by',
      'completed_by','paid_by','executed_by','cancelled_by','submitted_by','received_by','closed_by',
      'finalized_by','dispatched_by','posted_by'] loop
      v_actor_text := v_row ->> v_key;
      if v_actor_text is not null and v_actor_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_actor_id := v_actor_text::uuid; exit;
      end if;
    end loop;
  else
    foreach v_key in array array['updated_by','actor_user_id','requested_by','uploaded_by','completed_by',
      'paid_by','executed_by','cancelled_by','submitted_by','received_by','closed_by','finalized_by',
      'dispatched_by','posted_by'] loop
      v_actor_text := v_row ->> v_key;
      if v_actor_text is distinct from (v_old ->> v_key) and v_actor_text is not null
        and v_actor_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_actor_id := v_actor_text::uuid; exit;
      end if;
    end loop;
  end if;

  if v_actor_id is not null then
    select exists(select 1 from public.platform_owners po where po.user_id = v_actor_id)
      into v_actor_is_platform_owner;

    if v_actor_tenant is null then
      select count(*), (array_agg(m.tenant_id))[1] into v_membership_count, v_membership_tenant
      from public.tenant_memberships m join public.tenants t on t.id = m.tenant_id
      where m.user_id = v_actor_id and m.is_active = true and t.status = 'active';
      if v_membership_count = 1 then v_actor_tenant := v_membership_tenant;
      elsif v_membership_count > 1 then
        raise exception 'Tenant context is ambiguous for this user; provide tenant_id explicitly';
      end if;
    end if;

    if v_actor_tenant is not null then
      select exists(select 1 from public.tenant_memberships m
        join public.tenants t on t.id = m.tenant_id
        where m.user_id = v_actor_id and m.tenant_id = v_actor_tenant
          and m.is_active = true and t.status = 'active')
        into v_actor_is_member;
      if not v_actor_is_member and not v_actor_is_platform_owner then
        raise exception 'Actor is not an active member of the target tenant';
      end if;
    elsif not v_actor_is_platform_owner then
      raise exception 'A tenant member or Platform Owner must create tenant records';
    end if;
  end if;

  if new.tenant_id is null then
    if v_actor_tenant is null then
      raise exception 'tenant_id is required and could not be resolved for %.%', tg_table_schema, tg_table_name;
    end if;
    new.tenant_id := v_actor_tenant;
  elsif v_actor_tenant is not null and v_actor_tenant <> new.tenant_id then
    raise exception 'Actor is not a member of the target tenant';
  end if;

  if tg_op = 'INSERT' and v_actor_id is null and not v_actor_is_platform_owner then
    raise exception 'A tenant member or Platform Owner must create tenant records';
  end if;
  return new;
end;
$function$


REVOKE ALL ON FUNCTION public.enforce_tenant_row_isolation() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.enforce_tenant_row_isolation() TO service_role;

CREATE OR REPLACE FUNCTION public.finance_cash_sync_bank_ap_payment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_expense_code text;
  v_recipient text;
begin
  if new.payment_method <> 'Transfer Bank' then
    return new;
  end if;

  select code, recipient_name
    into v_expense_code, v_recipient
  from public.expenses
  where id = new.expense_id and tenant_id = new.tenant_id;

  if new.status = 'Posted' and new.reversed_at is null then
    insert into public.finance_cash_ledger
      (tenant_id, entry_type, amount, transaction_at, description, reference_code, source_type, source_id, created_by)
    values
      (new.tenant_id, 'debit', new.amount,
       new.payment_date::timestamp at time zone 'Asia/Jakarta',
       'Pembayaran AP ' || coalesce(v_expense_code, '—') ||
         case when nullif(btrim(v_recipient), '') is not null then ' kepada ' || btrim(v_recipient) else '' end,
       v_expense_code, 'bank_ap_payment', new.id, new.created_by)
    on conflict (tenant_id, source_type, source_id) where source_id is not null do nothing;
  elsif new.reversed_at is not null or new.status = 'Reversed' then
    insert into public.finance_cash_ledger
      (tenant_id, entry_type, amount, transaction_at, description, reference_code, source_type, source_id, created_by)
    values
      (new.tenant_id, 'credit', new.amount,
       coalesce(new.reversed_at, now()),
       'Pembalikan pembayaran AP ' || coalesce(v_expense_code, '—'),
       v_expense_code, 'bank_ap_payment_reversal', new.id, new.reversed_by)
    on conflict (tenant_id, source_type, source_id) where source_id is not null do nothing;
  end if;

  return new;
end;
$function$


REVOKE ALL ON FUNCTION public.finance_cash_sync_bank_ap_payment() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.finance_cash_sync_bank_ap_payment() TO service_role;

CREATE OR REPLACE FUNCTION public.finance_cash_sync_sales_settlement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if new.amount > 0 then
    insert into public.finance_cash_ledger
      (tenant_id, entry_type, amount, transaction_at, description, reference_code, source_type, source_id, created_by)
    select new.tenant_id, 'credit', new.amount, new.received_at,
      'Penerimaan pembayaran BA ' || coalesce(so.code, so.ba_number, 'Penjualan'),
      coalesce(so.code, so.ba_number), 'sales_order_settlement', new.id, new.received_by
    from public.sales_orders so
    where so.id = new.sales_order_id
    on conflict (tenant_id, source_type, source_id) where source_id is not null do nothing;
  end if;
  return new;
end;
$function$


REVOKE ALL ON FUNCTION public.finance_cash_sync_sales_settlement() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.finance_cash_sync_sales_settlement() TO service_role;

DROP TRIGGER IF EXISTS "trg_ap_capture_expense_item_formula" ON public."expense_items";

CREATE TRIGGER trg_ap_capture_expense_item_formula BEFORE INSERT OR UPDATE OF expense_category_id, amount, expense_id, tenant_id ON public."expense_items" FOR EACH ROW EXECUTE FUNCTION ap_capture_expense_item_formula();

DROP TRIGGER IF EXISTS "trg_enforce_expense_item_description_rule" ON public."expense_items";

CREATE TRIGGER trg_enforce_expense_item_description_rule BEFORE INSERT OR UPDATE OF description, expense_id, tenant_id ON public."expense_items" FOR EACH ROW EXECUTE FUNCTION enforce_expense_item_description_rule();

DROP TRIGGER IF EXISTS "enforce_tenant_row_isolation" ON public."expense_payment_documents";

CREATE TRIGGER enforce_tenant_row_isolation BEFORE INSERT OR UPDATE ON public."expense_payment_documents" FOR EACH ROW EXECUTE FUNCTION enforce_tenant_row_isolation();

DROP TRIGGER IF EXISTS "finance_cash_sync_bank_ap_payment_trigger" ON public."expense_payments";

CREATE TRIGGER finance_cash_sync_bank_ap_payment_trigger AFTER INSERT OR UPDATE OF status, reversed_at ON public."expense_payments" FOR EACH ROW WHEN (new.payment_method = 'Transfer Bank'::text) EXECUTE FUNCTION finance_cash_sync_bank_ap_payment();

DROP TRIGGER IF EXISTS "trg_create_purchase_return_supplier_credits" ON public."purchase_returns";

CREATE TRIGGER trg_create_purchase_return_supplier_credits AFTER UPDATE OF status ON public."purchase_returns" FOR EACH ROW EXECUTE FUNCTION create_purchase_return_supplier_credits_after_post();

DROP TRIGGER IF EXISTS "enforce_tenant_row_isolation" ON public."sales_invoice_deduction_components";

CREATE TRIGGER enforce_tenant_row_isolation BEFORE INSERT OR UPDATE ON public."sales_invoice_deduction_components" FOR EACH ROW EXECUTE FUNCTION enforce_tenant_row_isolation();

DROP TRIGGER IF EXISTS "enforce_tenant_row_isolation" ON public."sales_order_settlement_deductions";

CREATE TRIGGER enforce_tenant_row_isolation BEFORE INSERT OR UPDATE ON public."sales_order_settlement_deductions" FOR EACH ROW EXECUTE FUNCTION enforce_tenant_row_isolation();

DROP TRIGGER IF EXISTS "enforce_tenant_row_isolation" ON public."sales_order_settlements";

CREATE TRIGGER enforce_tenant_row_isolation BEFORE INSERT OR UPDATE ON public."sales_order_settlements" FOR EACH ROW EXECUTE FUNCTION enforce_tenant_row_isolation();

DROP TRIGGER IF EXISTS "finance_cash_sync_sales_settlement_trigger" ON public."sales_order_settlements";

CREATE TRIGGER finance_cash_sync_sales_settlement_trigger AFTER INSERT ON public."sales_order_settlements" FOR EACH ROW EXECUTE FUNCTION finance_cash_sync_sales_settlement();
