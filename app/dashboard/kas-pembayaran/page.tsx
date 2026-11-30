import { guardPage, requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import CashierPaymentManager, { type CashierAp, type CashierPayment, type CashierEvidence, type CashierFundRequest } from "./manager";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function KasPembayaranPage() {
  const actor = await guardPage(() => requireAnyRole(["Cashier", "Finance", "Management"]));
  if (!actor.tenantId) throw new Error("Perusahaan aktif tidak ditemukan.");
  const admin = createAdminClient();
  const isSuperadmin = actor.tenantRole === "superadmin";
  const isCashier = actor.roles.includes("Cashier");

  const [{ data: allProjects, error: projectError }, scopeResult, permissionResult] = await Promise.all([
    admin.from("projects").select("id,name").eq("tenant_id", actor.tenantId).eq("is_active", true).order("name"),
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
          .select("id,expense_id,fund_request_id,payment_date,amount,payment_reference,notes,created_at")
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
  const { data: fundRows, error: fundError } = projectIds.length
    ? await admin.from("fund_requests")
        .select("id,code,project_id,executed_amount,requested_at,purpose")
        .eq("tenant_id", actor.tenantId).eq("status", "Selesai")
        .in("project_id", projectIds).order("executed_at", { ascending: false }).limit(500)
    : { data: [], error: null };
  if (fundError) throw new Error("Daftar pengajuan dana untuk settlement gagal dimuat.");
  const fundIds = (fundRows ?? []).map((row) => row.id);
  const { data: fundPaymentRows, error: fundPaymentError } = fundIds.length
    ? await admin.from("expense_payments").select("fund_request_id,amount").eq("tenant_id", actor.tenantId)
        .eq("status", "Posted").in("fund_request_id", fundIds).limit(10000)
    : { data: [], error: null };
  if (fundPaymentError) throw new Error("Alokasi settlement pengajuan dana gagal dimuat.");
  const allocated: Record<string, number> = {};
  for (const payment of fundPaymentRows ?? []) {
    if (payment.fund_request_id) allocated[payment.fund_request_id] = (allocated[payment.fund_request_id] ?? 0) + Number(payment.amount);
  }
  const fundRequests = (fundRows ?? []).map((row) => ({
    ...row,
    project_name: projectNames.get(row.project_id) ?? "Project",
    allocated_amount: allocated[row.id] ?? 0,
    remaining_amount: Math.max(0, Number(row.executed_amount ?? 0) - (allocated[row.id] ?? 0)),
  }));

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

  return <CashierPaymentManager
    documents={documents}
    payments={payments}
    evidence={evidence}
    fundRequests={fundRequests as CashierFundRequest[]}
    balances={balances}
    canPost={canPost}
    today={new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" })}
  />;
}
