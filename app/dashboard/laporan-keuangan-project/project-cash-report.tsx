"use client";

import { useMemo, useState } from "react";
import styles from "../laporan-keuangan/cash-report.module.css";

export type ProjectCashRow = {
  id: string; project_id: string; entry_type: "credit" | "debit"; amount: number | string;
  description: string; created_at: string; created_by: string | null;
  fund_request_id: string | null; expense_id: string | null;
  purchase_payment_request_id: string | null; expense_payment_id: string | null;
};
export type CashProject = { id: string; code: string; name: string; is_active: boolean };

type StatementRow = { id: string; date: string; reference: string; description: string; incoming: number; outgoing: number; signed: number };
const money = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const number = (value: number | string | null | undefined) => Number(value ?? 0);
const dateKey = (value: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date(value));
const dateTime = (value: string) => new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" }).format(new Date(value));
const escapeXml = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const referenceFromDescription = (description: string) => description.match(/\b(?:DAN|XPN|PBL|RCV|BA)-\d+\b/i)?.[0] ?? "—";

function exportExcel(title: string, rows: Array<Array<string | number>>) {
  const xmlRows = rows.map((row) => `<Row>${row.map((value) => {
    const numeric = typeof value === "number" && Number.isFinite(value);
    return `<Cell${numeric ? ' ss:StyleID="Thousands"' : ""}><Data ss:Type="${numeric ? "Number" : "String"}">${escapeXml(value)}</Data></Cell>`;
  }).join("")}</Row>`).join("");
  const xml = `<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="Thousands"><NumberFormat ss:Format="#,##0"/></Style></Styles><Worksheet ss:Name="Kas Project"><Table>${xmlRows}</Table></Worksheet></Workbook>`;
  const blob = new Blob(["\uFEFF", xml], { type: "application/vnd.ms-excel;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-kas-project.xls`;
  document.body.appendChild(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
}

export default function ProjectCashReport({ projects, rows }: { projects: CashProject[]; rows: ProjectCashRow[] }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [activeProject, setActiveProject] = useState(projects.length === 1 ? projects[0].id : "");
  const balances = useMemo(() => {
    const result: Record<string, number> = {};
    rows.forEach((row) => { result[row.project_id] = (result[row.project_id] ?? 0) + number(row.amount); });
    return result;
  }, [rows]);
  const project = projects.find((item) => item.id === activeProject) ?? null;
  const statement = useMemo(() => {
    if (!activeProject) return null;
    const sorted: StatementRow[] = rows.filter((row) => row.project_id === activeProject).map((row) => {
      const amount = Math.abs(number(row.amount));
      const incoming = row.entry_type === "credit" || number(row.amount) > 0;
      return { id: row.id, date: row.created_at, reference: referenceFromDescription(row.description),
        description: row.description, incoming: incoming ? amount : 0, outgoing: incoming ? 0 : amount,
        signed: incoming ? amount : -amount };
    }).sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const prior = sorted.filter((row) => from && dateKey(row.date) < from);
    const visible = sorted.filter((row) => (!from || dateKey(row.date) >= from) && (!to || dateKey(row.date) <= to));
    const opening = prior.reduce((sum, row) => sum + row.signed, 0);
    let running = opening;
    const visibleRows = visible.map((row) => { running += row.signed; return { ...row, balance: running }; });
    return { opening, closing: running, rows: visibleRows };
  }, [activeProject, rows, from, to]);
  const period = from || to ? `${from || "Awal"} s.d. ${to || "Transaksi terakhir"}` : "Seluruh riwayat transaksi";

  function handleExcelExport() {
    if (!statement || !project) return;
    const data: Array<Array<string | number>> = [
      ["BELANJA · LAPORAN KEUANGAN PROJECT"], [project.code + " · " + project.name], ["Periode", period], [],
      ["Tanggal", "Referensi", "Keterangan", "Uang Masuk", "Uang Keluar", "Saldo"],
      ["", "", "Saldo Awal Periode", 0, 0, statement.opening],
      ...statement.rows.map((row) => [dateTime(row.date), row.reference, row.description, row.incoming, row.outgoing, row.balance]),
      ["", "", "Saldo Akhir", 0, 0, statement.closing],
    ];
    exportExcel(project.code, data);
  }

  return <main className={styles.page}>
    <header className={styles.header}>
      <p className={styles.eyebrow}>SENTRALOGIS · LAPORAN OPERASIONAL</p>
      <h1>Laporan Keuangan Project</h1>
      <p>Ringkasan dan rekening koran hanya untuk Project yang menjadi area kerja Kasir Anda.</p>
    </header>
    <section className={styles.projectSection}>
      <div className={styles.sectionHeading}><div><h2>Saldo Kas per Project</h2><p>Pilih Project untuk melihat rincian transaksi dan mengekspor laporan.</p></div></div>
      {!projects.length ? <div className={styles.empty}>Belum ada Project yang ditetapkan sebagai area kerja akun ini. Hubungi Superadmin tenant.</div> :
        <div className={styles.projectGrid}>{projects.map((item) => <button type="button" key={item.id}
          className={styles.projectCard} aria-pressed={activeProject === item.id} onClick={() => setActiveProject(item.id)}>
          <div><span>{item.code}</span><h3>{item.name}</h3></div><strong>{money(balances[item.id] ?? 0)}</strong>
          <small>{activeProject === item.id ? "Rekening koran dipilih" : "Lihat rekening koran"}</small>
        </button>)}</div>}
    </section>
    {statement && project && <section className={`${styles.statementPanel} ${styles.printArea}`}>
      <div className={styles.statementHeader}><div><p className={styles.eyebrow}>REKENING KORAN PROJECT</p><h2>{project.code} · {project.name}</h2><p>{period}</p></div>
        <div className={styles.exportActions}><button type="button" onClick={handleExcelExport}>Export Excel</button><button type="button" className={styles.secondaryButton} onClick={() => window.print()}>Export PDF</button></div>
      </div>
      <div className={styles.statementFilters}><label>Dari tanggal<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
        <label>Sampai tanggal<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label></div>
      <div className={styles.tableWrap}><table><thead><tr><th>Tanggal</th><th>Referensi</th><th>Keterangan</th><th>Uang Masuk</th><th>Uang Keluar</th><th>Saldo</th></tr></thead>
        <tbody><tr className={styles.openingRow}><td>—</td><td>—</td><td><strong>Saldo Awal Periode</strong></td><td>—</td><td>—</td><td><strong>{money(statement.opening)}</strong></td></tr>
          {statement.rows.map((row) => <tr key={row.id}><td>{dateTime(row.date)}</td><td>{row.reference}</td><td>{row.description}</td>
            <td className={styles.incoming}>{row.incoming ? money(row.incoming) : "—"}</td><td className={styles.outgoing}>{row.outgoing ? money(row.outgoing) : "—"}</td><td>{money(row.balance)}</td></tr>)}
          <tr className={styles.closingRow}><td>—</td><td>—</td><td><strong>Saldo Akhir</strong></td><td>—</td><td>—</td><td><strong>{money(statement.closing)}</strong></td></tr></tbody></table>
        {!statement.rows.length && <p className={styles.empty}>Tidak ada transaksi pada periode ini.</p>}</div>
      <p className={styles.statementFoot}>Laporan hanya memuat transaksi Kas Project dalam area kerja akun ini. Waktu transaksi ditampilkan dalam WIB.</p>
    </section>}
  </main>;
}
