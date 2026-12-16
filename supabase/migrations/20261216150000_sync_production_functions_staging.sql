-- Synchronize missing and changed Production PL/pgSQL functions into Staging.
-- Function bodies and ACLs are sourced from the live Production catalog.
CREATE OR REPLACE FUNCTION public._assert_ap_actor(p_actor_user_id uuid, p_tenant_id uuid, p_project_id uuid, p_permission text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_tenant_role text;
  v_roles text[];
  v_profile_active boolean;
  v_tenant_status text;
  v_scope_mode text;
  v_resource_ids text[];
begin
  if p_actor_user_id is null or p_tenant_id is null or p_project_id is null then
    raise exception 'AP access context is incomplete';
  end if;
  if p_permission not in ('ap.create', 'ap.update', 'ap.submit') then
    raise exception 'AP permission is invalid';
  end if;

  select m.tenant_role, p.roles, p.is_active, t.status
    into v_tenant_role, v_roles, v_profile_active, v_tenant_status
  from public.tenant_memberships m
  join public.tenants t on t.id = m.tenant_id
  join public.tenant_user_access_profiles p
    on p.tenant_id = m.tenant_id and p.user_id = m.user_id
  where m.user_id = p_actor_user_id
    and m.tenant_id = p_tenant_id
    and m.is_active = true
  for share of m, t, p;

  if not found or v_profile_active is distinct from true or v_tenant_status <> 'active' then
    raise exception 'AP actor or tenant is inactive';
  end if;

  if not exists (
    select 1 from public.projects
    where id = p_project_id and tenant_id = p_tenant_id and is_active = true
  ) then
    raise exception 'Project is unavailable in the active tenant';
  end if;

  if v_tenant_role = 'superadmin' then
    return;
  end if;
  if not exists (
    select 1 from public.tenant_user_permission_overrides
    where tenant_id = p_tenant_id
      and user_id = p_actor_user_id
      and permission_key = p_permission
      and effect = 'allow'
  ) then
    raise exception 'Explicit AP permission is required';
  end if;

  select scope_mode, resource_ids
    into v_scope_mode, v_resource_ids
  from public.tenant_user_work_scopes
  where tenant_id = p_tenant_id
    and user_id = p_actor_user_id
    and dimension = 'project';

  if not found or v_scope_mode = 'none' then
    raise exception 'Project work scope does not permit AP access';
  end if;
  if v_scope_mode = 'selected'
     and not (p_project_id::text = any(coalesce(v_resource_ids, '{}'::text[]))) then
    raise exception 'Project is outside the actor work scope';
  end if;
  if v_scope_mode not in ('all', 'selected') then
    raise exception 'Project work scope is invalid';
  end if;
end;
$function$;

REVOKE ALL ON FUNCTION public._assert_ap_actor(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ap_create_draft_with_audit(p_actor_user_id uuid, p_tenant_id uuid, p_expense_date date, p_recipient_supplier_id uuid, p_project_id uuid, p_sales_order_id uuid, p_summary text, p_lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_supplier_name text;
  v_total numeric(18,2) := 0;
  v_category_id uuid;
  v_first_description text;
  v_line jsonb;
  v_line_category uuid;
  v_line_description text;
  v_line_amount numeric(18,2);
  v_line_number integer := 0;
  v_expense public.expenses%rowtype;
  v_project_name text;
  v_ba_code text;
begin
  perform public._assert_ap_actor(p_actor_user_id, p_tenant_id, p_project_id, 'ap.create');

  if p_expense_date is null then raise exception 'AP date is required'; end if;
  if p_summary is not null and length(btrim(p_summary)) > 1000 then
    raise exception 'AP summary is too long';
  end if;

  select name into v_supplier_name
  from public.suppliers
  where id = p_recipient_supplier_id
    and tenant_id = p_tenant_id
    and is_active = true;
  if not found then raise exception 'Supplier is unavailable in the active tenant'; end if;

  select name into v_project_name
  from public.projects
  where id = p_project_id and tenant_id = p_tenant_id and is_active = true;

  if p_sales_order_id is not null then
    select code into v_ba_code
    from public.sales_orders
    where id = p_sales_order_id
      and tenant_id = p_tenant_id
      and project_id = p_project_id;
    if not found then raise exception 'BA/Invoice is unavailable for the selected Project'; end if;
  end if;

  if p_lines is null or jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception 'AP expense lines must be an array';
  end if;
  if jsonb_array_length(p_lines) < 1 or jsonb_array_length(p_lines) > 50 then
    raise exception 'AP must contain between 1 and 50 expense lines';
  end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_line_number := v_line_number + 1;
    begin
      v_line_category := (v_line->>'expense_category_id')::uuid;
      v_line_amount := (v_line->>'amount')::numeric;
    exception when others then
      raise exception 'AP line % has invalid category or amount', v_line_number;
    end;
    v_line_description := btrim(coalesce(v_line->>'description', ''));
    if length(v_line_description) > 500 then
      raise exception 'AP line % description is limited to 500 characters', v_line_number;
    end if;
    if v_line_amount is null or v_line_amount <= 0
       or v_line_amount <> trunc(v_line_amount) then
      raise exception 'AP line % amount must be a positive whole Rupiah amount', v_line_number;
    end if;
    if not exists (
      select 1 from public.expense_categories
      where id = v_line_category and tenant_id = p_tenant_id and is_active = true
    ) then
      raise exception 'AP line % category is unavailable', v_line_number;
    end if;
    if v_line_number = 1 then
      v_category_id := v_line_category;
      v_first_description := v_line_description;
    end if;
    v_total := v_total + v_line_amount;
    if v_total > 9999999999999999.99 then raise exception 'AP total exceeds supported amount'; end if;
  end loop;

  insert into public.expenses(
    tenant_id, expense_date, project_id, expense_category_id, description,
    amount, payment_method, status, created_by, updated_by,
    recipient_name, recipient_supplier_id, ap_version, sales_order_id
  ) values (
    p_tenant_id, p_expense_date, p_project_id, v_category_id,
    coalesce(nullif(btrim(p_summary), ''), nullif(btrim(v_first_description), ''), 'Pengeluaran AP'),
    v_total, 'Transfer', 'Draft', p_actor_user_id, p_actor_user_id,
    v_supplier_name, p_recipient_supplier_id, 2, p_sales_order_id
  ) returning * into v_expense;

  v_line_number := 0;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_line_number := v_line_number + 1;
    insert into public.expense_items(
      tenant_id, expense_id, line_number, expense_category_id,
      description, amount, created_by, updated_by
    ) values (
      p_tenant_id, v_expense.id, v_line_number,
      (v_line->>'expense_category_id')::uuid,
      btrim(v_line->>'description'),
      (v_line->>'amount')::numeric,
      p_actor_user_id, p_actor_user_id
    );
  end loop;

  insert into public.audit_logs(
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'expense.created', 'expense', v_expense.id::text,
    jsonb_build_object(
      'ap_version', 2, 'code', v_expense.code, 'status', 'Draft',
      'expense_date', p_expense_date, 'recipient_supplier_id', p_recipient_supplier_id,
      'recipient_name', v_supplier_name, 'project_id', p_project_id,
      'project_name', v_project_name, 'sales_order_id', p_sales_order_id,
      'sales_order_code', v_ba_code, 'amount', v_total, 'lines', p_lines
    )
  );
  return v_expense.id;
end;
$function$;

REVOKE ALL ON FUNCTION public.ap_create_draft_with_audit(uuid,uuid,date,uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.ap_create_draft_with_audit(uuid,uuid,date,uuid,uuid,uuid,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.ap_post_cashier_bank_payment_with_audit(p_expense_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_payment_date date, p_amount numeric, p_supplier_bank_account_id uuid, p_source_bank_name text, p_source_account_name text, p_source_account_number text, p_payment_reference text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_expense public.expenses%rowtype;
  v_roles text[];
  v_tenant_role text;
  v_profile_active boolean;
  v_tenant_status text;
  v_scope_mode text;
  v_resource_ids text[];
  v_supplier_bank public.supplier_bank_accounts%rowtype;
  v_paid numeric;
  v_outstanding numeric;
  v_new_paid numeric;
  v_payment_id uuid;
  v_new_status text;
begin
  if p_expense_id is null or p_actor_user_id is null or p_tenant_id is null
     or p_supplier_bank_account_id is null then
    raise exception 'Payment context or recipient bank account is incomplete';
  end if;
  if p_payment_date is null or p_payment_date > current_date then
    raise exception 'Payment date is invalid';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Payment amount must be a positive whole Rupiah amount';
  end if;
  if length(btrim(coalesce(p_source_bank_name,''))) not between 2 and 100
     or length(btrim(coalesce(p_source_account_name,''))) not between 2 and 160
     or length(btrim(coalesce(p_source_account_number,''))) not between 3 and 60
     or length(coalesce(p_payment_reference,'')) > 160
     or length(coalesce(p_notes,'')) > 500 then
    raise exception 'Bank account details or payment notes are invalid';
  end if;

  select m.tenant_role, p.roles, p.is_active, t.status
    into v_tenant_role, v_roles, v_profile_active, v_tenant_status
  from public.tenant_memberships m
  join public.tenants t on t.id = m.tenant_id
  join public.tenant_user_access_profiles p
    on p.tenant_id = m.tenant_id and p.user_id = m.user_id
  where m.user_id = p_actor_user_id
    and m.tenant_id = p_tenant_id
    and m.is_active = true
  for share of m, t, p;

  if not found or v_profile_active is distinct from true or v_tenant_status <> 'active' then
    raise exception 'Payment actor or tenant is inactive';
  end if;

  if v_tenant_role <> 'superadmin' then
    if not ('Cashier' = any(coalesce(v_roles, '{}'::text[]))) then
      raise exception 'Cashier role is required for bank AP payment';
    end if;
    if not exists (
      select 1 from public.tenant_user_permission_overrides
      where tenant_id = p_tenant_id and user_id = p_actor_user_id
        and permission_key = 'payment.post' and effect = 'allow'
    ) then
      raise exception 'Explicit payment.post permission is required';
    end if;
  end if;

  select * into v_expense
  from public.expenses
  where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2
  for update;

  if not found or v_expense.status not in ('Menunggu Pembayaran', 'Partial') then
    raise exception 'AP is not awaiting payment';
  end if;
  if v_expense.recipient_supplier_id is null then
    raise exception 'AP must reference a supplier to use supplier bank transfer';
  end if;

  if not exists (
    select 1 from public.projects
    where id = v_expense.project_id and tenant_id = p_tenant_id and is_active = true
  ) then
    raise exception 'AP project is unavailable';
  end if;

  if v_tenant_role <> 'superadmin' then
    select scope_mode, resource_ids into v_scope_mode, v_resource_ids
    from public.tenant_user_work_scopes
    where tenant_id = p_tenant_id and user_id = p_actor_user_id and dimension = 'project';
    if not found or v_scope_mode not in ('all', 'selected') then
      raise exception 'Cashier project scope is not configured';
    end if;
    if v_scope_mode = 'selected'
       and not (v_expense.project_id::text = any(coalesce(v_resource_ids, '{}'::text[]))) then
      raise exception 'AP project is outside Cashier work scope';
    end if;
  end if;

  select * into v_supplier_bank
  from public.supplier_bank_accounts
  where id = p_supplier_bank_account_id
    and tenant_id = p_tenant_id
    and supplier_id = v_expense.recipient_supplier_id
    and is_active = true
  for share;
  if not found then
    raise exception 'Supplier bank account is inactive or does not belong to this AP supplier';
  end if;

  select coalesce(sum(amount), 0) into v_paid
  from public.expense_payments
  where tenant_id = p_tenant_id and expense_id = p_expense_id and status = 'Posted';
  v_outstanding := v_expense.amount - v_paid;
  if v_outstanding <= 0 then raise exception 'AP has no outstanding balance'; end if;
  if p_amount > v_outstanding then raise exception 'Payment amount exceeds AP outstanding balance'; end if;

  insert into public.expense_payments(
    tenant_id, expense_id, payment_date, amount, payment_channel, payment_method,
    cashier_project_id, payment_reference, notes, status, created_by,
    supplier_bank_account_id, source_bank_name, source_account_name, source_account_number,
    recipient_bank_name, recipient_account_name, recipient_account_number
  ) values (
    p_tenant_id, p_expense_id, p_payment_date, p_amount, 'Cashier', 'Transfer Bank',
    v_expense.project_id, nullif(btrim(p_payment_reference), ''),
    nullif(btrim(p_notes), ''), 'Posted', p_actor_user_id,
    v_supplier_bank.id, btrim(p_source_bank_name), btrim(p_source_account_name),
    btrim(p_source_account_number), v_supplier_bank.bank_name,
    v_supplier_bank.account_name, v_supplier_bank.account_number
  ) returning id into v_payment_id;

  v_new_paid := v_paid + p_amount;
  v_new_status := case when v_new_paid = v_expense.amount then 'Dibayar' else 'Partial' end;

  if v_new_status = 'Dibayar' then
    update public.expenses
    set status = 'Dibayar', paid_amount = amount, paid_at = now(),
        paid_by = p_actor_user_id, paid_method = 'Transfer',
        updated_at = now(), updated_by = p_actor_user_id
    where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2;
  else
    update public.expenses
    set status = 'Partial', paid_amount = null, paid_at = null,
        paid_by = null, paid_method = null,
        updated_at = now(), updated_by = p_actor_user_id
    where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2;
  end if;

  insert into public.audit_logs(
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'expense.ap_payment_posted', 'expense_payment',
    v_payment_id::text,
    jsonb_build_object(
      'expense_id', p_expense_id, 'expense_code', v_expense.code,
      'payment_channel', 'Cashier', 'payment_method', 'Transfer Bank',
      'payment_date', p_payment_date, 'amount', p_amount,
      'total_paid', v_new_paid, 'outstanding', v_expense.amount - v_new_paid,
      'status', v_new_status, 'project_id', v_expense.project_id,
      'supplier_bank_account_id', v_supplier_bank.id,
      'source_bank_name', btrim(p_source_bank_name),
      'source_account_name', btrim(p_source_account_name),
      'source_account_number_last4', right(btrim(p_source_account_number), 4),
      'recipient_bank_name', v_supplier_bank.bank_name,
      'recipient_account_name', v_supplier_bank.account_name,
      'recipient_account_number_last4', right(v_supplier_bank.account_number, 4)
    )
  );

  return v_payment_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.ap_post_cashier_bank_payment_with_audit(uuid,uuid,uuid,date,numeric,uuid,text,text,text,text,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.ap_post_cashier_bank_payment_with_audit(uuid,uuid,uuid,date,numeric,uuid,text,text,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.ap_post_cashier_payment_with_audit(p_expense_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_payment_date date, p_amount numeric, p_payment_reference text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_expense public.expenses%rowtype;
  v_roles text[];
  v_tenant_role text;
  v_profile_active boolean;
  v_tenant_status text;
  v_scope_mode text;
  v_resource_ids text[];
  v_balance numeric;
  v_paid numeric;
  v_outstanding numeric;
  v_new_paid numeric;
  v_payment_id uuid;
  v_new_status text;
begin
  if p_expense_id is null or p_actor_user_id is null or p_tenant_id is null then
    raise exception 'Payment context is incomplete';
  end if;
  if p_payment_date is null or p_payment_date > current_date then
    raise exception 'Payment date is invalid';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Payment amount must be a positive whole Rupiah amount';
  end if;
  if length(coalesce(p_payment_reference, '')) > 160
     or length(coalesce(p_notes, '')) > 500 then
    raise exception 'Payment reference or notes exceed the allowed length';
  end if;

  select m.tenant_role, p.roles, p.is_active, t.status
    into v_tenant_role, v_roles, v_profile_active, v_tenant_status
  from public.tenant_memberships m
  join public.tenants t on t.id = m.tenant_id
  join public.tenant_user_access_profiles p
    on p.tenant_id = m.tenant_id and p.user_id = m.user_id
  where m.user_id = p_actor_user_id
    and m.tenant_id = p_tenant_id
    and m.is_active = true
  for share of m, t, p;

  if not found or v_profile_active is distinct from true or v_tenant_status <> 'active' then
    raise exception 'Payment actor or tenant is inactive';
  end if;

  if v_tenant_role <> 'superadmin' then
    if not ('Cashier' = any(coalesce(v_roles, '{}'::text[]))) then
      raise exception 'Cashier role is required for cash AP payment';
    end if;
    if not exists (
      select 1 from public.tenant_user_permission_overrides
      where tenant_id = p_tenant_id and user_id = p_actor_user_id
        and permission_key = 'payment.post' and effect = 'allow'
    ) then
      raise exception 'Explicit payment.post permission is required';
    end if;
  end if;

  select * into v_expense
  from public.expenses
  where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2
  for update;

  if not found or v_expense.status not in ('Menunggu Pembayaran', 'Partial') then
    raise exception 'AP is not awaiting payment';
  end if;

  if not exists (
    select 1 from public.projects
    where id = v_expense.project_id and tenant_id = p_tenant_id and is_active = true
  ) then
    raise exception 'AP project is unavailable';
  end if;

  if v_tenant_role <> 'superadmin' then
    select scope_mode, resource_ids into v_scope_mode, v_resource_ids
    from public.tenant_user_work_scopes
    where tenant_id = p_tenant_id and user_id = p_actor_user_id and dimension = 'project';

    if not found or v_scope_mode not in ('all', 'selected') then
      raise exception 'Cashier project scope is not configured';
    end if;
    if v_scope_mode = 'selected'
       and not (v_expense.project_id::text = any(coalesce(v_resource_ids, '{}'::text[]))) then
      raise exception 'AP project is outside Cashier work scope';
    end if;
  end if;

  select coalesce(sum(amount), 0) into v_paid
  from public.expense_payments
  where tenant_id = p_tenant_id and expense_id = p_expense_id and status = 'Posted';

  v_outstanding := v_expense.amount - v_paid;
  if v_outstanding <= 0 then
    raise exception 'AP has no outstanding balance';
  end if;
  if p_amount > v_outstanding then
    raise exception 'Payment amount exceeds AP outstanding balance';
  end if;

  select coalesce(sum(amount), 0) into v_balance
  from public.project_cash_ledger
  where tenant_id = p_tenant_id and project_id = v_expense.project_id;

  if v_balance < p_amount then
    raise exception 'Insufficient project cashier cash balance';
  end if;

  insert into public.expense_payments(
    tenant_id, expense_id, payment_date, amount, payment_channel, payment_method,
    cashier_project_id, payment_reference, notes, status, created_by
  ) values (
    p_tenant_id, p_expense_id, p_payment_date, p_amount, 'Cashier', 'Tunai',
    v_expense.project_id, nullif(btrim(p_payment_reference), ''),
    nullif(btrim(p_notes), ''), 'Posted', p_actor_user_id
  ) returning id into v_payment_id;

  insert into public.project_cash_ledger(
    tenant_id, project_id, fund_request_id, expense_id, purchase_payment_request_id,
    expense_payment_id, entry_type, amount, description, created_by
  ) values (
    p_tenant_id, v_expense.project_id, null, null, null,
    v_payment_id, 'debit', -p_amount,
    'Pembayaran AP ' || v_expense.code, p_actor_user_id
  );

  v_new_paid := v_paid + p_amount;
  v_new_status := case when v_new_paid = v_expense.amount then 'Dibayar' else 'Partial' end;

  if v_new_status = 'Dibayar' then
    update public.expenses
    set status = 'Dibayar', paid_amount = amount, paid_at = now(),
        paid_by = p_actor_user_id, paid_method = 'Tunai',
        updated_at = now(), updated_by = p_actor_user_id
    where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2;
  else
    update public.expenses
    set status = 'Partial', paid_amount = null, paid_at = null,
        paid_by = null, paid_method = null,
        updated_at = now(), updated_by = p_actor_user_id
    where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2;
  end if;

  insert into public.audit_logs(
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'expense.ap_payment_posted', 'expense_payment',
    v_payment_id::text,
    jsonb_build_object(
      'expense_id', p_expense_id, 'expense_code', v_expense.code,
      'payment_channel', 'Cashier', 'payment_method', 'Tunai',
      'payment_date', p_payment_date, 'amount', p_amount,
      'total_paid', v_new_paid, 'outstanding', v_expense.amount - v_new_paid,
      'status', v_new_status, 'project_id', v_expense.project_id
    )
  );

  return v_payment_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.ap_post_cashier_payment_with_audit(uuid,uuid,uuid,date,numeric,text,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.ap_post_cashier_payment_with_audit(uuid,uuid,uuid,date,numeric,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.ap_post_cashier_payment_with_fund_settlement_and_audit(p_expense_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_fund_request_id uuid, p_payment_date date, p_amount numeric, p_payment_reference text, p_notes text, p_evidence_path text, p_evidence_file_name text, p_evidence_mime_type text, p_evidence_byte_size bigint, p_evidence_sha256 text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_expense public.expenses%rowtype;
  v_fund_request public.fund_requests%rowtype;
  v_roles text[];
  v_tenant_role text;
  v_profile_active boolean;
  v_tenant_status text;
  v_scope_mode text;
  v_resource_ids text[];
  v_balance numeric;
  v_paid numeric;
  v_outstanding numeric;
  v_new_paid numeric;
  v_allocated numeric;
  v_fund_remaining numeric;
  v_payment_id uuid;
  v_new_status text;
begin
  if p_expense_id is null or p_actor_user_id is null or p_tenant_id is null
     or p_fund_request_id is null then
    raise exception 'Payment, actor, tenant and fund request are required';
  end if;
  if p_payment_date is null or p_payment_date > current_date then
    raise exception 'Payment date is invalid';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    raise exception 'Payment amount must be a positive whole Rupiah amount';
  end if;
  if length(coalesce(p_payment_reference, '')) > 160
     or length(coalesce(p_notes, '')) > 500 then
    raise exception 'Payment reference or notes exceed the allowed length';
  end if;
  if p_evidence_path is null
     or p_evidence_path not like p_tenant_id::text || '/' || p_expense_id::text || '/%'
     or length(coalesce(p_evidence_file_name, '')) not between 1 and 255
     or p_evidence_mime_type is null
     or p_evidence_mime_type not in ('application/pdf', 'image/jpeg', 'image/png')
     or p_evidence_byte_size is null or p_evidence_byte_size <= 0
     or p_evidence_byte_size > 10485760
     or p_evidence_sha256 is null
     or p_evidence_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Payment evidence metadata is invalid';
  end if;
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'expense-payment-evidence' and name = p_evidence_path
  ) then
    raise exception 'Payment evidence file is missing from private storage';
  end if;

  select m.tenant_role, p.roles, p.is_active, t.status
    into v_tenant_role, v_roles, v_profile_active, v_tenant_status
  from public.tenant_memberships m
  join public.tenants t on t.id = m.tenant_id
  join public.tenant_user_access_profiles p
    on p.tenant_id = m.tenant_id and p.user_id = m.user_id
  where m.user_id = p_actor_user_id
    and m.tenant_id = p_tenant_id
    and m.is_active = true
  for share of m, t, p;

  if not found or v_profile_active is distinct from true or v_tenant_status <> 'active' then
    raise exception 'Payment actor or tenant is inactive';
  end if;
  if v_tenant_role <> 'superadmin' then
    if not ('Cashier' = any(coalesce(v_roles, '{}'::text[]))) then
      raise exception 'Cashier role is required for cash AP payment';
    end if;
    if not exists (
      select 1 from public.tenant_user_permission_overrides
      where tenant_id = p_tenant_id and user_id = p_actor_user_id
        and permission_key = 'payment.post' and effect = 'allow'
    ) then
      raise exception 'Explicit payment.post permission is required';
    end if;
  end if;

  select * into v_expense
  from public.expenses
  where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2
  for update;
  if not found or v_expense.status <> 'Menunggu Pembayaran' then
    raise exception 'AP is not awaiting payment';
  end if;

  perform 1 from public.projects
  where id = v_expense.project_id and tenant_id = p_tenant_id and is_active = true
  for update;
  if not found then raise exception 'AP project is unavailable'; end if;

  select * into v_fund_request
  from public.fund_requests
  where id = p_fund_request_id
    and tenant_id = p_tenant_id
    and project_id = v_expense.project_id
    and status = 'Selesai'
  for update;
  if not found or v_fund_request.executed_amount is null then
    raise exception 'Selected fund request is not available for settlement';
  end if;

  if v_tenant_role <> 'superadmin' then
    select scope_mode, resource_ids into v_scope_mode, v_resource_ids
    from public.tenant_user_work_scopes
    where tenant_id = p_tenant_id and user_id = p_actor_user_id and dimension = 'project';
    if not found or v_scope_mode not in ('all', 'selected') then
      raise exception 'Cashier project scope is not configured';
    end if;
    if v_scope_mode = 'selected'
       and not (v_expense.project_id::text = any(coalesce(v_resource_ids, '{}'::text[]))) then
      raise exception 'AP project is outside Cashier work scope';
    end if;
  end if;

  select coalesce(sum(amount), 0) into v_paid
  from public.expense_payments
  where tenant_id = p_tenant_id and expense_id = p_expense_id and status = 'Posted';
  v_outstanding := v_expense.amount - v_paid;
  if v_paid > 0 then raise exception 'AP already has a payment; additional payment is not allowed'; end if;
  if v_outstanding <= 0 then raise exception 'AP has no outstanding balance'; end if;
  if p_amount <> v_expense.amount then raise exception 'Payment amount must equal full AP amount'; end if;

  select coalesce(sum(amount), 0) into v_allocated
  from public.expense_payments
  where tenant_id = p_tenant_id and fund_request_id = p_fund_request_id and status = 'Posted';
  v_fund_remaining := v_fund_request.executed_amount - v_allocated;
  if v_fund_remaining <= 0 then raise exception 'Selected fund request has already been fully settled'; end if;
  if p_amount > v_fund_remaining then raise exception 'Payment amount exceeds selected fund request remaining balance'; end if;

  select coalesce(sum(amount), 0) into v_balance
  from public.project_cash_ledger
  where tenant_id = p_tenant_id and project_id = v_expense.project_id;
  if v_balance < p_amount then raise exception 'Insufficient project cashier cash balance'; end if;

  insert into public.expense_payments(
    tenant_id, expense_id, payment_date, amount, payment_channel, payment_method,
    cashier_project_id, payment_reference, notes, status, created_by, fund_request_id
  ) values (
    p_tenant_id, p_expense_id, p_payment_date, p_amount, 'Cashier', 'Tunai',
    v_expense.project_id, nullif(btrim(p_payment_reference), ''),
    nullif(btrim(p_notes), ''), 'Posted', p_actor_user_id, p_fund_request_id
  ) returning id into v_payment_id;

  insert into public.expense_payment_evidence(
    tenant_id, expense_payment_id, object_path, original_file_name,
    mime_type, byte_size, sha256, uploaded_by
  ) values (
    p_tenant_id, v_payment_id, p_evidence_path, btrim(p_evidence_file_name),
    p_evidence_mime_type, p_evidence_byte_size, p_evidence_sha256, p_actor_user_id
  );

  insert into public.project_cash_ledger(
    tenant_id, project_id, fund_request_id, expense_id, purchase_payment_request_id,
    expense_payment_id, entry_type, amount, description, created_by
  ) values (
    p_tenant_id, v_expense.project_id, null, null, null,
    v_payment_id, 'debit', -p_amount,
    'Pembayaran AP ' || v_expense.code || ' dari pengajuan ' || v_fund_request.code, p_actor_user_id
  );

  v_new_paid := v_paid + p_amount;
  v_new_status := 'Dibayar';
  update public.expenses
  set status = 'Dibayar', paid_amount = amount, paid_at = now(),
      paid_by = p_actor_user_id, paid_method = 'Tunai',
      updated_at = now(), updated_by = p_actor_user_id
  where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2;

  insert into public.audit_logs(
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'expense.ap_payment_posted', 'expense_payment',
    v_payment_id::text,
    jsonb_build_object(
      'expense_id', p_expense_id, 'expense_code', v_expense.code,
      'fund_request_id', p_fund_request_id, 'fund_request_code', v_fund_request.code,
      'payment_channel', 'Cashier', 'payment_method', 'Tunai',
      'payment_date', p_payment_date, 'amount', p_amount,
      'total_paid', v_new_paid, 'outstanding', v_expense.amount - v_new_paid,
      'status', v_new_status, 'project_id', v_expense.project_id,
      'evidence_file_name', btrim(p_evidence_file_name),
      'evidence_sha256', p_evidence_sha256
    )
  );
  return v_payment_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.ap_post_cashier_payment_with_fund_settlement_and_audit(uuid,uuid,uuid,uuid,date,numeric,text,text,text,text,text,bigint,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.ap_post_cashier_payment_with_fund_settlement_and_audit(uuid,uuid,uuid,uuid,date,numeric,text,text,text,text,text,bigint,text) TO service_role;

CREATE OR REPLACE FUNCTION public.ap_submit_with_audit(p_expense_id uuid, p_actor_user_id uuid, p_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_row public.expenses%rowtype; v_total numeric(18,2); v_line_count integer; v_first_category uuid;
begin
  select * into v_row from public.expenses where id=p_expense_id and tenant_id=p_tenant_id and ap_version=2 for update;
  if not found or v_row.status<>'Draft' then raise exception 'Only an AP Draft in the active tenant can be submitted'; end if;
  perform public._assert_ap_actor(p_actor_user_id,p_tenant_id,v_row.project_id,'ap.submit');
  if not exists(select 1 from public.suppliers where id=v_row.recipient_supplier_id and tenant_id=p_tenant_id and is_active=true) then raise exception 'Supplier is unavailable'; end if;
  select count(*),coalesce(sum(amount),0) into v_line_count,v_total from public.expense_items where tenant_id=p_tenant_id and expense_id=p_expense_id;
  if v_line_count<1 or v_line_count>50 or v_total<=0 then raise exception 'AP must contain valid expense lines before submission'; end if;
  select expense_category_id into v_first_category from public.expense_items where tenant_id=p_tenant_id and expense_id=p_expense_id order by line_number limit 1;
  if exists(select 1 from public.expense_items i left join public.expense_categories c on c.id=i.expense_category_id and c.tenant_id=p_tenant_id
    where i.tenant_id=p_tenant_id and i.expense_id=p_expense_id and (c.id is null or c.is_active=false or i.amount<=0 or length(btrim(i.description))>500)) then
    raise exception 'AP contains an invalid or inactive expense line';
  end if;
  update public.expenses set amount=v_total,expense_category_id=v_first_category,status='Menunggu Pembayaran',
    submitted_at=now(),submitted_by=p_actor_user_id,updated_at=now(),updated_by=p_actor_user_id
  where id=p_expense_id and tenant_id=p_tenant_id and ap_version=2;
  insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_tenant_id,p_actor_user_id,'expense.submitted','expense',p_expense_id::text,
    jsonb_build_object('code',v_row.code,'status','Draft','amount',v_row.amount),
    jsonb_build_object('code',v_row.code,'status','Menunggu Pembayaran','amount',v_total,'submitted_at',now(),'submitted_by',p_actor_user_id));
end;
$function$;

REVOKE ALL ON FUNCTION public.ap_submit_with_audit(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.ap_submit_with_audit(uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.ap_update_draft_with_audit(p_expense_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_expense_date date, p_recipient_supplier_id uuid, p_project_id uuid, p_sales_order_id uuid, p_summary text, p_lines jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_before public.expenses%rowtype;
  v_before_lines jsonb;
  v_supplier_name text;
  v_total numeric(18,2) := 0;
  v_category_id uuid;
  v_first_description text;
  v_line jsonb;
  v_line_category uuid;
  v_line_description text;
  v_line_amount numeric(18,2);
  v_line_number integer := 0;
  v_project_name text;
  v_ba_code text;
begin
  select * into v_before
  from public.expenses
  where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2
  for update;
  if not found or v_before.status <> 'Draft' then
    raise exception 'Only an AP Draft in the active tenant can be edited';
  end if;

  -- Enforce scope on both the existing document Project and the requested new Project.
  perform public._assert_ap_actor(p_actor_user_id, p_tenant_id, v_before.project_id, 'ap.update');
  perform public._assert_ap_actor(p_actor_user_id, p_tenant_id, p_project_id, 'ap.update');

  if p_expense_date is null then raise exception 'AP date is required'; end if;
  if p_summary is not null and length(btrim(p_summary)) > 1000 then
    raise exception 'AP summary is too long';
  end if;

  select name into v_supplier_name
  from public.suppliers
  where id = p_recipient_supplier_id
    and tenant_id = p_tenant_id
    and is_active = true;
  if not found then raise exception 'Supplier is unavailable in the active tenant'; end if;

  select name into v_project_name
  from public.projects
  where id = p_project_id and tenant_id = p_tenant_id and is_active = true;

  if p_sales_order_id is not null then
    select code into v_ba_code
    from public.sales_orders
    where id = p_sales_order_id
      and tenant_id = p_tenant_id
      and project_id = p_project_id;
    if not found then raise exception 'BA/Invoice is unavailable for the selected Project'; end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'line_number', line_number, 'expense_category_id', expense_category_id,
    'description', description, 'amount', amount
  ) order by line_number), '[]'::jsonb)
  into v_before_lines
  from public.expense_items
  where tenant_id = p_tenant_id and expense_id = p_expense_id;

  if p_lines is null or jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception 'AP expense lines must be an array';
  end if;
  if jsonb_array_length(p_lines) < 1 or jsonb_array_length(p_lines) > 50 then
    raise exception 'AP must contain between 1 and 50 expense lines';
  end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_line_number := v_line_number + 1;
    begin
      v_line_category := (v_line->>'expense_category_id')::uuid;
      v_line_amount := (v_line->>'amount')::numeric;
    exception when others then
      raise exception 'AP line % has invalid category or amount', v_line_number;
    end;
    v_line_description := btrim(coalesce(v_line->>'description', ''));
    if length(v_line_description) > 500 then
      raise exception 'AP line % description is limited to 500 characters', v_line_number;
    end if;
    if v_line_amount is null or v_line_amount <= 0
       or v_line_amount <> trunc(v_line_amount) then
      raise exception 'AP line % amount must be a positive whole Rupiah amount', v_line_number;
    end if;
    if not exists (
      select 1 from public.expense_categories
      where id = v_line_category and tenant_id = p_tenant_id and is_active = true
    ) then
      raise exception 'AP line % category is unavailable', v_line_number;
    end if;
    if v_line_number = 1 then
      v_category_id := v_line_category;
      v_first_description := v_line_description;
    end if;
    v_total := v_total + v_line_amount;
    if v_total > 9999999999999999.99 then raise exception 'AP total exceeds supported amount'; end if;
  end loop;

  delete from public.expense_items
  where tenant_id = p_tenant_id and expense_id = p_expense_id;

  v_line_number := 0;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_line_number := v_line_number + 1;
    insert into public.expense_items(
      tenant_id, expense_id, line_number, expense_category_id,
      description, amount, created_by, updated_by
    ) values (
      p_tenant_id, p_expense_id, v_line_number,
      (v_line->>'expense_category_id')::uuid,
      btrim(v_line->>'description'),
      (v_line->>'amount')::numeric,
      p_actor_user_id, p_actor_user_id
    );
  end loop;

  update public.expenses
  set expense_date = p_expense_date,
      project_id = p_project_id,
      expense_category_id = v_category_id,
      description = coalesce(nullif(btrim(p_summary), ''), nullif(btrim(v_first_description), ''), 'Pengeluaran AP'),
      amount = v_total,
      recipient_supplier_id = p_recipient_supplier_id,
      recipient_name = v_supplier_name,
      sales_order_id = p_sales_order_id,
      updated_at = now(),
      updated_by = p_actor_user_id
  where id = p_expense_id and tenant_id = p_tenant_id and ap_version = 2;

  insert into public.audit_logs(
    tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'expense.updated', 'expense', p_expense_id::text,
    jsonb_build_object(
      'code', v_before.code, 'status', v_before.status, 'expense_date', v_before.expense_date,
      'recipient_supplier_id', v_before.recipient_supplier_id, 'recipient_name', v_before.recipient_name,
      'project_id', v_before.project_id, 'sales_order_id', v_before.sales_order_id,
      'amount', v_before.amount, 'lines', v_before_lines
    ),
    jsonb_build_object(
      'code', v_before.code, 'status', 'Draft', 'expense_date', p_expense_date,
      'recipient_supplier_id', p_recipient_supplier_id, 'recipient_name', v_supplier_name,
      'project_id', p_project_id, 'project_name', v_project_name,
      'sales_order_id', p_sales_order_id, 'sales_order_code', v_ba_code,
      'amount', v_total, 'lines', p_lines
    )
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.ap_update_draft_with_audit(uuid,uuid,uuid,date,uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.ap_update_draft_with_audit(uuid,uuid,uuid,date,uuid,uuid,uuid,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_fund_request_with_audit(p_fund_request_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
end; $function$;

REVOKE ALL ON FUNCTION public.cancel_fund_request_with_audit(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.cancel_fund_request_with_audit(uuid,uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_purchase_request_by_requester_with_audit(p_purchase_request_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$;

REVOKE ALL ON FUNCTION public.cancel_purchase_request_by_requester_with_audit(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.cancel_purchase_request_by_requester_with_audit(uuid,uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_purchase_return_draft_with_audit(p_return_id uuid, p_actor_user_id uuid, p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_return public.purchase_returns%rowtype;
begin
  select * into v_return from public.purchase_returns where id=p_return_id and tenant_id=p_tenant_id for update;
  if not found or v_return.status<>'Draft' then raise exception 'Hanya Draft Return yang dapat dibatalkan'; end if;
  update public.purchase_returns set status='Cancelled',cancelled_at=now(),cancelled_by=p_actor_user_id where id=p_return_id;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data,tenant_id)
    values(p_actor_user_id,'purchase_return.cancelled','purchase_return',p_return_id::text,
      jsonb_build_object('status','Draft'),jsonb_build_object('status','Cancelled'),p_tenant_id);
  return p_return_id;
end; $function$;

REVOKE ALL ON FUNCTION public.cancel_purchase_return_draft_with_audit(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.cancel_purchase_return_draft_with_audit(uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_received_purchase_with_audit(p_payment_request_id uuid, p_actor_user_id uuid, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_payment public.purchase_payment_requests%rowtype;
 v_receipt public.purchase_receipts%rowtype;
 v_request public.purchase_requests%rowtype;
 v_lot public.inventory_lots%rowtype;
 v_allocation public.purchase_receipt_credit_allocations%rowtype;
 v_credit public.purchase_return_supplier_credits%rowtype;
begin
 if length(btrim(coalesce(p_reason,'')))<3 or length(btrim(p_reason))>1000 then
  raise exception 'Alasan pembatalan wajib diisi (3-1000 karakter)';
 end if;
 select * into v_payment from public.purchase_payment_requests where id=p_payment_request_id for update;
 if not found or not (
   v_payment.status='Menunggu Pembayaran'
   or (v_payment.status='Lunas' and v_payment.payment_method='Supplier Credit' and coalesce(v_payment.paid_amount,0)=0)
 ) then
  raise exception 'Hanya pembayaran menunggu atau yang lunas sepenuhnya dengan Kredit Supplier yang dapat dibatalkan';
 end if;
 select * into v_receipt from public.purchase_receipts where id=v_payment.receipt_id for update;
 if not found or v_receipt.status<>'Diterima' then raise exception 'Penerimaan tidak lagi berstatus Diterima'; end if;
 select * into v_request from public.purchase_requests where id=v_receipt.purchase_request_id for update;
 select * into v_lot from public.inventory_lots where source_receipt_id=v_receipt.id for update;
 if not found then raise exception 'Purchase Lot tidak ditemukan'; end if;
 if exists(select 1 from public.inventory_movements where lot_id=v_lot.id and movement_type='sale_dispatch') then
  raise exception 'Lot sudah pernah dikirim untuk penjualan dan tidak dapat dibatalkan';
 end if;
 if coalesce(v_payment.paid_amount,0)>0 then raise exception 'Pembayaran tunai sudah dilakukan; pembatalan tidak diizinkan'; end if;

 select * into v_allocation from public.purchase_receipt_credit_allocations
 where receipt_id=v_receipt.id and is_reversed=false for update;
 if found then
  select * into v_credit from public.purchase_return_supplier_credits
  where id=v_allocation.supplier_credit_id and tenant_id=v_receipt.tenant_id for update;
  if not found then raise exception 'Catatan Kredit Supplier tidak ditemukan untuk pemulihan'; end if;
  update public.purchase_return_supplier_credits
  set remaining_amount=least(credit_amount,remaining_amount+v_allocation.amount),
      status=case
        when least(credit_amount,remaining_amount+v_allocation.amount)>=credit_amount-0.0001 then 'available'
        else 'partially_used'
      end
  where id=v_credit.id;
  update public.purchase_receipt_credit_allocations
  set is_reversed=true,reversed_at=now(),reversed_by=p_actor_user_id,reversal_reason=left(btrim(p_reason),1000)
  where id=v_allocation.id;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,'purchase_receipt.credit_reversed','purchase_receipt',v_receipt.id::text,
    jsonb_build_object('supplier_credit_id',v_credit.id,'amount',v_allocation.amount,'is_reversed',false),
    jsonb_build_object('supplier_credit_id',v_credit.id,'amount',v_allocation.amount,'is_reversed',true,'reason',left(btrim(p_reason),1000)));
 end if;

 update public.purchase_payment_requests set status='Dibatalkan' where id=v_payment.id;
 update public.purchase_receipts set status='Dibatalkan',decision_reason=left(btrim(p_reason),1000),updated_at=now(),updated_by=p_actor_user_id where id=v_receipt.id;
 update public.purchase_requests set status='Dibatalkan',updated_at=now(),updated_by=p_actor_user_id where id=v_request.id;
 update public.inventory_lots set is_cancelled=true,cancellation_reason=left(btrim(p_reason),1000),cancelled_at=now(),cancelled_by=p_actor_user_id where id=v_lot.id;

 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
 values(p_actor_user_id,'purchase_receipt.cancelled','purchase_receipt',v_receipt.id::text,
  jsonb_build_object('receipt_status',v_receipt.status,'payment_status',v_payment.status,'request_status',v_request.status,'lot_id',v_lot.id),
  jsonb_build_object('receipt_status','Dibatalkan','payment_status','Dibatalkan','request_status','Dibatalkan','lot_id',v_lot.id,'lot_code',v_lot.code,'reason',left(btrim(p_reason),1000)));
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
 values(p_actor_user_id,'purchase_payment.cancelled','purchase_payment_request',v_payment.id::text,
  jsonb_build_object('status',v_payment.status,'amount',v_payment.amount),
  jsonb_build_object('status','Dibatalkan','amount',v_payment.amount,'reason',left(btrim(p_reason),1000)));
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
 values(p_actor_user_id,'lot.cancelled','inventory_lot',v_lot.id::text,
  jsonb_build_object('is_cancelled',false),
  jsonb_build_object('is_cancelled',true,'reason',left(btrim(p_reason),1000),'source_receipt_id',v_receipt.id));
 return v_receipt.id;
end; $function$;

REVOKE ALL ON FUNCTION public.cancel_received_purchase_with_audit(uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.cancel_received_purchase_with_audit(uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.close_sales_expense_period(p_project_id uuid, p_period_month date, p_actor_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_period date := date_trunc('month', p_period_month)::date;
  v_next date;
  v_component_count integer;
  v_unsettled_count integer;
  v_paid_count integer;
  v_paid_total numeric(18,2);
  v_closing_id uuid;
begin
  if p_project_id is null or p_actor_user_id is null or p_period_month is null then
    raise exception 'Project, periode, dan Kasir wajib diisi.';
  end if;
  v_next := (v_period + interval '1 month')::date;

  if exists (
    select 1 from public.sales_expense_period_closings
    where project_id = p_project_id and period_month = v_period
  ) then
    raise exception 'Periode Project ini sudah pernah di-closing.';
  end if;

  select count(*) into v_component_count
  from public.sales_order_expense_items i
  join public.sales_orders so on so.id = i.sales_order_id
  where so.project_id = p_project_id
    and so.status = 'Selesai'
    and so.ba_date >= v_period and so.ba_date < v_next
    and i.expense_type = 'company_payable';

  if v_component_count = 0 then
    raise exception 'Tidak ada komponen biaya penjualan untuk Project dan periode ini.';
  end if;

  select count(*) into v_unsettled_count
  from public.sales_order_expense_items i
  join public.sales_orders so on so.id = i.sales_order_id
  left join public.expenses e on e.sales_order_expense_item_id = i.id
  where so.project_id = p_project_id
    and so.status = 'Selesai'
    and so.ba_date >= v_period and so.ba_date < v_next
    and i.expense_type = 'company_payable'
    and (e.id is null or e.status not in ('Dibayar','Dibatalkan'));

  if v_unsettled_count > 0 then
    raise exception 'Closing ditolak: masih ada voucher yang belum Paid atau belum memiliki voucher.';
  end if;

  select count(*) filter (where e.status = 'Dibayar'),
         coalesce(sum(case when e.status = 'Dibayar' then coalesce(e.paid_amount,e.amount) else 0 end),0)
    into v_paid_count, v_paid_total
  from public.sales_order_expense_items i
  join public.sales_orders so on so.id = i.sales_order_id
  join public.expenses e on e.sales_order_expense_item_id = i.id
  where so.project_id = p_project_id
    and so.status = 'Selesai'
    and so.ba_date >= v_period and so.ba_date < v_next
    and i.expense_type = 'company_payable';

  insert into public.sales_expense_period_closings
    (project_id,period_month,total_paid_amount,voucher_count,component_count,closed_by)
  values
    (p_project_id,v_period,v_paid_total,v_paid_count,v_component_count,p_actor_user_id)
  returning id into v_closing_id;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
  values (
    p_actor_user_id,
    'sales_expense_period.closed',
    'sales_expense_closing',
    v_closing_id::text,
    jsonb_build_object('project_id',p_project_id,'period_month',v_period,'total_paid_amount',v_paid_total,'voucher_count',v_paid_count,'component_count',v_component_count)
  );

  return v_closing_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.close_sales_expense_period(uuid,date,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.close_sales_expense_period(uuid,date,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_purchase_receipt_with_audit(p_receipt_id uuid, p_actor_user_id uuid, p_decision text, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_receipt public.purchase_receipts%rowtype;
  v_request public.purchase_requests%rowtype;
  v_payment_id uuid;
  v_lot_id uuid;
  v_lot_code text;
  v_weight_kg numeric;
  v_total_cost numeric;
begin
  select * into v_receipt
  from public.purchase_receipts
  where id = p_receipt_id
  for update;

  if not found or v_receipt.status <> 'Draft' then
    raise exception 'Receipt is not editable';
  end if;
  if p_decision not in ('Diterima','Ditolak') then
    raise exception 'Invalid decision';
  end if;
  if p_decision = 'Ditolak' and length(btrim(coalesce(p_reason,''))) < 3 then
    raise exception 'Rejection reason required';
  end if;
  if not exists(select 1 from public.purchase_receipt_documents where receipt_id=p_receipt_id and evidence_type='weight') then
    raise exception 'Weight evidence required';
  end if;
  if not exists(select 1 from public.purchase_receipt_documents where receipt_id=p_receipt_id and evidence_type='value') then
    raise exception 'Value evidence required';
  end if;

  select * into v_request
  from public.purchase_requests
  where id = v_receipt.purchase_request_id
  for update;

  if not found or v_request.status <> 'Menunggu Barang' then
    raise exception 'Purchase request is not open';
  end if;

  update public.purchase_receipts
  set status=p_decision,
      decision_reason=case when p_decision='Ditolak' then left(btrim(p_reason),1000) else null end,
      completed_at=now(),
      completed_by=p_actor_user_id,
      updated_at=now(),
      updated_by=p_actor_user_id
  where id=p_receipt_id;

  if p_decision = 'Diterima' then
    v_weight_kg := case when v_receipt.weight_unit='ton' then v_receipt.weight*1000 else v_receipt.weight end;
    v_total_cost := round(v_weight_kg * v_request.price_per_kg, 2);

    update public.purchase_requests
    set status='Selesai', updated_at=now(), updated_by=p_actor_user_id
    where id=v_request.id;

    insert into public.inventory_lots (
      source_receipt_id, purchase_request_id, supplier_id, inbound_date,
      project_id, warehouse_id, category_id, initial_weight_kg, grade_value,
      grade_unit, purchase_price_per_kg, total_purchase_cost, created_by
    ) values (
      p_receipt_id, v_request.id, v_request.supplier_id, v_receipt.receipt_date,
      v_request.project_id, v_request.warehouse_id, v_request.category_id,
      v_weight_kg, v_receipt.value, v_receipt.value_unit,
      v_request.price_per_kg, v_total_cost, p_actor_user_id
    )
    returning id, code into v_lot_id, v_lot_code;

    insert into public.inventory_movements(
      movement_type, receipt_id, lot_id, project_id, warehouse_id,
      category_id, weight_kg, value, value_unit, created_by
    ) values (
      'receipt', p_receipt_id, v_lot_id, v_request.project_id, v_request.warehouse_id,
      v_request.category_id, v_weight_kg, v_receipt.value, v_receipt.value_unit, p_actor_user_id
    );

    insert into public.purchase_payment_requests(receipt_id,amount,requested_by)
    values(p_receipt_id,v_total_cost,p_actor_user_id)
    returning id into v_payment_id;

    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
    values(
      p_actor_user_id,'lot.created','inventory_lot',v_lot_id::text,
      jsonb_build_object('code',v_lot_code,'source_receipt_id',p_receipt_id,'initial_weight_kg',v_weight_kg,
        'grade_value',v_receipt.value,'grade_unit',v_receipt.value_unit,'purchase_price_per_kg',v_request.price_per_kg,
        'total_purchase_cost',v_total_cost)
    );
    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
    values(
      p_actor_user_id,'purchase_receipt.accepted','purchase_receipt',p_receipt_id::text,
      jsonb_build_object('weight_kg',v_weight_kg,'value',v_receipt.value,'lot_id',v_lot_id,
        'lot_code',v_lot_code,'payment_request_id',v_payment_id,'payment_amount',v_total_cost)
    );
    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
    values(
      p_actor_user_id,'purchase_payment.requested','purchase_payment_request',v_payment_id::text,
      jsonb_build_object('receipt_id',p_receipt_id,'amount',v_total_cost)
    );
  else
    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
    values(
      p_actor_user_id,'purchase_receipt.rejected','purchase_receipt',p_receipt_id::text,
      jsonb_build_object('reason',left(btrim(p_reason),1000))
    );
  end if;

  return v_payment_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.complete_purchase_receipt_with_audit(uuid,uuid,text,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.complete_purchase_receipt_with_audit(uuid,uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_purchase_receipt_with_split_with_audit(p_receipt_id uuid, p_actor_user_id uuid, p_accepted_weight_kg numeric, p_rejected_weight_kg numeric, p_rejection_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_receipt public.purchase_receipts%rowtype;
  v_request public.purchase_requests%rowtype;
  v_payment_id uuid;
  v_lot_id uuid;
  v_lot_code text;
  v_total_weight numeric;
  v_total_cost numeric;
  v_reason text:=left(btrim(coalesce(p_rejection_reason,'')),1000);
begin
  select * into v_receipt from public.purchase_receipts where id=p_receipt_id for update;
  if not found or v_receipt.status<>'Draft' then raise exception 'Receipt is not editable'; end if;
  if not exists(select 1 from public.purchase_receipt_documents where receipt_id=p_receipt_id and evidence_type='weight') then raise exception 'Weight evidence required'; end if;
  if not exists(select 1 from public.purchase_receipt_documents where receipt_id=p_receipt_id and evidence_type='value') then raise exception 'Value evidence required'; end if;
  select * into v_request from public.purchase_requests where id=v_receipt.purchase_request_id for update;
  if not found or v_request.status<>'Menunggu Barang' then raise exception 'Purchase request is not open'; end if;
  v_total_weight:=case when v_receipt.weight_unit='ton' then v_receipt.weight*1000 else v_receipt.weight end;
  if p_accepted_weight_kg is null or p_rejected_weight_kg is null or p_accepted_weight_kg<0 or p_rejected_weight_kg<0
    or abs(v_total_weight-p_accepted_weight_kg-p_rejected_weight_kg)>0.0001
    or p_accepted_weight_kg+p_rejected_weight_kg<=0 then
    raise exception 'Berat diterima dan ditolak harus sama dengan berat aktual';
  end if;
  if p_rejected_weight_kg>0 and length(v_reason)<3 then raise exception 'Alasan barang ditolak wajib diisi'; end if;

  update public.purchase_receipts set
    status=case when p_accepted_weight_kg>0 then 'Diterima' else 'Ditolak' end,
    decision_reason=case when p_accepted_weight_kg=0 then v_reason else null end,
    received_weight_kg=v_total_weight,accepted_weight_kg=p_accepted_weight_kg,
    rejected_weight_kg=p_rejected_weight_kg,rejection_reason=case when p_rejected_weight_kg>0 then v_reason else null end,
    completed_at=now(),completed_by=p_actor_user_id,updated_at=now(),updated_by=p_actor_user_id
  where id=p_receipt_id;

  if p_accepted_weight_kg>0 then
    v_total_cost:=round(p_accepted_weight_kg*v_request.price_per_kg,2);
    update public.purchase_requests set status='Selesai',updated_at=now(),updated_by=p_actor_user_id where id=v_request.id;
    insert into public.inventory_lots(
      source_receipt_id,purchase_request_id,supplier_id,inbound_date,project_id,warehouse_id,category_id,
      initial_weight_kg,grade_value,grade_unit,purchase_price_per_kg,total_purchase_cost,created_by
    ) values(
      p_receipt_id,v_request.id,v_request.supplier_id,v_receipt.receipt_date,v_request.project_id,v_request.warehouse_id,v_request.category_id,
      p_accepted_weight_kg,v_receipt.value,v_receipt.value_unit,v_request.price_per_kg,v_total_cost,p_actor_user_id
    ) returning id,code into v_lot_id,v_lot_code;
    insert into public.inventory_movements(movement_type,receipt_id,lot_id,project_id,warehouse_id,category_id,weight_kg,value,value_unit,created_by)
      values('receipt',p_receipt_id,v_lot_id,v_request.project_id,v_request.warehouse_id,v_request.category_id,p_accepted_weight_kg,v_receipt.value,v_receipt.value_unit,p_actor_user_id);
    insert into public.purchase_payment_requests(receipt_id,amount,requested_by)
      values(p_receipt_id,v_total_cost,p_actor_user_id) returning id into v_payment_id;
    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id)
      values(p_actor_user_id,'lot.created','inventory_lot',v_lot_id::text,
        jsonb_build_object('code',v_lot_code,'source_receipt_id',p_receipt_id,'initial_weight_kg',p_accepted_weight_kg,
          'grade_value',v_receipt.value,'grade_unit',v_receipt.value_unit,'purchase_price_per_kg',v_request.price_per_kg,'total_purchase_cost',v_total_cost),
        v_receipt.tenant_id);
    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id)
      values(p_actor_user_id,'purchase_payment.requested','purchase_payment_request',v_payment_id::text,
        jsonb_build_object('receipt_id',p_receipt_id,'amount',v_total_cost),v_receipt.tenant_id);
  end if;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id)
    values(p_actor_user_id,'purchase_receipt.inspected','purchase_receipt',p_receipt_id::text,
      jsonb_build_object('received_weight_kg',v_total_weight,'accepted_weight_kg',p_accepted_weight_kg,
        'rejected_weight_kg',p_rejected_weight_kg,'rejection_reason',case when p_rejected_weight_kg>0 then v_reason else null end,
        'lot_id',v_lot_id,'payment_request_id',v_payment_id),v_receipt.tenant_id);
  return coalesce(v_payment_id,p_receipt_id);
end; $function$;

REVOKE ALL ON FUNCTION public.complete_purchase_receipt_with_split_with_audit(uuid,uuid,numeric,numeric,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.complete_purchase_receipt_with_split_with_audit(uuid,uuid,numeric,numeric,text) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(p_receipt_id uuid, p_actor_user_id uuid, p_accepted_weight_kg numeric, p_rejected_weight_kg numeric, p_rejection_reason text, p_supplier_credit_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_receipt public.purchase_receipts%rowtype; v_request public.purchase_requests%rowtype; v_credit public.purchase_return_supplier_credits%rowtype;
 v_payment_id uuid; v_lot_id uuid; v_lot_code text; v_total_weight numeric; v_gross_cost numeric; v_credit_applied numeric:=0; v_net_cost numeric; v_reason text:=left(btrim(coalesce(p_rejection_reason,'')),1000);
begin
 select * into v_receipt from public.purchase_receipts where id=p_receipt_id for update;
 if not found or v_receipt.status<>'Draft' then raise exception 'Receipt is not editable'; end if;
 if not exists(select 1 from public.purchase_receipt_documents where receipt_id=p_receipt_id and evidence_type='weight') then raise exception 'Weight evidence required'; end if;
 if not exists(select 1 from public.purchase_receipt_documents where receipt_id=p_receipt_id and evidence_type='value') then raise exception 'Value evidence required'; end if;
 select * into v_request from public.purchase_requests where id=v_receipt.purchase_request_id for update;
 if not found or v_request.status<>'Menunggu Barang' then raise exception 'Purchase request is not open'; end if;
 v_total_weight:=case when v_receipt.weight_unit='ton' then v_receipt.weight*1000 else v_receipt.weight end;
 if p_accepted_weight_kg is null or p_rejected_weight_kg is null or p_accepted_weight_kg<0 or p_rejected_weight_kg<0 or abs(v_total_weight-p_accepted_weight_kg-p_rejected_weight_kg)>0.0001 or p_accepted_weight_kg+p_rejected_weight_kg<=0 then raise exception 'Berat diterima dan ditolak harus sama dengan berat aktual'; end if;
 if p_rejected_weight_kg>0 and length(v_reason)<3 then raise exception 'Alasan barang ditolak wajib diisi'; end if;
 update public.purchase_receipts set status=case when p_accepted_weight_kg>0 then 'Diterima' else 'Ditolak' end,decision_reason=case when p_accepted_weight_kg=0 then v_reason else null end,received_weight_kg=v_total_weight,accepted_weight_kg=p_accepted_weight_kg,rejected_weight_kg=p_rejected_weight_kg,rejection_reason=case when p_rejected_weight_kg>0 then v_reason else null end,completed_at=now(),completed_by=p_actor_user_id,updated_at=now(),updated_by=p_actor_user_id where id=p_receipt_id;
 if p_accepted_weight_kg>0 then
  v_gross_cost:=round(p_accepted_weight_kg*v_request.price_per_kg,2);
  if p_supplier_credit_id is not null then
   select * into v_credit from public.purchase_return_supplier_credits where id=p_supplier_credit_id and tenant_id=v_receipt.tenant_id for update;
   if not found or v_credit.decision<>'replacement' or v_credit.status not in ('available','partially_used') or v_credit.remaining_amount<=0 then raise exception 'Kredit Return tidak tersedia untuk Penggantian Barang'; end if;
   if v_credit.supplier_id<>v_request.supplier_id then raise exception 'Kredit Return hanya dapat digunakan untuk Supplier yang sama'; end if;
   v_credit_applied:=least(v_credit.remaining_amount,v_gross_cost);
  end if;
  v_net_cost:=v_gross_cost-v_credit_applied;
  update public.purchase_requests set status='Selesai',updated_at=now(),updated_by=p_actor_user_id where id=v_request.id;
  insert into public.inventory_lots(source_receipt_id,purchase_request_id,supplier_id,inbound_date,project_id,warehouse_id,category_id,initial_weight_kg,grade_value,grade_unit,purchase_price_per_kg,total_purchase_cost,created_by)
  values(p_receipt_id,v_request.id,v_request.supplier_id,v_receipt.receipt_date,v_request.project_id,v_request.warehouse_id,v_request.category_id,p_accepted_weight_kg,v_receipt.value,v_receipt.value_unit,v_request.price_per_kg,v_gross_cost,p_actor_user_id) returning id,code into v_lot_id,v_lot_code;
  insert into public.inventory_movements(movement_type,receipt_id,lot_id,project_id,warehouse_id,category_id,weight_kg,value,value_unit,created_by)
  values('receipt',p_receipt_id,v_lot_id,v_request.project_id,v_request.warehouse_id,v_request.category_id,p_accepted_weight_kg,v_receipt.value,v_receipt.value_unit,p_actor_user_id);
  insert into public.purchase_payment_requests(receipt_id,amount,status,requested_by,paid_amount,paid_at,paid_by,payment_method,payment_note,tenant_id)
  values(p_receipt_id,v_net_cost,case when v_net_cost=0 then 'Lunas' else 'Menunggu Pembayaran' end,p_actor_user_id,case when v_net_cost=0 then 0 else null end,case when v_net_cost=0 then now() else null end,case when v_net_cost=0 then p_actor_user_id else null end,case when v_net_cost=0 then 'Supplier Credit' else null end,case when v_net_cost=0 then 'Dilunasi menggunakan kredit Return Supplier' else null end,v_receipt.tenant_id) returning id into v_payment_id;
  update public.purchase_receipts set gross_purchase_amount=v_gross_cost,supplier_credit_amount=v_credit_applied,net_purchase_amount=v_net_cost where id=p_receipt_id;
  if v_credit_applied>0 then
   insert into public.purchase_receipt_credit_allocations(tenant_id,receipt_id,supplier_credit_id,amount,created_by) values(v_receipt.tenant_id,p_receipt_id,v_credit.id,v_credit_applied,p_actor_user_id);
   update public.purchase_return_supplier_credits set remaining_amount=remaining_amount-v_credit_applied,status=case when remaining_amount-v_credit_applied<=0.0001 then 'used' else 'partially_used' end where id=v_credit.id;
   insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id) values(p_actor_user_id,'purchase_receipt.credit_applied','purchase_receipt',p_receipt_id::text,jsonb_build_object('supplier_credit_id',v_credit.id,'gross_amount',v_gross_cost,'credit_applied',v_credit_applied,'net_amount',v_net_cost),v_receipt.tenant_id);
  end if;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id) values(p_actor_user_id,'lot.created','inventory_lot',v_lot_id::text,jsonb_build_object('code',v_lot_code,'source_receipt_id',p_receipt_id,'initial_weight_kg',p_accepted_weight_kg,'grade_value',v_receipt.value,'grade_unit',v_receipt.value_unit,'purchase_price_per_kg',v_request.price_per_kg,'total_purchase_cost',v_gross_cost),v_receipt.tenant_id);
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id) values(p_actor_user_id,case when v_net_cost=0 then 'purchase_payment.paid' else 'purchase_payment.requested' end,'purchase_payment_request',v_payment_id::text,jsonb_build_object('receipt_id',p_receipt_id,'gross_amount',v_gross_cost,'supplier_credit_amount',v_credit_applied,'amount',v_net_cost),v_receipt.tenant_id);
 end if;
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id)
 values(p_actor_user_id,'purchase_receipt.inspected','purchase_receipt',p_receipt_id::text,jsonb_build_object('received_weight_kg',v_total_weight,'accepted_weight_kg',p_accepted_weight_kg,'rejected_weight_kg',p_rejected_weight_kg,'rejection_reason',case when p_rejected_weight_kg>0 then v_reason else null end,'lot_id',v_lot_id,'payment_request_id',v_payment_id,'gross_purchase_amount',v_gross_cost,'supplier_credit_amount',v_credit_applied,'net_purchase_amount',v_net_cost),v_receipt.tenant_id);
 return coalesce(v_payment_id,p_receipt_id);
end; $function$;

REVOKE ALL ON FUNCTION public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_sales_dispatch_with_audit(p_sales_order_id uuid, p_actor_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_order public.sales_orders%rowtype;
  v_alloc record;
  v_available numeric;
  v_total_weight numeric := 0;
  v_total_cost numeric := 0;
begin
  select * into v_order from public.sales_orders where id=p_sales_order_id for update;
  if not found then raise exception 'Sales order not found'; end if;
  if v_order.status <> 'Draft' then raise exception 'Only Draft sales can be dispatched'; end if;

  perform l.id
  from public.inventory_lots l
  join (select distinct lot_id from public.sales_order_lot_allocations where sales_order_id=p_sales_order_id) a on a.lot_id=l.id
  order by l.id for update of l;

  if not exists(select 1 from public.sales_order_lot_allocations where sales_order_id=p_sales_order_id) then
    raise exception 'Sales order has no Lot allocations';
  end if;

  for v_alloc in
    select a.*, l.project_id, l.warehouse_id as lot_warehouse_id, l.is_problematic, l.is_cancelled, l.is_returned, l.source_receipt_id, l.tenant_id
    from public.sales_order_lot_allocations a
    join public.inventory_lots l on l.id=a.lot_id
    where a.sales_order_id=p_sales_order_id
    order by a.lot_id
  loop
    if v_alloc.project_id<>v_order.project_id or v_alloc.lot_warehouse_id<>v_alloc.source_warehouse_id then
      raise exception 'Lot allocation source data mismatch';
    end if;
    if v_alloc.is_problematic or v_alloc.is_cancelled or v_alloc.is_returned or exists (
      select 1 from public.purchase_receipts r where r.id=v_alloc.source_receipt_id and r.status in ('Ditolak','Dibatalkan')
    ) then raise exception 'Lot berstatus Reject/Ditolak, Karantina, Dibatalkan, atau sudah di-Return; Penjualan tidak dapat dikirim'; end if;
    select coalesce(sum(case when movement_type in ('sale_dispatch','issue','transfer_out','purchase_return') then -weight_kg else weight_kg end),0)
      into v_available from public.inventory_movements where lot_id=v_alloc.lot_id;
    if v_alloc.allocated_weight_kg>v_available then
      raise exception 'Allocated weight exceeds available Lot stock';
    end if;
    v_total_weight := v_total_weight + v_alloc.allocated_weight_kg;
    v_total_cost := v_total_cost + v_alloc.allocated_purchase_cost;
  end loop;

  insert into public.inventory_movements(
    movement_type,receipt_id,lot_id,project_id,warehouse_id,category_id,
    weight_kg,value,value_unit,created_by
  )
  select 'sale_dispatch',null,a.lot_id,v_order.project_id,a.source_warehouse_id,
    a.category_id,a.allocated_weight_kg,a.grade_value,a.grade_unit,p_actor_user_id
  from public.sales_order_lot_allocations a
  where a.sales_order_id=p_sales_order_id
  order by a.lot_id;

  update public.sales_orders
  set status='Dikirim',dispatched_weight_kg=v_total_weight,
      dispatched_purchase_cost=round(v_total_cost,2),dispatched_at=now(),
      dispatched_by=p_actor_user_id,updated_at=now(),updated_by=p_actor_user_id
  where id=p_sales_order_id;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,'sales.dispatched','sales_order',p_sales_order_id::text,
    jsonb_build_object('status','Draft'),
    jsonb_build_object('status','Dikirim','dispatched_weight_kg',v_total_weight,
      'dispatched_purchase_cost',round(v_total_cost,2),'allocations',
      (select jsonb_agg(jsonb_build_object('lot_id',lot_id,'weight_kg',allocated_weight_kg) order by lot_id)
       from public.sales_order_lot_allocations where sales_order_id=p_sales_order_id)));
  return p_sales_order_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.confirm_sales_dispatch_with_audit(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.confirm_sales_dispatch_with_audit(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.create_expense_category_with_audit(p_actor_user_id uuid, p_name text, p_description text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_row public.expense_categories%rowtype;
begin
 insert into public.expense_categories(name,description,created_by,updated_by)
 values(btrim(p_name),nullif(btrim(coalesce(p_description,'')),''),p_actor_user_id,p_actor_user_id) returning * into v_row;
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
 values(p_actor_user_id,'expense_category.created','expense_category',v_row.id::text,
 jsonb_build_object('code',v_row.code,'name',v_row.name,'description',v_row.description,'is_active',v_row.is_active));
 return v_row.id;
end; $function$;

REVOKE ALL ON FUNCTION public.create_expense_category_with_audit(uuid,text,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_expense_category_with_audit(p_actor_user_id uuid, p_name text, p_description text, p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_row public.expense_categories%rowtype;
begin
 insert into public.expense_categories(name,description,tenant_id,created_by,updated_by)
 values(btrim(p_name),nullif(btrim(coalesce(p_description,'')),''),p_tenant_id,p_actor_user_id,p_actor_user_id) returning * into v_row;
 insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,after_data)
 values(p_tenant_id,p_actor_user_id,'expense_category.created','expense_category',v_row.id::text,
 jsonb_build_object('code',v_row.code,'name',v_row.name,'description',v_row.description,'is_active',v_row.is_active));
 return v_row.id;
end; $function$;

REVOKE ALL ON FUNCTION public.create_expense_category_with_audit(uuid,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_expense_category_with_audit(uuid,text,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.create_expense_draft_with_audit(p_actor_user_id uuid, p_expense_date date, p_project_id uuid, p_expense_category_id uuid, p_description text, p_amount numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_row public.expenses%rowtype;
  v_category_name text;
  v_project_code text;
begin
  if p_description is null or length(btrim(p_description)) = 0 then
    raise exception 'Description required';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be positive';
  end if;
  select name into v_category_name
  from public.expense_categories
  where id = p_expense_category_id and is_active = true;
  if not found then raise exception 'Expense category unavailable'; end if;
  select code into v_project_code
  from public.projects
  where id = p_project_id and is_active = true;
  if not found then raise exception 'Project unavailable'; end if;

  insert into public.expenses(
    expense_date, project_id, expense_category_id, description, amount,
    payment_method, status, created_by, updated_by, ap_version
  )
  values (
    coalesce(p_expense_date, current_date), p_project_id, p_expense_category_id,
    btrim(p_description), p_amount, 'Transfer', 'Draft',
    p_actor_user_id, p_actor_user_id, 1
  )
  returning * into v_row;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, after_data)
  values (
    p_actor_user_id, 'expense.created', 'expense', v_row.id::text,
    jsonb_build_object(
      'code', v_row.code, 'project_id', p_project_id, 'project_code', v_project_code,
      'expense_date', v_row.expense_date, 'category', v_category_name,
      'description', v_row.description, 'amount', v_row.amount, 'status', 'Draft'
    )
  );
  return v_row.id;
end;
$function$;

REVOKE ALL ON FUNCTION public.create_expense_draft_with_audit(uuid,date,uuid,uuid,text,numeric) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_expense_draft_with_audit(uuid,date,uuid,uuid,text,numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.create_expense_with_audit(p_actor_user_id uuid, p_expense_date date, p_expense_category_id uuid, p_description text, p_amount numeric, p_payment_method text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_row public.expenses%rowtype; v_category_name text;
begin
  if p_description is null or length(btrim(p_description))=0 then raise exception 'Description required'; end if;
  if p_amount is null or p_amount<=0 then raise exception 'Amount must be positive'; end if;
  select name into v_category_name from public.expense_categories where id=p_expense_category_id and is_active=true;
  if not found then raise exception 'Expense category unavailable'; end if;
  insert into public.expenses(expense_date,expense_category_id,description,amount,payment_method,created_by,updated_by)
  values(coalesce(p_expense_date,current_date),p_expense_category_id,btrim(p_description),p_amount,p_payment_method,p_actor_user_id,p_actor_user_id)
  returning * into v_row;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
  values(p_actor_user_id,'expense.created','expense',v_row.id::text,
    jsonb_build_object('code',v_row.code,'expense_date',v_row.expense_date,'category',v_category_name,'description',v_row.description,'amount',v_row.amount,'payment_method',v_row.payment_method,'status',v_row.status));
  return v_row.id;
end;$function$;

REVOKE ALL ON FUNCTION public.create_expense_with_audit(uuid,date,uuid,text,numeric,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_expense_with_audit(uuid,date,uuid,text,numeric,text) TO service_role;

CREATE OR REPLACE FUNCTION public.create_fund_request_with_audit(p_actor_user_id uuid, p_project_id uuid, p_request_amount numeric, p_purpose text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_id uuid; v_code text; v_project_name text;
begin
  if p_actor_user_id is null or p_project_id is null or p_request_amount is null or p_request_amount <= 0 then
    raise exception 'Invalid fund request';
  end if;
  if length(btrim(coalesce(p_purpose,''))) not between 1 and 1000 then raise exception 'Invalid purpose'; end if;
  select name into v_project_name from public.projects where id=p_project_id and is_active=true;
  if v_project_name is null then raise exception 'Project is not active'; end if;
  insert into public.fund_requests(project_id,request_amount,purpose,requested_by)
  values(p_project_id,p_request_amount,btrim(p_purpose),p_actor_user_id)
  returning id,code into v_id,v_code;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
  values(p_actor_user_id,'fund_request.created','fund_request',v_id::text,
    jsonb_build_object('code',v_code,'project_id',p_project_id,'project_name',v_project_name,'request_amount',p_request_amount,'purpose',btrim(p_purpose)));
  return v_id;
end; $function$;

REVOKE ALL ON FUNCTION public.create_fund_request_with_audit(uuid,uuid,numeric,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_fund_request_with_audit(uuid,uuid,numeric,text) TO service_role;

CREATE OR REPLACE FUNCTION public.create_fund_request_with_audit(p_actor_user_id uuid, p_tenant_id uuid, p_project_id uuid, p_request_amount numeric, p_purpose text, p_needed_by date, p_requester_name text, p_requester_role text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_code text;
  v_project_name text;
  v_roles text[];
begin
  if p_actor_user_id is null or p_tenant_id is null or p_project_id is null or p_request_amount is null or p_request_amount <= 0 then
    raise exception 'Invalid fund request';
  end if;
  if p_needed_by is null then raise exception 'Needed-by date is required'; end if;
  if length(btrim(coalesce(p_purpose,''))) not between 1 and 1000 then
    raise exception 'Invalid purpose';
  end if;
  if length(btrim(coalesce(p_requester_name,''))) not between 1 and 160 then
    raise exception 'Invalid requester name';
  end if;
  if p_requester_role <> 'Cashier' then raise exception 'Invalid requester role'; end if;

  select p.roles into v_roles
  from public.tenant_user_access_profiles p
  join public.tenant_memberships tm on tm.tenant_id=p.tenant_id and tm.user_id=p.user_id
  join public.tenants t on t.id=tm.tenant_id
  where p.tenant_id=p_tenant_id and p.user_id=p_actor_user_id
    and p.is_active=true and tm.is_active=true and t.status='active';
  if not coalesce('Cashier'=any(v_roles),false) then raise exception 'Actor is not an active Cashier'; end if;

  select name into v_project_name
  from public.projects
  where id=p_project_id and tenant_id=p_tenant_id and is_active=true;
  if v_project_name is null then raise exception 'Project is not active'; end if;

  insert into public.fund_requests(
    project_id,request_amount,purpose,requested_by,needed_by,requester_name,requester_role
  )
  values(
    p_project_id,p_request_amount,btrim(p_purpose),p_actor_user_id,p_needed_by,
    btrim(p_requester_name),p_requester_role
  )
  returning id,code into v_id,v_code;

  insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,after_data)
  values(
    p_tenant_id,p_actor_user_id,'fund_request.created','fund_request',v_id::text,
    jsonb_build_object(
      'code',v_code,'project_id',p_project_id,'project_name',v_project_name,
      'request_amount',p_request_amount,'purpose',btrim(p_purpose),
      'needed_by',p_needed_by,'requester_name',btrim(p_requester_name),
      'requester_role',p_requester_role
    )
  );
  return v_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.create_fund_request_with_audit(uuid,uuid,uuid,numeric,text,date,text,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_fund_request_with_audit(uuid,uuid,uuid,numeric,text,date,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.create_project_with_audit(p_actor_user_id uuid, p_name text, p_location text, p_description text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_project public.projects%rowtype;
begin
 insert into public.projects(name,location,description,created_by,updated_by)
 values(btrim(p_name),nullif(btrim(coalesce(p_location,'')),''),nullif(btrim(coalesce(p_description,'')),''),p_actor_user_id,p_actor_user_id)
 returning * into v_project;
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
 values(p_actor_user_id,'project.created','project',v_project.id::text,
 jsonb_build_object('code',v_project.code,'name',v_project.name,'location',v_project.location,'description',v_project.description,'is_active',v_project.is_active));
 return v_project.id;
end; $function$;

REVOKE ALL ON FUNCTION public.create_project_with_audit(uuid,text,text,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_project_with_audit(p_actor_user_id uuid, p_name text, p_location text, p_description text, p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_project public.projects%rowtype;
begin
 insert into public.projects(name,location,description,tenant_id,created_by,updated_by)
 values(btrim(p_name),nullif(btrim(coalesce(p_location,'')),''),nullif(btrim(coalesce(p_description,'')),''),p_tenant_id,p_actor_user_id,p_actor_user_id)
 returning * into v_project;
 insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,after_data)
 values(p_tenant_id,p_actor_user_id,'project.created','project',v_project.id::text,
 jsonb_build_object('code',v_project.code,'name',v_project.name,'location',v_project.location,'description',v_project.description,'is_active',v_project.is_active));
 return v_project.id;
end; $function$;

REVOKE ALL ON FUNCTION public.create_project_with_audit(uuid,text,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_project_with_audit(uuid,text,text,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.create_purchase_category_with_audit(p_actor_user_id uuid, p_name text, p_description text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_category public.purchase_categories%rowtype;
begin
  insert into public.purchase_categories (name, description, created_by, updated_by)
  values (
    btrim(p_name),
    nullif(btrim(coalesce(p_description, '')), ''),
    p_actor_user_id,
    p_actor_user_id
  )
  returning * into v_category;

  insert into public.audit_logs (actor_user_id, action, entity_type, entity_id, after_data)
  values (
    p_actor_user_id,
    'purchase_category.created',
    'purchase_category',
    v_category.id::text,
    jsonb_build_object(
      'code', v_category.code,
      'name', v_category.name,
      'description', v_category.description,
      'is_active', v_category.is_active
    )
  );

  return v_category.id;
end;
$function$;

REVOKE ALL ON FUNCTION public.create_purchase_category_with_audit(uuid,text,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_purchase_category_with_audit(p_actor_user_id uuid, p_name text, p_description text, p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_category public.purchase_categories%rowtype;
begin
  insert into public.purchase_categories (name, description, tenant_id, created_by, updated_by)
  values (
    btrim(p_name),
    nullif(btrim(coalesce(p_description, '')), ''),
    p_tenant_id,
    p_actor_user_id,
    p_actor_user_id
  )
  returning * into v_category;

  insert into public.audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, after_data)
  values (
    p_tenant_id,
    p_actor_user_id,
    'purchase_category.created',
    'purchase_category',
    v_category.id::text,
    jsonb_build_object(
      'code', v_category.code,
      'name', v_category.name,
      'description', v_category.description,
      'is_active', v_category.is_active
    )
  );

  return v_category.id;
end;
$function$;

REVOKE ALL ON FUNCTION public.create_purchase_category_with_audit(uuid,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_purchase_category_with_audit(uuid,text,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.create_purchase_request_with_audit(p_actor_user_id uuid, p_request_date date, p_project_id uuid, p_supplier_id uuid, p_warehouse_id uuid, p_category_id uuid, p_estimated_weight_kg numeric, p_estimated_value numeric, p_price_per_kg numeric, p_notes text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_id uuid;
begin
  if not exists(select 1 from public.projects where id=p_project_id and is_active) then raise exception 'Project unavailable'; end if;
  if not exists(select 1 from public.suppliers where id=p_supplier_id and is_active) then raise exception 'Supplier unavailable'; end if;
  if not exists(select 1 from public.purchase_categories where id=p_category_id and is_active) then raise exception 'Category unavailable'; end if;
  if not exists(
    select 1 from public.warehouses w
    join public.warehouse_projects wp on wp.warehouse_id=w.id
    where w.id=p_warehouse_id and w.is_active and wp.project_id=p_project_id
  ) then raise exception 'Warehouse is not assigned to Project'; end if;
  if p_estimated_weight_kg<=0 or p_estimated_value<0 or p_estimated_value>100 or p_price_per_kg<=0 then
    raise exception 'Invalid estimated value, purchase quantity or price';
  end if;

  insert into public.purchase_requests(
    request_date,project_id,supplier_id,warehouse_id,category_id,
    estimated_weight_kg,estimated_value,price_per_kg,notes,created_by,updated_by
  )
  values(
    p_request_date,p_project_id,p_supplier_id,p_warehouse_id,p_category_id,
    p_estimated_weight_kg,p_estimated_value,p_price_per_kg,
    nullif(left(btrim(coalesce(p_notes,'')),1000),''),p_actor_user_id,p_actor_user_id
  )
  returning id into v_id;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
  values(
    p_actor_user_id,'purchase_request.created','purchase_request',v_id::text,
    jsonb_build_object(
      'project_id',p_project_id,'supplier_id',p_supplier_id,'warehouse_id',p_warehouse_id,
      'category_id',p_category_id,'estimated_weight_kg',p_estimated_weight_kg,
      'estimated_value',p_estimated_value,'price_per_kg',p_price_per_kg
    )
  );
  return v_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.create_purchase_request_with_audit(uuid,date,uuid,uuid,uuid,uuid,numeric,numeric,numeric,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_purchase_request_with_audit(uuid,date,uuid,uuid,uuid,uuid,numeric,numeric,numeric,text) TO service_role;

CREATE OR REPLACE FUNCTION public.create_purchase_return_draft_with_audit(p_actor_user_id uuid, p_tenant_id uuid, p_return_date date, p_reason text, p_notes text, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_item record;
  v_q public.inventory_lot_quarantines%rowtype;
  v_reserved numeric;
  v_available numeric;
  v_count integer;
begin
  if p_actor_user_id is null or p_tenant_id is null or p_return_date is null or length(btrim(coalesce(p_reason,'')))<3
    or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<1 then raise exception 'Data Draft Return tidak lengkap'; end if;
  select count(*) into v_count from jsonb_to_recordset(p_items) as x(quarantine_id uuid,weight_kg numeric);
  if v_count<>(select count(distinct x.quarantine_id) from jsonb_to_recordset(p_items) as x(quarantine_id uuid,weight_kg numeric)) then
    raise exception 'Karantina duplikat dalam satu Draft'; end if;
  insert into public.purchase_returns(tenant_id,status,return_date,reason,notes,created_by)
    values(p_tenant_id,'Draft',p_return_date,left(btrim(p_reason),1000),nullif(left(btrim(coalesce(p_notes,'')),1000),''),p_actor_user_id)
    returning id into v_id;
  for v_item in select * from jsonb_to_recordset(p_items) as x(quarantine_id uuid,weight_kg numeric) order by quarantine_id loop
    if v_item.weight_kg is null or v_item.weight_kg<=0 then raise exception 'Berat Return Draft tidak valid'; end if;
    select * into v_q from public.inventory_lot_quarantines where id=v_item.quarantine_id and tenant_id=p_tenant_id for update;
    if not found or v_q.status<>'Active' then raise exception 'Data Karantina tidak tersedia'; end if;
    select coalesce(sum(i.weight_kg),0) into v_reserved
      from public.purchase_return_items i join public.purchase_returns r on r.id=i.purchase_return_id
      where i.quarantine_id=v_q.id and r.status='Draft';
    v_available:=v_q.quarantined_weight_kg-v_q.returned_weight_kg-v_q.released_weight_kg-v_reserved;
    if v_item.weight_kg>v_available then raise exception 'Berat melebihi saldo Karantina yang belum dialokasikan'; end if;
    insert into public.purchase_return_items(tenant_id,purchase_return_id,quarantine_id,lot_id,weight_kg)
      values(p_tenant_id,v_id,v_q.id,v_q.lot_id,v_item.weight_kg);
  end loop;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data,tenant_id)
    values(p_actor_user_id,'purchase_return.draft_created','purchase_return',v_id::text,
      jsonb_build_object('return_date',p_return_date,'reason',left(btrim(p_reason),1000),'items',p_items),p_tenant_id);
  return v_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.create_purchase_return_draft_with_audit(uuid,uuid,date,text,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_purchase_return_draft_with_audit(uuid,uuid,date,text,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.create_sales_draft_with_audit(p_actor_user_id uuid, p_customer_id uuid, p_project_id uuid, p_destination text, p_sale_price_per_kg numeric, p_notes text, p_allocations jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_alloc record;
  v_lot public.inventory_lots%rowtype;
  v_available numeric;
  v_unit_cost numeric;
  v_count integer;
begin
  if not exists(select 1 from public.customers where id=p_customer_id and is_active) then raise exception 'Customer unavailable'; end if;
  if not exists(select 1 from public.projects where id=p_project_id and is_active) then raise exception 'Project unavailable'; end if;
  if length(btrim(coalesce(p_destination,''))) not between 2 and 500 then raise exception 'Invalid destination'; end if;
  if p_sale_price_per_kg is null or p_sale_price_per_kg<=0 then raise exception 'Invalid sale price'; end if;
  if jsonb_typeof(p_allocations)<>'array' or jsonb_array_length(p_allocations)<1 or jsonb_array_length(p_allocations)>100 then raise exception 'Select at least one Lot'; end if;
  select count(*) into v_count from jsonb_to_recordset(p_allocations) as x(lot_id uuid,weight_kg numeric);
  if v_count <> (select count(distinct x.lot_id) from jsonb_to_recordset(p_allocations) as x(lot_id uuid,weight_kg numeric)) then raise exception 'Duplicate Lot selection'; end if;

  perform l.id from public.inventory_lots l
  join (select distinct x.lot_id from jsonb_to_recordset(p_allocations) as x(lot_id uuid,weight_kg numeric)) s on s.lot_id=l.id
  order by l.id for update of l;

  for v_alloc in
    select x.lot_id,x.weight_kg from jsonb_to_recordset(p_allocations) as x(lot_id uuid,weight_kg numeric) order by x.lot_id
  loop
    if v_alloc.weight_kg is null or v_alloc.weight_kg<=0 then raise exception 'Invalid allocated weight'; end if;
    select * into v_lot from public.inventory_lots where id=v_alloc.lot_id;
    if not found or v_lot.project_id<>p_project_id then raise exception 'Lot does not belong to selected Project'; end if;
    if not exists(select 1 from public.warehouse_projects where project_id=p_project_id and warehouse_id=v_lot.warehouse_id) then raise exception 'Lot Warehouse is not assigned to Project'; end if;
    if v_lot.is_problematic or v_lot.is_cancelled or v_lot.is_returned or exists (
      select 1 from public.purchase_receipts r where r.id=v_lot.source_receipt_id and r.status in ('Ditolak','Dibatalkan')
    ) then raise exception 'Lot berstatus Reject/Ditolak, Karantina, Dibatalkan, atau sudah di-Return; tidak dapat ditambahkan ke Sales'; end if;
    select coalesce(sum(case when movement_type in ('sale_dispatch','issue','transfer_out','purchase_return') then -weight_kg else weight_kg end),0)
      into v_available from public.inventory_movements where lot_id=v_lot.id;
    if v_alloc.weight_kg>v_available then raise exception 'Allocated weight exceeds available Lot stock'; end if;
  end loop;

  insert into public.sales_orders(customer_id,project_id,destination,sale_price_per_kg,notes,created_by,updated_by)
  values(p_customer_id,p_project_id,btrim(p_destination),p_sale_price_per_kg,
    nullif(left(btrim(coalesce(p_notes,'')),1000),''),p_actor_user_id,p_actor_user_id)
  returning id into v_id;

  for v_alloc in
    select x.lot_id,x.weight_kg from jsonb_to_recordset(p_allocations) as x(lot_id uuid,weight_kg numeric) order by x.lot_id
  loop
    select * into v_lot from public.inventory_lots where id=v_alloc.lot_id;
    v_unit_cost := v_lot.total_purchase_cost / v_lot.initial_weight_kg;
    insert into public.sales_order_lot_allocations(
      sales_order_id,lot_id,source_warehouse_id,category_id,allocated_weight_kg,
      grade_value,grade_unit,purchase_cost_per_kg,allocated_purchase_cost,created_by
    ) values (
      v_id,v_lot.id,v_lot.warehouse_id,v_lot.category_id,v_alloc.weight_kg,
      v_lot.grade_value,v_lot.grade_unit,v_unit_cost,
      round(v_unit_cost*v_alloc.weight_kg,2),p_actor_user_id
    );
  end loop;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
  values(p_actor_user_id,'sales_draft.created','sales_order',v_id::text,
    jsonb_build_object('customer_id',p_customer_id,'project_id',p_project_id,'destination',btrim(p_destination),
      'sale_price_per_kg',p_sale_price_per_kg,'allocations',p_allocations));
  return v_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.create_sales_draft_with_audit(uuid,uuid,uuid,text,numeric,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_sales_draft_with_audit(uuid,uuid,uuid,text,numeric,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.create_sales_expense_vouchers_from_ba(p_sales_order_id uuid, p_actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_order public.sales_orders%rowtype;
  v_master public.sales_expense_masters%rowtype;
  v_base numeric;
  v_grade numeric;
  v_amount numeric;
  v_item_id uuid;
  v_expense_id uuid;
  v_count integer := 0;
  v_voucher_count integer := 0;
begin
  if p_sales_order_id is null or p_actor_user_id is null then raise exception 'Required values are missing.'; end if;
  select * into v_order from public.sales_orders where id=p_sales_order_id for update;
  if not found then raise exception 'BA penjualan tidak ditemukan.'; end if;
  if not exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id where m.user_id=p_actor_user_id and m.tenant_id=v_order.tenant_id and m.is_active=true and t.status='active') then
    raise exception 'Actor is not an active member of the BA tenant.';
  end if;
  if v_order.status <> 'Selesai' or v_order.final_amount is null or v_order.received_weight_kg is null or v_order.final_grade_value is null then
    raise exception 'BA penjualan harus sudah difinalisasi lengkap dengan berat dan kadar.';
  end if;
  if exists(select 1 from public.sales_order_expense_items where tenant_id=v_order.tenant_id and sales_order_id=p_sales_order_id) then
    raise exception 'Biaya untuk BA ini sudah pernah dibuat. Tidak dapat membuat duplikat.';
  end if;
  if not exists(select 1 from public.sales_expense_masters where tenant_id=v_order.tenant_id and is_active=true) then
    raise exception 'Belum ada Master Biaya Penjualan yang aktif';
  end if;

  v_grade := v_order.final_grade_value;
  if lower(coalesce(v_order.final_grade_unit,'')) in ('fraction','ratio') and v_grade between 0 and 1 then v_grade := v_grade * 100; end if;

  for v_master in select * from public.sales_expense_masters where tenant_id=v_order.tenant_id and is_active=true order by code
  loop
    if v_master.calculation_basis='final_amount' then v_base:=v_order.final_amount;
    elsif v_master.calculation_basis='purchase_cost' then
      select coalesce(sum(allocated_purchase_cost),0) into v_base from public.sales_order_lot_allocations where tenant_id=v_order.tenant_id and sales_order_id=p_sales_order_id;
    elsif v_master.calculation_basis='received_weight_kg' then v_base:=v_order.received_weight_kg;
    elsif v_master.calculation_basis='final_grade_value' then v_base:=v_grade;
    elsif v_master.calculation_basis='received_weight_x_grade' then v_base:=v_order.received_weight_kg*v_grade/100;
    else v_base:=1;
    end if;

    if v_master.calculation_method='percentage' then v_amount:=round(v_base*v_master.rate/100,2);
    elsif v_master.calculation_method='per_kg' then v_amount:=round(v_master.rate*v_base,2);
    elsif v_master.calculation_method='per_grade_point' then v_amount:=round(v_master.rate*v_base,2);
    elsif v_master.calculation_method='per_kg_grade' then v_amount:=round(v_master.rate*v_base,2);
    else v_amount:=round(v_master.rate,2);
    end if;

    insert into public.sales_order_expense_items(tenant_id,sales_order_id,sales_expense_master_id,master_code_snapshot,master_name_snapshot,expense_type,calculation_method,calculation_basis,rate_snapshot,base_value,calculated_amount,final_amount,recipient_name_snapshot,expense_category_id,created_by,updated_by)
    values(v_order.tenant_id,p_sales_order_id,v_master.id,v_master.code,v_master.name,v_master.expense_type,v_master.calculation_method,v_master.calculation_basis,v_master.rate,v_base,v_amount,v_amount,v_master.recipient_name,v_master.expense_category_id,p_actor_user_id,p_actor_user_id)
    returning id into v_item_id;
    v_count:=v_count+1;

    if v_master.expense_type='company_payable' then
      insert into public.expenses(tenant_id,expense_date,project_id,expense_category_id,description,amount,payment_method,status,created_by,updated_by,submitted_at,submitted_by,sales_order_id,sales_order_expense_item_id)
      values(v_order.tenant_id,coalesce(v_order.ba_date,current_date),v_order.project_id,v_master.expense_category_id,
        'Biaya Penjualan '||v_master.name||' · '||v_order.code||' · BA '||v_order.ba_number,
        v_amount,'Transfer','Menunggu Pembayaran',p_actor_user_id,p_actor_user_id,now(),p_actor_user_id,p_sales_order_id,v_item_id)
      returning id into v_expense_id;
      v_voucher_count:=v_voucher_count+1;
      insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,after_data)
      values(v_order.tenant_id,p_actor_user_id,'expense.sales_ba_submitted','expense',v_expense_id::text,
        jsonb_build_object('sales_order_id',p_sales_order_id,'sales_order_code',v_order.code,'ba_number',v_order.ba_number,'sales_order_expense_item_id',v_item_id,'amount',v_amount,'source','sales_ba','status','Menunggu Pembayaran'));
    end if;
  end loop;

  insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,after_data)
  values(v_order.tenant_id,p_actor_user_id,'sales.expenses_generated','sales_order',p_sales_order_id::text,
    jsonb_build_object('sales_order_code',v_order.code,'ba_number',v_order.ba_number,'items',v_count,'expense_vouchers',v_voucher_count));
  return jsonb_build_object('items_created',v_count,'vouchers_created',v_voucher_count);
end;
$function$;

REVOKE ALL ON FUNCTION public.create_sales_expense_vouchers_from_ba(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_sales_expense_vouchers_from_ba(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.create_uom_with_audit(p_actor_user_id uuid, p_name text, p_symbol text, p_description text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_row public.units_of_measure%rowtype;
begin
 insert into public.units_of_measure(name,symbol,description,created_by,updated_by)
 values(btrim(p_name),btrim(p_symbol),nullif(btrim(coalesce(p_description,'')),''),p_actor_user_id,p_actor_user_id) returning * into v_row;
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
 values(p_actor_user_id,'uom.created','uom',v_row.id::text,
 jsonb_build_object('code',v_row.code,'name',v_row.name,'symbol',v_row.symbol,'description',v_row.description,'is_active',v_row.is_active));
 return v_row.id;
end; $function$;

REVOKE ALL ON FUNCTION public.create_uom_with_audit(uuid,text,text,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_uom_with_audit(p_actor_user_id uuid, p_name text, p_symbol text, p_description text, p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_row public.units_of_measure%rowtype;
begin
 insert into public.units_of_measure(name,symbol,description,tenant_id,created_by,updated_by)
 values(btrim(p_name),btrim(p_symbol),nullif(btrim(coalesce(p_description,'')),''),p_tenant_id,p_actor_user_id,p_actor_user_id) returning * into v_row;
 insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,after_data)
 values(p_tenant_id,p_actor_user_id,'uom.created','uom',v_row.id::text,
 jsonb_build_object('code',v_row.code,'name',v_row.name,'symbol',v_row.symbol,'description',v_row.description,'is_active',v_row.is_active));
 return v_row.id;
end; $function$;

REVOKE ALL ON FUNCTION public.create_uom_with_audit(uuid,text,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_uom_with_audit(uuid,text,text,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.create_warehouse_with_audit(p_actor_user_id uuid, p_name text, p_location text, p_description text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_warehouse public.warehouses%rowtype;
begin
  insert into public.warehouses (name, location, description, created_by, updated_by)
  values (btrim(p_name), nullif(btrim(coalesce(p_location, '')), ''),
    nullif(btrim(coalesce(p_description, '')), ''), p_actor_user_id, p_actor_user_id)
  returning * into v_warehouse;

  insert into public.audit_logs (actor_user_id, action, entity_type, entity_id, after_data)
  values (
    p_actor_user_id, 'warehouse.created', 'warehouse', v_warehouse.id::text,
    jsonb_build_object('code', v_warehouse.code, 'name', v_warehouse.name,
      'location', v_warehouse.location, 'description', v_warehouse.description,
      'is_active', v_warehouse.is_active)
  );
  return v_warehouse.id;
end;
$function$;

REVOKE ALL ON FUNCTION public.create_warehouse_with_audit(uuid,text,text,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_warehouse_with_audit(p_actor_user_id uuid, p_name text, p_location text, p_description text, p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_warehouse public.warehouses%rowtype;
begin
  insert into public.warehouses (name, location, description, tenant_id, created_by, updated_by)
  values (btrim(p_name), nullif(btrim(coalesce(p_location, '')), ''),
    nullif(btrim(coalesce(p_description, '')), ''), p_tenant_id, p_actor_user_id, p_actor_user_id)
  returning * into v_warehouse;

  insert into public.audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, after_data)
  values (
    p_tenant_id,
    p_actor_user_id, 'warehouse.created', 'warehouse', v_warehouse.id::text,
    jsonb_build_object('code', v_warehouse.code, 'name', v_warehouse.name,
      'location', v_warehouse.location, 'description', v_warehouse.description,
      'is_active', v_warehouse.is_active)
  );
  return v_warehouse.id;
end;
$function$;

REVOKE ALL ON FUNCTION public.create_warehouse_with_audit(uuid,text,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_warehouse_with_audit(uuid,text,text,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.execute_fund_request_with_audit(p_fund_request_id uuid, p_actor_user_id uuid, p_executed_amount numeric, p_payment_method text, p_execution_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_request public.fund_requests%rowtype; v_project_name text;
begin
  select * into v_request from public.fund_requests where id=p_fund_request_id for update;
  if not found then raise exception 'Fund request not found'; end if;
  if v_request.status <> 'Menunggu Eksekusi' then raise exception 'Fund request already executed'; end if;
  if p_executed_amount is null or p_executed_amount < v_request.request_amount then raise exception 'Executed amount cannot be less than requested amount'; end if;
  if p_payment_method not in ('Tunai','Transfer') then raise exception 'Invalid payment method'; end if;
  if length(coalesce(p_execution_note,'')) > 500 then raise exception 'Execution note too long'; end if;
  select name into v_project_name from public.projects where id=v_request.project_id;
  update public.fund_requests set status='Selesai',executed_amount=p_executed_amount,payment_method=p_payment_method,
    execution_note=nullif(btrim(p_execution_note),''),executed_at=now(),executed_by=p_actor_user_id,updated_at=now()
  where id=p_fund_request_id;
  insert into public.project_cash_ledger(project_id,fund_request_id,amount,description,created_by)
  values(v_request.project_id,p_fund_request_id,p_executed_amount,'Penambahan saldo dari '||v_request.code,p_actor_user_id);
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,'fund_request.executed','fund_request',p_fund_request_id::text,
    jsonb_build_object('status',v_request.status,'request_amount',v_request.request_amount),
    jsonb_build_object('code',v_request.code,'project_id',v_request.project_id,'project_name',v_project_name,
      'request_amount',v_request.request_amount,'executed_amount',p_executed_amount,'payment_method',p_payment_method,
      'execution_note',nullif(btrim(p_execution_note),''),'executed_at',now()));
end; $function$;

REVOKE ALL ON FUNCTION public.execute_fund_request_with_audit(uuid,uuid,numeric,text,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.execute_fund_request_with_audit(uuid,uuid,numeric,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.finalize_sales_order_with_audit(p_sales_order_id uuid, p_actor_user_id uuid, p_received_weight_kg numeric, p_final_grade_value numeric, p_final_grade_unit text, p_final_price_per_kg numeric, p_ba_number text, p_ba_date date, p_discrepancy_notes text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_order public.sales_orders%rowtype;
 v_expected numeric;
 v_cost numeric;
 v_amount numeric;
begin
 select * into v_order from public.sales_orders where id=p_sales_order_id for update;
 if not found then raise exception 'Sales order not found'; end if;
 if v_order.status<>'Dikirim' then raise exception 'Only dispatched sales can be finalized'; end if;
 if p_received_weight_kg is null or p_received_weight_kg<=0 or p_received_weight_kg>v_order.dispatched_weight_kg then raise exception 'Invalid buyer received weight'; end if;
 if p_final_grade_value is null or p_final_grade_value<0 or length(btrim(coalesce(p_final_grade_unit,''))) not between 1 and 20 then raise exception 'Invalid final grade'; end if;
 if p_final_price_per_kg is null or p_final_price_per_kg<=0 then raise exception 'Invalid final sale price'; end if;
 if length(btrim(coalesce(p_ba_number,''))) not between 1 and 100 or p_ba_date is null then raise exception 'BA number and date are required'; end if;
 if length(coalesce(p_discrepancy_notes,''))>1000 then raise exception 'Discrepancy notes too long'; end if;
 if not exists(select 1 from public.sales_order_documents where sales_order_id=p_sales_order_id and document_type='buyer_ba') then raise exception 'Buyer BA document is required'; end if;
 select coalesce(sum(allocated_purchase_cost),0) into v_cost from public.sales_order_lot_allocations where sales_order_id=p_sales_order_id;
 v_amount:=round(p_received_weight_kg*p_final_price_per_kg,2);
 update public.sales_orders set status='Selesai',received_weight_kg=p_received_weight_kg,
 final_grade_value=p_final_grade_value,final_grade_unit=btrim(p_final_grade_unit),
 final_price_per_kg=p_final_price_per_kg,final_amount=v_amount,ba_number=btrim(p_ba_number),
 ba_date=p_ba_date,discrepancy_notes=nullif(btrim(coalesce(p_discrepancy_notes,'')),''),
 finalized_at=now(),finalized_by=p_actor_user_id,updated_at=now(),updated_by=p_actor_user_id
 where id=p_sales_order_id;
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
 values(p_actor_user_id,'sales.finalized','sales_order',p_sales_order_id::text,
 jsonb_build_object('status','Dikirim','dispatched_weight_kg',v_order.dispatched_weight_kg),
 jsonb_build_object('status','Selesai','received_weight_kg',p_received_weight_kg,
 'final_grade_value',p_final_grade_value,'final_grade_unit',btrim(p_final_grade_unit),
 'final_price_per_kg',p_final_price_per_kg,'final_amount',v_amount,
 'ba_number',btrim(p_ba_number),'ba_date',p_ba_date,'purchase_cost',round(v_cost,2),
 'gross_profit',round(v_amount-v_cost,2),'discrepancy_notes',nullif(btrim(coalesce(p_discrepancy_notes,'')),'')));
 return p_sales_order_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.finalize_sales_order_with_audit(p_sales_order_id uuid, p_actor_user_id uuid, p_received_weight_kg numeric, p_final_grade_value numeric, p_final_grade_unit text, p_final_price_per_kg numeric, p_ba_number text, p_ba_date date, p_discrepancy_notes text, p_payment_terms_days integer)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_order public.sales_orders%rowtype;
  v_cost numeric;
  v_amount numeric;
  v_pph public.sales_invoice_deduction_components%rowtype;
  v_pph_count integer;
  v_pph_amount numeric(18,2);
  v_initial_ar numeric(18,2);
  v_due_date date;
begin
  select * into v_order from public.sales_orders where id=p_sales_order_id for update;
  if not found then raise exception 'Sales order not found'; end if;
  if not exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id and t.status='active'
    where m.tenant_id=v_order.tenant_id and m.user_id=p_actor_user_id and m.is_active=true
      and (
        m.tenant_role='superadmin'
        or (
          exists (
            select 1 from public.tenant_user_access_profiles ap
            where ap.tenant_id=v_order.tenant_id and ap.user_id=p_actor_user_id
              and ap.is_active=true and ap.roles @> array['Sales']::text[]
          )
          and exists (
            select 1 from public.tenant_user_permission_overrides po
            where po.tenant_id=v_order.tenant_id and po.user_id=p_actor_user_id
              and po.permission_key='transaction.post_recognition' and po.effect='allow'
          )
        )
      )
  ) then raise exception 'Active Sales membership and transaction.post_recognition permission are required'; end if;
  if v_order.status<>'Dikirim' then raise exception 'Only dispatched sales can be finalized'; end if;
  if p_received_weight_kg is null or p_received_weight_kg<=0 or p_received_weight_kg>v_order.dispatched_weight_kg then raise exception 'Invalid buyer received weight'; end if;
  if p_final_grade_value is null or p_final_grade_value<0 or length(btrim(coalesce(p_final_grade_unit,''))) not between 1 and 20 then raise exception 'Invalid final grade'; end if;
  if p_final_price_per_kg is null or p_final_price_per_kg<=0 then raise exception 'Invalid final sale price'; end if;
  if length(btrim(coalesce(p_ba_number,''))) not between 1 and 100 or p_ba_date is null then raise exception 'BA number and date are required'; end if;
  if p_payment_terms_days is null or p_payment_terms_days<0 or p_payment_terms_days>3650 then raise exception 'TOP must be an integer from 0 to 3650 days'; end if;
  if length(coalesce(p_discrepancy_notes,''))>1000 then raise exception 'Discrepancy notes too long'; end if;
  if not exists(select 1 from public.sales_order_documents where sales_order_id=p_sales_order_id and document_type='buyer_ba') then raise exception 'Buyer BA document is required'; end if;

  select count(*) into v_pph_count
  from public.sales_invoice_deduction_components c
  where c.tenant_id=v_order.tenant_id and c.is_active=true and upper(c.code)='PPH'
    and (c.customer_id=v_order.customer_id or c.customer_id is null);
  if v_pph_count=0 then raise exception 'PPh wajib belum dikonfigurasi untuk pelanggan ini. Hubungi Owner.'; end if;

  select c.* into v_pph
  from public.sales_invoice_deduction_components c
  where c.tenant_id=v_order.tenant_id and c.is_active=true and upper(c.code)='PPH'
    and (c.customer_id=v_order.customer_id or c.customer_id is null)
  order by (c.customer_id is not null) desc
  limit 1;
  if exists (
    select 1 from public.sales_invoice_deduction_components c
    where c.tenant_id=v_order.tenant_id and c.is_active=true and upper(c.code)='PPH'
      and c.customer_id is not distinct from v_pph.customer_id
      and (c.customer_id=v_order.customer_id or c.customer_id is null)
    having count(*)>1
  ) then raise exception 'Konfigurasi PPh ganda. Minta Owner merapikan master PPh.'; end if;
  if v_pph.calculation_method<>'percent' or v_pph.default_value is null or v_pph.default_value<0 or v_pph.default_value>100 then
    raise exception 'Konfigurasi PPh harus berupa persentase yang valid.';
  end if;

  select coalesce(sum(allocated_purchase_cost),0) into v_cost
  from public.sales_order_lot_allocations where sales_order_id=p_sales_order_id;
  v_amount:=round(p_received_weight_kg*p_final_price_per_kg,2);
  v_pph_amount:=round(v_amount*v_pph.default_value/100,2);
  v_initial_ar:=round(v_amount-v_pph_amount,2);
  v_due_date:=p_ba_date+p_payment_terms_days;

  update public.sales_orders set status='Selesai',received_weight_kg=p_received_weight_kg,
    final_grade_value=p_final_grade_value,final_grade_unit=btrim(p_final_grade_unit),
    final_price_per_kg=p_final_price_per_kg,final_amount=v_amount,ba_number=btrim(p_ba_number),
    ba_date=p_ba_date,discrepancy_notes=nullif(btrim(coalesce(p_discrepancy_notes,'')),''),
    payment_terms_days=p_payment_terms_days,pph_component_id=v_pph.id,pph_rate=v_pph.default_value,
    pph_amount=v_pph_amount,initial_ar_amount=v_initial_ar,due_date=v_due_date,
    finalized_at=now(),finalized_by=p_actor_user_id,updated_at=now(),updated_by=p_actor_user_id
  where id=p_sales_order_id;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,'sales.finalized','sales_order',p_sales_order_id::text,
    jsonb_build_object('status','Dikirim','dispatched_weight_kg',v_order.dispatched_weight_kg),
    jsonb_build_object('status','Selesai','received_weight_kg',p_received_weight_kg,
      'final_grade_value',p_final_grade_value,'final_grade_unit',btrim(p_final_grade_unit),
      'final_price_per_kg',p_final_price_per_kg,'gross_amount',v_amount,'pph_component_id',v_pph.id,
      'pph_rate',v_pph.default_value,'pph_amount',v_pph_amount,'initial_ar_amount',v_initial_ar,
      'payment_terms_days',p_payment_terms_days,'due_date',v_due_date,
      'ba_number',btrim(p_ba_number),'ba_date',p_ba_date,'purchase_cost',round(v_cost,2),
      'gross_profit_before_receipts',round(v_amount-v_cost,2),
      'discrepancy_notes',nullif(btrim(coalesce(p_discrepancy_notes,'')),'')));
  return p_sales_order_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.pay_expense_with_audit(p_expense_id uuid, p_actor_user_id uuid, p_payment_method text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_row public.expenses%rowtype;
  v_balance numeric;
  v_project_code text;
  v_evidence_count integer;
begin
  select * into v_row
  from public.expenses
  where id = p_expense_id and ap_version = 1
  for update;
  if not found or v_row.status <> 'Menunggu Pembayaran' then
    raise exception 'Expense is not awaiting payment';
  end if;
  if p_payment_method not in ('Tunai', 'Transfer') then
    raise exception 'Invalid payment method';
  end if;
  if p_payment_method = 'Transfer' then
    select count(*) into v_evidence_count
    from public.expense_payment_documents where expense_id = p_expense_id;
    if v_evidence_count < 1 then raise exception 'Transfer payment evidence required'; end if;
  end if;

  perform 1 from public.projects
  where id = v_row.project_id and is_active = true
  for update;
  if not found then raise exception 'Project unavailable'; end if;
  select code into v_project_code from public.projects where id = v_row.project_id;
  select coalesce(sum(amount), 0) into v_balance
  from public.project_cash_ledger where project_id = v_row.project_id;
  if v_balance < v_row.amount then raise exception 'Insufficient project cash balance'; end if;

  update public.expenses
  set status = 'Dibayar', paid_amount = amount, paid_at = now(),
      paid_by = p_actor_user_id, paid_method = p_payment_method,
      payment_method = p_payment_method, updated_at = now(), updated_by = p_actor_user_id
  where id = p_expense_id and ap_version = 1;

  insert into public.project_cash_ledger(
    project_id, fund_request_id, expense_id, entry_type, amount, description, created_by
  )
  values (
    v_row.project_id, null, p_expense_id, 'debit', -v_row.amount,
    'Pembayaran Expenses ' || v_row.code, p_actor_user_id
  );

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, before_data, after_data)
  values (
    p_actor_user_id, 'expense.paid', 'expense', p_expense_id::text,
    jsonb_build_object(
      'code', v_row.code, 'status', v_row.status, 'amount', v_row.amount,
      'project_balance_before', v_balance
    ),
    jsonb_build_object(
      'code', v_row.code, 'status', 'Dibayar', 'project_id', v_row.project_id,
      'project_code', v_project_code, 'paid_amount', v_row.amount,
      'payment_method', p_payment_method,
      'payment_evidence_count', case when p_payment_method = 'Transfer' then v_evidence_count else 0 end,
      'paid_at', now(), 'project_balance_after', v_balance - v_row.amount
    )
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.pay_expense_with_audit(uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.pay_expense_with_audit(uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.post_purchase_return_with_audit(p_return_id uuid, p_actor_user_id uuid, p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_return public.purchase_returns%rowtype;
  v_item record;
  v_q public.inventory_lot_quarantines%rowtype;
  v_reserved numeric;
  v_stock numeric;
begin
  select * into v_return from public.purchase_returns where id=p_return_id and tenant_id=p_tenant_id for update;
  if not found or v_return.status<>'Draft' then raise exception 'Hanya Draft Return yang dapat di-Posted'; end if;
  if not exists(select 1 from public.purchase_return_items where purchase_return_id=p_return_id and tenant_id=p_tenant_id) then raise exception 'Draft Return tidak memiliki item'; end if;
  for v_item in select * from public.purchase_return_items where purchase_return_id=p_return_id order by quarantine_id loop
    select * into v_q from public.inventory_lot_quarantines where id=v_item.quarantine_id and tenant_id=p_tenant_id for update;
    if not found or v_q.status<>'Active' then raise exception 'Data Karantina tidak tersedia atau sudah ditutup'; end if;
    select coalesce(sum(i.weight_kg),0) into v_reserved
      from public.purchase_return_items i join public.purchase_returns r on r.id=i.purchase_return_id
      where i.quarantine_id=v_q.id and r.status='Draft' and r.id<>p_return_id;
    if v_item.weight_kg>v_q.quarantined_weight_kg-v_q.returned_weight_kg-v_q.released_weight_kg-v_reserved then
      raise exception 'Saldo Karantina berubah; Draft Return tidak dapat di-Posted';
    end if;
    select coalesce(sum(case when movement_type in ('sale_dispatch','purchase_return') then -weight_kg else weight_kg end),0)
      into v_stock from public.inventory_movements where lot_id=v_item.lot_id;
    if v_item.weight_kg>v_stock then raise exception 'Stok fisik Lot tidak mencukupi'; end if;
    update public.inventory_lot_quarantines set returned_weight_kg=returned_weight_kg+v_item.weight_kg,
      status=case when returned_weight_kg+v_item.weight_kg+released_weight_kg>=quarantined_weight_kg-0.0001 then 'Closed' else 'Active' end,
      closed_at=case when returned_weight_kg+v_item.weight_kg+released_weight_kg>=quarantined_weight_kg-0.0001 then now() else null end,
      closed_by=case when returned_weight_kg+v_item.weight_kg+released_weight_kg>=quarantined_weight_kg-0.0001 then p_actor_user_id else null end
      where id=v_q.id;
    -- receipt_id intentionally NULL: it is unique per original receipt and belongs to the receipt movement only.
    insert into public.inventory_movements(movement_type,receipt_id,lot_id,project_id,warehouse_id,category_id,weight_kg,value,value_unit,created_by,reason,tenant_id)
      select 'purchase_return',null,l.id,l.project_id,l.warehouse_id,l.category_id,v_item.weight_kg,l.grade_value,l.grade_unit,p_actor_user_id,
        'Return '||v_return.id::text||': '||v_return.reason,l.tenant_id from public.inventory_lots l where l.id=v_item.lot_id;
    update public.inventory_lots l set is_returned=true,returned_at=now(),returned_by=p_actor_user_id
      where l.id=v_item.lot_id and not exists(
        select 1 from public.inventory_movements m where m.lot_id=l.id
        group by m.lot_id having sum(case when movement_type in ('sale_dispatch','purchase_return') then -weight_kg else weight_kg end)>0.0001
      );
  end loop;
  update public.purchase_returns set status='Posted',posted_at=now(),posted_by=p_actor_user_id where id=p_return_id;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data,tenant_id)
    values(p_actor_user_id,'purchase_return.posted','purchase_return',p_return_id::text,
      jsonb_build_object('status','Draft'),
      jsonb_build_object('status','Posted','items',(select jsonb_agg(jsonb_build_object('lot_id',lot_id,'quarantine_id',quarantine_id,'weight_kg',weight_kg)) from public.purchase_return_items where purchase_return_id=p_return_id)),p_tenant_id);
  return p_return_id;
end; $function$;

REVOKE ALL ON FUNCTION public.post_purchase_return_with_audit(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.post_purchase_return_with_audit(uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.quarantine_inventory_lot_with_audit(p_lot_id uuid, p_actor_user_id uuid, p_weight_kg numeric, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_lot public.inventory_lots%rowtype;
  v_stock numeric;
  v_quarantined numeric;
  v_id uuid;
  v_reason text := left(btrim(coalesce(p_reason,'')),1000);
begin
  if p_lot_id is null or p_actor_user_id is null or p_weight_kg is null or p_weight_kg <= 0 or length(v_reason)<3 then
    raise exception 'Lot, berat karantina, dan alasan wajib valid';
  end if;
  select * into v_lot from public.inventory_lots where id=p_lot_id for update;
  if not found or v_lot.is_cancelled or v_lot.is_returned then raise exception 'Lot tidak tersedia untuk karantina'; end if;
  select coalesce(sum(case when movement_type in ('sale_dispatch','purchase_return') then -weight_kg else weight_kg end),0)
    into v_stock from public.inventory_movements where lot_id=p_lot_id;
  select coalesce(sum(quarantined_weight_kg-returned_weight_kg-released_weight_kg),0)
    into v_quarantined from public.inventory_lot_quarantines where lot_id=p_lot_id and status='Active';
  if exists(select 1 from public.sales_order_lot_allocations a join public.sales_orders s on s.id=a.sales_order_id where a.lot_id=p_lot_id and s.status='Draft') then
    raise exception 'Lot masih dialokasikan pada Draft Penjualan';
  end if;
  if p_weight_kg > v_stock-v_quarantined then raise exception 'Berat karantina melebihi stok normal yang tersedia'; end if;
  insert into public.inventory_lot_quarantines(tenant_id,lot_id,quarantined_weight_kg,reason,created_by)
    values(v_lot.tenant_id,v_lot.id,p_weight_kg,v_reason,p_actor_user_id) returning id into v_id;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data,tenant_id)
    values(p_actor_user_id,'lot.quarantined','inventory_lot',v_lot.id::text,
      jsonb_build_object('normal_stock_kg',v_stock-v_quarantined),
      jsonb_build_object('quarantine_id',v_id,'quarantined_weight_kg',p_weight_kg,'reason',v_reason),v_lot.tenant_id);
  return v_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.quarantine_inventory_lot_with_audit(uuid,uuid,numeric,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.quarantine_inventory_lot_with_audit(uuid,uuid,numeric,text) TO service_role;

CREATE OR REPLACE FUNCTION public.record_sales_order_receipt(p_sales_order_id uuid, p_actor_user_id uuid, p_amount numeric, p_received_at timestamp with time zone, p_payment_method text, p_payment_reference text, p_notes text, p_evidence_storage_path text, p_evidence_file_name text, p_request_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_order public.sales_orders%rowtype;
  v_received numeric(18,2);
  v_outstanding numeric(18,2);
  v_receipt_id uuid;
  v_existing public.sales_order_receipts%rowtype;
begin
  select * into v_order from public.sales_orders
  where id=p_sales_order_id for update;
  if not found or v_order.status <> 'Selesai' then
    raise exception 'Final buyer BA not found';
  end if;
  if v_order.initial_ar_amount is null or v_order.due_date is null then
    raise exception 'AR has not been initialized for this BA';
  end if;
  if not exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id and t.status='active'
    where m.tenant_id=v_order.tenant_id and m.user_id=p_actor_user_id and m.is_active=true
      and (
        m.tenant_role='superadmin'
        or (
          exists (
            select 1 from public.tenant_user_access_profiles ap
            where ap.tenant_id=v_order.tenant_id and ap.user_id=p_actor_user_id
              and ap.is_active=true and ap.roles @> array['Finance']::text[]
          )
          and exists (
            select 1 from public.tenant_user_permission_overrides po
            where po.tenant_id=v_order.tenant_id and po.user_id=p_actor_user_id
              and po.permission_key='payment.post' and po.effect='allow'
          )
        )
      )
  ) then raise exception 'Active Finance membership and payment.post permission are required'; end if;
  if p_request_id is null then raise exception 'Receipt request ID is required'; end if;
  if p_amount is null or p_amount <= 0 or p_amount<>round(p_amount,2) then raise exception 'Receipt amount must be positive and have at most two decimals'; end if;
  if p_received_at is null then raise exception 'Receipt date is required'; end if;
  if p_payment_method is null or p_payment_method not in ('Transfer','Tunai') then raise exception 'Invalid payment method'; end if;
  if p_evidence_storage_path is null
     or p_evidence_storage_path not like v_order.tenant_id::text||'/'||v_order.id::text||'/%'
     or p_evidence_file_name is null or length(btrim(p_evidence_file_name))=0
     or length(p_evidence_file_name)>255 then
    raise exception 'Valid receipt evidence is required';
  end if;

  select * into v_existing
  from public.sales_order_receipts
  where tenant_id=v_order.tenant_id and request_id=p_request_id;
  if found then
    if v_existing.sales_order_id<>v_order.id
       or v_existing.amount<>round(p_amount,2)
       or v_existing.received_at<>p_received_at
       or v_existing.payment_method<>p_payment_method
       or v_existing.payment_reference is distinct from nullif(btrim(coalesce(p_payment_reference,'')),'')
       or v_existing.notes is distinct from nullif(btrim(coalesce(p_notes,'')),'') then
      raise exception 'Receipt request ID was already used with different data';
    end if;
    return v_existing.id;
  end if;

  select coalesce(sum(amount),0) into v_received
  from public.sales_order_receipts
  where tenant_id=v_order.tenant_id and sales_order_id=v_order.id;
  v_outstanding := round(v_order.initial_ar_amount-v_received,2);
  if p_amount > v_outstanding then raise exception 'Receipt exceeds outstanding AR'; end if;

  insert into public.sales_order_receipts(
    tenant_id,request_id,sales_order_id,amount,received_at,payment_method,
    payment_reference,notes,evidence_storage_path,evidence_file_name,created_by
  ) values (
    v_order.tenant_id,p_request_id,v_order.id,round(p_amount,2),p_received_at,p_payment_method,
    nullif(btrim(coalesce(p_payment_reference,'')),''),nullif(btrim(coalesce(p_notes,'')),''), 
    p_evidence_storage_path,p_evidence_file_name,p_actor_user_id
  ) returning id into v_receipt_id;

  insert into public.finance_cash_ledger(
    tenant_id,entry_type,amount,transaction_at,description,reference_code,source_type,source_id,created_by
  ) values (
    v_order.tenant_id,'credit',round(p_amount,2),p_received_at,
    'Penerimaan piutang BA '||coalesce(v_order.ba_number,v_order.code),
    v_order.ba_number,'sales_order_receipt',v_receipt_id,p_actor_user_id
  );

  -- Reuse the established audit action/entity pair. The tenant-isolation trigger
  -- resolves tenant_id for entity_type='sales_order'; new entity types require
  -- an explicit trigger-map migration and must not be introduced implicitly.
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,'sales.settlement_received','sales_order',v_order.id::text,
    jsonb_build_object('outstanding_before',v_outstanding),
    jsonb_build_object('receipt_id',v_receipt_id,'amount',round(p_amount,2),
      'received_at',p_received_at,'outstanding_after',round(v_outstanding-p_amount,2)));
  return v_receipt_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.record_sales_order_receipt(uuid,uuid,numeric,timestamp with time zone,text,text,text,text,text,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.record_sales_order_receipt(uuid,uuid,numeric,timestamp with time zone,text,text,text,text,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.record_sales_order_settlement(p_sales_order_id uuid, p_actor_user_id uuid, p_payment_method text, p_received_at timestamp with time zone, p_payment_reference text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_deductions jsonb DEFAULT '[]'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_order public.sales_orders%rowtype;
  v_settlement_id uuid;
  v_deduction jsonb;
  v_component public.sales_invoice_deduction_components%rowtype;
  v_deduction_amount numeric(18,2);
  v_total_deductions numeric(18,2) := 0;
  v_gross numeric(18,2);
begin
  if p_sales_order_id is null or p_actor_user_id is null or p_received_at is null then
    raise exception 'Transaksi BA, Finance, dan tanggal penerimaan wajib diisi.';
  end if;
  if p_payment_method not in ('Transfer','Tunai') then
    raise exception 'Metode penerimaan tidak valid.';
  end if;
  if p_payment_reference is not null and length(p_payment_reference) > 120 then
    raise exception 'Referensi pembayaran maksimal 120 karakter.';
  end if;
  if p_notes is not null and length(p_notes) > 500 then
    raise exception 'Catatan maksimal 500 karakter.';
  end if;
  if p_deductions is null or jsonb_typeof(p_deductions) <> 'array' then
    raise exception 'Perincian potongan invoice tidak valid.';
  end if;

  select * into v_order
  from public.sales_orders
  where id = p_sales_order_id
  for update;

  if not found or v_order.status <> 'Selesai' or v_order.ba_number is null or v_order.ba_date is null or v_order.final_amount is null then
    raise exception 'Settlement hanya untuk penjualan selesai yang memiliki BA final.';
  end if;
  if exists (select 1 from public.sales_order_settlements where sales_order_id = p_sales_order_id) then
    raise exception 'BA ini sudah pernah dilunasi. Settlement kedua tidak diizinkan.';
  end if;

  v_gross := round(v_order.final_amount, 2);

  for v_deduction in select value from jsonb_array_elements(p_deductions)
  loop
    if nullif(v_deduction->>'component_id','') is null
       or nullif(v_deduction->>'amount','') is null then
      raise exception 'Komponen dan nominal setiap potongan wajib diisi.';
    end if;

    select * into v_component
    from public.sales_invoice_deduction_components
    where id = (v_deduction->>'component_id')::uuid
      and is_active = true
      and (customer_id is null or customer_id = v_order.customer_id);

    if not found then
      raise exception 'Komponen potongan tidak aktif atau tidak berlaku untuk pembeli ini.';
    end if;

    v_deduction_amount := round((v_deduction->>'amount')::numeric, 2);
    if v_deduction_amount < 0 then
      raise exception 'Nominal potongan tidak boleh negatif.';
    end if;

    v_total_deductions := v_total_deductions + v_deduction_amount;
  end loop;

  if v_total_deductions > v_gross then
    raise exception 'Total potongan tidak boleh melebihi nilai invoice.';
  end if;

  insert into public.sales_order_settlements
    (sales_order_id, amount, gross_amount, total_deductions, payment_method,
     payment_reference, notes, received_at, received_by)
  values
    (v_order.id, v_gross - v_total_deductions, v_gross, v_total_deductions, p_payment_method,
     nullif(trim(p_payment_reference), ''), nullif(trim(p_notes), ''), p_received_at, p_actor_user_id)
  returning id into v_settlement_id;

  for v_deduction in select value from jsonb_array_elements(p_deductions)
  loop
    select * into v_component
    from public.sales_invoice_deduction_components
    where id = (v_deduction->>'component_id')::uuid;

    v_deduction_amount := round((v_deduction->>'amount')::numeric, 2);
    insert into public.sales_order_settlement_deductions
      (settlement_id, component_id, component_code, component_name,
       calculation_method, rate_value, base_amount, deduction_amount, created_by)
    values
      (v_settlement_id, v_component.id, v_component.code, v_component.name,
       v_component.calculation_method, v_component.default_value, v_gross, v_deduction_amount, p_actor_user_id);
  end loop;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, after_data)
  values (p_actor_user_id, 'sales.settlement_received', 'sales_order_settlement', v_settlement_id::text, 
    jsonb_build_object('sales_order_id',v_order.id,'ba_number',v_order.ba_number,
      'gross_amount',v_gross,'total_deductions',v_total_deductions,
      'net_amount',v_gross-v_total_deductions,'payment_method',p_payment_method,
      'payment_reference',nullif(trim(p_payment_reference),''),'received_at',p_received_at,
      'deductions',p_deductions));

  return v_settlement_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.record_sales_order_settlement(uuid,uuid,text,timestamp with time zone,text,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.record_sales_order_settlement(uuid,uuid,text,timestamp with time zone,text,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.register_expense_document_with_audit(p_expense_id uuid, p_actor_user_id uuid, p_storage_path text, p_file_name text, p_mime_type text, p_file_size bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_id uuid; v_code text; v_status text;
begin
  select code,status into v_code,v_status from public.expenses where id=p_expense_id for update;
  if not found or v_status <> 'Draft' then raise exception 'Documents can only be added to draft expenses'; end if;
  insert into public.expense_documents(expense_id,storage_path,file_name,mime_type,file_size,uploaded_by)
  values(p_expense_id,p_storage_path,p_file_name,p_mime_type,p_file_size,p_actor_user_id) returning id into v_id;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
  values(p_actor_user_id,'expense_document.uploaded','expense_document',v_id::text,
    jsonb_build_object('expense_code',v_code,'file_name',p_file_name,'mime_type',p_mime_type,'file_size',p_file_size));
  return v_id;
end; $function$;

REVOKE ALL ON FUNCTION public.register_expense_document_with_audit(uuid,uuid,text,text,text,bigint) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.register_expense_document_with_audit(uuid,uuid,text,text,text,bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.register_expense_payment_document_with_audit(p_expense_id uuid, p_actor_user_id uuid, p_storage_path text, p_file_name text, p_mime_type text, p_file_size bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_id uuid;
begin
  if p_mime_type not in ('application/pdf', 'image/jpeg', 'image/png')
     or p_file_size <= 0 or p_file_size > 10485760 then
    raise exception 'Invalid payment evidence file';
  end if;
  perform 1
  from public.expenses
  where id = p_expense_id and status = 'Menunggu Pembayaran' and ap_version = 1
  for update;
  if not found then raise exception 'Expense is not awaiting payment'; end if;

  insert into public.expense_payment_documents(
    expense_id, storage_path, file_name, mime_type, file_size, uploaded_by
  )
  values (
    p_expense_id, p_storage_path, left(p_file_name, 255),
    p_mime_type, p_file_size, p_actor_user_id
  )
  returning id into v_id;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, after_data)
  values (
    p_actor_user_id, 'expense.payment_evidence_uploaded', 'expense_payment_document', v_id::text,
    jsonb_build_object(
      'expense_id', p_expense_id, 'file_name', left(p_file_name, 255),
      'mime_type', p_mime_type, 'file_size', p_file_size
    )
  );
  return v_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.register_expense_payment_document_with_audit(uuid,uuid,text,text,text,bigint) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.register_expense_payment_document_with_audit(uuid,uuid,text,text,text,bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.register_fund_request_document_with_audit(p_fund_request_id uuid, p_actor_user_id uuid, p_storage_path text, p_file_name text, p_mime_type text, p_file_size bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_id uuid; v_code text; v_status text;
begin
  select code,status into v_code,v_status from public.fund_requests where id=p_fund_request_id for update;
  if v_code is null then raise exception 'Fund request not found'; end if;
  if v_status <> 'Menunggu Eksekusi' then raise exception 'Evidence upload is closed'; end if;
  if p_mime_type not in ('application/pdf','image/jpeg','image/png') or p_file_size <= 0 or p_file_size > 10485760 then raise exception 'Invalid file'; end if;
  insert into public.fund_request_documents(fund_request_id,storage_path,file_name,mime_type,file_size,uploaded_by)
  values(p_fund_request_id,p_storage_path,left(p_file_name,255),p_mime_type,p_file_size,p_actor_user_id)
  returning id into v_id;
  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
  values(p_actor_user_id,'fund_request_document.uploaded','fund_request_document',v_id::text,
    jsonb_build_object('fund_request_id',p_fund_request_id,'fund_request_code',v_code,'file_name',left(p_file_name,255),'mime_type',p_mime_type,'file_size',p_file_size));
  return v_id;
end; $function$;

REVOKE ALL ON FUNCTION public.register_fund_request_document_with_audit(uuid,uuid,text,text,text,bigint) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.register_fund_request_document_with_audit(uuid,uuid,text,text,text,bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.reject_expense_with_audit(p_expense_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_row public.expenses%rowtype;
  v_reason text;
begin
  v_reason := btrim(coalesce(p_reason, ''));
  if length(v_reason) < 1 or length(v_reason) > 1000 then
    raise exception 'Rejection reason must contain 1 to 1000 characters';
  end if;

  select *
    into v_row
    from public.expenses
   where id = p_expense_id
     and tenant_id = p_tenant_id
   for update;

  if not found or v_row.status <> 'Menunggu Pembayaran' then
    raise exception 'Expense is not awaiting cashier decision';
  end if;

  update public.expenses
     set status = 'Ditolak',
         rejection_reason = v_reason,
         rejected_at = now(),
         rejected_by = p_actor_user_id,
         updated_at = now(),
         updated_by = p_actor_user_id
   where id = p_expense_id
     and tenant_id = p_tenant_id;

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'expense.rejected', 'expense', p_expense_id::text,
    jsonb_build_object(
      'code', v_row.code,
      'status', v_row.status,
      'amount', v_row.amount,
      'created_by', v_row.created_by
    ),
    jsonb_build_object(
      'code', v_row.code,
      'status', 'Ditolak',
      'reason', v_reason,
      'rejected_at', now(),
      'rejected_by', p_actor_user_id
    )
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.reject_expense_with_audit(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.reject_expense_with_audit(uuid,uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.reject_fund_request_with_audit(p_fund_request_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
end; $function$;

REVOKE ALL ON FUNCTION public.reject_fund_request_with_audit(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.reject_fund_request_with_audit(uuid,uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.reject_purchase_payment_with_audit(p_payment_request_id uuid, p_actor_user_id uuid, p_tenant_id uuid, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$;

REVOKE ALL ON FUNCTION public.reject_purchase_payment_with_audit(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.reject_purchase_payment_with_audit(uuid,uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.return_purchase_lot_with_audit(p_lot_id uuid, p_actor_user_id uuid, p_weight_kg numeric, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_lot public.inventory_lots%rowtype;
  v_payment_status text;
  v_available numeric;
  v_remaining numeric;
  v_reason text;
begin
  v_reason := left(btrim(coalesce(p_reason,'')),1000);
  if p_lot_id is null or p_actor_user_id is null or p_weight_kg is null or p_weight_kg <= 0 then
    raise exception 'Lot dan berat Return harus valid';
  end if;
  if length(v_reason) < 3 then raise exception 'Alasan Return wajib diisi'; end if;

  select * into v_lot from public.inventory_lots where id=p_lot_id for update;
  if not found then raise exception 'Purchase Lot tidak ditemukan'; end if;
  if v_lot.is_cancelled then raise exception 'Lot yang dibatalkan tidak dapat di-Return'; end if;
  if v_lot.is_returned then raise exception 'Lot sudah di-Return seluruhnya'; end if;

  select p.status into v_payment_status
  from public.purchase_payment_requests p
  where p.receipt_id=v_lot.source_receipt_id and p.tenant_id=v_lot.tenant_id
  order by p.requested_at desc limit 1;
  if v_payment_status is distinct from 'Lunas' then
    raise exception 'Return hanya dapat dilakukan untuk Purchase Lot yang sudah lunas';
  end if;

  select coalesce(sum(
    case when movement_type in ('sale_dispatch','purchase_return') then -weight_kg else weight_kg end
  ),0) into v_available
  from public.inventory_movements where lot_id=v_lot.id;

  if exists (select 1 from public.sales_order_lot_allocations a join public.sales_orders s on s.id=a.sales_order_id where a.lot_id=v_lot.id and s.status='Draft') then raise exception 'Lot sudah dialokasikan pada Draft Penjualan; selesaikan atau batalkan Draft terlebih dahulu'; end if;
  if v_available <= 0 then raise exception 'Lot tidak memiliki stok tersisa untuk di-Return'; end if;
  if p_weight_kg > v_available then raise exception 'Berat Return melebihi stok Lot yang tersedia'; end if;

  insert into public.inventory_movements(
    movement_type,receipt_id,lot_id,project_id,warehouse_id,category_id,
    weight_kg,value,value_unit,created_by,reason,tenant_id
  ) values (
    'purchase_return',v_lot.source_receipt_id,v_lot.id,v_lot.project_id,v_lot.warehouse_id,v_lot.category_id,
    p_weight_kg,v_lot.grade_value,v_lot.grade_unit,p_actor_user_id,v_reason,v_lot.tenant_id
  );

  v_remaining := v_available-p_weight_kg;
  if v_remaining <= 0.0001 then
    update public.inventory_lots set is_returned=true,returned_at=now(),returned_by=p_actor_user_id where id=v_lot.id;
  end if;

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data,tenant_id)
  values(
    p_actor_user_id,'lot.returned','inventory_lot',v_lot.id::text,
    jsonb_build_object('available_weight_kg',v_available,'is_returned',v_lot.is_returned),
    jsonb_build_object('returned_weight_kg',p_weight_kg,'remaining_weight_kg',greatest(v_remaining,0),
      'is_returned',v_remaining<=0.0001,'reason',v_reason,'movement_type','purchase_return'),
    v_lot.tenant_id
  );
  return v_lot.id;
end;
$function$;

REVOKE ALL ON FUNCTION public.return_purchase_lot_with_audit(uuid,uuid,numeric,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.return_purchase_lot_with_audit(uuid,uuid,numeric,text) TO service_role;

CREATE OR REPLACE FUNCTION public.save_customer_with_addresses_with_audit(p_customer_id uuid, p_actor_user_id uuid, p_name text, p_phone text, p_email text, p_billing_address text, p_notes text, p_is_active boolean, p_warehouse_addresses jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_before jsonb;
  v_item record;
  v_seen uuid[] := array[]::uuid[];
begin
  if length(btrim(coalesce(p_name,''))) not between 2 and 160 then raise exception 'Invalid customer name'; end if;
  if length(coalesce(p_phone,'')) > 40 or length(coalesce(p_email,'')) > 160 or
     length(coalesce(p_billing_address,'')) > 1000 or length(coalesce(p_notes,'')) > 1000 then
    raise exception 'Customer field is too long';
  end if;
  if p_warehouse_addresses is null or jsonb_typeof(p_warehouse_addresses) <> 'array' or jsonb_array_length(p_warehouse_addresses)>30 then
    raise exception 'Invalid warehouse address list';
  end if;
  if p_customer_id is null then
    insert into public.customers(name,phone,email,address,billing_address,notes,is_active,created_by,updated_by)
    values(btrim(p_name),nullif(btrim(coalesce(p_phone,'')),''),nullif(btrim(coalesce(p_email,'')), ''),
      nullif(btrim(coalesce(p_billing_address,'')),''),nullif(btrim(coalesce(p_billing_address,'')), ''),
      nullif(btrim(coalesce(p_notes,'')),''),coalesce(p_is_active,true),p_actor_user_id,p_actor_user_id)
    returning id into v_id;
  else
    select to_jsonb(c) into v_before from public.customers c where id=p_customer_id for update;
    if v_before is null then raise exception 'Customer not found'; end if;
    update public.customers set name=btrim(p_name),phone=nullif(btrim(coalesce(p_phone,'')), ''),
      email=nullif(btrim(coalesce(p_email,'')),''),address=nullif(btrim(coalesce(p_billing_address,'')), ''),
      billing_address=nullif(btrim(coalesce(p_billing_address,'')),''),notes=nullif(btrim(coalesce(p_notes,'')), ''),
      is_active=coalesce(p_is_active,true),updated_at=now(),updated_by=p_actor_user_id
    where id=p_customer_id returning id into v_id;
  end if;

  for v_item in
    select x.id,x.label,x.address
    from jsonb_to_recordset(p_warehouse_addresses) as x(id uuid,label text,address text)
  loop
    if length(btrim(coalesce(v_item.label,''))) not between 2 and 100 or
       length(btrim(coalesce(v_item.address,''))) not between 5 and 1000 then
      raise exception 'Invalid warehouse address';
    end if;
    if v_item.id is not null then
      if v_item.id = any(v_seen) then raise exception 'Duplicate warehouse address'; end if;
      update public.customer_warehouse_addresses
      set label=btrim(v_item.label),address=btrim(v_item.address),is_active=true,updated_at=now(),updated_by=p_actor_user_id
      where id=v_item.id and customer_id=v_id;
      if not found then raise exception 'Warehouse address does not belong to customer'; end if;
      v_seen := array_append(v_seen,v_item.id);
    else
      insert into public.customer_warehouse_addresses(customer_id,label,address,created_by,updated_by)
      values(v_id,btrim(v_item.label),btrim(v_item.address),p_actor_user_id,p_actor_user_id)
      returning id into v_item.id;
      v_seen := array_append(v_seen,v_item.id);
    end if;
  end loop;

  update public.customer_warehouse_addresses set is_active=false,updated_at=now(),updated_by=p_actor_user_id
  where customer_id=v_id and is_active and not (id=any(v_seen));

  insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_actor_user_id,case when p_customer_id is null then 'customer.created' else 'customer.updated' end,
    'customer',v_id::text,v_before,
    jsonb_build_object('name',btrim(p_name),'phone',nullif(btrim(coalesce(p_phone,'')), ''),
      'email',nullif(btrim(coalesce(p_email,'')),''),'billing_address',nullif(btrim(coalesce(p_billing_address,'')),''),
      'warehouse_addresses',p_warehouse_addresses,'is_active',coalesce(p_is_active,true)));
  return v_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.save_customer_with_addresses_with_audit(uuid,uuid,text,text,text,text,text,boolean,jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.save_customer_with_addresses_with_audit(p_customer_id uuid, p_actor_user_id uuid, p_name text, p_phone text, p_email text, p_billing_address text, p_notes text, p_is_active boolean, p_warehouse_addresses jsonb, p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_before jsonb;
  v_item record;
  v_seen uuid[] := array[]::uuid[];
begin
  if length(btrim(coalesce(p_name,''))) not between 2 and 160 then raise exception 'Invalid customer name'; end if;
  if length(coalesce(p_phone,'')) > 40 or length(coalesce(p_email,'')) > 160 or
     length(coalesce(p_billing_address,'')) > 1000 or length(coalesce(p_notes,'')) > 1000 then
    raise exception 'Customer field is too long';
  end if;
  if p_warehouse_addresses is null or jsonb_typeof(p_warehouse_addresses) <> 'array' or jsonb_array_length(p_warehouse_addresses)>30 then
    raise exception 'Invalid warehouse address list';
  end if;
  if p_customer_id is null then
    insert into public.customers(name,phone,email,address,billing_address,notes,is_active,tenant_id,created_by,updated_by)
    values(btrim(p_name),nullif(btrim(coalesce(p_phone,'')),''),nullif(btrim(coalesce(p_email,'')), ''),
      nullif(btrim(coalesce(p_billing_address,'')),''),nullif(btrim(coalesce(p_billing_address,'')), ''),
      nullif(btrim(coalesce(p_notes,'')),''),coalesce(p_is_active,true),p_tenant_id,p_actor_user_id,p_actor_user_id)
    returning id into v_id;
  else
    select to_jsonb(c) into v_before from public.customers c where id=p_customer_id and tenant_id=p_tenant_id for update;
    if v_before is null then raise exception 'Customer not found'; end if;
    update public.customers set name=btrim(p_name),phone=nullif(btrim(coalesce(p_phone,'')), ''),
      email=nullif(btrim(coalesce(p_email,'')),''),address=nullif(btrim(coalesce(p_billing_address,'')), ''),
      billing_address=nullif(btrim(coalesce(p_billing_address,'')),''),notes=nullif(btrim(coalesce(p_notes,'')), ''),
      is_active=coalesce(p_is_active,true),updated_at=now(),updated_by=p_actor_user_id
    where id=p_customer_id and tenant_id=p_tenant_id returning id into v_id;
  end if;

  for v_item in
    select x.id,x.label,x.address
    from jsonb_to_recordset(p_warehouse_addresses) as x(id uuid,label text,address text)
  loop
    if length(btrim(coalesce(v_item.label,''))) not between 2 and 100 or
       length(btrim(coalesce(v_item.address,''))) not between 5 and 1000 then
      raise exception 'Invalid warehouse address';
    end if;
    if v_item.id is not null then
      if v_item.id = any(v_seen) then raise exception 'Duplicate warehouse address'; end if;
      update public.customer_warehouse_addresses
      set label=btrim(v_item.label),address=btrim(v_item.address),is_active=true,updated_at=now(),updated_by=p_actor_user_id
      where id=v_item.id and customer_id=v_id and tenant_id=p_tenant_id;
      if not found then raise exception 'Warehouse address does not belong to customer'; end if;
      v_seen := array_append(v_seen,v_item.id);
    else
      insert into public.customer_warehouse_addresses(customer_id,label,address,tenant_id,created_by,updated_by)
      values(v_id,btrim(v_item.label),btrim(v_item.address),p_tenant_id,p_actor_user_id,p_actor_user_id)
      returning id into v_item.id;
      v_seen := array_append(v_seen,v_item.id);
    end if;
  end loop;

  update public.customer_warehouse_addresses set is_active=false,updated_at=now(),updated_by=p_actor_user_id
  where customer_id=v_id and tenant_id=p_tenant_id and is_active and not (id=any(v_seen));

  insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_tenant_id,p_actor_user_id,case when p_customer_id is null then 'customer.created' else 'customer.updated' end,
    'customer',v_id::text,v_before,
    jsonb_build_object('name',btrim(p_name),'phone',nullif(btrim(coalesce(p_phone,'')), ''),
      'email',nullif(btrim(coalesce(p_email,'')),''),'billing_address',nullif(btrim(coalesce(p_billing_address,'')),''),
      'warehouse_addresses',p_warehouse_addresses,'is_active',coalesce(p_is_active,true)));
  return v_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.save_customer_with_addresses_with_audit(uuid,uuid,text,text,text,text,text,boolean,jsonb,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.save_customer_with_addresses_with_audit(uuid,uuid,text,text,text,text,text,boolean,jsonb,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.save_customer_with_audit(p_customer_id uuid, p_actor_user_id uuid, p_name text, p_phone text, p_email text, p_address text, p_notes text, p_is_active boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_before jsonb;
begin
  if length(btrim(coalesce(p_name,''))) not between 2 and 160 then raise exception 'Invalid customer name'; end if;
  if length(coalesce(p_phone,'')) > 40 or length(coalesce(p_email,'')) > 160 or
     length(coalesce(p_address,'')) > 500 or length(coalesce(p_notes,'')) > 1000 then
    raise exception 'Customer field is too long';
  end if;
  if p_customer_id is null then
    insert into public.customers(name,phone,email,address,notes,is_active,created_by,updated_by)
    values(btrim(p_name),nullif(btrim(coalesce(p_phone,'')),''),nullif(btrim(coalesce(p_email,'')), ''),
      nullif(btrim(coalesce(p_address,'')),''),nullif(btrim(coalesce(p_notes,'')),''),coalesce(p_is_active,true),
      p_actor_user_id,p_actor_user_id)
    returning id into v_id;
    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
    values(p_actor_user_id,'customer.created','customer',v_id::text,
      jsonb_build_object('name',btrim(p_name),'phone',nullif(btrim(coalesce(p_phone,'')),''),'email',nullif(btrim(coalesce(p_email,'')),''),'is_active',coalesce(p_is_active,true)));
  else
    select to_jsonb(c) into v_before from public.customers c where id=p_customer_id for update;
    if v_before is null then raise exception 'Customer not found'; end if;
    update public.customers set name=btrim(p_name),phone=nullif(btrim(coalesce(p_phone,'')),''),
      email=nullif(btrim(coalesce(p_email,'')),''),address=nullif(btrim(coalesce(p_address,'')),''),
      notes=nullif(btrim(coalesce(p_notes,'')),''),is_active=coalesce(p_is_active,true),
      updated_at=now(),updated_by=p_actor_user_id where id=p_customer_id returning id into v_id;
    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
    values(p_actor_user_id,'customer.updated','customer',v_id::text,v_before,
      jsonb_build_object('name',btrim(p_name),'phone',nullif(btrim(coalesce(p_phone,'')),''),'email',nullif(btrim(coalesce(p_email,'')),''),'is_active',coalesce(p_is_active,true)));
  end if;
  return v_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.save_customer_with_audit(uuid,uuid,text,text,text,text,text,boolean) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.save_customer_with_audit(uuid,uuid,text,text,text,text,text,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.save_sales_expense_master_with_audit(p_master_id uuid, p_actor_user_id uuid, p_name text, p_expense_category_id uuid, p_expense_type text, p_calculation_method text, p_calculation_basis text, p_rate numeric, p_recipient_name text, p_description text, p_is_active boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_row public.sales_expense_masters%rowtype;
begin
  if length(btrim(coalesce(p_name,''))) not between 2 and 120 then raise exception 'Nama biaya wajib 2-120 karakter'; end if;
  if p_expense_type not in ('company_payable','transaction_deduction') then raise exception 'Jenis biaya tidak valid'; end if;
  if p_calculation_method not in ('percentage','per_kg','per_transaction','fixed') or p_rate is null or p_rate <= 0 then raise exception 'Metode atau tarif tidak valid'; end if;
  if (p_calculation_method='percentage' and p_calculation_basis not in ('final_amount','purchase_cost'))
    or (p_calculation_method='per_kg' and p_calculation_basis <> 'received_weight_kg')
    or (p_calculation_method='per_transaction' and p_calculation_basis <> 'per_transaction')
    or (p_calculation_method='fixed' and p_calculation_basis <> 'fixed') then raise exception 'Dasar perhitungan tidak sesuai metode'; end if;
  if p_expense_type='company_payable' and not exists(select 1 from public.expense_categories where id=p_expense_category_id and is_active) then raise exception 'Kategori Expenses wajib aktif'; end if;
  if p_master_id is null then
    insert into public.sales_expense_masters(name,expense_category_id,expense_type,calculation_method,calculation_basis,rate,recipient_name,description,is_active,created_by,updated_by)
    values(btrim(p_name),case when p_expense_type='company_payable' then p_expense_category_id else null end,p_expense_type,p_calculation_method,p_calculation_basis,p_rate,nullif(btrim(coalesce(p_recipient_name,'')),''),nullif(btrim(coalesce(p_description,'')),''),coalesce(p_is_active,true),p_actor_user_id,p_actor_user_id)
    returning * into v_row;
    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data)
    values(p_actor_user_id,'sales_expense_master.created','sales_expense_master',v_row.id::text,jsonb_build_object('code',v_row.code,'name',v_row.name,'expense_type',v_row.expense_type,'calculation_method',v_row.calculation_method,'calculation_basis',v_row.calculation_basis,'rate',v_row.rate,'is_active',v_row.is_active));
  else
    select * into v_row from public.sales_expense_masters where id=p_master_id for update;
    if not found then raise exception 'Master biaya tidak ditemukan'; end if;
    if exists(select 1 from public.sales_order_expense_items where sales_expense_master_id=p_master_id) and
      (v_row.expense_type<>p_expense_type or v_row.calculation_method<>p_calculation_method or v_row.calculation_basis<>p_calculation_basis) then
      raise exception 'Jenis dan metode tidak dapat diubah karena master sudah digunakan. Nonaktifkan dan buat master baru.';
    end if;
    update public.sales_expense_masters set name=btrim(p_name),expense_category_id=case when p_expense_type='company_payable' then p_expense_category_id else null end,expense_type=p_expense_type,calculation_method=p_calculation_method,calculation_basis=p_calculation_basis,rate=p_rate,recipient_name=nullif(btrim(coalesce(p_recipient_name,'')),''),description=nullif(btrim(coalesce(p_description,'')),''),is_active=p_is_active,updated_at=now(),updated_by=p_actor_user_id where id=p_master_id returning * into v_row;
    insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
    values(p_actor_user_id,'sales_expense_master.updated','sales_expense_master',v_row.id::text,jsonb_build_object('name',v_row.name,'rate',v_row.rate),jsonb_build_object('code',v_row.code,'name',v_row.name,'expense_type',v_row.expense_type,'calculation_method',v_row.calculation_method,'calculation_basis',v_row.calculation_basis,'rate',v_row.rate,'is_active',v_row.is_active));
  end if;
  return v_row.id;
end; $function$;

REVOKE ALL ON FUNCTION public.save_sales_expense_master_with_audit(uuid,uuid,text,uuid,text,text,text,numeric,text,text,boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.save_sales_expense_master_with_audit(p_master_id uuid, p_actor_user_id uuid, p_name text, p_expense_category_id uuid, p_expense_type text, p_calculation_method text, p_calculation_basis text, p_rate numeric, p_recipient_name text, p_description text, p_is_active boolean, p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_row public.sales_expense_masters%rowtype;
begin
  if p_tenant_id is null or p_actor_user_id is null then raise exception 'Tenant dan pengguna wajib tersedia'; end if;
  if length(btrim(coalesce(p_name,''))) not between 2 and 120 then raise exception 'Nama biaya wajib 2-120 karakter'; end if;
  if p_expense_type not in ('company_payable','transaction_deduction') then raise exception 'Jenis biaya tidak valid'; end if;
  if p_calculation_method not in ('percentage','per_kg','per_grade_point','per_kg_grade','per_transaction','fixed') or p_rate is null or p_rate <= 0 then raise exception 'Metode atau tarif tidak valid'; end if;
  if (p_calculation_method='percentage' and p_calculation_basis not in ('final_amount','purchase_cost'))
    or (p_calculation_method='per_kg' and p_calculation_basis <> 'received_weight_kg')
    or (p_calculation_method='per_grade_point' and p_calculation_basis <> 'final_grade_value')
    or (p_calculation_method='per_kg_grade' and p_calculation_basis <> 'received_weight_x_grade')
    or (p_calculation_method='per_transaction' and p_calculation_basis <> 'per_transaction')
    or (p_calculation_method='fixed' and p_calculation_basis <> 'fixed') then raise exception 'Dasar perhitungan tidak sesuai metode'; end if;
  if not exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id where m.user_id=p_actor_user_id and m.tenant_id=p_tenant_id and m.is_active=true and t.status='active') then raise exception 'Actor bukan anggota tenant aktif'; end if;
  if p_expense_type='company_payable' and not exists(select 1 from public.expense_categories where id=p_expense_category_id and tenant_id=p_tenant_id and is_active) then raise exception 'Kategori Expenses wajib aktif'; end if;

  if p_master_id is null then
    insert into public.sales_expense_masters(name,expense_category_id,expense_type,calculation_method,calculation_basis,rate,recipient_name,description,is_active,tenant_id,created_by,updated_by)
    values(btrim(p_name),case when p_expense_type='company_payable' then p_expense_category_id else null end,p_expense_type,p_calculation_method,p_calculation_basis,p_rate,nullif(btrim(coalesce(p_recipient_name,'')),''),nullif(btrim(coalesce(p_description,'')),''),coalesce(p_is_active,true),p_tenant_id,p_actor_user_id,p_actor_user_id)
    returning * into v_row;
    insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,after_data)
    values(p_tenant_id,p_actor_user_id,'sales_expense_master.created','sales_expense_master',v_row.id::text,jsonb_build_object('code',v_row.code,'name',v_row.name,'expense_type',v_row.expense_type,'calculation_method',v_row.calculation_method,'calculation_basis',v_row.calculation_basis,'rate',v_row.rate,'is_active',v_row.is_active));
  else
    select * into v_row from public.sales_expense_masters where id=p_master_id and tenant_id=p_tenant_id for update;
    if not found then raise exception 'Master biaya tidak ditemukan'; end if;
    if exists(select 1 from public.sales_order_expense_items where sales_expense_master_id=p_master_id and tenant_id=p_tenant_id)
      and (v_row.expense_type<>p_expense_type or v_row.calculation_method<>p_calculation_method or v_row.calculation_basis<>p_calculation_basis) then
      raise exception 'Jenis dan metode tidak dapat diubah karena master sudah digunakan. Nonaktifkan dan buat master baru.';
    end if;
    update public.sales_expense_masters set name=btrim(p_name),expense_category_id=case when p_expense_type='company_payable' then p_expense_category_id else null end,expense_type=p_expense_type,calculation_method=p_calculation_method,calculation_basis=p_calculation_basis,rate=p_rate,recipient_name=nullif(btrim(coalesce(p_recipient_name,'')),''),description=nullif(btrim(coalesce(p_description,'')),''),is_active=p_is_active,updated_at=now(),updated_by=p_actor_user_id where id=p_master_id and tenant_id=p_tenant_id returning * into v_row;
    insert into public.audit_logs(tenant_id,actor_user_id,action,entity_type,entity_id,before_data,after_data)
    values(p_tenant_id,p_actor_user_id,'sales_expense_master.updated','sales_expense_master',v_row.id::text,jsonb_build_object('name',v_row.name,'rate',v_row.rate),jsonb_build_object('code',v_row.code,'name',v_row.name,'expense_type',v_row.expense_type,'calculation_method',v_row.calculation_method,'calculation_basis',v_row.calculation_basis,'rate',v_row.rate,'is_active',v_row.is_active));
  end if;
  return v_row.id;
end;
$function$;

REVOKE ALL ON FUNCTION public.save_sales_expense_master_with_audit(uuid,uuid,text,uuid,text,text,text,numeric,text,text,boolean,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.save_sales_expense_master_with_audit(uuid,uuid,text,uuid,text,text,text,numeric,text,text,boolean,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.save_tenant_user_access_profile_with_audit(p_actor_user_id uuid, p_tenant_id uuid, p_target_user_id uuid, p_roles text[], p_is_active boolean, p_scopes jsonb, p_permissions jsonb, p_project_ids text[], p_warehouse_ids text[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_dimension text; v_permission_key text; v_effect text; v_before jsonb; v_after jsonb;
begin
  if p_actor_user_id is null or p_tenant_id is null or p_target_user_id is null then raise exception 'Actor, tenant, and target are required'; end if;
  if not exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id
    where m.user_id=p_actor_user_id and m.tenant_id=p_tenant_id and m.is_active=true and m.tenant_role='superadmin' and t.status='active')
    then raise exception 'Actor is not an active Superadmin of this tenant'; end if;
  if not exists(select 1 from public.tenant_memberships m where m.user_id=p_target_user_id and m.tenant_id=p_tenant_id)
    then raise exception 'Target user is not a member of this tenant'; end if;
  if p_roles is null or not (p_roles <@ array['Procurement','Sales','Cashier','Finance','Warehouse','Management']::text[])
    then raise exception 'Invalid operational roles'; end if;
  if p_scopes is null or jsonb_typeof(p_scopes)<>'object' or p_permissions is null or jsonb_typeof(p_permissions)<>'object'
    then raise exception 'Invalid access payload'; end if;
  foreach v_dimension in array array['project','department','warehouse'] loop
    if coalesce(p_scopes->>v_dimension,'') not in ('none','all','selected') then raise exception 'Invalid scope mode for %',v_dimension; end if;
  end loop;
  if p_scopes->>'department'='selected' then raise exception 'Department selected scope is not supported'; end if;
  if p_scopes->>'project'='selected' then
    if coalesce(cardinality(p_project_ids),0)=0 then raise exception 'At least one Project is required'; end if;
    if exists(select 1 from unnest(p_project_ids) x where not exists(select 1 from public.projects p where p.id::text=x and p.tenant_id=p_tenant_id))
      then raise exception 'Project scope contains a resource from another tenant'; end if;
  elsif coalesce(cardinality(p_project_ids),0)>0 then raise exception 'Project IDs supplied without selected scope'; end if;
  if p_scopes->>'warehouse'='selected' then
    if coalesce(cardinality(p_warehouse_ids),0)=0 then raise exception 'At least one Warehouse is required'; end if;
    if exists(select 1 from unnest(p_warehouse_ids) x where not exists(select 1 from public.warehouses w where w.id::text=x and w.tenant_id=p_tenant_id))
      then raise exception 'Warehouse scope contains a resource from another tenant'; end if;

    -- A selected Warehouse must remain within the user's Project scope.
    if p_scopes->>'project'='none' then
      raise exception 'Warehouse scope cannot be selected when Project scope is none';
    elsif p_scopes->>'project'='selected' then
      if exists (
        select 1
        from unnest(p_warehouse_ids) as selected(warehouse_id)
        where not exists (
          select 1
          from public.warehouse_projects wp
          join public.projects p on p.id=wp.project_id and p.tenant_id=p_tenant_id
          where wp.tenant_id=p_tenant_id
            and wp.warehouse_id::text=selected.warehouse_id
            and wp.project_id::text=any(p_project_ids)
        )
      ) then
        raise exception 'Each selected Warehouse must be assigned to at least one selected Project';
      end if;
    elsif p_scopes->>'project'='all' then
      if exists (
        select 1
        from unnest(p_warehouse_ids) as selected(warehouse_id)
        where not exists (
          select 1
          from public.warehouse_projects wp
          join public.projects p on p.id=wp.project_id and p.tenant_id=p_tenant_id
          where wp.tenant_id=p_tenant_id
            and wp.warehouse_id::text=selected.warehouse_id
        )
      ) then
        raise exception 'Each selected Warehouse must have a Project assignment in this tenant';
      end if;
    end if;
  elsif coalesce(cardinality(p_warehouse_ids),0)>0 then
    raise exception 'Warehouse IDs supplied without selected scope'; end if;
  foreach v_permission_key in array array['transaction.post_recognition','fund_utilization.post_recognition','payment.post','payment.allocate','ap.view','ap.create','ap.update','ap.submit','supplier.view','supplier.create','supplier.update','supplier.archive','cash_bank.view','cashier_funds.view','expenses.view'] loop
    v_effect:=p_permissions->>v_permission_key;
    if coalesce(v_effect,'') not in ('unset','allow','deny') then raise exception 'Invalid permission effect for %',v_permission_key; end if;
  end loop;
  select jsonb_build_object(
    'roles',(select roles from public.tenant_user_access_profiles where tenant_id=p_tenant_id and user_id=p_target_user_id),
    'is_active',(select is_active from public.tenant_user_access_profiles where tenant_id=p_tenant_id and user_id=p_target_user_id),
    'scopes',coalesce((select jsonb_object_agg(dimension,jsonb_build_object('scope_mode',scope_mode,'resource_ids',to_jsonb(resource_ids))) from public.tenant_user_work_scopes where tenant_id=p_tenant_id and user_id=p_target_user_id),'{}'::jsonb),
    'permissions',coalesce((select jsonb_object_agg(permission_key,effect) from public.tenant_user_permission_overrides where tenant_id=p_tenant_id and user_id=p_target_user_id),'{}'::jsonb)
  ) into v_before;
  insert into public.tenant_user_access_profiles(tenant_id,user_id,roles,is_active,created_by,updated_by)
  values(p_tenant_id,p_target_user_id,p_roles,p_is_active,p_actor_user_id,p_actor_user_id)
  on conflict(tenant_id,user_id) do update set roles=excluded.roles,is_active=excluded.is_active,updated_at=now(),updated_by=p_actor_user_id;
  foreach v_dimension in array array['project','department','warehouse'] loop
    if p_scopes->>v_dimension='none' then
      delete from public.tenant_user_work_scopes where tenant_id=p_tenant_id and user_id=p_target_user_id and dimension=v_dimension;
    else
      insert into public.tenant_user_work_scopes(tenant_id,user_id,dimension,scope_mode,resource_ids,created_by,updated_by)
      values(p_tenant_id,p_target_user_id,v_dimension,p_scopes->>v_dimension,
        case when v_dimension='project' and p_scopes->>v_dimension='selected' then p_project_ids
             when v_dimension='warehouse' and p_scopes->>v_dimension='selected' then p_warehouse_ids else '{}'::text[] end,
        p_actor_user_id,p_actor_user_id)
      on conflict(tenant_id,user_id,dimension) do update set scope_mode=excluded.scope_mode,resource_ids=excluded.resource_ids,updated_at=now(),updated_by=p_actor_user_id;
    end if;
  end loop;
  foreach v_permission_key in array array['transaction.post_recognition','fund_utilization.post_recognition','payment.post','payment.allocate','ap.view','ap.create','ap.update','ap.submit','supplier.view','supplier.create','supplier.update','supplier.archive','cash_bank.view','cashier_funds.view','expenses.view'] loop
    v_effect:=p_permissions->>v_permission_key;
    if v_effect='unset' then
      delete from public.tenant_user_permission_overrides where tenant_id=p_tenant_id and user_id=p_target_user_id and permission_key=v_permission_key;
    else
      insert into public.tenant_user_permission_overrides(tenant_id,user_id,permission_key,effect,created_by,updated_by)
      values(p_tenant_id,p_target_user_id,v_permission_key,v_effect,p_actor_user_id,p_actor_user_id)
      on conflict(tenant_id,user_id,permission_key) do update set effect=excluded.effect,updated_at=now(),updated_by=p_actor_user_id;
    end if;
  end loop;
  select jsonb_build_object(
    'roles',(select roles from public.tenant_user_access_profiles where tenant_id=p_tenant_id and user_id=p_target_user_id),
    'is_active',(select is_active from public.tenant_user_access_profiles where tenant_id=p_tenant_id and user_id=p_target_user_id),
    'scopes',coalesce((select jsonb_object_agg(dimension,jsonb_build_object('scope_mode',scope_mode,'resource_ids',to_jsonb(resource_ids))) from public.tenant_user_work_scopes where tenant_id=p_tenant_id and user_id=p_target_user_id),'{}'::jsonb),
    'permissions',coalesce((select jsonb_object_agg(permission_key,effect) from public.tenant_user_permission_overrides where tenant_id=p_tenant_id and user_id=p_target_user_id),'{}'::jsonb)
  ) into v_after;
  insert into public.audit_logs(tenant_id,actor_user_id,target_user_id,action,entity_type,entity_id,before_data,after_data)
  values(p_tenant_id,p_actor_user_id,p_target_user_id,'user.access_updated','user_access',p_target_user_id::text,v_before,v_after);
end; $function$;

REVOKE ALL ON FUNCTION public.save_tenant_user_access_profile_with_audit(uuid,uuid,uuid,text[],boolean,jsonb,jsonb,text[],text[]) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.save_tenant_user_access_profile_with_audit(uuid,uuid,uuid,text[],boolean,jsonb,jsonb,text[],text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.save_user_access_profile_with_audit(p_actor_user_id uuid, p_target_user_id uuid, p_roles text[], p_is_active boolean, p_scopes jsonb, p_permissions jsonb, p_project_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_before jsonb; v_after jsonb; v_dimension text; v_scope_mode text; v_permission_key text; v_effect text;
begin
 if p_actor_user_id is null or p_target_user_id is null then raise exception 'Actor and target user are required.'; end if;
 if p_roles is null or p_is_active is null or p_scopes is null or p_permissions is null or p_project_ids is null then raise exception 'All access settings are required.'; end if;
 if exists(select 1 from unnest(p_roles) r where r <> all(array['Procurement','Sales','Cashier','Finance','Warehouse','Management']::text[])) then raise exception 'Invalid operational role.'; end if;
 if jsonb_typeof(p_scopes)<>'object' or jsonb_typeof(p_permissions)<>'object' then raise exception 'Invalid access settings format.'; end if;
 v_scope_mode:=p_scopes->>'project';
 if v_scope_mode not in ('none','all','selected') then raise exception 'Invalid Project scope mode.'; end if;
 if v_scope_mode='selected' then
  if cardinality(p_project_ids)=0 then raise exception 'Select at least one active Project.'; end if;
  if exists(select 1 from unnest(p_project_ids) as selected(project_id) left join public.projects p on p.id=selected.project_id where p.id is null or p.is_active=false) then raise exception 'Selected Project is unavailable or inactive.'; end if;
 elsif cardinality(p_project_ids)>0 then raise exception 'Project IDs supplied for a non-selected scope.'; end if;
 foreach v_dimension in array array['department','warehouse'] loop
  v_scope_mode:=p_scopes->>v_dimension;
  if v_scope_mode not in ('none','all') then raise exception 'Unsupported scope mode for %.',v_dimension; end if;
 end loop;
 foreach v_permission_key in array array['transaction.post_recognition','fund_utilization.post_recognition','payment.post','payment.allocate','supplier.view','supplier.create','supplier.update','supplier.archive'] loop
  v_effect:=p_permissions->>v_permission_key;
  if coalesce(v_effect,'') not in ('unset','allow','deny') then raise exception 'Invalid permission effect for %.',v_permission_key; end if;
 end loop;
 select jsonb_build_object('roles',(select roles from public.user_access_profiles where user_id=p_target_user_id),'is_active',(select is_active from public.user_access_profiles where user_id=p_target_user_id),
 'scopes',coalesce((select jsonb_object_agg(dimension,jsonb_build_object('scope_mode',scope_mode,'resource_ids',to_jsonb(resource_ids))) from public.user_work_scopes where user_id=p_target_user_id),'{}'::jsonb),
 'permissions',coalesce((select jsonb_object_agg(permission_key,effect) from public.user_permission_overrides where user_id=p_target_user_id),'{}'::jsonb)) into v_before;
 insert into public.user_access_profiles(user_id,roles,is_active,created_by,updated_by) values(p_target_user_id,p_roles,p_is_active,p_actor_user_id,p_actor_user_id)
 on conflict(user_id) do update set roles=excluded.roles,is_active=excluded.is_active,updated_at=now(),updated_by=p_actor_user_id;
 foreach v_dimension in array array['project','department','warehouse'] loop
  v_scope_mode:=p_scopes->>v_dimension;
  if v_scope_mode='none' then delete from public.user_work_scopes where user_id=p_target_user_id and dimension=v_dimension;
  elsif v_dimension='project' and v_scope_mode='selected' then
   insert into public.user_work_scopes(user_id,dimension,scope_mode,resource_ids,created_by,updated_by)
   values(p_target_user_id,'project','selected',array(select selected.project_id::text from unnest(p_project_ids) as selected(project_id)),p_actor_user_id,p_actor_user_id)
   on conflict(user_id,dimension) do update set scope_mode='selected',resource_ids=excluded.resource_ids,updated_at=now(),updated_by=p_actor_user_id;
  else
   insert into public.user_work_scopes(user_id,dimension,scope_mode,resource_ids,created_by,updated_by)
   values(p_target_user_id,v_dimension,'all','{}'::text[],p_actor_user_id,p_actor_user_id)
   on conflict(user_id,dimension) do update set scope_mode='all',resource_ids='{}'::text[],updated_at=now(),updated_by=p_actor_user_id;
  end if;
 end loop;
 foreach v_permission_key in array array['transaction.post_recognition','fund_utilization.post_recognition','payment.post','payment.allocate','supplier.view','supplier.create','supplier.update','supplier.archive'] loop
  v_effect:=p_permissions->>v_permission_key;
  if v_effect='unset' then delete from public.user_permission_overrides where user_id=p_target_user_id and permission_key=v_permission_key;
  else insert into public.user_permission_overrides(user_id,permission_key,effect,created_by,updated_by) values(p_target_user_id,v_permission_key,v_effect,p_actor_user_id,p_actor_user_id)
   on conflict(user_id,permission_key) do update set effect=excluded.effect,updated_at=now(),updated_by=p_actor_user_id;
  end if;
 end loop;
 select jsonb_build_object('roles',(select roles from public.user_access_profiles where user_id=p_target_user_id),'is_active',(select is_active from public.user_access_profiles where user_id=p_target_user_id),
 'scopes',coalesce((select jsonb_object_agg(dimension,jsonb_build_object('scope_mode',scope_mode,'resource_ids',to_jsonb(resource_ids))) from public.user_work_scopes where user_id=p_target_user_id),'{}'::jsonb),
 'permissions',coalesce((select jsonb_object_agg(permission_key,effect) from public.user_permission_overrides where user_id=p_target_user_id),'{}'::jsonb)) into v_after;
 insert into public.audit_logs(actor_user_id,target_user_id,action,entity_type,entity_id,before_data,after_data) values(p_actor_user_id,p_target_user_id,'user.access_updated','user_access',p_target_user_id::text,v_before,v_after);
end; $function$;

REVOKE ALL ON FUNCTION public.save_user_access_profile_with_audit(uuid,uuid,text[],boolean,jsonb,jsonb,uuid[]) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.save_user_access_profile_with_audit(uuid,uuid,text[],boolean,jsonb,jsonb,uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.set_finance_opening_balance_with_audit(p_tenant_id uuid, p_actor_user_id uuid, p_opening_date date, p_amount numeric, p_notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
            and ap.roles @> ARRAY['Finance']::text[]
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
$function$;

REVOKE ALL ON FUNCTION public.set_finance_opening_balance_with_audit(uuid,uuid,date,numeric,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.set_finance_opening_balance_with_audit(uuid,uuid,date,numeric,text) TO service_role;

CREATE OR REPLACE FUNCTION public.set_inventory_lot_problem_status_with_audit(p_lot_id uuid, p_actor_user_id uuid, p_is_problematic boolean, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_lot public.inventory_lots%rowtype;
  v_action text;
  v_reason text;
begin
  v_reason := left(btrim(coalesce(p_reason, '')), 1000);
  if p_actor_user_id is null or p_lot_id is null or p_is_problematic is null then
    raise exception 'Invalid lot status request';
  end if;
  if length(v_reason) < 3 then
    raise exception 'Reason is required';
  end if;

  select * into v_lot
  from public.inventory_lots
  where id = p_lot_id
  for update;

  if not found then
    raise exception 'Lot not found';
  end if;
  if v_lot.is_problematic = p_is_problematic then
    raise exception 'Lot status is already set';
  end if;
  if not exists (
    select 1
    from public.purchase_payment_requests p
    where p.receipt_id = v_lot.source_receipt_id
      and p.tenant_id = v_lot.tenant_id
      and p.status = 'Lunas'
  ) then
    raise exception 'Only fully paid Lots can change problem status';
  end if;

  update public.inventory_lots
  set is_problematic = p_is_problematic,
      problematic_reason = case when p_is_problematic then v_reason else null end,
      problematic_at = case when p_is_problematic then now() else null end,
      problematic_by = case when p_is_problematic then p_actor_user_id else null end
  where id = p_lot_id;

  v_action := case when p_is_problematic then 'lot.marked_problematic' else 'lot.restored_normal' end;
  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data, tenant_id
  ) values (
    p_actor_user_id,
    v_action,
    'inventory_lot',
    p_lot_id::text,
    jsonb_build_object('is_problematic', v_lot.is_problematic, 'problematic_reason', v_lot.problematic_reason),
    jsonb_build_object('is_problematic', p_is_problematic, 'reason', v_reason),
    v_lot.tenant_id
  );

  return p_lot_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.set_inventory_lot_problem_status_with_audit(uuid,uuid,boolean,text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.set_inventory_lot_problem_status_with_audit(uuid,uuid,boolean,text) TO service_role;

CREATE OR REPLACE FUNCTION public.set_purchase_return_supplier_credit_decision_with_audit(p_credit_id uuid, p_decision text, p_actor_user_id uuid, p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_credit public.purchase_return_supplier_credits%rowtype;
begin
 if p_decision not in ('replacement','refund') then raise exception 'Pilih Penggantian Barang atau Pengembalian Uang'; end if;
 select * into v_credit from public.purchase_return_supplier_credits where id=p_credit_id and tenant_id=p_tenant_id for update;
 if not found then raise exception 'Kredit Return tidak ditemukan'; end if;
 if not exists(select 1 from public.purchase_returns r where r.id=v_credit.purchase_return_id and r.tenant_id=p_tenant_id and r.status='Posted') then raise exception 'Kredit hanya dapat diputuskan untuk Return Posted'; end if;
 if v_credit.remaining_amount<v_credit.credit_amount
   or exists(select 1 from public.purchase_receipt_credit_allocations a where a.supplier_credit_id=v_credit.id and a.is_reversed=false) then
   raise exception 'Kredit yang sudah digunakan tidak dapat diubah keputusannya';
 end if;
 update public.purchase_return_supplier_credits
 set decision=p_decision,status=case when p_decision='replacement' then 'available' else 'refund_pending' end,
     decided_at=now(),decided_by=p_actor_user_id
 where id=v_credit.id;
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data,tenant_id)
 values(p_actor_user_id,'purchase_return.credit_decision_set','purchase_return',v_credit.purchase_return_id::text,
   jsonb_build_object('credit_id',v_credit.id,'decision',v_credit.decision,'status',v_credit.status),
   jsonb_build_object('credit_id',v_credit.id,'decision',p_decision,
     'status',case when p_decision='replacement' then 'available' else 'refund_pending' end,
     'credit_amount',v_credit.credit_amount),p_tenant_id);
 return v_credit.id;
end; $function$;

REVOKE ALL ON FUNCTION public.set_purchase_return_supplier_credit_decision_with_audit(uuid,text,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.set_purchase_return_supplier_credit_decision_with_audit(uuid,text,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_expense_with_audit(p_expense_id uuid, p_actor_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_row public.expenses%rowtype;
begin
  select * into v_row
  from public.expenses
  where id = p_expense_id and ap_version = 1
  for update;
  if not found or v_row.status <> 'Draft' then
    raise exception 'Expense is not an editable draft';
  end if;
  if v_row.project_id is null then raise exception 'Project required'; end if;

  update public.expenses
  set status = 'Menunggu Pembayaran', submitted_at = now(),
      submitted_by = p_actor_user_id, updated_at = now(), updated_by = p_actor_user_id
  where id = p_expense_id and ap_version = 1;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, before_data, after_data)
  values (
    p_actor_user_id, 'expense.submitted', 'expense', p_expense_id::text,
    jsonb_build_object('code', v_row.code, 'status', 'Draft'),
    jsonb_build_object(
      'code', v_row.code, 'status', 'Menunggu Pembayaran',
      'project_id', v_row.project_id, 'amount', v_row.amount
    )
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.submit_expense_with_audit(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.submit_expense_with_audit(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.update_expense_category_with_audit(p_category_id uuid, p_actor_user_id uuid, p_name text, p_description text, p_is_active boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_before public.expense_categories%rowtype; v_after public.expense_categories%rowtype;
begin
 select * into v_before from public.expense_categories where id=p_category_id for update;
 if not found then raise exception 'Expense category not found'; end if;
 update public.expense_categories set name=btrim(p_name),description=nullif(btrim(coalesce(p_description,'')),''),
 is_active=p_is_active,updated_at=now(),updated_by=p_actor_user_id where id=p_category_id returning * into v_after;
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
 values(p_actor_user_id,'expense_category.updated','expense_category',v_after.id::text,
 jsonb_build_object('code',v_before.code,'name',v_before.name,'description',v_before.description,'is_active',v_before.is_active),
 jsonb_build_object('code',v_after.code,'name',v_after.name,'description',v_after.description,'is_active',v_after.is_active));
end; $function$;

REVOKE ALL ON FUNCTION public.update_expense_category_with_audit(uuid,uuid,text,text,boolean) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_expense_category_with_audit(uuid,uuid,text,text,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.update_expense_draft_with_audit(p_expense_id uuid, p_actor_user_id uuid, p_expense_date date, p_project_id uuid, p_expense_category_id uuid, p_description text, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_before public.expenses%rowtype;
  v_category_name text;
  v_project_code text;
begin
  select * into v_before
  from public.expenses
  where id = p_expense_id and ap_version = 1
  for update;
  if not found or v_before.status <> 'Draft' then
    raise exception 'Only draft expenses can be edited';
  end if;
  if p_description is null or length(btrim(p_description)) = 0
     or p_amount is null or p_amount <= 0 then
    raise exception 'Invalid expense data';
  end if;
  select name into v_category_name
  from public.expense_categories
  where id = p_expense_category_id and is_active = true;
  if not found then raise exception 'Expense category unavailable'; end if;
  select code into v_project_code
  from public.projects
  where id = p_project_id and is_active = true;
  if not found then raise exception 'Project unavailable'; end if;

  update public.expenses
  set expense_date = p_expense_date, project_id = p_project_id,
      expense_category_id = p_expense_category_id, description = btrim(p_description),
      amount = p_amount, updated_at = now(), updated_by = p_actor_user_id
  where id = p_expense_id and ap_version = 1;

  insert into public.audit_logs(actor_user_id, action, entity_type, entity_id, before_data, after_data)
  values (
    p_actor_user_id, 'expense.updated', 'expense', p_expense_id::text,
    jsonb_build_object(
      'code', v_before.code, 'project_id', v_before.project_id,
      'category_id', v_before.expense_category_id,
      'description', v_before.description, 'amount', v_before.amount
    ),
    jsonb_build_object(
      'code', v_before.code, 'project_id', p_project_id, 'project_code', v_project_code,
      'category', v_category_name, 'description', btrim(p_description), 'amount', p_amount
    )
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.update_expense_draft_with_audit(uuid,uuid,date,uuid,uuid,text,numeric) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_expense_draft_with_audit(uuid,uuid,date,uuid,uuid,text,numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.update_project_with_audit(p_project_id uuid, p_actor_user_id uuid, p_name text, p_location text, p_description text, p_is_active boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_before public.projects%rowtype; v_after public.projects%rowtype;
begin
 select * into v_before from public.projects where id=p_project_id for update;
 if not found then raise exception 'Project not found'; end if;
 update public.projects set name=btrim(p_name),location=nullif(btrim(coalesce(p_location,'')),''),description=nullif(btrim(coalesce(p_description,'')),''),is_active=p_is_active,updated_at=now(),updated_by=p_actor_user_id
 where id=p_project_id returning * into v_after;
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
 values(p_actor_user_id,'project.updated','project',v_after.id::text,
 jsonb_build_object('code',v_before.code,'name',v_before.name,'location',v_before.location,'description',v_before.description,'is_active',v_before.is_active),
 jsonb_build_object('code',v_after.code,'name',v_after.name,'location',v_after.location,'description',v_after.description,'is_active',v_after.is_active));
end; $function$;

REVOKE ALL ON FUNCTION public.update_project_with_audit(uuid,uuid,text,text,text,boolean) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_project_with_audit(uuid,uuid,text,text,text,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.update_purchase_category_with_audit(p_category_id uuid, p_actor_user_id uuid, p_name text, p_description text, p_is_active boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_before public.purchase_categories%rowtype;
  v_after public.purchase_categories%rowtype;
begin
  select * into v_before
  from public.purchase_categories
  where id = p_category_id
  for update;

  if not found then
    raise exception 'Purchase category not found';
  end if;

  update public.purchase_categories
  set
    name = btrim(p_name),
    description = nullif(btrim(coalesce(p_description, '')), ''),
    is_active = p_is_active,
    updated_at = now(),
    updated_by = p_actor_user_id
  where id = p_category_id
  returning * into v_after;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data
  ) values (
    p_actor_user_id,
    'purchase_category.updated',
    'purchase_category',
    v_after.id::text,
    jsonb_build_object(
      'code', v_before.code,
      'name', v_before.name,
      'description', v_before.description,
      'is_active', v_before.is_active
    ),
    jsonb_build_object(
      'code', v_after.code,
      'name', v_after.name,
      'description', v_after.description,
      'is_active', v_after.is_active
    )
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.update_purchase_category_with_audit(uuid,uuid,text,text,boolean) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_purchase_category_with_audit(uuid,uuid,text,text,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.update_uom_with_audit(p_uom_id uuid, p_actor_user_id uuid, p_name text, p_symbol text, p_description text, p_is_active boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_before public.units_of_measure%rowtype; v_after public.units_of_measure%rowtype;
begin
 select * into v_before from public.units_of_measure where id=p_uom_id for update;
 if not found then raise exception 'UOM not found'; end if;
 update public.units_of_measure set name=btrim(p_name),symbol=btrim(p_symbol),
 description=nullif(btrim(coalesce(p_description,'')),''),is_active=p_is_active,updated_at=now(),updated_by=p_actor_user_id
 where id=p_uom_id returning * into v_after;
 insert into public.audit_logs(actor_user_id,action,entity_type,entity_id,before_data,after_data)
 values(p_actor_user_id,'uom.updated','uom',v_after.id::text,
 jsonb_build_object('code',v_before.code,'name',v_before.name,'symbol',v_before.symbol,'description',v_before.description,'is_active',v_before.is_active),
 jsonb_build_object('code',v_after.code,'name',v_after.name,'symbol',v_after.symbol,'description',v_after.description,'is_active',v_after.is_active));
end; $function$;

REVOKE ALL ON FUNCTION public.update_uom_with_audit(uuid,uuid,text,text,text,boolean) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_uom_with_audit(uuid,uuid,text,text,text,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.update_warehouse_with_audit(p_warehouse_id uuid, p_actor_user_id uuid, p_name text, p_location text, p_description text, p_is_active boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_before public.warehouses%rowtype;
  v_after public.warehouses%rowtype;
begin
  select * into v_before from public.warehouses where id = p_warehouse_id for update;
  if not found then raise exception 'Warehouse not found'; end if;

  update public.warehouses
  set name = btrim(p_name),
      location = nullif(btrim(coalesce(p_location, '')), ''),
      description = nullif(btrim(coalesce(p_description, '')), ''),
      is_active = p_is_active,
      updated_at = now(),
      updated_by = p_actor_user_id
  where id = p_warehouse_id
  returning * into v_after;

  insert into public.audit_logs (
    actor_user_id, action, entity_type, entity_id, before_data, after_data
  ) values (
    p_actor_user_id, 'warehouse.updated', 'warehouse', v_after.id::text,
    jsonb_build_object('code', v_before.code, 'name', v_before.name,
      'location', v_before.location, 'description', v_before.description,
      'is_active', v_before.is_active),
    jsonb_build_object('code', v_after.code, 'name', v_after.name,
      'location', v_after.location, 'description', v_after.description,
      'is_active', v_after.is_active)
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.update_warehouse_with_audit(uuid,uuid,text,text,text,boolean) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.update_warehouse_with_audit(uuid,uuid,text,text,text,boolean) TO service_role;
