begin;

revoke execute on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer,uuid[]) from public, anon, authenticated;
grant execute on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer,uuid[]) to service_role;

revoke execute on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer) from public, anon, authenticated;
grant execute on function public.finalize_sales_order_with_audit(uuid,uuid,numeric,numeric,text,numeric,text,date,text,integer) to service_role;

revoke execute on function public.pay_purchase_payment_with_audit(uuid,uuid,uuid[]) from public, anon, authenticated;
grant execute on function public.pay_purchase_payment_with_audit(uuid,uuid,uuid[]) to service_role;

revoke execute on function public.pay_purchase_payment_with_audit(uuid,uuid) from public, anon, authenticated;
grant execute on function public.pay_purchase_payment_with_audit(uuid,uuid) to service_role;

-- The original composite unique constraint already covers this key.
drop index if exists public.sales_orders_tenant_id_id_uidx;

commit;
