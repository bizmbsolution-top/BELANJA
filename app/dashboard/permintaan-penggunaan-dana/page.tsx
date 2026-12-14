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
      .select("id,code,project_id,request_amount,purpose,status,requested_at,requested_by,needed_by,requester_name,requester_role,executed_amount,payment_method,execution_note,executed_at,executed_by,projects(name,code),fund_request_documents(id,file_name,mime_type,file_size,uploaded_at)").eq("tenant_id", actor.tenantId)
      .in("project_id", visibleIds.length ? visibleIds : ["00000000-0000-0000-0000-000000000000"])
      .order("requested_at", { ascending: false }).limit(300),
    admin.from("project_cash_ledger").select("project_id,amount").eq("tenant_id", actor.tenantId).in("project_id", visibleIds.length ? visibleIds : ["00000000-0000-0000-0000-000000000000"]),
  ]);
  if (requestError || ledgerError) throw new Error("Data permintaan atau saldo dana gagal dimuat.");

  const requestRows = requests ?? [];
  const requesterIds = [...new Set(requestRows.map(r => r.requested_by))];
  const requesterById = new Map<string, string>();
  let userPage = 1;
  while (requesterById.size < requesterIds.length) {
    const { data, error } = await admin.auth.admin.listUsers({ page: userPage, perPage: 1000 });
    if (error) throw new Error("Identitas pengaju dana gagal dimuat.");
    for (const user of data.users) {
      if (requesterIds.includes(user.id)) {
        const metadata = user.user_metadata ?? {};
        const metadataName = [metadata.full_name, metadata.name, metadata.display_name].find(value => typeof value === "string" && value.trim());
        const emailName = (user.email ?? "pengguna").split("@")[0].replace(/[._-]+/g, " ").replace(/\\b\\w/g, letter => letter.toUpperCase());
        requesterById.set(user.id, String(metadataName || emailName));
      }
    }
    if (data.users.length < 1000) break;
    userPage += 1;
  }
  const requestsWithRequester = requestRows.map(request => ({
    ...request,
    requester_name: request.requester_name || requesterById.get(request.requested_by) || "Pengguna tidak ditemukan",
    requester_role: request.requester_role || "Cashier",
  }));
  const projectFilter = visibleIds.length ? visibleIds : ["00000000-0000-0000-0000-000000000000"];
  const [{ data: disbursedFunds, error: fundsError }, { data: apRows, error: apError }, { data: expenseRows, error: expenseError }] = await Promise.all([
    admin.from("fund_requests").select("id,executed_amount").eq("tenant_id", actor.tenantId)
      .eq("status", "Selesai").in("project_id", projectFilter).limit(5000),
    admin.from("expenses").select("id,amount,project_id").eq("tenant_id", actor.tenantId).eq("ap_version", 2)
      .in("status", ["Menunggu Pembayaran", "Partial"]).in("project_id", projectFilter).limit(5000),
    admin.from("expenses").select("id,code,expense_date,recipient_name,description,amount,project_id,status,submitted_at").eq("tenant_id", actor.tenantId).eq("ap_version", 1)
      .eq("status", "Menunggu Pembayaran").in("project_id", projectFilter).order("submitted_at", { ascending: false }).limit(5000),
  ]);
  if (fundsError || apError || expenseError) throw new Error("Ringkasan settlement Kasir gagal dimuat.");
  const apIds = (apRows ?? []).map((r) => r.id);
  const { data: apPayments, error: apPaymentError } = apIds.length
    ? await admin.from("expense_payments").select("expense_id,amount").eq("tenant_id", actor.tenantId)
        .eq("status", "Posted").in("expense_id", apIds).limit(10000)
    : { data: [], error: null };
  if (apPaymentError) throw new Error("Rincian pembayaran AP gagal dimuat.");
  const executedAmount = (disbursedFunds ?? []).reduce((sum, f) => sum + Number(f.executed_amount ?? 0), 0);
  const paidByAp: Record<string, number> = {};
  for (const p of apPayments ?? []) paidByAp[p.expense_id] = (paidByAp[p.expense_id] ?? 0) + Number(p.amount);
  const pendingApAmount = (apRows ?? []).reduce((sum, ap) => sum + Math.max(0, Number(ap.amount) - (paidByAp[ap.id] ?? 0)), 0);
  const balances: Record<string, number> = {};
  for (const entry of ledger ?? []) balances[entry.project_id] = (balances[entry.project_id] ?? 0) + Number(entry.amount);
  const summary = {
    cashierBalance: Object.values(balances).reduce((sum, value) => sum + value, 0),
    executedAmount,
    executedCount: (disbursedFunds ?? []).length,
    pendingApAmount,
    pendingApCount: (apRows ?? []).filter((ap) => Number(ap.amount) - (paidByAp[ap.id] ?? 0) > 0).length,
    waitingFundCount: (requests ?? []).filter((r) => r.status === "Menunggu Eksekusi").length,
    pendingExpenseAmount: (expenseRows ?? []).reduce((sum, expense) => sum + Number(expense.amount ?? 0), 0),
    pendingExpenseCount: (expenseRows ?? []).length,
  };
  const projectById = new Map(allProjects.map((project) => [project.id, project]));
  const pendingExpenses = (expenseRows ?? []).map((expense) => ({
    ...expense,
    amount: Number(expense.amount ?? 0),
    project: expense.project_id ? projectById.get(expense.project_id) ?? null : null,
  }));
  return <FundRequestManager projects={visibleProjects} requestProjects={requestProjects}
    initialRequests={requestsWithRequester as unknown as FundRequest[]} pendingExpenses={pendingExpenses}
    balances={balances} summary={summary}
    canRequest={actor.tenantRole === "superadmin" || (actor.roles.includes("Cashier") && requestProjects.length > 0)}
    canExecute={actor.tenantRole === "superadmin" || actor.roles.includes("Finance")} />;
}
