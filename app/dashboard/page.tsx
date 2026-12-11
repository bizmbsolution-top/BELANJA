import { requireActiveUser } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import { Suspense } from "react";
import { ManagementDashboardData } from "./management-dashboard-data";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function logDashboardTiming(stage: string, startedAt: number) {
  console.info("[dashboard-perf]", JSON.stringify({
    stage,
    durationMs: Date.now() - startedAt,
  }));
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; project?: string }>;
}) {
  const accessStartedAt = Date.now();
  const access = await requireActiveUser();
  logDashboardTiming("page.access_context", accessStartedAt);

  if (!access.tenantId) {
    throw new Error("Tenant pengguna tidak ditemukan.");
  }

  const companyStartedAt = Date.now();
  const admin = createAdminClient();
  const { data: company, error: companyError } = await admin
    .from("tenants")
    .select("name,logo_url")
    .eq("id", access.tenantId)
    .maybeSingle();
  logDashboardTiming("page.tenant_profile", companyStartedAt);

  if (companyError || !company) {
    throw new Error("Profil perusahaan gagal dimuat.");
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

      <Suspense
        fallback={
          <div
            role="status"
            aria-live="polite"
            style={{
              padding: "24px 32px",
              color: "var(--muted-foreground, #64748b)",
            }}
          >
            Memuat data Dashboard...
          </div>
        }
      >
        <ManagementDashboardData
          access={access}
          searchParams={searchParams}
          companyName={company.name}
        />
      </Suspense>
    </>
  );
}