import Link from "next/link";
import { requireAnyRole } from "@/lib/auth/authorization";
import styles from "./report-center.module.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type ReportCard = { title: string; description: string; href: string; tag: string };

export default async function ReportCenterPage() {
  const actor = await requireAnyRole(["Cashier", "Finance", "Management"]);
  const roles = new Set(actor.roles);
  const isSuperadmin = actor.tenantRole === "superadmin";
  const canSeeManagement = isSuperadmin || roles.has("Finance") || roles.has("Management");
  const canSeeCosts = isSuperadmin || roles.has("Cashier") || roles.has("Finance") || roles.has("Management");

  const groups: { title: string; description: string; cards: ReportCard[] }[] = [
    {
      title: "Operasional",
      description: "Pantau aktivitas pembelian dan penjualan barang.",
      cards: [
        ...(canSeeManagement ? [{ title: "Laporan Pembelian", description: "Nilai pembelian, penerimaan barang, supplier, dan pembayaran.", href: "/dashboard/laporan-pembelian", tag: "Pembelian" }] : []),
        ...(canSeeManagement ? [{ title: "Laporan Penjualan", description: "BA final, berat terjual, nilai penjualan, HPP, dan penerimaan pembeli.", href: "/dashboard/laporan-penjualan", tag: "Penjualan" }] : []),
      ],
    },
    {
      title: "Keuangan",
      description: "Pantau posisi saldo Finance dan Kas Project.",
      cards: [
        ...(canSeeManagement ? [{ title: "Laporan Keuangan", description: "Posisi saldo Finance, total Kas Project, dan rekening koran per sumber kas.", href: "/dashboard/laporan-keuangan", tag: "Kas & Bank" }] : []),
      ],
    },
    {
      title: "Biaya dan Pembayaran",
      description: "Lihat biaya yang melekat pada BA serta voucher pengeluaran operasional.",
      cards: [
        ...(canSeeCosts ? [{ title: "Biaya Penjualan", description: "Rincian biaya per BA, pembayaran, outstanding, dan penutupan periode.", href: "/dashboard/laporan-biaya-penjualan", tag: "Biaya BA" }] : []),
        ...(canSeeCosts ? [{ title: "Voucher Pengeluaran", description: "Pengajuan, status voucher, dokumen, dan pembayaran pengeluaran Project.", href: "/dashboard/pengeluaran", tag: "Pengeluaran" }] : []),
      ],
    },
    {
      title: "Manajemen",
      description: "Ringkasan hasil usaha berdasarkan pendapatan, HPP, dan biaya.",
      cards: [
        ...(canSeeManagement ? [{ title: "Laba Rugi", description: "Ringkasan pendapatan, HPP, biaya langsung, biaya operasional, dan laba.", href: "/dashboard/laporan-laba-rugi", tag: "Manajemen" }] : []),
      ],
    },
  ];

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>PUSAT INFORMASI</p>
          <h1>Pusat Laporan</h1>
          <p>Seluruh laporan BELANJA dikelompokkan agar lebih mudah ditemukan dan dipelajari.</p>
        </div>
      </header>
      <div className={styles.note}>
        <strong>Panduan membaca laporan</strong>
        <p>Pembelian barang tidak otomatis menjadi biaya laba rugi. HPP diakui saat lot dialokasikan ke penjualan. Penerimaan dari pembeli adalah pelunasan piutang, bukan pendapatan baru.</p>
      </div>
      <div className={styles.groups}>
        {groups.filter(group => group.cards.length > 0).map(group => (
          <section className={styles.group} key={group.title}>
            <div className={styles.groupHeading}>
              <div><h2>{group.title}</h2><p>{group.description}</p></div>
              <span>{group.cards.length} laporan</span>
            </div>
            <div className={styles.cards}>
              {group.cards.map(card => (
                <Link className={styles.card} href={card.href} key={card.href}>
                  <span className={styles.tag}>{card.tag}</span>
                  <strong>{card.title}</strong>
                  <p>{card.description}</p>
                  <span className={styles.open}>Buka laporan <span aria-hidden="true">→</span></span>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className={styles.foot}>Setiap laporan tetap menggunakan sumber transaksi dan aturan aksesnya masing-masing. Pusat Laporan hanya menyatukan navigasi; angka antar-laporan tidak dijumlahkan secara otomatis.</p>
    </main>
  );
}
