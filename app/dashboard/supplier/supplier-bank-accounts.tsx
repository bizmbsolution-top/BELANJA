"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupplierBankAccount, setSupplierBankAccountStatus } from "./actions";
import styles from "./supplier.module.css";

export type SupplierBankAccount = {
  id: string;
  supplier_id: string;
  bank_name: string;
  account_name: string;
  account_number: string;
  is_primary: boolean;
  is_active: boolean;
};

export default function SupplierBankAccounts({ supplierId, accounts }: { supplierId: string; accounts: SupplierBankAccount[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [bankName, setBankName] = useState("");
  const [accountName, setAccountName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [isPrimary, setIsPrimary] = useState(accounts.length === 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    setSaving(true); setError("");
    const result = await createSupplierBankAccount({ supplierId, bankName, accountName, accountNumber, isPrimary });
    setSaving(false);
    if (!result.ok) { setError(result.error); return; }
    setBankName(""); setAccountName(""); setAccountNumber(""); setOpen(false);
    router.refresh();
  }

  async function change(account: SupplierBankAccount, active: boolean, primary: boolean) {
    const result = await setSupplierBankAccountStatus(supplierId, account.id, active, primary);
    if (!result.ok) { setError(result.error); return; }
    router.refresh();
  }

  return (
    <section style={{ flexBasis: "100%", width: "100%", marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--border, #d9e0e8)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <strong style={{ fontSize: 13 }}>Rekening Pembayaran ({accounts.length})</strong>
        <button type="button" className={styles.secondaryButton} onClick={() => { setOpen(!open); setError(""); }}>
          {open ? "Tutup" : "+ Tambah Rekening"}
        </button>
      </div>
      {accounts.length > 0 && <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
        {accounts.map((account) => <div key={account.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", padding: 10, borderRadius: 10, background: "var(--surface-muted, rgba(120,130,150,.08))" }}>
          <div style={{ minWidth: 180 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong>{account.bank_name}</strong>
              {account.is_primary && <span className={styles.active}>Utama</span>}
              {!account.is_active && <span className={styles.inactive}>Nonaktif</span>}
            </div>
            <small>{account.account_name} · {account.account_number}</small>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {account.is_active && !account.is_primary && <button type="button" className={styles.editButton} onClick={() => void change(account, true, true)}>Jadikan Utama</button>}
            <button type="button" className={styles.editButton} onClick={() => void change(account, !account.is_active, account.is_active ? false : account.is_primary)}>
              {account.is_active ? "Nonaktifkan" : "Aktifkan"}
            </button>
          </div>
        </div>)}
      </div>}
      {open && <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10, marginTop: 12 }}>
        <label className={styles.field}><span>Nama Bank</span><input value={bankName} onChange={(e) => setBankName(e.target.value)} maxLength={100} placeholder="Contoh: BCA" /></label>
        <label className={styles.field}><span>Nama Pemilik Rekening</span><input value={accountName} onChange={(e) => setAccountName(e.target.value)} maxLength={160} placeholder="Nama sesuai rekening" /></label>
        <label className={styles.field}><span>Nomor Rekening</span><input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} maxLength={60} placeholder="Nomor rekening" /></label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}><input type="checkbox" checked={isPrimary} onChange={(e) => setIsPrimary(e.target.checked)} /> Jadikan rekening utama</label>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.formActions}><button type="button" className={styles.primaryButton} disabled={saving || !bankName.trim() || !accountName.trim() || !accountNumber.trim()} onClick={() => void save()}>{saving ? "Menyimpan..." : "Simpan Rekening"}</button></div>
      </div>}
      {error && !open && <p className={styles.error} role="alert">{error}</p>}
    </section>
  );
}
