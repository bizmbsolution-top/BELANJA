import type { AccessContext } from "@/lib/auth/authorization";
import { normalizeStoredScopeAssignment } from "@/lib/auth/access-policy";
import { createAdminClient } from "@/lib/supabase/admin";
import ManagementDashboard, { type ManagementMetric, type GradeMargin } from "./management-dashboard";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type Search = { period?: string; project?: string };
const ZERO_ID = "00000000-0000-0000-0000-000000000000";
const n = (v: unknown) => Number(v ?? 0);
const money = (v: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(v);
const kg = (v: number) => new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 }).format(v) + " kg";

function logDashboardTiming(stage: string, startedAt: number) {
  console.info("[dashboard-perf]", JSON.stringify({
    stage,
    durationMs: Date.now() - startedAt,
  }));
}

function periodRange(period: string) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const year = Number(parts.find(x => x.type === "year")?.value ?? now.getFullYear());
  const month = Number(parts.find(x => x.type === "month")?.value ?? now.getMonth() + 1);
  const day = Number(parts.find(x => x.type === "day")?.value ?? now.getDate());
  if (period === "quarterly") {
    const firstMonth = Math.floor((month - 1) / 3) * 3 + 1;
    return { from: `${year}-${String(firstMonth).padStart(2,"0")}-01`, to: `${year}-${String(firstMonth+2).padStart(2,"0")}-${new Date(year,firstMonth+2,0).getDate()}`, label: `Kuartal ${Math.floor((month-1)/3)+1} · ${year}` };
  }
  if (period === "yearly") return { from: `${year}-01-01`, to: `${year}-12-31`, label: String(year) };
  return { from: `${year}-${String(month).padStart(2,"0")}-01`, to: `${year}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`, label: new Intl.DateTimeFormat("id-ID",{month:"long",year:"numeric",timeZone:"Asia/Jakarta"}).format(now) };
}

export async function ManagementDashboardData({ access, searchParams, companyName }: { access: AccessContext; searchParams: Promise<Search>; companyName: string }) {
  const dashboardStartedAt = Date.now();
  if (!access.tenantId) throw new Error("Tenant pengguna tidak ditemukan.");
  const params = await searchParams;
  const period = ["monthly","quarterly","yearly"].includes(params.period ?? "") ? params.period! : "monthly";
  const range = periodRange(period);
  const admin = createAdminClient();
  const broad = access.tenantRole === "superadmin";
  const isSuperadmin = broad;
  const role = isSuperadmin ? "Superadmin" : access.activeRole ?? "Operasional";
  const roleWidgets: Record<string, string[]> = {
    Management: ["Finance", "Stok", "Margin", "Penjualan", "Pengeluaran", "Hutang Piutang"],
    Finance: ["Finance", "Margin", "Penjualan", "Pengeluaran", "Hutang Piutang"],
    Cashier: ["Finance", "Pengeluaran", "Hutang Piutang"],
    Sales: ["Stok", "Margin", "Penjualan", "Pengeluaran", "Hutang Piutang"],
    Procurement: ["Stok", "Pengeluaran", "Hutang Piutang"],
    Warehouse: ["Stok", "Pengeluaran"],
  };
  const needsStockWidget = isSuperadmin || (roleWidgets[role] ?? []).includes("Stok");
  const scopeQueriesStartedAt = Date.now();
  const [{data:allProjects,error:projectsError},{data:projectScope,error:projectScopeError},{data:warehouseScope,error:warehouseScopeError}] = await Promise.all([
    admin.from("projects").select("id,code,name,is_active").eq("tenant_id",access.tenantId).order("name"),
    broad ? Promise.resolve({data:null,error:null}) : admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id",access.tenantId).eq("user_id",access.userId).eq("dimension","project").maybeSingle(),
    broad || !needsStockWidget ? Promise.resolve({data:null,error:null}) : admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id",access.tenantId).eq("user_id",access.userId).eq("dimension","warehouse").maybeSingle(),
  ]);
  logDashboardTiming("data.scope_queries", scopeQueriesStartedAt);
  if(projectsError||projectScopeError||warehouseScopeError) throw new Error("Scope dashboard tidak dapat diverifikasi.");

  const scopedProjects = broad ? (allProjects??[]) : projectScope?.scope_mode==="all" ? (allProjects??[]) : projectScope?.scope_mode==="selected" ? (allProjects??[]).filter(p=>(projectScope.resource_ids??[]).includes(p.id)) : [];
  if(!broad && !projectScope) throw new Error("Scope Project belum diatur. Hubungi Superadmin.");
  const selectedProject = params.project && scopedProjects.some(p=>p.id===params.project) ? params.project : "all";
  const visibleProjects = selectedProject==="all" ? scopedProjects : scopedProjects.filter(p=>p.id===selectedProject);
  const projectIds = visibleProjects.map(p=>p.id);
  const projectFilterIds = projectIds.length ? projectIds : [ZERO_ID];
  const projectLabel = selectedProject==="all" ? "Semua Project yang diizinkan" : (visibleProjects[0]?.code+" · "+visibleProjects[0]?.name);
  let warehouseFilterIds: string[] | null = broad ? null : [ZERO_ID];

  if (!broad && needsStockWidget) {
    const warehouseMappingStartedAt = Date.now();
    const warehouseAssignment = normalizeStoredScopeAssignment(
      warehouseScope?.scope_mode,
      warehouseScope?.resource_ids,
    );

    if (warehouseAssignment) {
      const { data: mappings, error: mappingError } = await admin
        .from("warehouse_projects")
        .select("warehouse_id,project_id")
        .eq("tenant_id", access.tenantId)
        .in("project_id", projectFilterIds);

      if (mappingError) {
        throw new Error("Mapping Warehouse dan Project gagal diverifikasi.");
      }

      const mappedWarehouseIds = new Set(
        (mappings ?? []).map((row) => row.warehouse_id),
      );

      if (warehouseAssignment.mode === "all") {
        warehouseFilterIds = [...mappedWarehouseIds];
      } else {
        warehouseFilterIds = warehouseAssignment.ids.filter(
          (id) => mappedWarehouseIds.has(id),
        );
      }

      if (warehouseFilterIds.length === 0) {
        warehouseFilterIds = [ZERO_ID];
      }
    }
    logDashboardTiming("data.warehouse_mapping", warehouseMappingStartedAt);
  }

  const mainQueriesStartedAt = Date.now();
  const [
    {data:financeRows,error:financeError},{data:cashRows,error:cashError},
    {data:lots,error:lotsError},{data:movements,error:movementsError},
    {data:orders,error:ordersError},{data:receipts,error:receiptsError},
    {data:expenseItems,error:itemsError},{data:baVouchers,error:baVoucherError},
    {data:apDocs,error:apError},{data:apDocsNoProject,error:apNoProjectError},{data:ordinaryExpenses,error:ordinaryError},{data:ordinaryExpensesNoProject,error:ordinaryNoProjectError},
    {data:purchaseRequests,error:purchaseRequestError},{data:purchaseReceipts,error:purchaseReceiptError},
    {data:purchasePayments,error:purchasePaymentError}
  ] = await Promise.all([
    admin.from("finance_cash_ledger").select("entry_type,amount,transaction_at").eq("tenant_id",access.tenantId).order("transaction_at"),
    admin.from("project_cash_ledger").select("project_id,entry_type,amount,created_at").eq("tenant_id",access.tenantId).in("project_id",projectFilterIds),
    admin.from("inventory_lots").select("id,project_id,warehouse_id,initial_weight_kg,grade_value,grade_unit,purchase_price_per_kg,is_cancelled,is_returned,is_problematic").eq("tenant_id",access.tenantId).in("project_id",projectFilterIds).limit(5000),
    admin.from("inventory_movements").select("lot_id,project_id,warehouse_id,movement_type,weight_kg,created_at").eq("tenant_id",access.tenantId).in("project_id",projectFilterIds).limit(10000),
    admin.from("sales_orders").select("id,code,project_id,ba_date,final_grade_value,final_grade_unit,final_amount,pph_amount,initial_ar_amount,status").eq("tenant_id",access.tenantId).eq("status","Selesai").not("ba_date","is",null).gte("ba_date",range.from).lte("ba_date",range.to).in("project_id",projectFilterIds).order("ba_date",{ascending:false}).limit(1500),
    admin.from("sales_order_receipts").select("sales_order_id,amount").eq("tenant_id",access.tenantId).limit(10000),
    admin.from("sales_order_expense_items").select("id,sales_order_id,expense_type,final_amount,status").eq("tenant_id",access.tenantId).limit(10000),
    admin.from("expenses").select("sales_order_expense_item_id,amount,status,paid_amount").eq("tenant_id",access.tenantId).eq("ap_version",1).not("sales_order_expense_item_id","is",null).limit(10000),
    admin.from("expenses").select("id,sales_order_id,project_id,expense_date,amount,status,paid_amount,ap_version,created_by").eq("tenant_id",access.tenantId).eq("ap_version",2).gte("expense_date",range.from).lte("expense_date",range.to).in("project_id",projectFilterIds).limit(10000),
    admin.from("expenses").select("id,sales_order_id,project_id,expense_date,amount,status,paid_amount,ap_version,created_by").eq("tenant_id",access.tenantId).eq("ap_version",2).gte("expense_date",range.from).lte("expense_date",range.to).is("project_id",null).limit(10000),
    admin.from("expenses").select("id,project_id,expense_date,amount,status,ap_version,sales_order_id,sales_order_expense_item_id,created_by").eq("tenant_id",access.tenantId).gte("expense_date",range.from).lte("expense_date",range.to).in("project_id",projectFilterIds).limit(10000),
    admin.from("expenses").select("id,project_id,expense_date,amount,status,ap_version,sales_order_id,sales_order_expense_item_id,created_by").eq("tenant_id",access.tenantId).gte("expense_date",range.from).lte("expense_date",range.to).is("project_id",null).limit(10000),
    admin.from("purchase_requests").select("id,project_id,supplier_id").eq("tenant_id",access.tenantId).in("project_id",projectFilterIds),
    admin.from("purchase_receipts").select("id,purchase_request_id,status").eq("tenant_id",access.tenantId),
    admin.from("purchase_payment_requests").select("receipt_id,amount,paid_amount,status").eq("tenant_id",access.tenantId).limit(10000),
  ]);
  logDashboardTiming("data.main_parallel_queries_15", mainQueriesStartedAt);
  if([financeError,cashError,lotsError,movementsError,ordersError,receiptsError,itemsError,baVoucherError,apError,ordinaryError,apNoProjectError,ordinaryNoProjectError,purchaseRequestError,purchaseReceiptError,purchasePaymentError].some(Boolean)) throw new Error("Sebagian data dashboard gagal dimuat. Tidak ada angka parsial yang akan ditampilkan.");

  const visibleLots=(lots??[]).filter(l=>warehouseFilterIds===null||warehouseFilterIds.includes(l.warehouse_id));
  const visibleLotIds=new Set(visibleLots.map(l=>l.id));
  const stockMoves=(movements??[]).filter(m=>m.lot_id&&visibleLotIds.has(m.lot_id));
  const lotBalances=new Map<string,number>();
  for(const m of stockMoves){const sign=["issue","transfer_out","sale_dispatch","purchase_return"].includes(m.movement_type)?-1:1;lotBalances.set(m.lot_id,(lotBalances.get(m.lot_id)??0)+sign*n(m.weight_kg));}
  let stockKg=0,stockValue=0;
  for(const lot of visibleLots){if(lot.is_cancelled)continue;const balance=Math.max(0,lotBalances.get(lot.id)??0);if(balance<=0.0001)continue;stockKg+=balance;stockValue+=balance*n(lot.purchase_price_per_kg);}

  const financeOpening=(financeRows??[]).find(r=>r.entry_type==="opening_balance");
  const canSeeTenantFinance=broad||projectScope?.scope_mode==="all";
  const financeBalance=canSeeTenantFinance&&financeOpening?(financeRows??[]).reduce((s,r)=>s+(r.entry_type==="debit"?-n(r.amount):n(r.amount)),0):null;
  const projectCash=(cashRows??[]).reduce((s,r)=>s+(r.entry_type==="debit"?-Math.abs(n(r.amount)):Math.abs(n(r.amount))),0);
  const financeTotal=financeBalance===null?null:financeBalance+projectCash;

  const orderIds=new Set((orders??[]).map(o=>o.id));
  const selectedOrderIds=[...(orderIds)];
  const lotAllocationsStartedAt = Date.now();
  const {data:lotAllocations,error:lotAllocationError}=selectedOrderIds.length
    ? await admin.from("sales_order_lot_allocations").select("sales_order_id,allocated_purchase_cost").eq("tenant_id",access.tenantId).in("sales_order_id",selectedOrderIds).limit(10000)
    : {data:[],error:null};
  logDashboardTiming("data.lot_allocations", lotAllocationsStartedAt);
  if(lotAllocationError) throw new Error("HPP lot terjual gagal dimuat untuk perhitungan margin.");
  const cogsByOrder=new Map<string,number>();
  for(const allocation of lotAllocations??[]){
    cogsByOrder.set(allocation.sales_order_id,(cogsByOrder.get(allocation.sales_order_id)??0)+n(allocation.allocated_purchase_cost));
  }
  // Fetch BA-selected Expenses by the selected BA IDs, not by expense date:
  // the dashboard period is based on BA date, so a linked expense must remain
  // attached to that BA even if its expense date falls outside the period.
  const linkedExpensesStartedAt = Date.now();
  const {data:expensesLinkedToSelectedBas,error:linkedExpensesError} = orderIds.size
    ? await admin.from("expenses").select("id,sales_order_id,amount,status,ap_version,sales_order_expense_item_id,created_by").eq("tenant_id",access.tenantId).in("sales_order_id",[...orderIds]).limit(10000)
    : {data:[],error:null};
  logDashboardTiming("data.linked_expenses", linkedExpensesStartedAt);
  if(linkedExpensesError) throw new Error("Expenses yang tertaut ke BA gagal dimuat.");
  const itemById=new Map((expenseItems??[]).map(i=>[i.id,i]));
  const voucherByItem=new Map((baVouchers??[]).map(v=>[v.sales_order_expense_item_id,v]));
  const allApDocs=[...(apDocs??[]),...(apDocsNoProject??[])];
  const allOrdinaryExpenses=[...(ordinaryExpenses??[]),...(ordinaryExpensesNoProject??[])];
  const linkedAp=allApDocs.filter(d=>d.sales_order_id&&orderIds.has(d.sales_order_id)&&d.status!=="Dibatalkan");
  const linkedApForSelectedBas=(expensesLinkedToSelectedBas??[]).filter(e=>e.ap_version===2&&e.sales_order_id&&e.status!=="Dibatalkan");
  const linkedApById=new Map([...linkedAp,...linkedApForSelectedBas].map(doc=>[doc.id,doc]));
  const allLinkedApForMargin=[...linkedApById.values()];
  const gradeMap=new Map<string,{grade:number;unit:string;revenue:number;cost:number;count:number}>();
  let revenue=0,baCost=0,cogsTotal=0,pphTotal=0;
  for(const order of orders??[]){
    const sale=n(order.final_amount);revenue+=sale;
    const orderCogs=cogsByOrder.get(order.id)??0;
    const orderPph=n((order as typeof order & {pph_amount?:number}).pph_amount);
    cogsTotal+=orderCogs;
    pphTotal+=orderPph;
    let orderCost=orderCogs+orderPph;
    for(const item of expenseItems??[]){
      if(item.sales_order_id!==order.id||item.expense_type!=="company_payable"||item.status==="Dibatalkan")continue;
      const voucher=voucherByItem.get(item.id);if(voucher?.status==="Dibatalkan")continue;
      orderCost+=n(voucher?.amount??item.final_amount);
    }
    for(const doc of allLinkedApForMargin){if(doc.sales_order_id===order.id)orderCost+=n(doc.amount);}
    // Direct Expenses explicitly assigned to this BA are margin deductions.
    // Exclude AP v2 (already counted in linkedAp) and voucher-backed rows
    // (already counted through sales_order_expense_items) to prevent duplication.
    for(const expense of expensesLinkedToSelectedBas??[]){
      if(expense.sales_order_id===order.id&&expense.ap_version!==2&&!expense.sales_order_expense_item_id&&expense.status!=="Dibatalkan"){
        orderCost+=n(expense.amount);
      }
    }
    baCost+=orderCost;
    const grade=n(order.final_grade_value),unit=order.final_grade_unit||"%",key=grade+"|"+unit;
    const g=gradeMap.get(key)??{grade,unit,revenue:0,cost:0,count:0};g.revenue+=sale;g.cost+=orderCost;g.count++;gradeMap.set(key,g);
  }
  const margin=revenue-baCost;
  const marginPct=revenue>0?margin/revenue*100:0;
  const grades:GradeMargin[]=[...gradeMap.values()].map(g=>({grade:g.grade,unit:g.unit,margin:g.revenue-g.cost,marginPct:g.revenue>0?(g.revenue-g.cost)/g.revenue*100:0,revenue:g.revenue,count:g.count})).sort((a,b)=>a.grade-b.grade);

  const receiptsByOrder=new Map<string,number>();
  for(const r of receipts??[]){receiptsByOrder.set(r.sales_order_id,(receiptsByOrder.get(r.sales_order_id)??0)+n(r.amount));}
  const salesOutstanding=(orders??[]).reduce((s,o)=>s+Math.max(0,n(o.initial_ar_amount)- (receiptsByOrder.get(o.id)??0)),0);

  const apGeneral=allApDocs.filter(d=>!d.sales_order_id&&d.status!=="Dibatalkan").reduce((s,d)=>s+n(d.amount),0);
  const ordinaryGeneral=allOrdinaryExpenses.filter(e=>e.ap_version!==2&&!e.sales_order_id&&!e.sales_order_expense_item_id&&e.status!=="Dibatalkan").reduce((s,e)=>s+n(e.amount),0);
  const personalExpenseDocs = ["Procurement", "Sales", "Warehouse"].includes(role)
    ? [...new Map(
        [...allApDocs, ...allOrdinaryExpenses, ...(expensesLinkedToSelectedBas ?? [])]
          .filter(doc => doc.created_by === access.userId && doc.status !== "Dibatalkan")
          .map(doc => [doc.id, doc] as const),
      ).values()]
    : [];

  const personalBaTotal = personalExpenseDocs
    .filter(doc => Boolean(doc.sales_order_id) || ("sales_order_expense_item_id" in doc && Boolean(doc.sales_order_expense_item_id)))
    .reduce((sum, doc) => sum + n(doc.amount), 0);

  const personalGeneralTotal = personalExpenseDocs
    .filter(doc => !doc.sales_order_id && !("sales_order_expense_item_id" in doc && doc.sales_order_expense_item_id))
    .reduce((sum, doc) => sum + n(doc.amount), 0);

  const expenseTotal = ["Procurement", "Sales", "Warehouse"].includes(role)
    ? personalBaTotal + personalGeneralTotal
    : baCost + apGeneral + ordinaryGeneral;

  const expenseBaDisplay = ["Procurement", "Sales", "Warehouse"].includes(role) ? personalBaTotal : baCost;
  const expenseGeneralDisplay = ["Procurement", "Sales", "Warehouse"].includes(role) ? personalGeneralTotal : apGeneral + ordinaryGeneral;

  const requestProject=new Map((purchaseRequests??[]).map(p=>[p.id,p.project_id]));
  const receiptProject=new Map((purchaseReceipts??[]).map(r=>[r.id,requestProject.get(r.purchase_request_id)??""]));
  const supplierDebt=(purchasePayments??[]).filter(p=>receiptProject.has(p.receipt_id)&&p.status!=="Dibatalkan").reduce((s,p)=>s+Math.max(0,n(p.amount)-n(p.paid_amount)),0);
  const totalReceivable=salesOutstanding;

  const metrics:ManagementMetric[]=[
    {title:"Finance",value:financeTotal===null?"Saldo awal belum ditetapkan":money(financeTotal),subtitle:"Finance + Kas Project terpilih",detail:"Posisi saldo berdasarkan ledger Finance dan Kas Project. Saldo awal Finance wajib ditetapkan sebelum total konsolidasi dinyatakan final.",href:"/dashboard/laporan-keuangan",tone:"blue",secondary:`Saldo Kas Project: ${money(projectCash)}${financeBalance===null?" · Saldo awal Finance belum ditetapkan atau dibatasi Scope":""}`},
    {title:"Stok",value:`${kg(stockKg)}`,subtitle:`Nilai persediaan ${money(stockValue)}`,detail:"Stok tersedia dihitung dari saldo pergerakan lot yang masih aktif dan berada dalam Scope Project/Warehouse.",href:"/dashboard/persediaan",tone:"green",secondary:`${visibleLots.length} lot terbaca`},
    {title:"Margin",value:money(margin),subtitle:`${marginPct.toFixed(2)}% · tertimbang`,detail:"Margin setelah HPP dan seluruh pengurang langsung BA = pendapatan BA final dikurangi HPP lot yang benar-benar terjual, biaya langsung BA (SCF, AP-Fee, royalti, keamanan, dan biaya BA lain), PPh pembeli, serta AP/Expenses yang tertaut langsung ke BA. Pengeluaran umum tanpa BA tidak mengurangi margin. Setiap biaya dihitung satu kali.",href:"/dashboard/laporan-biaya-penjualan",tone:"purple",secondary:`${money(revenue)} penjualan · HPP ${money(cogsTotal)} · biaya BA ${money(baCost-cogsTotal-pphTotal)} · PPh ${money(pphTotal)}`},
    {title:"Penjualan",value:money(salesOutstanding),subtitle:"Outstanding piutang penjualan",detail:"Sisa piutang BA selesai berdasarkan snapshot initial_ar_amount dikurangi penerimaan yang tercatat pada sales_order_receipts.",href:"/dashboard/laporan-penjualan",tone:"cyan",secondary:"Termasuk di widget Piutang; jangan dijumlahkan dua kali."},
    {title:"Pengeluaran",value:money(expenseTotal),subtitle:["Procurement", "Sales", "Warehouse"].includes(role)?"Pengeluaran yang dibuat oleh Anda":"Biaya BA + pengeluaran umum",detail:["Procurement", "Sales", "Warehouse"].includes(role)?"Hanya dokumen pengeluaran yang Anda buat, termasuk yang tertaut ke BA.":"Biaya BA ditambah AP manual umum dan pengeluaran langsung non-BA. Biaya BA dan AP tertaut tidak dijumlahkan ulang.",href:["Procurement", "Sales", "Warehouse"].includes(role)?"/dashboard/pengeluaran":"/dashboard/laporan-biaya-penjualan",tone:"orange",secondary:`BA: ${money(expenseBaDisplay)} · Umum: ${money(expenseGeneralDisplay)}`},
    {title:"Hutang Piutang",value:`Hutang ${money(supplierDebt)}`,subtitle:`Piutang ${money(totalReceivable)}`,detail:"Hutang dihitung dari sisa purchase payment request supplier. Piutang dihitung dari BA yang memiliki snapshot AR. Penjualan Outstanding merupakan bagian dari Piutang.",href:"/dashboard/pembelian",tone:"rose",secondary:"Hutang supplier dan piutang pelanggan dihitung terpisah; Penjualan Outstanding merupakan bagian dari Piutang.",secondaryHref:"/dashboard/laporan-penjualan",secondaryLinkLabel:"Buka laporan piutang"},
  ];

  const allowedWidgets = new Set(isSuperadmin ? roleWidgets.Management : (roleWidgets[role] ?? []));
  const visibleMetrics = metrics.filter(metric => allowedWidgets.has(metric.title));
  const showGradeChart = isSuperadmin || role === "Management" || role === "Finance" || role === "Sales";
  logDashboardTiming("data.total", dashboardStartedAt);
  return <ManagementDashboard companyName={companyName} roleLabel={role} metrics={visibleMetrics} grades={showGradeChart ? grades : []} showGradeChart={showGradeChart} period={period} periodLabel={range.label} selectedProject={selectedProject} projectLabel={projectLabel} projects={scopedProjects.map(p=>({id:p.id,code:p.code,name:p.name}))}/>;
}
