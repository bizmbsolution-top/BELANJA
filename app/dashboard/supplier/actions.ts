"use server";

import { AuthorizationError, getAccessContext, requireSupplierPermission } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";

type SupplierInput = {
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  isActive?: boolean;
  taxComponentIds?: string[];
};

type CleanSupplier = {
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
};

type SupplierCreated = { id: string; code: string; name: string; contact_person: string | null; phone: string | null; email: string | null; address: string | null; notes: string | null; is_active: boolean };
type ActionResult = { ok: true; id?: string; supplier?: SupplierCreated } | { ok: false; error: string };

function cleanInput(input: SupplierInput): CleanSupplier | string {
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  const contactPerson = typeof input?.contactPerson === "string" ? input.contactPerson.trim() : "";
  const phone = typeof input?.phone === "string" ? input.phone.trim() : "";
  const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
  const address = typeof input?.address === "string" ? input.address.trim() : "";
  const notes = typeof input?.notes === "string" ? input.notes.trim() : "";

  if (!name) return "Nama supplier wajib diisi.";
  if (name.length > 160) return "Nama supplier maksimal 160 karakter.";
  if (contactPerson.length > 120) return "Nama kontak maksimal 120 karakter.";
  if (phone.length > 40) return "Nomor telepon maksimal 40 karakter.";
  if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) {
    return "Alamat email supplier tidak valid.";
  }
  if (address.length > 500) return "Alamat maksimal 500 karakter.";
  if (notes.length > 1000) return "Catatan maksimal 1.000 karakter.";

  return {
    name,
    contactPerson: contactPerson || null,
    phone: phone || null,
    email: email || null,
    address: address || null,
    notes: notes || null,
  };
}

async function syncSupplierTaxAssignments(admin: ReturnType<typeof createAdminClient>, tenantId: string, supplierId: string, userId: string, rawIds?: string[]): Promise<string | null> {
  const ids = [...new Set(rawIds ?? [])];
  if (ids.length > 20 || ids.some(id => !/^[0-9a-f-]{36}$/i.test(id))) return "Pilihan pajak supplier tidak valid.";
  if (ids.length) {
    const { data: valid, error } = await admin.from("sales_invoice_deduction_components").select("id")
      .eq("tenant_id", tenantId).eq("is_active", true).contains("applies_to", ["AP"]).is("customer_id", null).in("id", ids);
    if (error || (valid ?? []).length !== ids.length) return "Salah satu pajak tidak aktif atau bukan pajak AP perusahaan ini.";
    const { error: upsertError } = await admin.from("supplier_tax_components").upsert(
      ids.map(component_id => ({tenant_id:tenantId,supplier_id:supplierId,component_id,created_by:userId})),
      {onConflict:"tenant_id,supplier_id,component_id"});
    if (upsertError) return "Profil supplier tersimpan, tetapi pilihan pajak gagal diperbarui. Buka ulang supplier dan simpan pilihan pajaknya.";
  }
  const { error: staleError } = ids.length
    ? await admin.from("supplier_tax_components").delete().eq("tenant_id",tenantId).eq("supplier_id",supplierId).not("component_id","in","(" + ids.join(",") + ")")
    : await admin.from("supplier_tax_components").delete().eq("tenant_id",tenantId).eq("supplier_id",supplierId);
  return staleError ? "Profil supplier tersimpan, tetapi sinkronisasi pilihan pajak belum selesai. Silakan simpan ulang." : null;
}
export async function createSupplier(input: SupplierInput): Promise<ActionResult> {
  try {
    const actor = await requireSupplierPermission("supplier.create");
    if (actor.tenantRole !== "superadmin" && actor.activeRole !== "Procurement") {
      return { ok: false, error: "Hanya Procurement yang dapat membuat data supplier." };
    }
    const values = cleanInput(input);
    if (typeof values === "string") return { ok: false, error: values };

    if (!actor.tenantId) return { ok: false, error: "Tenant aktif tidak ditemukan." };
    const admin = createAdminClient();
    const { data, error } = await admin.rpc("create_supplier_with_audit", {
      p_actor_user_id: actor.userId,
      p_tenant_id: actor.tenantId,
      p_name: values.name,
      p_contact_person: values.contactPerson,
      p_phone: values.phone,
      p_email: values.email,
      p_address: values.address,
      p_notes: values.notes,
    });

    if (error || typeof data !== "string" || !/^[0-9a-f-]{36}$/i.test(data)) {
      return { ok: false, error: "Supplier gagal disimpan. Silakan periksa data dan coba lagi." };
    }
    const taxError = await syncSupplierTaxAssignments(admin, actor.tenantId, data, actor.userId, input.taxComponentIds);
    if (taxError) return { ok: false, error: taxError };
    const { data: created, error: readError } = await admin.from("suppliers")
      .select("id,code,name,contact_person,phone,email,address,notes,is_active")
      .eq("tenant_id", actor.tenantId).eq("id", data).maybeSingle();
    // The audited RPC has already committed the Supplier. Do not report a failed
    // create if this optional follow-up read is temporarily unavailable; callers
    // can still select the returned ID and avoid duplicate submissions.
    if (readError || !created) return { ok: true, id: data };
    return { ok: true, id: data, supplier: created as SupplierCreated };
  } catch (error) {
    if (error instanceof AuthorizationError) return { ok: false, error: error.message };
    return { ok: false, error: "Penyimpanan supplier gagal karena layanan akses tidak dapat diverifikasi. Silakan muat ulang halaman." };
  }
}

export async function updateSupplier(
  supplierId: string,
  input: SupplierInput,
): Promise<ActionResult> {
  try {
    const actor = await requireSupplierPermission("supplier.update");
    if (actor.tenantRole !== "superadmin" && actor.activeRole !== "Procurement") {
      return { ok: false, error: "Hanya Procurement yang dapat mengubah data supplier." };
    }
    if (typeof supplierId !== "string" || !/^[0-9a-f-]{36}$/i.test(supplierId)) {
      return { ok: false, error: "Data supplier tidak valid." };
    }
    if (typeof input?.isActive !== "boolean") {
      return { ok: false, error: "Status supplier tidak valid." };
    }

    const values = cleanInput(input);
    if (typeof values === "string") return { ok: false, error: values };

    if (!actor.tenantId) return { ok: false, error: "Tenant aktif tidak ditemukan." };
    const admin = createAdminClient();
    const { data: existing, error: lookupError } = await admin.from("suppliers").select("id").eq("tenant_id", actor.tenantId).eq("id", supplierId).maybeSingle();
    if (lookupError || !existing) return { ok: false, error: "Supplier tidak ditemukan pada perusahaan aktif." };
    const { error } = await admin.rpc("update_supplier_with_audit", {
      p_supplier_id: supplierId,
      p_actor_user_id: actor.userId,
      p_name: values.name,
      p_contact_person: values.contactPerson,
      p_phone: values.phone,
      p_email: values.email,
      p_address: values.address,
      p_notes: values.notes,
      p_is_active: input.isActive,
    });

    if (error) {
      return { ok: false, error: "Perubahan supplier gagal disimpan. Silakan periksa data dan coba lagi." };
    }
    const taxError = await syncSupplierTaxAssignments(admin, actor.tenantId, supplierId, actor.userId, input.taxComponentIds);
    if (taxError) return { ok: false, error: taxError };
    return { ok: true };
  } catch (error) {
    if (error instanceof AuthorizationError) return { ok: false, error: error.message };
    return { ok: false, error: "Perubahan supplier gagal karena layanan akses tidak dapat diverifikasi. Silakan muat ulang halaman." };
  }
}


export type SupplierBankAccountInput = {
  id?: string;
  supplierId: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  isPrimary: boolean;
  isActive: boolean;
};

export async function saveSupplierBankAccount(input: SupplierBankAccountInput): Promise<ActionResult> {
  try {
    // Bank-account maintenance is a separate cashier workflow; do not require
    // the broader supplier.update permission, which would grant profile editing.
    const actor = await getAccessContext();
    if (actor.isOwner || !actor.tenantId) {
      return { ok: false, error: "Akses tenant tidak valid untuk mengelola rekening supplier." };
    }
    if (actor.tenantRole !== "superadmin" && actor.activeRole !== "Procurement" && actor.activeRole !== "Cashier") {
      return { ok: false, error: "Hanya Procurement, Kasir, atau Superadmin yang dapat mengelola rekening supplier." };
    }
    if (!actor.tenantId) return { ok: false, error: "Tenant aktif tidak ditemukan." };
    const supplierId = String(input?.supplierId ?? "");
    const bankName = String(input?.bankName ?? "").trim();
    const accountName = String(input?.accountName ?? "").trim();
    const accountNumber = String(input?.accountNumber ?? "").replace(/\s+/g, "");
    if (!/^[0-9a-f-]{36}$/i.test(supplierId)) return { ok: false, error: "Supplier tidak valid." };
    if (!bankName || bankName.length > 100) return { ok: false, error: "Nama bank wajib diisi (maksimal 100 karakter)." };
    if (!accountName || accountName.length > 160) return { ok: false, error: "Nama pemilik rekening wajib diisi (maksimal 160 karakter)." };
    if (!/^[0-9]{5,34}$/.test(accountNumber)) return { ok: false, error: "Nomor rekening harus berupa 5–34 digit angka." };
    if (input.id && !/^[0-9a-f-]{36}$/i.test(input.id)) return { ok: false, error: "ID rekening tidak valid." };

    const admin = createAdminClient();
    const { data: supplier, error: supplierError } = await admin.from("suppliers").select("id")
      .eq("tenant_id", actor.tenantId).eq("id", supplierId).maybeSingle();
    if (supplierError || !supplier) return { ok: false, error: "Supplier tidak ditemukan pada tenant aktif." };

    if (input.id) {
      const { data: existingAccount, error: accountLookupError } = await admin.from("supplier_bank_accounts").select("id")
        .eq("tenant_id",actor.tenantId).eq("supplier_id",supplierId).eq("id",input.id).maybeSingle();
      if (accountLookupError || !existingAccount) return { ok: false, error: "Rekening bank tidak ditemukan pada supplier ini." };
    }

    if (input.isPrimary && input.isActive) {
      const { error: clearError } = await admin.from("supplier_bank_accounts").update({is_primary:false,updated_by:actor.userId})
        .eq("tenant_id", actor.tenantId).eq("supplier_id", supplierId).eq("is_primary", true);
      if (clearError) return { ok: false, error: "Rekening utama sebelumnya gagal diperbarui." };
    }
    const values = {
      tenant_id: actor.tenantId, supplier_id: supplierId, bank_name: bankName,
      account_name: accountName, account_number: accountNumber,
      is_primary: Boolean(input.isPrimary && input.isActive), is_active: Boolean(input.isActive),
      updated_by: actor.userId,
    };
    const result = input.id
      ? await admin.from("supplier_bank_accounts").update(values).eq("tenant_id",actor.tenantId).eq("supplier_id",supplierId).eq("id",input.id).select("id").maybeSingle()
      : await admin.from("supplier_bank_accounts").insert({...values,created_by:actor.userId}).select("id").single();
    if (result.error || !result.data) return { ok: false, error: "Rekening bank gagal disimpan. Periksa kembali data rekening." };
    return { ok: true, id: result.data.id };
  } catch (error) {
    if (error instanceof AuthorizationError) return { ok: false, error: error.message };
    return { ok: false, error: "Pengelolaan rekening gagal karena akses tidak dapat diverifikasi." };
  }
}
