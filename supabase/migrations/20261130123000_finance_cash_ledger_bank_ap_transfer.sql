alter table public.finance_cash_ledger
  drop constraint if exists finance_cash_ledger_source_type_check;
alter table public.finance_cash_ledger
  add constraint finance_cash_ledger_source_type_check
  check (source_type in (
    'opening_balance',
    'fund_request',
    'sales_order_settlement',
    'project_cash_reversal',
    'bank_ap_payment',
    'bank_ap_payment_reversal'
  ));

create index if not exists finance_cash_ledger_created_by_idx
  on public.finance_cash_ledger (created_by);

create or replace function public.finance_cash_sync_bank_ap_payment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
$$;

drop trigger if exists finance_cash_sync_bank_ap_payment_trigger on public.expense_payments;
create trigger finance_cash_sync_bank_ap_payment_trigger
after insert or update of status, reversed_at on public.expense_payments
for each row
when (new.payment_method = 'Transfer Bank')
execute function public.finance_cash_sync_bank_ap_payment();

insert into public.finance_cash_ledger
  (tenant_id, entry_type, amount, transaction_at, description, reference_code, source_type, source_id, created_by)
select ep.tenant_id, 'debit', ep.amount,
  ep.payment_date::timestamp at time zone 'Asia/Jakarta',
  'Pembayaran AP ' || coalesce(e.code, '—') ||
    case when nullif(btrim(e.recipient_name), '') is not null then ' kepada ' || btrim(e.recipient_name) else '' end,
  e.code, 'bank_ap_payment', ep.id, ep.created_by
from public.expense_payments ep
left join public.expenses e on e.id = ep.expense_id and e.tenant_id = ep.tenant_id
where ep.payment_method = 'Transfer Bank'
  and ep.status = 'Posted'
  and ep.reversed_at is null
on conflict (tenant_id, source_type, source_id) where source_id is not null do nothing;

insert into public.finance_cash_ledger
  (tenant_id, entry_type, amount, transaction_at, description, reference_code, source_type, source_id, created_by)
select ep.tenant_id, 'credit', ep.amount,
  coalesce(ep.reversed_at, now()),
  'Pembalikan pembayaran AP ' || coalesce(e.code, '—'),
  e.code, 'bank_ap_payment_reversal', ep.id, ep.reversed_by
from public.expense_payments ep
left join public.expenses e on e.id = ep.expense_id and e.tenant_id = ep.tenant_id
where ep.payment_method = 'Transfer Bank'
  and (ep.reversed_at is not null or ep.status = 'Reversed')
on conflict (tenant_id, source_type, source_id) where source_id is not null do nothing;

revoke all on function public.finance_cash_sync_bank_ap_payment() from public, anon, authenticated;
