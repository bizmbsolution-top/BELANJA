begin;

-- The legacy master used customer_id directly. Its customer-specific scope was
-- copied to customer_tax_components in the foundation migration; clear the old
-- scope so the tax definition becomes reusable by AR/AP and other customers.
update public.sales_invoice_deduction_components c
set customer_id = null, updated_at = now()
where c.customer_id is not null
  and exists (
    select 1 from public.customer_tax_components a
    where a.tenant_id = c.tenant_id
      and a.component_id = c.id
      and a.customer_id = c.customer_id
  );

commit;
