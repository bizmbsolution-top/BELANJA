import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import SupplierManager, { type Supplier } from "./supplier-manager";
import type { SupplierBankAccount } from "./supplier-bank-accounts";

const SUPPLIER_ROLES = ["Procurement", "Finance", "Management"] as const;

export default async function SupplierPage() {
  const context = await requireAnyRole(SUPPLIER_ROLES);
  if (!context.tenantId) throw new Error("Perusahaan aktif tidak ditemukan.");
  const admin = createAdminClient();
  const [{ data, error }, { data: bankAccounts, error: bankError }] = await Promise.all([
    admin.from("suppliers")
      .select("id, code, name, contact_person, phone, email, address, notes, is_active")
      .eq("tenant_id", context.tenantId).order("name", { ascending: true }).limit(500),
    admin.from("supplier_bank_accounts")
      .select("id,supplier_id,bank_name,account_name,account_number,is_primary,is_active")
      .eq("tenant_id", context.tenantId).order("is_primary", { ascending: false }).order("bank_name"),
  ]);
  if (error || bankError) throw new Error("Data supplier atau rekening supplier gagal dimuat.");
  return <SupplierManager
    initialSuppliers={(data ?? []) as Supplier[]}
    bankAccounts={(bankAccounts ?? []) as SupplierBankAccount[]}
  />;
}
