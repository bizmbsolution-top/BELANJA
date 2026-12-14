"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireMenuViewPermission } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";

export async function setFinanceOpeningBalance(formData: FormData) {
  const context = await requireMenuViewPermission("cash_bank.view", ["Finance"]);
  if (!context.tenantId) redirect("/akses-ditolak");

  const openingDate = String(formData.get("openingDate") ?? "");
  const amountText = String(formData.get("amount") ?? "").trim();
  const normalizedAmount = amountText.replace(/\D/g, "");
  const notes = String(formData.get("notes") ?? "").trim();
  const amount = Number(normalizedAmount);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(openingDate) || !normalizedAmount || !Number.isSafeInteger(amount) || !Number.isFinite(amount) || amount < 0) {
    redirect("/dashboard/laporan-keuangan?openingError=Periksa%20tanggal%20dan%20nominal%20saldo%20awal.");
  }

  const db = createAdminClient();
  const { error } = await db.rpc("set_finance_opening_balance_with_audit", {
    p_tenant_id: context.tenantId,
    p_actor_user_id: context.userId,
    p_opening_date: openingDate,
    p_amount: amount,
    p_notes: notes || null,
  });

  if (error) {
    redirect("/dashboard/laporan-keuangan?openingError=" + encodeURIComponent(error.message));
  }

  revalidatePath("/dashboard/laporan-keuangan");
  redirect("/dashboard/laporan-keuangan?openingSaved=1");
}
