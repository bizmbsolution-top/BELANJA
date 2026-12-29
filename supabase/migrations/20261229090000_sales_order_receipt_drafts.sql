create table if not exists public.sales_order_receipt_drafts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  sales_order_id uuid not null,
  received_weight_kg numeric(18,3) not null check (received_weight_kg > 0),
  final_grade_value numeric(12,4),
  final_grade_unit text,
  final_price_per_kg numeric(18,2),
  ba_number text,
  ba_date date,
  discrepancy_notes text,
  payment_terms_days integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint sales_order_receipt_drafts_tenant_order_fkey
    foreign key (tenant_id,sales_order_id)
    references public.sales_orders(tenant_id,id) on delete cascade,
  constraint sales_order_receipt_drafts_tenant_order_key
    unique (tenant_id,sales_order_id),
  constraint sales_order_receipt_drafts_grade_check
    check (final_grade_value is null or final_grade_value >= 0),
  constraint sales_order_receipt_drafts_price_check
    check (final_price_per_kg is null or final_price_per_kg > 0),
  constraint sales_order_receipt_drafts_top_check
    check (payment_terms_days is null or payment_terms_days between 0 and 3650),
  constraint sales_order_receipt_drafts_ba_number_check
    check (ba_number is null or length(ba_number) <= 100),
  constraint sales_order_receipt_drafts_grade_unit_check
    check (final_grade_unit is null or length(final_grade_unit) <= 20),
  constraint sales_order_receipt_drafts_notes_check
    check (discrepancy_notes is null or length(discrepancy_notes) <= 1000)
);

create index if not exists sales_order_receipt_drafts_tenant_updated_idx
  on public.sales_order_receipt_drafts(tenant_id,updated_at desc);

alter table public.sales_order_receipt_drafts enable row level security;
revoke all on public.sales_order_receipt_drafts from anon, authenticated;
grant all on public.sales_order_receipt_drafts to service_role;

comment on table public.sales_order_receipt_drafts is
  'Editable buyer receipt details saved before BA finalization; one draft per tenant sales order.';
