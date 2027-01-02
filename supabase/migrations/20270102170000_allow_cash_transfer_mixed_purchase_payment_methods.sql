begin;
alter table public.purchase_payment_requests
  drop constraint if exists purchase_payment_requests_payment_method_check;
alter table public.purchase_payment_requests
  add constraint purchase_payment_requests_payment_method_check
  check (
    payment_method is null
    or payment_method in ('Tunai','Transfer','Campuran','Supplier Credit')
  );
commit;