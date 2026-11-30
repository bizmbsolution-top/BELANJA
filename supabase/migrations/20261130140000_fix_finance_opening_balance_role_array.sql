create or replace function public.set_finance_opening_balance_with_audit(
  p_tenant_id uuid,
  p_actor_user_id uuid,
  p_opening_date date,
  p_amount numeric,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
$$;

revoke all on function public.set_finance_opening_balance_with_audit(uuid, uuid, date, numeric, text) from public, anon, authenticated;
grant execute on function public.set_finance_opening_balance_with_audit(uuid, uuid, date, numeric, text) to service_role;
