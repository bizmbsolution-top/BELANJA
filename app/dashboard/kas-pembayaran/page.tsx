import { guardPage, requireMenuViewPermission } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import CashierPaymentManager, { type CashierAp, type CashierPayment, type CashierEvidence } from "./manager";
import CashFlowReport, { type FinanceLedgerRow, type ProjectCashRow, type CashProject } from "../laporan-keuangan/cash-report";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function KasPembayaranPage() {
  const actor = await guardPage(() => requireMenuViewPermission("cash_bank.view", ["Cashier", "Finance", "Management"]));
  if (!actor.tenantId) throw new Error("Perusahaan aktif tidak ditemukan.");
  const admin = createAdminClient();
  const isSuperadmin = actor.tenantRole === "superadmin";
  const isCashier = actor.roles.includes("Cashier");

  const [{ data: allProjects, error: projectError }, scopeResult, permissionResult] = await Promise.all([
    admin.from("projects").select("id,code,name,is_active").eq("tenant_id", actor.tenantId).eq("is_active", true).order("name"),
    !isSuperadmin && isCashier
      ? admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids")
          .eq("tenant_id", actor.tenantId).eq("user_id", actor.userId).eq("dimension", "project").maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    !isSuperadmin && isCashier
      ? admin.from("tenant_user_permission_overrides").select("effect")
          .eq("tenant_id", actor.tenantId).eq("user_id", actor.userId)
          .eq("permission_key", "payment.post").maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (projectError || scopeResult.error || permissionResult.error) throw new Error("Data akses Kas & Pembayaran gagal dimuat.");

  const scope = scopeResult.data as { scope_mode?: string; resource_ids?: string[] } | null;

  // Finance and Management use the Finance cash position view, never Cashier AP payment controls.
  if (!isCashier) {
    const [
      { data: financeRows, error: financeError },
      { data: projectRows, error: projectLedgerError },
    ] = await Promise.all([
      admin.from("finance_cash_ledger")
        .select("id,entry_type,amount,transaction_at,description,reference_code,source_type,created_by")
        .eq("tenant_id", actor.tenantId)
        .order("transaction_at", { ascending: true })
        .order("created_at", { ascending: true })
        .limit(20000),
      admin.from("project_cash_ledger")
        .select("id,project_id,entry_type,amount,description,created_at,created_by,fund_request_id,expense_id,purchase_payment_request_id,expense_payment_id")
        .eq("tenant_id", actor.tenantId)
        .order("created_at", { ascending: true })
        .limit(20000),
    ]);
    if (financeError || projectLedgerError) throw new Error("Saldo Finance atau Kas Project gagal dimuat.");
    return <CashFlowReport
      financeRows={(financeRows ?? []) as FinanceLedgerRow[]}
      projectRows={(projectRows ?? []) as ProjectCashRow[]}
      projects={(allProjects ?? []) as CashProject[]}
      canSetOpening={isSuperadmin || actor.roles.includes("Finance")}
      initialFrom=""
      initialTo=""
      openingError={null}
      openingSaved={false}
      pageTitle="Kas & Bank"
    />;
  }
  const projects = (allProjects ?? []).filter((project) => {
    if (isSuperadmin || !isCashier || scope?.scope_mode === "all") return true;
    return scope?.scope_mode === "selected" && scope.resource_ids?.includes(project.id);
  });
  const projectIds = projects.map((project) => project.id);
  const canPost = isSuperadmin || (isCashier && permissionResult.data?.effect === "allow");
  const { data: rows, error } = projectIds.length
    ? await admin.from("expenses")
        .select("id,code,expense_date,recipient_name,project_id,amount,status")
        .eq("tenant_id", actor.tenantId).eq("ap_version", 2)
        .in("status", ["Menunggu Pembayaran", "Partial", "Dibayar"])
        .in("project_id", projectIds).order("expense_date", { ascending: false }).limit(500)
    : { data: [], error: null };
  if (error) throw new Error("Daftar AP untuk pembayaran gagal dimuat.");

  const expenseIds = (rows ?? []).map((row) => row.id);
  const [paymentResult, ledgerResult] = await Promise.all([
    expenseIds.length
      ? admin.from("expense_payments")
          .select("id,expense_id,payment_date,amount,payment_reference,notes,created_at")
          .eq("tenant_id", actor.tenantId).in("expense_id", expenseIds).eq("status", "Posted")
          .order("payment_date", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    projectIds.length
      ? admin.from("project_cash_ledger").select("project_id,amount")
          .eq("tenant_id", actor.tenantId).in("project_id", projectIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (paymentResult.error || ledgerResult.error) throw new Error("Riwayat pembayaran atau saldo Kasir gagal dimuat.");

  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const documents: CashierAp[] = (rows ?? []).map((row) => ({
    ...row,
    project_name: projectNames.get(row.project_id) ?? "Project",
  })) as CashierAp[];
  const payments = (paymentResult.data ?? []) as CashierPayment[];
  const paymentIds = payments.map((payment) => payment.id);
  const { data: evidenceRows, error: evidenceError } = paymentIds.length
    ? await admin.from("expense_payment_evidence")
        .select("id,expense_payment_id,object_path,original_file_name,mime_type")
        .eq("tenant_id", actor.tenantId).in("expense_payment_id", paymentIds)
    : { data: [], error: null };
  if (evidenceError) throw new Error("Bukti pembayaran gagal dimuat.");
  const evidence: CashierEvidence[] = await Promise.all((evidenceRows ?? []).map(async (item) => {
    const { data: signed, error: signedError } = await admin.storage.from("expense-payment-evidence").createSignedUrl(item.object_path, 300);
    if (signedError || !signed?.signedUrl) throw new Error("Tautan bukti pembayaran gagal dibuat.");
    return { id: item.id, expense_payment_id: item.expense_payment_id, original_file_name: item.original_file_name, mime_type: item.mime_type, signed_url: signed.signedUrl };
  }));
  const balances: Record<string, number> = {};
  for (const entry of ledgerResult.data ?? []) balances[entry.project_id] = (balances[entry.project_id] ?? 0) + Number(entry.amount);

  const { data: receivableRows, error: receivableError } = await admin.from("supplier_receivables")
    .select("id,supplier_id,source_return_credit_id,original_amount,remaining_amount,status,created_at")
    .eq("tenant_id", actor.tenantId).not("source_return_credit_id", "is", null)
    .order("created_at", { ascending: false }).limit(500);
  if (receivableError) throw new Error("Daftar refund supplier gagal dimuat.");

  const returnCreditIds = [...new Set((receivableRows ?? []).map(row => row.source_return_credit_id).filter((id): id is string => Boolean(id)))];
  const { data: returnCredits, error: returnCreditError } = returnCreditIds.length
    ? await admin.from("purchase_return_supplier_credits")
        .select("id,purchase_return_id,source_purchase_request_id")
        .eq("tenant_id", actor.tenantId).in("id", returnCreditIds)
    : { data: [], error: null };
  if (returnCreditError) throw new Error("Referensi Return untuk refund supplier gagal dimuat.");

  const requestIds = [...new Set((returnCredits ?? []).map(row => row.source_purchase_request_id).filter((id): id is string => Boolean(id)))];
  const returnIds = [...new Set((returnCredits ?? []).map(row => row.purchase_return_id).filter((id): id is string => Boolean(id)))];
  const supplierIdsForRefund = [...new Set((receivableRows ?? []).map(row => row.supplier_id))];
  const [{ data: sourceRequests, error: sourceRequestError }, { data: returnDocs, error: returnDocError },
    { data: refundSuppliers, error: refundSupplierError }, { data: refundReceiptRows, error: refundReceiptError }] = await Promise.all([
    requestIds.length ? admin.from("purchase_requests").select("id,project_id").eq("tenant_id", actor.tenantId).in("id", requestIds) : Promise.resolve({ data: [], error: null }),
    returnIds.length ? admin.from("purchase_returns").select("id,code,return_date").eq("tenant_id", actor.tenantId).in("id", returnIds) : Promise.resolve({ data: [], error: null }),
    supplierIdsForRefund.length ? admin.from("suppliers").select("id,name").eq("tenant_id", actor.tenantId).in("id", supplierIdsForRefund) : Promise.resolve({ data: [], error: null }),
    receivableRows?.length ? admin.from("supplier_refund_receipts")
      .select("id,supplier_receivable_id,amount,received_at,payment_method,reference_note,evidence_path,created_by")
      .eq("tenant_id", actor.tenantId).in("supplier_receivable_id", receivableRows.map(row => row.id))
      .order("received_at", { ascending: false }) : Promise.resolve({ data: [], error: null }),
  ]);
  if (sourceRequestError || returnDocError || refundSupplierError || refundReceiptError) throw new Error("Rincian refund supplier gagal dimuat.");

  const refundRequestById = new Map((sourceRequests ?? []).map(row => [row.id, row]));
  const refundCreditById = new Map((returnCredits ?? []).map(row => [row.id, row]));
  const refundReturnById = new Map((returnDocs ?? []).map(row => [row.id, row]));
  const refundSupplierById = new Map((refundSuppliers ?? []).map(row => [row.id, row.name]));
  const visibleRefundReceivables = (receivableRows ?? []).filter(row => {
    const credit = row.source_return_credit_id ? refundCreditById.get(row.source_return_credit_id) : null;
    const request = credit ? refundRequestById.get(credit.source_purchase_request_id) : null;
    return Boolean(request?.project_id && projectIds.includes(request.project_id));
  });
  const receiptEvidence = await Promise.all((refundReceiptRows ?? []).map(async row => {
    const { data: signed, error: signedError } = await admin.storage.from("expense-payment-evidence").createSignedUrl(row.evidence_path, 300);
    if (signedError || !signed?.signedUrl) throw new Error("Bukti penerimaan refund gagal dibuka.");
    return { ...row, signed_url: signed.signedUrl };
  }));
  const supplierRefunds = visibleRefundReceivables.map(row => {
    const credit = row.source_return_credit_id ? refundCreditById.get(row.source_return_credit_id) : null;
    const returnDoc = credit ? refundReturnById.get(credit.purchase_return_id) : null;
    return {
      id: row.id,
      supplier_id: row.supplier_id,
      supplier_name: refundSupplierById.get(row.supplier_id) ?? "Supplier",
      source_return_credit_id: row.source_return_credit_id,
      return_code: returnDoc?.code ?? "Return",
      return_date: returnDoc?.return_date ?? row.created_at,
      original_amount: Number(row.original_amount),
      remaining_amount: Number(row.remaining_amount),
      status: row.status,
      created_at: row.created_at,
      receipts: receiptEvidence.filter(receipt => receipt.supplier_receivable_id === row.id).map(receipt => ({
        id: receipt.id, amount: Number(receipt.amount), received_at: receipt.received_at,
        payment_method: receipt.payment_method, reference_note: receipt.reference_note,
        signed_url: receipt.signed_url,
      })),
    };
  });

  return <CashierPaymentManager
    documents={documents}
    payments={payments}
    evidence={evidence}
    projectBalances={projects.map((project) => ({ id: project.id, name: project.name, balance: balances[project.id] ?? 0 }))}
    supplierRefunds={supplierRefunds}
    canPost={canPost}
    today={new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" })}
  />;
}
