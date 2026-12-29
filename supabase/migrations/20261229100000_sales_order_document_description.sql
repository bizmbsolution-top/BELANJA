alter table public.sales_order_documents
  add column if not exists description text;

alter table public.sales_order_documents
  drop constraint if exists sales_order_documents_description_check;

alter table public.sales_order_documents
  add constraint sales_order_documents_description_check
  check (description is null or length(description) <= 1000);

comment on column public.sales_order_documents.description is
  'Optional note describing the uploaded sales order evidence document.';
