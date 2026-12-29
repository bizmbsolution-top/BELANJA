import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import CashFlowReport, { type FinanceLedgerRow, type ProjectCashRow, type CashProject } from "./cash-report";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type PageProps = { searchParams: Promise<{ period?: string; openingError?: string; openingSaved?: string }> };

function getJakartaMonthRange() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  if (!year || !month) throw new Error("Periode bulan berjalan tidak dapat ditentukan.");
  const lastDay = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return {
    from: `${year}-${month}-01`,
    to: `${year}-${month}-${String(lastDay).padStart(2, "0")}`,
  };
}

export default async function FinancialReportPage({ searchParams }: PageProps) {
  const context = await requireAnyRole(["Finance", "Management"]);
  if (!context.tenantId) throw new Error("Tenant aktif tidak ditemukan.");

  const db = createAdminClient();
  const [
    { data: financeRows, error: financeError },
    { data: projectRows, error: projectError },
    { data: projects, error: projectsError },
  ] = await Promise.all([
    db.from("finance_cash_ledger")
      .select("id,entry_type,amount,transaction_at,description,reference_code,source_type,created_by")
      .eq("tenant_id", context.tenantId)
      .order("transaction_at", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(20000),
    db.from("project_cash_ledger")
      .select("id,project_id,entry_type,amount,description,created_at,created_by,fund_request_id,expense_id,purchase_payment_request_id,expense_payment_id")
      .eq("tenant_id", context.tenantId)
      .order("created_at", { ascending: true })
      .limit(20000),
    db.from("projects")
      .select("id,code,name,is_active")
      .eq("tenant_id", context.tenantId)
      .order("code", { ascending: true }),
  ]);

  if (financeError || projectError || projectsError) {
    throw new Error("Data arus kas Finance atau Kas Project gagal dimuat.");
  }

  const params = await searchParams;
  const monthlyRange = params.period === "monthly" ? getJakartaMonthRange() : null;
  const canSetOpening = context.tenantRole === "superadmin" || context.roles.includes("Finance");

  return (
    <CashFlowReport
      key={params.period === "monthly" ? "monthly" : "all"}
      financeRows={(financeRows ?? []) as FinanceLedgerRow[]}
      projectRows={(projectRows ?? []) as ProjectCashRow[]}
      projects={(projects ?? []) as CashProject[]}
      canSetOpening={canSetOpening}
      initialFrom={monthlyRange?.from ?? ""}
      initialTo={monthlyRange?.to ?? ""}
      openingError={params.openingError ?? null}
      openingSaved={params.openingSaved === "1"}
    />
  );
}
