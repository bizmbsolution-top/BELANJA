begin;

-- Tax labels are tenant-defined (for example PPN, PPh 21, PPh 23,
-- PPh Final, PBB, BPHTB, or local taxes). Treatment is controlled separately
-- by tax_direction, not by the tax label.
alter table public.sales_invoice_deduction_components
  drop constraint if exists sales_invoice_deduction_components_tax_type_check;
alter table public.sales_invoice_deduction_components
  add constraint sales_invoice_deduction_components_tax_type_length_check
  check (length(btrim(tax_type)) between 2 and 40);

alter table public.sales_order_tax_lines
  drop constraint if exists sales_order_tax_lines_tax_type_check;
alter table public.sales_order_tax_lines
  add constraint sales_order_tax_lines_tax_type_length_check
  check (length(btrim(tax_type)) between 2 and 40);

alter table public.purchase_payment_tax_lines
  drop constraint if exists purchase_payment_tax_lines_tax_type_check;
alter table public.purchase_payment_tax_lines
  add constraint purchase_payment_tax_lines_tax_type_length_check
  check (length(btrim(tax_type)) between 2 and 40);

-- AP acceptance and calculation now depend on the accounting treatment
-- (input/withholding), not on a hard-coded PPN/PPH label.
do $$
declare
  v_def text;
  v_old text;
begin
  v_def := pg_get_functiondef(
    'public.pay_purchase_payment_with_audit(uuid,uuid,uuid[])'::regprocedure
  );

  v_old := $old$and ((c.tax_type='PPH' and c.tax_direction='withholding') or (c.tax_type='PPN' and c.tax_direction='input'))$old$;
  if position(v_old in v_def)=0 then
    raise exception 'Expected AP tax validation expression not found; migration stopped safely';
  end if;
  v_def := replace(v_def,v_old,$new$and c.tax_direction in ('withholding','input')$new$);

  v_old := $old$c.tax_type='PPN' and c.tax_direction='input'$old$;
  if position(v_old in v_def)=0 then
    raise exception 'Expected AP input-tax calculation expression not found; migration stopped safely';
  end if;
  v_def := replace(v_def,v_old,$new$c.tax_direction='input'$new$);

  v_old := $old$c.tax_type='PPH' and c.tax_direction='withholding'$old$;
  if position(v_old in v_def)=0 then
    raise exception 'Expected AP withholding calculation expression not found; migration stopped safely';
  end if;
  v_def := replace(v_def,v_old,$new$c.tax_direction='withholding'$new$);

  v_old := $old$case when c.tax_type='PPN' then coalesce(v_receipt.gross_purchase_amount,v_payment.amount) else v_payment.amount end,
    case when c.calculation_method='percent' then round(coalesce(v_receipt.gross_purchase_amount,v_payment.amount)*c.default_value/100,2) else c.default_value end,$old$;
  if position(v_old in v_def)=0 then
    raise exception 'Expected AP tax snapshot base expression not found; migration stopped safely';
  end if;
  v_def := replace(v_def,v_old,$new$case when c.tax_direction='input' then coalesce(v_receipt.gross_purchase_amount,v_payment.amount) else v_payment.amount end,
    case when c.calculation_method='percent' then round((case when c.tax_direction='input' then coalesce(v_receipt.gross_purchase_amount,v_payment.amount) else v_payment.amount end)*c.default_value/100,2) else c.default_value end,$new$);

  execute v_def;
end $$;

commit;
