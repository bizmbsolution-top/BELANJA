import { guardPage, requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import FundRequestManager, { type FundRequest, type ProjectOption } from "./manager";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function FundRequestPage() {
  const actor = await guardPage(() => requireAnyRole(["Cashier", "Finance", "Management"]));
  const admin = createAdminClient();
  const needsCashierScope = actor.tenantRole !== "superadmin" && actor.roles.includes("Cashier");
  const [{ data: projects, error: projectError }, scopeResult] = await Promise.all([
    admin.from("projects").select("id,code,name").eq("tenant_id", actor.tenantId).eq("is_active", true).order("name"),
    needsCashierScope
      ? admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id", actor.tenantId).eq("user_id", actor.userId).eq("dimension", "project").maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (projectError || scopeResult.error) throw new Error("Data Project gagal dimuat.");
  const allProjects = (projects ?? []) as ProjectOption[];
  let requestProjects: ProjectOption[] = [];
  if (actor.tenantRole === "superadmin") requestProjects = allProjects;
  else if (needsCashierScope) {
    const scope = scopeResult.data as { scope_mode?: string; resource_ids?: string[] } | null;
    requestProjects = scope?.scope_mode === "all" ? allProjects
      : allProjects.filter(p => scope?.scope_mode === "selected" && scope.resource_ids?.includes(p.id));
  }
  const canSeeAllProjects = actor.tenantRole === "superadmin" || actor.roles.some(r => r === "Finance" || r === "Management");
  const visibleProjects = canSeeAllProjects ? allProjects : requestProjects;
  const visibleIds = visibleProjects.map(p => p.id);
  const [{ data: requests, error: requestError }, { data: ledger, error: ledgerError }] = await Promise.all([
    admin.from("fund_requests")
      .select("id,code,project_id,request_amount,purpose,status,requested_at,requested_by,executed_amount,payment_method,execution_note,executed_at,executed_by,projects(name,code),fund_request_documents(id,file_name,mime_type,file_size,uploaded_at)").eq("tenant_id", actor.tenantId)
      .in("project_id", visibleIds.length ? visibleIds : ["00000000-0000-0000-0000-000000000000"])
      .order("requested_at", { ascending: false }).limit(300),
    admin.from("project_cash_ledger").select("project_id,amount").eq("tenant_id", actor.tenantId).in("project_id", visibleIds.length ? visibleIds : ["00000000-0000-0000-0000-000000000000"]),
  ]);
  if (requestError || ledgerError) throw new Error("Data permintaan atau saldo dana gagal dimuat.");
  const projectFilter = visibleIds.length ? visibleIds : ["00000000-0000-0000-0000-000000000000"];
  const [{ data: disbursedFunds, error: fundsError }, { data: allocatedPayments, error: allocatedError },
    { data: apRows, error: apError }] = await Promise.all([
    admin.from("fund_requests").select("id,executed_amount").eq("tenant_id", actor.tenantId)
      .eq("status", "Selesai").in("project_id", projectFilter).limit(5000),
    admin.from("expense_payments").select("fund_request_id,amount").eq("tenant_id", actor.tenantId)
      .eq("status", "Posted").not("fund_request_id", "is", null).limit(10000),
    admin.from("expenses").select("id,amount,project_id").eq("tenant_id", actor.tenantId).eq("ap_version", 2)
      .in("status", ["Menunggu Pembayaran", "Partial"]).in("project_id", projectFilter).limit(5000),
  ]);
  if (fundsError || allocatedError || apError) throw new Error("Ringkasan settlement Kasir gagal dimuat.");
  const fundIds = (disbursedFunds ?? []).map((r) => r.id);
  const apIds = (apRows ?? []).map((r) => r.id);
  const [{ data: allFundPayments, error: fundPaymentError }, { data: apPayments, error: apPaymentError }] = await Promise.all([
    fundIds.length
      ? admin.from("expense_payments").select("fund_request_id,amount").eq("tenant_id", actor.tenantId)
          .eq("status", "Posted").in("fund_request_id", fundIds).limit(10000)
      : Promise.resolve({ data: [], error: null }),
    apIds.length
      ? admin.from("expense_payments").select("expense_id,amount").eq("tenant_id", actor.tenantId)
          .eq("status", "Posted").in("expense_id", apIds).limit(10000)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (fundPaymentError || apPaymentError) throw new Error("Rincian pembayaran settlement gagal dimuat.");
  const settledByFund: Record<string, number> = {};
  for (const p of allFundPayments ?? []) if (p.fund_request_id) settledByFund[p.fund_request_id] = (settledByFund[p.fund_request_id] ?? 0) + Number(p.amount);
  const settlementByRequest: Record<string, number> = {};
  let pendingSettlementAmount = 0;
  for (const f of disbursedFunds ?? []) {
    const remaining = Math.max(0, Number(f.executed_amount ?? 0) - (settledByFund[f.id] ?? 0));
    settlementByRequest[f.id] = remaining;
    pendingSettlementAmount += remaining;
  }
  const paidByAp: Record<string, number> = {};
  for (const p of apPayments ?? []) paidByAp[p.expense_id] = (paidByAp[p.expense_id] ?? 0) + Number(p.amount);
  const pendingApAmount = (apRows ?? []).reduce((sum, ap) => sum + Math.max(0, Number(ap.amount) - (paidByAp[ap.id] ?? 0)), 0);
  const summary = {
    cashierBalance: Object.values(balances).reduce((sum, value) => sum + value, 0),
    pendingSettlementAmount,
    pendingSettlementCount: Object.values(settlementByRequest).filter((value) => value > 0).length,
    pendingApAmount,
    pendingApCount: (apRows ?? []).filter((ap) => Number(ap.amount) - (paidByAp[ap.id] ?? 0) > 0).length,
    waitingFundCount: (requests ?? []).filter((r) => r.status === "Menunggu Eksekusi").length,
  };
  const balances: Record<string, number> = {};
  for (const entry of ledger ?? []) balances[entry.project_id] = (balances[entry.project_id] ?? 0) + Number(entry.amount);
  return <FundRequestManager projects={visibleProjects} requestProjects={requestProjects}
    initialRequests={(requests ?? []) as unknown as FundRequest[]} balances={balances} summary={summary} settlementByRequest={settlementByRequest}
    canRequest={actor.tenantRole === "superadmin" || (actor.roles.includes("Cashier") && requestProjects.length > 0)}
    canExecute={actor.tenantRole === "superadmin" || actor.roles.includes("Finance")} />;
}
