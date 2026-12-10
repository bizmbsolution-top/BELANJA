"use server";
import {revalidatePath} from "next/cache";
import {requireAnyRole} from "@/lib/auth/authorization";
import {createAdminClient} from "@/lib/supabase/admin";
import {notifyTenantRoles} from "@/lib/notifications/delivery";
type Result={ok:true}|{ok:false;error:string};
const uuid=(v:string)=>/^[0-9a-f-]{36}$/i.test(v);
const BUCKET="sales-settlement-evidence";
export async function recordSalesSettlement(input:{salesOrderId:string;paymentMethod:string;receivedAt:string;paymentReference:string;notes:string;deductions:{componentId:string;amount:string}[]},file:File):Promise<Result>{
 let uploaded:string|null=null;let settlementCreated=false;
 try{
  const actor=await requireAnyRole(["Finance"]);
  if(!uuid(input.salesOrderId))return{ok:false,error:"BA penjualan tidak valid."};
  if(!["Transfer","Tunai"].includes(input.paymentMethod))return{ok:false,error:"Metode penerimaan tidak valid."};
  if(!input.receivedAt||Number.isNaN(Date.parse(input.receivedAt)))return{ok:false,error:"Tanggal penerimaan wajib diisi."};
  if(input.paymentReference.length>120||input.notes.length>500)return{ok:false,error:"Referensi atau catatan terlalu panjang."};
  if(!Array.isArray(input.deductions)||input.deductions.length>30)return{ok:false,error:"Perincian potongan tidak valid."};
  if(!(file instanceof File)||file.size<=0||file.size>10*1024*1024||!["application/pdf","image/jpeg","image/png"].includes(file.type))return{ok:false,error:"Invoice breakdown wajib PDF/JPG/PNG, maksimal 10 MB."};
  const db=createAdminClient();
  const {data:order,error:oe}=await db.from("sales_orders").select("id,status,customer_id,project_id,final_amount,ba_number,ba_date,initial_ar_amount").eq("tenant_id",actor.tenantId).eq("id",input.salesOrderId).maybeSingle();
  if(oe||!order||order.status!=="Selesai"||!order.ba_number||!order.ba_date)return{ok:false,error:"BA final tidak ditemukan atau belum selesai."};
  if(order.initial_ar_amount!==null&&order.initial_ar_amount!==undefined)return{ok:false,error:"BA ini sudah menggunakan modul Piutang. Catat pembayaran melalui Penerimaan Piutang, bukan settlement lama."};
  if(actor.tenantRole!=="superadmin"){
   const {data:permission,error:permissionError}=await db.from("tenant_user_permission_overrides").select("effect").eq("tenant_id",actor.tenantId).eq("user_id",actor.userId).eq("permission_key","payment.post").maybeSingle();
   if(permissionError||permission?.effect!=="allow")return{ok:false,error:"Permission payment.post belum diberikan oleh Superadmin perusahaan."};
   const {data:project,error:projectError}=await db.from("projects").select("id,is_active").eq("tenant_id",actor.tenantId).eq("id",order.project_id).maybeSingle();
   if(projectError||!project?.is_active)return{ok:false,error:"Project tidak aktif atau tidak ditemukan."};
   const {data:scope,error:scopeError}=await db.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id",actor.tenantId).eq("user_id",actor.userId).eq("dimension","project").maybeSingle();
   if(scopeError||!scope)return{ok:false,error:"Area kerja Project belum diatur oleh Superadmin perusahaan."};
   if(scope.scope_mode!=="all"&&!(scope.scope_mode==="selected"&&scope.resource_ids?.includes(order.project_id)))return{ok:false,error:"Project di luar area kerja akun Anda."};
  }
  const {data:existing}=await db.from("sales_order_settlements").select("id").eq("tenant_id",actor.tenantId).eq("sales_order_id",order.id).maybeSingle();
  if(existing)return{ok:false,error:"BA ini sudah memiliki settlement."};
  const componentIds=input.deductions.map(x=>x.componentId);
  if(new Set(componentIds).size!==componentIds.length||componentIds.some(id=>!uuid(id)))return{ok:false,error:"Komponen potongan ganda atau tidak valid."};
  const normalized=input.deductions.map(x=>({component_id:x.componentId,amount:Number(x.amount)}));
  if(normalized.some(x=>!Number.isFinite(x.amount)||x.amount<0))return{ok:false,error:"Nominal potongan harus nol atau lebih."};
  const path=actor.tenantId+"/"+order.id+"/"+crypto.randomUUID()+"_"+file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g,"_").slice(-100);
  const {error:up}=await db.storage.from(BUCKET).upload(path,file,{contentType:file.type,upsert:false});
  if(up)return{ok:false,error:"Invoice breakdown gagal diunggah."};uploaded=path;
  const {data,error}=await db.rpc("record_sales_order_settlement",{p_sales_order_id:order.id,p_actor_user_id:actor.userId,p_payment_method:input.paymentMethod,p_received_at:new Date(input.receivedAt+"+07:00").toISOString(),p_payment_reference:input.paymentReference.trim()||null,p_notes:input.notes.trim()||null,p_deductions:normalized});
  if(error||!data)throw new Error(error?.message??"Settlement gagal disimpan.");settlementCreated=true;
  const {error:updateError}=await db.from("sales_order_settlements").update({evidence_storage_path:path,evidence_file_name:file.name.slice(0,255)}).eq("tenant_id",actor.tenantId).eq("id",data);
  if(updateError)throw new Error("Settlement tersimpan, tetapi metadata invoice gagal dicatat. Hubungi Owner.");
  revalidatePath("/dashboard/penerimaan-penjualan");revalidatePath("/dashboard/laporan-penjualan");revalidatePath("/dashboard/pengeluaran");
  return{ok:true};
 }catch(e){if(uploaded&&!settlementCreated){const db=createAdminClient();await db.storage.from(BUCKET).remove([uploaded]);}return{ok:false,error:e instanceof Error?e.message:"Pencatatan settlement gagal."};}
}

export async function recordSalesOrderReceipt(input:{salesOrderId:string;amount:string;paymentMethod:string;receivedAt:string;paymentReference:string;notes:string;requestId:string},file:File):Promise<Result>{
 let uploaded:string|null=null;let receiptId:string|null=null;let rpcAttempted=false;let rpcConfirmedFailure=false;
 try{
  const actor=await requireAnyRole(["Finance"]);
  if(!uuid(input.salesOrderId)||!uuid(input.requestId))return{ok:false,error:"BA piutang atau ID permintaan tidak valid."};
  const amount=Number(input.amount);
  if(!Number.isFinite(amount)||amount<=0||Math.round(amount*100)!==amount*100)return{ok:false,error:"Nominal penerimaan harus lebih besar dari nol dan maksimal dua angka desimal."};
  if(!["Transfer","Tunai"].includes(input.paymentMethod))return{ok:false,error:"Metode penerimaan tidak valid."};
  if(!input.receivedAt||Number.isNaN(Date.parse(input.receivedAt)))return{ok:false,error:"Tanggal penerimaan wajib diisi."};
  if(input.paymentReference.length>120||input.notes.length>500)return{ok:false,error:"Referensi atau catatan terlalu panjang."};
  if(!(file instanceof File)||file.size<=0||file.size>10*1024*1024||!["application/pdf","image/jpeg","image/png"].includes(file.type))return{ok:false,error:"Bukti penerimaan wajib PDF/JPG/PNG, maksimal 10 MB."};
  const db=createAdminClient();
  if(actor.tenantRole!=="superadmin"){
   const {data:permission,error:permissionError}=await db.from("tenant_user_permission_overrides").select("effect").eq("tenant_id",actor.tenantId).eq("user_id",actor.userId).eq("permission_key","payment.post").maybeSingle();
   if(permissionError||permission?.effect!=="allow")return{ok:false,error:"Permission payment.post belum diberikan oleh Superadmin perusahaan."};
  }
  const {data:order,error:orderError}=await db.from("sales_orders").select("id,project_id,status,initial_ar_amount,ba_number,code").eq("tenant_id",actor.tenantId).eq("id",input.salesOrderId).maybeSingle();
  if(orderError||!order||order.status!=="Selesai")return{ok:false,error:"BA final tidak ditemukan."};
  if(actor.tenantRole!=="superadmin"){
   const {data:project,error:projectError}=await db.from("projects").select("id,is_active").eq("tenant_id",actor.tenantId).eq("id",order.project_id).maybeSingle();
   if(projectError||!project?.is_active)return{ok:false,error:"Project tidak aktif atau tidak ditemukan."};
   const {data:scope,error:scopeError}=await db.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id",actor.tenantId).eq("user_id",actor.userId).eq("dimension","project").maybeSingle();
   if(scopeError||!scope)return{ok:false,error:"Area kerja Project belum diatur oleh Superadmin perusahaan."};
   if(scope.scope_mode!=="all"&&!(scope.scope_mode==="selected"&&scope.resource_ids?.includes(order.project_id)))return{ok:false,error:"Project di luar area kerja akun Anda."};
  }
  const path=actor.tenantId+"/"+order.id+"/"+crypto.randomUUID()+"_"+file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g,"_").slice(-100);
  const {error:uploadError}=await db.storage.from(BUCKET).upload(path,file,{contentType:file.type,upsert:false});
  if(uploadError)return{ok:false,error:"Bukti penerimaan gagal diunggah."};uploaded=path;
  rpcAttempted=true;
  const {data,error}=await db.rpc("record_sales_order_receipt",{
   p_sales_order_id:order.id,p_actor_user_id:actor.userId,p_amount:amount,
   p_received_at:new Date(input.receivedAt+"+07:00").toISOString(),p_payment_method:input.paymentMethod,
   p_payment_reference:input.paymentReference.trim()||null,p_notes:input.notes.trim()||null,
   p_evidence_storage_path:path,p_evidence_file_name:file.name.slice(0,255),p_request_id:input.requestId
  });
  if(error){rpcConfirmedFailure=true;throw new Error(error.message);}
  if(!data)throw new Error("Respons pencatatan belum dapat dipastikan. Jangan kirim pembayaran baru; ulangi permintaan yang sama.");
  receiptId=data as string;
  const {data:storedReceipt,error:storedReceiptError}=await db.from("sales_order_receipts").select("evidence_storage_path").eq("tenant_id",actor.tenantId).eq("id",receiptId).maybeSingle();
  // Do not remove evidence if the verification query itself failed; that could
  // leave a committed receipt pointing at a deleted file.
  if(!storedReceiptError&&storedReceipt&&storedReceipt.evidence_storage_path!==path)await db.storage.from(BUCKET).remove([path]);
  // Best-effort notification: delivery failure must never undo a committed receipt.
  const {data:allReceipts,error:sumError}=await db.from("sales_order_receipts").select("amount").eq("tenant_id",actor.tenantId).eq("sales_order_id",order.id);
  const receivedTotal=sumError?amount:(allReceipts??[]).reduce((sum,row)=>sum+Number(row.amount),0);
  const outstanding=Math.max(0,Number(order.initial_ar_amount??0)-receivedTotal);
  const fmt=(value:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(value);
  await notifyTenantRoles({tenantId:actor.tenantId,actorUserId:actor.userId,recipientRoles:["Sales","Cashier","Finance","Management"],eventKey:"sales.ar_receipt.recorded",title:"Pembayaran pembeli diterima",body:"BA "+(order.ba_number??order.code)+" menerima "+fmt(amount)+". Sisa piutang "+fmt(outstanding)+".",entityType:"sales_order_receipt",entityId:receiptId,projectId:order.project_id,targetPath:"/dashboard/penerimaan-penjualan"});
  revalidatePath("/dashboard/penerimaan-penjualan");revalidatePath("/dashboard/laporan-penjualan");revalidatePath("/dashboard/finance");
  return{ok:true};
 }catch(e){
  // After an ambiguous network failure the RPC may already have committed.
  // Keep the evidence so a retry with the same requestId can safely resolve it.
  if(uploaded&&(!rpcAttempted||rpcConfirmedFailure)){const db=createAdminClient();await db.storage.from(BUCKET).remove([uploaded]);}
  return{ok:false,error:e instanceof Error?e.message:"Pencatatan penerimaan piutang gagal."};
 }
}
