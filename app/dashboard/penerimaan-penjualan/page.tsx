import {requireAnyRole} from "@/lib/auth/authorization";
import {createAdminClient} from "@/lib/supabase/admin";
import ReceiptManager from "./manager";
export const dynamic="force-dynamic";
export const revalidate=0;
export default async function SalesSettlementPage(){
 const actor=await requireAnyRole(["Finance"]);const db=createAdminClient();
 const [{data:orders,error},{data:receipts,error:receiptError},{data:customers},{data:projects}]=await Promise.all([
  db.from("sales_orders").select("id,code,customer_id,project_id,final_amount,pph_amount,initial_ar_amount,due_date,payment_terms_days,received_weight_kg,final_grade_value,final_grade_unit,ba_number,ba_date").eq("tenant_id",actor.tenantId).eq("status","Selesai").not("ba_number","is",null).order("ba_date",{ascending:false}).limit(500),
  db.from("sales_order_receipts").select("id,sales_order_id,amount,received_at,payment_method,payment_reference,notes,evidence_file_name,evidence_storage_path").eq("tenant_id",actor.tenantId).order("received_at",{ascending:false}).limit(2000),
  db.from("customers").select("id,name").eq("tenant_id",actor.tenantId),
  db.from("projects").select("id,code,name").eq("tenant_id",actor.tenantId)
 ]);
 if(error||receiptError)throw new Error("Data AR gagal dimuat. Pastikan migrasi AR sudah diterapkan.");
 const customerMap=new Map((customers??[]).map(x=>[x.id,x.name]));const projectMap=new Map((projects??[]).map(x=>[x.id,x.code+" · "+x.name]));
 const history=await Promise.all((receipts??[]).map(async r=>{const signed=r.evidence_storage_path?await db.storage.from("sales-settlement-evidence").createSignedUrl(r.evidence_storage_path,3600):{data:null};return {...r,evidence_url:signed.data?.signedUrl??null};}));
 const rows=(orders??[]).map(o=>({...o,customer_name:customerMap.get(o.customer_id)??"Pembeli",project_label:projectMap.get(o.project_id)??"Project"}));
 return <ReceiptManager orders={rows} receipts={history}/>;
}
