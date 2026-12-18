begin;

alter table public.sales_invoice_deduction_components
  add column if not exists ar_tax_treatment text not null default 'none'
    check (ar_tax_treatment in ('add','withhold','none')),
  add column if not exists ap_tax_treatment text not null default 'none'
    check (ap_tax_treatment in ('add','withhold','none'));

alter table public.sales_order_tax_lines
  add column if not exists ar_tax_treatment text not null default 'none'
    check (ar_tax_treatment in ('add','withhold','none')),
  add column if not exists ap_tax_treatment text not null default 'none'
    check (ap_tax_treatment in ('add','withhold','none'));

alter table public.purchase_payment_tax_lines
  add column if not exists ar_tax_treatment text not null default 'none'
    check (ar_tax_treatment in ('add','withhold','none')),
  add column if not exists ap_tax_treatment text not null default 'none'
    check (ap_tax_treatment in ('add','withhold','none'));

-- Backfill existing records using their already-approved legacy direction.
update public.sales_invoice_deduction_components
set ar_tax_treatment = case
      when 'AR'=any(applies_to) and tax_direction in ('output','collection') then 'add'
      when 'AR'=any(applies_to) and tax_direction='withholding' then 'withhold'
      else 'none' end,
    ap_tax_treatment = case
      when 'AP'=any(applies_to) and tax_direction='input' then 'add'
      when 'AP'=any(applies_to) and tax_direction='withholding' then 'withhold'
      else 'none' end;

-- Legacy direction remains populated for older code paths and reports.
-- New calculations use independent AR/AP treatment columns.
do $$
declare
  v_def text;
  v_old text;
begin
  v_def := pg_get_functiondef(
    'public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer,uuid[])'::regprocedure
  );

  v_old := $old$c.tax_direction in ('output','withholding','collection')$old$;
  if position(v_old in v_def)=0 then raise exception 'AR validation expression not found'; end if;
  v_def := replace(v_def,v_old,$new$c.ar_tax_treatment in ('add','withhold')$new$);

  v_old := $old$c.tax_direction in ('output','collection')$old$;
  if position(v_old in v_def)=0 then raise exception 'AR addition expression not found'; end if;
  v_def := replace(v_def,v_old,$new$c.ar_tax_treatment='add'$new$);

  v_old := $old$c.tax_direction='withholding'$old$;
  if position(v_old in v_def)=0 then raise exception 'AR withholding expression not found'; end if;
  v_def := replace(v_def,v_old,$new$c.ar_tax_treatment='withhold'$new$);

  v_old := $old$c.tax_type='PPH' and c.tax_direction='withholding'$old$;
  if position(v_old in v_def)>0 then
    v_def := replace(v_def,v_old,$new$c.code in ('PPH22','PPH23','PPH4(2)') and c.ar_tax_treatment='withhold'$new$);
  end if;
  v_old := $old$where c.tax_type='PPH' and c.tax_direction='withholding' and c.calculation_method='percent'$old$;
  if position(v_old in v_def)>0 then
    v_def := replace(v_def,v_old,$new$where c.code in ('PPH22','PPH23','PPH4(2)') and c.ar_tax_treatment='withhold' and c.calculation_method='percent'$new$);
  end if;

  execute v_def;
end $$;

do $$
declare
  v_def text;
  v_old text;
begin
  v_def := pg_get_functiondef(
    'public.pay_purchase_payment_with_audit(uuid,uuid,uuid[])'::regprocedure
  );

  v_old := $old$c.tax_direction in ('withholding','input')$old$;
  if position(v_old in v_def)=0 then raise exception 'AP validation expression not found'; end if;
  v_def := replace(v_def,v_old,$new$c.ap_tax_treatment in ('add','withhold')$new$);

  v_old := $old$c.tax_direction='input'$old$;
  if position(v_old in v_def)=0 then raise exception 'AP addition expression not found'; end if;
  v_def := replace(v_def,v_old,$new$c.ap_tax_treatment='add'$new$);

  v_old := $old$c.tax_direction='withholding'$old$;
  if position(v_old in v_def)=0 then raise exception 'AP withholding expression not found'; end if;
  v_def := replace(v_def,v_old,$new$c.ap_tax_treatment='withhold'$new$);

  v_old := $old$case when c.tax_direction='input' then coalesce(v_receipt.gross_purchase_amount,v_payment.amount) else v_payment.amount end$old$;
  if position(v_old in v_def)>0 then
    v_def := replace(v_def,v_old,$new$case when c.ap_tax_treatment='add' then coalesce(v_receipt.gross_purchase_amount,v_payment.amount) else v_payment.amount end$new$);
  end if;

  execute v_def;
end $$;

commit;