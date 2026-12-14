import Link from "next/link";
import type { AccessContext } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";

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
  if (!scope) return <main style={{ padding: "28px 20px", maxWidth: 1100, margin: "0 auto" }}><h1>Beranda Management</h1><p>Scope Project belum diatur. Hubungi Superadmin.</p></main>;

  const { data: projects, error: projectsError } = await admin
    .from("projects").select("id").eq("tenant_id", access.tenantId);
  if (projectsError) throw new Error("Daftar Project gagal dimuat.");
  const allowed = scope.scope_mode === "all"
    ? (projects ?? []).map((project) => project.id)
    : (projects ?? []).filter((project) => (scope.resource_ids ?? []).includes(project.id)).map((project) => project.id);
  const projectIds = allowed.length ? allowed : [ZERO_ID];

  const [funds, purchases, sales, expenses, notifications] = await Promise.all([
    admin.from("fund_requests").select("id", { count: "exact", head: true }).eq("tenant_id", access.tenantId).in("project_id", projectIds).eq("status", "Menunggu Eksekusi"),
    admin.from("purchase_requests").select("id", { count: "exact", head: true }).eq("tenant_id", access.tenantId).in("project_id", projectIds).eq("status", "Menunggu Barang"),
    admin.from("sales_orders").select("id", { count: "exact", head: true }).eq("tenant_id", access.tenantId).in("project_id", projectIds).in("status", ["Draft", "Dikirim"]),
    admin.from("expenses").select("id", { count: "exact", head: true }).eq("tenant_id", access.tenantId).in("project_id", projectIds).in("status", ["Draft", "Menunggu Pembayaran", "Partial"]),
    admin.from("notifications").select("id,title,body,target_path,created_at,read_at").eq("tenant_id", access.tenantId).eq("recipient_user_id", access.userId).order("created_at", { ascending: false }).limit(8),
  ]);
  if ([funds.error, purchases.error, sales.error, expenses.error, notifications.error].some(Boolean)) {
    throw new Error("Aktivitas Management gagal dimuat. Tidak ada angka parsial yang ditampilkan.");
  }

  const cards = [
    { title: "Menunggu Eksekusi Dana", count: funds.count ?? 0, note: "Permintaan dana menunggu tindak lanjut", href: "/dashboard/permintaan-penggunaan-dana", tone: "#2563eb" },
    { title: "Menunggu Barang", count: purchases.count ?? 0, note: "Pembelian yang belum selesai diterima", href: "/dashboard/pembelian", tone: "#0891b2" },
    { title: "Penjualan Berjalan", count: sales.count ?? 0, note: "Draft atau pengiriman belum selesai", href: "/dashboard/penjualan", tone: "#16a34a" },
    { title: "Expenses Perlu Tindakan", count: expenses.count ?? 0, note: "Draft, menunggu pembayaran, atau parsial", href: "/dashboard/pengeluaran", tone: "#d97706" },
  ];

  const dateLabel = new Intl.DateTimeFormat("id-ID", { dateStyle: "full", timeZone: "Asia/Jakarta" }).format(new Date());
  return (
    <main style={{ maxWidth: 1180, margin: "0 auto", padding: "26px 22px 40px", color: "var(--foreground, inherit)" }}>
      <header style={{ marginBottom: 22 }}>
        <p style={{ margin: 0, fontSize: 11, fontWeight: 800, letterSpacing: ".12em", opacity: .65 }}>{companyName} · MANAGEMENT</p>
        <h1 style={{ margin: "7px 0 4px", fontSize: "clamp(23px,3vw,30px)" }}>Pusat Aktivitas Bisnis</h1>
        <p style={{ margin: 0, opacity: .7, fontSize: 13 }}>{dateLabel} · Pantau pekerjaan yang masih berjalan dan membutuhkan tindak lanjut.</p>
      </header>
      <section aria-label="Status aktivitas" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(210px,1fr))", gap: 13 }}>
        {cards.map((card) => (
          <Link key={card.title} href={card.href} style={{ display: "grid", gap: 9, padding: 18, minHeight: 132, border: "1px solid var(--border, #dbe3ee)", borderRadius: 14, background: "var(--card, #fff)", color: "inherit", textDecoration: "none", boxShadow: "0 5px 18px rgba(15,23,42,.045)" }}>
            <span style={{ fontSize: 12, fontWeight: 750, opacity: .8 }}>{card.title}</span>
            <strong style={{ fontSize: 31, lineHeight: 1.1, color: card.tone, fontVariantNumeric: "tabular-nums" }}>{card.count}</strong>
            <span style={{ fontSize: 11, opacity: .68 }}>{card.note} · Buka daftar →</span>
          </Link>
        ))}
      </section>
      <section style={{ marginTop: 24, border: "1px solid var(--border, #dbe3ee)", borderRadius: 14, background: "var(--card, #fff)", overflow: "hidden" }}>
        <div style={{ padding: "16px 18px", borderBottom: "1px solid var(--border, #dbe3ee)" }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>Aktivitas dan Notifikasi Terbaru</h2>
          <p style={{ margin: "4px 0 0", fontSize: 11, opacity: .65 }}>Pembaruan yang dikirim ke akun Management Anda.</p>
        </div>
        {(notifications.data ?? []).length ? (notifications.data ?? []).map((item) => (
          <Link key={item.id} href={item.target_path ?? "/dashboard"} style={{ display: "grid", gap: 4, padding: "13px 18px", borderBottom: "1px solid var(--border, #dbe3ee)", color: "inherit", textDecoration: "none" }}>
            <strong style={{ fontSize: 12 }}>{item.title}</strong>
            {item.body && <span style={{ fontSize: 11, opacity: .72 }}>{item.body}</span>}
            <time style={{ fontSize: 10, opacity: .55 }}>{new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.created_at))}</time>
          </Link>
        )) : <p style={{ margin: 0, padding: 18, fontSize: 12, opacity: .65 }}>Belum ada notifikasi aktivitas terbaru.</p>}
      </section>
    </main>
  );
}
