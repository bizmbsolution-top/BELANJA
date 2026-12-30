-- BELANJA Production-specific reconciliation draft: supplier Return refund receipts.
-- REVIEW ONLY. Do not apply until Phase 1 + Phase 2 pass disposable rehearsal.
-- Stored under docs/, not supabase/migrations/, to prevent accidental execution.
--
-- Phase 1 already creates source_return_credit_id on supplier_receivables.
-- This draft intentionally does NOT re-add that column, FK, or source check.
-- Uses the existing private expense-payment-evidence storage bucket.

begin;

do $evidence_bucket$
begin
  if not exists (
    select 1 from storage.buckets
    where id = 'expense-payment-evidence'
      and public = false
      and file_size_limit = 10485760
      and allowed_mime_types @> array['application/pdf','image/jpeg','image/png']::text[]
  ) then
    raise exception 'Existing private expense-payment-evidence bucket is missing or incompatible';
  end if;
end;
$evidence_bucket$;

create table if not exists public.supplier_refund_receipts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  supplier_id uuid not null,
  supplier_receivable_id uuid not null,
  amount numeric(18,2) not null check (amount > 0),
  received_at timestamptz not null default now(),
  payment_method text not null check (payment_method in ('Transfer','Tunai','Lainnya')),
  reference_note text,
  evidence_path text not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint supplier_refund_receipts_supplier_fk
    foreign key (tenant_id, supplier_id)
    references public.suppliers (tenant_id, id) on delete restrict,
  constraint supplier_refund_receipts_receivable_fk
    foreign key (tenant_id, supplier_receivable_id)
    references public.supplier_receivables (tenant_id, id) on delete restrict,
  constraint supplier_refund_receipts_tenant_id_id_key unique (tenant_id, id)
);

create index if not exists supplier_refund_receipts_receivable_date_idx
  on public.supplier_refund_receipts (tenant_id, supplier_receivable_id, received_at desc);

alter table public.supplier_refund_receipts enable row level security;
revoke all on public.supplier_refund_receipts from public, anon, authenticated;
grant all on public.supplier_refund_receipts to service_role;

drop trigger if exists enforce_tenant_row_isolation on public.supplier_refund_receipts;
create trigger enforce_tenant_row_isolation before insert or update
on public.supplier_refund_receipts for each row execute function public.enforce_tenant_row_isolation();

-- One ledger source per receipt. The unique index prevents duplicate cash credits.
alter table public.project_cash_ledger
  add column if not exists supplier_refund_receipt_id uuid;

alter table public.project_cash_ledger
  add constraint project_cash_ledger_supplier_refund_receipt_fk
  foreign key (tenant_id, supplier_refund_receipt_id)
  references public.supplier_refund_receipts (tenant_id, id) on delete restrict;

alter table public.project_cash_ledger
  drop constraint if exists project_cash_ledger_source_check;
alter table public.project_cash_ledger
  add constraint project_cash_ledger_source_check
  check (num_nonnulls(
    fund_request_id, expense_id, purchase_payment_request_id,
    expense_payment_id, purchase_down_payment_id, supplier_refund_receipt_id
  ) = 1);

create unique index if not exists project_cash_ledger_supplier_refund_receipt_uidx
  on public.project_cash_ledger (tenant_id, supplier_refund_receipt_id)
  where supplier_refund_receipt_id is not null;

-- Create a shared AR receivable when a Return credit is explicitly decided as refund.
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
    on conflict (tenant_id, source_return_credit_id)
      where source_return_credit_id is not null
    do nothing;
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_create_supplier_return_refund_receivable on public.purchase_return_supplier_credits;
create trigger trg_create_supplier_return_refund_receivable
after insert or update of decision, status on public.purchase_return_supplier_credits
for each row execute function public.create_supplier_return_refund_receivable();

-- The supplier receivable is the single outstanding balance. Cash receipts and
-- same-supplier offsets both update it; this trigger mirrors the balance to the
-- originating Return credit without double-counting either settlement event.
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

-- Backfill existing refund decisions only when the original actor can be verified
-- as a current tenant member or Platform Owner. Never invent an actor identity.
do $backfill_preflight$
begin
  if exists (
    select 1
    from public.purchase_return_supplier_credits c
    where c.decision = 'refund'
      and c.status = 'refund_pending'
      and (
        coalesce(c.decided_by, c.created_by) is null
        or not exists (
          select 1 from public.tenant_memberships m
          join public.tenants t on t.id = m.tenant_id
          where m.user_id = coalesce(c.decided_by, c.created_by)
            and m.tenant_id = c.tenant_id
            and m.is_active = true and t.status = 'active'
        )
        and not exists (
          select 1 from public.platform_owners po
          where po.user_id = coalesce(c.decided_by, c.created_by)
        )
      )
  ) then
    raise exception 'Existing Return refund rows include an unverifiable/inactive actor; resolve those rows before backfill';
  end if;
end;
$backfill_preflight$;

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
on conflict (tenant_id, source_return_credit_id)
  where source_return_credit_id is not null
do nothing;

-- Cashier records a real refund receipt. The receipt row, AR balance update,
-- project cash credit, Return-credit synchronization and audit event are atomic.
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
  v_return_credit public.purchase_return_supplier_credits%rowtype;
  v_receipt_id uuid;
  v_project_id uuid;
  v_remaining numeric;
begin
  if p_actor_user_id is null or p_amount is null or p_amount <= 0
     or p_received_at is null
     or p_payment_method is null
     or p_payment_method not in ('Transfer','Tunai','Lainnya')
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

  select * into v_return_credit
  from public.purchase_return_supplier_credits
  where tenant_id = v_receivable.tenant_id
    and id = v_receivable.source_return_credit_id
    and decision = 'refund'
  for update;

  if not found then
    raise exception 'Referensi kredit Return refund tidak valid';
  end if;

  if round(v_return_credit.remaining_amount, 2) <> round(v_receivable.remaining_amount, 2) then
    raise exception 'Saldo refund Return dan saldo piutang supplier tidak sinkron; hentikan pencatatan dan lakukan rekonsiliasi';
  end if;

  if round(p_amount, 2) > round(v_receivable.remaining_amount, 2) then
    raise exception 'Nilai penerimaan melebihi sisa refund supplier';
  end if;

  select project_id into v_project_id
  from public.purchase_requests
  where tenant_id = v_receivable.tenant_id
    and id = v_return_credit.source_purchase_request_id;

  if v_project_id is null then
    raise exception 'Project asal Return tidak ditemukan';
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

  -- Cash refund is a Project cash credit, not a Finance bank/cash movement.
  insert into public.project_cash_ledger (
    tenant_id, project_id, supplier_refund_receipt_id,
    entry_type, amount, description, created_by
  ) values (
    v_receivable.tenant_id, v_project_id, v_receipt_id,
    'credit', round(p_amount, 2),
    'Penerimaan refund supplier dari Return', p_actor_user_id
  );

  update public.supplier_receivables
  set remaining_amount = v_remaining,
      status = case when v_remaining <= 0 then 'Habis Digunakan' else status end,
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
      'project_id', v_project_id,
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

-- Add only the refund event/entity to the already-extended Phase 1 allow-lists.
do $audit$
declare
  v_def text;
  v_anchor text;
begin
  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid='public.audit_logs'::regclass and conname='audit_logs_action_check';
  if v_def is null then raise exception 'audit_logs_action_check not found'; end if;
  if position('supplier_refund.received' in v_def)=0 then
    v_anchor := '''supplier_receivable.allocation_reversed''::text';
    if position(v_anchor in v_def)=0 then raise exception 'Phase 1 audit action baseline not found'; end if;
    v_def := replace(v_def,v_anchor,v_anchor || ', ''supplier_refund.received''::text');
    execute 'alter table public.audit_logs drop constraint audit_logs_action_check';
    execute 'alter table public.audit_logs add constraint audit_logs_action_check ' || v_def;
  end if;

  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid='public.audit_logs'::regclass and conname='audit_logs_entity_type_check';
  if v_def is null then raise exception 'audit_logs_entity_type_check not found'; end if;
  if position('supplier_refund_receipt' in v_def)=0 then
    v_anchor := '''supplier_receivable_allocation''::text';
    if position(v_anchor in v_def)=0 then raise exception 'Phase 1 audit entity baseline not found'; end if;
    v_def := replace(v_def,v_anchor,v_anchor || ', ''supplier_refund_receipt''::text');
    execute 'alter table public.audit_logs drop constraint audit_logs_entity_type_check';
    execute 'alter table public.audit_logs add constraint audit_logs_entity_type_check ' || v_def;
  end if;
end;
$audit$;

commit;
