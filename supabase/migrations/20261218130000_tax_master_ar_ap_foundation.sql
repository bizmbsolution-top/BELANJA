begin;

-- Evolve the existing invoice deduction master into the tenant-wide tax master.
alter table public.sales_invoice_deduction_components
  add column if not exists tax_type text not null default 'PPH',
  add column if not exists tax_direction text not null default 'withholding',
  add column if not exists applies_to text[] not null default array['AR']::text[];

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'sales_invoice_deduction_components_tax_type_check') then
    alter table public.sales_invoice_deduction_components
      add constraint sales_invoice_deduction_components_tax_type_check
      check (tax_type in ('PPN','PPH','OTHER'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sales_invoice_deduction_components_tax_direction_check') then
    alter table public.sales_invoice_deduction_components
      add constraint sales_invoice_deduction_components_tax_direction_check
      check (tax_direction in ('output','input','withholding','collection'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sales_invoice_deduction_components_applies_to_check') then
    alter table public.sales_invoice_deduction_components
      add constraint sales_invoice_deduction_components_applies_to_check
      check (
        cardinality(applies_to) between 1 and 2
        and applies_to <@ array['AR','AP']::text[]
      );
  end if;
end $$;

-- Composite unique keys allow tenant-safe foreign keys from assignment tables.
create unique index if not exists sales_invoice_deduction_components_tenant_id_id_uidx
  on public.sales_invoice_deduction_components(tenant_id,id);
create unique index if not exists customers_tenant_id_id_uidx
  on public.customers(tenant_id,id);
create unique index if not exists suppliers_tenant_id_id_uidx
  on public.suppliers(tenant_id,id);

create table if not exists public.customer_tax_components (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid not null,
  component_id uuid not null,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint customer_tax_components_customer_fk
    foreign key (tenant_id,customer_id) references public.customers(tenant_id,id) on delete cascade,
  constraint customer_tax_components_component_fk
    foreign key (tenant_id,component_id) references public.sales_invoice_deduction_components(tenant_id,id) on delete cascade,
  constraint customer_tax_components_unique unique (tenant_id,customer_id,component_id)
);

create table if not exists public.supplier_tax_components (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  supplier_id uuid not null,
  component_id uuid not null,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  constraint supplier_tax_components_supplier_fk
    foreign key (tenant_id,supplier_id) references public.suppliers(tenant_id,id) on delete cascade,
  constraint supplier_tax_components_component_fk
    foreign key (tenant_id,component_id) references public.sales_invoice_deduction_components(tenant_id,id) on delete cascade,
  constraint supplier_tax_components_unique unique (tenant_id,supplier_id,component_id)
);

create index if not exists customer_tax_components_customer_idx
  on public.customer_tax_components(tenant_id,customer_id);
create index if not exists supplier_tax_components_supplier_idx
  on public.supplier_tax_components(tenant_id,supplier_id);

alter table public.customer_tax_components enable row level security;
alter table public.supplier_tax_components enable row level security;

drop policy if exists customer_tax_components_tenant_member_all on public.customer_tax_components;
create policy customer_tax_components_tenant_member_all
  on public.customer_tax_components for all to authenticated
  using (exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id
    where m.user_id=(select auth.uid()) and m.tenant_id=customer_tax_components.tenant_id
      and m.is_active=true and t.status='active'
  ))
  with check (exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id
    where m.user_id=(select auth.uid()) and m.tenant_id=customer_tax_components.tenant_id
      and m.is_active=true and t.status='active'
  ));

drop policy if exists supplier_tax_components_tenant_member_all on public.supplier_tax_components;
create policy supplier_tax_components_tenant_member_all
  on public.supplier_tax_components for all to authenticated
  using (exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id
    where m.user_id=(select auth.uid()) and m.tenant_id=supplier_tax_components.tenant_id
      and m.is_active=true and t.status='active'
  ))
  with check (exists (
    select 1 from public.tenant_memberships m
    join public.tenants t on t.id=m.tenant_id
    where m.user_id=(select auth.uid()) and m.tenant_id=supplier_tax_components.tenant_id
      and m.is_active=true and t.status='active'
  ));

-- Preserve the current customer-specific PPh setup in the new assignment model.
insert into public.customer_tax_components(tenant_id,customer_id,component_id,created_by)
select c.tenant_id,c.customer_id,c.id,c.created_by
from public.sales_invoice_deduction_components c
where c.customer_id is not null
on conflict (tenant_id,customer_id,component_id) do nothing;

commit;
