alter table public.sales_order_documents
  drop constraint if exists sales_order_documents_document_type_check;

alter table public.sales_order_documents
  add constraint sales_order_documents_document_type_check
  check (document_type in ('buyer_ba','buyer_receipt_photo'));