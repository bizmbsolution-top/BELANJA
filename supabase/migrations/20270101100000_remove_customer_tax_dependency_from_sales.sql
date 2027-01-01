begin;

-- Sales tax is selected on each transaction. Customer master is not a tax policy.
-- Keep only tenant-wide (customer_id IS NULL) AR tax components available to Sales.

do $migration$
declare
  v_definition text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef(
    'public.create_sales_draft_with_audit(uuid,uuid,uuid,text,numeric,text,jsonb,uuid[])'::regprocedure
  ) into v_definition;

  v_old := $old$
    and (c.customer_id is null or (c.customer_id=p_customer_id and exists(select 1 from public.customer_tax_components l where l.tenant_id=c.tenant_id and l.component_id=c.id and l.customer_id=p_customer_id)));
$old$;
  v_new := $new$
    and c.customer_id is null;
$new$;

  if position(v_old in v_definition)=0 then
    raise exception 'Expected customer-linked tax validation was not found in create_sales_draft_with_audit; migration stopped safely.';
  end if;
  v_definition := replace(v_definition,v_old,v_new);
  execute v_definition;

  select pg_get_functiondef(
    'public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer,uuid[])'::regprocedure
  ) into v_definition;

  v_old := $old$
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
$old$;
  v_new := $new$
        and c.customer_id is null
$new$;

  if position(v_old in v_definition)=0 then
    raise exception 'Expected customer-linked tax validation was not found in finalize_sales_order_with_audit; migration stopped safely.';
  end if;
  v_definition := replace(v_definition,v_old,v_new);
  execute v_definition;
end
$migration$;

commit;
