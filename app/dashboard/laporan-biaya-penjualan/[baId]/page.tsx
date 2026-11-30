import Link from "next/link";
import { notFound } from "next/navigation";
import { guardPage, requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import styles from "../report.module.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const money = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const dateLabel = (value: string | null) => value ? new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeZone: "Asia/Jakarta" }).format(new Date(value + (value.length === 10 ? "T00:00:00" : ""))) : "—";

export default async function SalesExpenseBADetailPage({ params }: { params: Promise<{ baId: string }> }) {
  const { baId } = await params;
  const actor = await guardPage(() => requireAnyRole(["Cashier", "Finance", "Management"]));
  const db = createAdminClient();
  const broadAccess = actor.tenantRole === "superadmin" || actor.roles.some(role => role === "Finance" || role === "Management");
  const [{ data: order, error: orderError }, { data: projects }, { data: customers }, { data: scope }] = await Promise.all([
    db.from("sales_orders").select("id,code,customer_id,project_id,ba_number,ba_date,received_weight_kg,final_amount,status").eq("tenant_id", actor.tenantId).eq("id", baId).eq("status", "Selesai").maybeSingle(),
    db.from("projects").select("id,code,name").eq("tenant_id", actor.tenantId),
    db.from("customers").select("id,name").eq("tenant_id", actor.tenantId),
    broadAccess ? Promise.resolve({ data: null, error: null }) : db.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id", actor.tenantId).eq("user_id", actor.userId).eq("dimension", "project").maybeSingle(),
  ]);
  if (orderError) throw new Error("Data BA gagal dimuat.");
  if (!order) notFound();
  const allowed = broadAccess || scope?.scope_mode === "all" || (scope?.scope_mode === "selected" && (scope.resource_ids ?? []).includes(order.project_id));
  if (!allowed) notFound();
  const project = (projects ?? []).find(row => row.id === order.project_id);
  const customer = (customers ?? []).find(row => row.id === order.customer_id);
  const [{ data: items, error: itemError }, { data: apDocs, error: apError }, { data: settlements, error: settlementError }] = await Promise.all([
    db.from("sales_order_expense_items").select("id,master_code_snapshot,master_name_snapshot,expense_type,final_amount,recipient_name_snapshot,status").eq("tenant_id", actor.tenantId).eq("sales_order_id", baId).eq("expense_type", "company_payable"),
    db.from("expenses").select("id,code,expense_date,recipient_name,description,amount,status,paid_amount,paid_at,paid_method").eq("tenant_id", actor.tenantId).eq("ap_version", 2).eq("sales_order_id", baId).order("expense_date", { ascending: false }),
    db.from("sales_order_settlements").select("id,amount,received_at,payment_method").eq("tenant_id", actor.tenantId).eq("sales_order_id", baId).order("received_at", { ascending: false }),
  ]);
  if (itemError || apError || settlementError) throw new Error("Rincian biaya atau pembayaran BA gagal dimuat.");
  const itemIds = (items ?? []).map(row => row.id);
  const [{ data: vouchers, error: voucherError }, { data: apLines, error: apLineError }, { data: apPayments, error: apPaymentError }, { data: categories, error: categoryError }] = await Promise.all([
    itemIds.length ? db.from("expenses").select("id,code,status,amount,paid_amount,paid_at,paid_method,sales_order_expense_item_id").eq("tenant_id", actor.tenantId).eq("ap_version", 1).in("sales_order_expense_item_id", itemIds) : Promise.resolve({ data: [], error: null }),
    (apDocs ?? []).length ? db.from("expense_items").select("id,expense_id,description,amount,expense_category_id").eq("tenant_id", actor.tenantId).in("expense_id", (apDocs ?? []).map(row => row.id)) : Promise.resolve({ data: [], error: null }),
    (apDocs ?? []).length ? db.from("expense_payments").select("id,expense_id,payment_date,amount,payment_method,status").eq("tenant_id", actor.tenantId).in("expense_id", (apDocs ?? []).map(row => row.id)).eq("status", "Posted") : Promise.resolve({ data: [], error: null }),
    db.from("expense_categories").select("id,name").eq("tenant_id", actor.tenantId),
  ]);
  if (voucherError || apLineError || apPaymentError || categoryError) throw new Error("Rincian transaksi biaya gagal dimuat.");
  const voucherByItem = new Map((vouchers ?? []).map(row => [row.sales_order_expense_item_id, row]));
  const categoryById = new Map((categories ?? []).map(row => [row.id, row.name]));
  const paymentByAp = new Map<string, typeof apPayments>();
  for (const payment of apPayments ?? []) paymentByAp.set(payment.expense_id, [...(paymentByAp.get(payment.expense_id) ?? []), payment]);
  const legacyRows = (items ?? []).filter(item => item.status !== "Dibatalkan" && voucherByItem.get(item.id)?.status !== "Dibatalkan").map(item => {
    const voucher = voucherByItem.get(item.id);
    const amount = Number(voucher?.amount ?? item.final_amount);
    const paid = voucher?.status === "Dibayar" ? Number(voucher.paid_amount ?? voucher.amount) : Number(voucher?.paid_amount ?? 0);
    return { key: item.id, source: "Komponen BA", category: item.master_code_snapshot, name: item.master_name_snapshot, reference: voucher?.code ?? "Belum ada voucher", recipient: item.recipient_name_snapshot ?? "—", amount, paid: Math.min(amount, paid), status: voucher?.status ?? "Belum ada voucher", paidAt: voucher?.paid_at ?? null };
  });
  const apRows = (apDocs ?? []).filter(doc => doc.status !== "Dibatalkan").map(doc => {
    const payments = paymentByAp.get(doc.id) ?? [];
    const posted = payments.reduce((sum, payment) => sum + Number(payment.amount), 0);
    const paid = Math.min(Number(doc.amount), Math.max(posted, doc.status === "Dibayar" ? Number(doc.paid_amount ?? doc.amount) : 0));
    const lines = (apLines ?? []).filter(line => line.expense_id === doc.id);
    const categoryNames = [...new Set(lines.map(line => categoryById.get(line.expense_category_id) ?? "Kategori lain"))];
    return { key: doc.id, source: "AP Manual", category: categoryNames.join(", ") || "Kategori lain", name: lines.map(line => line.description).filter(Boolean).join(", ") || doc.description || "Pengeluaran", reference: doc.code, recipient: doc.recipient_name ?? "—", amount: Number(doc.amount), paid, status: paid >= Number(doc.amount) ? "Dibayar" : paid > 0 ? "Partial" : doc.status, paidAt: doc.paid_at ?? payments[0]?.payment_date ?? null };
  });
  const rows = [...legacyRows, ...apRows].sort((a, b) => a.category.localeCompare(b.category, "id"));
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  const paid = rows.reduce((sum, row) => sum + row.paid, 0);
  const settlementsTotal = (settlements ?? []).reduce((sum, row) => sum + Number(row.amount), 0);
  const latestSettlement = (settlements ?? [])[0];
  const baPaymentStatus = settlementsTotal >= Number(order.final_amount ?? 0) && Number(order.final_amount ?? 0) > 0 ? "Lunas" : settlementsTotal > 0 ? "Dibayar Sebagian" : "Belum Dibayar";

  return <main className={styles.page}>
    <header className={styles.header}>
      <p className={styles.eyebrow}>LAPORAN BIAYA PENJUALAN · DETAIL BA</p>
      <h1>{order.code}</h1>
      <p>Perincian biaya yang secara eksplisit terhubung dengan BA ini.</p>
      <p style={{ marginTop: 12 }}><Link href="/dashboard/laporan-biaya-penjualan">← Kembali ke daftar BA</Link></p>
    </header>
    <section className={styles.metrics}>
      <article><span>Nilai BA</span><b>{money(Number(order.final_amount ?? 0))}</b></article>
      <article><span>Total biaya terkait BA</span><b>{money(total)}</b></article>
      <article><span>Outstanding biaya</span><b>{money(Math.max(0, total - paid))}</b></article>
    </section>
    <section className={styles.panel}>
      <h2>Informasi BA</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 14, marginTop: 14 }}>
        <div><p className={styles.muted}>BA ID</p><b>{order.code}</b></div>
        <div><p className={styles.muted}>Nomor BA</p><b>{order.ba_number || "—"}</b></div>
        <div><p className={styles.muted}>Tanggal BA</p><b>{dateLabel(order.ba_date)}</b></div>
        <div><p className={styles.muted}>Customer</p><b>{customer?.name ?? "Pembeli"}</b></div>
        <div><p className={styles.muted}>Project</p><b>{project ? project.code + " · " + project.name : "—"}</b></div>
        <div><p className={styles.muted}>Berat diterima</p><b>{Number(order.received_weight_kg ?? 0).toLocaleString("id-ID")} kg</b></div>
      </div>
    </section>
    <section className={styles.panel}>
      <h2>Status Pembayaran BA</h2>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 24, marginTop: 12 }}>
        <div><p className={styles.muted}>Status pembayaran</p><b>{baPaymentStatus}</b></div>
        <div><p className={styles.muted}>Total penerimaan tercatat</p><b>{money(settlementsTotal)}</b></div>
        <div><p className={styles.muted}>Pembayaran terakhir</p><b>{latestSettlement ? dateLabel(latestSettlement.received_at) : "Belum ada pembayaran"}</b></div>
        <div><p className={styles.muted}>Metode terakhir</p><b>{latestSettlement?.payment_method ?? "—"}</b></div>
      </div>
    </section>
    <section className={styles.panel}>
      <h2>Perincian Biaya Terkait BA</h2>
      <p className={styles.muted}>Hanya transaksi yang memilih BA {order.code} yang ditampilkan. AP tanpa referensi BA tidak dibebankan ke margin ini.</p>
      {!rows.length ? <div className={styles.empty}>Belum ada biaya yang terhubung dengan BA ini.</div> : <div className={styles.tableWrap}><table><thead><tr><th>Sumber</th><th>Kategori</th><th>Rincian</th><th>Penerima</th><th>Referensi</th><th>Nominal</th><th>Paid</th><th>Status</th><th>Tanggal bayar</th></tr></thead><tbody>{rows.map(row => <tr key={row.key}><td>{row.source}</td><td>{row.category}</td><td>{row.name}</td><td>{row.recipient}</td><td>{row.reference}</td><td>{money(row.amount)}</td><td>{money(row.paid)}</td><td>{row.status}</td><td>{dateLabel(row.paidAt)}</td></tr>)}</tbody><tfoot><tr><th colSpan={5}>Total biaya BA</th><th>{money(total)}</th><th>{money(paid)}</th><th colSpan={2}>Outstanding {money(Math.max(0, total - paid))}</th></tr></tfoot></table></div>}
    </section>
  </main>;
}
