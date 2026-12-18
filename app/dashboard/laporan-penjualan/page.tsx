import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import SalesReport, { type SalesReportOrder, type SalesReportReceipt } from "./report";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function SalesReportPage() {
  const actor = await requireAnyRole(["Finance", "Management"]);
  const db = createAdminClient();
  const [
    { data: orders, error: orderError },
    { data: receipts, error: receiptError },
    { data: customers, error: customerError },
    { data: projects, error: projectError },
  ] = await Promise.all([
    db.from("sales_orders")
      .select("id,code,customer_id,project_id,status,final_amount,ba_number,ba_date,dispatched_weight_kg,received_weight_kg,dispatched_purchase_cost,pph_rate,pph_amount,tax_additions_amount,tax_deductions_amount,initial_ar_amount,due_date")
      .eq("tenant_id", actor.tenantId).eq("status", "Selesai").not("ba_number", "is", null)
      .order("ba_date", { ascending: false }).limit(1000),
    db.from("sales_order_receipts")
      .select("id,sales_order_id,amount,received_at,payment_method,payment_reference,notes")
      .eq("tenant_id", actor.tenantId).order("received_at", { ascending: false }).limit(5000),
    db.from("customers").select("id,name").eq("tenant_id", actor.tenantId),
    db.from("projects").select("id,code,name").eq("tenant_id", actor.tenantId),
  ]);
  if (orderError || receiptError || customerError || projectError) {
    throw new Error("Data Laporan Penjualan gagal dimuat. Periksa struktur data laporan.");
  }
  const orderIds = (orders ?? []).map(row => row.id);
  const { data: allocations, error: allocationError } = orderIds.length
    ? await db.from("sales_order_lot_allocations")
        .select("sales_order_id,allocated_purchase_cost")
        .eq("tenant_id", actor.tenantId).in("sales_order_id", orderIds)
    : { data: [], error: null };
  if (allocationError) throw new Error("Data HPP lot terjual gagal dimuat.");
  const { data: taxLines, error: taxLineError } = orderIds.length
    ? await db.from("sales_order_tax_lines")
        .select("id,sales_order_id,code_snapshot,name_snapshot,tax_type,tax_direction,ar_tax_treatment,calculation_method,calculation_value,base_amount,tax_amount")
        .eq("tenant_id", actor.tenantId).in("sales_order_id", orderIds)
    : { data: [], error: null };
  if (taxLineError) throw new Error("Rincian pajak penjualan gagal dimuat.");
  const hppByOrder = new Map<string, number>();
  for (const row of allocations ?? []) {
    hppByOrder.set(row.sales_order_id, (hppByOrder.get(row.sales_order_id) ?? 0) + Number(row.allocated_purchase_cost ?? 0));
  }
  const receiptRows = (receipts ?? []) as SalesReportReceipt[];
  const rows = ((orders ?? []) as SalesReportOrder[]).map(order => ({
    ...order,
    hpp: hppByOrder.get(order.id) ?? Number(order.dispatched_purchase_cost ?? 0),
    receipts: receiptRows.filter(receipt => receipt.sales_order_id === order.id),
  }));
  return <SalesReport orders={rows} customers={customers ?? []} projects={projects ?? []} taxLines={taxLines ?? []} />;
}
