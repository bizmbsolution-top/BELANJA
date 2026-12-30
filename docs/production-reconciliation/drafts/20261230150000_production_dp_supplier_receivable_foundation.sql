-- BELANJA Production-specific reconciliation draft: DP + supplier receivable foundation.
-- REVIEW ONLY. Do not apply to Production until a faithful disposable rehearsal passes.
-- Reconciled 2026-12-30: match Restore's decision_fields_check exactly; every
-- non-pending status (including Habis Digunakan) requires both decision fields.
-- This draft is intentionally stored under docs/, not supabase/migrations/, so it
-- cannot be picked up as an executable migration by the normal migration runner.
--
-- Baseline: Production project zguzjoqmghmmviyixecz, read-only capture 2026-12-30.
-- Scope: additive schema foundation only. No transaction RPC is replaced here.

begin;

-- Required composite keys for tenant-safe foreign keys. Supplier/project indexes
-- already exist in the captured Production baseline; IF NOT EXISTS is harmless.
create unique index if not exists purchase_requests_tenant_id_id_uidx
  on public.purchase_requests (tenant_id, id);
create unique index if not exists purchase_receipts_tenant_id_id_uidx
  on public.purchase_receipts (tenant_id, id);
create unique index if not exists suppliers_tenant_id_id_uidx
  on public.suppliers (tenant_id, id);
create unique index if not exists projects_tenant_id_id_uidx
  on public.projects (tenant_id, id);
create unique index if not exists purchase_return_supplier_credits_tenant_id_id_uidx
  on public.purchase_return_supplier_credits (tenant_id, id);

alter table public.purchase_requests
  add column if not exists expected_delivery_date date;

comment on column public.purchase_requests.expected_delivery_date is
  'Expected supplier delivery date; used for H-1, due-date and overdue reminders.';

create table if not exists public.purchase_down_payment_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  purchase_request_id uuid not null,
  project_id uuid not null,
  supplier_id uuid not null,
  code text not null,
  amount numeric(18,2) not null check (amount > 0),
  status text not null default 'Menunggu Persetujuan'
    check (status in ('Menunggu Persetujuan','Ditolak','Disetujui','Lunas','Selesai')),
  request_note text,
  rejection_reason text,
  requested_at timestamptz not null default now(),
  requested_by uuid not null references auth.users(id) on delete restrict,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete restrict,
  paid_at timestamptz,
  paid_by uuid references auth.users(id) on delete restrict,
  paid_amount numeric(18,2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete restrict,
  constraint purchase_down_payment_paid_amount_check
    check (paid_amount is null or (paid_amount >= 0 and paid_amount <= amount)),
  constraint purchase_down_payment_code_tenant_key unique (tenant_id, code),
  constraint purchase_down_payment_one_per_po_key unique (tenant_id, purchase_request_id),
  constraint purchase_down_payment_tenant_id_id_key unique (tenant_id, id),
  constraint purchase_down_payment_po_tenant_fk
    foreign key (tenant_id, purchase_request_id)
    references public.purchase_requests (tenant_id, id) on delete restrict,
  constraint purchase_down_payment_project_tenant_fk
    foreign key (tenant_id, project_id)
    references public.projects (tenant_id, id) on delete restrict,
  constraint purchase_down_payment_supplier_tenant_fk
    foreign key (tenant_id, supplier_id)
    references public.suppliers (tenant_id, id) on delete restrict
);

create index if not exists purchase_down_payment_queue_idx
  on public.purchase_down_payment_requests (tenant_id, status, requested_at desc);
create index if not exists purchase_down_payment_project_idx
  on public.purchase_down_payment_requests (tenant_id, project_id, status);

create table if not exists public.purchase_down_payment_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  down_payment_id uuid not null,
  bucket_id text not null default 'purchase-down-payment-evidence'
    check (bucket_id = 'purchase-down-payment-evidence'),
  document_type text not null default 'payment_proof'
    check (document_type in ('request_support','payment_proof')),
  storage_path text not null unique,
  file_name text not null,
  mime_type text not null check (mime_type in ('application/pdf','image/jpeg','image/png')),
  file_size bigint not null check (file_size > 0 and file_size <= 10485760),
  uploaded_at timestamptz not null default now(),
  uploaded_by uuid not null references auth.users(id) on delete restrict,
  constraint purchase_down_payment_documents_tenant_fk
    foreign key (tenant_id, down_payment_id)
    references public.purchase_down_payment_requests (tenant_id, id) on delete restrict
);
create index if not exists purchase_down_payment_documents_parent_idx
  on public.purchase_down_payment_documents (tenant_id, down_payment_id);

-- Shared receivable ledger: a DP excess has a DP+receipt source pair; a Return
-- refund has only source_return_credit_id. Never fabricate a DP or receipt.
create table if not exists public.supplier_receivables (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  supplier_id uuid not null,
  source_down_payment_id uuid,
  source_receipt_id uuid,
  source_return_credit_id uuid,
  original_amount numeric(18,2) not null check (original_amount > 0),
  remaining_amount numeric(18,2) not null check (remaining_amount >= 0),
  status text not null default 'Menunggu Konfirmasi Supplier'
    check (status in ('Menunggu Konfirmasi Supplier','Disetujui','Ditolak','Habis Digunakan')),
  supplier_decision_note text,
  decided_at timestamptz,
  decided_by uuid references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete restrict,
  constraint supplier_receivables_tenant_id_id_key unique (tenant_id, id),
  constraint supplier_receivables_supplier_tenant_fk
    foreign key (tenant_id, supplier_id)
    references public.suppliers (tenant_id, id) on delete restrict,
  constraint supplier_receivables_dp_tenant_fk
    foreign key (tenant_id, source_down_payment_id)
    references public.purchase_down_payment_requests (tenant_id, id) on delete restrict,
  constraint supplier_receivables_receipt_tenant_fk
    foreign key (tenant_id, source_receipt_id)
    references public.purchase_receipts (tenant_id, id) on delete restrict,
  constraint supplier_receivables_return_credit_fk
    foreign key (tenant_id, source_return_credit_id)
    references public.purchase_return_supplier_credits (tenant_id, id) on delete restrict,
  constraint supplier_receivables_source_exactly_one_check
    check (
      (source_down_payment_id is not null and source_receipt_id is not null and source_return_credit_id is null)
      or
      (source_down_payment_id is null and source_receipt_id is null and source_return_credit_id is not null)
    ),
  constraint supplier_receivables_amount_bounds_check
    check (remaining_amount <= original_amount),
  constraint supplier_receivables_decision_fields_check
    check (
      (status = 'Menunggu Konfirmasi Supplier' and decided_at is null and decided_by is null)
      or
      (status in ('Disetujui','Ditolak') and decided_at is not null and decided_by is not null)
      or
      (status = 'Habis Digunakan' and decided_at is not null and decided_by is not null)
    )
);

create unique index if not exists supplier_receivables_source_dp_uidx
  on public.supplier_receivables (tenant_id, source_down_payment_id)
  where source_down_payment_id is not null;
create unique index if not exists supplier_receivables_source_receipt_uidx
  on public.supplier_receivables (tenant_id, source_receipt_id)
  where source_receipt_id is not null;
create unique index if not exists supplier_receivables_source_return_credit_uidx
  on public.supplier_receivables (tenant_id, source_return_credit_id)
  where source_return_credit_id is not null;
create index if not exists supplier_receivables_supplier_balance_idx
  on public.supplier_receivables (tenant_id, supplier_id, status)
  where remaining_amount > 0;

create table if not exists public.supplier_receivable_allocations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  supplier_receivable_id uuid not null,
  receipt_id uuid not null,
  purchase_request_id uuid not null,
  amount numeric(18,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete restrict,
  reversed_at timestamptz,
  reversed_by uuid references auth.users(id) on delete restrict,
  reversal_reason text,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete restrict,
  constraint supplier_receivable_allocations_receivable_fk
    foreign key (tenant_id, supplier_receivable_id)
    references public.supplier_receivables (tenant_id, id) on delete restrict,
  constraint supplier_receivable_allocations_receipt_fk
    foreign key (tenant_id, receipt_id)
    references public.purchase_receipts (tenant_id, id) on delete restrict,
  constraint supplier_receivable_allocations_po_fk
    foreign key (tenant_id, purchase_request_id)
    references public.purchase_requests (tenant_id, id) on delete restrict,
  constraint supplier_receivable_allocations_tenant_id_id_key unique (tenant_id, id)
);
create unique index if not exists supplier_receivable_allocations_active_pair_uidx
  on public.supplier_receivable_allocations (tenant_id, supplier_receivable_id, receipt_id)
  where reversed_at is null;
create index if not exists supplier_receivable_allocations_receipt_idx
  on public.supplier_receivable_allocations (tenant_id, receipt_id)
  where reversed_at is null;

-- Add DP as the fifth mutually-exclusive project-cash source. Refund receipt
-- source is intentionally added by its own later stage after that table exists.
alter table public.project_cash_ledger
  add column if not exists purchase_down_payment_id uuid;
alter table public.project_cash_ledger
  drop constraint if exists project_cash_ledger_source_check;
alter table public.project_cash_ledger
  add constraint project_cash_ledger_source_check
  check (num_nonnulls(
    fund_request_id, expense_id, purchase_payment_request_id,
    expense_payment_id, purchase_down_payment_id
  ) = 1);

alter table public.project_cash_ledger
  add constraint project_cash_ledger_down_payment_tenant_fk
  foreign key (tenant_id, purchase_down_payment_id)
  references public.purchase_down_payment_requests (tenant_id, id) on delete restrict;
create unique index if not exists project_cash_ledger_down_payment_uidx
  on public.project_cash_ledger (tenant_id, purchase_down_payment_id)
  where purchase_down_payment_id is not null;

-- Extend the existing audit allow-lists without dropping any current values.
do $audit$
declare
  v_def text;
  v_anchor text;
  v_values text;
begin
  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid = 'public.audit_logs'::regclass and conname = 'audit_logs_action_check';
  if v_def is null then raise exception 'audit_logs_action_check not found'; end if;
  v_anchor := '''finance.opening_balance.set''::text';
  v_values := '''purchase_down_payment.requested''::text, ''purchase_down_payment.approved''::text, ''purchase_down_payment.rejected''::text, ''purchase_down_payment.paid''::text, ''purchase_down_payment.completed''::text, ''purchase_request.cancelled_after_dp_rejection''::text, ''purchase_request.closed_after_full_rejection''::text, ''supplier_receivable.created''::text, ''supplier_receivable.decision_recorded''::text, ''supplier_receivable.allocated''::text, ''supplier_receivable.allocation_reversed''::text';
  if position('purchase_down_payment.requested' in v_def) = 0 then
    if position(v_anchor in v_def) = 0 then raise exception 'Unexpected audit action constraint; stop and reconcile manually'; end if;
    v_def := replace(v_def, v_anchor, v_anchor || ', ' || v_values);
    execute 'alter table public.audit_logs drop constraint audit_logs_action_check';
    execute 'alter table public.audit_logs add constraint audit_logs_action_check ' || v_def;
  end if;

  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid = 'public.audit_logs'::regclass and conname = 'audit_logs_entity_type_check';
  if v_def is null then raise exception 'audit_logs_entity_type_check not found'; end if;
  v_anchor := '''finance_cash_ledger''::text';
  v_values := '''purchase_down_payment_request''::text, ''supplier_receivable''::text, ''supplier_receivable_allocation''::text';
  if position('purchase_down_payment_request' in v_def) = 0 then
    if position(v_anchor in v_def) = 0 then raise exception 'Unexpected audit entity constraint; stop and reconcile manually'; end if;
    v_def := replace(v_def, v_anchor, v_anchor || ', ' || v_values);
    execute 'alter table public.audit_logs drop constraint audit_logs_entity_type_check';
    execute 'alter table public.audit_logs add constraint audit_logs_entity_type_check ' || v_def;
  end if;
end;
$audit$;

-- Service-role mediated tables: RLS enabled with no browser grants/policies.
alter table public.purchase_down_payment_requests enable row level security;
alter table public.purchase_down_payment_documents enable row level security;
alter table public.supplier_receivables enable row level security;
alter table public.supplier_receivable_allocations enable row level security;
revoke all on public.purchase_down_payment_requests from public, anon, authenticated;
revoke all on public.purchase_down_payment_documents from public, anon, authenticated;
revoke all on public.supplier_receivables from public, anon, authenticated;
revoke all on public.supplier_receivable_allocations from public, anon, authenticated;
grant all on public.purchase_down_payment_requests to service_role;
grant all on public.purchase_down_payment_documents to service_role;
grant all on public.supplier_receivables to service_role;
grant all on public.supplier_receivable_allocations to service_role;

drop trigger if exists enforce_tenant_row_isolation on public.purchase_down_payment_requests;
create trigger enforce_tenant_row_isolation before insert or update
on public.purchase_down_payment_requests for each row execute function public.enforce_tenant_row_isolation();
drop trigger if exists enforce_tenant_row_isolation on public.purchase_down_payment_documents;
create trigger enforce_tenant_row_isolation before insert or update
on public.purchase_down_payment_documents for each row execute function public.enforce_tenant_row_isolation();
drop trigger if exists enforce_tenant_row_isolation on public.supplier_receivables;
create trigger enforce_tenant_row_isolation before insert or update
on public.supplier_receivables for each row execute function public.enforce_tenant_row_isolation();
drop trigger if exists enforce_tenant_row_isolation on public.supplier_receivable_allocations;
create trigger enforce_tenant_row_isolation before insert or update
on public.supplier_receivable_allocations for each row execute function public.enforce_tenant_row_isolation();

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('purchase-down-payment-evidence','purchase-down-payment-evidence',false,10485760,
        array['application/pdf','image/jpeg','image/png']::text[])
on conflict (id) do nothing;

do $bucket$
begin
  if not exists (
    select 1 from storage.buckets
    where id = 'purchase-down-payment-evidence'
      and public = false
      and file_size_limit = 10485760
      and allowed_mime_types @> array['application/pdf','image/jpeg','image/png']::text[]
  ) then
    raise exception 'Existing purchase-down-payment-evidence bucket has incompatible settings; reconcile manually';
  end if;
end;
$bucket$;

comment on table public.purchase_down_payment_requests is
  'Optional one-time DP request per PO; Cashier review and payment state.';
comment on table public.supplier_receivables is
  'Unified supplier receivable: DP excess or Return refund, with exactly one source type.';

commit;
