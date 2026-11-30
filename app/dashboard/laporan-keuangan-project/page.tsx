import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import ProjectCashReport, { type ProjectCashRow, type CashProject } from "./project-cash-report";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function ProjectFinancialReportPage() {
  const actor = await requireAnyRole(["Cashier"]);
  if (!actor.tenantId) throw new Error("Tenant aktif tidak ditemukan.");

  const db = createAdminClient();
  const [{ data: allProjects, error: projectError }, scopeResult] = await Promise.all([
    db.from("projects").select("id,code,name,is_active").eq("tenant_id", actor.tenantId)
      .eq("is_active", true).order("code", { ascending: true }),
    actor.tenantRole === "superadmin"
      ? Promise.resolve({ data: { scope_mode: "all", resource_ids: [] as string[] }, error: null })
      : db.from("tenant_user_work_scopes").select("scope_mode,resource_ids")
          .eq("tenant_id", actor.tenantId).eq("user_id", actor.userId)
          .eq("dimension", "project").maybeSingle(),
  ]);
  if (projectError || scopeResult.error) throw new Error("Area kerja Project tidak dapat diverifikasi.");

  const projectsAll = (allProjects ?? []) as CashProject[];
  const scope = scopeResult.data as { scope_mode?: string; resource_ids?: string[] } | null;
  const visibleProjects = scope?.scope_mode === "all"
    ? projectsAll
    : scope?.scope_mode === "selected"
      ? projectsAll.filter((project) => scope.resource_ids?.includes(project.id))
      : [];
  const visibleIds = visibleProjects.map((project) => project.id);
  const projectFilter = visibleIds.length ? visibleIds : ["00000000-0000-0000-0000-000000000000"];
  const { data: rows, error } = await db.from("project_cash_ledger")
    .select("id,project_id,entry_type,amount,description,created_at,created_by,fund_request_id,expense_id,purchase_payment_request_id,expense_payment_id")
    .eq("tenant_id", actor.tenantId).in("project_id", projectFilter)
    .order("created_at", { ascending: true }).limit(20000);
  if (error) throw new Error("Laporan Kas Project gagal dimuat.");

  return <ProjectCashReport
    projects={visibleProjects}
    rows={(rows ?? []) as ProjectCashRow[]}
  />;
}
