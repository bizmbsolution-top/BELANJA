-- BELANJA Development rebuild overlay
-- Apply ONLY after the public schema baseline has been restored in Development.
-- Never apply this file to Production as part of the rebuild.
--
-- 1) Align Fund Request execution with the approved ceiling rule:
--    0 < executed_amount <= request_amount.
-- 2) Restore the Production RLS auto-enable event trigger and its restricted ACL.

BEGIN;

ALTER TABLE public.fund_requests
  DROP CONSTRAINT IF EXISTS fund_requests_check;

ALTER TABLE public.fund_requests
  ADD CONSTRAINT fund_requests_check CHECK (
    (
      status = 'Menunggu Eksekusi'
      AND executed_amount IS NULL
      AND payment_method IS NULL
      AND executed_at IS NULL
      AND executed_by IS NULL
    )
    OR
    (
      status = 'Selesai'
      AND executed_amount > 0
      AND executed_amount <= request_amount
      AND payment_method IS NOT NULL
      AND executed_at IS NOT NULL
      AND executed_by IS NOT NULL
    )
    OR status = 'Dibatalkan'
  );

CREATE OR REPLACE FUNCTION public.execute_fund_request_with_audit(
  p_fund_request_id uuid,
  p_actor_user_id uuid,
  p_executed_amount numeric,
  p_payment_method text,
  p_execution_note text DEFAULT NULL::text
)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_request public.fund_requests%rowtype;
  v_project_name text;
begin
  select * into v_request
  from public.fund_requests
  where id = p_fund_request_id
  for update;

  if not found then
    raise exception 'Fund request not found';
  end if;
  if v_request.status <> 'Menunggu Eksekusi' then
    raise exception 'Fund request already executed';
  end if;
  if p_executed_amount is null or p_executed_amount <= 0 then
    raise exception 'Executed amount must be greater than zero';
  end if;
  if p_executed_amount > v_request.request_amount then
    raise exception 'Executed amount cannot exceed requested amount';
  end if;
  if p_payment_method not in ('Tunai', 'Transfer') then
    raise exception 'Invalid payment method';
  end if;
  if length(coalesce(p_execution_note, '')) > 500 then
    raise exception 'Execution note too long';
  end if;

  select name into v_project_name
  from public.projects
  where id = v_request.project_id;

  update public.fund_requests
  set status = 'Selesai',
      executed_amount = p_executed_amount,
      payment_method = p_payment_method,
      execution_note = nullif(btrim(p_execution_note), ''),
      executed_at = now(),
      executed_by = p_actor_user_id,
      updated_at = now()
  where id = p_fund_request_id;

  insert into public.project_cash_ledger(
    project_id, fund_request_id, amount, description, created_by
  )
  values (
    v_request.project_id,
    p_fund_request_id,
    p_executed_amount,
    'Penambahan saldo dari ' || v_request.code,
    p_actor_user_id
  );

  insert into public.audit_logs(
    actor_user_id, action, entity_type, entity_id, before_data, after_data
  )
  values (
    p_actor_user_id,
    'fund_request.executed',
    'fund_request',
    p_fund_request_id::text,
    jsonb_build_object(
      'status', v_request.status,
      'request_amount', v_request.request_amount
    ),
    jsonb_build_object(
      'code', v_request.code,
      'project_id', v_request.project_id,
      'project_name', v_project_name,
      'request_amount', v_request.request_amount,
      'executed_amount', p_executed_amount,
      'payment_method', p_payment_method,
      'execution_note', nullif(btrim(p_execution_note), ''),
      'executed_at', now()
    )
  );
end;
$function$;

ALTER FUNCTION public.execute_fund_request_with_audit(uuid, uuid, numeric, text, text)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.execute_fund_request_with_audit(uuid, uuid, numeric, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.execute_fund_request_with_audit(uuid, uuid, numeric, text, text)
  TO service_role;

-- The function is included in the schema export, but the event trigger is not.
ALTER FUNCTION public.rls_auto_enable() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.rls_auto_enable()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rls_auto_enable()
  TO service_role;

DROP EVENT TRIGGER IF EXISTS ensure_rls;
CREATE EVENT TRIGGER ensure_rls
  ON ddl_command_end
  WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
  EXECUTE FUNCTION public.rls_auto_enable();

-- Preserve the supplied dump and historical migrations. Trigger source:
-- production-schema.sql SHA-256
-- a42784af076312e81e5b0c3e284d16deffa0f9e9932e3c06a3de3e14a078f0bd.
-- Ordinary profiles retain the original tenant checks unchanged.
-- Registry writes are trusted-server/bootstrap operations, never self-service.
REVOKE ALL ON TABLE public.platform_owners FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.platform_owners TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.platform_owners TO service_role;

CREATE OR REPLACE FUNCTION "public"."enforce_tenant_row_isolation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'pg_catalog', 'public'
    AS $_$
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

  -- Only the global profile of an already registered Platform Owner may
  -- remain tenantless. Trust the registry, never roles/created_by from a profile.
  if tg_table_schema = 'public' and tg_table_name = 'user_access_profiles'
     and exists (
       select 1 from public.platform_owners po
       where po.user_id = (v_row ->> 'user_id')::uuid
     ) then
    if current_user not in ('postgres', 'service_role') then
      raise exception 'Platform Owner profiles require a trusted database role';
    end if;
    if new.tenant_id is not null or cardinality(new.roles) <> 0 then
      raise exception 'Platform Owner profiles must have no tenant or operational roles';
    end if;
    if exists (select 1 from public.tenant_memberships m
               where m.user_id = new.user_id)
       or exists (select 1 from public.tenant_user_access_profiles p
                  where p.user_id = new.user_id) then
      raise exception 'Platform Owner must use a separate identity from tenant users';
    end if;
    return new;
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
$_$;

COMMIT;
