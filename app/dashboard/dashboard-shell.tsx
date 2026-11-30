"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { signOut, switchTenant, switchRole } from "@/app/login/actions";
import styles from "./dashboard-shell.module.css";

type Props = {
  children: React.ReactNode;
  email: string;
  roles: string[];
  isSuperadmin: boolean;
  activeTenantId: string;
  availableTenants: { id: string; name: string }[];
  availableRoles: string[];
  activeRole: string | null;
  companyName: string;
  companyLogoUrl: string | null;
};

type MenuItem = {
  label: string;
  href?: string;
  roles?: string[];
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
      { label: "Kas & Bank", href: "/dashboard/kas-pembayaran", roles: ["Cashier", "Finance", "Management"] },
      { label: "Dana Kasir", href: "/dashboard/permintaan-penggunaan-dana", roles: ["Cashier", "Finance", "Management"] },
      { label: "Pendapatan", href: "/dashboard/penerimaan-penjualan", roles: ["Finance"] },
      { label: "Pengajuan Biaya / Expenses", href: "/dashboard/pengeluaran", roles: ["Procurement", "Sales", "Warehouse", "Cashier", "Finance", "Management"] },
      { label: "AP / Pembayaran", href: "/dashboard/ap", roles: ["Cashier"] },
    ],
  },
  {
    title: "LAPORAN",
    items: [
      { label: "Laporan Penjualan", href: "/dashboard/laporan-penjualan", roles: ["Finance", "Management"] },
      { label: "Laporan Pembelian", roles: ["Finance", "Management"] },
      { label: "Laporan Keuangan", href: "/dashboard/laporan-keuangan", roles: ["Finance", "Management"] },
      { label: "Laporan Keuangan Project", href: "/dashboard/laporan-keuangan-project", roles: ["Cashier"] },
      { label: "Laporan Biaya Penjualan", href: "/dashboard/laporan-biaya-penjualan", roles: ["Cashier", "Finance", "Management"] },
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
        <small>OPERATIONS</small>
      </span>
      <span className={styles.poweredBrand}>
        <Image src="/logo_belanja.png" alt="" width={18} height={18} />
        <span>Powered by BELANJA</span>
      </span>
    </div>
  );
}

export default function DashboardShell({ children, email, roles, isSuperadmin, activeTenantId, availableTenants, availableRoles, activeRole, companyName, companyLogoUrl }: Props) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    const savedTheme = window.localStorage.getItem("belanja-theme");
    if (savedTheme === "dark" || savedTheme === "light") setTheme(savedTheme);
  }, []);

  function toggleTheme() {
    const nextTheme = theme === "light" ? "dark" : "light";
    setTheme(nextTheme);
    window.localStorage.setItem("belanja-theme", nextTheme);
  }

  const visibleGroups = groups
    .filter((group) => !group.superadminOnly || isSuperadmin)
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        isSuperadmin || !item.roles || item.roles.some((role) => roles.includes(role))
      ),
    }))
    .filter((group) => group.items.length > 0);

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
        <div className={styles.userBadge}>
          <span className={styles.userAvatar}>{isSuperadmin ? "S" : (roles[0]?.[0] ?? "U")}</span>
          <span className={styles.userDetails}>
            <strong>{isSuperadmin ? "Superadmin" : roles.join(" · ")}</strong>
            <small>{email}</small>
          </span>
        </div>
        <button className={styles.themeToggle} type="button" onClick={toggleTheme} aria-pressed={theme === "dark"}>
          <span aria-hidden="true">{theme === "light" ? "☾" : "☀"}</span>
          {theme === "light" ? "Mode gelap" : "Mode terang"}
        </button>
        <form action={signOut}>
          <button className={styles.logout} type="submit">Keluar</button>
        </form>
        <p>managed by Sentralogis.com</p>
      </div>
    </>
  );

  return (
    <div className={styles.app} data-theme={theme}>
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
        <header className={styles.mobileTopbar}>
          <button type="button" className={styles.menuButton} onClick={() => setMobileOpen(true)} aria-label="Buka menu">☰</button>
          <Brand companyName={companyName} companyLogoUrl={companyLogoUrl} />
          <button type="button" className={styles.mobileThemeToggle} onClick={toggleTheme} aria-label={theme === "light" ? "Aktifkan mode gelap" : "Aktifkan mode terang"}>{theme === "light" ? "☾" : "☀"}</button>
          <span className={styles.mobileRole}>{isSuperadmin ? "Superadmin" : roles.join(", ")}</span>
        </header>
        <main className={styles.content}>{children}</main>
      </div>
    </div>
  );
}
