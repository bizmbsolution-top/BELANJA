import type { AccessContext } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import BusinessSummary from "./business-summary";

type Search = { period?: string };
const ZERO_ID = "00000000-0000-0000-0000-000000000000";
const num = (value: unknown) => Number(value ?? 0);
const money = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);

function rangeFor(period: string) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === "year")?.value ?? now.getFullYear());
  const month = Number(parts.find((part) => part.type === "month")?.value ?? now.getMonth() + 1);
  const day = Number(parts.find((part) => part.type === "day")?.value ?? now.getDate());
  if (period === "quarterly") {
    const firstMonth = Math.floor((month - 1) / 3) * 3 + 1;
    const lastMonth = firstMonth + 2;
    return { from: `${year}-${String(firstMonth).padStart(2, "0")}-01`, to: `${year}-${String(lastMonth).padStart(2, "0")}-${new Date(year, lastMonth, 0).getDate()}`, label: `Kuartal ${Math.floor((month - 1) / 3) + 1} · ${year}` };
  }
  if (period === "yearly") return { from: `${year}-01-01`, to: `${year}-12-31`, label: String(year) };
  return { from: `${year}-${String(month).padStart(2, "0")}-01`, to: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, label: new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "Asia/Jakarta" }).format(now) };
}

export default async function BusinessSummaryData({ access, searchParams }: { access: AccessContext; searchParams: Promise<Search> }) {
  if (!access.tenantId) throw new Error("Tenant pengguna tidak ditemukan.");
  const params = await searchParams;
  const period = ["monthly", "quarterly", "yearly"].includes(params.period ?? "") ? params.period! : "monthly";
  const range = rangeFor(period);
  const admin = createAdminClient();
  const { data: scope, error: scopeError } = await admin.from("tenant_user_work_scopes")
    .select("scope_mode,resource_ids").eq("tenant_id", access.tenantId).eq("user_id", access.userId).eq("dimension", "project").maybeSingle();
  if (scopeError) throw new Error("Scope Project tidak dapat diverifikasi.");
  if (!scope) throw new Error("Scope Project belum diatur. Hubungi Superadmin.");
  const { data: projects, error: projectsError } = await admin.from("projects").select("id").eq("tenant_id", access.tenantId);
  if (projectsError) throw new Error("Daftar Project gagal dimuat.");
  const scopedIds = scope.scope_mode === "all" ? (projects ?? []).map((project) => project.id) : (projects ?? []).filter((project) => (scope.resource_ids ?? []).includes(project.id)).map((project) => project.id);
  const projectIds = scopedIds.length ? scopedIds : [ZERO_ID];
  const { data: permissionRows, error: permissionError } = access.tenantRole === "superadmin"
    ? { data: [{ permission_key: "cash_bank.view", effect: "allow" }, { permission_key: "cashier_funds.view", effect: "allow" }, { permission_key: "expenses.view", effect: "allow" }], error: null }
    : await admin.from("tenant_user_permission_overrides").select("permission_key,effect").eq("tenant_id", access.tenantId).eq("user_id", access.userId).in("permission_key", ["cash_bank.view", "cashier_funds.view", "expenses.view"]);
  if (permissionError) throw new Error("Izin menu Keuangan gagal diverifikasi.");
  const permissions = new Map((permissionRows ?? []).map((row) => [row.permission_key, row.effect]));
  const canViewCashBank = permissions.get("cash_bank.view") === "allow";
  const canViewFunds = permissions.get("cashier_funds.view") === "allow";
  const canViewExpenses = permissions.get("expenses.view") === "allow";

  const { data: purchaseRequests, error: requestError } = await admin.from("purchase_requests").select("id").eq("tenant_id", access.tenantId).in("project_id", projectIds);
  if (requestError) throw new Error("Data pembelian gagal dimuat.");
  const requestIds = (purchaseRequests ?? []).map((request) => request.id);
  const [
    salesResult, expensesResult, generalExpensesResult, financeResult, projectCashResult, fundsResult,
    purchaseReceiptsResult,
  ] = await Promise.all([
    admin.from("sales_orders").select("final_amount").eq("tenant_id", access.tenantId).eq("status", "Selesai").gte("ba_date", range.from).lte("ba_date", range.to).in("project_id", projectIds),
    canViewExpenses ? admin.from("expenses").select("amount").eq("tenant_id", access.tenantId).gte("expense_date", range.from).lte("expense_date", range.to).in("project_id", projectIds).neq("status", "Dibatalkan") : Promise.resolve({ data: [], error: null }),
    canViewExpenses ? admin.from("expenses").select("amount").eq("tenant_id", access.tenantId).gte("expense_date", range.from).lte("expense_date", range.to).is("project_id", null).neq("status", "Dibatalkan") : Promise.resolve({ data: [], error: null }),
    canViewCashBank && scope.scope_mode === "all" ? admin.from("finance_cash_ledger").select("entry_type,amount,transaction_at").eq("tenant_id", access.tenantId) : Promise.resolve({ data: [], error: null }),
    canViewCashBank ? admin.from("project_cash_ledger").select("entry_type,amount,created_at").eq("tenant_id", access.tenantId).in("project_id", projectIds) : Promise.resolve({ data: [], error: null }),
    canViewFunds ? admin.from("fund_requests").select("executed_amount").eq("tenant_id", access.tenantId).in("project_id", projectIds).eq("status", "Selesai").gte("executed_at", `${range.from}T00:00:00+07:00`).lte("executed_at", `${range.to}T23:59:59+07:00`) : Promise.resolve({ data: [], error: null }),
    requestIds.length ? admin.from("purchase_receipts").select("net_purchase_amount,gross_purchase_amount").eq("tenant_id", access.tenantId).in("purchase_request_id", requestIds).eq("status", "Diterima").gte("receipt_date", range.from).lte("receipt_date", range.to) : Promise.resolve({ data: [], error: null }),
  ]);
  const errors = [salesResult.error, expensesResult.error, generalExpensesResult.error, financeResult.error, projectCashResult.error, fundsResult.error, purchaseReceiptsResult.error];
  if (errors.some(Boolean)) throw new Error("Ringkasan Keuangan gagal dimuat. Tidak ada angka parsial yang ditampilkan.");

  const sales = (salesResult.data ?? []).reduce((sum, row) => sum + num(row.final_amount), 0);
  const purchases = (purchaseReceiptsResult.data ?? []).reduce((sum, row) => sum + num(row.net_purchase_amount ?? row.gross_purchase_amount), 0);
  const expenses = [...(expensesResult.data ?? []), ...(generalExpensesResult.data ?? [])].reduce((sum, row) => sum + num(row.amount), 0);
  const projectLedger = projectCashResult.data ?? [];
  const financeLedger = financeResult.data ?? [];
  const projectCashBalance = projectLedger.reduce((sum, row) => sum + (row.entry_type === "debit" ? -Math.abs(num(row.amount)) : Math.abs(num(row.amount))), 0);
  const financeCashBalance = financeLedger.reduce((sum, row) => sum + (row.entry_type === "debit" ? -Math.abs(num(row.amount)) : Math.abs(num(row.amount))), 0);
  const cashBalance = projectCashBalance + financeCashBalance;
  const funds = (fundsResult.data ?? []).reduce((sum, row) => sum + num(row.executed_amount), 0);

  const periodStart = new Date(`${range.from}T00:00:00+07:00`).getTime();
  const periodEnd = new Date(`${range.to}T23:59:59.999+07:00`).getTime();
  const financePeriod = financeLedger.filter((row) => {
    const timestamp = new Date(row.transaction_at).getTime();
    return Number.isFinite(timestamp) && timestamp >= periodStart && timestamp <= periodEnd && row.entry_type !== "opening_balance";
  });
  const projectPeriod = projectLedger.filter((row) => {
    const timestamp = new Date(row.created_at).getTime();
    return Number.isFinite(timestamp) && timestamp >= periodStart && timestamp <= periodEnd;
  });
  const inflow = [...financePeriod, ...projectPeriod].filter((row) => row.entry_type === "credit").reduce((sum, row) => sum + Math.abs(num(row.amount)), 0);
  const outflow = [...financePeriod, ...projectPeriod].filter((row) => row.entry_type === "debit").reduce((sum, row) => sum + Math.abs(num(row.amount)), 0);
  const flow = inflow - outflow;

  const metrics = [
    { title: "Nilai Penjualan", value: money(sales), subtitle: "BA penjualan selesai pada periode terpilih", detail: "Nilai dari penjualan yang berstatus Selesai berdasarkan tanggal BA.", href: "/dashboard/laporan-penjualan", tone: "green" },
    { title: "Total Pembelian", value: money(purchases), subtitle: "Penerimaan pembelian berstatus Diterima", detail: "Nilai pembelian memakai nilai bersih penerimaan; nilai bruto digunakan bila nilai bersih belum tersedia.", href: "/dashboard/pembelian", tone: "blue" },
    { title: "Total Pengeluaran", value: canViewExpenses ? money(expenses) : "Tidak diizinkan", subtitle: canViewExpenses ? "Expenses aktif, tidak termasuk pembatalan" : "Akses belum diberikan Superadmin", detail: "Jumlah dokumen Expenses pada periode terpilih, termasuk pengeluaran umum tanpa Project.", href: canViewExpenses ? "/dashboard/pengeluaran" : undefined, tone: "orange" },
    { title: "Posisi Kas", value: !canViewCashBank ? "Tidak diizinkan" : scope.scope_mode === "all" ? money(cashBalance) : money(projectCashBalance), subtitle: !canViewCashBank ? "Akses belum diberikan Superadmin" : scope.scope_mode === "all" ? "Saldo Finance + Kas Project dalam scope" : "Saldo Kas Project dalam scope; ledger Finance tenant-wide tidak digabung", detail: "Saldo dihitung dari ledger kas yang tersedia dalam cakupan Project pengguna. Untuk scope Project terbatas, saldo Finance tenant-wide tidak ditambahkan.", href: canViewCashBank ? "/dashboard/kas-pembayaran" : undefined, tone: "purple" },
    { title: "Dana Kasir", value: canViewFunds ? money(funds) : "Tidak diizinkan", subtitle: canViewFunds ? "Dana yang dieksekusi pada periode terpilih" : "Akses belum diberikan Superadmin", detail: "Akumulasi executed amount dari permintaan dana yang berstatus Selesai dan dieksekusi pada periode terpilih; ini bukan saldo kas tersisa.", href: canViewFunds ? "/dashboard/permintaan-penggunaan-dana" : undefined, tone: "cyan" },
    { title: "Arus Kas", value: canViewCashBank ? money(flow) : "Tidak diizinkan", subtitle: canViewCashBank ? `Masuk ${money(inflow)} · Keluar ${money(outflow)}` : "Akses belum diberikan Superadmin", detail: "Arus kas bersih dihitung dari transaksi credit dikurangi debit pada ledger Finance (bila seluruh Project diizinkan) dan Kas Project dalam scope.", href: canViewCashBank ? "/dashboard/laporan-keuangan" : undefined, tone: "slate" },
  ];
  return <BusinessSummary metrics={metrics} period={period} periodLabel={range.label} />;
}
