import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import CustomerManager, { type Customer, type CustomerHistoryData } from "./customer-manager";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function PelangganPage() {
  const actor = await requireAnyRole(["Sales", "Management"]);
  const db = createAdminClient();
  const { data, error } = await db.from("customers")
    .select("id,code,name,phone,email,billing_address,notes,is_active,created_at,customer_warehouse_addresses(id,label,address,is_active,tenant_id)")
    .eq("tenant_id", actor.tenantId).order("name").limit(500);
  if (error) throw new Error("Data pelanggan gagal dimuat.");
  const customers = (data ?? []).map(c => ({
    ...c,
    warehouse_addresses: (c.customer_warehouse_addresses ?? []).filter(a => a.is_active && a.tenant_id === actor.tenantId),
  })) as Customer[];
  const ids = customers.map(c => c.id);
  const [{ data: orders, error: orderError }, { data: receipts, error: receiptError }, { data: projects, error: projectError }] = ids.length
    ? await Promise.all([
        db.from("sales_orders").select("id,code,customer_id,project_id,status,destination,sale_price_per_kg,dispatched_weight_kg,dispatched_purchase_cost,dispatched_at,received_weight_kg,final_price_per_kg,final_amount,ba_number,ba_date,pph_rate,pph_amount,tax_additions_amount,tax_deductions_amount,initial_ar_amount,due_date,created_at").eq("tenant_id", actor.tenantId).in("customer_id", ids).order("created_at", { ascending: false }).limit(3000),
        db.from("sales_order_receipts").select("id,sales_order_id,amount,received_at,payment_method,payment_reference,notes").eq("tenant_id", actor.tenantId).order("received_at", { ascending: false }).limit(5000),
        db.from("projects").select("id,code,name").eq("tenant_id", actor.tenantId),
      ])
    : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }];
  if (orderError || receiptError || projectError) throw new Error("Histori transaksi pelanggan gagal dimuat.");
  const orderIds = (orders ?? []).map(o => o.id);
  const { data: allocations, error: allocationError } = orderIds.length
    ? await db.from("sales_order_lot_allocations").select("sales_order_id,allocated_purchase_cost").eq("tenant_id", actor.tenantId).in("sales_order_id", orderIds)
    : { data: [], error: null };
  if (allocationError) throw new Error("Data HPP penjualan pelanggan gagal dimuat.");
  const history: CustomerHistoryData[] = customers.map(customer => ({
    customerId: customer.id,
    orders: (orders ?? []).filter(o => o.customer_id === customer.id).map(o => ({
      ...o,
      hpp: (allocations ?? []).filter(a => a.sales_order_id === o.id).reduce((n, a) => n + Number(a.allocated_purchase_cost ?? 0), 0) || Number(o.dispatched_purchase_cost ?? 0),
    })),
    receipts: (receipts ?? []).filter(r => (orders ?? []).some(o => o.id === r.sales_order_id && o.customer_id === customer.id)),
    projects: projects ?? [],
  }));
  return <CustomerManager initialCustomers={customers} history={history} canEdit={actor.tenantRole === "superadmin" || actor.roles.includes("Sales")} />;
}
