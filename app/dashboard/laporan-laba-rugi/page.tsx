import { requireAnyRole } from "@/lib/auth/authorization";
import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";
import styles from "./report.module.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const money = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const monthKey = (value: string) => value.slice(0, 7);
const monthLabel = (value: string) => new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "Asia/Jakarta" }).format(new Date(value + "-01T00:00:00"));

type MonthRow = { month: string; revenue: number; cogs: number; direct: number; operating: number; pph: number; baCount: number };

export default async function ProfitLossPage() {
  const actor = await requireAnyRole(["Finance", "Management"]);
  const db = createAdminClient();
  const [
    { data: orders, error: orderError },
    { data: apDocs, error: apError },
    { data: legacyItems, error: legacyError },
  ] = await Promise.all([
    db.from("sales_orders").select("id,code,project_id,ba_date,ba_number,final_amount,pph_amount").eq("tenant_id", actor.tenantId).eq("status", "Selesai").not("ba_number", "is", null).not("ba_date", "is", null).order("ba_date", { ascending: false }).limit(2000),
    db.from("expenses").select("id,code,expense_date,project_id,sales_order_id,amount,status,ap_version").eq("tenant_id", actor.tenantId).eq("ap_version", 2).not("status", "in", '("Draft","Dibatalkan")').order("expense_date", { ascending: false }).limit(5000),
    db.from("sales_order_expense_items").select("id,sales_order_id,expense_type,final_amount,status").eq("tenant_id", actor.tenantId).eq("expense_type", "company_payable").limit(10000),
  ]);
  if (orderError || apError || legacyError) throw new Error("Data Laba Rugi belum dapat dimuat. Periksa struktur dan akses data laporan.");

  const orderRows = orders ?? [];
  const orderIds = orderRows.map(row => row.id);
  const itemIds = (legacyItems ?? []).map(row => row.id);
  const [
    { data: allocations, error: allocationError },
    { data: legacyExpenses, error: legacyExpenseError },
  ] = await Promise.all([
    orderIds.length
      ? db.from("sales_order_lot_allocations").select("sales_order_id,allocated_purchase_cost").eq("tenant_id", actor.tenantId).in("sales_order_id", orderIds)
      : Promise.resolve({ data: [], error: null }),
    itemIds.length
      ? db.from("expenses").select("id,sales_order_expense_item_id,amount,status,ap_version").eq("tenant_id", actor.tenantId).eq("ap_version", 1).in("sales_order_expense_item_id", itemIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (allocationError || legacyExpenseError) throw new Error("Rincian HPP atau biaya BA gagal dimuat.");

  const visibleOrderIds = new Set(orderIds);
  const cogsByOrder = new Map<string, number>();
  for (const row of allocations ?? []) cogsByOrder.set(row.sales_order_id, (cogsByOrder.get(row.sales_order_id) ?? 0) + Number(row.allocated_purchase_cost ?? 0));

  const expenseByItem = new Map((legacyExpenses ?? []).map(row => [row.sales_order_expense_item_id, row]));
  const legacyByOrder = new Map<string, number>();
  for (const item of legacyItems ?? []) {
    if (!visibleOrderIds.has(item.sales_order_id) || item.status === "Dibatalkan") continue;
    const voucher = expenseByItem.get(item.id);
    if (voucher?.status === "Dibatalkan") continue;
    const amount = Number(voucher?.amount ?? item.final_amount ?? 0);
    legacyByOrder.set(item.sales_order_id, (legacyByOrder.get(item.sales_order_id) ?? 0) + amount);
  }

  const monthly = new Map<string, MonthRow>();
  const ensure = (key: string) => {
    const current = monthly.get(key) ?? { month: key, revenue: 0, cogs: 0, direct: 0, operating: 0, pph: 0, baCount: 0 };
    monthly.set(key, current);
    return current;
  };

  for (const order of orderRows) {
    const key = monthKey(order.ba_date);
    const row = ensure(key);
    row.revenue += Number(order.final_amount ?? 0);
    row.pph += Number(order.pph_amount ?? 0);
    row.cogs += cogsByOrder.get(order.id) ?? 0;
    row.direct += legacyByOrder.get(order.id) ?? 0;
    row.baCount += 1;
  }
  for (const doc of apDocs ?? []) {
    const key = monthKey(doc.expense_date);
    const row = ensure(key);
    if (doc.sales_order_id) row.direct += Number(doc.amount ?? 0);
    else row.operating += Number(doc.amount ?? 0);
  }

  const rows = [...monthly.values()].sort((a, b) => b.month.localeCompare(a.month));
  const totals = rows.reduce((sum, row) => ({
    revenue: sum.revenue + row.revenue,
    cogs: sum.cogs + row.cogs,
    direct: sum.direct + row.direct,
    operating: sum.operating + row.operating,
    pph: sum.pph + row.pph,
    baCount: sum.baCount + row.baCount,
  }), { revenue: 0, cogs: 0, direct: 0, operating: 0, pph: 0, baCount: 0 });
  const grossProfit = totals.revenue - totals.cogs;
  const operatingProfit = grossProfit - totals.direct - totals.operating;

  return <main className={styles.page}>
    <Link href="/dashboard/laporan" className={styles.backLink}>← Kembali ke Pusat Laporan</Link>
    <header className={styles.header}>
      <div><p className={styles.eyebrow}>LAPORAN MANAJEMEN</p><h1>Laba Rugi</h1>
      <p>Ringkasan profitabilitas berdasarkan BA final, HPP lot terjual, dan biaya perusahaan.</p></div>
      <span className={styles.period}>{totals.baCount} BA final · {rows.length} periode bulanan</span>
    </header>

    <section className={styles.metrics}>
      <article><span>Pendapatan Penjualan</span><b>{money(totals.revenue)}</b><small>Nilai bruto seluruh BA final</small></article>
      <article><span>HPP Barang Terjual</span><b>{money(totals.cogs)}</b><small>Dari biaya lot yang dialokasikan ke penjualan</small></article>
      <article className={grossProfit >= 0 ? styles.profit : styles.loss}><span>Laba Kotor</span><b>{money(grossProfit)}</b><small>Pendapatan − HPP</small></article>
      <article className={operatingProfit >= 0 ? styles.profit : styles.loss}><span>Laba Operasional</span><b>{money(operatingProfit)}</b><small>Laba kotor − biaya langsung − biaya operasional</small></article>
    </section>

    <section className={styles.note}>
      <b>Catatan dasar laporan</b>
      <p>Pendapatan diakui berdasarkan tanggal BA final, bukan tanggal uang diterima. HPP menggunakan snapshot biaya perolehan lot yang dialokasikan pada transaksi penjualan. Biaya BA lama dan AP yang terkait BA dimasukkan sebagai biaya langsung; AP tanpa referensi BA dimasukkan sebagai biaya operasional berdasarkan tanggal biaya.</p>
      <p>PPh pembeli sebesar {money(totals.pph)} ditampilkan sebagai informasi pemotongan pajak/piutang dan tidak mengurangi pendapatan pada laporan ini. Penerimaan piutang dan pembayaran biaya tidak dipakai sebagai pengganti pengakuan pendapatan/biaya. Draft dan AP dibatalkan dikecualikan.</p>
    </section>

    <section className={styles.tableCard}>
      <div className={styles.tableHeading}><div><h2>Rincian Laba Rugi per Bulan</h2><p>Pendapatan dan HPP mengikuti bulan tanggal BA; biaya AP mengikuti tanggal biaya.</p></div></div>
      {!rows.length ? <div className={styles.empty}>Belum ada BA final atau biaya AP pada tenant ini.</div> : <div className={styles.tableScroll}><table>
        <thead><tr><th>Periode</th><th>Jumlah BA</th><th>Pendapatan</th><th>HPP</th><th>Laba Kotor</th><th>Biaya Langsung</th><th>Biaya Operasional</th><th>Laba Operasional</th></tr></thead>
        <tbody>{rows.map(row => {
          const gross = row.revenue - row.cogs;
          const operating = gross - row.direct - row.operating;
          return <tr key={row.month}><td><b>{monthLabel(row.month)}</b></td><td>{row.baCount}</td><td>{money(row.revenue)}</td><td>{money(row.cogs)}</td><td className={gross >= 0 ? styles.positive : styles.negative}>{money(gross)}</td><td>{money(row.direct)}</td><td>{money(row.operating)}</td><td className={operating >= 0 ? styles.positive : styles.negative}><b>{money(operating)}</b></td></tr>;
        })}</tbody>
        <tfoot><tr><th>Total</th><th>{totals.baCount}</th><th>{money(totals.revenue)}</th><th>{money(totals.cogs)}</th><th>{money(grossProfit)}</th><th>{money(totals.direct)}</th><th>{money(totals.operating)}</th><th>{money(operatingProfit)}</th></tr></tfoot>
      </table></div>}
    </section>
    <p className={styles.foot}>Laporan manajemen operasional, bukan laporan keuangan akuntansi formal. Data legacy settlement tidak diubah atau dikonversi menjadi penerimaan AR.</p>
  </main>;
}
