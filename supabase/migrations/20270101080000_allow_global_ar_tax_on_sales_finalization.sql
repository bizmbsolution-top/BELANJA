begin;

do $migration$
declare
  v_definition text;
  v_old text := $old$
  if exists (
    select 1 from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
    where not exists (
      select 1 from public.customer_tax_components a
      join public.sales_invoice_deduction_components c on c.tenant_id=a.tenant_id and c.id=a.component_id
      where a.tenant_id=v_order.tenant_id and a.customer_id=v_order.customer_id
        and a.component_id=selected.id and c.is_active and c.applies_to @> array['AR']::text[]
        and c.ar_tax_treatment in ('add','withhold')
    )
  ) then raise exception 'Selected tax is not active or is not assigned to this customer for AR'; end if;
$old$;
  v_new text := $new$
  if exists (
    select 1 from unnest(coalesce(p_tax_component_ids,array[]::uuid[])) selected(id)
    where not exists (
      select 1
      from public.sales_invoice_deduction_components c
      where c.tenant_id=v_order.tenant_id
        and c.id=selected.id
        and c.is_active=true
        and c.applies_to @> array['AR']::text[]
        and c.code in ('PPN','PPH21','PPH23','PPH4(2)','PPNBM','BM')
        and c.ar_tax_treatment in ('add','withhold')
        and (
          c.customer_id is null
          or (
            c.customer_id=v_order.customer_id
            and exists (
              select 1 from public.customer_tax_components a
              where a.tenant_id=v_order.tenant_id
                and a.customer_id=v_order.customer_id
                and a.component_id=c.id
            )
          )
        )
    )
  ) then raise exception 'Selected tax is not active or available for this customer for AR'; end if;
$new$;
begin
  select pg_get_functiondef(
    'public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer,uuid[])'::regprocedure
  ) into v_definition;

  if position(v_old in v_definition)=0 then
    raise exception 'Expected legacy customer-tax validation was not found; migration stopped safely.';
  end if;

  v_definition := replace(v_definition,v_old,v_new);
  execute v_definition;
end
$migration$;

commit;