-- Match sales draft stock validation to the tested Restore behavior.
-- Draft allocations are planning data only and must not reserve inventory.
-- Stock is consumed only when the sales order is dispatched.
-- This migration changes no business rows.

begin;

create or replace function public.enforce_sales_allocation_excludes_quarantine()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_lot public.inventory_lots%rowtype;
  v_order_status text;
  v_stock numeric;
  v_quarantine numeric;
begin
  select * into v_lot
  from public.inventory_lots
  where id = new.lot_id
  for update;

  if not found then
    raise exception 'Inventory Lot tidak ditemukan';
  end if;

  select status into v_order_status
  from public.sales_orders
  where id = new.sales_order_id
    and tenant_id = new.tenant_id;

  if v_order_status is distinct from 'Draft' then
    raise exception 'Alokasi hanya dapat dibuat untuk Draft Penjualan';
  end if;

  select coalesce(sum(
    case
      when movement_type in ('sale_dispatch', 'issue', 'transfer_out', 'purchase_return') then -weight_kg
      else weight_kg
    end
  ), 0)
  into v_stock
  from public.inventory_movements
  where tenant_id = new.tenant_id
    and lot_id = new.lot_id;

  select coalesce(sum(greatest(
    quarantined_weight_kg - returned_weight_kg - released_weight_kg, 0
  )), 0)
  into v_quarantine
  from public.inventory_lot_quarantines
  where tenant_id = new.tenant_id
    and lot_id = new.lot_id
    and status = 'Active';

  if v_lot.is_problematic then
    v_quarantine := greatest(v_quarantine, v_stock);
  end if;

  -- Draft allocations do not reserve stock. Each allocation is checked
  -- against current normal stock; dispatch performs the actual stock deduction.
  if new.allocated_weight_kg > greatest(v_stock - v_quarantine, 0) + 0.0001 then
    raise exception 'Stok normal Lot tidak mencukupi setelah dikurangi Karantina';
  end if;

  return new;
end;
$function$;

commit;
