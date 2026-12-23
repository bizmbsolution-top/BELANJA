begin;
create index if not exists customer_tax_components_component_idx on public.customer_tax_components(tenant_id,component_id);
create index if not exists customer_tax_components_created_by_idx on public.customer_tax_components(created_by) where created_by is not null;
create index if not exists supplier_tax_components_component_idx on public.supplier_tax_components(tenant_id,component_id);
create index if not exists supplier_tax_components_created_by_idx on public.supplier_tax_components(created_by) where created_by is not null;
create index if not exists purchase_payment_tax_lines_component_idx on public.purchase_payment_tax_lines(tenant_id,component_id);
commit;