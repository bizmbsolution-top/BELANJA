"use server";

import { revalidatePath } from "next/cache";
import { AuthorizationError, requireApPermission } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";

type ApLineInput = {
  expense_category_id: string;
  description: string;
  amount: number;
};
type ApDraftInput = {
  expense_date: string;
  recipient_supplier_id: string;
  project_id: string;
  sales_order_id?: string | null;
  summary?: string;
  lines: ApLineInput[];
};
type ApActionResult = { ok: true; id?: string } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validate(input: ApDraftInput): string | null {
  if (!validDate(input?.expense_date)) return "Tanggal AP tidak valid.";
  if (!UUID.test(input?.recipient_supplier_id ?? "")) return "Supplier wajib dipilih.";
  if (!UUID.test(input?.project_id ?? "")) return "Project wajib dipilih.";
  if (input.sales_order_id && !UUID.test(input.sales_order_id)) return "Referensi BA/Invoice tidak valid.";
  if (input.summary !== undefined && (typeof input.summary !== "string" || input.summary.length > 1000)) return "Keterangan maksimal 1.000 karakter.";
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 50) return "AP harus memiliki 1 sampai 50 rincian biaya.";
  for (const [index, line] of input.lines.entries()) {
    if (!UUID.test(line?.expense_category_id ?? "")) return `Kategori pada rincian ${index + 1} wajib dipilih.`;
    if (typeof line.description !== "string" || line.description.length > 500) {
      return `Keterangan rincian ${index + 1} maksimal 500 karakter.`;
    }
    if (!Number.isSafeInteger(line.amount) || line.amount <= 0) return `Nominal rincian ${index + 1} harus berupa Rupiah positif.`;
  }
  return null;
}

function authorizationMessage(error: unknown, fallback: string): string {
  if (error instanceof AuthorizationError) return error.message;
  return fallback;
}

function databaseMessage(message: string | undefined, fallback: string): string {
  const known: Array<[string, string]> = [
    ["Explicit AP permission is required", "Izin AP belum terbaca oleh layanan penyimpanan. Keluar lalu masuk kembali, kemudian coba lagi."],
    ["Finance role is required for AP", "Akun aktif belum terbaca dengan Role Finance. Periksa Role pengguna."],
    ["Project work scope does not permit AP access", "Scope Project akun ini belum mengizinkan Project yang dipilih."],
    ["Project is outside the actor work scope", "Project yang dipilih berada di luar Area Kerja akun ini."],
    ["Project is unavailable in the active tenant", "Project tidak tersedia pada perusahaan aktif."],
    ["Supplier is unavailable in the active tenant", "Supplier tidak tersedia atau tidak aktif pada perusahaan ini."],
    ["BA/Invoice is unavailable for the selected Project", "Referensi BA/Invoice tidak sesuai dengan Project yang dipilih."],
    ["Kategori ini memerlukan referensi BA", "Kategori biaya yang dipilih menggunakan formula. Pilih referensi BA agar nominal dapat dihitung."],
    ["Nilai dasar persentase belum tersedia pada BA", "Nilai dasar persentase belum tersedia pada BA yang dipilih."],
    ["Berat diterima belum tersedia pada BA", "Data berat diterima pada BA belum tersedia untuk menghitung biaya."],
    ["Nilai grade final belum tersedia pada BA", "Data grade final pada BA belum tersedia untuk menghitung biaya."],
    ["Berat diterima atau grade final belum tersedia pada BA", "Data berat atau grade final pada BA belum lengkap untuk menghitung biaya."],
    ["Formula menghasilkan nominal nol atau tidak valid", "Hasil formula kategori biaya nol atau tidak valid. Periksa tarif dan data BA."],
    ["Transaction deduction categories cannot be recorded as company AP", "Kategori ini merupakan potongan transaksi dan tidak dapat dicatat sebagai AP perusahaan."],
    ["Expense category is unavailable in the active tenant", "Kategori biaya tidak aktif atau tidak tersedia pada perusahaan ini."],
    ["AP line", "Rincian AP ditolak oleh validasi kategori atau nominal. Periksa kembali rincian biaya."],
    ["AP actor or tenant is inactive", "Akun Finance atau perusahaan aktif tidak dapat diverifikasi oleh layanan AP."],
  ];
  const match = known.find(([needle]) => message?.includes(needle));
  if (match) return match[1];
  if (message) {
    const safeMessage = message.replace(/[\\u0000-\\u001f\\u007f]/g, " ").replace(/\\s+/g, " ").trim().slice(0, 240);
    if (safeMessage) return `Database menolak penyimpanan: ${safeMessage}`;
  }
  return fallback;
}

export async function createApDraft(input: ApDraftInput): Promise<ApActionResult> {
  try {
    const actor = await requireApPermission("ap.create");
    const invalid = validate(input);
    if (invalid) return { ok: false, error: invalid };
    if (!actor.tenantId) return { ok: false, error: "Perusahaan aktif tidak ditemukan." };

    const admin = createAdminClient();
    const { data, error } = await admin.rpc("ap_create_draft_with_audit", {
      p_actor_user_id: actor.userId,
      p_tenant_id: actor.tenantId,
      p_expense_date: input.expense_date,
      p_recipient_supplier_id: input.recipient_supplier_id,
      p_project_id: input.project_id,
      p_sales_order_id: input.sales_order_id || null,
      p_summary: (input.summary ?? "").trim() || null,
      p_lines: input.lines.map((line) => ({
        expense_category_id: line.expense_category_id,
        description: line.description.trim(),
        amount: line.amount,
      })),
    });
    if (error) {
      return { ok: false, error: databaseMessage(error.message, "Draft AP gagal disimpan. Periksa data dan Area Kerja akun Anda.") };
    }
    if (typeof data !== "string" || !UUID.test(data)) {
      return { ok: false, error: "Draft AP belum tersimpan karena layanan tidak mengembalikan nomor dokumen. Coba muat ulang." };
    }
    revalidatePath("/dashboard/ap");
    return { ok: true, id: data };
  } catch (error) {
    return { ok: false, error: authorizationMessage(error, "Penyimpanan Draft AP gagal karena sesi atau layanan akses tidak dapat diverifikasi. Muat ulang halaman dan coba lagi.") };
  }
}

export async function updateApDraft(expenseId: string, input: ApDraftInput): Promise<ApActionResult> {
  try {
    const actor = await requireApPermission("ap.update");
    const invalid = validate(input);
    if (invalid) return { ok: false, error: invalid };
    if (!UUID.test(expenseId) || !actor.tenantId) return { ok: false, error: "Dokumen AP tidak valid." };

    const admin = createAdminClient();
    const { error } = await admin.rpc("ap_update_draft_with_audit", {
      p_expense_id: expenseId,
      p_actor_user_id: actor.userId,
      p_tenant_id: actor.tenantId,
      p_expense_date: input.expense_date,
      p_recipient_supplier_id: input.recipient_supplier_id,
      p_project_id: input.project_id,
      p_sales_order_id: input.sales_order_id || null,
      p_summary: (input.summary ?? "").trim() || null,
      p_lines: input.lines.map((line) => ({
        expense_category_id: line.expense_category_id,
        description: line.description.trim(),
        amount: line.amount,
      })),
    });
    if (error) return { ok: false, error: databaseMessage(error.message, "Perubahan Draft AP gagal disimpan. Periksa status dokumen dan Area Kerja akun Anda.") };
    revalidatePath("/dashboard/ap");
    return { ok: true, id: expenseId };
  } catch (error) {
    return { ok: false, error: authorizationMessage(error, "Perubahan Draft AP gagal karena sesi atau layanan akses tidak dapat diverifikasi. Muat ulang halaman dan coba lagi.") };
  }
}

export async function submitApDocument(expenseId: string): Promise<ApActionResult> {
  try {
    const actor = await requireApPermission("ap.submit");
    if (!UUID.test(expenseId) || !actor.tenantId) return { ok: false, error: "Dokumen AP tidak valid." };
    const admin = createAdminClient();
    const { error } = await admin.rpc("ap_submit_with_audit", {
      p_expense_id: expenseId,
      p_actor_user_id: actor.userId,
      p_tenant_id: actor.tenantId,
    });
    if (error) return { ok: false, error: databaseMessage(error.message, "AP gagal disubmit. Pastikan dokumen masih Draft dan datanya valid.") };
    revalidatePath("/dashboard/ap");
    return { ok: true, id: expenseId };
  } catch (error) {
    return { ok: false, error: authorizationMessage(error, "Proses submit AP gagal karena sesi atau layanan akses tidak dapat diverifikasi. Muat ulang halaman dan coba lagi.") };
  }
}

type ApQuickAddSupplierInput = {
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
};

type ApQuickAddSupplierCreated = { id: string; code: string; name: string; contact_person: string | null; phone: string | null; email: string | null; address: string | null; notes: string | null; is_active: boolean };
type ApQuickAddSupplierResult = { ok: true; id?: string; supplier?: ApQuickAddSupplierCreated } | { ok: false; error: string };

/**
 * Creates a Supplier through the Draft AP quick-add path.
 *
 * The caller must hold the `ap.create` permission (explicit individual
 * allow, or be the Tenant Superadmin. This permission is scoped
 * to the Draft AP context only: it never opens the Master Supplier page or
 * grants supplier.update / supplier.archive.
 */
export async function createApSupplier(input: ApQuickAddSupplierInput): Promise<ApQuickAddSupplierResult> {
  try {
    const actor = await requireApPermission("ap.create");
    const cleanInputResult = cleanSupplierQuickAddInput(input);
    if (typeof cleanInputResult === "string") return { ok: false, error: cleanInputResult };

    if (!actor.tenantId) return { ok: false, error: "Tenant aktif tidak ditemukan." };
    const admin = createAdminClient();
    const { data, error } = await admin.rpc("create_supplier_with_audit", {
      p_actor_user_id: actor.userId,
      p_tenant_id: actor.tenantId,
      p_name: cleanInputResult.name,
      p_contact_person: cleanInputResult.contactPerson,
      p_phone: cleanInputResult.phone,
      p_email: cleanInputResult.email,
      p_address: cleanInputResult.address,
      p_notes: cleanInputResult.notes,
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
    return { ok: true, id: data, supplier: created as ApQuickAddSupplierCreated };
  } catch {
    return { ok: false, error: "Akses atau penyimpanan supplier gagal. Silakan muat ulang halaman." };
  }
}

function cleanSupplierQuickAddInput(input: ApQuickAddSupplierInput): CleanQuickAddSupplier | string {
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

type CleanQuickAddSupplier = {
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
};
