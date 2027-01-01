begin;
-- BELANJA Restore reconciliation — schema phase only.
-- RPC bodies are excluded because installed Restore signatures differ from current feature branch.
-- A separate reviewed RPC migration is required before enabling tax workflows.

alter table public.sales_invoice_deduction_components
 add column if not exists tax_type text not null default 'PPH',
 add column if not exists tax_direction text not null default 'withholding',
 add column if not exists applies_to text[] not null default array['AR']::text[],
 add column if not exists ar_tax_treatment text not null default 'none',
 add column if not exists ap_tax_treatment text not null default 'none';

do $$ begin
 if not exists(select 1 from pg_constraint where conrelid='public.sales_invoice_deduction_components'::regclass and conname='sales_invoice_deduction_components_tax_type_check') then
  alter table public.sales_invoice_deduction_components add constraint sales_invoice_deduction_components_tax_type_check check(tax_type in ('PPN','PPH','OTHER'));
 end if;
 if not exists(select 1 from pg_constraint where conrelid='public.sales_invoice_deduction_components'::regclass and conname='sales_invoice_deduction_components_tax_direction_check') then
  alter table public.sales_invoice_deduction_components add constraint sales_invoice_deduction_components_tax_direction_check check(tax_direction in ('output','input','withholding','collection'));
 end if;
 if not exists(select 1 from pg_constraint where conrelid='public.sales_invoice_deduction_components'::regclass and conname='sales_invoice_deduction_components_applies_to_check') then
  alter table public.sales_invoice_deduction_components add constraint sales_invoice_deduction_components_applies_to_check check(cardinality(applies_to) between 1 and 2 and applies_to <@ array['AR','AP']::text[]);
 end if;
 if not exists(select 1 from pg_constraint where conrelid='public.sales_invoice_deduction_components'::regclass and conname='sales_invoice_deduction_components_ar_treatment_check') then
  alter table public.sales_invoice_deduction_components add constraint sales_invoice_deduction_components_ar_treatment_check check(ar_tax_treatment in ('add','withhold','none'));
 end if;
 if not exists(select 1 from pg_constraint where conrelid='public.sales_invoice_deduction_components'::regclass and conname='sales_invoice_deduction_components_ap_treatment_check') then
  alter table public.sales_invoice_deduction_components add constraint sales_invoice_deduction_components_ap_treatment_check check(ap_tax_treatment in ('add','withhold','none'));
 end if;
end $$;

-- Preserve legacy PPH rows and infer treatment only from their current direction/applicability.
update public.sales_invoice_deduction_components
set ar_tax_treatment=case when 'AR'=any(applies_to) and tax_direction in ('output','collection') then 'add' when 'AR'=any(applies_to) and tax_direction='withholding' then 'withhold' else 'none' end,
    ap_tax_treatment=case when 'AP'=any(applies_to) and tax_direction='input' then 'add' when 'AP'=any(applies_to) and tax_direction='withholding' then 'withhold' else 'none' end;

-- Global master: abort rather than merge same-tenant duplicate codes.
do $$ begin
 if exists(select 1 from public.sales_invoice_deduction_components group by tenant_id,upper(code) having count(*)>1) then
  raise exception 'Duplicate tax codes exist within a tenant; reconcile before global uniqueness.';
 end if;
end $$;
drop index if exists public.sales_invoice_deduction_components_tenant_customer_code_uq;
create unique index if not exists sales_invoice_deduction_components_tenant_code_uq on public.sales_invoice_deduction_components(tenant_id,upper(code));
create unique index if not exists sales_invoice_deduction_components_tenant_id_id_uidx on public.sales_invoice_deduction_components(tenant_id,id);

create table if not exists public.customer_tax_components(
 id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade,
 customer_id uuid not null, component_id uuid not null, created_at timestamptz not null default now(), created_by uuid references auth.users(id) on delete set null,
 constraint customer_tax_components_customer_fk foreign key(tenant_id,customer_id) references public.customers(tenant_id,id) on delete cascade,
 constraint customer_tax_components_component_fk foreign key(tenant_id,component_id) references public.sales_invoice_deduction_components(tenant_id,id) on delete cascade,
 constraint customer_tax_components_unique unique(tenant_id,customer_id,component_id)
);
create table if not exists public.supplier_tax_components(
 id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade,
 supplier_id uuid not null, component_id uuid not null, created_at timestamptz not null default now(), created_by uuid references auth.users(id) on delete set null,
 constraint supplier_tax_components_supplier_fk foreign key(tenant_id,supplier_id) references public.suppliers(tenant_id,id) on delete cascade,
 constraint supplier_tax_components_component_fk foreign key(tenant_id,component_id) references public.sales_invoice_deduction_components(tenant_id,id) on delete cascade,
 constraint supplier_tax_components_unique unique(tenant_id,supplier_id,component_id)
);
create index if not exists customer_tax_components_customer_idx on public.customer_tax_components(tenant_id,customer_id);
create index if not exists supplier_tax_components_supplier_idx on public.supplier_tax_components(tenant_id,supplier_id);
alter table public.customer_tax_components enable row level security;
alter table public.supplier_tax_components enable row level security;

drop policy if exists customer_tax_components_tenant_member_all on public.customer_tax_components;
create policy customer_tax_components_tenant_member_all on public.customer_tax_components for all to authenticated
using(exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id where m.user_id=(select auth.uid()) and m.tenant_id=customer_tax_components.tenant_id and m.is_active=true and t.status='active'))
with check(exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id where m.user_id=(select auth.uid()) and m.tenant_id=customer_tax_components.tenant_id and m.is_active=true and t.status='active'));
drop policy if exists supplier_tax_components_tenant_member_all on public.supplier_tax_components;
create policy supplier_tax_components_tenant_member_all on public.supplier_tax_components for all to authenticated
using(exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id where m.user_id=(select auth.uid()) and m.tenant_id=supplier_tax_components.tenant_id and m.is_active=true and t.status='active'))
with check(exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id where m.user_id=(select auth.uid()) and m.tenant_id=supplier_tax_components.tenant_id and m.is_active=true and t.status='active'));

insert into public.customer_tax_components(tenant_id,customer_id,component_id,created_by)
select tenant_id,customer_id,id,created_by from public.sales_invoice_deduction_components where customer_id is not null
on conflict(tenant_id,customer_id,component_id) do nothing;

alter table public.sales_orders add column if not exists tax_additions_amount numeric not null default 0, add column if not exists tax_deductions_amount numeric not null default 0;
alter table public.purchase_payment_requests add column if not exists tax_withheld_amount numeric not null default 0, add column if not exists tax_added_amount numeric not null default 0, add column if not exists net_paid_amount numeric not null default 0;
alter table public.purchase_requests add column if not exists ap_tax_enabled boolean not null default false, add column if not exists ap_tax_component_ids uuid[] not null default array[]::uuid[];
create unique index if not exists purchase_payment_requests_tenant_id_id_uidx on public.purchase_payment_requests(tenant_id,id);

create table if not exists public.sales_order_tax_lines(
 id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade,
 sales_order_id uuid not null, component_id uuid not null, code_snapshot text not null, name_snapshot text not null,
 tax_type text not null check(tax_type in ('PPN','PPH','OTHER')), tax_direction text not null check(tax_direction in ('output','input','withholding','collection')),
 ar_tax_treatment text not null default 'none' check(ar_tax_treatment in ('add','withhold','none')),
 ap_tax_treatment text not null default 'none' check(ap_tax_treatment in ('add','withhold','none')),
 calculation_method text not null check(calculation_method in ('percent','fixed')), calculation_value numeric not null check(calculation_value>=0),
 base_amount numeric not null check(base_amount>=0), tax_amount numeric not null check(tax_amount>=0),
 created_at timestamptz not null default now(), created_by uuid references auth.users(id) on delete set null,
 constraint sales_order_tax_lines_order_fk foreign key(tenant_id,sales_order_id) references public.sales_orders(tenant_id,id) on delete cascade,
 constraint sales_order_tax_lines_component_fk foreign key(tenant_id,component_id) references public.sales_invoice_deduction_components(tenant_id,id) on delete restrict,
 constraint sales_order_tax_lines_unique unique(tenant_id,sales_order_id,component_id)
);
create table if not exists public.purchase_payment_tax_lines(
 id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade,
 purchase_payment_request_id uuid not null, component_id uuid not null, code_snapshot text not null, name_snapshot text not null,
 tax_type text not null check(tax_type in ('PPN','PPH','OTHER')), tax_direction text not null check(tax_direction in ('withholding','output','input','collection')),
 ar_tax_treatment text not null default 'none' check(ar_tax_treatment in ('add','withhold','none')),
 ap_tax_treatment text not null default 'none' check(ap_tax_treatment in ('add','withhold','none')),
 calculation_method text not null check(calculation_method in ('percent','fixed')), calculation_value numeric not null check(calculation_value>=0),
 base_amount numeric not null check(base_amount>=0), tax_amount numeric not null check(tax_amount>=0),
 created_at timestamptz not null default now(), created_by uuid references auth.users(id) on delete set null,
 constraint purchase_payment_tax_lines_payment_fk foreign key(tenant_id,purchase_payment_request_id) references public.purchase_payment_requests(tenant_id,id) on delete cascade,
 constraint purchase_payment_tax_lines_component_fk foreign key(tenant_id,component_id) references public.sales_invoice_deduction_components(tenant_id,id) on delete restrict,
 constraint purchase_payment_tax_lines_unique unique(tenant_id,purchase_payment_request_id,component_id)
);
create index if not exists sales_order_tax_lines_order_idx on public.sales_order_tax_lines(tenant_id,sales_order_id);
create index if not exists sales_order_tax_lines_component_idx on public.sales_order_tax_lines(tenant_id,component_id);
create index if not exists purchase_payment_tax_lines_payment_idx on public.purchase_payment_tax_lines(tenant_id,purchase_payment_request_id);
alter table public.sales_order_tax_lines enable row level security;
alter table public.purchase_payment_tax_lines enable row level security;

drop policy if exists sales_order_tax_lines_tenant_member_select on public.sales_order_tax_lines;
create policy sales_order_tax_lines_tenant_member_select on public.sales_order_tax_lines for select to authenticated
using(exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id where m.user_id=(select auth.uid()) and m.tenant_id=sales_order_tax_lines.tenant_id and m.is_active=true and t.status='active'));
drop policy if exists purchase_payment_tax_lines_tenant_member_select on public.purchase_payment_tax_lines;
create policy purchase_payment_tax_lines_tenant_member_select on public.purchase_payment_tax_lines for select to authenticated
using(exists(select 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id where m.user_id=(select auth.uid()) and m.tenant_id=purchase_payment_tax_lines.tenant_id and m.is_active=true and t.status='active'));

commit;
