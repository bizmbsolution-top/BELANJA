"use server";
import {revalidatePath} from "next/cache";
import {requireOwner} from "@/lib/auth/authorization";
import {createAdminClient} from "@/lib/supabase/admin";
type Result={ok:true}|{ok:false;error:string};
const uuid=(v:string)=>/^[0-9a-f-]{36}$/i.test(v);
const TAXES:Record<string,{name:string;type:string;treatment:"add"|"withhold";direction:"output"|"withholding"}>={
 PPN:{name:"Pajak Pertambahan Nilai",type:"PPN",treatment:"add",direction:"output"},
 PPNBM:{name:"Pajak Penjualan atas Barang Mewah",type:"OTHER",treatment:"add",direction:"output"},
 PPH22:{name:"PPh Pasal 22",type:"PPH",treatment:"withhold",direction:"withholding"},
 PPH23:{name:"PPh Pasal 23",type:"PPH",treatment:"withhold",direction:"withholding"},
 "PPH4(2)":{name:"PPh Final Pasal 4 ayat (2)",type:"PPH",treatment:"withhold",direction:"withholding"},
 METERAI:{name:"Bea Meterai",type:"OTHER",treatment:"add",direction:"output"}
};
export async function saveInvoiceDeduction(input:{id?:string;code:string;appliesTo:string[];value:string;notes:string;active:boolean}):Promise<Result>{
 try{
  const actor=await requireOwner();const db=createAdminClient();const code=input.code.trim().toUpperCase();const tax=TAXES[code];const value=Number(input.value);
  if(input.id&&!uuid(input.id))return{ok:false,error:"Komponen tidak valid."};
  if(!tax)return{ok:false,error:"Pilih salah satu dari enam kode pajak yang tersedia."};
  if(!Array.isArray(input.appliesTo)||input.appliesTo.length<1||input.appliesTo.length>2||input.appliesTo.some(x=>!["AR","AP"].includes(x))||new Set(input.appliesTo).size!==input.appliesTo.length)return{ok:false,error:"Pilih minimal satu modul: AR atau AP."};
  if(!Number.isFinite(value)||value<0||(code!=="METERAI"&&value>100))return{ok:false,error:code==="METERAI"?"Nilai Bea Meterai harus berupa nominal rupiah yang valid.":"Nilai pajak persentase harus antara 0 sampai 100."};
  if(typeof input.notes!=="string"||input.notes.trim().length>500)return{ok:false,error:"Keterangan maksimal 500 karakter."};
  const payload={tax_type:tax.type,tax_direction:tax.direction,ar_tax_treatment:tax.treatment,ap_tax_treatment:tax.treatment,applies_to:input.appliesTo,code,name:tax.name,calculation_method:code==="METERAI"?"fixed":"percent",default_value:value,is_active:input.active,sort_order:({PPN:10,PPNBM:20,PPH22:30,PPH23:40,"PPH4(2)":50,METERAI:60} as Record<string,number>)[code],notes:input.notes.trim()||null,updated_at:new Date().toISOString(),updated_by:actor.userId};
  let before:Record<string,unknown>|null=null;
  if(input.id){const {data}=await db.from("sales_invoice_deduction_components").select("*").eq("tenant_id",actor.tenantId).eq("id",input.id).maybeSingle();before=data;
   const {error}=await db.from("sales_invoice_deduction_components").update(payload).eq("tenant_id",actor.tenantId).eq("id",input.id);if(error)return{ok:false,error:error.code==="23505"?"Kode pajak ini sudah terdaftar.":"Master Pajak gagal diperbarui."};
  }else{const {error}=await db.from("sales_invoice_deduction_components").insert({...payload,customer_id:null,created_by:actor.userId});if(error)return{ok:false,error:error.code==="23505"?"Kode pajak ini sudah terdaftar.":"Master Pajak gagal disimpan."};}
  await db.from("audit_logs").insert({tenant_id:actor.tenantId,actor_user_id:actor.userId,action:input.id?"sales.invoice_deduction_updated":"sales.invoice_deduction_created",entity_type:"sales_invoice_deduction_component",entity_id:input.id??null,before_data:before,after_data:payload});
  revalidatePath("/dashboard/potongan-invoice");revalidatePath("/dashboard/penerimaan-penjualan");revalidatePath("/dashboard/pembelian");return{ok:true};
 }catch(e){return{ok:false,error:e instanceof Error?e.message:"Akses Owner diperlukan."};}
}