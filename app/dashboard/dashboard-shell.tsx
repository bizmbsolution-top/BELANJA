"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { signOut, switchTenant, switchRole } from "@/app/login/actions";
import styles from "./dashboard-shell.module.css";
import NotificationPushControl from "@/components/notification-push-control";

type Props = {
  children: React.ReactNode;
  email: string;
  displayName: string;
  roles: string[];
  isSuperadmin: boolean;
  activeTenantId: string;
  availableTenants: { id: string; name: string }[];
  availableRoles: string[];
  activeRole: string | null;
  companyName: string;
  companyLogoUrl: string | null;
  canViewAp: boolean;
  canViewCashBank: boolean;
  canViewCashierFunds: boolean;
  canViewExpenses: boolean;
};

type NotificationItem = {
  id: string;
  title: string;
  body: string;
  target_path: string | null;
  event_key?: string;
  entity_type?: string | null;
  entity_id?: string | null;
  created_at: string;
  read_at: string | null;
};

type MenuItem = {
  label: string;
  href?: string;
  roles?: string[];
  requiresApView?: boolean;
  requiresPermission?: "cash_bank.view" | "cashier_funds.view" | "expenses.view";
};

type MenuGroup = {
  title: string;
  items: MenuItem[];
  superadminOnly?: boolean;
};

const groups: MenuGroup[] = [
  {
    title: "UTAMA",
    items: [
      { label: "Dashboard", href: "/dashboard" },
      { label: "Aktivitas Saya", href: "/dashboard/aktivitas-saya" },
    ],
  },
  {
    title: "KEGIATAN",
    items: [
      { label: "Penjualan / Sales", href: "/dashboard/penjualan", roles: ["Sales", "Warehouse", "Management"] },
      { label: "Pembelian / Purchase", href: "/dashboard/pembelian", roles: ["Procurement", "Cashier", "Finance", "Management"] },
      { label: "Return Pembelian", href: "/dashboard/retur-pembelian", roles: ["Procurement"] },
      { label: "Persediaan / Stock", href: "/dashboard/persediaan", roles: ["Warehouse", "Management", "Finance", "Cashier", "Sales", "Procurement"] },
    ],
  },
  {
    title: "KEUANGAN",
    items: [
      { label: "Kas & Bank", href: "/dashboard/kas-pembayaran", roles: ["Cashier", "Finance", "Management"], requiresPermission: "cash_bank.view" },
      { label: "Dana Kasir", href: "/dashboard/permintaan-penggunaan-dana", roles: ["Cashier", "Finance", "Management"], requiresPermission: "cashier_funds.view" },
      { label: "Penerimaan Piutang", href: "/dashboard/penerimaan-penjualan", roles: ["Finance"] },

      { label: "Pengeluaran / Expenses", href: "/dashboard/pengeluaran", roles: ["Procurement", "Sales", "Cashier", "Finance", "Warehouse", "Management"], requiresPermission: "expenses.view" },
    ],
  },
  {
    title: "LAPORAN",
    items: [
      { label: "Pusat Laporan", href: "/dashboard/laporan", roles: ["Cashier", "Finance", "Management"] },
    ],
  },
  {
    title: "MASTER DATA",
    items: [
      { label: "Supplier", href: "/dashboard/supplier", roles: ["Procurement", "Finance", "Management"] },
      { label: "Pelanggan", href: "/dashboard/pelanggan", roles: ["Sales", "Management"] },
      { label: "Kategori Pembelian", href: "/dashboard/kategori", roles: ["Procurement", "Finance", "Management"] },
      { label: "Gudang / Warehouse", href: "/dashboard/gudang", roles: ["Procurement", "Warehouse", "Finance", "Management"] },
      { label: "Kategori Pengeluaran", href: "/dashboard/kategori-expenses", roles: ["Cashier", "Finance", "Management"] },
      { label: "UOM / Satuan", href: "/dashboard/uom", roles: ["Procurement", "Warehouse", "Finance", "Management"] },
    ],
  },
  {
    title: "ADMINISTRASI",
    superadminOnly: true,
    items: [
      { label: "Pengguna & Akses", href: "/dashboard/pengguna" },
      { label: "Riwayat Aktivitas", href: "/dashboard/riwayat-aktivitas" },
      { label: "Profil Perusahaan", href: "/dashboard/profil-perusahaan" },
      { label: "Master Project", href: "/dashboard/project" },
      { label: "Master Potongan Invoice", href: "/dashboard/potongan-invoice" },
    ],
  },
];

function Brand({ companyName, companyLogoUrl }: { companyName: string; companyLogoUrl: string | null }) {
  return (
    <div className={styles.companyBrand}>
      <span className={styles.companyLogo}>
        {companyLogoUrl ? <img src={companyLogoUrl} alt={`Logo ${companyName}`} /> : <span>{companyName.slice(0, 1).toUpperCase()}</span>}
      </span>
      <span className={styles.companyIdentity}>
        <strong>{companyName}</strong>
      </span>
    </div>
  );
}

export default function DashboardShell({ children, email, displayName, roles, isSuperadmin, activeTenantId, availableTenants, availableRoles, activeRole, companyName, companyLogoUrl, canViewAp, canViewCashBank, canViewCashierFunds, canViewExpenses }: Props) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileSection, setMobileSection] = useState<"kegiatan" | "keuangan" | "lainnya" | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [profileOpen, setProfileOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const notificationWrapRef = useRef<HTMLDivElement>(null);
  const profileWrapRef = useRef<HTMLDivElement>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [notificationsError, setNotificationsError] = useState("");
  const [pushTestLoading, setPushTestLoading] = useState(false);
  const [pushTestMessage, setPushTestMessage] = useState("");

  useEffect(() => {
    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (notificationsOpen && !notificationWrapRef.current?.contains(target)) {
        setNotificationsOpen(false);
      }
      if (profileOpen && !profileWrapRef.current?.contains(target)) {
        setProfileOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setNotificationsOpen(false);
        setProfileOpen(false);
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [notificationsOpen, profileOpen]);

  useEffect(() => {
    const savedTheme = window.localStorage.getItem("belanja-theme");
    if (savedTheme === "dark" || savedTheme === "light") setTheme(savedTheme);
  }, []);

  useEffect(() => {
    let active = true;
    setNotificationsLoading(true);
    fetch("/api/notifications?limit=30", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Notifikasi gagal dimuat.");
        return response.json();
      })
      .then((data: { notifications?: NotificationItem[]; unreadCount?: number }) => {
        if (!active) return;
        setNotifications(Array.isArray(data.notifications) ? data.notifications : []);
        setUnreadCount(Number.isFinite(data.unreadCount) ? Math.max(0, Number(data.unreadCount)) : 0);
        setNotificationsError("");
      })
      .catch(() => {
        if (active) setNotificationsError("Notifikasi belum dapat dimuat.");
      })
      .finally(() => {
        if (active) setNotificationsLoading(false);
      });
    return () => { active = false; };
  }, [notificationsOpen]);

  async function sendPushTest() {
    setPushTestLoading(true);
    setPushTestMessage("");
    try {
      const response = await fetch("/api/notifications/test", { method: "POST" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Notifikasi uji gagal dikirim.");
      setPushTestMessage("Notifikasi uji berhasil dipicu. Periksa banner dan bunyi pada perangkat ini.");
    } catch (error) {
      setPushTestMessage(error instanceof Error ? error.message : "Notifikasi uji gagal dikirim.");
    } finally {
      setPushTestLoading(false);
    }
  }

  async function markOneRead(id: string) {
    const response = await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "read", notificationId: id }),
    });
    if (!response.ok) throw new Error("Status notifikasi gagal diperbarui.");
    setNotifications((current) => current.map((item) =>
      item.id === id && !item.read_at ? { ...item, read_at: new Date().toISOString() } : item
    ));
    setUnreadCount((current) => Math.max(0, current - 1));
  }

  async function markAllRead() {
    const response = await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "read_all" }),
    });
    if (!response.ok) throw new Error("Notifikasi gagal ditandai sudah dibaca.");
    setNotifications((current) => current.map((item) => ({ ...item, read_at: item.read_at ?? new Date().toISOString() })));
    setUnreadCount(0);
  }

  function notificationDate(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("id-ID", {
      day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
    }).format(date);
  }

  function toggleTheme() {
    const nextTheme = theme === "light" ? "dark" : "light";
    setTheme(nextTheme);
    window.localStorage.setItem("belanja-theme", nextTheme);
    setProfileOpen(false);
  }

  const visibleGroups = groups
    .filter((group) => !group.superadminOnly || isSuperadmin)
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        (!item.requiresApView || canViewAp) && (!item.requiresPermission || (item.requiresPermission === "cash_bank.view" ? canViewCashBank : item.requiresPermission === "cashier_funds.view" ? canViewCashierFunds : canViewExpenses)) && (isSuperadmin || !item.roles || item.roles.some((role) => roles.includes(role)))
      ),
    }))
    .filter((group) => group.items.length > 0);

  const mobileSections = {
    kegiatan: visibleGroups.filter((group) => group.title === "KEGIATAN"),
    keuangan: activeRole === "Management"
      ? [{ title: "KEUANGAN", items: [{ label: "Ringkasan Bisnis", href: "/dashboard/ringkasan-bisnis" }] }]
      : visibleGroups.filter((group) => group.title === "KEUANGAN").map((group) => ({
          ...group,
          items: group.items.filter((item) =>
            ["Procurement", "Sales", "Warehouse"].includes(activeRole ?? "")
              ? item.href === "/dashboard/pengeluaran"
              : true
          ),
        })).filter((group) => group.items.length > 0),
    lainnya: visibleGroups.filter((group) => ["LAPORAN", "MASTER DATA", "ADMINISTRASI"].includes(group.title)),
  };

  function toggleGroup(title: string) {
    setCollapsedGroups((current) =>
      current.includes(title) ? current.filter((item) => item !== title) : [...current, title]
    );
  }

  const nav = (
    <>
      <div className={styles.brandWrap}>
        <Brand companyName={companyName} companyLogoUrl={companyLogoUrl} />
        {isSuperadmin && (
          <Link href="/dashboard/profil-perusahaan" className={styles.profileShortcut} onClick={() => setMobileOpen(false)}>
            <span aria-hidden="true">✎</span>
            Edit Profil Perusahaan
          </Link>
        )}
        {availableTenants.length > 1 && (
          <form action={switchTenant} className={styles.tenantSwitchForm}>
            <label htmlFor="tenant-switch">Perusahaan aktif</label>
            <select id="tenant-switch" name="tenantId" defaultValue={activeTenantId}>
              {availableTenants.map((tenant) => (
                <option key={tenant.id} value={tenant.id}>{tenant.name}</option>
              ))}
            </select>
            <button type="submit">Ganti Perusahaan</button>
          </form>
        )}
        {availableRoles.length > 1 && !isSuperadmin && (
          <form action={switchRole} className={styles.tenantSwitchForm}>
            <label htmlFor="role-switch">Mode kerja aktif</label>
            <select id="role-switch" name="role" defaultValue={activeRole ?? availableRoles[0]}>
              {availableRoles.map((role) => <option key={role} value={role}>{role === "Procurement" ? "Pembelian" : role === "Sales" ? "Penjualan" : role === "Cashier" ? "Kasir" : role === "Warehouse" ? "Gudang" : role}</option>)}
            </select>
            <button type="submit">Ganti Mode Kerja</button>
          </form>
        )}
      </div>
      <div className={styles.navScroll}>
        {visibleGroups.map((group) => (
          <section className={styles.navGroup} key={group.title}>
            <button
              type="button"
              className={styles.groupHeading}
              onClick={() => toggleGroup(group.title)}
              aria-expanded={!collapsedGroups.includes(group.title)}
            >
              <span>{group.title}</span>
              <span className={styles.chevron}>{collapsedGroups.includes(group.title) ? "+" : "−"}</span>
            </button>
            {!collapsedGroups.includes(group.title) && (
              <div className={styles.navItems}>
                {group.items.map((item) => {
                  const active = Boolean(item.href && pathname === item.href);
                  return item.href ? (
                    <Link
                      key={item.label}
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      className={active ? styles.navActive : styles.navLink}
                    >
                      <span className={styles.navDot} />
                      {item.label}
                    </Link>
                  ) : (
                    <div key={item.label} className={styles.navDisabled} title="Modul akan tersedia pada tahap berikutnya">
                      <span className={styles.navDot} />
                      <span>{item.label}</span>
                      <small>Segera</small>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ))}
      </div>
      <div className={styles.sidebarFooter}>
        <span className={styles.sidebarPowered}>
          <Image src="/logo_belanja.png" alt="" width={16} height={16} />
          Powered by belanja.sentralogis.com
        </span>
      </div>
    </>
  );

  return (
    <div className={styles.app} data-theme={theme} data-sidebar-collapsed={sidebarCollapsed ? "true" : "false"}>
      <aside className={styles.sidebar}>{nav}</aside>
      {mobileOpen && (
        <div className={styles.mobileOverlay} onClick={() => setMobileOpen(false)}>
          <aside className={styles.mobileSidebar} onClick={(event) => event.stopPropagation()}>
            <button className={styles.mobileClose} type="button" onClick={() => setMobileOpen(false)} aria-label="Tutup menu">×</button>
            {nav}
          </aside>
        </div>
      )}
      <div className={styles.mainColumn}>
        <header className={styles.topbar}>
          <button
            type="button"
            className={styles.menuButton}
            onClick={() => {
              if (window.matchMedia("(max-width: 800px)").matches) {
                setMobileOpen(true);
              } else {
                setSidebarCollapsed((current) => !current);
              }
            }}
            aria-label={sidebarCollapsed ? "Tampilkan sidebar" : "Sembunyikan sidebar"}
            aria-expanded={!sidebarCollapsed}
            title={sidebarCollapsed ? "Tampilkan sidebar" : "Sembunyikan sidebar"}
          >☰</button>
          <div className={styles.topbarSpacer} />
          <div className={styles.topbarActions}>
            <div className={styles.notificationWrap} ref={notificationWrapRef}>
              <button type="button" className={styles.iconButton} aria-label={unreadCount ? `Notifikasi, ${unreadCount} belum dibaca` : "Notifikasi"} aria-expanded={notificationsOpen} onClick={() => { setNotificationsOpen((value) => !value); setProfileOpen(false); }}>
                <span aria-hidden="true">🔔</span>
                {unreadCount > 0 && <span className={styles.notificationBadge}>{unreadCount > 99 ? "99+" : unreadCount}</span>}
                <span className={styles.srOnly}>Notifikasi</span>
              </button>
              {notificationsOpen && (
                <div className={styles.notificationPanel}>
                  <div className={styles.notificationHeader}>
                    <strong>Notifikasi</strong>
                    {unreadCount > 0 && <button type="button" onClick={() => void markAllRead().catch(() => setNotificationsError("Notifikasi gagal diperbarui."))}>Tandai semua dibaca</button>}
                  </div>
                  {notificationsLoading ? (
                    <p>Memuat notifikasi...</p>
                  ) : notificationsError ? (
                    <p role="alert">{notificationsError}</p>
                  ) : notifications.length === 0 ? (
                    <p>Belum ada notifikasi.</p>
                  ) : (
                    <div className={styles.notificationList}>
                      {notifications.map((item) => {
                        const content = (
                          <>
                            <span className={styles.notificationDot} data-unread={!item.read_at ? "true" : "false"} />
                            <span className={styles.notificationText}>
                              <strong>{item.title}</strong>
                              {item.body && <span>{item.body}</span>}
                              <small>{notificationDate(item.created_at)}</small>
                            </span>
                          </>
                        );
                        const notificationHref = item.entity_id && item.entity_type === "purchase_payment_request" && item.event_key === "purchase.payment.paid"
                          ? `/dashboard/pembelian?paymentId=${encodeURIComponent(item.entity_id)}`
                          : item.entity_id && item.entity_type === "purchase_down_payment_request" && item.event_key === "purchase.down_payment.paid"
                          ? `/dashboard/pembelian?downPaymentId=${encodeURIComponent(item.entity_id)}`
                          : item.entity_id && item.entity_type === "purchase_down_payment_request" && item.event_key === "purchase.down_payment.requested"
                            ? `/dashboard/pembelian?open=dp&downPaymentId=${encodeURIComponent(item.entity_id)}`
                            : item.entity_id && item.entity_type === "expense" && ["expense.submitted", "expense.paid"].includes(item.event_key ?? "")
                              ? `/dashboard/pengeluaran?expenseId=${encodeURIComponent(item.entity_id)}`
                              : item.entity_id && item.entity_type === "purchase_receipt" && item.event_key === "purchase.receipt.completed"
                               ? `/dashboard/pembelian?receiptId=${encodeURIComponent(item.entity_id)}`
                               : item.entity_id && item.entity_type === "sales_order" && ["sales.goods_dispatched_from_stock", "sales.goods_received_at_customer"].includes(item.event_key ?? "")
                                ? `/dashboard/penjualan?salesOrderId=${encodeURIComponent(item.entity_id)}`
                                : item.entity_id && item.entity_type === "fund_request" && ["fund_request.created", "fund_request.paid"].includes(item.event_key ?? "")
                                ? `/dashboard/permintaan-penggunaan-dana?requestId=${encodeURIComponent(item.entity_id)}`
                                : item.target_path;
                        return notificationHref ? (
                          <Link key={item.id} href={notificationHref} className={styles.notificationItem} data-unread={!item.read_at ? "true" : "false"} onClick={() => { if (!item.read_at) void markOneRead(item.id).catch(() => undefined); setNotificationsOpen(false); }}>
                            {content}
                          </Link>
                        ) : (
                          <button key={item.id} type="button" className={styles.notificationItem} data-unread={!item.read_at ? "true" : "false"} onClick={() => { if (!item.read_at) void markOneRead(item.id).catch(() => setNotificationsError("Status notifikasi gagal diperbarui.")); }}>
                            {content}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className={styles.profileWrap} ref={profileWrapRef}>
              <button type="button" className={styles.profileButton} aria-expanded={profileOpen} onClick={() => { setProfileOpen((value) => !value); setNotificationsOpen(false); }}>
                <span className={styles.profileAvatar}>{(displayName.trim()[0] || "U").toUpperCase()}</span>
                <span className={styles.profileButtonName}>{displayName}</span>
                <span aria-hidden="true">⌄</span>
              </button>
              {profileOpen && (
                <div className={styles.profileMenu}>
                  <div className={styles.profileIdentity}>
                    <strong>{displayName}</strong>
                    <small>{email}</small>
                    <small>{isSuperadmin ? "Superadmin" : roles.join(" · ")}</small>
                  </div>
                  {!isSuperadmin && ["Procurement", "Cashier", "Finance", "Sales", "Management"].includes(activeRole ?? "") && (
                    <NotificationPushControl />
                  )}
                  <button className={styles.profileTheme} type="button" onClick={toggleTheme} aria-pressed={theme === "dark"}>
                    <span aria-hidden="true">{theme === "light" ? "☾" : "☀"}</span>
                    {theme === "light" ? "Mode gelap" : "Mode terang"}
                  </button>
                  {!isSuperadmin && (["Procurement", "Cashier", "Finance", "Sales", "Management"].includes(activeRole ?? "")) && (
                    <div>
                      <button
                        className={styles.profileTheme}
                        type="button"
                        onClick={() => void sendPushTest()}
                        disabled={pushTestLoading}
                      >
                        <span aria-hidden="true">♧</span>
                        {pushTestLoading ? "Mengirim uji..." : "Uji Notifikasi Perangkat"}
                      </button>
                      {pushTestMessage && <small role="status" className={styles.profileTestStatus}>{pushTestMessage}</small>}
                    </div>
                  )}
                  <form action={signOut}>
                    <button className={styles.profileLogout} type="submit">Keluar</button>
                  </form>
                </div>
              )}
            </div>
          </div>
        </header>
        <main className={styles.content}>{children}</main>
        <nav className={styles.mobileBottomNav} aria-label="Navigasi utama">
          <Link href="/dashboard" className={pathname === "/dashboard" ? styles.mobileNavActive : styles.mobileNavLink} onClick={() => setMobileSection(null)}>
            <span aria-hidden="true">⌂</span><small>Beranda</small>
          </Link>
          {(["kegiatan", "keuangan", "lainnya"] as const).map((section) => (
            <button key={section} type="button"
              className={mobileSection === section ? styles.mobileNavActive : styles.mobileNavLink}
              aria-expanded={mobileSection === section}
              onClick={() => setMobileSection((current) => current === section ? null : section)}>
              <span aria-hidden="true">{section === "kegiatan" ? "＋" : section === "keuangan" ? "◇" : "•••"}</span>
              <small>{section === "kegiatan" ? "Kegiatan" : section === "keuangan" ? "Keuangan" : "Lainnya"}</small>
            </button>
          ))}
        </nav>
        {mobileSection && (
          <div className={styles.mobileSectionBackdrop} onClick={() => setMobileSection(null)}>
            <section className={styles.mobileSectionPanel} aria-label={mobileSection} onClick={(event) => event.stopPropagation()}>
              <div className={styles.mobileSectionHeader}>
                <strong>{mobileSection === "kegiatan" ? "Kegiatan" : mobileSection === "keuangan" ? "Keuangan" : "Lainnya"}</strong>
                <button type="button" onClick={() => setMobileSection(null)} aria-label="Tutup">×</button>
              </div>
              {mobileSections[mobileSection].flatMap((group) => group.items).map((item) => item.href && (
                <Link key={item.label} href={item.href} className={styles.mobileSectionLink} onClick={() => setMobileSection(null)}>
                  {item.label}<span aria-hidden="true">›</span>
                </Link>
              ))}
              {mobileSections[mobileSection].every((group) => group.items.length === 0) && <p className={styles.mobileSectionEmpty}>Belum ada menu yang tersedia untuk mode kerja ini.</p>}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
