"use server";
import { revalidatePath } from "next/cache";
import { createHash } from "node:crypto";
import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import { notifyTenantRoles } from "@/lib/notifications/delivery";
type Result={ok:true;id?:string}|{ok:false;error:string};
const uuid=(v:string)=>/^[0-9a-f-]{36}$/i.test(v);
async function canWrite(userId:string,isOwner:boolean,tenantId:string|null){if(isOwner)return true;const {data,error}=await createAdminClient().from("tenant_user_permission_overrides").select("effect").eq("tenant_id",tenantId).eq("user_id",userId).eq("permission_key","transaction.post_recognition").maybeSingle();return !error&&data?.effect==="allow";}
async function assertScope(userId:string,projectId:string,warehouseIds:string[],isOwner:boolean,roles:string[],tenantId:string|null){
 if(isOwner||roles.includes("Management"))return;
 const admin=createAdminClient();
 const {data:ps,error:pe}=await admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id",tenantId).eq("user_id",userId).eq("dimension","project").maybeSingle();
 if(pe||!ps)throw new Error("Area kerja Project belum diatur oleh Superadmin perusahaan.");
 if(ps.scope_mode!=="all"&&(ps.scope_mode!=="selected"||!ps.resource_ids?.includes(projectId)))throw new Error("Project di luar area kerja akun Anda.");
 const {data:ws,error:we}=await admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id",tenantId).eq("user_id",userId).eq("dimension","warehouse").maybeSingle();
 if(we||!ws)throw new Error("Area kerja Warehouse belum diatur oleh Superadmin perusahaan.");
 if(ws.scope_mode!=="all"&&(ws.scope_mode!=="selected"||warehouseIds.some(id=>!ws.resource_ids?.includes(id))))throw new Error("Salah satu Warehouse di luar area kerja akun Anda.");
}
export async function createSalesDraft(input:{customerId:string;projectId:string;deliveryAddressId:string;salePricePerKg:string;notes:string;taxComponentIds:string[];allocations:{lotId:string;weightKg:string}[]}):Promise<Result>{
 try{
  const actor=await requireAnyRole(["Sales"]);
  if(actor.tenantRole !== "superadmin" && actor.activeRole !== "Sales")return{ok:false,error:"Pilih Mode Kerja Sales untuk membuat transaksi."};
  if(!(await canWrite(actor.userId,actor.tenantRole === "superadmin",actor.tenantId)))return{ok:false,error:"Permission transaksi belum diberikan oleh Superadmin perusahaan."};
  if(!uuid(input.customerId)||!uuid(input.projectId)||!uuid(input.deliveryAddressId))return{ok:false,error:"Pilih Pelanggan, Project, dan Alamat Gudang tujuan pengiriman."};
  const price=Number(input.salePricePerKg);if(!Number.isFinite(price)||price<=0)return{ok:false,error:"Harga jual per kg harus lebih besar dari nol."};
  if(!Array.isArray(input.allocations)||!input.allocations.length||input.allocations.length>100)return{ok:false,error:"Pilih minimal satu Lot."};
  const allocations=input.allocations.map(a=>({lotId:a.lotId,weightKg:Number(a.weightKg)}));
  if(allocations.some(a=>!uuid(a.lotId)||!Number.isFinite(a.weightKg)||a.weightKg<=0)||new Set(allocations.map(a=>a.lotId)).size!==allocations.length)return{ok:false,error:"Periksa pilihan Lot dan berat yang dialokasikan."};
  const taxIds=[...new Set(input.taxComponentIds??[])];if(taxIds.length>10||taxIds.some(id=>!uuid(id)))return{ok:false,error:"Pilihan pajak transaksi tidak valid."};
  const admin=createAdminClient();
  if(taxIds.length){
   const {data:validTaxes,error:taxError}=await admin.from("sales_invoice_deduction_components").select("id").eq("tenant_id",actor.tenantId).eq("is_active",true).contains("applies_to",["AR"]).is("customer_id",null).in("code",["PPN","PPH21","PPH23","PPH4(2)","PPNBM","BM"]).in("id",taxIds).in("ar_tax_treatment",["add","withhold"]);
   if(taxError||(validTaxes??[]).length!==taxIds.length)return{ok:false,error:"Pajak yang dipilih harus aktif, berlaku untuk AR, dan tersedia pada Master Pajak perusahaan."};
  }
  const lotIds=allocations.map(a=>a.lotId);
  const {data:lots,error}=await admin.from("inventory_lots").select("id,project_id,warehouse_id,source_receipt_id,is_problematic,is_cancelled,is_returned").eq("tenant_id",actor.tenantId).in("id",lotIds);
  if(error||!lots||lots.length!==lotIds.length)return{ok:false,error:"Data Lot tidak ditemukan."};
  const receiptIds=[...new Set(lots.map(l=>l.source_receipt_id))];
  const {data:receipts,error:receiptError}=await admin.from("purchase_receipts").select("id,status").eq("tenant_id",actor.tenantId).in("id",receiptIds);
  const rejectedReceiptIds=new Set((receipts??[]).filter(r=>["Ditolak","Dibatalkan"].includes(r.status)).map(r=>r.id));
  if(receiptError||lots.some(l=>l.is_problematic||l.is_cancelled||l.is_returned||rejectedReceiptIds.has(l.source_receipt_id))) {
    return{ok:false,error:"Lot berstatus Karantina/Reject, Dibatalkan, atau sudah di-Return tidak dapat ditambahkan ke Penjualan. Muat ulang daftar Lot."};
  }
  const warehouseIds=[...new Set(lots.map(l=>l.warehouse_id))];
  if(lots.some(l=>l.project_id!==input.projectId))return{ok:false,error:"Semua Lot harus berasal dari Project yang sama."};
  await assertScope(actor.userId,input.projectId,warehouseIds,actor.tenantRole === "superadmin",actor.activeRole ? [actor.activeRole] : [],actor.tenantId);
  const {data:deliveryAddress,error:addressError}=await admin.from("customer_warehouse_addresses").select("id,customer_id,label,address").eq("tenant_id",actor.tenantId).eq("id",input.deliveryAddressId).eq("customer_id",input.customerId).eq("is_active",true).maybeSingle();
  if(addressError||!deliveryAddress)return{ok:false,error:"Alamat Gudang tidak ditemukan pada Master Pelanggan yang dipilih."};
  const destinationSnapshot=`${deliveryAddress.label} — ${deliveryAddress.address}`;
  const {data,error:rpcError}=await admin.rpc("create_sales_draft_with_audit",{
   p_actor_user_id:actor.userId,p_customer_id:input.customerId,p_project_id:input.projectId,
   p_destination:destinationSnapshot,p_sale_price_per_kg:price,p_notes:input.notes?.trim()||null,
   p_allocations:allocations.map(a=>({lot_id:a.lotId,weight_kg:a.weightKg})),p_tax_component_ids:taxIds
  });
  if(rpcError||!data)return{ok:false,error:rpcError?.message?.includes("available Lot stock")?"Berat melebihi stok Lot yang tersedia. Muat ulang data Persediaan.":rpcError?.message??"Draft Penjualan gagal disimpan."};
  revalidatePath("/dashboard/penjualan");revalidatePath("/dashboard/persediaan");return{ok:true,id:data as string};
 }catch(error){return{ok:false,error:error instanceof Error?error.message:"Draft Penjualan gagal disimpan."};}
}

export async function updateSalesDraft(input:{salesOrderId:string;customerId:string;projectId:string;deliveryAddressId:string;salePricePerKg:string;notes:string;taxComponentIds:string[];allocations:{lotId:string;weightKg:string}[]}):Promise<Result>{
 try{
  const actor=await requireAnyRole(["Sales"]);
  if(actor.tenantRole!=="superadmin"&&actor.activeRole!=="Sales")return{ok:false,error:"Pilih Mode Kerja Sales untuk mengubah Draft."};
  if(!uuid(input.salesOrderId)||!uuid(input.customerId)||!uuid(input.projectId)||!uuid(input.deliveryAddressId))return{ok:false,error:"Data Draft, Pelanggan, Project, atau alamat tidak valid."};
  if(!(await canWrite(actor.userId,actor.tenantRole==="superadmin",actor.tenantId)))return{ok:false,error:"Permission transaksi belum diberikan oleh Superadmin perusahaan."};
  const price=Number(input.salePricePerKg);if(!Number.isFinite(price)||price<=0)return{ok:false,error:"Harga jual per kg harus lebih besar dari nol."};
  if(!Array.isArray(input.allocations)||!input.allocations.length||input.allocations.length>100)return{ok:false,error:"Pilih minimal satu Lot."};
  const allocations=input.allocations.map(x=>({lotId:x.lotId,weightKg:Number(x.weightKg)}));
  if(allocations.some(x=>!uuid(x.lotId)||!Number.isFinite(x.weightKg)||x.weightKg<=0)||new Set(allocations.map(x=>x.lotId)).size!==allocations.length)return{ok:false,error:"Periksa pilihan Lot dan berat yang dialokasikan."};
  const taxIds=[...new Set(input.taxComponentIds??[])];if(taxIds.length>10||taxIds.some(id=>!uuid(id)))return{ok:false,error:"Pilihan pajak transaksi tidak valid."};
  const admin=createAdminClient();
  const {data:order,error:oe}=await admin.from("sales_orders").select("id,status").eq("tenant_id",actor.tenantId).eq("id",input.salesOrderId).maybeSingle();
  if(oe||!order)return{ok:false,error:"Draft Penjualan tidak ditemukan."};
  if(order.status!=="Draft")return{ok:false,error:"Draft yang sudah dikonfirmasi barang keluar tidak dapat diubah."};
  if(taxIds.length){const {data:validTaxes,error:te}=await admin.from("sales_invoice_deduction_components").select("id").eq("tenant_id",actor.tenantId).eq("is_active",true).contains("applies_to",["AR"]).is("customer_id",null).in("code",["PPN","PPH21","PPH23","PPH4(2)","PPNBM","BM"]).in("id",taxIds).in("ar_tax_treatment",["add","withhold"]);if(te||(validTaxes??[]).length!==taxIds.length)return{ok:false,error:"Pajak yang dipilih harus aktif dan tersedia pada Master Pajak perusahaan."};}
  const lotIds=allocations.map(x=>x.lotId);const {data:lots,error:le}=await admin.from("inventory_lots").select("id,project_id,warehouse_id,source_receipt_id,is_problematic,is_cancelled,is_returned").eq("tenant_id",actor.tenantId).in("id",lotIds);
  if(le||!lots||lots.length!==lotIds.length)return{ok:false,error:"Data Lot tidak ditemukan."};
  if(lots.some(l=>l.project_id!==input.projectId||l.is_problematic||l.is_cancelled||l.is_returned))return{ok:false,error:"Lot harus berasal dari Project yang sama dan berstatus layak jual."};
  const receiptIds=[...new Set(lots.map(l=>l.source_receipt_id))];const {data:receipts,error:re}=await admin.from("purchase_receipts").select("id,status").eq("tenant_id",actor.tenantId).in("id",receiptIds);
  if(re||(receipts??[]).some(r=>["Ditolak","Dibatalkan"].includes(r.status)))return{ok:false,error:"Lot dari penerimaan Reject atau Dibatalkan tidak dapat dijual."};
  await assertScope(actor.userId,input.projectId,[...new Set(lots.map(l=>l.warehouse_id))],actor.tenantRole==="superadmin",actor.roles,actor.tenantId);
  const {data:address,error:ae}=await admin.from("customer_warehouse_addresses").select("id,label,address").eq("tenant_id",actor.tenantId).eq("id",input.deliveryAddressId).eq("customer_id",input.customerId).eq("is_active",true).maybeSingle();
  if(ae||!address)return{ok:false,error:"Alamat Gudang tidak ditemukan pada Master Pelanggan yang dipilih."};
  const {data,error}=await admin.rpc("update_sales_draft_with_audit",{p_sales_order_id:input.salesOrderId,p_actor_user_id:actor.userId,p_customer_id:input.customerId,p_project_id:input.projectId,p_destination:`${address.label} — ${address.address}`,p_sale_price_per_kg:price,p_notes:input.notes?.trim()||null,p_allocations:allocations.map(x=>({lot_id:x.lotId,weight_kg:x.weightKg})),p_tax_component_ids:taxIds});
  if(error||!data)return{ok:false,error:error?.message?.includes("available Lot stock")?"Berat melebihi stok Lot yang tersedia. Draft tidak diubah.":error?.message??"Draft Penjualan gagal diperbarui."};
  revalidatePath("/dashboard/penjualan");revalidatePath("/dashboard/persediaan");return{ok:true,id:data as string};
 }catch(error){return{ok:false,error:error instanceof Error?error.message:"Draft Penjualan gagal diperbarui."};}
}

export async function confirmSalesDispatch(salesOrderId:string):Promise<Result>{
 try{
  const actor=await requireAnyRole(["Sales","Warehouse"]);
  if(actor.tenantRole !== "superadmin" && !["Sales","Warehouse"].includes(actor.activeRole ?? ""))return{ok:false,error:"Pilih Mode Kerja Sales atau Warehouse untuk mengonfirmasi barang keluar."};
  if(!uuid(salesOrderId))return{ok:false,error:"Transaksi penjualan tidak valid."};
  if(!(await canWrite(actor.userId,actor.tenantRole === "superadmin",actor.tenantId)))return{ok:false,error:"Permission transaksi belum diberikan oleh Superadmin perusahaan."};
  const admin=createAdminClient();
  const {data:order,error:orderError}=await admin.from("sales_orders").select("id,project_id,status,customer_id").eq("tenant_id",actor.tenantId).eq("id",salesOrderId).maybeSingle();
  if(orderError||!order)return{ok:false,error:"Transaksi penjualan tidak ditemukan."};
  if(order.status!=="Draft")return{ok:false,error:"Hanya Draft yang dapat dikonfirmasi keluar."};
  const {data:allocations,error:allocationError}=await admin.from("sales_order_lot_allocations").select("source_warehouse_id").eq("tenant_id",actor.tenantId).eq("sales_order_id",salesOrderId);
  if(allocationError||!allocations?.length)return{ok:false,error:"Daftar Lot penjualan tidak ditemukan."};
  const warehouseIds=[...new Set(allocations.map(a=>a.source_warehouse_id))];
  await assertScope(actor.userId,order.project_id,warehouseIds,actor.tenantRole === "superadmin",actor.roles,actor.tenantId);
  const {data,error}=await admin.rpc("confirm_sales_dispatch_with_audit",{p_sales_order_id:salesOrderId,p_actor_user_id:actor.userId});
  if(error||!data)return{ok:false,error:error?.message?.includes("available Lot stock")?"Stok Lot tidak lagi mencukupi. Muat ulang data Persediaan.":error?.message??"Konfirmasi barang keluar gagal."};
  await notifyTenantRoles({tenantId:actor.tenantId,actorUserId:actor.userId,recipientRoles:["Sales","Warehouse","Cashier","Finance","Management"],eventKey:"sales.goods_dispatched_from_stock",title:"Barang Keluar dari Gudang Stok",body:"Barang penjualan telah dikonfirmasi keluar dari gudang stok dan dalam proses pengiriman ke gudang pembeli.",entityType:"sales_order",entityId:order.id,projectId:order.project_id,targetPath:"/dashboard/penjualan"});
  revalidatePath("/dashboard/penjualan");revalidatePath("/dashboard/persediaan");
  return{ok:true,id:data as string};
 }catch(error){return{ok:false,error:error instanceof Error?error.message:"Konfirmasi barang keluar gagal."};}
}

export async function saveSalesReceiptDraft(input:{salesOrderId:string;receivedWeightKg:string;finalGradeValue:string;finalGradeUnit:string;finalPricePerKg:string;baNumber:string;baDate:string;discrepancyNotes:string;paymentTermsDays:string},photoFiles:File[]=[],photoNotes:string[]=[]):Promise<Result>{
 try{
  const actor=await requireAnyRole(["Sales"]);
  if(actor.tenantRole !== "superadmin" && actor.activeRole !== "Sales")return{ok:false,error:"Pilih Mode Kerja Sales untuk menyimpan draft penerimaan."};
  if(!uuid(input.salesOrderId))return{ok:false,error:"Transaksi penjualan tidak valid."};
  if(!(await canWrite(actor.userId,actor.tenantRole === "superadmin",actor.tenantId)))return{ok:false,error:"Permission transaksi belum diberikan oleh Superadmin perusahaan."};
  const weight=Number(input.receivedWeightKg);
  if(!Number.isFinite(weight)||weight<=0)return{ok:false,error:"Isi berat bersih yang benar-benar diterima pembeli untuk menyimpan draft."};
  const gradeText=input.finalGradeValue.trim(),priceText=input.finalPricePerKg.replace(/[^0-9]/g,"").trim();
  const grade=gradeText===""?null:Number(gradeText),price=priceText===""?null:Number(priceText);
  if(grade!==null&&(!Number.isFinite(grade)||grade<0))return{ok:false,error:"Kadar akhir harus berupa angka nol atau lebih."};
  if(price!==null&&(!Number.isFinite(price)||price<=0))return{ok:false,error:"Harga final harus lebih besar dari nol."};
  const topText=input.paymentTermsDays.trim(),top=topText===""?null:Number(topText);
  if(top!==null&&(!Number.isInteger(top)||top<0||top>3650))return{ok:false,error:"TOP harus berupa bilangan bulat 0 sampai 3650 hari."};
  const baNumber=input.baNumber.trim()||null,baDate=input.baDate.trim()||null,unit=input.finalGradeUnit.trim()||null,notes=input.discrepancyNotes.trim()||null;
  if(baNumber&&baNumber.length>100||unit&&unit.length>20||notes&&notes.length>1000)return{ok:false,error:"Periksa panjang nomor BA, satuan kadar, atau catatan."};
  if(baDate&&!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(baDate))return{ok:false,error:"Tanggal BA tidak valid."};
  if(photoFiles.length>8)return{ok:false,error:"Maksimal 8 foto bukti penerimaan dalam satu kali simpan."};
  if(photoNotes.length!==photoFiles.length||photoNotes.some(note=>note.length>500))return{ok:false,error:"Catatan foto tidak valid atau melebihi 500 karakter."};
  if(photoFiles.some(file=>!(file instanceof File)||file.size<=0||file.size>MAX_BA_FILE||!["image/jpeg","image/png"].includes(file.type)))return{ok:false,error:"Foto penerimaan harus JPG/PNG dan maksimal 10 MB per foto."};
  const admin=createAdminClient();
  const {data:order,error:oe}=await admin.from("sales_orders").select("id,tenant_id,project_id,status,dispatched_weight_kg").eq("tenant_id",actor.tenantId).eq("id",input.salesOrderId).maybeSingle();
  if(oe||!order||order.status!=="Dikirim")return{ok:false,error:"Draft penerimaan hanya dapat disimpan untuk penjualan berstatus Dikirim."};
  if(weight>Number(order.dispatched_weight_kg))return{ok:false,error:"Berat diterima tidak boleh melebihi berat yang dikirim."};
  const {data:allocs,error:ae}=await admin.from("sales_order_lot_allocations").select("source_warehouse_id").eq("tenant_id",actor.tenantId).eq("sales_order_id",order.id);
  if(ae||!allocs?.length)return{ok:false,error:"Alokasi Lot transaksi tidak ditemukan."};
  await assertScope(actor.userId,order.project_id,[...new Set(allocs.map(a=>a.source_warehouse_id))],actor.tenantRole === "superadmin",actor.roles,actor.tenantId);
  const {error}=await admin.from("sales_order_receipt_drafts").upsert({
   tenant_id:actor.tenantId,sales_order_id:order.id,received_weight_kg:weight,
   final_grade_value:grade,final_grade_unit:unit,final_price_per_kg:price,
   ba_number:baNumber,ba_date:baDate,discrepancy_notes:notes,payment_terms_days:top,
   updated_by:actor.userId,updated_at:new Date().toISOString()
  },{onConflict:"tenant_id,sales_order_id"});
  if(error)return{ok:false,error:error.message};
  const uploadedPaths:string[]=[];
  try{
   const photoRows=[];
   const {data:existingPhotos,error:existingPhotosError}=await admin.from("sales_order_documents").select("storage_path").eq("tenant_id",actor.tenantId).eq("sales_order_id",order.id).eq("document_type","buyer_receipt_photo");
   if(existingPhotosError)throw new Error("Bukti foto penerimaan sebelumnya gagal diperiksa.");
   const knownHashes=new Set<string>();
   for(const existing of existingPhotos??[]){
    const {data:blob}=await admin.storage.from(BA_BUCKET).download(existing.storage_path);
    if(blob){const bytes=Buffer.from(await blob.arrayBuffer());knownHashes.add(createHash("sha256").update(bytes).digest("hex"));}
   }
   for(let i=0;i<photoFiles.length;i++){
    const file=photoFiles[i];
    const bytes=Buffer.from(await file.arrayBuffer());
    const hash=createHash("sha256").update(bytes).digest("hex");
    if(knownHashes.has(hash))continue;
    knownHashes.add(hash);
    const safeName=file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g,"_").slice(-100)||"foto-penerimaan.jpg";
    const path=actor.tenantId+"/"+order.id+"/receipt_"+crypto.randomUUID()+"_"+safeName;
    const {error:uploadError}=await admin.storage.from(BA_BUCKET).upload(path,file,{contentType:file.type,upsert:false});
    if(uploadError)throw new Error("Salah satu foto penerimaan gagal diunggah. Draft data tetap tersimpan; silakan coba unggah ulang foto tersebut.");
    uploadedPaths.push(path);
    photoRows.push({tenant_id:actor.tenantId,sales_order_id:order.id,document_type:"buyer_receipt_photo",storage_path:path,file_name:file.name.slice(0,255),mime_type:file.type,file_size:file.size,description:photoNotes[i]?.trim()||null,created_by:actor.userId});
   }
   if(photoRows.length){
    const {error:photoError}=await admin.from("sales_order_documents").insert(photoRows);
    if(photoError)throw new Error("Foto terunggah, tetapi pencatatan bukti gagal. Silakan simpan ulang.");
   }
  }catch(photoError){
   if(uploadedPaths.length)await admin.storage.from(BA_BUCKET).remove(uploadedPaths);
   return{ok:false,error:photoError instanceof Error?photoError.message:"Foto penerimaan gagal disimpan."};
  }
  revalidatePath("/dashboard/penjualan");
  return{ok:true,id:order.id};
 }catch(error){return{ok:false,error:error instanceof Error?error.message:"Draft penerimaan gagal disimpan."};}
}

export async function deleteSalesReceiptPhoto(input:{salesOrderId:string;documentId:string}):Promise<Result>{
 try{
  const actor=await requireAnyRole(["Sales"]);
  if(actor.tenantRole!=="superadmin"&&actor.activeRole!=="Sales")return{ok:false,error:"Pilih Mode Kerja Sales untuk menghapus foto draft penerimaan."};
  if(!uuid(input.salesOrderId)||!uuid(input.documentId))return{ok:false,error:"Referensi foto penerimaan tidak valid."};
  if(!(await canWrite(actor.userId,actor.tenantRole==="superadmin",actor.tenantId)))return{ok:false,error:"Permission transaksi belum diberikan oleh Superadmin perusahaan."};
  const admin=createAdminClient();
  const {data:order,error:oe}=await admin.from("sales_orders").select("id,project_id,status,customer_id").eq("tenant_id",actor.tenantId).eq("id",input.salesOrderId).maybeSingle();
  if(oe||!order||order.status!=="Dikirim")return{ok:false,error:"Foto hanya dapat dihapus selama penerimaan masih berupa draft."};
  const {data:allocs,error:ae}=await admin.from("sales_order_lot_allocations").select("source_warehouse_id").eq("tenant_id",actor.tenantId).eq("sales_order_id",order.id);
  if(ae||!allocs?.length)return{ok:false,error:"Alokasi Lot transaksi tidak ditemukan."};
  await assertScope(actor.userId,order.project_id,[...new Set(allocs.map(x=>x.source_warehouse_id))],actor.tenantRole==="superadmin",actor.roles,actor.tenantId);
  const {data:doc,error:de}=await admin.from("sales_order_documents").select("id,storage_path").eq("tenant_id",actor.tenantId).eq("sales_order_id",order.id).eq("id",input.documentId).eq("document_type","buyer_receipt_photo").maybeSingle();
  if(de||!doc)return{ok:false,error:"Foto bukti penerimaan tidak ditemukan."};
  const {error:storageError}=await admin.storage.from(BA_BUCKET).remove([doc.storage_path]);
  if(storageError)return{ok:false,error:"File foto gagal dihapus dari penyimpanan."};
  const {error:deleteError}=await admin.from("sales_order_documents").delete().eq("tenant_id",actor.tenantId).eq("id",doc.id);
  if(deleteError)return{ok:false,error:"File terhapus, tetapi catatan foto gagal diperbarui. Muat ulang halaman."};
  revalidatePath("/dashboard/penjualan");
  return{ok:true,id:doc.id};
 }catch(error){return{ok:false,error:error instanceof Error?error.message:"Foto penerimaan gagal dihapus."};}
}

const BA_BUCKET="sales-buyer-ba-evidence";
const MAX_BA_FILE=10*1024*1024;
export async function finalizeSalesOrder(input:{salesOrderId:string;receivedWeightKg:string;finalGradeValue:string;finalGradeUnit:string;finalPricePerKg:string;baNumber:string;baDate:string;discrepancyNotes:string;paymentTermsDays:string},file:File):Promise<Result>{
 let uploadedPath:string|null=null;
 let cleanupTenantId:string|null=null;
 let rpcAttempted=false;
 let rpcConfirmedFailure=false;
 try{
  const actor=await requireAnyRole(["Sales"]);
  if(actor.tenantRole !== "superadmin" && actor.activeRole !== "Sales")return{ok:false,error:"Pilih Mode Kerja Sales untuk finalisasi penjualan."};
  cleanupTenantId=actor.tenantId;
  if(!uuid(input.salesOrderId))return{ok:false,error:"Transaksi penjualan tidak valid."};
  if(!(await canWrite(actor.userId,actor.tenantRole === "superadmin",actor.tenantId)))return{ok:false,error:"Permission transaksi belum diberikan oleh Superadmin perusahaan."};
  const weight=Number(input.receivedWeightKg),grade=Number(input.finalGradeValue),price=Number(input.finalPricePerKg);
  if(!Number.isFinite(weight)||weight<=0||!Number.isFinite(grade)||grade<0||!Number.isFinite(price)||price<=0)return{ok:false,error:"Berat, kadar, dan harga final harus valid."};
  const paymentTermsDays=Number(input.paymentTermsDays);if(!Number.isInteger(paymentTermsDays)||paymentTermsDays<0||paymentTermsDays>3650)return{ok:false,error:"TOP harus berupa bilangan bulat 0 sampai 3650 hari."};
  if(!input.baNumber.trim()||input.baNumber.trim().length>100||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(input.baDate)||!input.finalGradeUnit.trim()||input.finalGradeUnit.length>20||input.discrepancyNotes.length>1000)return{ok:false,error:"Lengkapi nomor/tanggal BA dan satuan kadar."};
  if(!(file instanceof File)||file.size<=0||file.size>MAX_BA_FILE||!["application/pdf","image/jpeg","image/png"].includes(file.type))return{ok:false,error:"Lampiran BA wajib PDF, JPG, atau PNG, maksimal 10 MB."};
  const admin=createAdminClient();
  const {data:order,error:oe}=await admin.from("sales_orders").select("id,project_id,status,customer_id,selected_ar_tax_component_ids").eq("tenant_id",actor.tenantId).eq("id",input.salesOrderId).maybeSingle();
  if(oe||!order||order.status!=="Dikirim")return{ok:false,error:"Hanya transaksi Dikirim yang dapat difinalisasi."};
  const taxIds=[...new Set((order.selected_ar_tax_component_ids??[]) as string[])];
  if(taxIds.length>10||taxIds.some(id=>!uuid(id)))return{ok:false,error:"Pilihan pajak transaksi tidak valid."};
  if(taxIds.length){
   const {data:components,error:componentError}=await admin.from("sales_invoice_deduction_components").select("id,code,ar_tax_treatment,customer_id").eq("tenant_id",actor.tenantId).eq("is_active",true).contains("applies_to",["AR"]).is("customer_id",null).in("code",["PPN","PPH21","PPH23","PPH4(2)","PPNBM","BM"]).in("id",taxIds);
   if(componentError||(components??[]).length!==taxIds.length||(components??[]).some(x=>!["add","withhold"].includes(x.ar_tax_treatment)||x.customer_id!==null))return{ok:false,error:"Pajak yang dipilih harus aktif dan tersedia pada Master Pajak perusahaan."};
  }
  const {data:allocs,error:ae}=await admin.from("sales_order_lot_allocations").select("source_warehouse_id").eq("tenant_id",actor.tenantId).eq("sales_order_id",order.id);
  if(ae||!allocs?.length)return{ok:false,error:"Alokasi Lot transaksi tidak ditemukan."};
  await assertScope(actor.userId,order.project_id,[...new Set(allocs.map(a=>a.source_warehouse_id))],actor.tenantRole === "superadmin",actor.roles,actor.tenantId);
  const path=actor.tenantId+"/"+order.id+"/"+crypto.randomUUID()+"_"+file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g,"_").slice(-100);
  const {error:uploadError}=await admin.storage.from(BA_BUCKET).upload(path,file,{contentType:file.type,upsert:false});
  if(uploadError)return{ok:false,error:"Dokumen BA gagal diunggah."};
  uploadedPath=path;
  const {error:docError}=await admin.from("sales_order_documents").insert({tenant_id:actor.tenantId,sales_order_id:order.id,document_type:"buyer_ba",storage_path:path,file_name:file.name.slice(0,255),mime_type:file.type,file_size:file.size,created_by:actor.userId});
  if(docError)throw new Error("Pencatatan dokumen BA gagal.");
  rpcAttempted=true;
  const {data,error}=await admin.rpc("finalize_sales_order_with_audit",{
   p_sales_order_id:order.id,p_actor_user_id:actor.userId,p_received_weight_kg:weight,
   p_final_grade_value:grade,p_final_grade_unit:input.finalGradeUnit.trim(),
   p_final_price_per_kg:price,p_ba_number:input.baNumber.trim(),p_ba_date:input.baDate,
   p_discrepancy_notes:input.discrepancyNotes.trim()||null,p_payment_terms_days:paymentTermsDays,
   p_tax_component_ids:taxIds
  });
  if(error){rpcConfirmedFailure=true;throw new Error(error.message);}
  if(!data)throw new Error("Respons finalisasi belum dapat dipastikan. Periksa status BA sebelum mencoba kembali.");
  await notifyTenantRoles({tenantId:actor.tenantId,actorUserId:actor.userId,recipientRoles:["Sales","Warehouse","Cashier","Finance","Management"],eventKey:"sales.goods_received_at_customer",title:"Barang Diterima di Gudang Pembeli",body:"Pembeli telah menerima barang di gudang tujuan dan Berita Acara Penerimaan telah dicatat.",entityType:"sales_order",entityId:order.id,projectId:order.project_id,targetPath:"/dashboard/penjualan"});
  await admin.from("sales_order_receipt_drafts").delete().eq("tenant_id",actor.tenantId).eq("sales_order_id",order.id);
  revalidatePath("/dashboard/penjualan");revalidatePath("/dashboard/persediaan");
  return{ok:true,id:data as string};
 }catch(error){
  // Preserve BA evidence after an ambiguous RPC/network failure: finalization may have committed.
  if(uploadedPath&&(!rpcAttempted||rpcConfirmedFailure)){const admin=createAdminClient();await admin.from("sales_order_documents").delete().eq("tenant_id",cleanupTenantId).eq("storage_path",uploadedPath);await admin.storage.from(BA_BUCKET).remove([uploadedPath]);}
  return{ok:false,error:error instanceof Error?error.message:"Finalisasi penjualan gagal."};
 }
}
