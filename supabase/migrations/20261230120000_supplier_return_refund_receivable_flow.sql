-- Supplier Return refunds share the existing supplier receivable balance.
-- Preview-first migration: keep DP/receipt source pairs intact and add a distinct Return source.
begin;

-- Allow supplier receivables to originate from either a DP+receipt pair or a Return credit.
alter table public.supplier_receivables
  alter column source_down_payment_id drop not null,
  alter column source_receipt_id drop not null;

alter table public.purchase_return_supplier_credits
  add constraint purchase_return_supplier_credits_tenant_id_id_key unique (tenant_id, id);

alter table public.supplier_receivables
  add column source_return_credit_id uuid null;

alter table public.supplier_receivables
  add constraint supplier_receivables_return_credit_fk
    foreign key (tenant_id, source_return_credit_id)
    references public.purchase_return_supplier_credits (tenant_id, id) on delete restrict,
  add constraint supplier_receivables_source_exactly_one_check
    check (
      (source_down_payment_id is not null and source_receipt_id is not null and source_return_credit_id is null)
      or
      (source_down_payment_id is null and source_receipt_id is null and source_return_credit_id is not null)
    );

create unique index supplier_receivables_source_return_credit_key
  on public.supplier_receivables (tenant_id, source_return_credit_id)
  where source_return_credit_id is not null;

-- Cashier's partial cash receipts are separate from offset allocations.
create table public.supplier_refund_receipts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  supplier_id uuid not null,
  supplier_receivable_id uuid not null,
  amount numeric(18,2) not null check (amount > 0),
  received_at timestamptz not null default now(),
  payment_method text not null check (payment_method in ('Transfer', 'Tunai', 'Lainnya')),
  reference_note text null,
  evidence_path text not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint supplier_refund_receipts_supplier_fk
    foreign key (tenant_id, supplier_id) references public.suppliers(tenant_id, id) on delete restrict,
  constraint supplier_refund_receipts_receivable_fk
    foreign key (tenant_id, supplier_receivable_id) references public.supplier_receivables(tenant_id, id) on delete restrict,
  constraint supplier_refund_receipts_tenant_id_id_key unique (tenant_id, id)
);

create index supplier_refund_receipts_receivable_date_idx
  on public.supplier_refund_receipts (tenant_id, supplier_receivable_id, received_at desc);

alter table public.supplier_refund_receipts enable row level security;
revoke all on public.supplier_refund_receipts from public, anon, authenticated;
grant all on public.supplier_refund_receipts to service_role;

-- Create the shared supplier receivable when Procurement selects a Return refund.
create or replace function public.create_supplier_return_refund_receivable()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
begin
  if new.decision = 'refund'
     and new.status = 'refund_pending'
     and (tg_op = 'INSERT' or old.status is distinct from new.status or old.decision is distinct from new.decision) then
    insert into public.supplier_receivables (
      tenant_id, supplier_id, source_return_credit_id,
      original_amount, remaining_amount, status, created_by, updated_at, updated_by
    ) values (
      new.tenant_id, new.supplier_id, new.id,
      new.credit_amount, new.remaining_amount,
      'Menunggu Konfirmasi Supplier',
      coalesce(new.decided_by, new.created_by),
      now(), coalesce(new.decided_by, new.created_by)
    )
    on conflict (tenant_id, source_return_credit_id) where source_return_credit_id is not null
    do nothing;
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_create_supplier_return_refund_receivable on public.purchase_return_supplier_credits;
create trigger trg_create_supplier_return_refund_receivable
after insert or update of decision, status on public.purchase_return_supplier_credits
for each row execute function public.create_supplier_return_refund_receivable();

-- Keep the Return credit balance synchronized with cash receipts AND offsets
-- by treating supplier_receivables.remaining_amount as the single outstanding balance.
create or replace function public.sync_supplier_return_refund_balance()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
begin
  if new.source_return_credit_id is not null
     and new.remaining_amount is distinct from old.remaining_amount then
    update public.purchase_return_supplier_credits
    set remaining_amount = new.remaining_amount,
        status = case when new.remaining_amount <= 0.0001 then 'refunded' else 'refund_pending' end
    where tenant_id = new.tenant_id
      and id = new.source_return_credit_id
      and decision = 'refund';
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_sync_supplier_return_refund_balance on public.supplier_receivables;
create trigger trg_sync_supplier_return_refund_balance
after update of remaining_amount on public.supplier_receivables
for each row execute function public.sync_supplier_return_refund_balance();

-- Existing auto-offset RPC must include Return-origin receivables, whose source_receipt_id is NULL.
do $migration$
declare
  v_def text;
  v_old text := 'and source_receipt_id <> p_receipt_id';
  v_new text := 'and (source_receipt_id is null or source_receipt_id <> p_receipt_id)';
begin
  v_def := pg_get_functiondef('public.complete_purchase_receipt_with_supplier_credit_and_split_with_a(uuid,uuid,numeric,numeric,text,uuid)'::regprocedure);
  if position(v_old in v_def) = 0 then
    raise exception 'Supplier receivable source filter not found; migration stopped';
  end if;
  v_def := replace(v_def, v_old, v_new);
  execute v_def;
end;
$migration$;

-- Backfill already-selected refund decisions, including historical Preview records.
insert into public.supplier_receivables (
  tenant_id, supplier_id, source_return_credit_id,
  original_amount, remaining_amount, status, created_by, updated_at, updated_by
)
select c.tenant_id, c.supplier_id, c.id,
       c.credit_amount, c.remaining_amount, 'Menunggu Konfirmasi Supplier',
       coalesce(c.decided_by, c.created_by), now(), coalesce(c.decided_by, c.created_by)
from public.purchase_return_supplier_credits c
where c.decision = 'refund'
  and c.status = 'refund_pending'
on conflict (tenant_id, source_return_credit_id) where source_return_credit_id is not null
do nothing;

-- Record a partial or full refund receipt atomically; never allow over-receipt.
create or replace function public.record_supplier_refund_receipt_with_audit(
  p_supplier_receivable_id uuid,
  p_amount numeric,
  p_received_at timestamptz,
  p_payment_method text,
  p_reference_note text,
  p_evidence_path text,
  p_actor_user_id uuid
) returns uuid
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_receivable public.supplier_receivables%rowtype;
  v_receipt_id uuid;
  v_remaining numeric;
begin
  if p_actor_user_id is null or p_amount is null or p_amount <= 0
     or p_received_at is null
     or p_payment_method not in ('Transfer', 'Tunai', 'Lainnya')
     or nullif(btrim(coalesce(p_evidence_path, '')), '') is null then
    raise exception 'Data penerimaan refund tidak valid atau bukti penerimaan belum tersedia';
  end if;

  select * into v_receivable
  from public.supplier_receivables
  where id = p_supplier_receivable_id
    and source_return_credit_id is not null
  for update;

  if not found or v_receivable.remaining_amount <= 0 then
    raise exception 'Refund supplier tidak tersedia atau sudah selesai';
  end if;

  if round(p_amount, 2) > round(v_receivable.remaining_amount, 2) then
    raise exception 'Nilai penerimaan melebihi sisa refund supplier';
  end if;

  v_remaining := greatest(round(v_receivable.remaining_amount - p_amount, 2), 0);

  insert into public.supplier_refund_receipts (
    tenant_id, supplier_id, supplier_receivable_id, amount, received_at,
    payment_method, reference_note, evidence_path, created_by
  ) values (
    v_receivable.tenant_id, v_receivable.supplier_id, v_receivable.id,
    round(p_amount, 2), p_received_at, p_payment_method,
    nullif(left(btrim(coalesce(p_reference_note, '')), 500), ''),
    left(btrim(p_evidence_path), 1000), p_actor_user_id
  ) returning id into v_receipt_id;

  update public.supplier_receivables
  set remaining_amount = v_remaining,
      status = case when v_remaining <= 0 then 'Habis Digunakan' else status end,
      decided_at = case when v_remaining <= 0 then coalesce(decided_at, now()) else decided_at end,
      decided_by = case when v_remaining <= 0 then coalesce(decided_by, p_actor_user_id) else decided_by end,
      updated_at = now(), updated_by = p_actor_user_id
  where tenant_id = v_receivable.tenant_id and id = v_receivable.id;

  insert into public.audit_logs (
    tenant_id, actor_user_id, action, entity_type, entity_id, after_data
  ) values (
    v_receivable.tenant_id, p_actor_user_id, 'supplier_refund.received',
    'supplier_refund_receipt', v_receipt_id::text,
    jsonb_build_object(
      'supplier_id', v_receivable.supplier_id,
      'supplier_receivable_id', v_receivable.id,
      'source_return_credit_id', v_receivable.source_return_credit_id,
      'amount_received', round(p_amount, 2),
      'remaining_refund', v_remaining,
      'payment_method', p_payment_method,
      'evidence_path', p_evidence_path
    )
  );

  return v_receipt_id;
end;
$function$;

revoke all on function public.create_supplier_return_refund_receivable() from public, anon, authenticated;
revoke all on function public.sync_supplier_return_refund_balance() from public, anon, authenticated;
revoke all on function public.record_supplier_refund_receipt_with_audit(uuid,numeric,timestamptz,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.record_supplier_refund_receipt_with_audit(uuid,numeric,timestamptz,text,text,text,uuid) to service_role;

-- Extend audit allow-lists without removing any existing action/entity values.
do $audit$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid = 'public.audit_logs'::regclass and conname = 'audit_logs_action_check';
  if v_def is null then raise exception 'audit_logs_action_check not found'; end if;
  if position('supplier_refund.received' in v_def) = 0 then
    v_def := replace(v_def, '''finance.opening_balance.set''::text',
      '''finance.opening_balance.set''::text, ''supplier_refund.received''::text');
    alter table public.audit_logs drop constraint audit_logs_action_check;
    execute 'alter table public.audit_logs add constraint audit_logs_action_check ' || v_def;
  end if;

  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid = 'public.audit_logs'::regclass and conname = 'audit_logs_entity_type_check';
  if v_def is null then raise exception 'audit_logs_entity_type_check not found'; end if;
  if position('supplier_refund_receipt' in v_def) = 0 then
    v_def := replace(v_def, '''finance_cash_ledger''::text',
      '''finance_cash_ledger''::text, ''supplier_refund_receipt''::text');
    alter table public.audit_logs drop constraint audit_logs_entity_type_check;
    execute 'alter table public.audit_logs add constraint audit_logs_entity_type_check ' || v_def;
  end if;
end;
$audit$;

commit;
