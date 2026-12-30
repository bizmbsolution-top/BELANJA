"use client";

import { useMemo, useState } from "react";
import { setFinanceOpeningBalance } from "./actions";
import styles from "./cash-report.module.css";

export type FinanceLedgerRow = {
  id: string;
  entry_type: "opening_balance" | "credit" | "debit";
  amount: number | string;
  transaction_at: string;
  description: string;
  reference_code: string | null;
  source_type: string;
  created_by: string | null;
};

export type ProjectCashRow = {
  id: string;
  project_id: string;
  entry_type: "credit" | "debit";
  amount: number | string;
  description: string;
  created_at: string;
  created_by: string | null;
  fund_request_id: string | null;
  expense_id: string | null;
  purchase_payment_request_id: string | null;
  expense_payment_id: string | null;
};

export type CashProject = {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
};

type StatementRow = {
  id: string;
  date: string;
  reference: string;
  description: string;
  incoming: number;
  outgoing: number;
  signed: number;
  opening: boolean;
};

const money = (value: number) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(value);

const formatThousands = (value: string) => {
  const digits = value.replace(/\D/g, "");
  return digits ? new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Number(digits)) : "";
};

const number = (value: number | string | null | undefined) => Number(value ?? 0);

const dateKey = (value: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date(value));

const dateTime = (value: string) =>
  new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  }).format(new Date(value));

const dateOnly = (value: string) =>
  new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeZone: "Asia/Jakarta",
  }).format(new Date(value));

const escapeXml = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

function exportExcel(title: string, rows: Array<Array<string | number>>) {
  const xmlRows = rows
    .map((row) => {
      const cells = row
        .map((value) => {
          const isNumber = typeof value === "number" && Number.isFinite(value);
          return `<Cell${isNumber ? ' ss:StyleID="Thousands"' : ""}><Data ss:Type="${isNumber ? "Number" : "String"}">${escapeXml(value)}</Data></Cell>`;
        })
        .join("");
      return `<Row>${cells}</Row>`;
    })
    .join("");

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles><Style ss:ID="Thousands"><NumberFormat ss:Format="#,##0"/></Style></Styles>
 <Worksheet ss:Name="Rekening Koran"><Table>${xmlRows}</Table></Worksheet>
</Workbook>`;

  const blob = new Blob(["\uFEFF", xml], { type: "application/vnd.ms-excel;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-rekening-koran.xls`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function referenceFromDescription(description: string) {
  return description.match(/\b(?:DAN|XPN|PBL|RCV|BA)-\d+\b/i)?.[0] ?? "—";
}

export default function CashFlowReport({
  financeRows,
  projectRows,
  projects,
  canSetOpening,
  openingError,
  openingSaved,
  initialFrom,
  initialTo,
  pageTitle = "Laporan Keuangan",
}: {
  financeRows: FinanceLedgerRow[];
  projectRows: ProjectCashRow[];
  projects: CashProject[];
  canSetOpening: boolean;
  openingError: string | null;
  openingSaved: boolean;
  initialFrom: string;
  initialTo: string;
  pageTitle?: string;
}) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [activeStatement, setActiveStatement] = useState<string | null>(
    openingSaved || openingError || (initialFrom && initialTo) ? "finance" : null
  );
  const [openingAmount, setOpeningAmount] = useState("");

  const opening = financeRows.find((row) => row.entry_type === "opening_balance") ?? null;
  const financeCurrent = opening
    ? financeRows.reduce((sum, row) => sum + (row.entry_type === "debit" ? -number(row.amount) : number(row.amount)), 0)
    : null;

  const projectBalances = useMemo(() => {
    const map = new Map<string, number>();
    projectRows.forEach((row) => {
      map.set(row.project_id, (map.get(row.project_id) ?? 0) + number(row.amount));
    });
    return map;
  }, [projectRows]);

  const totalProjectCash = Array.from(projectBalances.values()).reduce((sum, value) => sum + value, 0);
  const consolidated = financeCurrent === null ? null : financeCurrent + totalProjectCash;

  const statement = useMemo(() => {
    if (!activeStatement || activeStatement === "projects") return null;
    const isFinance = activeStatement === "finance";
    const sourceRows: StatementRow[] = isFinance
      ? financeRows.map((row) => {
          const value = number(row.amount);
          const signed = row.entry_type === "debit" ? -value : value;
          return {
            id: row.id,
            date: row.transaction_at,
            reference: row.reference_code ?? (row.entry_type === "opening_balance" ? "SALDO AWAL" : "—"),
            description: row.description,
            incoming: row.entry_type === "credit" ? value : 0,
            outgoing: row.entry_type === "debit" ? value : 0,
            signed,
            opening: row.entry_type === "opening_balance",
          };
        })
      : projectRows
          .filter((row) => row.project_id === activeStatement)
          .map((row) => {
            const value = Math.abs(number(row.amount));
            const incoming = row.entry_type === "credit" || number(row.amount) > 0;
            return {
              id: row.id,
              date: row.created_at,
              reference: referenceFromDescription(row.description),
              description: row.description,
              incoming: incoming ? value : 0,
              outgoing: incoming ? 0 : value,
              signed: incoming ? value : -value,
              opening: false,
            };
          });

    const sorted = sourceRows.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const prior = sorted.filter((row) => from && dateKey(row.date) < from);
    const visible = sorted.filter((row) => (!from || dateKey(row.date) >= from) && (!to || dateKey(row.date) <= to));
    const startBalance = prior.reduce((sum, row) => sum + row.signed, 0);
    let running = startBalance;
    const rows = visible.map((row) => {
      running += row.signed;
      return { ...row, balance: running };
    });
    const hasOpening = !isFinance || Boolean(opening);
    return {
      title: isFinance ? "Rekening Koran Finance" : `Rekening Koran ${projects.find((p) => p.id === activeStatement)?.code ?? "Project"}`,
      subtitle: isFinance ? "Arus uang masuk dan keluar yang dikelola Finance" : projects.find((p) => p.id === activeStatement)?.name ?? "Kas Project",
      startBalance,
      endBalance: running,
      rows,
      hasOpening,
      isFinance,
    };
  }, [activeStatement, financeRows, projectRows, projects, from, to, opening]);

  const openingDate = opening ? dateOnly(opening.transaction_at) : null;
  const filteredLabel = from || to
    ? `${from || "Awal"} s.d. ${to || "Transaksi terakhir"}`
    : "Seluruh riwayat transaksi";

  function handleExcelExport() {
    if (!statement) return;
    const rows: Array<Array<string | number>> = [
      ["BELANJA · LAPORAN ARUS KEUANGAN"],
      [statement.title],
      [statement.subtitle],
      ["Periode", filteredLabel],
      [],
      ["Tanggal", "Referensi", "Keterangan", "Uang Masuk", "Uang Keluar", "Saldo"],
      ["", "", "Saldo Awal", 0, 0, statement.hasOpening ? statement.startBalance : ""],
      ...statement.rows.map((row) => [
        dateTime(row.date),
        row.reference,
        row.description,
        row.incoming,
        row.outgoing,
        statement.hasOpening ? row.balance : "",
      ]),
      ["", "", "Saldo Akhir", 0, 0, statement.hasOpening ? statement.endBalance : ""],
    ];
    exportExcel(statement.title, rows);
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <p className={styles.eyebrow}>SENTRALOGIS · LAPORAN MANAJEMEN</p>
        <h1>{pageTitle}</h1>
        <p>Posisi saldo terkini Finance dan Kas Project. Pilih View Details untuk melihat rekening koran.</p>
      </header>

      <section className={styles.summaryGrid}>
        <button type="button" className={styles.summaryCard} aria-pressed={activeStatement === "finance"} onClick={() => setActiveStatement(activeStatement === "finance" ? null : "finance")}>
          <span>Saldo Finance</span>
          <strong>{financeCurrent === null ? "Belum ditetapkan" : money(financeCurrent)}</strong>
          <small>{activeStatement === "finance" ? "Tutup rincian" : "Klik untuk melihat rekening koran Finance"}</small>
        </button>
        <button type="button" className={styles.summaryCard} aria-pressed={activeStatement === "projects"} onClick={() => setActiveStatement(activeStatement === "projects" ? null : "projects")}>
          <span>Total Saldo Kas Project</span>
          <strong>{money(totalProjectCash)}</strong>
          <small>{activeStatement === "projects" ? "Tutup daftar Project" : "Klik untuk melihat saldo per Project"}</small>
        </button>
        <div className={styles.totalCard}>
          <span>Total Posisi Keuangan</span>
          <strong>{consolidated === null ? "Menunggu saldo awal Finance" : money(consolidated)}</strong>
          <small>Finance + seluruh Kas Project · transfer internal tidak dihitung dua kali</small>
        </div>
      </section>

      {activeStatement === "finance" && (
        <>
          {openingSaved && <div className={styles.success}>Saldo awal Finance berhasil disimpan.</div>}
          {openingError && <div className={styles.error}>{openingError}</div>}
          {!opening && (
            <section className={styles.openingPanel}>
              <div>
                <h2>Saldo Awal Finance Belum Ditetapkan</h2>
                <p>Masukkan saldo Finance sebelum transaksi pertama yang tercatat. Saldo ini menjadi dasar perhitungan posisi Finance saat ini.</p>
              </div>
              {canSetOpening ? (
                <form action={setFinanceOpeningBalance} className={styles.openingForm}>
                  <label>Tanggal saldo awal<input name="openingDate" type="date" required /></label>
                  <label>Saldo awal (Rp)<input name="amount" type="text" inputMode="numeric" autoComplete="off" value={openingAmount} onChange={(event) => setOpeningAmount(formatThousands(event.target.value))} placeholder="Contoh: 500.000.000" required /></label>
                  <label>Catatan (opsional)<input name="notes" type="text" maxLength={500} placeholder="Saldo pembukaan kas dan bank Finance" /></label>
                  <button type="submit">Simpan Saldo Awal</button>
                </form>
              ) : (
                <p className={styles.muted}>Hubungi pengguna Finance atau Superadmin tenant untuk menetapkan saldo awal.</p>
              )}
            </section>
          )}
        </>
      )}

      {activeStatement === "projects" && (
        <section className={styles.projectSection}>
          <div className={styles.sectionHeading}>
            <div><h2>Saldo Kas per Project</h2><p>Pilih salah satu Project untuk membuka rekening koran detailnya.</p></div>
          </div>
          {projects.length === 0 ? (
            <div className={styles.empty}>Belum ada Project.</div>
          ) : (
            <div className={styles.projectGrid}>
              {projects.map((project) => (
                <button type="button" className={styles.projectCard} key={project.id} aria-pressed={activeStatement === project.id} onClick={() => setActiveStatement(project.id)}>
                  <div><span>{project.code}</span><h3>{project.name}</h3></div>
                  <strong>{money(projectBalances.get(project.id) ?? 0)}</strong>
                  <small>{activeStatement === project.id ? "Rekening koran terbuka di bawah" : "Klik untuk melihat rekening koran"}</small>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {statement && (
        <section className={`${styles.statementPanel} ${styles.printArea}`}>
          <div className={styles.statementHeader}>
            <div>
              <p className={styles.eyebrow}>REKENING KORAN</p>
              <h2>{statement.title}</h2>
              <p>{statement.subtitle} · {filteredLabel}</p>
              {statement.isFinance && openingDate && <small>Saldo awal Finance ditetapkan per {openingDate}.</small>}
            </div>
            <div className={styles.exportActions}>
              <button type="button" onClick={handleExcelExport}>Export Excel</button>
              <button type="button" className={styles.secondaryButton} onClick={() => window.print()}>Export PDF</button>
            </div>
          </div>
          <div className={styles.statementFilters}>
            <label>Dari tanggal<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
            <label>Sampai tanggal<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
          </div>
          {!statement.hasOpening && <div className={styles.warning}>Saldo berjalan Finance belum dapat dinyatakan final sampai saldo awal ditetapkan.</div>}
          <div className={styles.tableWrap}>
            <table>
              <thead><tr><th>Tanggal</th><th>Referensi</th><th>Keterangan</th><th>Uang Masuk</th><th>Uang Keluar</th><th>Saldo</th></tr></thead>
              <tbody>
                <tr className={styles.openingRow}>
                  <td>—</td><td>—</td><td><strong>Saldo Awal</strong></td><td>—</td><td>—</td><td><strong>{statement.hasOpening ? money(statement.startBalance) : "Belum ditetapkan"}</strong></td>
                </tr>
                {statement.rows.map((row) => (
                  <tr key={row.id}>
                    <td>{dateTime(row.date)}</td>
                    <td>{row.reference}</td>
                    <td>{row.description}{row.opening && <small>Saldo pembukaan Finance</small>}</td>
                    <td className={styles.incoming}>{row.incoming ? money(row.incoming) : "—"}</td>
                    <td className={styles.outgoing}>{row.outgoing ? money(row.outgoing) : "—"}</td>
                    <td>{statement.hasOpening ? money(row.balance) : "—"}</td>
                  </tr>
                ))}
                <tr className={styles.closingRow}>
                  <td>—</td><td>—</td><td><strong>Saldo Akhir</strong></td><td>—</td><td>—</td><td><strong>{statement.hasOpening ? money(statement.endBalance) : "Belum final"}</strong></td>
                </tr>
              </tbody>
            </table>
            {statement.rows.length === 0 && <p className={styles.empty}>Tidak ada transaksi pada periode ini.</p>}
          </div>
          <p className={styles.statementFoot}>Saldo berjalan dihitung dari saldo awal ditambah uang masuk dan dikurangi uang keluar. Waktu transaksi ditampilkan dalam WIB.</p>
        </section>
      )}
    </main>
  );
}
