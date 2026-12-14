import { requireActiveUser } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import { ManagementDashboardData } from "./management-dashboard-data";
import ManagementHome from "./management-home";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; project?: string }>;
}) {
  const access = await requireActiveUser();

  if (!access.tenantId) {
    throw new Error("Tenant pengguna tidak ditemukan.");
  }

  const admin = createAdminClient();

  const { data: company, error: companyError } = await admin
    .from("tenants")
    .select("name,logo_url")
    .eq("id", access.tenantId)
    .maybeSingle();

  if (companyError || !company) {
    throw new Error("Profil perusahaan gagal dimuat.");
  }

  if (access.activeRole === "Management") {
    return <ManagementHome access={access} companyName={company.name} />;
  }

  return (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "12px",
          padding: "12px 32px",
        }}
      >
        {company.logo_url ? (
          <img
            src={company.logo_url}
            alt={`Logo ${company.name}`}
            style={{
              width: "44px",
              height: "44px",
              objectFit: "contain",
            }}
          />
        ) : (
          <span
            style={{
              width: "44px",
              height: "44px",
              display: "grid",
              placeItems: "center",
              borderRadius: "8px",
              fontWeight: 700,
              background: "var(--muted, #eeeeee)",
            }}
          >
            {company.name.slice(0, 1).toUpperCase()}
          </span>
        )}
        <strong style={{ color: "var(--tenant-header-color, #172b4d)" }}>{company.name}</strong>
      </div>

      <ManagementDashboardData
        access={access}
        searchParams={searchParams}
        companyName={company.name}
      />
    </>
  );
}