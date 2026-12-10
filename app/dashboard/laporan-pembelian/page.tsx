import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import PurchaseReport, { type PurchaseReportRequest, type PurchaseReportReceipt, type PurchaseReportPayment } from "./report";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function PurchaseReportPage() {
  const actor = await requireAnyRole(["Finance", "Management"]);
  const db = createAdminClient();
  const [
    { data: requests, error: requestError },
    { data: suppliers, error: supplierError },
    { data: projects, error: projectError },
    { data: warehouses, error: warehouseError },
    { data: categories, error: categoryError },
  ] = await Promise.all([
    db.from("purchase_requests").select("*").eq("tenant_id", actor.tenantId).order("request_date", { ascending: false }).limit(1000),
    db.from("suppliers").select("id,code,name").eq("tenant_id", actor.tenantId),
    db.from("projects").select("id,code,name").eq("tenant_id", actor.tenantId),
    db.from("warehouses").select("id,code,name").eq("tenant_id", actor.tenantId),
    db.from("purchase_categories").select("id,code,name").eq("tenant_id", actor.tenantId),
  ]);
  if (requestError || supplierError || projectError || warehouseError || categoryError) {
    throw new Error("Data dasar Laporan Pembelian gagal dimuat.");
  }
  const requestRows = (requests ?? []) as PurchaseReportRequest[];
  const requestIds = requestRows.map(row => row.id);
  const { data: receipts, error: receiptError } = requestIds.length
    ? await db.from("purchase_receipts").select("*").eq("tenant_id", actor.tenantId)
        .in("purchase_request_id", requestIds).order("receipt_date", { ascending: false })
    : { data: [], error: null };
  if (receiptError) throw new Error("Data penerimaan Laporan Pembelian gagal dimuat.");
  const receiptRows = (receipts ?? []) as PurchaseReportReceipt[];
  const receiptIds = receiptRows.map(row => row.id);
  const { data: payments, error: paymentError } = receiptIds.length
    ? await db.from("purchase_payment_requests").select("*").eq("tenant_id", actor.tenantId)
        .in("receipt_id", receiptIds).order("requested_at", { ascending: false })
    : { data: [], error: null };
  if (paymentError) throw new Error("Data pembayaran supplier gagal dimuat.");
  const paymentRows = (payments ?? []) as PurchaseReportPayment[];
  const rows = requestRows.map(request => ({
    ...request,
    receipts: receiptRows.filter(receipt => receipt.purchase_request_id === request.id).map(receipt => ({
      ...receipt,
      payments: paymentRows.filter(payment => payment.receipt_id === receipt.id),
    })),
  }));
  return <PurchaseReport requests={rows} suppliers={suppliers ?? []} projects={projects ?? []}
    warehouses={warehouses ?? []} categories={categories ?? []} />;
}
