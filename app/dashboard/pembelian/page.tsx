import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import PurchaseManager, { type PurchasePageData } from "./purchase-manager";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const MODULE_ROLES = ["Procurement", "Cashier", "Finance", "Management"] as const;

export default async function PembelianPage() {
  const actor = await requireAnyRole(MODULE_ROLES);
  const admin = createAdminClient();
  let projectIds: string[] | null = null;
  if (actor.tenantRole !== "superadmin" && !actor.roles.includes("Finance") && !actor.roles.includes("Management")) {
    const { data: scope, error } = await admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id", actor.tenantId)
      .eq("user_id", actor.userId).eq("dimension", "project").maybeSingle();
    if (error || !scope) projectIds = [];
    else if (scope.scope_mode === "selected") projectIds = scope.resource_ids ?? [];
    else if (scope.scope_mode === "all") {
      const { data } = await admin.from("projects").select("id").eq("tenant_id", actor.tenantId).eq("is_active", true);
      projectIds = (data ?? []).map(row => row.id);
    } else projectIds = [];
  }

  let warehouseIds: string[] | null = null;
  if (actor.activeRole === "Procurement" && actor.tenantRole !== "superadmin" && !actor.roles.includes("Finance") && !actor.roles.includes("Management")) {
    const { data: scope } = await admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id", actor.tenantId)
      .eq("user_id", actor.userId).eq("dimension", "warehouse").maybeSingle();
    if (!scope) warehouseIds = [];
    else if (scope.scope_mode === "selected") warehouseIds = scope.resource_ids ?? [];
    else if (scope.scope_mode === "all") warehouseIds = null;
    else warehouseIds = [];
  }

  const [{ data: projects }, { data: suppliers }, { data: categories }, { data: warehouses }, { data: mappings }] = await Promise.all([
    admin.from("projects").select("id,code,name").eq("tenant_id", actor.tenantId).eq("is_active", true).order("name"),
    admin.from("suppliers").select("id,code,name").eq("tenant_id", actor.tenantId).eq("is_active", true).order("name"),
    admin.from("purchase_categories").select("id,code,name").eq("tenant_id", actor.tenantId).eq("is_active", true).order("name"),
    admin.from("warehouses").select("id,code,name").eq("tenant_id", actor.tenantId).eq("is_active", true).order("name"),
    admin.from("warehouse_projects").select("warehouse_id,project_id").eq("tenant_id", actor.tenantId),
  ]);
  const scopedProjects = (projects ?? []).filter(row => projectIds === null || projectIds.includes(row.id));
  const { data: projectCashLedger, error: projectCashError } = actor.activeRole === "Cashier" || actor.tenantRole === "superadmin"
    ? await admin.from("project_cash_ledger").select("project_id,amount").eq("tenant_id", actor.tenantId)
      .in("project_id", scopedProjects.map(row => row.id).length ? scopedProjects.map(row => row.id) : ["00000000-0000-0000-0000-000000000000"])
    : { data: [], error: null };
  if (projectCashError) throw new Error("Saldo Kas Project gagal dimuat.");
  const scopedWarehouses = (warehouses ?? []).filter(row =>
    (warehouseIds === null || warehouseIds.includes(row.id)) &&
    (mappings ?? []).some(m => m.warehouse_id === row.id && scopedProjects.some(p => p.id === m.project_id))
  );

  let requestQuery = admin.from("purchase_requests").select("*").eq("tenant_id", actor.tenantId).order("created_at", { ascending: false }).limit(300);
  if (projectIds !== null) requestQuery = requestQuery.in("project_id", projectIds.length ? projectIds : ["00000000-0000-0000-0000-000000000000"]);
  if (warehouseIds !== null && actor.activeRole === "Procurement") {
    requestQuery = requestQuery.in("warehouse_id", warehouseIds.length ? warehouseIds : ["00000000-0000-0000-0000-000000000000"]);
  }
  const { data: requests, error: requestError } = await requestQuery;
  if (requestError) throw new Error("Data permintaan pembelian gagal dimuat.");
  const requestIds = (requests ?? []).map(row => row.id);
  const { data: receipts } = requestIds.length
    ? await admin.from("purchase_receipts").select("*").eq("tenant_id", actor.tenantId).in("purchase_request_id", requestIds).order("created_at", { ascending: false })
    : { data: [] };
  const receiptIds = (receipts ?? []).map(row => row.id);
  const { data: receivableAllocations } = await admin.from("supplier_receivable_allocations")
    .select("id,receipt_id,supplier_receivable_id,amount")
    .eq("tenant_id", actor.tenantId).in("receipt_id", receiptIds.length ? receiptIds : ["00000000-0000-0000-0000-000000000000"])
    .is("reversed_at", null);
  const [{ data: payments }, { data: lots }] = await Promise.all([
    receiptIds.length
      ? admin.from("purchase_payment_requests").select("*").eq("tenant_id", actor.tenantId).in("receipt_id", receiptIds).order("requested_at", { ascending: false })
      : Promise.resolve({ data: [] }),
    receiptIds.length
      ? admin.from("inventory_lots").select("id,source_receipt_id,is_problematic,problematic_reason,is_cancelled,cancellation_reason,is_returned").eq("tenant_id", actor.tenantId).in("source_receipt_id", receiptIds)
      : Promise.resolve({ data: [] }),
  ]);

  const { data: apTaxOptions } = await admin.from("sales_invoice_deduction_components")
    .select("id,code,name,tax_type,tax_direction,ar_tax_treatment,ap_tax_treatment,calculation_method,default_value")
    .eq("tenant_id",actor.tenantId).eq("is_active",true).in("code",["PPN","PPH21","PPH23","PPH4(2)","PPNBM","BM"]).contains("applies_to",["AP"]).is("customer_id",null).order("sort_order");
  const taxIdsBySupplier=new Map<string,string[]>();


  let downPaymentQuery = admin.from("purchase_down_payment_requests").select("*")
    .eq("tenant_id", actor.tenantId).order("created_at", { ascending: false }).limit(500);
  if (projectIds !== null) {
    downPaymentQuery = downPaymentQuery.in("project_id", projectIds.length ? projectIds : ["00000000-0000-0000-0000-000000000000"]);
  }
  if (warehouseIds !== null && actor.activeRole === "Procurement") {
    let scopedPoQuery = admin.from("purchase_requests").select("id").eq("tenant_id", actor.tenantId)
      .in("warehouse_id", warehouseIds.length ? warehouseIds : ["00000000-0000-0000-0000-000000000000"]);
    if (projectIds !== null) scopedPoQuery = scopedPoQuery.in("project_id", projectIds.length ? projectIds : ["00000000-0000-0000-0000-000000000000"]);
    const { data: scopedPos } = await scopedPoQuery;
    const scopedPoIds = (scopedPos ?? []).map(row => row.id);
    downPaymentQuery = downPaymentQuery.in("purchase_request_id", scopedPoIds.length ? scopedPoIds : ["00000000-0000-0000-0000-000000000000"]);
  }
  const { data: downPayments, error: downPaymentError } = await downPaymentQuery;
  if (downPaymentError) {
    console.error("[pembelian] purchase_down_payment_requests query failed", {
      code: downPaymentError.code,
      message: downPaymentError.message,
      details: downPaymentError.details,
      hint: downPaymentError.hint,
      tenantId: actor.tenantId,
      projectScopeCount: projectIds?.length ?? null,
      warehouseScopeCount: warehouseIds?.length ?? null,
    });
    throw new Error("Data Down Payment gagal dimuat.");
  }
  const downPaymentIds = (downPayments ?? []).map(row => row.id);
  const downPaymentPoIds = [...new Set((downPayments ?? []).map(row => row.purchase_request_id))];
  const { data: downPaymentOrders } = downPaymentPoIds.length
    ? await admin.from("purchase_requests").select("id,code,project_id,warehouse_id,supplier_id,status,expected_delivery_date,estimated_weight_kg,price_per_kg,estimated_value,notes")
      .eq("tenant_id", actor.tenantId).in("id", downPaymentPoIds)
    : { data: [] };
  const [{ data: downPaymentDocs }, { data: supplierReceivables, error: receivableError }] = await Promise.all([
    downPaymentIds.length
      ? admin.from("purchase_down_payment_documents").select("*").eq("tenant_id", actor.tenantId).in("down_payment_id", downPaymentIds).order("uploaded_at", { ascending: true })
      : Promise.resolve({ data: [] }),
    admin.from("supplier_receivables").select("*").eq("tenant_id", actor.tenantId).order("created_at", { ascending: false }).limit(1000),
  ]);
  if (receivableError) throw new Error("Data piutang supplier gagal dimuat.");
  const signedDownPaymentDocs = await Promise.all((downPaymentDocs ?? []).map(async doc => {
    const { data } = await admin.storage.from("purchase-down-payment-evidence").createSignedUrl(doc.storage_path, 3600);
    return { ...doc, signed_url: data?.signedUrl ?? null };
  }));

  const { data: supplierCredits, error: creditError } = await admin.from("purchase_return_supplier_credits")
    .select("id,supplier_id,returned_weight_kg,unit_price_per_kg,credit_amount,remaining_amount,status")
    .eq("tenant_id", actor.tenantId).in("status", ["available", "partially_used"])
    .order("created_at", { ascending: true });
  if (creditError) throw new Error("Data Kredit Return Supplier gagal dimuat.");

  const lotIds = (lots ?? []).map(row => row.id);
  const { data: returnMovements } = lotIds.length
    ? await admin.from("inventory_movements").select("lot_id,weight_kg").eq("tenant_id", actor.tenantId).eq("movement_type", "purchase_return").in("lot_id", lotIds)
    : { data: [] };
  const returnedByLot = new Map<string, number>();
  for (const movement of returnMovements ?? []) { if (!movement.lot_id) continue; returnedByLot.set(movement.lot_id, (returnedByLot.get(movement.lot_id) ?? 0) + Number(movement.weight_kg)); }

  const paymentIds = (payments ?? []).map(row => row.id);
  const [{ data: receiptDocs }, { data: paymentDocs }] = await Promise.all([
    receiptIds.length ? admin.from("purchase_receipt_documents").select("*").eq("tenant_id", actor.tenantId).in("receipt_id", receiptIds) : Promise.resolve({ data: [] }),
    paymentIds.length ? admin.from("purchase_payment_documents").select("*").eq("tenant_id", actor.tenantId).in("payment_request_id", paymentIds) : Promise.resolve({ data: [] }),
  ]);
  const signedReceiptDocs = await Promise.all((receiptDocs ?? []).map(async doc => {
    const { data } = await admin.storage.from("purchase-receipt-evidence").createSignedUrl(doc.storage_path, 3600);
    return { ...doc, signed_url: data?.signedUrl ?? null };
  }));
  const signedPaymentDocs = await Promise.all((paymentDocs ?? []).map(async doc => {
    const { data } = await admin.storage.from("purchase-payment-evidence").createSignedUrl(doc.storage_path, 3600);
    return { ...doc, signed_url: data?.signedUrl ?? null };
  }));

  const { data: supplierBankAccounts, error: supplierBankError } = await admin.from("supplier_bank_accounts").select("id,supplier_id,bank_name,account_name,account_number,is_primary").eq("tenant_id",actor.tenantId).eq("is_active",true).order("is_primary",{ascending:false});
  if(supplierBankError) throw new Error("Rekening bank supplier gagal dimuat.");
  const { data: paymentTransactions, error: paymentTransactionsError } = await admin.from("purchase_payment_transactions").select("id,payment_request_id,amount,payment_method,paid_at,source_bank_account,supplier_bank_name,supplier_account_name,supplier_account_number,transfer_reference,tax_added_amount,tax_withheld_amount,net_paid_amount").eq("tenant_id",actor.tenantId).in("payment_request_id",paymentIds.length?paymentIds:["00000000-0000-0000-0000-000000000000"]).order("paid_at",{ascending:false});
  if(paymentTransactionsError) throw new Error("Riwayat pembayaran supplier gagal dimuat.");
  const data: PurchasePageData = {
    paymentTransactions: paymentTransactions ?? [],
    supplierBankAccounts: supplierBankAccounts ?? [],
    actorRoles: actor.tenantRole === "superadmin" ? ["Superadmin"] : actor.activeRole ? [actor.activeRole] : [],
    projectCashBalances: (projectCashLedger ?? []).reduce((rows: { project_id: string; balance: number }[], entry) => { const found = rows.find(row => row.project_id === entry.project_id); if (found) found.balance += Number(entry.amount ?? 0); else rows.push({ project_id: entry.project_id, balance: Number(entry.amount ?? 0) }); return rows; }, []),
    projects: scopedProjects, suppliers: suppliers ?? [], categories: categories ?? [], warehouses: scopedWarehouses,
    requests: requests ?? [], receipts: receipts ?? [], payments: (payments ?? []).map(payment => {
      const receipt=(receipts ?? []).find(row=>row.id===payment.receipt_id);
      const request=receipt?(requests ?? []).find(row=>row.id===receipt.purchase_request_id):null;
      return {...payment,tax_component_ids:request?.ap_tax_enabled?request.ap_tax_component_ids??[]:[]};
    }), taxOptions: (apTaxOptions ?? []).filter(t=>(t.ap_tax_treatment==="add"||t.ap_tax_treatment==="withhold")), lots: (lots ?? []).map(lot => ({ ...lot, returned_weight_kg: returnedByLot.get(lot.id) ?? 0 })),
    receiptDocs: signedReceiptDocs, paymentDocs: signedPaymentDocs, warehouseProjects: mappings ?? [],
    downPayments: downPayments ?? [], downPaymentOrders: downPaymentOrders ?? [], downPaymentDocs: signedDownPaymentDocs, supplierReceivables: supplierReceivables ?? [], receivableAllocations: receivableAllocations ?? [],
    supplierCredits: (supplierCredits ?? []).map(credit => ({
      ...credit,
      return_code: "Kredit " + String(credit.id).slice(0, 8).toUpperCase(),
    })),
  };
  return <PurchaseManager data={data} />;
}
