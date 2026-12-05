-- Supplier primary bank account: optional master data, tenant-scoped and audited.
-- Payment transactions will take immutable snapshots in a separate payment-stage migration.
begin;

alter table public.suppliers
  add column if not exists bank_name text,
  add column if not exists bank_account_number text,
  add column if not exists bank_account_name text,
  add column if not exists bank_branch text;

alter table public.suppliers
  drop constraint if exists suppliers_bank_details_complete_check,
  add constraint suppliers_bank_details_complete_check check (
    (
      nullif(btrim(coalesce(bank_name, '')), '') is null
      and nullif(btrim(coalesce(bank_account_number, '')), '') is null
      and nullif(btrim(coalesce(bank_account_name, '')), '') is null
    )
    or
    (
      nullif(btrim(coalesce(bank_name, '')), '') is not null
      and nullif(btrim(coalesce(bank_account_number, '')), '') is not null
      and nullif(btrim(coalesce(bank_account_name, '')), '') is not null
    )
  ),
  add constraint suppliers_bank_details_length_check check (
    length(coalesce(bank_name, '')) <= 100
    and length(coalesce(bank_account_number, '')) <= 64
    and length(coalesce(bank_account_name, '')) <= 160
    and length(coalesce(bank_branch, '')) <= 120
  );

create or replace function public.create_supplier_with_audit(
  p_actor_user_id uuid,
  p_name text,
  p_contact_person text,
  p_phone text,
  p_email text,
  p_address text,
  p_notes text,
  p_bank_name text,
  p_bank_account_number text,
  p_bank_account_name text,
  p_bank_branch text,
  p_tenant_id uuid
) returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_supplier public.suppliers%rowtype;
  v_bank_name text := nullif(btrim(coalesce(p_bank_name, '')), '');
  v_bank_number text := nullif(btrim(coalesce(p_bank_account_number, '')), '');
  v_bank_owner text := nullif(btrim(coalesce(p_bank_account_name, '')), '');
begin
  if p_tenant_id is null or p_actor_user_id is null then
    raise exception 'Supplier tenant and actor are required';
  end if;
  if nullif(btrim(coalesce(p_name, '')), '') is null then
    raise exception 'Supplier name is required';
  end if;
  if num_nonnulls(v_bank_name, v_bank_number, v_bank_owner) not in (0, 3) then
    raise exception 'Bank name, account number, and account holder must be supplied together';
  end if;

  insert into public.suppliers (
    tenant_id, name, contact_person, phone, email, address, notes,
    bank_name, bank_account_number, bank_account_name, bank_branch,
    created_by, updated_by
  ) values (
    p_tenant_id, btrim(p_name),
    nullif(btrim(coalesce(p_contact_person, '')), ''),
    nullif(btrim(coalesce(p_phone, '')), ''),
    nullif(lower(btrim(coalesce(p_email, ''))), ''),
    nullif(btrim(coalesce(p_address, '')), ''),
    nullif(btrim(coalesce(p_notes, '')), ''),
    v_bank_name, v_bank_number, v_bank_owner,
    nullif(btrim(coalesce(p_bank_branch, '')), ''),
    p_actor_user_id, p_actor_user_id
  )
  returning * into v_supplier;

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'supplier.created', 'supplier', v_supplier.id::text,
    jsonb_build_object(
      'code', v_supplier.code, 'name', v_supplier.name,
      'contact_person', v_supplier.contact_person, 'phone', v_supplier.phone,
      'email', v_supplier.email, 'address', v_supplier.address, 'notes', v_supplier.notes,
      'bank_name', v_supplier.bank_name,
      'bank_account_number', v_supplier.bank_account_number,
      'bank_account_name', v_supplier.bank_account_name,
      'bank_branch', v_supplier.bank_branch,
      'is_active', v_supplier.is_active
    )
  );
  return v_supplier.id;
end;
$$;

drop function if exists public.create_supplier_with_audit(uuid, text, text, text, text, text, text);
drop function if exists public.create_supplier_with_audit(uuid, text, text, text, text, text, text, uuid);
revoke all on function public.create_supplier_with_audit(uuid, text, text, text, text, text, text, text, text, text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.create_supplier_with_audit(uuid, text, text, text, text, text, text, text, text, text, text, uuid)
  to service_role;

drop function if exists public.update_supplier_with_audit(uuid, uuid, text, text, text, text, text, text, boolean);

create or replace function public.update_supplier_with_audit(
  p_supplier_id uuid,
  p_actor_user_id uuid,
  p_name text,
  p_contact_person text,
  p_phone text,
  p_email text,
  p_address text,
  p_notes text,
  p_is_active boolean,
  p_bank_name text,
  p_bank_account_number text,
  p_bank_account_name text,
  p_bank_branch text,
  p_tenant_id uuid
) returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_before public.suppliers%rowtype;
  v_after public.suppliers%rowtype;
  v_bank_name text := nullif(btrim(coalesce(p_bank_name, '')), '');
  v_bank_number text := nullif(btrim(coalesce(p_bank_account_number, '')), '');
  v_bank_owner text := nullif(btrim(coalesce(p_bank_account_name, '')), '');
begin
  if p_tenant_id is null or p_actor_user_id is null or p_supplier_id is null then
    raise exception 'Supplier tenant, actor, and ID are required';
  end if;
  if nullif(btrim(coalesce(p_name, '')), '') is null then
    raise exception 'Supplier name is required';
  end if;
  if num_nonnulls(v_bank_name, v_bank_number, v_bank_owner) not in (0, 3) then
    raise exception 'Bank name, account number, and account holder must be supplied together';
  end if;

  select * into v_before
  from public.suppliers
  where id = p_supplier_id and tenant_id = p_tenant_id
  for update;
  if not found then
    raise exception 'Supplier not found in active tenant';
  end if;

  update public.suppliers
  set
    name = btrim(p_name),
    contact_person = nullif(btrim(coalesce(p_contact_person, '')), ''),
    phone = nullif(btrim(coalesce(p_phone, '')), ''),
    email = nullif(lower(btrim(coalesce(p_email, ''))), ''),
    address = nullif(btrim(coalesce(p_address, '')), ''),
    notes = nullif(btrim(coalesce(p_notes, '')), ''),
    is_active = p_is_active,
    bank_name = v_bank_name,
    bank_account_number = v_bank_number,
    bank_account_name = v_bank_owner,
    bank_branch = nullif(btrim(coalesce(p_bank_branch, '')), ''),
    updated_at = now(),
    updated_by = p_actor_user_id
  where id = p_supplier_id and tenant_id = p_tenant_id
  returning * into v_after;

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data
  ) values (
    p_tenant_id, p_actor_user_id, 'supplier.updated', 'supplier', v_after.id::text,
    jsonb_build_object(
      'code', v_before.code, 'name', v_before.name,
      'contact_person', v_before.contact_person, 'phone', v_before.phone,
      'email', v_before.email, 'address', v_before.address, 'notes', v_before.notes,
      'bank_name', v_before.bank_name,
      'bank_account_number', v_before.bank_account_number,
      'bank_account_name', v_before.bank_account_name,
      'bank_branch', v_before.bank_branch,
      'is_active', v_before.is_active
    ),
    jsonb_build_object(
      'code', v_after.code, 'name', v_after.name,
      'contact_person', v_after.contact_person, 'phone', v_after.phone,
      'email', v_after.email, 'address', v_after.address, 'notes', v_after.notes,
      'bank_name', v_after.bank_name,
      'bank_account_number', v_after.bank_account_number,
      'bank_account_name', v_after.bank_account_name,
      'bank_branch', v_after.bank_branch,
      'is_active', v_after.is_active
    )
  );
end;
$$;

revoke all on function public.update_supplier_with_audit(uuid, uuid, text, text, text, text, text, text, boolean, text, text, text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.update_supplier_with_audit(uuid, uuid, text, text, text, text, text, text, boolean, text, text, text, text, uuid)
  to service_role;

commit;
