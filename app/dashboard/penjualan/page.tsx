import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import SalesManager, { type SalesPageData } from "./sales-manager";
export default async function PenjualanPage(){
 const actor=await requireAnyRole(["Sales","Warehouse","Management","Cashier","Finance"]);
 const admin=createAdminClient();
 const broad=actor.tenantRole === "superadmin"||actor.activeRole==="Management";
 let projectIds:string[]|null=null;
 if(!broad){const {data:s}=await admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id", actor.tenantId).eq("user_id",actor.userId).eq("dimension","project").maybeSingle();if(!s)projectIds=[];else if(s.scope_mode==="all")projectIds=null;else if(s.scope_mode==="selected")projectIds=s.resource_ids??[];else projectIds=[];}
 let warehouseIds:string[]|null=null;
 if(!broad){const {data:s}=await admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id", actor.tenantId).eq("user_id",actor.userId).eq("dimension","warehouse").maybeSingle();if(!s)warehouseIds=[];else if(s.scope_mode==="all")warehouseIds=null;else if(s.scope_mode==="selected")warehouseIds=s.resource_ids??[];else warehouseIds=[];}
 const [{data:projects},{data:warehouses},{data:mappings},{data:customers},{data:taxOptions},{data:customerTaxLinks}]=await Promise.all([
  admin.from("projects").select("id,code,name").eq("tenant_id", actor.tenantId).eq("is_active",true).order("name"),
  admin.from("warehouses").select("id,code,name").eq("tenant_id", actor.tenantId).eq("is_active",true).order("name"),
  admin.from("warehouse_projects").select("project_id,warehouse_id").eq("tenant_id", actor.tenantId),
  admin.from("customers").select("id,code,name,billing_address,customer_warehouse_addresses(id,label,address,is_active)").eq("tenant_id", actor.tenantId).eq("is_active",true).order("name"),
  // Include both global and customer-specific active AR components. Customer applicability is enforced below via customer_tax_components.
  admin.from("sales_invoice_deduction_components").select("id,code,name,tax_type,tax_direction,ar_tax_treatment,calculation_method,default_value,customer_id").eq("tenant_id",actor.tenantId).eq("is_active",true).contains("applies_to",["AR"]).in("code",["PPN","PPH21","PPH23","PPH4(2)","PPNBM","BM"]).order("sort_order"),
  admin.from("customer_tax_components").select("customer_id,component_id").eq("tenant_id",actor.tenantId)
 ]);
 const taxIdsByCustomer=new Map<string,string[]>();
 for(const link of customerTaxLinks??[])taxIdsByCustomer.set(link.customer_id,[...(taxIdsByCustomer.get(link.customer_id)??[]),link.component_id]);
 const scopedProjects=(projects??[]).filter(p=>projectIds===null||projectIds.includes(p.id));
 const scopedWarehouses=(warehouses??[]).filter(w=>(warehouseIds===null||warehouseIds.includes(w.id))&&(mappings??[]).some(m=>m.warehouse_id===w.id&&scopedProjects.some(p=>p.id===m.project_id)));
 const pids=scopedProjects.map(p=>p.id), wids=scopedWarehouses.map(w=>w.id);
 const {data:lots}=pids.length&&wids.length?await admin.from("inventory_lots").select("id,code,source_receipt_id,project_id,warehouse_id,category_id,supplier_id,initial_weight_kg,grade_value,grade_unit,purchase_price_per_kg,total_purchase_cost,inbound_date,is_problematic,is_cancelled,is_returned").eq("tenant_id", actor.tenantId).in("project_id",pids).in("warehouse_id",wids).order("inbound_date",{ascending:true}):{data:[]};
 const receiptIds=[...new Set((lots??[]).map(l=>l.source_receipt_id))];
 const {data:receipts}=receiptIds.length?await admin.from("purchase_receipts").select("id,status").eq("tenant_id",actor.tenantId).in("id",receiptIds):{data:[]};
 const rejectedReceiptIds=new Set((receipts??[]).filter(r=>["Ditolak","Dibatalkan"].includes(r.status)).map(r=>r.id));
 const eligibleLots=(lots??[]).filter(l=>!l.is_problematic&&!l.is_cancelled&&!l.is_returned&&!rejectedReceiptIds.has(l.source_receipt_id));
 const lotIds=eligibleLots.map(l=>l.id);
 const [{data:movements},{data:suppliers},{data:categories},{data:quarantines}]=await Promise.all([
  lotIds.length?admin.from("inventory_movements").select("lot_id,movement_type,weight_kg").eq("tenant_id", actor.tenantId).in("lot_id",lotIds):Promise.resolve({data:[]}),
  admin.from("suppliers").select("id,name").eq("tenant_id", actor.tenantId),
  admin.from("purchase_categories").select("id,name").eq("tenant_id", actor.tenantId),
  lotIds.length?admin.from("inventory_lot_quarantines").select("lot_id,quarantined_weight_kg,returned_weight_kg,released_weight_kg").eq("tenant_id",actor.tenantId).in("lot_id",lotIds).eq("status","Active"):Promise.resolve({data:[]})
 ]);
 const quarantineByLot=new Map<string,number>();
 for(const q of quarantines??[])quarantineByLot.set(q.lot_id,(quarantineByLot.get(q.lot_id)??0)+Math.max(0,Number(q.quarantined_weight_kg)-Number(q.returned_weight_kg)-Number(q.released_weight_kg)));
 const available=eligibleLots.map(l=>({...l,available_weight_kg:Math.max(0,(movements??[]).filter(m=>m.lot_id===l.id).reduce((sum,m)=>sum+(["issue","transfer_out","sale_dispatch","purchase_return"].includes(m.movement_type)?-1:1)*Number(m.weight_kg),0)-(quarantineByLot.get(l.id)??0))})).filter(l=>l.available_weight_kg>0.0001);
 let orderQuery=admin.from("sales_orders").select("*").eq("tenant_id", actor.tenantId).order("created_at",{ascending:false}).limit(300);
 if(projectIds!==null)orderQuery=orderQuery.in("project_id",projectIds.length?projectIds:["00000000-0000-0000-0000-000000000000"]);
 const {data:orders}=await orderQuery;
 const orderIds=(orders??[]).map(o=>o.id);
 const {data:allocations}=orderIds.length?await admin.from("sales_order_lot_allocations").select("*").eq("tenant_id", actor.tenantId).in("sales_order_id",orderIds):{data:[]};
 const visibleOrderIds=new Set((orders??[]).filter(o=>(allocations??[]).filter(a=>a.sales_order_id===o.id).every(a=>warehouseIds===null||warehouseIds.includes(a.source_warehouse_id))).map(o=>o.id));
 const visibleOrders=(orders??[]).filter(o=>visibleOrderIds.has(o.id));
 const {data:documents}=visibleOrders.length?await admin.from("sales_order_documents").select("*").eq("tenant_id", actor.tenantId).in("sales_order_id",visibleOrders.map(o=>o.id)): {data:[]};
 const {data:receiptDrafts}=visibleOrders.length?await admin.from("sales_order_receipt_drafts").select("sales_order_id,received_weight_kg,final_grade_value,final_grade_unit,final_price_per_kg,ba_number,ba_date,discrepancy_notes,payment_terms_days,updated_at").eq("tenant_id",actor.tenantId).in("sales_order_id",visibleOrders.map(o=>o.id)): {data:[]};
 const signedDocuments=await Promise.all((documents??[]).map(async doc=>{const {data}=await admin.storage.from("sales-buyer-ba-evidence").createSignedUrl(doc.storage_path,3600);return {...doc,signed_url:data?.signedUrl??null};}));

 const data:SalesPageData={actorRoles:actor.tenantRole === "superadmin"?["Superadmin"]:actor.activeRole?[actor.activeRole]:[],projects:scopedProjects,warehouses:scopedWarehouses,warehouseProjects:mappings??[],customers:(customers??[]).map(c=>({...c,tax_component_ids:taxIdsByCustomer.get(c.id)??[],warehouse_addresses:(c.customer_warehouse_addresses??[]).filter(a=>a.is_active)})),lots:eligibleLots.map(l=>({...l,available_weight_kg:available.find(a=>a.id===l.id)?.available_weight_kg??0,category_name:(categories??[]).find(c=>c.id===l.category_id)?.name??"—",supplier_name:(suppliers??[]).find(s=>s.id===l.supplier_id)?.name??"—"})),orders:visibleOrders,allocations:(allocations??[]).filter(a=>visibleOrderIds.has(a.sales_order_id)),documents:signedDocuments,receiptDrafts:receiptDrafts??[],categories:categories??[],suppliers:suppliers??[],taxOptions:taxOptions??[]};
 return <SalesManager data={data}/>;
}
