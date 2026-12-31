"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createSupplier, updateSupplier, saveSupplierBankAccount } from "./actions";
import styles from "./supplier.module.css";

export type TaxOption = {id:string;code:string;name:string;tax_type:string;tax_direction:string;calculation_method:string;default_value:number};
export type SupplierBankAccount = {id:string;supplier_id:string;bank_name:string;account_name:string;account_number:string;is_primary:boolean;is_active:boolean};
export type Supplier = {
  tax_component_ids:string[];
  id: string; code: string; name: string; contact_person: string | null; phone: string | null;
  email: string | null; address: string | null; notes: string | null; is_active: boolean;
};
type PurchaseRow = { id: string; code: string; request_date: string; supplier_id: string; project_id: string | null; status: string; estimated_weight_kg: number | null; price_per_kg: number | null; created_at: string };
type ReceiptRow = { id: string; code: string; purchase_request_id: string; receipt_date: string; status: string; gross_purchase_amount: number | null; supplier_credit_amount: number | null; net_purchase_amount: number | null; real_price_per_kg: number | null; accepted_weight_kg: number | null; rejected_weight_kg: number | null; created_at: string };
type PaymentRow = { id: string; code: string; receipt_id: string; amount: number; paid_amount: number | null; status: string; requested_at: string; paid_at: string | null; payment_method: string | null; tax_added_amount?:number|null; tax_withheld_amount?:number|null; net_paid_amount?:number|null };
type ReceivableRow = { id: string; supplier_id: string; original_amount: number; remaining_amount: number; status: string; supplier_decision_note: string | null; created_at: string; source_receipt_id: string | null; source_down_payment_id: string | null; source_return_credit_id: string | null };
type AllocationRow = { id: string; supplier_receivable_id: string; receipt_id: string | null; purchase_request_id: string | null; amount: number; created_at: string; reversed_at: string | null; reversal_reason: string | null };
type RefundReceiptRow = { id: string; supplier_receivable_id: string; amount: number; received_at: string; payment_method: string; reference_note: string | null; evidence_path: string };
type DownPaymentRow = { id: string; supplier_id: string; purchase_request_id: string; code: string; amount: number; paid_amount: number | null; status: string; requested_at: string; paid_at: string | null };
type CreditRow = { id: string; supplier_id: string; credit_amount: number; remaining_amount: number; status: string; decision: string | null; created_at: string };
type ProjectRow = { id: string; code: string; name: string };
export type SupplierHistoryData = {
  supplierId: string; purchases: PurchaseRow[]; receipts: ReceiptRow[]; payments: PaymentRow[];
  receivables: ReceivableRow[]; allocations: AllocationRow[]; refundReceipts: RefundReceiptRow[]; downPayments: DownPaymentRow[];
  returnCredits: CreditRow[]; projects: ProjectRow[];
};
type BankFormState = {id?:string;bankName:string;accountName:string;accountNumber:string;isPrimary:boolean;isActive:boolean};
const EMPTY_BANK_FORM:BankFormState = {bankName:"",accountName:"",accountNumber:"",isPrimary:false,isActive:true};
type FormState = { name: string; contactPerson: string; phone: string; email: string; address: string; notes: string; isActive: boolean; taxComponentIds:string[] };
const EMPTY_FORM: FormState = { name: "", contactPerson: "", phone: "", email: "", address: "", notes: "", isActive: true, taxComponentIds:[] };
const money = (value: number | null | undefined) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(Number(value ?? 0));
const date = (value: string | null | undefined) => value ? new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(value)) : "—";
const sum = (values: Array<number | null | undefined>) => values.reduce<number>((total, value) => total + Number(value ?? 0), 0);
const outstanding = (payment: PaymentRow) => ["Lunas", "Ditolak", "Dibatalkan"].includes(payment.status) ? 0 : Math.max(0, Number(payment.amount ?? 0) - Number(payment.paid_amount ?? 0));

export default function SupplierManager({ initialSuppliers, initialBankAccounts, history, taxOptions, canManage = false, canManageBankAccounts = false }: { initialSuppliers: Supplier[]; initialBankAccounts:SupplierBankAccount[]; history: SupplierHistoryData[]; taxOptions:TaxOption[]; canManage?: boolean; canManageBankAccounts?: boolean }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<"profil" | "transaksi" | "keuangan">("profil");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [bankForm,setBankForm] = useState<BankFormState>(EMPTY_BANK_FORM);
  const [bankFormOpen,setBankFormOpen] = useState(false);
  const [bankSaving,setBankSaving] = useState(false);
  const [bankError,setBankError] = useState("");
  const selectedBankAccounts = initialBankAccounts.filter(a=>a.supplier_id===selectedId);


  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return initialSuppliers.filter((s) => !term || [s.code, s.name, s.contact_person, s.phone, s.email].some((v) => v?.toLowerCase().includes(term)));
  }, [initialSuppliers, query]);
  const selected = initialSuppliers.find((s) => s.id === selectedId) ?? null;
  const selectedHistory = history.find((h) => h.supplierId === selectedId);
  const inDateRange = (value: string | null | undefined) => {
    if (!value) return !dateFrom && !dateTo;
    const day = value.slice(0, 10);
    return (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo);
  };
  const filteredPurchases = (selectedHistory?.purchases ?? []).filter((row) => inDateRange(row.request_date));
  const filteredReceipts = (selectedHistory?.receipts ?? []).filter((row) => inDateRange(row.receipt_date));
  const filteredPayments = (selectedHistory?.payments ?? []).filter((row) => inDateRange(row.paid_at || row.requested_at));
  const filteredReceivables = (selectedHistory?.receivables ?? []).filter((row) => inDateRange(row.created_at));
  const filteredAllocations = (selectedHistory?.allocations ?? []).filter((row) => inDateRange(row.created_at));
  const filteredRefundReceipts = (selectedHistory?.refundReceipts ?? []).filter((row) => inDateRange(row.received_at));
  const filteredDownPayments = (selectedHistory?.downPayments ?? []).filter((row) => inDateRange(row.paid_at || row.requested_at));
  const filteredCredits = (selectedHistory?.returnCredits ?? []).filter((row) => inDateRange(row.created_at));

  function exportExcel() {
    if (!selected || !selectedHistory) return;
    const escapeCell = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const rows: string[][] = [];
    const add = (...values: unknown[]) => rows.push(values.map((value) => String(value ?? "")));
    add("Laporan Supplier", selected.name);
    add("Periode", dateFrom || "Awal", dateTo || "Sekarang");
    add("");
    if (tab === "profil") {
      add("Informasi", "Nilai");
      add("Kode Supplier", selected.code); add("Nama Supplier", selected.name);
      add("Kontak", selected.contact_person); add("Telepon", selected.phone);
      add("Email", selected.email); add("Alamat", selected.address);
      add("Status", selected.is_active ? "Aktif" : "Nonaktif");
      add(""); add("Aktivitas pembelian pada periode", "Jumlah");
      add("Purchase Order", filteredPurchases.length);
      add("Penerimaan", filteredReceipts.length);
      add("Pembayaran", filteredPayments.length);
    } else if (tab === "transaksi") {
      add("Kode PO", "Tanggal", "Proyek", "Status PO", "Kode Penerimaan", "Status Penerimaan", "Berat Diterima (kg)", "Nilai Barang", "Kode Pembayaran", "Status Pembayaran", "Tagihan");
      filteredPurchases.forEach((po) => {
        const receipt = selectedHistory.receipts.find((r) => r.purchase_request_id === po.id);
        const payment = receipt ? selectedHistory.payments.find((p) => p.receipt_id === receipt.id) : undefined;
        const project = selectedHistory.projects.find((p) => p.id === po.project_id);
        add(po.code, date(po.request_date), project ? project.code + " - " + project.name : "", po.status, receipt?.code, receipt?.status, receipt?.accepted_weight_kg, receipt?.gross_purchase_amount, payment?.code, payment?.status, payment?.amount);
      });
    } else {
      add("Jenis", "Kode / Referensi", "Tanggal", "Status", "Nilai Awal / Tagihan", "Sudah Dibayar / Dialokasikan", "Saldo");
      filteredReceivables.forEach((r) => add("AR · AR · Piutang perusahaan dari supplier", r.id, date(r.created_at), r.status, r.original_amount, Number(r.original_amount) - Number(r.remaining_amount), r.remaining_amount));
      filteredPayments.forEach((p) => add("AP · Hutang perusahaan kepada supplier", p.code, date(p.paid_at || p.requested_at), p.status, p.amount, p.paid_amount, outstanding(p)));
      filteredDownPayments.forEach((d) => add("DP", d.code, date(d.paid_at || d.requested_at), d.status, d.amount, d.paid_amount, Math.max(0, Number(d.amount) - Number(d.paid_amount ?? 0))));
      filteredCredits.forEach((cr) => add("Kredit return", cr.id, date(cr.created_at), cr.status, cr.credit_amount, Number(cr.credit_amount) - Number(cr.remaining_amount), cr.remaining_amount));
      filteredAllocations.forEach((al) => add("Offset piutang perusahaan", al.id, date(al.created_at), al.reversed_at ? "Dibatalkan" : "Aktif", al.amount, al.reversed_at ? 0 : al.amount, al.reversed_at ? al.amount : 0));
    }
    const html = '<html><head><meta charset="utf-8"></head><body><table border="1">' + rows.map((row) => "<tr>" + row.map((cell) => "<td>" + escapeCell(cell) + "</td>").join("") + "</tr>").join("") + "</table></body></html>";
    const blob = new Blob(["\ufeff", html], { type: "application/vnd.ms-excel;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "laporan-supplier-" + selected.code + "-" + tab + ".xls";
    link.click();
    URL.revokeObjectURL(url);
  }


  function startNew() { setEditingId(null); setForm(EMPTY_FORM); setErrorMessage(""); setFormOpen(true); }
  function startEdit(s: Supplier) {
    setEditingId(s.id); setForm({ name: s.name, contactPerson: s.contact_person ?? "", phone: s.phone ?? "", email: s.email ?? "", address: s.address ?? "", notes: s.notes ?? "", isActive: s.is_active, taxComponentIds:s.tax_component_ids??[] });
    setErrorMessage(""); setFormOpen(true);
  }
  function editBankAccount(account:SupplierBankAccount) { setBankForm({id:account.id,bankName:account.bank_name,accountName:account.account_name,accountNumber:account.account_number,isPrimary:account.is_primary,isActive:account.is_active});setBankError("");setBankFormOpen(true); }
  async function handleBankSubmit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault(); if(!selected) return; setBankSaving(true);setBankError("");
    const result=await saveSupplierBankAccount({...bankForm,supplierId:selected.id});setBankSaving(false);
    if(!result.ok){setBankError(result.error);return;}
    setBankForm(EMPTY_BANK_FORM);setBankFormOpen(false);setMessage("Rekening bank supplier berhasil disimpan.");router.refresh();
  }
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setErrorMessage("");
    const result = editingId ? await updateSupplier(editingId, form) : await createSupplier(form);
    setSaving(false);
    if (!result.ok) { setErrorMessage(result.error); return; }
    setFormOpen(false); setEditingId(null); setForm(EMPTY_FORM); setMessage(editingId ? "Perubahan supplier berhasil disimpan." : "Supplier baru berhasil ditambahkan."); router.refresh();
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div><p className={styles.eyebrow}>DATA MASTER</p><h1>Supplier</h1><p>Profil, histori transaksi, AP perusahaan, dan AR perusahaan dari supplier.</p></div>
        {canManage && <button className={styles.primaryButton} type="button" onClick={startNew}>+ Tambah Supplier</button>}
      </header>
      {message && <p className={styles.success} role="status">{message}</p>}
      {canManage && formOpen && <section className={styles.formCard}>
        <div className={styles.formHeading}><div><h2>{editingId ? "Ubah Supplier" : "Tambah Supplier"}</h2><p>Data kontak supplier dan status penggunaan.</p></div><button className={styles.closeButton} type="button" onClick={() => !saving && setFormOpen(false)}>×</button></div>
        <form className={styles.form} onSubmit={handleSubmit}>
          <label className={styles.field}><span>Nama Supplier *</span><input required maxLength={160} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className={styles.field}><span>Nama Kontak</span><input maxLength={120} value={form.contactPerson} onChange={(e) => setForm({ ...form, contactPerson: e.target.value })} /></label>
          <label className={styles.field}><span>Nomor Telepon</span><input maxLength={40} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
          <label className={styles.field}><span>Email</span><input type="email" maxLength={254} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
          <label className={styles.fieldWide}><span>Alamat</span><textarea rows={2} maxLength={500} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
          <div className={styles.fieldWide}><b>Pajak yang dapat digunakan pada AP</b><small>Pilihan ini hanya konfigurasi supplier. Tidak otomatis dipotong saat pembayaran.</small>
            {taxOptions.length ? taxOptions.map(t=><label key={t.id} className={styles.activeToggle}><input type="checkbox" checked={form.taxComponentIds.includes(t.id)} onChange={e=>setForm({...form,taxComponentIds:e.target.checked?[...form.taxComponentIds,t.id]:form.taxComponentIds.filter(id=>id!==t.id)})}/> {t.code} · {t.name} ({t.calculation_method==="percent"?t.default_value+"%":"Nominal"})</label>) : <small>Belum ada pajak AP aktif di Master Pajak.</small>}
          </div>
          <label className={styles.fieldWide}><span>Catatan</span><textarea rows={2} maxLength={1000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
          {editingId && <label className={styles.activeToggle}><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Supplier aktif</label>}
          {errorMessage && <p className={styles.error} role="alert">{errorMessage}</p>}
          <div className={styles.formActions}><button className={styles.secondaryButton} type="button" onClick={() => setFormOpen(false)} disabled={saving}>Batal</button><button className={styles.primaryButton} type="submit" disabled={saving}>{saving ? "Menyimpan..." : "Simpan Supplier"}</button></div>
        </form>
      </section>}
      <section className={styles.listCard}>
        <div className={styles.listHeading}><div><h2>Daftar Supplier</h2><p>{filtered.length} supplier · pilih kartu untuk melihat detail</p></div><input className={styles.search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari nama / kode / kontak..." aria-label="Cari supplier" /></div>
        {!filtered.length ? <div className={styles.empty}><h3>{initialSuppliers.length ? "Supplier tidak ditemukan" : "Belum ada supplier"}</h3><p>Periksa kata kunci atau tambahkan supplier baru.</p></div> :
          <div className={styles.supplierGrid}>{filtered.map((s) => (
            <article className={styles.supplierCard} key={s.id}>
              <h3>{s.name}</h3>
              <button type="button" className={styles.detailButton} onClick={() => { setSelectedId(s.id); setTab("profil"); }}>View →</button>
            </article>
          ))}</div>}
      </section>

      {selected && selectedHistory && <div className={styles.overlay} role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setSelectedId(null); }}>
        <section className={styles.detailPanel} role="dialog" aria-modal="true" aria-labelledby="supplier-detail-title">
          <header className={styles.detailHeader}><div><span className={styles.code}>{selected.code}</span><h2 id="supplier-detail-title">{selected.name}</h2><p>{selected.contact_person || "Kontak belum diisi"}{selected.phone ? " · " + selected.phone : ""}</p></div><button className={styles.closeButton} type="button" onClick={() => setSelectedId(null)} aria-label="Tutup detail">×</button></header>
          <div className={styles.tabs}><button className={tab === "profil" ? styles.tabActive : ""} onClick={() => setTab("profil")}>Profil</button><button className={tab === "transaksi" ? styles.tabActive : ""} onClick={() => setTab("transaksi")}>Transaksi ({selectedHistory.purchases.length})</button><button className={tab === "keuangan" ? styles.tabActive : ""} onClick={() => setTab("keuangan")}>Keuangan</button></div>
          <div className={styles.reportToolbar}>
            <div className={styles.dateFilters}>
              <label>Dari tanggal<input type="date" value={dateFrom} max={dateTo || undefined} onChange={(e) => setDateFrom(e.target.value)} /></label>
              <label>Sampai tanggal<input type="date" value={dateTo} min={dateFrom || undefined} onChange={(e) => setDateTo(e.target.value)} /></label>
              <button type="button" className={styles.clearFilter} onClick={() => { setDateFrom(""); setDateTo(""); }}>Reset</button>
            </div>
            <div className={styles.exportActions}>
              <button type="button" className={styles.exportButton} onClick={exportExcel}>Ekspor Excel</button>
              <button type="button" className={styles.exportButton} onClick={() => window.print()}>Cetak / PDF</button>
            </div>
          </div>
          <div className={styles.detailBody} id="supplier-report-content">
            {tab === "profil" && <div className={styles.reportSection}>
              <div className={styles.profileGrid}>
                <div><span>Kode Supplier</span><strong>{selected.code}</strong></div><div><span>Status</span><strong>{selected.is_active ? "Aktif" : "Nonaktif"}</strong></div>
                <div><span>Nama kontak</span><strong>{selected.contact_person || "—"}</strong></div><div><span>Telepon</span><strong>{selected.phone || "—"}</strong></div>
                <div><span>Email</span><strong>{selected.email || "—"}</strong></div><div><span>Alamat</span><strong>{selected.address || "—"}</strong></div><div className={styles.wide}><span>Catatan</span><strong>{selected.notes || "—"}</strong></div>
              </div>
              <h3>Rekening Bank Supplier</h3>
              <div className={styles.bankAccounts}>
                {selectedBankAccounts.length ? selectedBankAccounts.map(account=><div className={styles.bankAccount} key={account.id}>
                  <div><strong>{account.bank_name}</strong><span>{account.account_name} · {account.account_number}</span></div>
                  <div className={styles.bankStatus}>{account.is_primary && account.is_active ? <b>Utama</b> : null}<span>{account.is_active ? "Aktif" : "Nonaktif"}</span>{canManageBankAccounts && <button type="button" className={styles.detailButton} onClick={()=>editBankAccount(account)}>Ubah</button>}</div>
                </div>) : <p className={styles.emptyText}>Belum ada rekening bank supplier.</p>}
                {canManageBankAccounts && <button type="button" className={styles.secondaryButton} onClick={()=>{setBankForm(EMPTY_BANK_FORM);setBankError("");setBankFormOpen(true);}}>+ Tambah Rekening Bank</button>}
              </div>
              {canManageBankAccounts && bankFormOpen && <form className={styles.bankForm} onSubmit={handleBankSubmit}>
                <h4>{bankForm.id ? "Ubah Rekening Bank" : "Tambah Rekening Bank"}</h4>
                <label className={styles.field}><span>Nama Bank *</span><input required maxLength={100} value={bankForm.bankName} onChange={e=>setBankForm({...bankForm,bankName:e.target.value})} placeholder="Contoh: BCA" /></label>
                <label className={styles.field}><span>Nama Pemilik Rekening *</span><input required maxLength={160} value={bankForm.accountName} onChange={e=>setBankForm({...bankForm,accountName:e.target.value})} /></label>
                <label className={styles.field}><span>Nomor Rekening *</span><input required inputMode="numeric" pattern="[0-9]{5,34}" maxLength={34} value={bankForm.accountNumber} onChange={e=>setBankForm({...bankForm,accountNumber:e.target.value.replace(/\D/g,"")})} /></label>
                <label className={styles.activeToggle}><input type="checkbox" checked={bankForm.isPrimary} onChange={e=>setBankForm({...bankForm,isPrimary:e.target.checked})} /> Jadikan rekening utama</label>
                {bankForm.id && <label className={styles.activeToggle}><input type="checkbox" checked={bankForm.isActive} onChange={e=>setBankForm({...bankForm,isActive:e.target.checked,isPrimary:e.target.checked?bankForm.isPrimary:false})} /> Rekening aktif</label>}
                <small>Hanya rekening aktif yang dapat dipilih untuk pembayaran transfer.</small>
                {bankError && <p className={styles.error}>{bankError}</p>}
                <div className={styles.formActions}><button type="button" className={styles.secondaryButton} disabled={bankSaving} onClick={()=>setBankFormOpen(false)}>Batal</button><button type="submit" className={styles.primaryButton} disabled={bankSaving}>{bankSaving?"Menyimpan...":"Simpan Rekening"}</button></div>
              </form>}
              <h3>Aktivitas pada periode terpilih</h3>
              <div className={styles.financeCards}><div><span>Purchase Order</span><strong>{filteredPurchases.length}</strong></div><div><span>Penerimaan</span><strong>{filteredReceipts.length}</strong></div><div><span>AP · AP · Hutang perusahaan kepada supplier</span><strong>{filteredPayments.length}</strong></div><div><span>AR · Piutang perusahaan dari supplier</span><strong>{money(sum(filteredReceivables.filter((r) => Number(r.remaining_amount) > 0).map((r) => r.remaining_amount)))}</strong><button type="button" className={styles.detailButton} onClick={() => setTab("keuangan")}>Lihat rincian keuangan →</button></div></div>
            </div>}
            {tab === "transaksi" && <div className={styles.tableWrap}>
              <table className={styles.reportTable}><thead><tr><th>Tanggal</th><th>Kode PO</th><th>Proyek</th><th>Status PO</th><th>Penerimaan</th><th>Berat diterima</th><th>Nilai barang</th><th>Pembayaran</th><th>Status bayar</th><th>Tagihan</th></tr></thead><tbody>
                {filteredPurchases.map((po) => {
                  const receipt = selectedHistory.receipts.find((r) => r.purchase_request_id === po.id);
                  const payment = receipt ? selectedHistory.payments.find((p) => p.receipt_id === receipt.id) : undefined;
                  const project = selectedHistory.projects.find((p) => p.id === po.project_id);
                  return <tr key={po.id}><td>{date(po.request_date)}</td><td><b>{po.code}</b></td><td>{project ? project.code + " · " + project.name : "—"}</td><td>{po.status}</td><td>{receipt?.code ?? "—"}</td><td>{receipt?.accepted_weight_kg != null ? receipt.accepted_weight_kg + " kg" : "—"}</td><td>{receipt ? money(receipt.gross_purchase_amount) : "—"}</td><td>{payment?.code ?? "—"}</td><td>{payment?.status ?? "—"}</td><td>{payment ? money(payment.amount) : "—"}</td></tr>;
                })}
                {!filteredPurchases.length && <tr><td colSpan={10} className={styles.tableEmpty}>Tidak ada transaksi pada periode ini.</td></tr>}
              </tbody></table>
            </div>}
            {tab === "keuangan" && (() => {
              const receivable = sum(filteredReceivables.filter((r) => Number(r.remaining_amount) > 0).map((r) => r.remaining_amount));
              const payable = sum(filteredPayments.map(outstanding));
              const paid = sum(filteredPayments.map((p) => p.paid_amount));
              return <div className={styles.financeView}>
                <div className={styles.financeCards}><div><span>AR · Piutang perusahaan dari supplier</span><strong className={styles.positive}>{money(receivable)}</strong></div><div><span>AP · Hutang perusahaan kepada supplier</span><strong className={styles.negative}>{money(payable)}</strong></div><div><span>Pembayaran AP ke supplier</span><strong>{money(paid)}</strong></div><div><span>Penerimaan AR oleh Kasir</span><strong>{money(sum(filteredRefundReceipts.map((r) => r.amount)))}</strong></div></div>
                <h3>Rincian AR · AR · Piutang perusahaan dari supplier</h3>
                <div className={styles.tableWrap}><table className={styles.reportTable}><thead><tr><th>Tanggal</th><th>Sumber</th><th>Status</th><th>Nilai awal</th><th>Uang refund diterima</th><th>Offset hutang</th><th>Sisa</th></tr></thead><tbody>
                  {filteredReceivables.map((r) => {
                    const cashReceived = sum(filteredRefundReceipts.filter((receipt) => receipt.supplier_receivable_id === r.id).map((receipt) => receipt.amount));
                    const offsetAmount = sum(filteredAllocations.filter((allocation) => allocation.supplier_receivable_id === r.id && !allocation.reversed_at).map((allocation) => allocation.amount));
                    const source = r.source_return_credit_id ? "Refund Return · " + r.source_return_credit_id.slice(0, 8) : "DP / Penerimaan";
                    return <tr key={r.id}><td>{date(r.created_at)}</td><td>{source}</td><td>{r.status}</td><td>{money(r.original_amount)}</td><td>{money(cashReceived)}</td><td>{money(offsetAmount)}</td><td>{money(r.remaining_amount)}</td></tr>;
                  })}
                  {!filteredReceivables.length && <tr><td colSpan={7} className={styles.tableEmpty}>Tidak ada saldo AR pada periode ini.</td></tr>}
                </tbody></table></div>
                <h3>Rincian AP · AP · Hutang perusahaan kepada supplier</h3><div className={styles.tableWrap}><table className={styles.reportTable}><thead><tr><th>Tanggal</th><th>Kode</th><th>Status</th><th>Nilai tagihan</th><th>PPN Masukan</th><th>PPh dipotong</th><th>Ditransfer ke supplier</th><th>Sisa</th></tr></thead><tbody>{filteredPayments.map((p) => <tr key={p.id}><td>{date(p.paid_at || p.requested_at)}</td><td>{p.code}</td><td>{p.status}</td><td>{money(p.amount)}</td><td>{money(p.tax_added_amount)}</td><td>{money(p.tax_withheld_amount)}</td><td>{money(p.net_paid_amount??p.paid_amount)}</td><td>{money(outstanding(p))}</td></tr>)}{!filteredPayments.length && <tr><td colSpan={8} className={styles.tableEmpty}>Tidak ada saldo AP pada periode ini.</td></tr>}</tbody></table></div>
                <h3>Riwayat DP dan kredit Return</h3><div className={styles.tableWrap}><table className={styles.reportTable}><thead><tr><th>Jenis</th><th>Tanggal</th><th>Kode</th><th>Status</th><th>Nilai</th><th>Sudah digunakan / dibayar</th><th>Sisa</th></tr></thead><tbody>
                  {filteredDownPayments.map((d) => <tr key={d.id}><td>DP</td><td>{date(d.paid_at || d.requested_at)}</td><td>{d.code}</td><td>{d.status}</td><td>{money(d.amount)}</td><td>{money(d.paid_amount)}</td><td>{money(Math.max(0, Number(d.amount) - Number(d.paid_amount ?? 0)))}</td></tr>)}
                  {filteredCredits.map((cr) => <tr key={cr.id}><td>Kredit Return</td><td>{date(cr.created_at)}</td><td>—</td><td>{cr.status}</td><td>{money(cr.credit_amount)}</td><td>{money(Number(cr.credit_amount) - Number(cr.remaining_amount))}</td><td>{money(cr.remaining_amount)}</td></tr>)}
                  {!filteredDownPayments.length && !filteredCredits.length && <tr><td colSpan={7} className={styles.tableEmpty}>Tidak ada DP atau kredit retur pada periode ini.</td></tr>}
                </tbody></table></div>
                <h3>Riwayat uang refund yang diterima Kasir</h3>
                <div className={styles.tableWrap}><table className={styles.reportTable}><thead><tr><th>Tanggal diterima</th><th>Referensi piutang</th><th>Metode</th><th>Nominal</th><th>Catatan</th></tr></thead><tbody>
                  {filteredRefundReceipts.map((receipt) => <tr key={receipt.id}><td>{date(receipt.received_at)}</td><td>{receipt.supplier_receivable_id.slice(0, 8)}</td><td>{receipt.payment_method}</td><td>{money(receipt.amount)}</td><td>{receipt.reference_note || "—"}</td></tr>)}
                  {!filteredRefundReceipts.length && <tr><td colSpan={5} className={styles.tableEmpty}>Belum ada uang refund yang dicatat diterima.</td></tr>}
                </tbody></table></div>
                <h3>Riwayat offset AP dan AR</h3><div className={styles.tableWrap}><table className={styles.reportTable}><thead><tr><th>Tanggal</th><th>Referensi</th><th>Status</th><th>Nilai alokasi</th><th>Catatan pembatalan</th></tr></thead><tbody>{filteredAllocations.map((a) => <tr key={a.id}><td>{date(a.created_at)}</td><td>{a.purchase_request_id || a.receipt_id || a.id}</td><td>{a.reversed_at ? "Dibatalkan" : "Aktif"}</td><td>{money(a.amount)}</td><td>{a.reversal_reason || "—"}</td></tr>)}{!filteredAllocations.length && <tr><td colSpan={5} className={styles.tableEmpty}>Tidak ada offset AP/AR pada periode ini.</td></tr>}</tbody></table></div>
                <p className={styles.disclaimer}>Refund tunai dan offset hutang adalah dua penyelesaian terpisah; keduanya mengurangi satu saldo refund yang sama dan tidak dihitung ganda. Filter tanggal mengikuti tanggal transaksi masing-masing.</p>
              </div>;
            })()}
          </div>
          <footer className={styles.detailFooter}>{canManage && <button className={styles.secondaryButton} type="button" onClick={() => { setSelectedId(null); startEdit(selected); }}>Ubah Data Supplier</button>}<button className={styles.primaryButton} type="button" onClick={() => setSelectedId(null)}>Tutup</button></footer>
        </section>
      </div>}
      <p className={styles.footnote}>Supplier tidak dihapus permanen; nonaktifkan jika tidak digunakan lagi. Histori transaksi mengikuti tenant aktif.</p>
    </main>
  );
}
