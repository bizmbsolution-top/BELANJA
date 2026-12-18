begin;

alter table public.sales_orders
  drop constraint if exists sales_orders_ar_amounts_check;

alter table public.sales_orders
  add constraint sales_orders_ar_amounts_check check (
    (
      initial_ar_amount is null
      and pph_component_id is null
      and pph_rate is null
      and pph_amount is null
      and due_date is null
      and payment_terms_days is null
    )
    or
    (
      initial_ar_amount is not null
      and initial_ar_amount >= 0
      and final_amount is not null
      and due_date is not null
      and ba_date is not null
      and payment_terms_days is not null
      and due_date = ba_date + payment_terms_days
      and (
        (
          pph_component_id is null
          and pph_rate is null
          and pph_amount is null
          and initial_ar_amount = round(final_amount, 2)
        )
        or
        (
          pph_component_id is not null
          and pph_rate is not null
          and pph_rate between 0 and 100
          and pph_amount is not null
          and pph_amount >= 0
          and pph_amount <= final_amount
          and initial_ar_amount = round(final_amount - pph_amount, 2)
          and pph_amount = round(final_amount * pph_rate / 100, 2)
        )
      )
    )
  );

commit;
