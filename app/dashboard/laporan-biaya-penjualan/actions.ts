"use server";

import { revalidatePath } from "next/cache";
import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";

type Result = { ok: true; id?: string } | { ok: false; error: string };
const uuid = (value: string) => /^[0-9a-f-]{36}$/i.test(value);

export async function closeSalesExpensePeriod(input: { projectId: string; periodMonth: string }): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Cashier"]);
    if (!uuid(input?.projectId ?? "") || !/^\d{4}-\d{2}-01$/.test(input?.periodMonth ?? "")) {
      return { ok: false, error: "Project atau periode closing tidak valid." };
    }

    const [year, month] = input.periodMonth.split("-").map(Number);
    if (month < 1 || month > 12) {
      return { ok: false, error: "Project atau periode closing tidak valid." };
    }

    const tenantId = actor.tenantId;
    if (!tenantId) return { ok: false, error: "Tenant akun tidak valid. Silakan login kembali." };

    const admin = createAdminClient();
    const { data: project, error: projectError } = await admin
      .from("projects")
      .select("id,is_active")
      .eq("tenant_id", tenantId)
      .eq("id", input.projectId)
      .maybeSingle();

    if (projectError || !project?.is_active) {
      return { ok: false, error: "Project tidak aktif atau tidak ditemukan." };
    }

    if (actor.tenantRole !== "superadmin") {
      const { data: permission, error: permissionError } = await admin
        .from("tenant_user_permission_overrides").select("effect")
        .eq("tenant_id", tenantId).eq("user_id", actor.userId).eq("permission_key", "payment.post").maybeSingle();
      if (permissionError || permission?.effect !== "allow") {
        return { ok: false, error: "Permission payment.post diperlukan untuk closing Kasir." };
      }

      const { data: scope, error } = await admin
        .from("tenant_user_work_scopes").select("scope_mode,resource_ids")
        .eq("tenant_id", tenantId).eq("user_id", actor.userId).eq("dimension", "project").maybeSingle();
      if (error || !scope) return { ok: false, error: "Area kerja Project belum diatur oleh Superadmin perusahaan." };
      if (scope.scope_mode !== "all" && !(scope.scope_mode === "selected" && scope.resource_ids?.includes(project.id))) {
        return { ok: false, error: "Project di luar area kerja akun Anda." };
      }
    }

    const nextMonth = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
    const { count: activeApCount, error: apCheckError } = await admin
      .from("expenses").select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId).eq("project_id", project.id)
      .eq("ap_version", 2).neq("status", "Dibatalkan")
      .gte("expense_date", input.periodMonth).lt("expense_date", nextMonth);
    if (apCheckError) return { ok: false, error: "Data AP manual untuk validasi closing gagal diperiksa." };
    if ((activeApCount ?? 0) > 0) {
      return { ok: false, error: "Closing ditahan: periode ini memiliki AP manual yang belum masuk perhitungan closing. Jangan lakukan closing sampai integrasi AP selesai." };
    }

    const { data, error } = await admin.rpc("close_sales_expense_period", {
      p_project_id: project.id,
      p_period_month: input.periodMonth,
      p_actor_user_id: actor.userId,
    });
    if (error) {
      const message = error.message || "";
      if (message.includes("belum Paid") || message.includes("belum memiliki voucher")) {
        return { ok: false, error: "Closing ditolak: masih ada voucher Outstanding atau belum memiliki voucher." };
      }
      if (message.includes("sudah pernah")) return { ok: false, error: "Periode Project ini sudah pernah di-closing." };
      return { ok: false, error: "Closing gagal. Periksa status seluruh voucher biaya penjualan." };
    }
    revalidatePath("/dashboard/laporan-biaya-penjualan");
    revalidatePath("/dashboard/pengeluaran");
    return { ok: true, id: data as string };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Akses closing ditolak." };
  }
}
