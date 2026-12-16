"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createSupplier, updateSupplier } from "./actions";
import styles from "./supplier.module.css";

export type Supplier = {
  id: string; code: string; name: string; contact_person: string | null; phone: string | null;
  email: string | null; address: string | null; notes: string | null; is_active: boolean;
};
type PurchaseRow = { id: string; code: string; request_date: string; supplier_id: string; project_id: string | null; status: string; estimated_weight_kg: number | null; price_per_kg: number | null; created_at: string };
type ReceiptRow = { id: string; code: string; purchase_request_id: string; receipt_date: string; status: string; gross_purchase_amount: number | null; supplier_credit_amount: number | null; net_purchase_amount: number | null; real_price_per_kg: number | null; accepted_weight_kg: number | null; rejected_weight_kg: number | null; created_at: string };
type PaymentRow = { id: string; code: string; receipt_id: string; amount: number; paid_amount: number | null; status: string; requested_at: string; paid_at: string | null; payment_method: string | null };
type ReceivableRow = { id: string; supplier_id: string; original_amount: number; remaining_amount: number; status: string; supplier_decision_note: string | null; created_at: string; source_receipt_id: string | null; source_down_payment_id: string | null };
type AllocationRow = { id: string; supplier_receivable_id: string; receipt_id: string | null; purchase_request_id: string | null; amount: number; created_at: string; reversed_at: string | null; reversal_reason: string | null };
type DownPaymentRow = { id: string; supplier_id: string; purchase_request_id: string; code: string; amount: number; paid_amount: number | null; status: string; requested_at: string; paid_at: string | null };
type CreditRow = { id: string; supplier_id: string; credit_amount: number; remaining_amount: number; status: string; decision: string | null; created_at: string };
type ProjectRow = { id: string; code: string; name: string };
export type SupplierHistoryData = {
  supplierId: string; purchases: PurchaseRow[]; receipts: ReceiptRow[]; payments: PaymentRow[];
  receivables: ReceivableRow[]; allocations: AllocationRow[]; downPayments: DownPaymentRow[];
  returnCredits: CreditRow[]; projects: ProjectRow[];
};
type FormState = { name: string; contactPerson: string; phone: string; email: string; address: string; notes: string; isActive: boolean };
const EMPTY_FORM: FormState = { name: "", contactPerson: "", phone: "", email: "", address: "", notes: "", isActive: true };
const money = (value: number | null | undefined) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(Number(value ?? 0));
const date = (value: string | null | undefined) => value ? new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(value)) : "—";
const sum = (values: Array<number | null | undefined>) => values.reduce<number>((total, value) => total + Number(value ?? 0), 0);
const outstanding = (payment: PaymentRow) => ["Lunas", "Ditolak", "Dibatalkan"].includes(payment.status) ? 0 : Math.max(0, Number(payment.amount ?? 0) - Number(payment.paid_amount ?? 0));

export default function SupplierManager({ initialSuppliers, history }: { initialSuppliers: Supplier[]; history: SupplierHistoryData[] }) {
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

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return initialSuppliers.filter((s) => !term || [s.code, s.name, s.contact_person, s.phone, s.email].some((v) => v?.toLowerCase().includes(term)));
  }, [initialSuppliers, query]);
  const selected = initialSuppliers.find((s) => s.id === selectedId) ?? null;
  const selectedHistory = history.find((h) => h.supplierId === selectedId);
  const activeCount = initialSuppliers.filter((s) => s.is_active).length;

  function startNew() { setEditingId(null); setForm(EMPTY_FORM); setErrorMessage(""); setFormOpen(true); }
  function startEdit(s: Supplier) {
    setEditingId(s.id); setForm({ name: s.name, contactPerson: s.contact_person ?? "", phone: s.phone ?? "", email: s.email ?? "", address: s.address ?? "", notes: s.notes ?? "", isActive: s.is_active });
    setErrorMessage(""); setFormOpen(true);
  }
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setErrorMessage("");
    const result = editingId ? await updateSupplier(editingId, form) : await createSupplier(form);
    setSaving(false);
    if (!result.ok) { setErrorMessage(result.error); return; }
    setFormOpen(false); setEditingId(null); setForm(EMPTY_FORM); setMessage(editingId ? "Perubahan supplier berhasil disimpan." : "Supplier baru berhasil ditambahkan."); router.refresh();
  }

  function metrics(s: Supplier) {
    const h = history.find((row) => row.supplierId === s.id);
    const receivable = sum((h?.receivables ?? []).filter((r) => Number(r.remaining_amount) > 0).map((r) => r.remaining_amount));
    const payable = sum((h?.payments ?? []).map(outstanding));
    const purchased = sum((h?.receipts ?? []).map((r) => r.gross_purchase_amount));
    const credits = sum((h?.returnCredits ?? []).filter((c) => ["available", "partially_used"].includes(c.status)).map((c) => c.remaining_amount));
    return { receivable, payable, purchased, credits, count: h?.purchases.length ?? 0 };
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div><p className={styles.eyebrow}>DATA MASTER</p><h1>Supplier</h1><p>Profil, histori transaksi, piutang, dan hutang per supplier.</p></div>
        <button className={styles.primaryButton} type="button" onClick={startNew}>+ Tambah Supplier</button>
      </header>
      <section className={styles.summary}>
        <div><strong>{initialSuppliers.length}</strong><span>Total supplier</span></div>
        <div><strong>{activeCount}</strong><span>Supplier aktif</span></div>
        <div><strong>{initialSuppliers.length - activeCount}</strong><span>Nonaktif</span></div>
      </section>
      {message && <p className={styles.success} role="status">{message}</p>}
      {formOpen && <section className={styles.formCard}>
        <div className={styles.formHeading}><div><h2>{editingId ? "Ubah Supplier" : "Tambah Supplier"}</h2><p>Data kontak supplier dan status penggunaan.</p></div><button className={styles.closeButton} type="button" onClick={() => !saving && setFormOpen(false)}>×</button></div>
        <form className={styles.form} onSubmit={handleSubmit}>
          <label className={styles.field}><span>Nama Supplier *</span><input required maxLength={160} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className={styles.field}><span>Nama Kontak</span><input maxLength={120} value={form.contactPerson} onChange={(e) => setForm({ ...form, contactPerson: e.target.value })} /></label>
          <label className={styles.field}><span>Nomor Telepon</span><input maxLength={40} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
          <label className={styles.field}><span>Email</span><input type="email" maxLength={254} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
          <label className={styles.fieldWide}><span>Alamat</span><textarea rows={2} maxLength={500} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
          <label className={styles.fieldWide}><span>Catatan</span><textarea rows={2} maxLength={1000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
          {editingId && <label className={styles.activeToggle}><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Supplier aktif</label>}
          {errorMessage && <p className={styles.error} role="alert">{errorMessage}</p>}
          <div className={styles.formActions}><button className={styles.secondaryButton} type="button" onClick={() => setFormOpen(false)} disabled={saving}>Batal</button><button className={styles.primaryButton} type="submit" disabled={saving}>{saving ? "Menyimpan..." : "Simpan Supplier"}</button></div>
        </form>
      </section>}
      <section className={styles.listCard}>
        <div className={styles.listHeading}><div><h2>Daftar Supplier</h2><p>{filtered.length} supplier · pilih kartu untuk melihat detail</p></div><input className={styles.search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari nama / kode / kontak..." aria-label="Cari supplier" /></div>
        {!filtered.length ? <div className={styles.empty}><h3>{initialSuppliers.length ? "Supplier tidak ditemukan" : "Belum ada supplier"}</h3><p>Periksa kata kunci atau tambahkan supplier baru.</p></div> :
          <div className={styles.supplierGrid}>{filtered.map((s) => {
            const m = metrics(s);
            return <article className={styles.supplierCard} key={s.id}>
              <div className={styles.cardTop}><span className={styles.code}>{s.code}</span><span className={s.is_active ? styles.active : styles.inactive}>{s.is_active ? "Aktif" : "Nonaktif"}</span></div>
              <h3>{s.name}</h3><p className={styles.contact}>{s.contact_person || "Kontak belum diisi"}{s.phone ? " · " + s.phone : ""}</p>
              <div className={styles.cardMetrics}>
                <div><span>Piutang supplier</span><strong className={m.receivable > 0 ? styles.positive : ""}>{money(m.receivable)}</strong></div>
                <div><span>Hutang tenant</span><strong className={m.payable > 0 ? styles.negative : ""}>{money(m.payable)}</strong></div>
                <div><span>Total pembelian diterima</span><strong>{money(m.purchased)}</strong></div>
                <div><span>Kredit retur tersisa</span><strong>{money(m.credits)}</strong></div>
              </div>
              <div className={styles.cardFooter}><small>{m.count} transaksi pembelian</small><button type="button" className={styles.detailButton} onClick={() => { setSelectedId(s.id); setTab("profil"); }}>Lihat detail →</button><button type="button" className={styles.editButton} onClick={() => startEdit(s)}>Ubah</button></div>
            </article>;
          })}</div>}
      </section>

      {selected && selectedHistory && <div className={styles.overlay} role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setSelectedId(null); }}>
        <section className={styles.detailPanel} role="dialog" aria-modal="true" aria-labelledby="supplier-detail-title">
          <header className={styles.detailHeader}><div><span className={styles.code}>{selected.code}</span><h2 id="supplier-detail-title">{selected.name}</h2><p>{selected.contact_person || "Kontak belum diisi"}{selected.phone ? " · " + selected.phone : ""}</p></div><button className={styles.closeButton} type="button" onClick={() => setSelectedId(null)} aria-label="Tutup detail">×</button></header>
          <div className={styles.tabs}><button className={tab === "profil" ? styles.tabActive : ""} onClick={() => setTab("profil")}>Profil</button><button className={tab === "transaksi" ? styles.tabActive : ""} onClick={() => setTab("transaksi")}>Transaksi ({selectedHistory.purchases.length})</button><button className={tab === "keuangan" ? styles.tabActive : ""} onClick={() => setTab("keuangan")}>Keuangan</button></div>
          <div className={styles.detailBody}>
            {tab === "profil" && <div className={styles.profileGrid}>
              <div><span>Nama kontak</span><strong>{selected.contact_person || "—"}</strong></div><div><span>Telepon</span><strong>{selected.phone || "—"}</strong></div><div><span>Email</span><strong>{selected.email || "—"}</strong></div><div><span>Status</span><strong>{selected.is_active ? "Aktif" : "Nonaktif"}</strong></div><div className={styles.wide}><span>Alamat</span><strong>{selected.address || "—"}</strong></div><div className={styles.wide}><span>Catatan</span><strong>{selected.notes || "—"}</strong></div>
            </div>}
            {tab === "transaksi" && <div className={styles.historyList}>
              {!selectedHistory.purchases.length && <p className={styles.emptyText}>Belum ada transaksi pembelian.</p>}
              {selectedHistory.purchases.map((po) => {
                const receipt = selectedHistory.receipts.find((r) => r.purchase_request_id === po.id);
                const payment = receipt ? selectedHistory.payments.find((p) => p.receipt_id === receipt.id) : undefined;
                const project = selectedHistory.projects.find((p) => p.id === po.project_id);
                return <article className={styles.historyItem} key={po.id}><div className={styles.historyTitle}><strong>{po.code}</strong><span>{date(po.request_date)}</span></div><p>{project ? project.code + " · " + project.name : "Proyek"} · {po.status}</p><div className={styles.historyMeta}><span>Penerimaan: {receipt?.code ?? "Belum ada"}</span><span>{receipt?.status ?? "—"}</span></div><div className={styles.historyMeta}><span>Pembayaran: {payment?.code ?? "Belum dibuat"}</span><b>{payment ? money(payment.amount) : "—"}</b></div><small>Status bayar: {payment?.status ?? "Belum ada tagihan"}</small></article>;
              })}
            </div>}
            {tab === "keuangan" && (() => {
              const receivable = sum(selectedHistory.receivables.filter((r) => Number(r.remaining_amount) > 0).map((r) => r.remaining_amount));
              const payable = sum(selectedHistory.payments.map(outstanding));
              const paid = sum(selectedHistory.payments.map((p) => p.paid_amount));
              const credit = sum(selectedHistory.returnCredits.filter((c) => ["available", "partially_used"].includes(c.status)).map((c) => c.remaining_amount));
              return <div className={styles.financeView}>
                <div className={styles.financeCards}><div><span>Piutang supplier</span><strong className={styles.positive}>{money(receivable)}</strong></div><div><span>Hutang tenant</span><strong className={styles.negative}>{money(payable)}</strong></div><div><span>Sudah dibayar</span><strong>{money(paid)}</strong></div><div><span>Kredit Return Supplier</span><strong>{money(credit)}</strong></div></div>
                <h3>Piutang supplier</h3>{selectedHistory.receivables.length ? selectedHistory.receivables.map((r) => <article className={styles.financeRow} key={r.id}><div><b>{money(r.original_amount)}</b><small>{date(r.created_at)} · {r.status}</small>{r.supplier_decision_note && <small>{r.supplier_decision_note}</small>}</div><strong>Sisa {money(r.remaining_amount)}</strong></article>) : <p className={styles.emptyText}>Tidak ada piutang supplier.</p>}
                <h3>Tagihan & pembayaran tenant</h3>{selectedHistory.payments.length ? selectedHistory.payments.map((p) => <article className={styles.financeRow} key={p.id}><div><b>{p.code}</b><small>{date(p.requested_at)} · {p.status}</small></div><div><strong>{money(p.amount)}</strong><small>Belum dibayar {money(outstanding(p))}</small></div></article>) : <p className={styles.emptyText}>Belum ada tagihan pembayaran.</p>}
                <h3>DP & kredit retur</h3>{selectedHistory.downPayments.map((d) => <article className={styles.financeRow} key={d.id}><div><b>DP · {d.code}</b><small>{date(d.requested_at)} · {d.status}</small></div><strong>{money(d.paid_amount ?? d.amount)}</strong></article>)}{selectedHistory.returnCredits.map((c) => <article className={styles.financeRow} key={c.id}><div><b>Kredit Return Supplier</b><small>{date(c.created_at)} · {c.status}</small></div><strong>Sisa {money(c.remaining_amount)}</strong></article>)}
                <p className={styles.disclaimer}>Piutang supplier, tagihan pembelian, DP, dan kredit retur dicatat terpisah. Saldo hanya dihitung dari transaksi yang tercatat.</p>
              </div>;
            })()}
          </div>
          <footer className={styles.detailFooter}><button className={styles.secondaryButton} type="button" onClick={() => { setSelectedId(null); startEdit(selected); }}>Ubah Data Supplier</button><button className={styles.primaryButton} type="button" onClick={() => setSelectedId(null)}>Tutup</button></footer>
        </section>
      </div>}
      <p className={styles.footnote}>Supplier tidak dihapus permanen; nonaktifkan jika tidak digunakan lagi. Histori transaksi mengikuti tenant aktif.</p>
    </main>
  );
}
