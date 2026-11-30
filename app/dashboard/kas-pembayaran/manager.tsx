"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { postApCashierPayment, uploadApPaymentEvidence } from "./actions";
import styles from "./payments.module.css";

export type CashierAp = {
  id: string; code: string; expense_date: string; recipient_name: string;
  project_id: string; project_name: string; amount: number; status: string;
};
export type CashierPayment = {
  id: string; expense_id: string; fund_request_id: string | null; payment_date: string; amount: number;
  payment_reference: string | null; notes: string | null; created_at: string;
};
export type CashierFundRequest = {
  id: string; code: string; project_id: string; project_name: string; executed_amount: number; allocated_amount: number; remaining_amount: number; requested_at: string; purpose: string;
};
export type CashierEvidence = {
  id: string; expense_payment_id: string; original_file_name: string; mime_type: string; signed_url: string;
};

const money = (value: number) => new Intl.NumberFormat("id-ID", {
  style: "currency", currency: "IDR", maximumFractionDigits: 0,
}).format(value);
const date = (value: string) => new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium", timeZone: "Asia/Jakarta",
}).format(new Date(value.length === 10 ? value + "T00:00:00" : value));

export default function CashierPaymentManager({
  documents, payments, evidence, fundRequests, balances, canPost, today,
}: {
  documents: CashierAp[];
  payments: CashierPayment[];
  evidence: CashierEvidence[];
  fundRequests: CashierFundRequest[];
  balances: Record<string, number>;
  canPost: boolean;
  today: string;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("Belum Lunas");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState(today);
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [fundRequestId, setFundRequestId] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);

  const paymentTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const payment of payments) totals[payment.expense_id] = (totals[payment.expense_id] ?? 0) + Number(payment.amount);
    return totals;
  }, [payments]);
  const visible = useMemo(() => documents.filter((doc) => {
    const q = query.trim().toLowerCase();
    const matches = !q || [doc.code, doc.recipient_name, doc.project_name].some((value) => value.toLowerCase().includes(q));
    const remaining = Number(doc.amount) - (paymentTotals[doc.id] ?? 0);
    return matches && (filter === "Semua" || (filter === "Belum Lunas" && remaining > 0) || (filter === "Lunas" && remaining <= 0));
  }), [documents, filter, paymentTotals, query]);
  const selected = documents.find((doc) => doc.id === selectedId) ?? null;
  const selectedPaid = selected ? paymentTotals[selected.id] ?? 0 : 0;
  const selectedOutstanding = selected ? Math.max(0, Number(selected.amount) - selectedPaid) : 0;
  const selectedPayments = selected ? payments.filter((payment) => payment.expense_id === selected.id).sort((a,b) => b.payment_date.localeCompare(a.payment_date) || b.created_at.localeCompare(a.created_at)) : [];

  function openPayment(doc: CashierAp) {
    setSelectedId(doc.id);
    setAmount(String(Math.max(0, Number(doc.amount) - (paymentTotals[doc.id] ?? 0))));
    setPaymentDate(today);
    setReference("");
    setNotes("");
    setEvidenceFile(null);
    setFundRequestId("");
    setError("");
    setSuccess("");
  }
  function closePayment() {
    setSelectedId(null);
    setError("");
    setSuccess("");
  }
  async function uploadEvidence(paymentId: string, file: File, input: HTMLInputElement) {
    setUploadingId(paymentId); setError(""); setSuccess("");
    const result = await uploadApPaymentEvidence(paymentId, file);
    setUploadingId(null); input.value = "";
    if (!result.ok) { setError(result.error); return; }
    setSuccess(`Bukti ${result.fileName} berhasil diunggah.`);
    router.refresh();
  }
  async function submitPayment() {
    if (!selected) return;
    const numericAmount = Number(amount.replace(/\D/g, ""));
    setSaving(true); setError(""); setSuccess("");
    if (!fundRequestId) { setSaving(false); setError("Pilih pengajuan dana yang akan diselesaikan."); return; }
    if (!evidenceFile) { setSaving(false); setError("Bukti pembayaran wajib diunggah sebelum pembayaran dicatat."); return; }
    const result = await postApCashierPayment({
      expenseId: selected.id, fundRequestId, paymentDate, amount: numericAmount,
      reference: reference.trim(), notes: notes.trim(), evidenceFile,
    });
    setSaving(false);
    if (!result.ok) { setError(result.error); return; }
    setAmount(""); setReference(""); setNotes(""); setEvidenceFile(null); setFundRequestId("");
    setSuccess("Pembayaran dan bukti berhasil dicatat. Saldo Kasir serta settlement pengajuan dana diperbarui.");
    router.refresh();
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div><p className={styles.eyebrow}>KEUANGAN · KASIR</p><h1>Kas & Pembayaran</h1>
          <p>Catat pembayaran tunai untuk kewajiban Pengeluaran (AP) dan pantau riwayatnya.</p>
        </div>
      </header>

      <section className={styles.notice}>
        <strong>Pembayaran tunai melalui Kasir</strong>
        <p>Setiap pembayaran mengurangi saldo Kasir Project satu kali. Setiap pembayaran wajib memilih pengajuan dana yang sesuai Project dan melampirkan bukti. AP wajib dibayar lunas dalam satu kali pembayaran. Nominal harus sama dengan seluruh sisa kewajiban AP.</p>
      </section>

      <section className={styles.summary}>
        <article><span>AP Belum Lunas</span><strong>{documents.filter((doc) => Number(doc.amount) - (paymentTotals[doc.id] ?? 0) > 0).length}</strong></article>
        <article><span>Total Sisa Kewajiban</span><strong>{money(documents.reduce((sum, doc) => sum + Math.max(0, Number(doc.amount) - (paymentTotals[doc.id] ?? 0)), 0))}</strong></article>
        <article><span>Saldo Kasir Project</span><strong>{money(Object.values(balances).reduce((sum, value) => sum + value, 0))}</strong></article>
      </section>

      {!canPost && <p className={styles.warning}>Akun ini hanya dapat melihat data. Untuk mencatat pembayaran, gunakan Role Cashier dengan izin <strong>payment.post</strong> yang aktif.</p>}

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div><h2>Pengajuan AP untuk Persetujuan Kasir</h2><p>{visible.length} dokumen ditampilkan</p></div>
          <div className={styles.filters}>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari kode, penerima, Project..." aria-label="Cari AP" />
            <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter pembayaran">
              <option>Belum Lunas</option><option>Lunas</option><option>Semua</option>
            </select>
          </div>
        </div>
        {!visible.length ? <div className={styles.empty}><h3>Tidak ada AP yang sesuai</h3><p>AP yang sudah disubmit dan belum lunas akan muncul di sini.</p></div> :
          <div className={styles.cards}>
            {visible.map((doc) => {
              const paid = paymentTotals[doc.id] ?? 0;
              const outstanding = Math.max(0, Number(doc.amount) - paid);
              return <article className={styles.apCard} key={doc.id}>
                <div className={styles.cardTop}>
                  <div><strong>{doc.code}</strong><span>{date(doc.expense_date)} · {doc.project_name}</span></div>
                  <span className={outstanding > 0 ? styles.pending : styles.paid}>{outstanding > 0 ? (paid > 0 ? "Dalam Proses" : "Pengajuan") : "Closed"}</span>
                </div>
                <p className={styles.recipient}>{doc.recipient_name}</p>
                <div className={styles.amountGrid}>
                  <div><small>Total AP</small><strong>{money(Number(doc.amount))}</strong></div>
                  <div><small>Sudah Dibayar</small><strong>{money(paid)}</strong></div>
                  <div><small>Sisa Kewajiban</small><strong>{money(outstanding)}</strong></div>
                </div>
                <div className={styles.cardActions}>
                  <button type="button" className={styles.secondary} onClick={() => openPayment(doc)}>Lihat Riwayat</button>
                  {canPost && outstanding > 0 && paid <= 0 && <button type="button" className={styles.primary} onClick={() => openPayment(doc)}>Catat Pembayaran</button>}
                </div>
              </article>;
            })}
          </div>
        }
      </section>

      {selected && <div className={styles.modalBackdrop} role="presentation" onClick={closePayment}>
        <section className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="payment-title" onClick={(e) => e.stopPropagation()}>
          <div className={styles.modalHead}><div><p className={styles.eyebrow}>RIWAYAT PEMBAYARAN</p><h2 id="payment-title">{selected.code}</h2><p>{selected.recipient_name} · {selected.project_name}</p></div><button type="button" className={styles.close} onClick={closePayment}>×</button></div>
          <div className={styles.amountGrid}>
            <div><small>Total AP</small><strong>{money(Number(selected.amount))}</strong></div>
            <div><small>Sudah Dibayar</small><strong>{money(selectedPaid)}</strong></div>
            <div><small>Sisa</small><strong>{money(selectedOutstanding)}</strong></div>
          </div>
          <div className={styles.history}>
            <h3>Riwayat Pembayaran</h3>
            {error && <p className={styles.error} role="alert">{error}</p>}
            {success && <p className={styles.success} role="status">{success}</p>}
            {!selectedPayments.length ? <p className={styles.muted}>Belum ada pembayaran.</p> : selectedPayments.map((payment) => {
              const paymentEvidence = evidence.filter((item) => item.expense_payment_id === payment.id);
              return <article className={styles.historyItem} key={payment.id}>
                <div className={styles.historyMain}>
                  <div><strong>{money(Number(payment.amount))}</strong><span>{date(payment.payment_date)}</span></div>
                  <small className={styles.paymentMeta}>Kasir · Tunai{payment.payment_reference ? ` · Ref: ${payment.payment_reference}` : ""}</small>
                  {payment.notes && <p>{payment.notes}</p>}
                </div>
                <div className={styles.evidencePanel}>
                  <span className={styles.evidenceHeading}>Bukti pembayaran</span>
                  {paymentEvidence.length ? <div className={styles.evidenceFiles}>
                    {paymentEvidence.map((item) => <div className={styles.evidenceFile} key={item.id}>
                      {item.mime_type.startsWith("image/") ?
                        <a className={styles.imagePreviewLink} href={item.signed_url} target="_blank" rel="noreferrer" aria-label={`Buka preview ${item.original_file_name}`}>
                          <img className={styles.imagePreview} src={item.signed_url} alt={item.original_file_name} />
                        </a> :
                        <a className={styles.pdfPreview} href={item.signed_url} target="_blank" rel="noreferrer">PDF</a>}
                      <a className={styles.evidenceFileName} href={item.signed_url} target="_blank" rel="noreferrer">{item.original_file_name}</a>
                    </div>)}
                  </div> : <small className={styles.muted}>Belum ada bukti terlampir.</small>}
                  {canPost && <div className={styles.uploadEvidence}>
                    <strong>{uploadingId === payment.id ? "Sedang mengunggah bukti..." : "Tambah bukti pembayaran"}</strong>
                    <input aria-label="Pilih file bukti pembayaran" type="file" accept="application/pdf,image/jpeg,image/png" disabled={uploadingId !== null} onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadEvidence(payment.id, file, event.currentTarget); }} />
                    <small>Format PDF, JPG, atau PNG · Maksimal 10 MB</small>
                  </div>}
                </div>
              </article>;
            })}
          </div>
          {canPost && selectedOutstanding > 0 && selectedPaid <= 0 && <div className={styles.paymentForm}>
            <h3>Pengajuan AP · Persetujuan dan Pembayaran Kasir</h3>
            <label>Pengajuan Dana yang Diselesaikan *<select required value={fundRequestId} onChange={(e) => setFundRequestId(e.target.value)}><option value="">Pilih pengajuan dana</option>{fundRequests.filter((item) => item.project_id === selected.project_id && item.remaining_amount >= selectedOutstanding).map((item) => <option key={item.id} value={item.id}>{item.code} · Sisa {money(item.remaining_amount)}</option>)}</select></label>
            <p className={styles.helper}>Pilih manual pengajuan dana dengan saldo yang cukup untuk membayar AP secara lunas. Sistem tidak menggunakan FIFO.</p>
            <label>Tanggal Pembayaran<input type="date" value={paymentDate} max={today} onChange={(e) => setPaymentDate(e.target.value)} /></label>
            <label>Nominal Pembayaran (Rp)<input inputMode="numeric" value={new Intl.NumberFormat("id-ID").format(selectedOutstanding)} readOnly aria-readonly="true" /></label>
            <p className={styles.helper}>Nominal dikunci sebesar seluruh sisa kewajiban AP. Pembayaran sebagian tidak diperbolehkan.</p>
            <label>Referensi / No. Bukti (opsional)<input maxLength={160} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Nomor kuitansi atau referensi kas" /></label>
            <label>Catatan (opsional)<textarea rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Catatan pembayaran" /></label>
            <label>Bukti Pembayaran * (wajib, PDF/JPG/PNG · maks. 10 MB)<input required type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setEvidenceFile(e.target.files?.[0] ?? null)} /></label>
            {evidenceFile && <p className={styles.helper}>File dipilih: <strong>{evidenceFile.name}</strong></p>}
            {error && <p className={styles.error} role="alert">{error}</p>}
            {success && <p className={styles.success} role="status">{success}</p>}
            <div className={styles.formActions}><button type="button" className={styles.secondary} onClick={closePayment}>Tutup</button><button type="button" className={styles.primary} disabled={saving || !fundRequestId || !evidenceFile || selectedOutstanding <= 0} onClick={submitPayment}>{saving ? "Memproses..." : "Setujui & Catat Pembayaran"}</button></div>
          </div>}
          {canPost && selectedOutstanding > 0 && selectedPaid > 0 && <p className={styles.warning}>AP ini sudah memiliki riwayat pembayaran. Sesuai aturan satu kali bayar lunas, pembayaran tambahan tidak dapat dilakukan.</p>}
          {(!canPost || selectedOutstanding <= 0 || selectedPaid > 0) && <div className={styles.formActions}><button type="button" className={styles.secondary} onClick={closePayment}>Tutup</button></div>}
        </section>
      </div>}
    </main>
  );
}
