-- The tenant's existing active PPH component was configured for one customer.
-- Convert that exact component to tenant-wide scope so it applies to all customers.
-- Guard against silently creating two active global PPH components.
do $$
declare
  v_tenant uuid;
  v_component uuid;
begin
  select tenant_id, id into v_tenant, v_component
  from public.sales_invoice_deduction_components
  where tenant_id = '2354ed8a-9639-44d1-abf9-eaf6427d52c7'
    and upper(code) = 'PPH'
    and is_active = true
    and customer_id = '182fad1a-42bf-4c6d-9a45-56e3e0185894';

  if v_component is null then
    raise notice 'No matching customer-specific PPH component; no change made.';
  else
    if exists (
      select 1 from public.sales_invoice_deduction_components
      where tenant_id = v_tenant and upper(code) = 'PPH'
        and is_active = true and customer_id is null and id <> v_component
    ) then
      raise exception 'An active global PPH component already exists; review duplicate configuration before conversion.';
    end if;
    update public.sales_invoice_deduction_components
    set customer_id = null, updated_at = now()
    where tenant_id = v_tenant and id = v_component;
  end if;
end $$;
