import { guardPage, requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import SalesExpenseReport, { type ReportBA, type ReportItem, type ReportExpense, type ReportProject, type ReportClosing, type ReportApDocument, type ReportApLine, type ReportApPayment, type ReportSettlement } from "./report";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function SalesExpenseReportPage() {
  const actor = await guardPage(() => requireAnyRole(["Cashier", "Finance", "Management"]));
  const admin = createAdminClient();
  const broadAccess = actor.tenantRole === "superadmin" || actor.roles.some(role => role === "Finance" || role === "Management");
  const [{ data: allProjects, error: projectError }, { data: overrides, error: permissionError }, scopeResult, { data: settlements, error: settlementError }] = await Promise.all([
    admin.from("projects").select("id,code,name,is_active").eq("tenant_id", actor.tenantId).order("name"),
    admin.from("tenant_user_permission_overrides").select("permission_key,effect").eq("tenant_id", actor.tenantId).eq("user_id", actor.userId),
    broadAccess ? Promise.resolve({ data: null, error: null }) :
      admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id", actor.tenantId).eq("user_id", actor.userId).eq("dimension", "project").maybeSingle(),
    admin.from("sales_order_settlements").select("id,sales_order_id,amount,payment_method,received_at").eq("tenant_id", actor.tenantId).order("received_at", { ascending: false }),
  ]);
  if (projectError || permissionError || scopeResult.error || settlementError) throw new Error("Area kerja laporan biaya penjualan gagal dimuat.");
  const scope = scopeResult.data as { scope_mode?: string; resource_ids?: string[] } | null;
  const projects = broadAccess ? (allProjects ?? []) : scope?.scope_mode === "all" ? (allProjects ?? []) :
    (allProjects ?? []).filter(project => scope?.scope_mode === "selected" && scope.resource_ids?.includes(project.id));
  const projectIds = projects.map(project => project.id);
  const fallbackId = "00000000-0000-0000-0000-000000000000";
  const [{ data: orders, error: orderError }, { data: customers }, { data: items, error: itemError }, { data: expenses, error: expenseError }, { data: closings, error: closingError }, { data: apRows, error: apError }] = await Promise.all([
    admin.from("sales_orders").select("id,code,customer_id,project_id,ba_number,ba_date,received_weight_kg,final_grade_value,final_amount,status").eq("tenant_id", actor.tenantId).eq("status","Selesai").in("project_id", projectIds.length ? projectIds : [fallbackId]).not("ba_date","is",null).order("ba_date",{ascending:false}).limit(1500),
    admin.from("customers").select("id,name").eq("tenant_id", actor.tenantId),
    admin.from("sales_order_expense_items").select("id,sales_order_id,master_code_snapshot,master_name_snapshot,expense_type,final_amount,recipient_name_snapshot,status").eq("tenant_id", actor.tenantId).limit(5000),
    admin.from("expenses").select("id,code,status,amount,paid_amount,paid_at,paid_method,sales_order_expense_item_id").eq("tenant_id", actor.tenantId).eq("ap_version",1).not("sales_order_expense_item_id","is",null).limit(5000),
    admin.from("sales_expense_period_closings").select("id,project_id,period_month,total_paid_amount,voucher_count,component_count,closed_by,closed_at").eq("tenant_id", actor.tenantId).limit(1000),
    admin.from("expenses").select("id,code,expense_date,project_id,sales_order_id,recipient_name,description,amount,status,paid_amount,paid_at,paid_method,created_at").eq("tenant_id", actor.tenantId).eq("ap_version",2).not("sales_order_id","is",null).in("project_id", projectIds.length ? projectIds : [fallbackId]).order("expense_date",{ascending:false}).limit(2000),
  ]);
  if (orderError || itemError || expenseError || closingError || apError) throw new Error("Data laporan biaya penjualan gagal dimuat.");
  const visibleOrderIds = new Set((orders ?? []).map(order => order.id));
  const visibleItems = (items ?? []).filter(item => visibleOrderIds.has(item.sales_order_id));
  const visibleItemIds = new Set(visibleItems.map(item => item.id));
  const visibleExpenses = (expenses ?? []).filter(expense => visibleItemIds.has(expense.sales_order_expense_item_id));
  const visibleClosings = (closings ?? []).filter(closing => projectIds.includes(closing.project_id));
  const apIds = (apRows ?? []).map(row => row.id);
  const apOrderIds = (apRows ?? []).map(row => row.sales_order_id).filter((id): id is string => Boolean(id));
  const [{ data: apLines, error: apLineError }, { data: apPayments, error: apPaymentError }, { data: apCategories, error: apCategoryError }, { data: apOrders, error: apOrderError }] = await Promise.all([
    apIds.length ? admin.from("expense_items").select("id,expense_id,line_number,expense_category_id,description,amount").eq("tenant_id", actor.tenantId).in("expense_id", apIds).order("line_number") : Promise.resolve({data:[],error:null}),
    apIds.length ? admin.from("expense_payments").select("id,expense_id,payment_date,amount,payment_method,payment_reference,status").eq("tenant_id", actor.tenantId).in("expense_id", apIds).order("payment_date",{ascending:false}) : Promise.resolve({data:[],error:null}),
    admin.from("expense_categories").select("id,name").eq("tenant_id", actor.tenantId),
    apOrderIds.length ? admin.from("sales_orders").select("id,code,ba_number,ba_date").eq("tenant_id", actor.tenantId).in("id", apOrderIds) : Promise.resolve({data:[],error:null}),
  ]);
  if (apLineError || apPaymentError || apCategoryError || apOrderError) throw new Error("Rincian atau pembayaran AP gagal dimuat.");
  const apOrderById = new Map((apOrders ?? []).map(order => [order.id, order]));
  const apCategoryById = new Map((apCategories ?? []).map(category => [category.id, category.name]));
  const visibleApDocuments: ReportApDocument[] = (apRows ?? []).map(row => ({
    ...row,
    project: projects.find(project => project.id === row.project_id)?.name ?? "Project",
    ba_code: row.sales_order_id ? (apOrderById.get(row.sales_order_id)?.code ?? "BA tidak tersedia") : null,
    ba_number: row.sales_order_id ? (apOrderById.get(row.sales_order_id)?.ba_number ?? null) : null,
  })) as ReportApDocument[];
  const visibleApLines: ReportApLine[] = (apLines ?? []).map(line => ({
    ...line, category_name: apCategoryById.get(line.expense_category_id) ?? "Kategori tidak tersedia",
  })) as ReportApLine[];
  const visibleApPayments: ReportApPayment[] = (apPayments ?? []) as ReportApPayment[];
  const canClose = actor.tenantRole === "superadmin" || (actor.roles.includes("Cashier") && (overrides ?? []).some(row => row.permission_key === "payment.post" && row.effect === "allow"));
  return <SalesExpenseReport
    orders={(orders ?? []).map(order => ({...order, customer_name:(customers ?? []).find(customer => customer.id === order.customer_id)?.name ?? "Pembeli"})) as ReportBA[]}
    items={visibleItems as ReportItem[]}
    expenses={visibleExpenses as ReportExpense[]}
    apDocuments={visibleApDocuments}
    apLines={visibleApLines}
    apPayments={visibleApPayments}
    settlements={(settlements ?? []).filter(row => projectIds.includes((orders ?? []).find(order => order.id === row.sales_order_id)?.project_id ?? "")) as ReportSettlement[]}
    projects={projects as ReportProject[]}
    closings={visibleClosings as ReportClosing[]}
    canClose={canClose}
    viewerIsCashier={actor.tenantRole === "superadmin" || actor.roles.includes("Cashier")}
  />;
}
