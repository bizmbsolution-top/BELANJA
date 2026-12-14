import { guardPage, requireMenuViewPermission } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import CashFlowReport, { type FinanceLedgerRow, type ProjectCashRow, type CashProject } from "./cash-report";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type PageProps = { searchParams: Promise<{ openingError?: string; openingSaved?: string }> };

export default async function FinancialReportPage({ searchParams }: PageProps) {
  const context = await guardPage(() => requireMenuViewPermission("cash_bank.view", ["Finance", "Management"]));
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
  const canSetOpening = context.tenantRole === "superadmin" || context.roles.includes("Finance");

  return (
    <CashFlowReport
      financeRows={(financeRows ?? []) as FinanceLedgerRow[]}
      projectRows={(projectRows ?? []) as ProjectCashRow[]}
      projects={(projects ?? []) as CashProject[]}
      canSetOpening={canSetOpening}
      openingError={params.openingError ?? null}
      openingSaved={params.openingSaved === "1"}
    />
  );
}
