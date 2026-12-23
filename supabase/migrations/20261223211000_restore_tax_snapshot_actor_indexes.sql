begin;
create index if not exists sales_order_tax_lines_created_by_idx on public.sales_order_tax_lines(created_by) where created_by is not null;
create index if not exists purchase_payment_tax_lines_created_by_idx on public.purchase_payment_tax_lines(created_by) where created_by is not null;
commit;