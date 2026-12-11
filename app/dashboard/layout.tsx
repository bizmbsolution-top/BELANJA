import { redirect } from "next/navigation";
import { guardPage, requireActiveUser } from "@/lib/auth/authorization";
import DashboardShell from "./dashboard-shell";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

function logLayoutTiming(stage: string, startedAt: number) {
  console.info("[dashboard-perf]", JSON.stringify({ stage, durationMs: Date.now() - startedAt }));
}

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const context = await guardPage(requireActiveUser);
  const layoutUserStartedAt = Date.now();
  const authClient = await createClient();
  const { data: { user } } = await authClient.auth.getUser();
  logLayoutTiming("layout.supabase_get_user", layoutUserStartedAt);
  const metadataName = user?.user_metadata?.full_name ?? user?.user_metadata?.name ?? user?.user_metadata?.display_name;
  const displayName = typeof metadataName === "string" && metadataName.trim()
    ? metadataName.trim()
    : context.email.split("@")[0];

  // Platform Owner has a separate console and is not a tenant Superadmin.
  if (context.isOwner) redirect("/platform");
  if (!context.tenantId) redirect("/akses-ditolak?reason=inactive");

  const admin = createAdminClient();

  // These reads are independent after the access context is verified.
  // Run them concurrently to avoid serial network round-trips.
  const layoutParallelStartedAt = Date.now();
  const [companyResult, membershipsResult, apPermissionResult] = await Promise.all([
    admin
      .from("tenants")
      .select("name,logo_url")
      .eq("id", context.tenantId)
      .maybeSingle(),
    admin
      .from("tenant_memberships")
      .select("tenant_id, tenants!inner(id, name, status)")
      .eq("user_id", context.userId)
      .eq("is_active", true)
      .eq("tenants.status", "active"),
    context.tenantRole === "superadmin"
      ? Promise.resolve({ data: { effect: "allow" }, error: null })
      : admin
          .from("tenant_user_permission_overrides")
          .select("effect")
          .eq("tenant_id", context.tenantId)
          .eq("user_id", context.userId)
          .eq("permission_key", "ap.view")
          .maybeSingle(),
  ]);

  logLayoutTiming("layout.branding_memberships_ap_permission", layoutParallelStartedAt);
  const { data: company, error: companyError } = companyResult;
  if (companyError || !company) throw new Error("Profil perusahaan aktif gagal dimuat.");

  const { data: memberships } = membershipsResult;
  const { data: apPermission, error: apPermissionError } = apPermissionResult;
  if (apPermissionError) throw new Error("Izin menu AP gagal diperiksa.");
  const canViewAp = apPermission?.effect === "allow";

  const activeProfilesStartedAt = Date.now();
  const tenantIds = (memberships ?? []).map((item) => item.tenant_id);
  const { data: activeProfiles } = tenantIds.length
    ? await admin
        .from("tenant_user_access_profiles")
        .select("tenant_id")
        .eq("user_id", context.userId)
        .in("tenant_id", tenantIds)
        .eq("is_active", true)
    : { data: [] as { tenant_id: string }[] };
  logLayoutTiming("layout.active_tenant_profiles", activeProfilesStartedAt);
  const validTenantIds = new Set((activeProfiles ?? []).map((item) => item.tenant_id));
  const availableTenants = (memberships ?? [])
    .filter((item) => validTenantIds.has(item.tenant_id))
    .map((item) => {
      const tenant = Array.isArray(item.tenants) ? item.tenants[0] : item.tenants;
      return tenant ? { id: item.tenant_id, name: tenant.name } : null;
    })
    .filter((item): item is { id: string; name: string } => Boolean(item));

  return (
    <DashboardShell
      email={context.email}
      displayName={displayName}
      roles={context.displayRoles}
      isSuperadmin={context.tenantRole === "superadmin"}
      activeTenantId={context.tenantId}
      availableTenants={availableTenants}
      availableRoles={context.availableRoles}
      activeRole={context.activeRole}
      companyName={company.name}
      companyLogoUrl={company.logo_url}
      canViewAp={canViewAp}
    >
      {children}
    </DashboardShell>
  );
}
