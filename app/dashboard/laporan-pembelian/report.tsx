"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import styles from "./report.module.css";

export type PurchaseReportPayment = {
  id: string; code: string; receipt_id: string; amount: number; status: string;
  paid_amount: number | null; paid_at: string | null; payment_method: string | null; payment_note: string | null;
};
export type PurchaseReportReceipt = {
  id: string; code: string; purchase_request_id: string; receipt_date: string; value: number;
  value_unit: string; weight: number; weight_unit: string; status: string; received_weight_kg: number | null;
  accepted_weight_kg: number | null; rejected_weight_kg: number | null; gross_purchase_amount: number | null;
  supplier_credit_amount: number | null; net_purchase_amount: number | null; completed_at: string | null;
  payments: PurchaseReportPayment[];
};
export type PurchaseReportRequest = {
  id: string; code: string; request_date: string; project_id: string; supplier_id: string; warehouse_id: string;
  category_id: string; estimated_weight_kg: number; price_per_kg: number; notes: string | null; status: string;
  receipts: PurchaseReportReceipt[];
};
type Lookup = { id: string; code?: string; name: string };
type WidgetKey = "value" | "weight" | "requests" | "paid";
const money = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const number = (value: number) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 }).format(value);
const date = (value: string | null) => value ? new Date(value + "T00:00:00Z").toLocaleDateString("id-ID", { timeZone: "UTC" }) : "—";
const weightKg = (receipt: PurchaseReportReceipt) => Number(receipt.accepted_weight_kg ?? (receipt.weight_unit === "ton" ? Number(receipt.weight) * 1000 : receipt.weight ?? 0));
const grossValue = (request: PurchaseReportRequest, receipt: PurchaseReportReceipt) => Number(receipt.gross_purchase_amount ?? (weightKg(receipt) * Number(request.price_per_kg ?? 0)));
const creditValue = (receipt: PurchaseReportReceipt) => Number(receipt.supplier_credit_amount ?? 0);
const netValue = (request: PurchaseReportRequest, receipt: PurchaseReportReceipt) => Number(receipt.net_purchase_amount ?? Math.max(0, grossValue(request, receipt) - creditValue(receipt)));

export default function PurchaseReport({ requests, suppliers, projects, warehouses, categories }: {
  requests: PurchaseReportRequest[]; suppliers: Lookup[]; projects: Lookup[]; warehouses: Lookup[]; categories: Lookup[];
}) {
  const [activeWidget, setActiveWidget] = useState<WidgetKey | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [projectId, setProjectId] = useState("all"); const [supplierId, setSupplierId] = useState("all");
  const [status, setStatus] = useState("all");
  const supplierMap = useMemo(() => new Map(suppliers.map(item => [item.id, item])), [suppliers]);
  const projectMap = useMemo(() => new Map(projects.map(item => [item.id, item])), [projects]);
  const warehouseMap = useMemo(() => new Map(warehouses.map(item => [item.id, item])), [warehouses]);
  const categoryMap = useMemo(() => new Map(categories.map(item => [item.id, item])), [categories]);
  const filtered = useMemo(() => requests.filter(request =>
    (!from || request.request_date >= from) && (!to || request.request_date <= to) &&
    (projectId === "all" || request.project_id === projectId) &&
    (supplierId === "all" || request.supplier_id === supplierId) &&
    (status === "all" || request.status === status)
  ), [requests, from, to, projectId, supplierId, status]);
  const totals = useMemo(() => filtered.reduce((sum, request) => {
    for (const receipt of request.receipts) {
      if (receipt.status !== "Diterima") continue;
      sum.gross += grossValue(request, receipt); sum.credit += creditValue(receipt);
      sum.net += netValue(request, receipt); sum.weight += weightKg(receipt);
      for (const payment of receipt.payments) sum.paid += Number(payment.paid_amount ?? (payment.status === "Lunas" ? payment.amount : 0));
    }
    sum.count += 1;
    return sum;
  }, { gross: 0, credit: 0, net: 0, weight: 0, paid: 0, count: 0 }), [filtered]);
  const widgets: { key: WidgetKey; label: string; value: string; hint: string }[] = [
    { key: "value", label: "Nilai Pembelian Bersih", value: money(totals.net), hint: "Nilai bruto dikurangi kredit supplier" },
    { key: "weight", label: "Berat Diterima", value: number(totals.weight) + " kg", hint: "Berat yang diterima dan disetujui" },
    { key: "requests", label: "Permintaan Pembelian", value: number(totals.count), hint: "Jumlah permintaan sesuai filter" },
    { key: "paid", label: "Pembayaran Supplier", value: money(totals.paid), hint: "Nominal yang sudah dilunasi" },
  ];
  const title = activeWidget ? widgets.find(widget => widget.key === activeWidget)?.label ?? "Daftar Pembelian" : "";
  const selected = filtered.find(request => request.id === selectedId) ?? null;
  return <main className={styles.page}>
    <Link href="/dashboard/laporan" className={styles.backLink}>← Kembali ke Pusat Laporan</Link>
    <header className={styles.header}><div><p className={styles.eyebrow}>LAPORAN FINANCE · PEMBELIAN</p><h1>Laporan Pembelian</h1>
      <p>Pilih ringkasan untuk melihat daftar permintaan, penerimaan, pembayaran, dan rincian transaksi.</p></div><span className={styles.period}>{requests.length} permintaan tersedia</span></header>
    {!activeWidget ? <>
      <section className={styles.intro}><b>Ringkasan Pembelian</b><p>Pilih widget untuk membuka filter dan daftar transaksi pembelian.</p></section>
      <section className={styles.widgets}>{widgets.map(widget => <button key={widget.key} type="button" className={styles.widget} onClick={() => { setActiveWidget(widget.key); setSelectedId(null); }}>
        <span>{widget.label}</span><strong>{widget.value}</strong><small>{widget.hint}</small><em>Lihat daftar →</em>
      </button>)}</section>
    </> : <>
      <div className={styles.toolbar}><button type="button" className={styles.back} onClick={() => { setActiveWidget(null); setSelectedId(null); }}>← Ringkasan</button>
        {selected && <button type="button" className={styles.back} onClick={() => setSelectedId(null)}>← Daftar {title}</button>}</div>
      <section className={styles.activeSummary}><span>Widget dipilih</span><b>{title}</b><strong>{widgets.find(widget => widget.key === activeWidget)?.value}</strong></section>
      <section className={styles.filters}>
        <label>Dari tanggal<input type="date" value={from} onChange={event => { setFrom(event.target.value); setSelectedId(null); }} /></label>
        <label>Sampai tanggal<input type="date" value={to} onChange={event => { setTo(event.target.value); setSelectedId(null); }} /></label>
        <label>Project<select value={projectId} onChange={event => { setProjectId(event.target.value); setSelectedId(null); }}><option value="all">Semua Project</option>{projects.map(item => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label>
        <label>Supplier<select value={supplierId} onChange={event => { setSupplierId(event.target.value); setSelectedId(null); }}><option value="all">Semua Supplier</option>{suppliers.map(item => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label>
        <label>Status<select value={status} onChange={event => { setStatus(event.target.value); setSelectedId(null); }}><option value="all">Semua Status</option><option value="Menunggu Barang">Menunggu Barang</option><option value="Selesai">Selesai</option><option value="Dibatalkan">Dibatalkan</option></select></label>
      </section>
      {selected ? <section className={styles.detail}>
        <div className={styles.sectionHead}><div><span>DETAIL PERMINTAAN PEMBELIAN</span><h2>{selected.code}</h2><p>Tanggal permintaan {date(selected.request_date)}</p></div><span className={styles.status}>{selected.status}</span></div>
        <div className={styles.detailGrid}>
          <article><span>Supplier</span><b>{supplierMap.get(selected.supplier_id)?.name ?? "—"}</b></article>
          <article><span>Project</span><b>{projectMap.get(selected.project_id)?.code ?? "—"} · {projectMap.get(selected.project_id)?.name ?? ""}</b></article>
          <article><span>Gudang</span><b>{warehouseMap.get(selected.warehouse_id)?.code ?? "—"} · {warehouseMap.get(selected.warehouse_id)?.name ?? ""}</b></article>
          <article><span>Kategori</span><b>{categoryMap.get(selected.category_id)?.name ?? "—"}</b></article>
          <article><span>Permintaan</span><b>{number(Number(selected.estimated_weight_kg))} kg</b></article>
          <article><span>Harga per kg</span><b>{money(Number(selected.price_per_kg))}</b></article>
        </div>
        <div className={styles.subHead}><h3>Riwayat Penerimaan</h3><strong>{selected.receipts.length} penerimaan</strong></div>
        {!selected.receipts.length ? <p className={styles.empty}>Belum ada penerimaan barang.</p> : <div className={styles.receipts}>{selected.receipts.map(receipt => {
          const gross = grossValue(selected, receipt), credit = creditValue(receipt), net = netValue(selected, receipt);
          return <article key={receipt.id} className={styles.receiptDetail}>
            <div className={styles.receiptTitle}><b>{receipt.code}</b><span className={styles.status}>{receipt.status}</span></div>
            <small>Tanggal {date(receipt.receipt_date)} · Kadar {number(Number(receipt.value))} {receipt.value_unit}</small>
            <div className={styles.detailGrid}>
              <article><span>Berat aktual</span><b>{number(Number(receipt.received_weight_kg ?? (receipt.weight_unit === "ton" ? receipt.weight * 1000 : receipt.weight)))} kg</b></article>
              <article><span>Diterima</span><b>{number(weightKg(receipt))} kg</b></article>
              <article><span>Ditolak</span><b>{number(Number(receipt.rejected_weight_kg ?? 0))} kg</b></article>
              <article><span>Nilai bruto</span><b>{money(gross)}</b></article>
              <article><span>Kredit supplier</span><b>{money(credit)}</b></article>
              <article><span>Nilai bersih</span><b>{money(net)}</b></article>
            </div>
            <div className={styles.subHead}><h3>Pembayaran Supplier</h3></div>
            {!receipt.payments.length ? <p className={styles.empty}>Belum ada pengajuan pembayaran.</p> : receipt.payments.map(payment => <div className={styles.paymentRow} key={payment.id}>
              <b>{payment.code} · {money(Number(payment.amount))}</b><span>{payment.status} · Dibayar {money(Number(payment.paid_amount ?? (payment.status === "Lunas" ? payment.amount : 0)))}</span>
              <small>{payment.paid_at ? date(payment.paid_at.slice(0, 10)) : "Belum dibayar"} · {payment.payment_method ?? "—"}</small>
            </div>)}
          </article>;
        })}</div>}
        {selected.notes && <p className={styles.note}>Catatan: {selected.notes}</p>}
      </section> : <section className={styles.listSection}>
        <div className={styles.sectionHead}><div><span>DAFTAR TRANSAKSI</span><h2>{title}</h2><p>{filtered.length} permintaan sesuai filter</p></div></div>
        {!filtered.length ? <div className={styles.empty}>Tidak ada transaksi pada filter ini.</div> : <div className={styles.cards}>{filtered.map(request => {
          const accepted = request.receipts.filter(receipt => receipt.status === "Diterima");
          const weight = accepted.reduce((sum, receipt) => sum + weightKg(receipt), 0);
          const value = accepted.reduce((sum, receipt) => sum + netValue(request, receipt), 0);
          return <button type="button" className={styles.listCard} key={request.id} onClick={() => setSelectedId(request.id)}>
            <span className={styles.cardTop}><b>{request.code}</b><small>{date(request.request_date)}</small></span>
            <strong>{supplierMap.get(request.supplier_id)?.name ?? "Supplier"}</strong>
            <span>{projectMap.get(request.project_id)?.code ?? "—"} · {warehouseMap.get(request.warehouse_id)?.name ?? "Gudang"}</span>
            <span className={styles.cardBottom}><b>{money(value)}</b><small>{number(weight)} kg diterima · {accepted.length} penerimaan · {request.status}</small></span>
            <em>Buka detail →</em>
          </button>;
        })}</div>}
      </section>}
    </>}
  </main>;
}
