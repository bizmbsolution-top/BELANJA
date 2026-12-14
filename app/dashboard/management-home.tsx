import Link from "next/link";
import type { AccessContext } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import styles from "./management-home.module.css";

const ZERO_ID = "00000000-0000-0000-0000-000000000000";

export default async function ManagementHome({ access, companyName }: { access: AccessContext; companyName: string }) {
  if (!access.tenantId) throw new Error("Tenant pengguna tidak ditemukan.");
  const admin = createAdminClient();
  const { data: scope, error: scopeError } = await admin
    .from("tenant_user_work_scopes")
    .select("scope_mode,resource_ids")
    .eq("tenant_id", access.tenantId)
    .eq("user_id", access.userId)
    .eq("dimension", "project")
    .maybeSingle();
  if (scopeError) throw new Error("Scope Project tidak dapat diverifikasi.");
  if (!scope) return <main className={styles.page}><h1>Beranda Management</h1><p>Scope Project belum diatur. Hubungi Superadmin.</p></main>;

  const { data: projects, error: projectsError } = await admin
    .from("projects").select("id").eq("tenant_id", access.tenantId);
  if (projectsError) throw new Error("Daftar Project gagal dimuat.");
  const allowed = scope.scope_mode === "all"
    ? (projects ?? []).map((project) => project.id)
    : (projects ?? []).filter((project) => (scope.resource_ids ?? []).includes(project.id)).map((project) => project.id);
  const projectIds = allowed.length ? allowed : [ZERO_ID];

  const { data: permissionRows, error: permissionError } = access.tenantRole === "superadmin"
    ? { data: [{ permission_key: "cashier_funds.view", effect: "allow" }, { permission_key: "expenses.view", effect: "allow" }], error: null }
    : await admin.from("tenant_user_permission_overrides").select("permission_key,effect").eq("tenant_id", access.tenantId).eq("user_id", access.userId).in("permission_key", ["cashier_funds.view", "expenses.view"]);
  if (permissionError) throw new Error("Izin menu Management gagal diverifikasi.");
  const permissions = new Map((permissionRows ?? []).map((row) => [row.permission_key, row.effect]));
  const canViewFunds = permissions.get("cashier_funds.view") === "allow";
  const canViewExpenses = permissions.get("expenses.view") === "allow";

  const [funds, purchases, sales, expenses, notifications] = await Promise.all([
    canViewFunds ? admin.from("fund_requests").select("id", { count: "exact", head: true }).eq("tenant_id", access.tenantId).in("project_id", projectIds).eq("status", "Menunggu Eksekusi") : Promise.resolve({ count: 0, error: null }),
    admin.from("purchase_requests").select("id", { count: "exact", head: true }).eq("tenant_id", access.tenantId).in("project_id", projectIds).eq("status", "Menunggu Barang"),
    admin.from("sales_orders").select("id", { count: "exact", head: true }).eq("tenant_id", access.tenantId).in("project_id", projectIds).in("status", ["Draft", "Dikirim"]),
    canViewExpenses ? admin.from("expenses").select("id", { count: "exact", head: true }).eq("tenant_id", access.tenantId).in("project_id", projectIds).in("status", ["Draft", "Menunggu Pembayaran", "Partial"]) : Promise.resolve({ count: 0, error: null }),
    admin.from("notifications").select("id,title,body,target_path,created_at,read_at").eq("tenant_id", access.tenantId).eq("recipient_user_id", access.userId).order("created_at", { ascending: false }).limit(8),
  ]);
  if ([funds.error, purchases.error, sales.error, expenses.error, notifications.error].some(Boolean)) {
    throw new Error("Aktivitas Management gagal dimuat. Tidak ada angka parsial yang ditampilkan.");
  }

  const cards = [
    ...(canViewFunds ? [{ title: "Menunggu Eksekusi Dana", count: funds.count ?? 0, note: "Permintaan dana menunggu tindak lanjut", href: "/dashboard/permintaan-penggunaan-dana", tone: "#2563eb" }] : []),
    { title: "Menunggu Barang", count: purchases.count ?? 0, note: "Pembelian yang belum selesai diterima", href: "/dashboard/pembelian", tone: "#0891b2" },
    { title: "Penjualan Berjalan", count: sales.count ?? 0, note: "Draft atau pengiriman belum selesai", href: "/dashboard/penjualan", tone: "#16a34a" },
    ...(canViewExpenses ? [{ title: "Expenses Perlu Tindakan", count: expenses.count ?? 0, note: "Draft, menunggu pembayaran, atau parsial", href: "/dashboard/pengeluaran", tone: "#d97706" }] : []),
  ];

  const dateLabel = new Intl.DateTimeFormat("id-ID", { dateStyle: "full", timeZone: "Asia/Jakarta" }).format(new Date());
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <p className={styles.eyebrow}>{companyName} · MANAGEMENT</p>
        <h1>Pusat Aktivitas Bisnis</h1>
        <p>{dateLabel} · Pantau pekerjaan yang masih berjalan dan membutuhkan tindak lanjut.</p>
      </header>
      <section className={styles.grid} aria-label="Status aktivitas">
        {cards.map((card) => (
          <Link key={card.title} href={card.href} className={styles.card}>
            <span className={styles.cardTitle}>{card.title}</span>
            <strong className={styles.cardCount} style={{ color: card.tone }}>{card.count}</strong>
            <span className={styles.cardNote}>{card.note} · Buka daftar →</span>
          </Link>
        ))}
      </section>
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2>Aktivitas dan Notifikasi Terbaru</h2>
          <p>Pembaruan yang dikirim ke akun Management Anda.</p>
        </div>
        {(notifications.data ?? []).length ? (notifications.data ?? []).map((item) => (
          <Link key={item.id} href={item.target_path ?? "/dashboard"} className={styles.notification}>
            <strong>{item.title}</strong>
            {item.body && <span>{item.body}</span>}
            <time>{new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.created_at))}</time>
          </Link>
        )) : <p className={styles.empty}>Belum ada notifikasi aktivitas terbaru.</p>}
      </section>
    </main>
  );
}
