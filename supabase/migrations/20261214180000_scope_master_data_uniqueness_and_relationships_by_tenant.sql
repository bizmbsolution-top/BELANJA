-- Scope master-data uniqueness and key relationships to tenant boundaries.
-- Preflight on 2026-12-14 confirmed no duplicate tenant/code or tenant/name groups,
-- and no cross-tenant rows in the affected relationships.

begin;
alter table public.customers drop constraint if exists customers_code_key;
alter table public.customers add constraint customers_tenant_code_key unique (tenant_id, code);
alter table public.expense_categories drop constraint if exists expense_categories_code_key;
alter table public.expense_categories add constraint expense_categories_tenant_code_key unique (tenant_id, code);
alter table public.projects drop constraint if exists projects_code_key;
alter table public.projects add constraint projects_tenant_code_key unique (tenant_id, code);
alter table public.purchase_categories drop constraint if exists purchase_categories_code_key;
alter table public.purchase_categories add constraint purchase_categories_tenant_code_key unique (tenant_id, code);
alter table public.sales_expense_masters drop constraint if exists sales_expense_masters_code_key;
alter table public.sales_expense_masters add constraint sales_expense_masters_tenant_code_key unique (tenant_id, code);
alter table public.suppliers drop constraint if exists suppliers_code_key;
alter table public.suppliers add constraint suppliers_tenant_code_key unique (tenant_id, code);
alter table public.units_of_measure drop constraint if exists units_of_measure_code_key;
alter table public.units_of_measure add constraint units_of_measure_tenant_code_key unique (tenant_id, code);
alter table public.warehouses drop constraint if exists warehouses_code_key;
alter table public.warehouses add constraint warehouses_tenant_code_key unique (tenant_id, code);

drop index if exists public.projects_name_lower_uidx;
create unique index projects_tenant_name_lower_uidx on public.projects (tenant_id, lower(name));
drop index if exists public.warehouses_name_lower_uidx;
create unique index warehouses_tenant_name_lower_uidx on public.warehouses (tenant_id, lower(name));

create unique index if not exists customers_tenant_id_id_uidx on public.customers (tenant_id, id);
create unique index if not exists warehouses_tenant_id_id_uidx on public.warehouses (tenant_id, id);

alter table public.warehouse_projects drop constraint if exists warehouse_projects_warehouse_id_fkey;
alter table public.warehouse_projects drop constraint if exists warehouse_projects_project_id_fkey;
alter table public.warehouse_projects
 add constraint warehouse_projects_tenant_warehouse_fkey foreign key (tenant_id, warehouse_id) references public.warehouses (tenant_id, id) on delete cascade,
 add constraint warehouse_projects_tenant_project_fkey foreign key (tenant_id, project_id) references public.projects (tenant_id, id) on delete restrict;

alter table public.customer_warehouse_addresses drop constraint if exists customer_warehouse_addresses_customer_id_fkey;
alter table public.customer_warehouse_addresses
 add constraint customer_warehouse_addresses_tenant_customer_fkey foreign key (tenant_id, customer_id) references public.customers (tenant_id, id) on delete cascade;

alter table public.sales_invoice_deduction_components drop constraint if exists sales_invoice_deduction_components_customer_id_fkey;
alter table public.sales_invoice_deduction_components
 add constraint sales_invoice_deduction_components_tenant_customer_fkey foreign key (tenant_id, customer_id) references public.customers (tenant_id, id) on delete restrict;
alter table public.sales_invoice_deduction_components drop constraint if exists sales_invoice_deduction_components_code_customer_key;
drop index if exists public.sales_invoice_deduction_components_customer_code_uq;
create unique index sales_invoice_deduction_components_tenant_customer_code_uq
 on public.sales_invoice_deduction_components (tenant_id, coalesce(customer_id, '00000000-0000-0000-0000-000000000000'::uuid), upper(code));
commit;
