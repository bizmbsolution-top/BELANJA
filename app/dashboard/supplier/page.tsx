import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import SupplierManager, { type Supplier, type SupplierHistoryData, type SupplierBankAccount } from "./supplier-manager";

const SUPPLIER_ROLES = ["Procurement", "Cashier", "Finance", "Management"] as const;

export default async function SupplierPage() {
  const context = await requireAnyRole(SUPPLIER_ROLES);
  const admin = createAdminClient();
  const tenantId = context.tenantId;
  const canManageSuppliers = context.tenantRole === "superadmin" || context.activeRole === "Procurement";
  const canManageBankAccounts = canManageSuppliers || context.activeRole === "Cashier";

  const { data: supplierRows, error } = await admin
    .from("suppliers")
    .select("id, code, name, contact_person, phone, email, address, notes, is_active")
    .eq("tenant_id", tenantId)
    .order("name", { ascending: true })
    .limit(500);

  if (error) throw new Error("Data supplier gagal dimuat. Silakan muat ulang halaman.");

  const [{ data: bankAccounts, error: bankError }, { data: taxOptions, error: taxError }, { data: taxLinks, error: taxLinkError }] = await Promise.all([
    admin.from("supplier_bank_accounts").select("id,supplier_id,bank_name,account_name,account_number,is_primary,is_active").eq("tenant_id",tenantId).order("is_primary",{ascending:false}).order("bank_name"),
    admin.from("sales_invoice_deduction_components").select("id,code,name,tax_type,tax_direction,calculation_method,default_value")
      .eq("tenant_id", tenantId).eq("is_active", true).contains("applies_to", ["AP"]).is("customer_id", null).order("sort_order").order("name"),
    admin.from("supplier_tax_components").select("supplier_id,component_id").eq("tenant_id", tenantId),
  ]);
  if (bankError) throw new Error("Rekening bank supplier gagal dimuat.");
  if (taxError || taxLinkError) throw new Error("Konfigurasi pajak supplier gagal dimuat.");
  const taxIdsBySupplier = new Map<string,string[]>();
  for (const link of taxLinks ?? []) taxIdsBySupplier.set(link.supplier_id, [...(taxIdsBySupplier.get(link.supplier_id) ?? []), link.component_id]);
  const suppliers = (supplierRows ?? []).map(s => ({...s, tax_component_ids: taxIdsBySupplier.get(s.id) ?? []})) as Supplier[];
  const supplierIds = suppliers.map((row) => row.id);
  if (!supplierIds.length) return <SupplierManager initialSuppliers={[]} initialBankAccounts={[]} history={[]} taxOptions={(taxOptions ?? []).filter(t => (t.tax_type==="PPN" && t.tax_direction==="input") || (t.tax_type==="PPH" && t.tax_direction==="withholding"))} canManage={canManageSuppliers} canManageBankAccounts={canManageBankAccounts} />;

  const { data: purchaseRows, error: purchaseError } = await admin
    .from("purchase_requests")
    .select("id, code, request_date, supplier_id, project_id, status, estimated_weight_kg, price_per_kg, created_at")
    .eq("tenant_id", tenantId)
    .in("supplier_id", supplierIds)
    .order("created_at", { ascending: false })
    .limit(3000);
  if (purchaseError) throw new Error("Histori pembelian supplier gagal dimuat.");

  const purchases = purchaseRows ?? [];
  const purchaseIds = purchases.map((row) => row.id);
  const projectIds = [...new Set(purchases.map((row) => row.project_id).filter((id): id is string => Boolean(id)))];

  const [receiptResult, receivableResult, dpResult, creditResult, projectResult] = await Promise.all([
    purchaseIds.length
      ? admin.from("purchase_receipts").select("id, code, purchase_request_id, receipt_date, status, gross_purchase_amount, supplier_credit_amount, net_purchase_amount, real_price_per_kg, accepted_weight_kg, rejected_weight_kg, created_at").eq("tenant_id", tenantId).in("purchase_request_id", purchaseIds).order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    admin.from("supplier_receivables").select("id, supplier_id, original_amount, remaining_amount, status, supplier_decision_note, created_at, source_receipt_id, source_down_payment_id, source_return_credit_id").eq("tenant_id", tenantId).in("supplier_id", supplierIds).order("created_at", { ascending: false }),
    admin.from("purchase_down_payment_requests").select("id, supplier_id, purchase_request_id, code, amount, paid_amount, status, requested_at, paid_at").eq("tenant_id", tenantId).in("supplier_id", supplierIds).order("requested_at", { ascending: false }),
    admin.from("purchase_return_supplier_credits").select("id, supplier_id, credit_amount, remaining_amount, status, decision, created_at").eq("tenant_id", tenantId).in("supplier_id", supplierIds).order("created_at", { ascending: false }),
    projectIds.length
      ? admin.from("projects").select("id, code, name").eq("tenant_id", tenantId).in("id", projectIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (receiptResult.error || receivableResult.error || dpResult.error || creditResult.error || projectResult.error) {
    console.error("[Master Supplier] Query ringkasan gagal", {
      receipts: receiptResult.error ? { code: receiptResult.error.code, message: receiptResult.error.message, details: receiptResult.error.details, hint: receiptResult.error.hint } : null,
      receivables: receivableResult.error ? { code: receivableResult.error.code, message: receivableResult.error.message, details: receivableResult.error.details, hint: receivableResult.error.hint } : null,
      downPayments: dpResult.error ? { code: dpResult.error.code, message: dpResult.error.message, details: dpResult.error.details, hint: dpResult.error.hint } : null,
      returnCredits: creditResult.error ? { code: creditResult.error.code, message: creditResult.error.message, details: creditResult.error.details, hint: creditResult.error.hint } : null,
      projects: projectResult.error ? { code: projectResult.error.code, message: projectResult.error.message, details: projectResult.error.details, hint: projectResult.error.hint } : null,
    });
    throw new Error("Ringkasan transaksi dan keuangan supplier gagal dimuat.");
  }

  const receipts = receiptResult.data ?? [];
  const receiptIds = receipts.map((row) => row.id);
  const receivableIds = (receivableResult.data ?? []).map((row) => row.id);

  const [paymentResult, allocationResult] = await Promise.all([
    receiptIds.length
      ? admin.from("purchase_payment_requests").select("id, code, receipt_id, amount, paid_amount, tax_added_amount, tax_withheld_amount, net_paid_amount, status, requested_at, paid_at, payment_method").eq("tenant_id", tenantId).in("receipt_id", receiptIds).order("requested_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    receivableIds.length
      ? admin.from("supplier_receivable_allocations").select("id, supplier_receivable_id, receipt_id, purchase_request_id, amount, created_at, reversed_at, reversal_reason").eq("tenant_id", tenantId).in("supplier_receivable_id", receivableIds).order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (paymentResult.error || allocationResult.error) throw new Error("Histori pembayaran supplier gagal dimuat.");

  const { data: refundReceiptRows, error: refundReceiptError } = receivableIds.length
    ? await admin.from("supplier_refund_receipts")
        .select("id,supplier_receivable_id,amount,received_at,payment_method,reference_note,evidence_path")
        .eq("tenant_id", tenantId).in("supplier_receivable_id", receivableIds).order("received_at", { ascending: false })
    : { data: [], error: null };
  if (refundReceiptError) throw new Error("Riwayat penerimaan refund supplier gagal dimuat.");

  const history: SupplierHistoryData[] = suppliers.map((supplier) => {
    const supplierPurchases = purchases.filter((row) => row.supplier_id === supplier.id);
    const supplierPurchaseIds = supplierPurchases.map((row) => row.id);
    const supplierReceipts = receipts.filter((row) => supplierPurchaseIds.includes(row.purchase_request_id));
    const supplierReceiptIds = supplierReceipts.map((row) => row.id);
    const supplierReceivables = (receivableResult.data ?? []).filter((row) => row.supplier_id === supplier.id);
    const supplierReceivableIds = supplierReceivables.map((row) => row.id);
    return {
      supplierId: supplier.id,
      purchases: supplierPurchases,
      receipts: supplierReceipts,
      payments: (paymentResult.data ?? []).filter((row) => supplierReceiptIds.includes(row.receipt_id)),
      receivables: supplierReceivables,
      allocations: (allocationResult.data ?? []).filter((row) => supplierReceivableIds.includes(row.supplier_receivable_id)),
      refundReceipts: (refundReceiptRows ?? []).filter((row) => supplierReceivableIds.includes(row.supplier_receivable_id)),
      downPayments: (dpResult.data ?? []).filter((row) => row.supplier_id === supplier.id),
      returnCredits: (creditResult.data ?? []).filter((row) => row.supplier_id === supplier.id),
      projects: projectResult.data ?? [],
    } as SupplierHistoryData;
  });

  return <SupplierManager initialSuppliers={suppliers} initialBankAccounts={(bankAccounts ?? []) as SupplierBankAccount[]} history={history} taxOptions={(taxOptions ?? []).filter(t => (t.tax_type==="PPN" && t.tax_direction==="input") || (t.tax_type==="PPH" && t.tax_direction==="withholding"))} canManage={canManageSuppliers} canManageBankAccounts={canManageBankAccounts} />;
}
