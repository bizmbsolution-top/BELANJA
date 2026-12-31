"use server";
import { revalidatePath } from "next/cache";
import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";

type Result = { ok: true; id?: string; addressId?: string } | { ok: false; error: string };
export async function saveCustomer(input: {
  id?: string; taxComponentIds?: string[]; name: string; phone: string; email: string; billingAddress: string; notes: string; active: boolean; warehouseAddresses: {id?:string;label:string;address:string}[];
}): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Sales"]);
    if (!actor.tenantId) return { ok: false, error: "Tenant aktif tidak ditemukan." };
    if (!input.name?.trim() || input.name.trim().length < 2) return { ok: false, error: "Nama pelanggan minimal 2 karakter." };
    if (input.id) {
      const { data: existing, error: lookupError } = await createAdminClient().from("customers").select("id").eq("tenant_id", actor.tenantId).eq("id", input.id).maybeSingle();
      if (lookupError || !existing) return { ok: false, error: "Pelanggan tidak ditemukan pada perusahaan aktif." };
    }
    const { data, error } = await createAdminClient().rpc("save_customer_with_addresses_with_audit", {
      p_customer_id: input.id || null, p_actor_user_id: actor.userId, p_tenant_id: actor.tenantId, p_name: input.name,
      p_phone: input.phone, p_email: input.email, p_billing_address: input.billingAddress, p_notes: input.notes,
      p_is_active: input.active, p_warehouse_addresses: input.warehouseAddresses,
    });
    if (error || !data) return { ok: false, error: error?.message ?? "Pelanggan gagal disimpan." };
    const customerId = data as string;
    const selectedTaxIds = [...new Set(input.taxComponentIds ?? [])];
    if (selectedTaxIds.length > 20 || selectedTaxIds.some(id => !/^[0-9a-f-]{36}$/i.test(id))) return { ok: false, error: "Pilihan pajak pelanggan tidak valid." };
    if (selectedTaxIds.length) {
      const { data: validTaxes, error: taxError } = await createAdminClient().from("sales_invoice_deduction_components")
        .select("id").eq("tenant_id", actor.tenantId).eq("is_active", true).contains("applies_to", ["AR"])
        .is("customer_id", null).in("code", ["PPN","PPH21","PPH23","PPH4(2)","PPNBM","BM"]).in("id", selectedTaxIds);
      if (taxError || (validTaxes ?? []).length !== selectedTaxIds.length) return { ok: false, error: "Salah satu pajak tidak aktif atau bukan pajak AR perusahaan ini." };
      const { error: upsertError } = await createAdminClient().from("customer_tax_components")
        .upsert(selectedTaxIds.map(component_id => ({tenant_id:actor.tenantId,customer_id:customerId,component_id,created_by:actor.userId})), {onConflict:"tenant_id,customer_id,component_id"});
      if (upsertError) return { ok: false, error: "Data pelanggan tersimpan, tetapi pilihan pajak gagal diperbarui. Silakan buka ulang dan simpan pilihan pajaknya." };
    }
    const { error: staleError } = selectedTaxIds.length
      ? await createAdminClient().from("customer_tax_components").delete().eq("tenant_id",actor.tenantId).eq("customer_id",customerId).not("component_id","in","(" + selectedTaxIds.join(",") + ")")
      : await createAdminClient().from("customer_tax_components").delete().eq("tenant_id",actor.tenantId).eq("customer_id",customerId);
    if (staleError) return { ok: false, error: "Data pelanggan tersimpan, tetapi sinkronisasi pilihan pajak belum selesai. Silakan simpan ulang." };
    const { data: firstAddress } = input.warehouseAddresses.length
      ? await createAdminClient().from("customer_warehouse_addresses").select("id")
          .eq("tenant_id", actor.tenantId).eq("customer_id", customerId).eq("is_active", true)
          .order("created_at", { ascending: true }).limit(1).maybeSingle()
      : { data: null };
    revalidatePath("/dashboard/pelanggan"); revalidatePath("/dashboard/penjualan");
    return { ok: true, id: customerId, addressId: firstAddress?.id };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Pelanggan gagal disimpan." }; }
}
