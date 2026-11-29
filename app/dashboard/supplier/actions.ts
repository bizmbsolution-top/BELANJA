"use server";

import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";

const SUPPLIER_ROLES = ["Procurement", "Finance", "Management"] as const;

type SupplierInput = {
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  isActive?: boolean;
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

export async function createSupplier(input: SupplierInput): Promise<ActionResult> {
  try {
    const actor = await requireAnyRole(SUPPLIER_ROLES);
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
    const { data: created, error: readError } = await admin.from("suppliers")
      .select("id,code,name,contact_person,phone,email,address,notes,is_active")
      .eq("tenant_id", actor.tenantId).eq("id", data).maybeSingle();
    // The audited RPC has already committed the Supplier. Do not report a failed
    // create if this optional follow-up read is temporarily unavailable; callers
    // can still select the returned ID and avoid duplicate submissions.
    if (readError || !created) return { ok: true, id: data };
    return { ok: true, id: data, supplier: created as SupplierCreated };
  } catch {
    return { ok: false, error: "Akses atau penyimpanan supplier gagal. Silakan muat ulang halaman." };
  }
}

export async function updateSupplier(
  supplierId: string,
  input: SupplierInput,
): Promise<ActionResult> {
  try {
    const actor = await requireAnyRole(SUPPLIER_ROLES);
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
    return { ok: true };
  } catch {
    return { ok: false, error: "Akses atau perubahan supplier gagal. Silakan muat ulang halaman." };
  }
}


type SupplierBankInput = {
  supplierId: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  isPrimary: boolean;
};

export async function createSupplierBankAccount(input: SupplierBankInput): Promise<ActionResult> {
  try {
    const actor = await requireAnyRole(SUPPLIER_ROLES);
    if (!actor.tenantId || !/^[0-9a-f-]{36}$/i.test(input?.supplierId ?? "")) {
      return { ok: false, error: "Supplier atau perusahaan aktif tidak valid." };
    }
    const bankName = String(input.bankName ?? "").trim();
    const accountName = String(input.accountName ?? "").trim();
    const accountNumber = String(input.accountNumber ?? "").trim();
    if (bankName.length < 2 || bankName.length > 100) return { ok: false, error: "Nama bank wajib diisi (2–100 karakter)." };
    if (accountName.length < 2 || accountName.length > 160) return { ok: false, error: "Nama pemilik rekening wajib diisi (2–160 karakter)." };
    if (accountNumber.length < 3 || accountNumber.length > 60) return { ok: false, error: "Nomor rekening wajib diisi (3–60 karakter)." };

    const admin = createAdminClient();
    const { data: supplier, error: supplierError } = await admin.from("suppliers")
      .select("id,name").eq("tenant_id", actor.tenantId).eq("id", input.supplierId).maybeSingle();
    if (supplierError || !supplier) return { ok: false, error: "Supplier tidak ditemukan pada perusahaan aktif." };

    const { data: created, error } = await admin.from("supplier_bank_accounts").insert({
      tenant_id: actor.tenantId, supplier_id: supplier.id,
      bank_name: bankName, account_name: accountName, account_number: accountNumber,
      is_primary: false, is_active: true, created_by: actor.userId, updated_by: actor.userId,
    }).select("id").single();
    if (error || !created) return { ok: false, error: "Rekening supplier gagal disimpan." };

    if (input.isPrimary) {
      const { error: demoteError } = await admin.from("supplier_bank_accounts").update({ is_primary: false, updated_at: new Date().toISOString(), updated_by: actor.userId })
        .eq("tenant_id", actor.tenantId).eq("supplier_id", supplier.id).neq("id", created.id);
      if (demoteError) return { ok: false, error: "Rekening tersimpan, tetapi rekening utama lama gagal diperbarui. Silakan muat ulang." };
      const { error: primaryError } = await admin.from("supplier_bank_accounts")
        .update({ is_primary: true, updated_at: new Date().toISOString(), updated_by: actor.userId })
        .eq("tenant_id", actor.tenantId).eq("id", created.id);
      if (primaryError) return { ok: false, error: "Rekening tersimpan, tetapi penetapan rekening utama gagal. Silakan muat ulang." };
    } else {
      const { count } = await admin.from("supplier_bank_accounts").select("id", { count: "exact", head: true })
        .eq("tenant_id", actor.tenantId).eq("supplier_id", supplier.id).eq("is_active", true).eq("is_primary", true);
      if (!count) await admin.from("supplier_bank_accounts").update({ is_primary: true }).eq("tenant_id", actor.tenantId).eq("id", created.id);
    }

    await admin.from("audit_logs").insert({
      tenant_id: actor.tenantId, actor_user_id: actor.userId, action: "supplier.updated",
      entity_type: "supplier", entity_id: supplier.id,
      after_data: { bank_account_added: true, bank_name: bankName, account_name: accountName, account_number_last4: accountNumber.slice(-4) },
    });
    return { ok: true, id: created.id };
  } catch {
    return { ok: false, error: "Akses atau penyimpanan rekening supplier gagal." };
  }
}

export async function setSupplierBankAccountStatus(
  supplierId: string, bankAccountId: string, isActive: boolean, isPrimary: boolean,
): Promise<ActionResult> {
  try {
    const actor = await requireAnyRole(SUPPLIER_ROLES);
    if (!actor.tenantId || !/^[0-9a-f-]{36}$/i.test(supplierId) || !/^[0-9a-f-]{36}$/i.test(bankAccountId)) {
      return { ok: false, error: "Data rekening tidak valid." };
    }
    const admin = createAdminClient();
    const { data: existing, error: lookupError } = await admin.from("supplier_bank_accounts")
      .select("id,supplier_id").eq("tenant_id", actor.tenantId).eq("supplier_id", supplierId).eq("id", bankAccountId).maybeSingle();
    if (lookupError || !existing) return { ok: false, error: "Rekening supplier tidak ditemukan." };
    if (isPrimary && !isActive) return { ok: false, error: "Rekening nonaktif tidak dapat dijadikan utama." };

    if (isPrimary) {
      const { error: demoteError } = await admin.from("supplier_bank_accounts").update({ is_primary: false, updated_at: new Date().toISOString(), updated_by: actor.userId })
        .eq("tenant_id", actor.tenantId).eq("supplier_id", supplierId).neq("id", bankAccountId);
      if (demoteError) return { ok: false, error: "Rekening utama lama gagal diperbarui." };
    }
    const { error } = await admin.from("supplier_bank_accounts").update({
      is_active: isActive, is_primary: isPrimary, updated_at: new Date().toISOString(), updated_by: actor.userId,
    }).eq("tenant_id", actor.tenantId).eq("supplier_id", supplierId).eq("id", bankAccountId);
    if (error) return { ok: false, error: "Status rekening gagal diperbarui." };
    await admin.from("audit_logs").insert({
      tenant_id: actor.tenantId, actor_user_id: actor.userId, action: "supplier.updated",
      entity_type: "supplier", entity_id: supplierId,
      after_data: { bank_account_id: bankAccountId, bank_account_active: isActive, bank_account_primary: isPrimary },
    });
    return { ok: true };
  } catch {
    return { ok: false, error: "Akses atau perubahan rekening supplier gagal." };
  }
}
