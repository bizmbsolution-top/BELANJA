begin;
do $$
declare v_def text; v_old text;
begin
  v_def := pg_get_functiondef('public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer,uuid[])'::regprocedure);
  v_old := $old$tenant_id,sales_order_id,component_id,code_snapshot,name_snapshot,tax_type,tax_direction,
    calculation_method,calculation_value,base_amount,tax_amount,created_by$old$;
  if position(v_old in v_def)=0 then raise exception 'AR tax snapshot insert column list not found'; end if;
  v_def := replace(v_def,v_old,$new$tenant_id,sales_order_id,component_id,code_snapshot,name_snapshot,tax_type,tax_direction,
    ar_tax_treatment,ap_tax_treatment,calculation_method,calculation_value,base_amount,tax_amount,created_by$new$);
  v_old := $old$c.id,c.code,c.name,c.tax_type,c.tax_direction,
    c.calculation_method,c.default_value,v_amount,$old$;
  if position(v_old in v_def)=0 then raise exception 'AR tax snapshot select list not found'; end if;
  v_def := replace(v_def,v_old,$new$c.id,c.code,c.name,c.tax_type,c.tax_direction,
    c.ar_tax_treatment,c.ap_tax_treatment,c.calculation_method,c.default_value,v_amount,$new$);
  execute v_def;
end $$;

do $$
declare v_def text; v_old text;
begin
  v_def := pg_get_functiondef('public.pay_purchase_payment_with_audit(uuid,uuid,uuid[])'::regprocedure);
  v_old := $old$tenant_id,purchase_payment_request_id,component_id,code_snapshot,name_snapshot,tax_type,tax_direction,
    calculation_method,calculation_value,base_amount,tax_amount,created_by$old$;
  if position(v_old in v_def)=0 then raise exception 'AP tax snapshot insert column list not found'; end if;
  v_def := replace(v_def,v_old,$new$tenant_id,purchase_payment_request_id,component_id,code_snapshot,name_snapshot,tax_type,tax_direction,
    ar_tax_treatment,ap_tax_treatment,calculation_method,calculation_value,base_amount,tax_amount,created_by$new$);
  v_old := $old$c.id,c.code,c.name,c.tax_type,c.tax_direction,
    c.calculation_method,c.default_value,$old$;
  if position(v_old in v_def)=0 then raise exception 'AP tax snapshot select list not found'; end if;
  v_def := replace(v_def,v_old,$new$c.id,c.code,c.name,c.tax_type,c.tax_direction,
    c.ar_tax_treatment,c.ap_tax_treatment,c.calculation_method,c.default_value,$new$);
  execute v_def;
end $$;
commit;