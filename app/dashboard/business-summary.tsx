import Link from "next/link";
import styles from "./business-summary.module.css";

type Metric = { title: string; value: string; subtitle: string; detail: string; href?: string; tone: string };
export default function BusinessSummary({ metrics, period, periodLabel }: { metrics: Metric[]; period: string; periodLabel: string }) {
  return <main className={styles.page}>
    <header className={styles.header}>
      <div><p className={styles.eyebrow}>MANAGEMENT · RINGKASAN BISNIS</p><h1>Ringkasan Keuangan</h1><p>Gambaran kondisi bisnis berdasarkan data transaksi dan scope akses Anda.</p></div>
      <form className={styles.filters} action="/dashboard/ringkasan-bisnis" method="get}>
        <label htmlFor="period">Periode</label>
        <select id="period" name="period" defaultValue={period}><option value="monthly">Bulan berjalan</option><option value="quarterly">Kuartal berjalan</option><option value="yearly">Tahun berjalan</option></select>
        <button type="submit">Terapkan</button>
      </form>
    </header>
    <p className={styles.context}>Periode data: <strong>{periodLabel}</strong></p>
    <section className={styles.grid} aria-label="Enam ringkasan keuangan">
      {metrics.map((metric) => metric.href ? <Link key={metric.title} href={metric.href} className={styles.card} data-tone={metric.tone}>
        <span className={styles.title}>{metric.title}</span>
        <strong className={styles.value}>{metric.value}</strong>
        <span className={styles.subtitle}>{metric.subtitle}</span>
        <span className={styles.detail}>{metric.detail}</span>
        <span className={styles.open}>Buka detail <span aria-hidden="true">→</span></span>
      </Link> : <div key={metric.title} className={styles.card} data-tone={metric.tone} data-disabled="true">
        <span className={styles.title}>{metric.title}</span>
        <strong className={styles.value}>{metric.value}</strong>
        <span className={styles.subtitle}>{metric.subtitle}</span>
        <span className={styles.detail}>{metric.detail}</span>
      </div>)}
    </section>
  </main>;
}
