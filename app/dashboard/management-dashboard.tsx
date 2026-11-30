"use client";

import Link from "next/link";
import { useState } from "react";
import styles from "./management-dashboard.module.css";

type Widget = {
  title: string;
  subtitle: string;
  detail: string;
  href: string;
  icon: string;
  tone: string;
};

const widgets: Widget[] = [
  { title: "Finance", subtitle: "Saldo Finance + Kasir", detail: "Ringkasan saldo Finance dan Kasir. Saldo Kas Project akan ditampilkan terpisah agar tidak terjadi penghitungan ganda.", href: "/dashboard/laporan-keuangan", icon: "wallet", tone: "blue" },
  { title: "Stok", subtitle: "Berat + nilai persediaan", detail: "Total berat dan nilai persediaan, dengan rincian gudang, grade, lot, dan pergerakan stok.", href: "/dashboard/persediaan", icon: "boxes", tone: "green" },
  { title: "Margin", subtitle: "Margin tertimbang", detail: "Margin nominal dan persentase tertimbang berdasarkan total margin dibagi total penjualan.", href: "/dashboard/laporan-biaya-penjualan", icon: "chart", tone: "purple" },
  { title: "Penjualan", subtitle: "Outstanding pelanggan", detail: "Nilai piutang penjualan yang belum diterima, dengan rincian BA, jatuh tempo, dan penerimaan.", href: "/dashboard/laporan-penjualan", icon: "sales", tone: "cyan" },
  { title: "Pengeluaran", subtitle: "BA + pengeluaran umum", detail: "Pengeluaran biaya BA dan pengeluaran umum. Biaya BA harus direkonsiliasi agar tidak dihitung dua kali dalam margin.", href: "/dashboard/laporan-biaya-penjualan", icon: "receipt", tone: "orange" },
  { title: "Hutang Piutang", subtitle: "Hutang supplier + piutang pelanggan", detail: "Posisi kewajiban kepada supplier dan piutang pelanggan. Piutang Penjualan adalah bagian dari Piutang, bukan angka tambahan.", href: "/dashboard/laporan-penjualan", icon: "balance", tone: "rose" },
];

const periods = ["Bulanan", "Kuartalan", "Tahunan"];

export default function ManagementDashboard({ companyName }: { companyName: string }) {
  const [period, setPeriod] = useState("Bulanan");
  const [project, setProject] = useState("Semua Project");
  const [active, setActive] = useState<Widget | null>(null);

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div><p className={styles.eyebrow}>{companyName} · MANAGEMENT</p><h1>Dashboard Management</h1><p>Pantau posisi operasional dan keuangan perusahaan.</p></div>
        <div className={styles.filters}>
          <label>Periode<select value={period} onChange={e => setPeriod(e.target.value)}>{periods.map(p => <option key={p}>{p}</option>)}</select></label>
          <label>Project<select value={project} onChange={e => setProject(e.target.value)}><option>Semua Project</option></select></label>
        </div>
      </header>

      <section className={styles.grid} aria-label="Ringkasan Management">
        {widgets.map((widget, index) => (
          <button key={widget.title} type="button" className={`${styles.widget} ${styles[widget.tone]}`} onClick={() => setActive(widget)} style={{ animationDelay: `${index * 45}ms` }}>
            <span className={styles.widgetTop}><span className={styles.icon} aria-hidden="true">{widget.icon === "wallet" ? "◈" : widget.icon === "boxes" ? "▦" : widget.icon === "chart" ? "⌁" : widget.icon === "sales" ? "↗" : widget.icon === "receipt" ? "▤" : "⇄"}</span><span className={styles.arrow}>↗</span></span>
            <span className={styles.widgetTitle}>{widget.title}</span>
            <strong className={styles.value}>—</strong>
            <span className={styles.subtitle}>{widget.subtitle}</span>
            <span className={styles.hint}>Buka detail <span aria-hidden="true">→</span></span>
          </button>
        ))}
      </section>

      <section className={styles.chartCard}>
        <div><p className={styles.eyebrow}>ANALISIS PRODUK</p><h2>Margin per Grade Produk</h2><p>Perbandingan margin nominal dan persentase untuk setiap grade.</p></div>
        <div className={styles.chartEmpty}><span aria-hidden="true">▥</span><strong>Grafik menunggu data laporan</strong><small>Data margin per grade akan ditampilkan setelah sumber perhitungan terhubung.</small></div>
      </section>

      {active && <div className={styles.overlay} role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setActive(null); }}>
        <section className={styles.detail} role="dialog" aria-modal="true" aria-labelledby="detail-title">
          <button type="button" className={styles.close} onClick={() => setActive(null)} aria-label="Tutup detail">×</button>
          <p className={styles.eyebrow}>RINGKASAN MANAGEMENT</p>
          <h2 id="detail-title">{active.title}</h2>
          <p>{active.detail}</p>
          <div className={styles.detailNotice}>Angka ringkasan belum ditampilkan pada tahap desain ini. Tidak ada nilai contoh yang digunakan sebagai data perusahaan.</div>
          <Link href={active.href} className={styles.openLink}>Buka halaman detail <span aria-hidden="true">→</span></Link>
        </section>
      </div>}
    </main>
  );
}
