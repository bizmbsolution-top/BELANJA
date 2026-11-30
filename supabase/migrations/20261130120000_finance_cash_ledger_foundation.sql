-- Finance cash ledger: opening balance and movements synchronized from existing operational cash events.
create table if not exists public.finance_cash_ledger (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  entry_type text not null check (entry_type in ('opening_balance','credit','debit')),
  amount numeric(18,2) not null check (amount >= 0),
  transaction_at timestamptz not null,
  description text not null,
  reference_code text,
  source_type text not null check (source_type in ('opening_balance','fund_request','sales_order_settlement','project_cash_reversal')),
  source_id uuid,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint finance_cash_ledger_entry_source_check check (
    (entry_type = 'opening_balance' and source_type = 'opening_balance' and source_id is null)
    or (entry_type = 'credit' and source_type in ('sales_order_settlement','project_cash_reversal'))
    or (entry_type = 'debit' and source_type = 'fund_request')
  ),
  constraint finance_cash_ledger_nonzero_movement check (entry_type = 'opening_balance' or amount > 0)
);

create index if not exists finance_cash_ledger_tenant_time_idx
  on public.finance_cash_ledger (tenant_id, transaction_at, created_at);
create unique index if not exists finance_cash_ledger_source_uidx
  on public.finance_cash_ledger (tenant_id, source_type, source_id)
  where source_id is not null;
create unique index if not exists finance_cash_ledger_one_opening_uidx
  on public.finance_cash_ledger (tenant_id)
  where entry_type = 'opening_balance';

alter table public.finance_cash_ledger enable row level security;
revoke all on table public.finance_cash_ledger from anon, authenticated;
grant all on table public.finance_cash_ledger to service_role;

create or replace function public.finance_cash_sync_sales_settlement()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
$$;

drop trigger if exists finance_cash_sync_sales_settlement_trigger on public.sales_order_settlements;
create trigger finance_cash_sync_sales_settlement_trigger
after insert on public.sales_order_settlements
for each row execute function public.finance_cash_sync_sales_settlement();

create or replace function public.finance_cash_sync_fund_request()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
$$;

drop trigger if exists finance_cash_sync_fund_request_trigger on public.fund_requests;
create trigger finance_cash_sync_fund_request_trigger
after insert or update of status, executed_amount, executed_at on public.fund_requests
for each row
when (new.executed_at is not null and new.executed_amount > 0)
execute function public.finance_cash_sync_fund_request();

create or replace function public.finance_cash_sync_project_reversal()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
$$;

drop trigger if exists finance_cash_sync_project_reversal_trigger on public.project_cash_ledger;
create trigger finance_cash_sync_project_reversal_trigger
after insert on public.project_cash_ledger
for each row
when (new.reversal_of is not null)
execute function public.finance_cash_sync_project_reversal();

-- Backfill historical Finance movements. Executed but subsequently cancelled transfers
-- remain as an outgoing entry; their corresponding Project reversal is an incoming entry.
insert into public.finance_cash_ledger
  (tenant_id, entry_type, amount, transaction_at, description, reference_code, source_type, source_id, created_by)
select fr.tenant_id, 'debit', fr.executed_amount, fr.executed_at,
  'Transfer dana ke Project ' || coalesce(p.code || ' · ' || p.name, p.name, 'Project'),
  fr.code, 'fund_request', fr.id, fr.executed_by
from public.fund_requests fr
left join public.projects p on p.id = fr.project_id
where fr.executed_at is not null and coalesce(fr.executed_amount, 0) > 0
on conflict (tenant_id, source_type, source_id) where source_id is not null do nothing;

insert into public.finance_cash_ledger
  (tenant_id, entry_type, amount, transaction_at, description, reference_code, source_type, source_id, created_by)
select so.tenant_id, 'credit', s.amount, s.received_at,
  'Penerimaan pembayaran BA ' || coalesce(so.code, so.ba_number, 'Penjualan'),
  coalesce(so.code, so.ba_number), 'sales_order_settlement', s.id, s.received_by
from public.sales_order_settlements s
join public.sales_orders so on so.id = s.sales_order_id
where s.amount > 0
on conflict (tenant_id, source_type, source_id) where source_id is not null do nothing;

insert into public.finance_cash_ledger
  (tenant_id, entry_type, amount, transaction_at, description, reference_code, source_type, source_id, created_by)
select l.tenant_id, 'credit', abs(l.amount), l.created_at,
  'Pengembalian dana dari Project: ' || coalesce(l.description, 'Koreksi saldo Project'),
  fr.code, 'project_cash_reversal', l.id, l.created_by
from public.project_cash_ledger l
left join public.fund_requests fr on fr.id = l.fund_request_id
where l.reversal_of is not null and l.amount < 0
on conflict (tenant_id, source_type, source_id) where source_id is not null do nothing;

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
            and ap.roles @> '["Finance"]'::jsonb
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

  return v_opening_id;
end;
$$;

revoke all on function public.set_finance_opening_balance_with_audit(uuid, uuid, date, numeric, text) from public, anon, authenticated;
grant execute on function public.set_finance_opening_balance_with_audit(uuid, uuid, date, numeric, text) to service_role;

revoke all on function public.finance_cash_sync_sales_settlement() from public, anon, authenticated;
revoke all on function public.finance_cash_sync_fund_request() from public, anon, authenticated;
revoke all on function public.finance_cash_sync_project_reversal() from public, anon, authenticated;
