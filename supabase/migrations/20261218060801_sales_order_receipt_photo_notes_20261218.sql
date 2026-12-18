begin;
alter table public.sales_order_documents
  add column if not exists description text;
alter table public.sales_order_documents
  drop constraint if exists sales_order_documents_document_type_check;
alter table public.sales_order_documents
  add constraint sales_order_documents_document_type_check
  check (document_type in ('buyer_ba','buyer_receipt_photo'));
alter table public.sales_order_documents
  drop constraint if exists sales_order_documents_description_length;
alter table public.sales_order_documents
  add constraint sales_order_documents_description_length
  check (description is null or length(description) <= 500);
create index if not exists sales_order_documents_order_type_idx
  on public.sales_order_documents(sales_order_id, document_type, created_at desc);
commit;