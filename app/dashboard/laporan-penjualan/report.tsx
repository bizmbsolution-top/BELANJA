"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import styles from "./report.module.css";

export type SalesReportReceipt = {
  id: string; sales_order_id: string; amount: number; received_at: string;
  payment_method: string; payment_reference: string | null; notes: string | null;
};
export type SalesReportOrder = {
  id: string; code: string; customer_id: string; project_id: string; status: string;
  final_amount: number | null; ba_number: string | null; ba_date: string;
  dispatched_weight_kg: number | null; received_weight_kg: number | null;
  dispatched_purchase_cost: number | null; pph_rate: number | null; pph_amount: number | null;
  tax_additions_amount: number | null; tax_deductions_amount: number | null;
  initial_ar_amount: number | null; due_date: string | null; hpp: number; receipts: SalesReportReceipt[];
};
export type SalesReportTaxLine = {
  id: string; sales_order_id: string; code_snapshot: string; name_snapshot: string;
  tax_type: string; tax_direction: string; ar_tax_treatment: string;
  calculation_method: string; calculation_value: number; base_amount: number; tax_amount: number;
};
type NameRow = { id: string; name?: string; code?: string };
type ProjectRow = { id: string; code: string; name: string };
type WidgetKey = "revenue" | "ba" | "weight" | "received";
const money = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const number = (value: number) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 }).format(value);
const date = (value: string | null) => value ? new Date(value + "T00:00:00Z").toLocaleDateString("id-ID", { timeZone: "UTC" }) : "—";

export default function SalesReport({ orders, customers, projects, taxLines }: { orders: SalesReportOrder[]; customers: NameRow[]; projects: ProjectRow[]; taxLines: SalesReportTaxLine[] }) {
  const [activeWidget, setActiveWidget] = useState<WidgetKey | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [projectId, setProjectId] = useState("all");
  const [customerId, setCustomerId] = useState("all");
  const customerMap = useMemo(() => new Map(customers.map(item => [item.id, item.name ?? "Pembeli"])), [customers]);
  const projectMap = useMemo(() => new Map(projects.map(item => [item.id, item])), [projects]);
  const filtered = useMemo(() => orders.filter(order =>
    (!from || order.ba_date >= from) && (!to || order.ba_date <= to) &&
    (projectId === "all" || order.project_id === projectId) &&
    (customerId === "all" || order.customer_id === customerId)
  ), [orders, from, to, projectId, customerId]);
  const totals = useMemo(() => filtered.reduce((sum, order) => {
    const revenue = Number(order.final_amount ?? 0);
    const received = order.receipts.reduce((value, receipt) => value + Number(receipt.amount ?? 0), 0);
    return { revenue: sum.revenue + revenue, hpp: sum.hpp + Number(order.hpp ?? 0),
      weight: sum.weight + Number(order.received_weight_kg ?? order.dispatched_weight_kg ?? 0),
      received: sum.received + received, count: sum.count + 1 };
  }, { revenue: 0, hpp: 0, weight: 0, received: 0, count: 0 }), [filtered]);
  const selected = filtered.find(order => order.id === selectedId) ?? null;
  const selectedTaxLines = selected ? taxLines.filter(line => line.sales_order_id === selected.id) : [];
  const selectedTaxAdditions = selectedTaxLines.filter(line => line.ar_tax_treatment === "add").reduce((sum, line) => sum + Number(line.tax_amount ?? 0), 0);
  const selectedTaxDeductions = selectedTaxLines.filter(line => line.ar_tax_treatment === "withhold").reduce((sum, line) => sum + Number(line.tax_amount ?? 0), 0);
  const selectedPph23 = selectedTaxLines.filter(line => line.tax_type === "PPH" && line.code_snapshot === "PPH23" && line.ar_tax_treatment === "withhold").reduce((sum, line) => sum + Number(line.tax_amount ?? 0), 0);
  const selectedNetReceivable = selected ? Number(selected.initial_ar_amount ?? (Number(selected.final_amount ?? 0) + Number(selected.tax_additions_amount ?? selectedTaxAdditions) - Number(selected.tax_deductions_amount ?? selectedTaxDeductions))) : 0;
  const widgets: { key: WidgetKey; label: string; value: string; hint: string }[] = [
    { key: "revenue", label: "Penjualan Bruto", value: money(totals.revenue), hint: "Nilai seluruh BA final" },
    { key: "ba", label: "Jumlah BA Final", value: number(totals.count), hint: "Transaksi penjualan selesai" },
    { key: "weight", label: "Berat Terjual", value: number(totals.weight) + " kg", hint: "Berat aktual yang diterima pembeli" },
    { key: "received", label: "Penerimaan Pembeli", value: money(totals.received), hint: "Pembayaran yang sudah tercatat" },
  ];
  const title = activeWidget ? widgets.find(widget => widget.key === activeWidget)?.label ?? "Daftar Penjualan" : "";
  return <main className={styles.page}>
    <Link href="/dashboard/laporan" className={styles.backLink}>← Kembali ke Pusat Laporan</Link>
    <header className={styles.header}>
      <div><p className={styles.eyebrow}>LAPORAN MANAJEMEN · PENJUALAN</p><h1>Laporan Penjualan</h1>
      <p>Pilih ringkasan untuk melihat daftar BA, lalu buka card untuk rincian transaksi.</p></div>
      <span className={styles.period}>{orders.length} BA final tersedia</span>
    </header>
    {!activeWidget ? <>
      <section className={styles.intro}><b>Ringkasan Penjualan</b><p>Pilih salah satu widget di bawah untuk membuka filter dan daftar transaksi.</p></section>
      <section className={styles.widgets}>{widgets.map(widget => <button key={widget.key} type="button" className={styles.widget} onClick={() => { setActiveWidget(widget.key); setSelectedId(null); }}>
        <span>{widget.label}</span><strong>{widget.value}</strong><small>{widget.hint}</small><em>Lihat daftar →</em>
      </button>)}</section>
    </> : <>
      <div className={styles.toolbar}><button type="button" className={styles.back} onClick={() => { setActiveWidget(null); setSelectedId(null); }}>← Ringkasan</button>
        {selected && <button type="button" className={styles.back} onClick={() => setSelectedId(null)}>← Daftar {title}</button>}
      </div>
      <section className={styles.activeSummary}><span>Widget dipilih</span><b>{title}</b><strong>{widgets.find(widget => widget.key === activeWidget)?.value}</strong></section>
      <section className={styles.filters}>
        <label>Dari tanggal<input type="date" value={from} onChange={event => { setFrom(event.target.value); setSelectedId(null); }} /></label>
        <label>Sampai tanggal<input type="date" value={to} onChange={event => { setTo(event.target.value); setSelectedId(null); }} /></label>
        <label>Project<select value={projectId} onChange={event => { setProjectId(event.target.value); setSelectedId(null); }}><option value="all">Semua Project</option>{projects.map(item => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label>
        <label>Pembeli<select value={customerId} onChange={event => { setCustomerId(event.target.value); setSelectedId(null); }}><option value="all">Semua Pembeli</option>{customers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </section>
      {selected ? <section className={styles.detail}>
        <div className={styles.sectionHead}><div><span>DETAIL TRANSAKSI</span><h2>{selected.code}</h2><p>BA {selected.ba_number ?? "—"} · {date(selected.ba_date)}</p></div><span className={styles.status}>Selesai</span></div>
        <div className={styles.detailGrid}>
          <article><span>Pembeli</span><b>{customerMap.get(selected.customer_id) ?? "—"}</b></article>
          <article><span>Project</span><b>{projectMap.get(selected.project_id)?.code ?? "—"} · {projectMap.get(selected.project_id)?.name ?? ""}</b></article>
          <article><span>Berat Terjual</span><b>{number(Number(selected.received_weight_kg ?? selected.dispatched_weight_kg ?? 0))} kg</b></article>
          <article><span>Penjualan Bruto</span><b>{money(Number(selected.final_amount ?? 0))}</b></article>
          <article><span>HPP Lot</span><b>{money(Number(selected.hpp ?? 0))}</b></article>
          <article><span>Laba Kotor</span><b>{money(Number(selected.final_amount ?? 0) - Number(selected.hpp ?? 0))}</b></article>
          <article><span>PPh23 Dipotong</span><b>{money(selectedPph23 || Number(selected.pph_amount ?? 0))}</b></article>
          <article><span>Total Pajak Penambah</span><b>{money(Number(selected.tax_additions_amount ?? selectedTaxAdditions))}</b></article>
          <article><span>Total Pajak Dipotong</span><b>{money(Number(selected.tax_deductions_amount ?? selectedTaxDeductions))}</b></article>
          <article><span>Nilai Bersih / Piutang Awal</span><b>{money(selectedNetReceivable)}</b></article>
          <article><span>Outstanding</span><b>{money(Math.max(0, selectedNetReceivable - selected.receipts.reduce((sum, receipt) => sum + Number(receipt.amount ?? 0), 0)))}</b></article>
          <article><span>Jatuh Tempo</span><b>{date(selected.due_date)}</b></article>
        </div>
        <div className={styles.subHead}><h3>Rincian Pajak pada BA</h3><strong>{money(Number(selected.tax_additions_amount ?? selectedTaxAdditions) - Number(selected.tax_deductions_amount ?? selectedTaxDeductions))}</strong></div>
        {!selectedTaxLines.length ? <p className={styles.empty}>Tidak ada pajak yang diterapkan pada transaksi ini.</p> : <div className={styles.receipts}>{selectedTaxLines.map(line => <article key={line.id}><b>{line.code_snapshot} · {line.name_snapshot}</b><span>{line.calculation_method === "percent" ? number(Number(line.calculation_value)) + "%" : "Nominal tetap"} · {line.ar_tax_treatment === "withhold" ? "Dipotong dari tagihan" : "Ditambahkan ke tagihan"}</span><small>Dasar {money(Number(line.base_amount))} · Nilai pajak {money(Number(line.tax_amount))}</small></article>)}</div>}
        <div className={styles.subHead}><h3>Riwayat Penerimaan Pembeli</h3><strong>{money(selected.receipts.reduce((sum, receipt) => sum + Number(receipt.amount ?? 0), 0))}</strong></div>
        {!selected.receipts.length ? <p className={styles.empty}>Belum ada pembayaran tercatat.</p> : <div className={styles.receipts}>{selected.receipts.map(receipt => <article key={receipt.id}><b>{money(Number(receipt.amount))}</b><span>{date(receipt.received_at.slice(0, 10))} · {receipt.payment_method}</span><small>{receipt.payment_reference || receipt.notes || "—"}</small></article>)}</div>}
      </section> : <section className={styles.listSection}>
        <div className={styles.sectionHead}><div><span>DAFTAR TRANSAKSI</span><h2>{title}</h2><p>{filtered.length} BA sesuai filter</p></div></div>
        {!filtered.length ? <div className={styles.empty}>Tidak ada transaksi pada filter ini.</div> : <div className={styles.cards}>{filtered.map(order => {
          const revenue = Number(order.final_amount ?? 0), received = order.receipts.reduce((sum, receipt) => sum + Number(receipt.amount ?? 0), 0);
          return <button type="button" className={styles.listCard} key={order.id} onClick={() => setSelectedId(order.id)}>
            <span className={styles.cardTop}><b>{order.code}</b><small>{date(order.ba_date)}</small></span>
            <strong>{customerMap.get(order.customer_id) ?? "Pembeli"}</strong>
            <span>BA {order.ba_number ?? "—"} · {projectMap.get(order.project_id)?.code ?? "—"}</span>
            <span className={styles.cardBottom}><b>Bruto {money(revenue)}</b><small>Piutang bersih {money(Number(order.initial_ar_amount ?? (revenue + Number(order.tax_additions_amount ?? 0) - Number(order.tax_deductions_amount ?? order.pph_amount ?? 0))))}</small><small>Berat {number(Number(order.received_weight_kg ?? order.dispatched_weight_kg ?? 0))} kg · Diterima {money(received)}</small></span>
            <em>Buka detail →</em>
          </button>;
        })}</div>}
      </section>}
    </>}
  </main>;
}
