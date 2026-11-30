import { requireActiveUser } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import { ManagementDashboardData } from "./management-dashboard-data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ period?: string; project?: string }> }) {
  const access = await requireActiveUser();
  if (!access.tenantId) throw new Error("Tenant pengguna tidak ditemukan.");

  const admin = createAdminClient();
  const { data: company, error: companyError } = await admin
    .from("tenants")
    .select("name")
    .eq("id", access.tenantId)
    .maybeSingle();

  if (companyError || !company) throw new Error("Profil perusahaan gagal dimuat.");

  return (
    <ManagementDashboardData
      access={access}
      searchParams={searchParams}
      companyName={company.name}
    />
  );
}
