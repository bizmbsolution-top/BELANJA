-- Align the tenant tax master with the six approved trading tax codes.
-- Existing transaction snapshots and legacy PPH rows are intentionally preserved.
-- New codes are inactive with a zero rate until a tenant owner configures the correct rate.

insert into public.sales_invoice_deduction_components (
  tenant_id,
  customer_id,
  code,
  name,
  tax_type,
  tax_direction,
  applies_to,
  ar_tax_treatment,
  ap_tax_treatment,
  calculation_method,
  default_value,
  is_active,
  sort_order,
  notes
)
select
  t.id,
  null,
  tax.code,
  tax.name,
  tax.tax_type,
  tax.tax_direction,
  array['AR','AP']::text[],
  tax.treatment,
  tax.treatment,
  'percent',
  0,
  false,
  tax.sort_order,
  'Tarif perlu dikonfigurasi dan diaktifkan oleh Superadmin sebelum digunakan.'
from public.tenants t
cross join (
  values
    ('PPN',      'Pajak Pertambahan Nilai',             'PPN',   'output',     'add',      10),
    ('PPH21',    'PPh Pasal 21',                        'PPH',   'withholding','withhold', 20),
    ('PPH23',    'PPh Pasal 23',                        'PPH',   'withholding','withhold', 30),
    ('PPH4(2)',  'PPh Final Pasal 4 ayat (2)',          'PPH',   'withholding','withhold', 40),
    ('PPNBM',    'Pajak Penjualan atas Barang Mewah',   'OTHER', 'output',     'add',      50),
    ('BM',       'Bea Masuk',                           'OTHER', 'output',     'add',      60)
) as tax(code,name,tax_type,tax_direction,treatment,sort_order)
where not exists (
  select 1
  from public.sales_invoice_deduction_components existing
  where existing.tenant_id = t.id
    and upper(existing.code) = upper(tax.code)
    and existing.customer_id is null
);

