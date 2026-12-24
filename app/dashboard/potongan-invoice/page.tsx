import { requireOwner } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import DeductionMaster from "./manager";
export const dynamic="force-dynamic";
export default async function TaxMasterPage(){
 const context = await requireOwner();
 const db=createAdminClient();
 const {data:components,error}=await db.from("sales_invoice_deduction_components")
  .select("id,customer_id,code,name,tax_type,tax_direction,ar_tax_treatment,ap_tax_treatment,applies_to,calculation_method,default_value,is_active,sort_order,notes")
  .eq("tenant_id",context.tenantId).in("code",["PPN","PPNBM","PPH22","PPH23","PPH4(2)","METERAI"]).order("sort_order").order("name");
 if(error){console.error("[Master Pajak] Supabase query failed",{code:error.code,message:error.message,details:error.details,hint:error.hint});throw new Error("Master Pajak gagal dimuat.");}
 return <DeductionMaster components={components??[]}/>;
}
