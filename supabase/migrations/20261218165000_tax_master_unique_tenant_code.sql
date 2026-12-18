create unique index if not exists sales_invoice_deduction_components_tenant_code_uidx
  on public.sales_invoice_deduction_components(tenant_id,upper(code));
