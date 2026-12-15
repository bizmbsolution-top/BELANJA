import { guardPage, requireMenuViewPermission } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import ExpenseManager, { type Expense, type ExpenseCategory, type ProjectOption } from "./manager";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const ROLES = ["Procurement", "Sales", "Cashier", "Finance", "Warehouse", "Management"] as const;

function applicantDisplayName(email: string | null | undefined) {
  if (!email) return "Pengguna";
  return email.split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());
}

export default async function PengeluaranPage() {
  const actor = await guardPage(() => requireMenuViewPermission("expenses.view", ROLES));
  const admin = createAdminClient();
  const [{ data: allProjects, error: projectError }, { data: categories, error: categoryError }, { data: overrides, error: permissionError }, scopeResult] = await Promise.all([
    admin.from("projects").select("id,code,name").eq("tenant_id", actor.tenantId).eq("is_active", true).order("name"),
    admin.from("expense_categories").select("id,code,name").eq("tenant_id", actor.tenantId).eq("is_active", true).order("name"),
    admin.from("tenant_user_permission_overrides").select("permission_key,effect").eq("tenant_id", actor.tenantId).eq("user_id", actor.userId),
    actor.tenantRole !== "superadmin"
      ? admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id", actor.tenantId).eq("user_id", actor.userId).eq("dimension", "project").maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (projectError || categoryError || permissionError || scopeResult.error) throw new Error("Data Expenses gagal dimuat.");
  const all = (allProjects ?? []) as ProjectOption[];
  const broadAccess = actor.tenantRole === "superadmin";
  const scope = scopeResult.data as { scope_mode?: string; resource_ids?: string[] } | null;
  const projects = broadAccess ? all : scope?.scope_mode === "all" ? all :
    all.filter(p => scope?.scope_mode === "selected" && scope.resource_ids?.includes(p.id));
  const allowedIds = new Set(projects.map(p => p.id));
  const activeRole = actor.tenantRole === "superadmin" ? "Superadmin" : actor.activeRole;
  const canViewBalances = actor.tenantRole === "superadmin" || ["Cashier", "Finance", "Management"].includes(activeRole ?? "");
  const [{ data: rawExpenses, error: expenseError }, ledgerResult] = await Promise.all([
    admin.from("expenses").select("id,code,expense_date,project_id,expense_category_id,description,amount,payment_method,paid_method,paid_at,paid_amount,submitted_at,status,cancellation_reason,cancelled_at,rejection_reason,rejected_at,rejected_by,created_at,created_by,expense_categories!expenses_category_tenant_fk(name),projects!expenses_project_tenant_fk(code,name),expense_documents(id,file_name,mime_type,file_size,uploaded_at),expense_payment_documents(id,file_name,mime_type,file_size,uploaded_at)").eq("tenant_id", actor.tenantId)
      .order("created_at", { ascending: false }).limit(300),
    canViewBalances
      ? admin.from("project_cash_ledger").select("project_id,amount").eq("tenant_id", actor.tenantId).in("project_id", projects.length ? projects.map(p => p.id) : ["00000000-0000-0000-0000-000000000000"])
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (expenseError || ledgerResult.error) {
    console.error("[EXPENSES LOAD DIAGNOSTIC]", {
      expenseError,
      ledgerError: ledgerResult.error,
    });
    throw new Error("Riwayat Expenses atau saldo Project gagal dimuat.");
  }
  const ledger = ledgerResult.data ?? [];
  const creatorIds = [...new Set((rawExpenses ?? []).map(item => item.created_by).filter((id): id is string => Boolean(id)))];
  const rejectedByIds = [...new Set((rawExpenses ?? []).map(item => item.rejected_by).filter((id): id is string => Boolean(id)))];
  const identityIds = [...new Set([...creatorIds, ...rejectedByIds])];
  const usersById = new Map<string, { email?: string }>();
  if (identityIds.length) {
    let page = 1;
    while (true) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) throw new Error("Identitas pengaju Expenses gagal dimuat.");
      for (const user of data.users) {
        if (identityIds.includes(user.id)) usersById.set(user.id, { email: user.email });
      }
      if (identityIds.every(id => usersById.has(id)) || data.users.length < 1000) break;
      page += 1;
    }
  }
  const [creatorProfiles, creatorMemberships] = creatorIds.length ? await Promise.all([
    admin.from("tenant_user_access_profiles").select("user_id,roles").eq("tenant_id", actor.tenantId).in("user_id", creatorIds),
    admin.from("tenant_memberships").select("user_id,tenant_role").eq("tenant_id", actor.tenantId).in("user_id", creatorIds),
  ]) : [{ data: [], error: null }, { data: [], error: null }];
  if (creatorProfiles.error || creatorMemberships.error) throw new Error("Role pengaju Expenses gagal dimuat.");
  const rolesById = new Map((creatorProfiles.data ?? []).map(profile => [profile.user_id, Array.isArray(profile.roles) ? profile.roles.filter((role): role is string => typeof role === "string") : []]));
  const membershipRoleById = new Map((creatorMemberships.data ?? []).map(membership => [membership.user_id, membership.tenant_role]));
  const applicantById = new Map(creatorIds.map(id => {
    const membershipRole = membershipRoleById.get(id);
    const roles = membershipRole === "superadmin" ? ["Superadmin"] : rolesById.get(id) ?? [];
    return [id, { name: applicantDisplayName(usersById.get(id)?.email), roles }] as const;
  }));
  const personalExpenseRole = ["Procurement", "Sales", "Warehouse"].includes(activeRole ?? "");
  const initialItems = (rawExpenses ?? []).filter(item => {
    const withinProjectScope = item.project_id ? allowedIds.has(item.project_id) : broadAccess;
    const withinCreatorScope = !personalExpenseRole || item.created_by === actor.userId;
    return withinProjectScope && withinCreatorScope;
  }).map(item => ({ ...item, applicant: item.created_by ? applicantById.get(item.created_by) ?? { name: "Pengguna", roles: [] } : { name: "Pengguna", roles: [] }, rejected_by_name: item.rejected_by ? applicantDisplayName(usersById.get(item.rejected_by)?.email) : null })) as unknown as Expense[];
  const balances: Record<string, number> = {};
  for (const row of ledger ?? []) balances[row.project_id] = (balances[row.project_id] ?? 0) + Number(row.amount);
  const canCreate = true;
  const permissionMap = new Map((overrides ?? []).map(row => [row.permission_key, row.effect]));
  const canPay = actor.tenantRole === "superadmin" || (activeRole === "Cashier" && permissionMap.get("payment.post") === "allow");
  const canReject = actor.tenantRole === "superadmin" || activeRole === "Cashier";
  return <>
    <div style={{ padding: "22px 28px 0" }}><a href="/dashboard/laporan" style={{ display: "inline-flex", padding: "9px 13px", border: "1px solid var(--border, #d8e0ec)", borderRadius: 9, color: "var(--accent, #315fc5)", fontSize: 12, fontWeight: 750, textDecoration: "none" }}>← Kembali ke Pusat Laporan</a></div>
    <ExpenseManager categories={(categories ?? []) as ExpenseCategory[]} projects={projects}
    initialItems={initialItems} balances={balances} canCreate={canCreate} canPay={canPay} canReject={canReject} canViewBalances={canViewBalances}
    canCancel={actor.tenantRole === "superadmin" || ["Procurement","Sales","Warehouse","Cashier","Finance"].includes(activeRole ?? "")}
    canCancelSubmitted={actor.tenantRole === "superadmin" || ["Cashier","Finance"].includes(activeRole ?? "")} />
  </>;
}
