"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { postApCashierPayment, uploadApPaymentEvidence, recordSupplierRefundReceipt } from "./actions";
import styles from "./payments.module.css";

export type CashierAp = {
  id: string; code: string; expense_date: string; recipient_name: string;
  project_id: string; project_name: string; amount: number; status: string;
};
export type CashierPayment = {
  id: string; expense_id: string; payment_date: string; amount: number;
  payment_reference: string | null; notes: string | null; created_at: string;
};
export type CashierEvidence = {
  id: string; expense_payment_id: string; original_file_name: string; mime_type: string; signed_url: string;
};

export type CashierSupplierRefund = {
  id: string; supplier_id: string; supplier_name: string; source_return_credit_id: string | null;
  return_code: string; return_date: string; original_amount: number; remaining_amount: number;
  status: string; created_at: string;
  receipts: { id: string; amount: number; received_at: string; payment_method: string;
    reference_note: string | null; signed_url: string }[];
};

const money = (value: number) => new Intl.NumberFormat("id-ID", {
  style: "currency", currency: "IDR", maximumFractionDigits: 0,
}).format(value);
const date = (value: string) => new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium", timeZone: "Asia/Jakarta",
}).format(new Date(value.length === 10 ? value + "T00:00:00" : value));

export default function CashierPaymentManager({
  documents, payments, evidence, projectBalances, supplierRefunds, canPost, today,
}: {
  documents: CashierAp[];
  payments: CashierPayment[];
  evidence: CashierEvidence[];
  projectBalances: { id: string; name: string; balance: number }[];
  supplierRefunds: CashierSupplierRefund[];
  canPost: boolean;
  today: string;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("Belum Lunas");
  const [activeList, setActiveList] = useState<"ap" | "ap-total" | "refund" | "today" | "projects" | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState(today);
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [evidencePreviewUrl, setEvidencePreviewUrl] = useState<string | null>(null);
  const evidenceInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedRefundId, setSelectedRefundId] = useState<string | null>(null);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundDate, setRefundDate] = useState(today);
  const [refundMethod, setRefundMethod] = useState<"Transfer" | "Tunai" | "Lainnya">("Transfer");
  const [refundReference, setRefundReference] = useState("");
  const [refundFile, setRefundFile] = useState<File | null>(null);
  const [refundSaving, setRefundSaving] = useState(false);

  useEffect(() => {
    if (!evidenceFile) {
      setEvidencePreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(evidenceFile);
    setEvidencePreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [evidenceFile]);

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
  const selectedRefund = supplierRefunds.find((row) => row.id === selectedRefundId) ?? null;
  const selectedPaid = selected ? paymentTotals[selected.id] ?? 0 : 0;
  const selectedOutstanding = selected ? Math.max(0, Number(selected.amount) - selectedPaid) : 0;
  const selectedPayments = selected ? payments.filter((payment) => payment.expense_id === selected.id).sort((a,b) => b.payment_date.localeCompare(a.payment_date) || b.created_at.localeCompare(a.created_at)) : [];

  function clearEvidenceFile() {
    setEvidenceFile(null);
    if (evidenceInputRef.current) evidenceInputRef.current.value = "";
  }

  function openPayment(doc: CashierAp) {
    setSelectedId(doc.id);
    setAmount(String(Math.max(0, Number(doc.amount) - (paymentTotals[doc.id] ?? 0))));
    setPaymentDate(today);
    setReference("");
    setNotes("");
    clearEvidenceFile();
    setError("");
    setSuccess("");
  }
  function closePayment() {
    clearEvidenceFile();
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
  function openRefund(refund: CashierSupplierRefund) {
    setSelectedRefundId(refund.id);
    setRefundAmount(String(Math.max(0, refund.remaining_amount)));
    setRefundDate(today);
    setRefundMethod("Transfer");
    setRefundReference("");
    setRefundFile(null);
    setError("");
    setSuccess("");
  }
  function closeRefund() {
    if (refundSaving) return;
    setSelectedRefundId(null);
    setRefundFile(null);
    setError("");
    setSuccess("");
  }
  async function submitRefund() {
    if (!selectedRefund || !refundFile) {
      setError("Bukti penerimaan refund wajib diunggah.");
      return;
    }
    setRefundSaving(true); setError(""); setSuccess("");
    const result = await recordSupplierRefundReceipt({
      supplierReceivableId: selectedRefund.id,
      amount: Number(refundAmount.replace(/\D/g, "")),
      receivedAt: new Date(refundDate + "T12:00:00+07:00").toISOString(),
      paymentMethod: refundMethod,
      referenceNote: refundReference.trim(),
      file: refundFile,
    });
    setRefundSaving(false);
    if (!result.ok) { setError(result.error); return; }
    setSuccess("Penerimaan refund supplier berhasil dicatat.");
    setSelectedRefundId(null);
    setRefundFile(null);
    router.refresh();
  }

  async function submitPayment() {
    if (!selected) return;
    const numericAmount = Number(amount.replace(/\D/g, ""));
    setSaving(true); setError(""); setSuccess("");
    const result = await postApCashierPayment({
      expenseId: selected.id, paymentDate, amount: numericAmount,
      reference: reference.trim(), notes: notes.trim(),
    });
    setSaving(false);
    if (!result.ok) { setError(result.error); return; }
    setAmount(""); setReference(""); setNotes("");
    if (evidenceFile) {
      const uploadResult = await uploadApPaymentEvidence(result.paymentId, evidenceFile);
      clearEvidenceFile();
      if (!uploadResult.ok) {
        setSuccess("Pembayaran sudah tercatat, tetapi bukti belum terunggah. Tambahkan bukti dari riwayat pembayaran.");
        setError(uploadResult.error);
      } else {
        setSuccess("Pembayaran dan bukti berhasil dicatat.");
      }
    } else {
      setSuccess("Pembayaran berhasil dicatat dan saldo Kasir diperbarui.");
    }
    router.refresh();
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div><p className={styles.eyebrow}>KEUANGAN · KASIR</p><h1>Kas & Pembayaran</h1>
          <p>Kelola pembayaran kewajiban Pengeluaran (AP) dan penerimaan pengembalian dana dari supplier (AR) melalui Kasir.</p>
        </div>
      </header>

      <section className={styles.notice}>
        <strong>AP dan AR dicatat terpisah</strong>
        <p>AP adalah kewajiban perusahaan yang dibayar kepada penerima dari saldo Kasir Project. AR Supplier adalah refund yang wajib diterima perusahaan dari supplier. Penerimaan refund menambah saldo Kasir Project dan mengurangi AR; offset mengurangi AP dan AR tanpa menambah kas. Pembayaran melalui rekening Bank tetap dicatat pada alur Bank terpisah.</p>
      </section>

      <section className={styles.summary} aria-label="Filter ringkasan Kasir">
        <button type="button" className={styles.summaryCard} aria-pressed={activeList === "ap"} onClick={() => { setActiveList("ap"); setFilter("Belum Lunas"); }}>
          <span>AP Menunggu Pembayaran</span><strong>{documents.filter((doc) => Number(doc.amount) - (paymentTotals[doc.id] ?? 0) > 0).length}</strong><small>Lihat daftar AP yang belum lunas</small>
        </button>
        <button type="button" className={styles.summaryCard} aria-pressed={activeList === "ap"} onClick={() => { setActiveList("ap-total"); setFilter("Belum Lunas"); }}>
          <span>Total Sisa Kewajiban AP</span><strong>{money(documents.reduce((sum, doc) => sum + Math.max(0, Number(doc.amount) - (paymentTotals[doc.id] ?? 0)), 0))}</strong><small>Lihat rincian kewajiban yang tersisa</small>
        </button>
        <button type="button" className={styles.summaryCard} aria-pressed={activeList === "refund"} onClick={() => setActiveList("refund")}>
          <span>AR Supplier · Refund Belum Diterima</span><strong>{supplierRefunds.filter((row) => row.remaining_amount > 0).length}</strong><small>{money(supplierRefunds.reduce((sum, row) => sum + Math.max(0, row.remaining_amount), 0))} · Lihat daftar refund</small>
        </button>
        <button type="button" className={styles.summaryCard} aria-pressed={activeList === "today"} onClick={() => setActiveList("today")}>
          <span>Pembayaran AP Hari Ini</span><strong>{money(payments.filter((payment) => payment.payment_date.slice(0, 10) === today).reduce((sum, payment) => sum + Number(payment.amount), 0))}</strong><small>{payments.filter((payment) => payment.payment_date.slice(0, 10) === today).length} transaksi · Lihat daftar</small>
        </button>
        <button type="button" className={styles.summaryCard} aria-pressed={activeList === "projects"} onClick={() => setActiveList("projects")}>
          <span>Saldo Kasir per Project</span><strong>{money(projectBalances.reduce((sum, project) => sum + project.balance, 0))}</strong><small>Lihat saldo per Project sesuai Area Kerja</small>
        </button>
      </section>

      {activeList === "projects" && <section className={styles.panel}>
        <div className={styles.panelHead}><div><h2>Saldo Kasir per Project</h2><p>Hanya Project yang termasuk Area Kerja akun Kasir.</p></div><button type="button" className={styles.secondary} onClick={() => setActiveList(null)}>Tutup daftar</button></div>
        {!projectBalances.length ? <div className={styles.empty}><p>Tidak ada Project dalam Area Kerja akun ini.</p></div> :
          <div className={styles.projectBalances}>{projectBalances.map((project) => <article className={styles.projectBalance} key={project.id}><span>{project.name}</span><strong>{money(project.balance)}</strong></article>)}</div>}
      </section>}

      {!canPost && <p className={styles.warning}>Akun ini hanya dapat melihat data. Untuk mencatat pembayaran, gunakan Role Cashier dengan izin <strong>payment.post</strong> yang aktif.</p>}

      {(activeList === "ap" || activeList === "ap-total") && <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div><h2>{activeList === "ap" ? "Daftar AP Menunggu Pembayaran" : "Rincian Total Sisa Kewajiban AP"}</h2><p>{activeList === "ap" ? "Dokumen AP yang masih perlu dibayar." : "Rincian saldo terutang per dokumen, termasuk total, pembayaran, dan sisa kewajiban."} {visible.length} dokumen ditampilkan</p></div>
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
                  <span className={outstanding > 0 ? styles.pending : styles.paid}>{outstanding > 0 ? (paid > 0 ? "Partial" : "Menunggu") : "Dibayar"}</span>
                </div>
                <p className={styles.recipient}>{doc.recipient_name}</p>
                <div className={styles.amountGrid}>
                  <div><small>Total AP</small><strong>{money(Number(doc.amount))}</strong></div>
                  <div><small>Sudah Dibayar</small><strong>{money(paid)}</strong></div>
                  <div><small>Sisa Kewajiban</small><strong>{money(outstanding)}</strong></div>
                </div>
                <div className={styles.cardActions}>
                  <button type="button" className={styles.secondary} onClick={() => openPayment(doc)}>{activeList === "ap" ? "Lihat Riwayat" : "Rincian & Riwayat"}</button>
                  {canPost && outstanding > 0 && <button type="button" className={styles.primary} onClick={() => openPayment(doc)}>{activeList === "ap" ? "Catat Pembayaran" : "Bayar Sisa AP"}</button>}
                </div>
              </article>;
            })}
          </div>
        }
      </section>}

      {activeList === "refund" && <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div><h2>AR Supplier · Refund Return</h2><p>Piutang perusahaan dari supplier. Catat hanya uang refund yang benar-benar diterima; offset hutang dicatat terpisah.</p></div>
          <span className={styles.pending}>{supplierRefunds.filter(row => row.remaining_amount > 0).length} belum selesai</span>
        </div>
        {!supplierRefunds.length ? <div className={styles.empty}><h3>Belum ada refund supplier</h3><p>Refund dari Return yang dipilih Procurement akan muncul di sini.</p></div> :
          <div className={styles.cards}>
            {supplierRefunds.map(refund => {
              const received = refund.receipts.reduce((total, receipt) => total + Number(receipt.amount), 0);
              const offset = Math.max(0, Number(refund.original_amount) - received - Number(refund.remaining_amount));
              return <article className={styles.apCard} key={refund.id}>
                <div className={styles.cardTop}>
                  <div><strong>{refund.return_code} · {refund.supplier_name}</strong><span>{date(refund.return_date)} · Refund Supplier</span></div>
                  <span className={refund.remaining_amount > 0 ? styles.pending : styles.paid}>{refund.remaining_amount > 0 ? "Menunggu" : "Selesai"}</span>
                </div>
                <div className={styles.amountGrid}>
                  <div><small>Nilai Refund</small><strong>{money(refund.original_amount)}</strong></div>
                  <div><small>Uang diterima</small><strong>{money(received)}</strong></div>
                  <div><small>Offset hutang</small><strong>{money(offset)}</strong></div>
                  <div><small>Sisa refund</small><strong>{money(refund.remaining_amount)}</strong></div>
                </div>
                {refund.receipts.length > 0 && <div className={styles.history}>
                  <strong>Riwayat penerimaan</strong>
                  {refund.receipts.map(receipt => <div className={styles.historyItem} key={receipt.id}>
                    <div className={styles.historyMain}>
                      <strong>{money(receipt.amount)}</strong><span>{date(receipt.received_at)} · {receipt.payment_method}</span>
                      {receipt.reference_note && <small>{receipt.reference_note}</small>}
                    </div>
                    <a className={styles.evidenceFileName} href={receipt.signed_url} target="_blank" rel="noreferrer">Lihat bukti penerimaan</a>
                  </div>)}
                </div>}
                <div className={styles.cardActions}>
                  {canPost && refund.remaining_amount > 0 && <button type="button" className={styles.primary} onClick={() => openRefund(refund)}>Catat Penerimaan AR</button>}
                </div>
              </article>;
            })}
          </div>
        }
      </section>}

      {activeList === "today" && <section className={styles.panel}>
        <div className={styles.panelHead}><div><h2>Riwayat Pembayaran Hari Ini</h2><p>Transaksi pembayaran AP pada {today}.</p></div><button type="button" className={styles.secondary} onClick={() => setActiveList(null)}>Tutup daftar</button></div>
        {!payments.filter(payment => payment.payment_date.slice(0, 10) === today).length ? <div className={styles.empty}><h3>Belum ada pembayaran hari ini</h3><p>Transaksi yang dicatat hari ini akan tampil di sini.</p></div> :
          <div className={styles.cards}>{payments.filter(payment => payment.payment_date.slice(0, 10) === today).map(payment => {
            const doc = documents.find(item => item.id === payment.expense_id);
            return <article className={styles.apCard} key={payment.id}>
              <div className={styles.cardTop}><div><strong>{doc?.code ?? "AP"}</strong><span>{doc?.project_name ?? "Project"} · {date(payment.payment_date)}</span></div><span className={styles.paid}>Tercatat</span></div>
              <p className={styles.recipient}>{doc?.recipient_name ?? "Penerima"}</p>
              <div className={styles.amountGrid}><div><small>Nominal dibayar</small><strong>{money(Number(payment.amount))}</strong></div><div><small>Referensi</small><strong>{payment.payment_reference || "—"}</strong></div></div>
              <div className={styles.cardActions}><button type="button" className={styles.secondary} onClick={() => doc && openPayment(doc)}>Lihat Riwayat</button></div>
            </article>;
          })}</div>}
      </section>}

      {selectedRefund && <div className={styles.modalBackdrop} role="presentation" onClick={closeRefund}>
        <section className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="refund-title" onClick={(e) => e.stopPropagation()}>
          <div className={styles.modalHead}><div><p className={styles.eyebrow}>PENERIMAAN REFUND SUPPLIER</p><h2 id="refund-title">{selectedRefund.return_code}</h2><p>{selectedRefund.supplier_name}</p></div><button type="button" className={styles.close} onClick={closeRefund}>×</button></div>
          <div className={styles.amountGrid}>
            <div><small>Nilai Refund</small><strong>{money(selectedRefund.original_amount)}</strong></div>
            <div><small>Sisa yang belum diselesaikan</small><strong>{money(selectedRefund.remaining_amount)}</strong></div>
          </div>
          <div className={styles.paymentForm}>
            <h3>Catat penerimaan AR Supplier</h3>
            <label>Tanggal Penerimaan<input type="date" value={refundDate} max={today} onChange={(e) => setRefundDate(e.target.value)} /></label>
            <label>Nominal Diterima (Rp)<input inputMode="numeric" value={refundAmount ? new Intl.NumberFormat("id-ID").format(Number(refundAmount.replace(/\D/g,""))) : ""} onChange={(e) => setRefundAmount(e.target.value.replace(/\D/g,""))} placeholder="Masukkan nominal" /></label>
            <p className={styles.helper}>Maksimal: <strong>{money(selectedRefund.remaining_amount)}</strong>. Penerimaan bertahap diperbolehkan.</p>
            <label>Metode Penerimaan<select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as "Transfer" | "Tunai" | "Lainnya")}><option value="Transfer">Transfer</option><option value="Tunai">Tunai</option><option value="Lainnya">Lainnya</option></select></label>
            <label>Referensi / Catatan (opsional)<input maxLength={500} value={refundReference} onChange={(e) => setRefundReference(e.target.value)} placeholder="Nomor bukti atau keterangan" /></label>
            <label>Bukti penerimaan wajib (PDF/JPG/PNG · maks. 10 MB)<input type="file" accept="application/pdf,image/jpeg,image/png" disabled={refundSaving} onChange={(e) => setRefundFile(e.target.files?.[0] ?? null)} /></label>
            {refundFile && <p className={styles.helper}>File dipilih: <strong>{refundFile.name}</strong></p>}
            {error && <p className={styles.error} role="alert">{error}</p>}
            <div className={styles.formActions}><button type="button" className={styles.secondary} disabled={refundSaving} onClick={closeRefund}>Batal</button><button type="button" className={styles.primary} disabled={refundSaving || !refundFile || !refundAmount || Number(refundAmount.replace(/\D/g,"")) <= 0 || Number(refundAmount.replace(/\D/g,"")) > selectedRefund.remaining_amount} onClick={submitRefund}>{refundSaving ? "Menyimpan..." : "Simpan Penerimaan"}</button></div>
          </div>
        </section>
      </div>}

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
          {canPost && selectedOutstanding > 0 && <div className={styles.paymentForm}>
            <h3>Catat Pembayaran Tunai</h3>
            <label>Tanggal Pembayaran<input type="date" value={paymentDate} max={today} onChange={(e) => setPaymentDate(e.target.value)} /></label>
            <label>Nominal Pembayaran (Rp)<input inputMode="numeric" value={amount ? new Intl.NumberFormat("id-ID").format(Number(amount.replace(/\D/g,""))) : ""} onChange={(e) => setAmount(e.target.value.replace(/\D/g,""))} placeholder="Masukkan nominal" /></label>
            <p className={styles.helper}>Maksimal pembayaran saat ini: <strong>{money(selectedOutstanding)}</strong></p>
            <label>Referensi / No. Bukti (opsional)<input maxLength={160} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Nomor kuitansi atau referensi kas" /></label>
            <label>Catatan (opsional)<textarea rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Catatan pembayaran" /></label>
            <label>Bukti Pembayaran (opsional, PDF/JPG/PNG · maks. 10 MB)
              <input ref={evidenceInputRef} type="file" accept="application/pdf,image/jpeg,image/png" disabled={saving} onChange={(e) => setEvidenceFile(e.target.files?.[0] ?? null)} />
            </label>
            {evidenceFile && evidencePreviewUrl && <div className={styles.selectedEvidencePreview}>
              {evidenceFile.type.startsWith("image/") ?
                <a href={evidencePreviewUrl} target="_blank" rel="noreferrer" className={styles.selectedImageLink}>
                  <img src={evidencePreviewUrl} alt={`Preview ${evidenceFile.name}`} />
                </a> :
                <a href={evidencePreviewUrl} target="_blank" rel="noreferrer" className={styles.selectedPdfPreview}>
                  PDF · Klik untuk melihat preview
                </a>}
              <div className={styles.selectedEvidenceInfo}>
                <strong>{evidenceFile.name}</strong>
                <button type="button" className={styles.secondary} disabled={saving} onClick={clearEvidenceFile}>Hapus file</button>
              </div>
              <small>Periksa file sebelum menekan Simpan Pembayaran.</small>
            </div>}
            {error && <p className={styles.error} role="alert">{error}</p>}
            {success && <p className={styles.success} role="status">{success}</p>}
            <div className={styles.formActions}><button type="button" className={styles.secondary} onClick={closePayment}>Tutup</button><button type="button" className={styles.primary} disabled={saving || !amount || Number(amount.replace(/\D/g,"")) <= 0} onClick={submitPayment}>{saving ? "Menyimpan..." : "Simpan Pembayaran"}</button></div>
          </div>}
          {(!canPost || selectedOutstanding <= 0) && <div className={styles.formActions}><button type="button" className={styles.secondary} onClick={closePayment}>Tutup</button></div>}
        </section>
      </div>}
    </main>
  );
}
