-- Production/Restore reconciliation: DP and supplier receivable schema.
-- DDL only: no transaction rows are inserted, updated, or deleted.
-- Apply only after a verified Production backup and after the paired RPC migration is reviewed.

begin;

-- Composite keys required for tenant-safe foreign keys.
create unique index if not exists purchase_requests_tenant_id_id_uidx
  on public.purchase_requests (tenant_id, id);
create unique index if not exists purchase_receipts_tenant_id_id_uidx
  on public.purchase_receipts (tenant_id, id);
create unique index if not exists purchase_return_supplier_credits_tenant_id_id_uidx
  on public.purchase_return_supplier_credits (tenant_id, id);

alter table public.purchase_requests
  add column if not exists expected_delivery_date date;

alter table public.purchase_receipts
  add column if not exists real_price_per_kg numeric;

create table if not exists public.purchase_down_payment_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  purchase_request_id uuid not null,
  project_id uuid not null,
  supplier_id uuid not null,
  code text not null,
  amount numeric not null check (amount > 0),
  status text not null default 'Menunggu Persetujuan'
    check (status = any (array['Menunggu Persetujuan','Ditolak','Disetujui','Lunas','Selesai'])),
  request_note text,
  rejection_reason text,
  requested_at timestamptz not null default now(),
  requested_by uuid not null references auth.users(id) on delete restrict,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete restrict,
  paid_at timestamptz,
  paid_by uuid references auth.users(id) on delete restrict,
  paid_amount numeric check (paid_amount is null or (paid_amount >= 0 and paid_amount <= amount)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete restrict,
  constraint purchase_down_payment_po_tenant_fk
    foreign key (tenant_id,purchase_request_id) references public.purchase_requests(tenant_id,id) on delete restrict,
  constraint purchase_down_payment_project_tenant_fk
    foreign key (tenant_id,project_id) references public.projects(tenant_id,id) on delete restrict,
  constraint purchase_down_payment_supplier_tenant_fk
    foreign key (tenant_id,supplier_id) references public.suppliers(tenant_id,id) on delete restrict,
  constraint purchase_down_payment_tenant_id_id_key unique (tenant_id,id),
  constraint purchase_down_payment_code_tenant_key unique (tenant_id,code),
  constraint purchase_down_payment_one_per_po_key unique (tenant_id,purchase_request_id)
);

create table if not exists public.purchase_down_payment_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  down_payment_id uuid not null,
  bucket_id text not null default 'purchase-down-payment-evidence'
    check (bucket_id = 'purchase-down-payment-evidence'),
  document_type text not null default 'payment_proof'
    check (document_type = any (array['request_support','payment_proof'])),
  storage_path text not null unique,
  file_name text not null,
  mime_type text not null
    check (mime_type = any (array['application/pdf','image/jpeg','image/png'])),
  file_size bigint not null check (file_size > 0 and file_size <= 10485760),
  uploaded_at timestamptz not null default now(),
  uploaded_by uuid not null references auth.users(id) on delete restrict,
  constraint purchase_down_payment_documents_tenant_fk
    foreign key (tenant_id,down_payment_id)
    references public.purchase_down_payment_requests(tenant_id,id) on delete restrict
);

create table if not exists public.supplier_receivables (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  supplier_id uuid not null,
  source_down_payment_id uuid,
  source_receipt_id uuid,
  original_amount numeric not null check (original_amount > 0),
  remaining_amount numeric not null check (remaining_amount >= 0 and remaining_amount <= original_amount),
  status text not null default 'Menunggu Konfirmasi Supplier'
    check (status = any (array['Menunggu Konfirmasi Supplier','Disetujui','Ditolak','Habis Digunakan'])),
  supplier_decision_note text,
  decided_at timestamptz,
  decided_by uuid references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete restrict,
  source_return_credit_id uuid,
  constraint supplier_receivables_supplier_tenant_fk
    foreign key (tenant_id,supplier_id) references public.suppliers(tenant_id,id) on delete restrict,
  constraint supplier_receivables_dp_tenant_fk
    foreign key (tenant_id,source_down_payment_id)
    references public.purchase_down_payment_requests(tenant_id,id) on delete restrict,
  constraint supplier_receivables_receipt_tenant_fk
    foreign key (tenant_id,source_receipt_id)
    references public.purchase_receipts(tenant_id,id) on delete restrict,
  constraint supplier_receivables_return_credit_fk
    foreign key (tenant_id,source_return_credit_id)
    references public.purchase_return_supplier_credits(tenant_id,id) on delete restrict,
  constraint supplier_receivables_source_exactly_one_check check (
    (source_down_payment_id is not null and source_receipt_id is not null and source_return_credit_id is null)
    or (source_down_payment_id is null and source_receipt_id is null and source_return_credit_id is not null)
  ),
  constraint supplier_receivables_decision_fields_check check (
    (status = 'Menunggu Konfirmasi Supplier' and decided_at is null and decided_by is null)
    or (status <> 'Menunggu Konfirmasi Supplier' and decided_at is not null and decided_by is not null)
  ),
  constraint supplier_receivables_tenant_id_id_key unique (tenant_id,id),
  constraint supplier_receivables_source_dp_key unique (tenant_id,source_down_payment_id),
  constraint supplier_receivables_source_receipt_key unique (tenant_id,source_receipt_id)
);

create table if not exists public.supplier_receivable_allocations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  supplier_receivable_id uuid not null,
  receipt_id uuid not null,
  purchase_request_id uuid not null,
  amount numeric not null check (amount > 0),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete restrict,
  reversed_at timestamptz,
  reversed_by uuid references auth.users(id) on delete restrict,
  reversal_reason text,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete restrict,
  constraint supplier_receivable_allocations_receivable_fk
    foreign key (tenant_id,supplier_receivable_id)
    references public.supplier_receivables(tenant_id,id) on delete restrict,
  constraint supplier_receivable_allocations_receipt_fk
    foreign key (tenant_id,receipt_id) references public.purchase_receipts(tenant_id,id) on delete restrict,
  constraint supplier_receivable_allocations_po_fk
    foreign key (tenant_id,purchase_request_id) references public.purchase_requests(tenant_id,id) on delete restrict,
  constraint supplier_receivable_allocations_tenant_id_id_key unique (tenant_id,id)
);

create table if not exists public.supplier_refund_receipts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  supplier_id uuid not null,
  supplier_receivable_id uuid not null,
  amount numeric not null check (amount > 0),
  received_at timestamptz not null default now(),
  payment_method text not null check (payment_method = any (array['Transfer','Tunai','Lainnya'])),
  reference_note text,
  evidence_path text not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint supplier_refund_receipts_supplier_fk
    foreign key (tenant_id,supplier_id) references public.suppliers(tenant_id,id) on delete restrict,
  constraint supplier_refund_receipts_receivable_fk
    foreign key (tenant_id,supplier_receivable_id)
    references public.supplier_receivables(tenant_id,id) on delete restrict,
  constraint supplier_refund_receipts_tenant_id_id_key unique (tenant_id,id)
);

create index if not exists purchase_down_payment_project_idx
  on public.purchase_down_payment_requests(tenant_id,project_id,status);
create index if not exists purchase_down_payment_queue_idx
  on public.purchase_down_payment_requests(tenant_id,status,requested_at desc);
create index if not exists purchase_down_payment_documents_parent_idx
  on public.purchase_down_payment_documents(tenant_id,down_payment_id);
create index if not exists supplier_receivables_supplier_balance_idx
  on public.supplier_receivables(tenant_id,supplier_id,status)
  where remaining_amount > 0;
create unique index if not exists supplier_receivables_source_return_credit_key
  on public.supplier_receivables(tenant_id,source_return_credit_id)
  where source_return_credit_id is not null;
create index if not exists supplier_receivable_allocations_receipt_idx
  on public.supplier_receivable_allocations(tenant_id,receipt_id)
  where reversed_at is null;
create unique index if not exists supplier_receivable_allocations_active_pair_uidx
  on public.supplier_receivable_allocations(tenant_id,supplier_receivable_id,receipt_id)
  where reversed_at is null;
create index if not exists supplier_refund_receipts_receivable_date_idx
  on public.supplier_refund_receipts(tenant_id,supplier_receivable_id,received_at desc);

alter table public.project_cash_ledger
  add column if not exists purchase_down_payment_id uuid,
  add column if not exists supplier_refund_receipt_id uuid;

alter table public.project_cash_ledger
  drop constraint if exists project_cash_ledger_source_check;
alter table public.project_cash_ledger
  add constraint project_cash_ledger_source_check check (
    num_nonnulls(fund_request_id,expense_id,purchase_payment_request_id,
      expense_payment_id,purchase_down_payment_id,supplier_refund_receipt_id) = 1
  );
alter table public.project_cash_ledger
  add constraint project_cash_ledger_down_payment_tenant_fk
    foreign key (tenant_id,purchase_down_payment_id)
    references public.purchase_down_payment_requests(tenant_id,id) on delete restrict;
alter table public.project_cash_ledger
  add constraint project_cash_ledger_supplier_refund_receipt_fk
    foreign key (tenant_id,supplier_refund_receipt_id)
    references public.supplier_refund_receipts(tenant_id,id) on delete restrict;

alter table public.purchase_down_payment_requests enable row level security;
alter table public.purchase_down_payment_documents enable row level security;
alter table public.supplier_receivables enable row level security;
alter table public.supplier_receivable_allocations enable row level security;
alter table public.supplier_refund_receipts enable row level security;

-- Match Restore: service-role backend access only; no direct client policies.
grant all on public.purchase_down_payment_requests to anon, authenticated, service_role;
grant all on public.purchase_down_payment_documents to anon, authenticated, service_role;
grant all on public.supplier_receivables to anon, authenticated, service_role;
grant all on public.supplier_receivable_allocations to anon, authenticated, service_role;
grant all on public.supplier_refund_receipts to service_role;

commit;
