"use server";

import { revalidatePath } from "next/cache";
import { requireAnyRole } from "@/lib/auth/authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import { notifyTenantRoles } from "@/lib/notifications/delivery";

const RECEIPT_BUCKET = "purchase-receipt-evidence";
const PAYMENT_BUCKET = "purchase-payment-evidence";
const MAX_FILE = 10 * 1024 * 1024;
const uuid = (value: string) => /^[0-9a-f-]{36}$/i.test(value);
type Result = { ok: true; id?: string } | { ok: false; error: string; id?: string };

async function hasPermission(userId: string, key: string, isOwner: boolean, tenantId: string | null) {
  if (isOwner) return true;
  const { data, error } = await createAdminClient().from("tenant_user_permission_overrides").select("effect").eq("tenant_id", tenantId)
    .eq("user_id", userId).eq("permission_key", key).maybeSingle();
  return !error && data?.effect === "allow";
}
async function assertProjectAccess(userId: string, projectId: string, isOwner: boolean, roles: string[], tenantId: string | null) {
  if (isOwner || roles.includes("Finance") || roles.includes("Management")) return;
  const admin = createAdminClient();
  const { data: project } = await admin.from("projects").select("id,is_active").eq("tenant_id", tenantId).eq("id", projectId).maybeSingle();
  if (!project?.is_active) throw new Error("Project tidak aktif atau tidak ditemukan.");
  const { data: scope, error } = await admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id", tenantId)
    .eq("user_id", userId).eq("dimension", "project").maybeSingle();
  if (error || !scope) throw new Error("Area kerja Project belum diatur oleh Superadmin perusahaan.");
  if (scope.scope_mode === "all") return;
  if (scope.scope_mode !== "selected" || !scope.resource_ids?.includes(projectId)) throw new Error("Project di luar area kerja akun Anda.");
}
async function assertWarehouseAccess(userId: string, projectId: string, warehouseId: string, isOwner: boolean, roles: string[], tenantId: string | null) {
  const admin = createAdminClient();
  const { data: mapping } = await admin.from("warehouse_projects").select("warehouse_id").eq("tenant_id", tenantId).eq("warehouse_id", warehouseId).eq("project_id", projectId).maybeSingle();
  if (!mapping) throw new Error("Warehouse tidak terhubung dengan Project yang dipilih.");
  if (isOwner || roles.includes("Finance") || roles.includes("Management")) return;
  const { data: scope, error } = await admin.from("tenant_user_work_scopes").select("scope_mode,resource_ids").eq("tenant_id", tenantId)
    .eq("user_id", userId).eq("dimension", "warehouse").maybeSingle();
  if (error || !scope) throw new Error("Area kerja Warehouse belum diatur oleh Superadmin perusahaan.");
  if (scope.scope_mode === "all") return;
  if (scope.scope_mode !== "selected" || !scope.resource_ids?.includes(warehouseId)) throw new Error("Warehouse di luar area kerja akun Anda.");
}
async function validatePurchaseTaxSelection(tenantId:string|null, enabled:boolean, ids:string[]) {
  const unique=[...new Set(ids)];
  if(!enabled && unique.length) throw new Error("Pajak dipilih tetapi Pengenaan Pajak belum diaktifkan.");
  if(unique.length>10 || unique.some(id=>!uuid(id))) throw new Error("Pilihan pajak AP tidak valid.");
  if(!unique.length) return unique;
  const {data,error}=await createAdminClient().from("sales_invoice_deduction_components")
    .select("id,ap_tax_treatment,code").eq("tenant_id",tenantId).eq("is_active",true)
    .contains("applies_to",["AP"]).is("customer_id",null).in("code",["PPN","PPH21","PPH23","PPH4(2)","PPNBM","BM"]).in("id",unique);
  if(error || (data??[]).length!==unique.length) throw new Error("Pilih pajak AP yang aktif dari Master Pajak.");
  if((data??[]).some(x=>!["add","withhold"].includes(x.ap_tax_treatment))) throw new Error("Pajak AP memiliki perlakuan yang tidak didukung.");
  return unique;
}
async function getRequest(id: string, tenantId: string | null) {
  return createAdminClient().from("purchase_requests").select("id,project_id,warehouse_id,supplier_id,status,price_per_kg,estimated_weight_kg,code,ap_tax_enabled,ap_tax_component_ids").eq("tenant_id", tenantId).eq("id", id).maybeSingle();
}
async function getPaymentContext(id: string, tenantId: string | null) {
  const admin = createAdminClient();
  const { data: payment } = await admin.from("purchase_payment_requests").select("id,receipt_id,status,amount,payment_method,paid_amount").eq("tenant_id", tenantId).eq("id", id).maybeSingle();
  if (!payment) return null;
  const { data: receipt } = await admin.from("purchase_receipts").select("purchase_request_id").eq("tenant_id", tenantId).eq("id", payment.receipt_id).maybeSingle();
  if (!receipt) return null;
  const { data: request } = await admin.from("purchase_requests").select("id,project_id,warehouse_id,status,code,supplier_id,ap_tax_enabled,ap_tax_component_ids").eq("tenant_id", tenantId).eq("id", receipt.purchase_request_id).maybeSingle();
  return request ? { payment, request } : null;
}

export async function createPurchaseRequest(input: {
  requestDate: string; projectId: string; supplierId: string; warehouseId: string; categoryId: string;
  estimatedWeightKg: string; estimatedValue: string; pricePerKg: string; notes: string; apTaxEnabled?: boolean; apTaxComponentIds?: string[];
}): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.activeRole !== "Procurement" && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Pembelian untuk melakukan tindakan ini." };
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission transaksi belum diberikan oleh Superadmin perusahaan." };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input?.requestDate ?? "") || !uuid(input?.projectId ?? "") ||
      !uuid(input?.supplierId ?? "") || !uuid(input?.warehouseId ?? "") || !uuid(input?.categoryId ?? "")) return { ok: false, error: "Lengkapi tanggal, Project, Supplier, Warehouse, dan Kategori." };
    const weight = Number(input.estimatedWeightKg), estimatedValue = Number(input.estimatedValue), price = Number(input.pricePerKg), notes = (input.notes ?? "").trim();
    const taxIds=await validatePurchaseTaxSelection(actor.tenantId,input.apTaxEnabled===true,input.apTaxComponentIds??[]);
    if (!Number.isFinite(weight) || weight <= 0 || !Number.isFinite(estimatedValue) || estimatedValue < 0 || estimatedValue > 100 || !Number.isFinite(price) || price <= 0 || notes.length > 1000) return { ok: false, error: "Estimasi berat, estimasi kadar (0–100%), harga per kg, atau keterangan tidak valid." };
    await assertProjectAccess(actor.userId, input.projectId, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    await assertWarehouseAccess(actor.userId, input.projectId, input.warehouseId, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const { data, error } = await createAdminClient().rpc("create_purchase_request_with_audit", {
      p_actor_user_id: actor.userId, p_request_date: input.requestDate, p_project_id: input.projectId,
      p_supplier_id: input.supplierId, p_warehouse_id: input.warehouseId, p_category_id: input.categoryId,
      p_estimated_weight_kg: weight, p_estimated_value: estimatedValue, p_price_per_kg: price, p_notes: notes || null,
    });
    if (error || !data) return { ok: false, error: "Permintaan pembelian gagal disimpan." };
    const {error:taxSaveError}=await createAdminClient().from("purchase_requests").update({ap_tax_enabled:input.apTaxEnabled===true,ap_tax_component_ids:taxIds,updated_at:new Date().toISOString(),updated_by:actor.userId}).eq("tenant_id",actor.tenantId).eq("id",data);
    if(taxSaveError) return {ok:false,error:"Pembelian tersimpan, tetapi pengaturan pajak gagal disimpan. Hubungi administrator sebelum melanjutkan."};
    revalidatePath("/dashboard/pembelian"); return { ok: true, id: data as string };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Akses atau penyimpanan permintaan gagal." }; }
}

export async function savePurchaseDraft(input: {
  requestDate: string; projectId: string; supplierId: string; warehouseId: string; categoryId: string;
  estimatedWeightKg: string; estimatedValue: string; pricePerKg: string; notes: string; apTaxEnabled?: boolean; apTaxComponentIds?: string[];
}): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.activeRole !== "Procurement" && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Pembelian untuk menyimpan draft." };
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission transaksi belum diberikan oleh Superadmin perusahaan." };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input?.requestDate ?? "") || !uuid(input?.projectId ?? "") ||
      !uuid(input?.supplierId ?? "") || !uuid(input?.warehouseId ?? "") || !uuid(input?.categoryId ?? "")) return { ok: false, error: "Lengkapi tanggal, Project, Supplier, Warehouse, dan Kategori." };
    const weight = Number(input.estimatedWeightKg), grade = Number(input.estimatedValue), price = Number(input.pricePerKg), notes = (input.notes ?? "").trim();
    const taxIds=await validatePurchaseTaxSelection(actor.tenantId,input.apTaxEnabled===true,input.apTaxComponentIds??[]);
    if (!Number.isFinite(weight) || weight <= 0 || !Number.isFinite(grade) || grade < 0 || grade > 100 || !Number.isFinite(price) || price <= 0 || notes.length > 1000) return { ok: false, error: "Estimasi berat, kadar (0–100%), harga per kg, atau keterangan tidak valid." };
    await assertProjectAccess(actor.userId, input.projectId, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    await assertWarehouseAccess(actor.userId, input.projectId, input.warehouseId, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const { data, error } = await createAdminClient().rpc("create_purchase_request_draft_with_audit", {
      p_actor_user_id: actor.userId, p_request_date: input.requestDate, p_project_id: input.projectId,
      p_supplier_id: input.supplierId, p_warehouse_id: input.warehouseId, p_category_id: input.categoryId,
      p_estimated_weight_kg: weight, p_estimated_value: grade, p_price_per_kg: price, p_notes: notes || null,
    });
    if (error || !data) return { ok: false, error: "Draft pembelian gagal disimpan." };
    const {error:taxSaveError}=await createAdminClient().from("purchase_requests").update({ap_tax_enabled:input.apTaxEnabled===true,ap_tax_component_ids:taxIds,updated_at:new Date().toISOString(),updated_by:actor.userId}).eq("tenant_id",actor.tenantId).eq("id",data);
    if(taxSaveError) return {ok:false,error:"Draft tersimpan, tetapi pengaturan pajak gagal disimpan. Buka ulang draft dan periksa sebelum dikirim."};
    revalidatePath("/dashboard/pembelian");
    return { ok: true, id: data as string };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Draft pembelian gagal disimpan." }; }
}

export async function updatePurchaseDraft(requestId: string, input: {
  requestDate: string; projectId: string; supplierId: string; warehouseId: string; categoryId: string;
  estimatedWeightKg: string; estimatedValue: string; pricePerKg: string; notes: string; apTaxEnabled?: boolean; apTaxComponentIds?: string[];
}): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.activeRole !== "Procurement" && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Pembelian untuk mengubah draft." };
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission transaksi belum diberikan oleh Superadmin perusahaan." };
    if (!uuid(requestId)) return { ok: false, error: "Draft pembelian tidak valid." };
    const { data: request, error: requestError } = await createAdminClient().from("purchase_requests").select("id,status").eq("tenant_id",actor.tenantId).eq("id",requestId).maybeSingle();
    if (requestError || !request || request.status !== "Draft") return { ok: false, error: "Draft tidak ditemukan atau sudah dikirim sehingga tidak dapat diubah." };
    if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(input?.requestDate ?? "") || !uuid(input?.projectId ?? "") || !uuid(input?.supplierId ?? "") || !uuid(input?.warehouseId ?? "") || !uuid(input?.categoryId ?? "")) return { ok: false, error: "Lengkapi tanggal, Project, Supplier, Warehouse, dan Kategori." };
    const weight = Number(input.estimatedWeightKg), grade = Number(input.estimatedValue), price = Number(input.pricePerKg), notes = (input.notes ?? "").trim();
    const taxIds = await validatePurchaseTaxSelection(actor.tenantId,input.apTaxEnabled===true,input.apTaxComponentIds??[]);
    if (!Number.isFinite(weight) || weight <= 0 || !Number.isFinite(grade) || grade < 0 || grade > 100 || !Number.isFinite(price) || price <= 0 || notes.length > 1000) return { ok: false, error: "Estimasi berat, kadar (0–100%), harga per kg, atau keterangan tidak valid." };
    await assertProjectAccess(actor.userId,input.projectId,actor.tenantRole==="superadmin",actor.roles,actor.tenantId);
    await assertWarehouseAccess(actor.userId,input.projectId,input.warehouseId,actor.tenantRole==="superadmin",actor.roles,actor.tenantId);
    const admin=createAdminClient();
    const [{data:supplier},{data:category},{data:warehouse},{data:warehouseProject}] = await Promise.all([
      admin.from("suppliers").select("id").eq("tenant_id",actor.tenantId).eq("id",input.supplierId).eq("is_active",true).maybeSingle(),
      admin.from("purchase_categories").select("id").eq("tenant_id",actor.tenantId).eq("id",input.categoryId).eq("is_active",true).maybeSingle(),
      admin.from("warehouses").select("id").eq("tenant_id",actor.tenantId).eq("id",input.warehouseId).eq("is_active",true).maybeSingle(),
      admin.from("warehouse_projects").select("warehouse_id").eq("tenant_id",actor.tenantId).eq("warehouse_id",input.warehouseId).eq("project_id",input.projectId).maybeSingle(),
    ]);
    if(!supplier||!category||!warehouse||!warehouseProject) return {ok:false,error:"Supplier, kategori, atau Warehouse tidak aktif/tidak sesuai dengan Project."};
    const { data:updated,error } = await admin.from("purchase_requests").update({
      request_date:input.requestDate,project_id:input.projectId,supplier_id:input.supplierId,warehouse_id:input.warehouseId,category_id:input.categoryId,
      estimated_weight_kg:weight,estimated_value:grade,price_per_kg:price,notes:notes||null,
      ap_tax_enabled:input.apTaxEnabled===true,ap_tax_component_ids:taxIds,updated_at:new Date().toISOString(),updated_by:actor.userId,
    }).eq("tenant_id",actor.tenantId).eq("id",requestId).eq("status","Draft").select("id").maybeSingle();
    if (error || !updated) return { ok:false,error:"Draft sudah berubah status atau perubahan gagal disimpan. Muat ulang halaman dan periksa status draft." };
    revalidatePath("/dashboard/pembelian");
    return { ok:true,id:requestId };
  } catch (error) { return { ok:false,error:error instanceof Error?error.message:"Perubahan draft pembelian gagal disimpan." }; }
}

export async function submitPurchaseDraft(requestId: string): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.activeRole !== "Procurement" && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Pembelian untuk mengirim draft." };
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission transaksi belum diberikan oleh Superadmin perusahaan." };
    if (!uuid(requestId)) return { ok: false, error: "Draft pembelian tidak valid." };
    const { data: request } = await getRequest(requestId, actor.tenantId);
    if (!request || request.status !== "Draft") return { ok: false, error: "Draft tidak ditemukan atau sudah dikirim." };
    await assertProjectAccess(actor.userId, request.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    await assertWarehouseAccess(actor.userId, request.project_id, request.warehouse_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const { error } = await createAdminClient().rpc("submit_purchase_request_draft_with_audit", {
      p_purchase_request_id: requestId, p_actor_user_id: actor.userId,
    });
    if (error) return { ok: false, error: "Draft gagal dikirim ke antrean penerimaan." };
    revalidatePath("/dashboard/pembelian");
    return { ok: true };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Draft gagal dikirim." }; }
}

export async function recordPurchaseReceipt(formData: FormData): Promise<Result> {
  let receiptId: string | null = null;
  const cleanupContext: { tenantId: string | null } = { tenantId: null };
  const uploadedPaths: string[] = [];
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.activeRole !== "Procurement" && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Pembelian untuk melakukan tindakan ini." };
    cleanupContext.tenantId = actor.tenantId;
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission transaksi belum diberikan oleh Superadmin perusahaan." };
    const requestId = String(formData.get("requestId") ?? "");
    const supplierCreditId = String(formData.get("supplierCreditId") ?? "").trim();
    if (!uuid(requestId)) return { ok: false, error: "Permintaan pembelian tidak valid." };
    if (supplierCreditId && !uuid(supplierCreditId)) return { ok: false, error: "Kredit Return yang dipilih tidak valid." };
    const { data: request } = await getRequest(requestId, actor.tenantId);
    if (!request || request.status !== "Menunggu Barang") return { ok: false, error: "Permintaan tidak tersedia untuk penerimaan." };
    await assertProjectAccess(actor.userId, request.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    await assertWarehouseAccess(actor.userId, request.project_id, request.warehouse_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const receiptDate = String(formData.get("receiptDate") ?? ""), value = Number(formData.get("value"));
    const valueUnit = String(formData.get("valueUnit") ?? "%").trim(), weight = Number(formData.get("weight"));
    const weightUnit = String(formData.get("weightUnit") ?? "kg"), notes = String(formData.get("notes") ?? "").trim();
    const acceptedInput=Number(formData.get("acceptedWeight")??0),rejectedInput=Number(formData.get("rejectedWeight")??0),reason=String(formData.get("reason")??"").trim();
    const realPriceText=String(formData.get("realPricePerKg")??"").trim();
    const realPricePerKg=realPriceText===""?null:Number(realPriceText);
    const unitFactor=weightUnit==="ton"?1000:1,acceptedWeightKg=acceptedInput*unitFactor,rejectedWeightKg=rejectedInput*unitFactor,totalWeightKg=weight*unitFactor;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receiptDate) || !Number.isFinite(value) || value < 0 ||
      !valueUnit || valueUnit.length > 20 || !Number.isFinite(weight) || weight <= 0 ||
      !["kg","ton"].includes(weightUnit) || !Number.isFinite(acceptedInput) || acceptedInput < 0 ||
      !Number.isFinite(rejectedInput) || rejectedInput < 0 || Math.abs(totalWeightKg-acceptedWeightKg-rejectedWeightKg)>0.0001 ||
      acceptedWeightKg+rejectedWeightKg<=0 || notes.length > 1000 || (rejectedWeightKg>0 && reason.length < 3) ||
      (acceptedWeightKg>0 && (!Number.isFinite(realPricePerKg) || Number(realPricePerKg)<=0))) return { ok: false, error: "Pastikan berat diterima + ditolak sama dengan berat aktual, harga real/kg diisi jika ada barang diterima, dan alasan diisi jika ada barang ditolak." };
    if (supplierCreditId && acceptedWeightKg <= 0) return { ok: false, error: "Kredit Return hanya dapat digunakan jika ada barang yang diterima." };
    const weightFiles = formData.getAll("weightFiles").filter((v): v is File => v instanceof File && v.size > 0);
    const valueFiles = formData.getAll("valueFiles").filter((v): v is File => v instanceof File && v.size > 0);
    const files = [...weightFiles, ...valueFiles];
    if (!weightFiles.length || !valueFiles.length) return { ok: false, error: "Foto timbangan dan foto pengukuran wajib diunggah." };
    if (files.length > 15 || files.reduce((sum,f)=>sum+f.size,0)>20*1024*1024) return { ok: false, error: "Maksimal 15 foto dengan total ukuran 20 MB." };
    for (const file of files) if (file.size>MAX_FILE || !["image/jpeg","image/png","image/webp"].includes(file.type)) return { ok: false, error: "Foto harus JPG, PNG, atau WEBP dan maksimal 10 MB per file." };

    const admin = createAdminClient();
    const { data: newId, error: createError } = await admin.rpc("create_purchase_receipt_draft_with_audit", {
      p_actor_user_id: actor.userId, p_purchase_request_id: requestId, p_receipt_date: receiptDate,
      p_value: value, p_value_unit: valueUnit, p_weight: weight, p_weight_unit: weightUnit, p_notes: notes || null,
    });
    if (createError || !newId) return { ok: false, error: "Draft penerimaan gagal dibuat." };
    receiptId = newId as string;
    const { error: realPriceError } = await admin.from("purchase_receipts")
      .update({ real_price_per_kg: acceptedWeightKg > 0 ? realPricePerKg : null, updated_at: new Date().toISOString(), updated_by: actor.userId })
      .eq("tenant_id", actor.tenantId).eq("id", receiptId).eq("status", "Draft");
    if (realPriceError) throw new Error("Harga real penerimaan gagal disimpan.");
    for (const [evidenceType, group] of [["weight",weightFiles],["value",valueFiles]] as const) {
      for (const file of group) {
        const safeName = file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g,"_").slice(-100) || "evidence";
        const path = actor.tenantId + "/" + receiptId + "/" + crypto.randomUUID() + "_" + safeName;
        const { error: uploadError } = await admin.storage.from(RECEIPT_BUCKET).upload(path,file,{contentType:file.type,upsert:false});
        if (uploadError) throw new Error("Foto " + file.name + " gagal diunggah.");
        uploadedPaths.push(path);
        const { error: recordError } = await admin.rpc("register_purchase_receipt_document_with_audit", {
          p_receipt_id: receiptId, p_actor_user_id: actor.userId, p_evidence_type: evidenceType,
          p_storage_path: path, p_file_name: file.name.slice(0,255), p_mime_type: file.type, p_file_size: file.size,
        });
        if (recordError) throw new Error("Pencatatan foto " + file.name + " gagal.");
      }
    }
    const { error: completeError } = await admin.rpc("complete_purchase_receipt_with_supplier_credit_and_split_with_a", {
      p_receipt_id: receiptId, p_actor_user_id: actor.userId, p_accepted_weight_kg: acceptedWeightKg,
      p_rejected_weight_kg: rejectedWeightKg, p_rejection_reason: reason || null,
      p_supplier_credit_id: supplierCreditId || null,
    });
    if (completeError) throw new Error("Penerimaan gagal diselesaikan: " + completeError.message);
    await notifyTenantRoles({ tenantId: actor.tenantId, actorUserId: actor.userId, recipientRoles: ["Finance", "Cashier", "Management"], eventKey: "purchase.receipt.completed", title: "Penerimaan Pembelian Selesai", body: `Penerimaan PO ${request.code} telah selesai. Silakan tindak lanjuti pembayaran pembelian.`, entityType: "purchase_receipt", entityId: receiptId, projectId: request.project_id, targetPath: `/dashboard/pembelian?receiptId=${receiptId}` });
    revalidatePath("/dashboard/pembelian"); return { ok: true, id: receiptId };
  } catch (error) {
    if (receiptId) {
      const admin = createAdminClient();
      if (uploadedPaths.length) await admin.storage.from(RECEIPT_BUCKET).remove(uploadedPaths);
      await admin.from("purchase_receipt_documents").delete().eq("tenant_id", cleanupContext.tenantId).eq("receipt_id",receiptId);
      await admin.from("purchase_receipts").delete().eq("tenant_id", cleanupContext.tenantId).eq("id",receiptId).eq("status","Draft");
    }
    return { ok: false, error: error instanceof Error ? error.message : "Penerimaan gagal disimpan." };
  }
}

export async function uploadPurchasePaymentEvidence(paymentRequestId: string, formData: FormData): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Cashier"]);
    if (actor.activeRole !== "Cashier" && actor.tenantRole !== "superadmin") return { ok:false,error:"Hanya Kasir yang dapat mengunggah bukti pembayaran." };
    if (!(await hasPermission(actor.userId,"payment.post",actor.tenantRole === "superadmin",actor.tenantId))) return { ok:false,error:"Permission pembayaran belum diberikan oleh Superadmin perusahaan." };
    if (!uuid(paymentRequestId)) return { ok:false,error:"Pengajuan pembayaran tidak valid." };
    const context = await getPaymentContext(paymentRequestId, actor.tenantId);
    if (!context || context.payment.status!=="Menunggu Pembayaran") return { ok:false,error:"Pengajuan tidak tersedia untuk pembayaran." };
    await assertProjectAccess(actor.userId,context.request.project_id,actor.tenantRole === "superadmin",actor.roles,actor.tenantId);
    const files=formData.getAll("files").filter((v):v is File=>v instanceof File&&v.size>0);
    if(!files.length||files.length>15||files.reduce((sum,f)=>sum+f.size,0)>20*1024*1024) return {ok:false,error:"Pilih 1–15 file dengan total maksimal 20 MB."};
    const admin=createAdminClient();
    for(const file of files){
      if(file.size>MAX_FILE||!["application/pdf","image/jpeg","image/png"].includes(file.type)) return {ok:false,error:"Bukti Transfer harus PDF, JPG, atau PNG dan maksimal 10 MB per file."};
      const safeName=file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g,"_").slice(-100)||"bukti-transfer";
      const path=actor.tenantId+"/"+paymentRequestId+"/"+crypto.randomUUID()+"_"+safeName;
      const {error:uploadError}=await admin.storage.from(PAYMENT_BUCKET).upload(path,file,{contentType:file.type,upsert:false});
      if(uploadError) return {ok:false,error:"Bukti Transfer gagal diunggah."};
      const {error:recordError}=await admin.rpc("register_purchase_payment_document_with_audit",{
        p_payment_request_id:paymentRequestId,p_actor_user_id:actor.userId,p_storage_path:path,
        p_file_name:file.name.slice(0,255),p_mime_type:file.type,p_file_size:file.size
      });
      if(recordError){await admin.storage.from(PAYMENT_BUCKET).remove([path]);return {ok:false,error:"Pencatatan bukti Transfer gagal."};}
    }
    revalidatePath("/dashboard/pembelian"); return {ok:true};
  }catch(error){return {ok:false,error:error instanceof Error?error.message:"Unggah bukti Transfer gagal."};}
}

export async function payPurchasePayment(paymentRequestId: string, payment: {amount:number;paymentMethod:"Tunai"|"Transfer";paidAt:string;sourceBankAccount?:string;supplierBankAccountId?:string;transferReference?:string}, taxComponentIds: string[] = []): Promise<Result> {
  try {
    const actor=await requireAnyRole(["Cashier"]);
    if(actor.activeRole!=="Cashier" && actor.tenantRole !== "superadmin") return {ok:false,error:"Hanya Kasir yang dapat mengeksekusi pembayaran pembelian."};
    if(!(await hasPermission(actor.userId,"payment.post",actor.tenantRole === "superadmin",actor.tenantId))) return {ok:false,error:"Permission pembayaran belum diberikan oleh Superadmin perusahaan."};
    if(!uuid(paymentRequestId)) return {ok:false,error:"Pengajuan pembayaran tidak valid."};
    const context=await getPaymentContext(paymentRequestId, actor.tenantId);
    if(!context||context.payment.status!=="Menunggu Pembayaran") return {ok:false,error:"Pengajuan sudah diproses atau tidak ditemukan."};
    await assertProjectAccess(actor.userId,context.request.project_id,actor.tenantRole === "superadmin",actor.roles,actor.tenantId);
    const taxIds=[...new Set(taxComponentIds)];
    if(taxIds.length>10||taxIds.some(id=>!uuid(id)))return{ok:false,error:"Pilihan pajak transaksi tidak valid."};
    const allowedIds=context.request.ap_tax_enabled?(context.request.ap_tax_component_ids??[]):[];
    if(taxIds.some(id=>!allowedIds.includes(id)))return{ok:false,error:"Kasir hanya dapat memilih pajak yang sudah ditetapkan pada PO."};
    const admin=createAdminClient();
    const {error}=await admin.rpc("pay_purchase_payment_with_audit",{p_payment_request_id:paymentRequestId,p_actor_user_id:actor.userId,p_amount:payment.amount,p_payment_method:payment.paymentMethod,p_paid_at:payment.paidAt+"T12:00:00+07:00",p_source_bank_account:payment.paymentMethod==="Transfer"?payment.sourceBankAccount??null:null,p_supplier_bank_account_id:payment.paymentMethod==="Transfer"?payment.supplierBankAccountId??null:null,p_transfer_reference:payment.paymentMethod==="Transfer"?payment.transferReference??null:null,p_tax_component_ids:taxIds});
    if(error) return {ok:false,error:error.message.toLowerCase().includes("insufficient")?"Saldo Kasir Project tidak mencukupi untuk pembayaran Tunai. Pembayaran tidak diproses.":error.message.toLowerCase().includes("transfer evidence")?"Bukti Transfer wajib diunggah.":error.message.toLowerCase().includes("supplier bank")?"Pilih rekening supplier yang aktif di Master Supplier.":"Pembayaran gagal: "+error.message};
    const {data:updatedPayment}=await admin.from("purchase_payment_requests").select("status,paid_amount,amount").eq("tenant_id",actor.tenantId).eq("id",paymentRequestId).maybeSingle();
    const isFullyPaid=updatedPayment?.status==="Lunas";
    await notifyTenantRoles({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      recipientRoles: ["Procurement", "Finance"],
      eventKey: isFullyPaid?"purchase.payment.paid":"purchase.payment.installment",
      title: isFullyPaid?"Pelunasan Pembelian Selesai":"Pembayaran Sebagian Pembelian Dicatat",
      body: isFullyPaid?`Pelunasan PO ${context.request.code} telah selesai oleh Kasir.`:`Pembayaran sebagian PO ${context.request.code} telah dicatat. Sisa tagihan ${Math.max(0,Number(updatedPayment?.amount??0)-Number(updatedPayment?.paid_amount??0)).toLocaleString("id-ID")}.`,
      entityType: "purchase_payment_request",
      entityId: paymentRequestId,
      projectId: context.request.project_id,
      targetPath: `/dashboard/pembelian?paymentId=${paymentRequestId}`,
    });
    revalidatePath("/dashboard/pembelian"); revalidatePath("/dashboard/permintaan-penggunaan-dana"); return {ok:true};
  }catch(error){return {ok:false,error:error instanceof Error?error.message:"Akses pembayaran ditolak."};}
}

export async function setInventoryLotProblemStatus(input: {
  lotId: string;
  isProblematic: boolean;
  reason: string;
}): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.tenantRole !== "superadmin" && actor.activeRole !== "Procurement") {
      return { ok: false, error: "Pilih Mode Kerja Pembelian untuk mengubah status Lot." };
    }
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) {
      return { ok: false, error: "Permission Pembelian belum diberikan oleh Superadmin perusahaan." };
    }
    if (!uuid(input?.lotId ?? "") || typeof input?.isProblematic !== "boolean" || (input?.reason ?? "").trim().length < 3 || input.reason.trim().length > 1000) {
      return { ok: false, error: "Lot dan alasan perubahan status wajib diisi." };
    }

    const admin = createAdminClient();
    const { data: lot, error: lotError } = await admin.from("inventory_lots")
      .select("id,project_id,warehouse_id,source_receipt_id,is_problematic")
      .eq("tenant_id", actor.tenantId).eq("id", input.lotId).maybeSingle();
    if (lotError || !lot) return { ok: false, error: "Purchase Lot tidak ditemukan." };
    if (lot.is_problematic === input.isProblematic) return { ok: false, error: "Status Lot sudah sesuai." };

    const { data: payment, error: paymentError } = await admin.from("purchase_payment_requests")
      .select("id,status").eq("tenant_id", actor.tenantId).eq("receipt_id", lot.source_receipt_id).maybeSingle();
    if (paymentError || payment?.status !== "Lunas") {
      return { ok: false, error: "Tag Bermasalah hanya dapat digunakan pada Purchase Lot yang sudah lunas." };
    }

    await assertProjectAccess(actor.userId, lot.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    await assertWarehouseAccess(actor.userId, lot.project_id, lot.warehouse_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);

    const { error } = await admin.rpc("set_inventory_lot_problem_status_with_audit", {
      p_lot_id: lot.id,
      p_actor_user_id: actor.userId,
      p_is_problematic: input.isProblematic,
      p_reason: input.reason.trim(),
    });
    if (error) return { ok: false, error: error.message || "Status Purchase Lot gagal diperbarui." };

    revalidatePath("/dashboard/pembelian");
    revalidatePath("/dashboard/penjualan");
    return { ok: true, id: lot.id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Perubahan status Purchase Lot gagal." };
  }
}


export async function cancelReceivedPurchase(paymentRequestId: string, reason: string): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.tenantRole !== "superadmin" && actor.activeRole !== "Procurement") {
      return { ok: false, error: "Pilih Mode Kerja Pembelian untuk membatalkan penerimaan." };
    }
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) {
      return { ok: false, error: "Permission Pembelian belum diberikan oleh Superadmin perusahaan." };
    }
    if (!uuid(paymentRequestId) || typeof reason !== "string" || reason.trim().length < 3 || reason.trim().length > 1000) {
      return { ok: false, error: "Alasan pembatalan wajib diisi minimal 3 karakter." };
    }
    const admin = createAdminClient();
    const { data: payment, error: paymentError } = await admin.from("purchase_payment_requests")
      .select("id,receipt_id,status,payment_method,paid_amount").eq("tenant_id", actor.tenantId).eq("id", paymentRequestId).maybeSingle();
    const creditOnlySettled = payment?.status === "Lunas" && payment.payment_method === "Supplier Credit" && Number(payment.paid_amount ?? 0) === 0;
    if (paymentError || !payment || (payment.status !== "Menunggu Pembayaran" && !creditOnlySettled)) {
      return { ok: false, error: "Hanya penerimaan yang belum dibayar tunai atau yang dilunasi dengan Kredit Supplier yang dapat dibatalkan." };
    }
    const { data: receipt } = await admin.from("purchase_receipts")
      .select("id,purchase_request_id").eq("tenant_id", actor.tenantId).eq("id", payment.receipt_id).maybeSingle();
    if (!receipt) return { ok: false, error: "Data penerimaan tidak ditemukan." };
    const { data: request } = await admin.from("purchase_requests")
      .select("id,project_id,warehouse_id").eq("tenant_id", actor.tenantId).eq("id", receipt.purchase_request_id).maybeSingle();
    if (!request) return { ok: false, error: "Permintaan pembelian tidak ditemukan." };
    const { data: paidDp } = await admin.from("purchase_down_payment_requests")
      .select("id,status,paid_amount").eq("tenant_id", actor.tenantId)
      .eq("purchase_request_id", receipt.purchase_request_id).in("status", ["Lunas", "Selesai"]).maybeSingle();
    if (paidDp && Number(paidDp.paid_amount ?? 0) > 0) {
      return { ok: false, error: "Penerimaan tidak dapat dibatalkan karena DP sudah dibayar. Pengembalian DP supplier memerlukan proses khusus." };
    }
    const { data: activeOffsets } = await admin.from("supplier_receivable_allocations")
      .select("id").eq("tenant_id", actor.tenantId).eq("receipt_id", receipt.id)
      .is("reversed_at", null).limit(1);
    if (activeOffsets?.length) {
      return { ok: false, error: "Penerimaan tidak dapat dibatalkan karena sudah menggunakan pemotongan piutang supplier. Pembalikan alokasi harus dilakukan melalui proses khusus." };
    }
    await assertProjectAccess(actor.userId, request.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    await assertWarehouseAccess(actor.userId, request.project_id, request.warehouse_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const { error } = await admin.rpc("cancel_received_purchase_with_audit", {
      p_payment_request_id: paymentRequestId,
      p_actor_user_id: actor.userId,
      p_reason: reason.trim(),
    });
    if (error) return { ok: false, error: error.message || "Pembatalan penerimaan gagal." };
    revalidatePath("/dashboard/pembelian");
    revalidatePath("/dashboard/penjualan");
    revalidatePath("/dashboard/persediaan");
    return { ok: true, id: receipt.id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Pembatalan penerimaan gagal." };
  }
}


export async function returnPurchaseLot(input: { lotId: string; weightKg: string; reason: string }): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.tenantRole !== "superadmin" && actor.activeRole !== "Procurement") {
      return { ok: false, error: "Pilih Mode Kerja Pembelian untuk melakukan Return." };
    }
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) {
      return { ok: false, error: "Permission Pembelian belum diberikan oleh Superadmin perusahaan." };
    }
    const weight = Number(input?.weightKg);
    if (!uuid(input?.lotId ?? "") || !Number.isFinite(weight) || weight <= 0 ||
      typeof input?.reason !== "string" || input.reason.trim().length < 3 || input.reason.trim().length > 1000) {
      return { ok: false, error: "Lot, berat Return, dan alasan wajib diisi dengan benar." };
    }
    const admin = createAdminClient();
    const { data: lot, error } = await admin.from("inventory_lots")
      .select("id,project_id,warehouse_id,source_receipt_id,is_cancelled,is_returned")
      .eq("tenant_id", actor.tenantId).eq("id", input.lotId).maybeSingle();
    if (error || !lot || lot.is_cancelled || lot.is_returned) {
      return { ok: false, error: "Purchase Lot tidak tersedia untuk Return." };
    }
    const { data: payment, error: paymentError } = await admin.from("purchase_payment_requests")
      .select("id,status").eq("tenant_id", actor.tenantId).eq("receipt_id", lot.source_receipt_id).maybeSingle();
    if (paymentError || payment?.status !== "Lunas") {
      return { ok: false, error: "Return hanya dapat dilakukan setelah pembayaran lunas." };
    }
    await assertProjectAccess(actor.userId, lot.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    await assertWarehouseAccess(actor.userId, lot.project_id, lot.warehouse_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const { error: returnError } = await admin.rpc("return_purchase_lot_with_audit", {
      p_lot_id: lot.id, p_actor_user_id: actor.userId, p_weight_kg: weight, p_reason: input.reason.trim(),
    });
    if (returnError) return { ok: false, error: returnError.message || "Return Purchase Lot gagal diproses." };
    revalidatePath("/dashboard/pembelian");
    revalidatePath("/dashboard/penjualan");
    revalidatePath("/dashboard/persediaan");
    return { ok: true, id: lot.id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Return Purchase Lot gagal diproses." };
  }
}


export async function quarantineInventoryLot(formData: FormData): Promise<Result> {
  const uploadedPaths: string[] = [];
  let quarantineCreated = false;
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.tenantRole !== "superadmin" && actor.activeRole !== "Procurement") return { ok:false,error:"Pilih Mode Kerja Pembelian untuk mengarantina barang." };
    if (!(await hasPermission(actor.userId,"transaction.post_recognition",actor.tenantRole === "superadmin",actor.tenantId))) return { ok:false,error:"Permission Pembelian belum diberikan." };
    const lotId=String(formData.get("lotId")??"");
    const weight=Number(formData.get("weightKg"));
    const reason=String(formData.get("reason")??"").trim();
    const files=formData.getAll("files").filter((v):v is File=>v instanceof File&&v.size>0);
    if(!uuid(lotId)||!Number.isFinite(weight)||weight<=0||reason.length<3||reason.length>1000)return{ok:false,error:"Lot, kuantitas karantina, dan alasan wajib valid."};
    if(!files.length||files.length>15||files.reduce((sum,file)=>sum+file.size,0)>20*1024*1024)return{ok:false,error:"Lampirkan 1–15 foto dengan total maksimal 20 MB."};
    for(const file of files)if(file.size>MAX_FILE||!["image/jpeg","image/png","image/webp"].includes(file.type))return{ok:false,error:"Foto harus JPG, PNG, atau WEBP dan maksimal 10 MB per file."};
    const admin=createAdminClient();
    const {data:lot,error}=await admin.from("inventory_lots").select("id,project_id,warehouse_id").eq("tenant_id",actor.tenantId).eq("id",lotId).maybeSingle();
    if(error||!lot)return{ok:false,error:"Purchase Lot tidak ditemukan."};
    await assertProjectAccess(actor.userId,lot.project_id,actor.tenantRole==="superadmin",actor.roles,actor.tenantId);
    await assertWarehouseAccess(actor.userId,lot.project_id,lot.warehouse_id,actor.tenantRole==="superadmin",actor.roles,actor.tenantId);
    const prefix=actor.tenantId+"/"+lot.id+"/"+crypto.randomUUID();
    for(const file of files){
      const safeName=file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g,"_").slice(-100)||"quarantine";
      const storagePath=prefix+"/"+crypto.randomUUID()+"_"+safeName;
      const {error:uploadError}=await admin.storage.from("inventory-lot-quarantine-evidence").upload(storagePath,file,{contentType:file.type,upsert:false});
      if(uploadError)throw new Error("Foto "+file.name+" gagal diunggah.");
      uploadedPaths.push(storagePath);
    }
    const {data:quarantineId,error:rpcError}=await admin.rpc("quarantine_inventory_lot_with_audit",{p_lot_id:lot.id,p_actor_user_id:actor.userId,p_weight_kg:weight,p_reason:reason});
    if(rpcError||!quarantineId)throw new Error(rpcError?.message??"Karantina gagal dicatat.");
    quarantineCreated = true;
    const rows=files.map((file,index)=>({tenant_id:actor.tenantId,quarantine_id:quarantineId,storage_path:uploadedPaths[index],file_name:file.name.slice(0,255),mime_type:file.type,file_size:file.size,created_by:actor.userId}));
    const {error:recordError}=await admin.from("inventory_lot_quarantine_documents").insert(rows);
    if(recordError)throw new Error("Karantina tercatat, tetapi metadata foto gagal disimpan. Hubungi Superadmin sebelum mengulangi tindakan.");
    revalidatePath("/dashboard/pembelian");revalidatePath("/dashboard/persediaan");revalidatePath("/dashboard/penjualan");
    return{ok:true,id:quarantineId as string};
  }catch(error){
    if(uploadedPaths.length&&!quarantineCreated)await createAdminClient().storage.from("inventory-lot-quarantine-evidence").remove(uploadedPaths);
    return{ok:false,error:error instanceof Error?error.message:"Karantina gagal dicatat."};
  }
}

export async function createPurchaseReturnDraft(input: { returnDate?: string; reason?: string; notes?: string; items?: { quarantineId: string; weightKg: string | number }[] }): Promise<Result> {
  try {
    const actor=await requireAnyRole(["Procurement"]);
    if(actor.tenantRole!=="superadmin"&&actor.activeRole!=="Procurement")return {ok:false,error:"Pilih Mode Kerja Pembelian untuk membuat Draft Return."};
    if(!(await hasPermission(actor.userId,"transaction.post_recognition",actor.tenantRole==="superadmin",actor.tenantId)))return {ok:false,error:"Permission Pembelian belum diberikan."};

    // Normalize server-action input before validating. Keep errors specific so a
    // missing field can be identified without masking the actual cause.
    const returnDate=typeof input?.returnDate==="string"?input.returnDate.trim():"";
    const reason=typeof input?.reason==="string"?input.reason.trim():"";
    const rawItems=Array.isArray(input?.items)?input.items:[];
    if(!/^\d{4}-\d{2}-\d{2}$/.test(returnDate))return {ok:false,error:"Tanggal Return tidak valid. Pilih tanggal kembali pada kolom Tanggal Return."};
    if(reason.length<3||reason.length>1000)return {ok:false,error:"Alasan Return wajib diisi minimal 3 karakter dan maksimal 1.000 karakter."};
    if(!rawItems.length||rawItems.length>100)return {ok:false,error:"Pilih minimal satu Lot Karantina dan isi Berat Return (kg)."};
    const items=rawItems.map(i=>({quarantineId:String(i?.quarantineId??""),weightKg:Number(i?.weightKg)}));
    if(items.some(i=>!uuid(i.quarantineId)||!Number.isFinite(i.weightKg)||i.weightKg<=0)||new Set(items.map(i=>i.quarantineId)).size!==items.length)return {ok:false,error:"Periksa pilihan Karantina dan kuantitas Return."};
    const admin=createAdminClient();
    const {data:cases,error}=await admin.from("inventory_lot_quarantines").select("id,lot_id,inventory_lots(project_id,warehouse_id)").eq("tenant_id",actor.tenantId).in("id",items.map(i=>i.quarantineId));
    if(error||!cases||cases.length!==items.length)return {ok:false,error:"Sebagian data Karantina tidak ditemukan."};
    for(const q of cases){const lot=Array.isArray(q.inventory_lots)?q.inventory_lots[0]:q.inventory_lots;if(!lot)return {ok:false,error:"Lot Karantina tidak ditemukan."};await assertProjectAccess(actor.userId,lot.project_id,actor.tenantRole==="superadmin",actor.roles,actor.tenantId);await assertWarehouseAccess(actor.userId,lot.project_id,lot.warehouse_id,actor.tenantRole==="superadmin",actor.roles,actor.tenantId);}
    const {data,error:rpcError}=await admin.rpc("create_purchase_return_draft_with_audit",{p_actor_user_id:actor.userId,p_tenant_id:actor.tenantId,p_return_date:returnDate,p_reason:reason,p_notes:typeof input.notes==="string"?input.notes.trim()||null:null,p_items:items.map(i=>({quarantine_id:i.quarantineId,weight_kg:i.weightKg}))});
    if(rpcError||!data)return {ok:false,error:rpcError?.message??"Draft Return gagal dibuat."};
    revalidatePath("/dashboard/pembelian");revalidatePath("/dashboard/persediaan");
    return {ok:true,id:data as string};
  }catch(error){return {ok:false,error:error instanceof Error?error.message:"Draft Return gagal dibuat."};}
}

export async function postPurchaseReturn(returnId: string): Promise<Result> {
  try {
    const actor=await requireAnyRole(["Procurement"]);
    if(actor.tenantRole!=="superadmin"&&actor.activeRole!=="Procurement")return {ok:false,error:"Pilih Mode Kerja Pembelian untuk Posted Return."};
    if(!(await hasPermission(actor.userId,"transaction.post_recognition",actor.tenantRole==="superadmin",actor.tenantId)))return {ok:false,error:"Permission Pembelian belum diberikan."};
    if(!uuid(returnId))return {ok:false,error:"Dokumen Return tidak valid."};
    const admin=createAdminClient();
    const {data:items,error}=await admin.from("purchase_return_items").select("lot_id,inventory_lots(project_id,warehouse_id)").eq("tenant_id",actor.tenantId).eq("purchase_return_id",returnId);
    if(error||!items?.length)return {ok:false,error:"Item Draft Return tidak ditemukan."};
    for(const item of items){const lot=Array.isArray(item.inventory_lots)?item.inventory_lots[0]:item.inventory_lots;if(!lot)return {ok:false,error:"Lot Return tidak ditemukan."};await assertProjectAccess(actor.userId,lot.project_id,actor.tenantRole==="superadmin",actor.roles,actor.tenantId);await assertWarehouseAccess(actor.userId,lot.project_id,lot.warehouse_id,actor.tenantRole==="superadmin",actor.roles,actor.tenantId);}
    const {data,error:rpcError}=await admin.rpc("post_purchase_return_with_audit",{p_return_id:returnId,p_actor_user_id:actor.userId,p_tenant_id:actor.tenantId});
    if(rpcError||!data)return {ok:false,error:rpcError?.message??"Posted Return gagal."};
    revalidatePath("/dashboard/pembelian");revalidatePath("/dashboard/persediaan");revalidatePath("/dashboard/penjualan");
    return {ok:true,id:data as string};
  }catch(error){return {ok:false,error:error instanceof Error?error.message:"Posted Return gagal."};}
}

export async function cancelPurchaseReturnDraft(returnId: string): Promise<Result> {
  try {
    const actor=await requireAnyRole(["Procurement"]);
    if(actor.tenantRole!=="superadmin"&&actor.activeRole!=="Procurement")return {ok:false,error:"Pilih Mode Kerja Pembelian untuk membatalkan Draft Return."};
    if(!(await hasPermission(actor.userId,"transaction.post_recognition",actor.tenantRole==="superadmin",actor.tenantId)))return {ok:false,error:"Permission Pembelian belum diberikan."};
    if(!uuid(returnId))return {ok:false,error:"Dokumen Return tidak valid."};
    const admin=createAdminClient();
    const {data:items,error:itemError}=await admin.from("purchase_return_items").select("lot_id,inventory_lots(project_id,warehouse_id)").eq("tenant_id",actor.tenantId).eq("purchase_return_id",returnId);
    if(itemError||!items?.length)return {ok:false,error:"Item Draft Return tidak ditemukan."};
    for(const item of items){const lot=Array.isArray(item.inventory_lots)?item.inventory_lots[0]:item.inventory_lots;if(!lot)return {ok:false,error:"Lot Return tidak ditemukan."};await assertProjectAccess(actor.userId,lot.project_id,actor.tenantRole==="superadmin",actor.roles,actor.tenantId);await assertWarehouseAccess(actor.userId,lot.project_id,lot.warehouse_id,actor.tenantRole==="superadmin",actor.roles,actor.tenantId);}
    const {data,error}=await admin.rpc("cancel_purchase_return_draft_with_audit",{p_return_id:returnId,p_actor_user_id:actor.userId,p_tenant_id:actor.tenantId});
    if(error||!data)return {ok:false,error:error?.message??"Pembatalan Draft Return gagal."};
    revalidatePath("/dashboard/pembelian");return {ok:true,id:data as string};
  }catch(error){return {ok:false,error:error instanceof Error?error.message:"Pembatalan Draft Return gagal."};}
}


export async function setPurchaseReturnCreditDecision(creditId: string, decision: "replacement" | "refund"): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.activeRole !== "Procurement" && actor.tenantRole !== "superadmin") {
      return { ok: false, error: "Pilih Mode Kerja Pembelian untuk menentukan penyelesaian Return." };
    }
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) {
      return { ok: false, error: "Permission Pembelian belum diberikan oleh Superadmin perusahaan." };
    }
    if (!uuid(creditId) || !["replacement", "refund"].includes(decision)) {
      return { ok: false, error: "Pilihan penyelesaian Return tidak valid." };
    }
    const { data, error } = await createAdminClient().rpc("set_purchase_return_supplier_credit_decision_with_audit", {
      p_credit_id: creditId, p_decision: decision, p_actor_user_id: actor.userId, p_tenant_id: actor.tenantId,
    });
    if (error || !data) return { ok: false, error: error?.message || "Keputusan penyelesaian Return gagal disimpan." };
    revalidatePath("/dashboard/retur-pembelian");
    revalidatePath("/dashboard/pembelian");
    return { ok: true, id: data as string };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Keputusan penyelesaian Return gagal." };
  }
}


const DOWN_PAYMENT_BUCKET = "purchase-down-payment-evidence";

async function getDownPaymentContext(id: string, tenantId: string | null) {
  const admin = createAdminClient();
  const { data: dp } = await admin.from("purchase_down_payment_requests")
    .select("id,tenant_id,purchase_request_id,project_id,supplier_id,status,amount,code")
    .eq("tenant_id", tenantId).eq("id", id).maybeSingle();
  if (!dp) return null;
  const { data: request } = await admin.from("purchase_requests")
    .select("id,code,project_id,warehouse_id,supplier_id,status")
    .eq("tenant_id", tenantId).eq("id", dp.purchase_request_id).maybeSingle();
  if (!request) return null;
  return { dp, request };
}

async function uploadDownPaymentFiles(args: {
  downPaymentId: string;
  tenantId: string;
  actorUserId: string;
  files: File[];
  documentType: "request_support" | "payment_proof";
}) {
  const admin = createAdminClient();
  const uploadedPaths: string[] = [];
  try {
    for (const file of args.files) {
      if (file.size > MAX_FILE || !["application/pdf", "image/jpeg", "image/png"].includes(file.type)) {
        throw new Error("Dokumen DP harus PDF, JPG, atau PNG dan maksimal 10 MB per file.");
      }
      const safeName = file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(-100) || "dokumen-dp";
    const path = args.tenantId + "/" + args.downPaymentId + "/" + crypto.randomUUID() + "_" + safeName;
    const { error: uploadError } = await admin.storage.from(DOWN_PAYMENT_BUCKET)
      .upload(path, file, { contentType: file.type, upsert: false });
    if (uploadError) throw new Error("Dokumen " + file.name + " gagal diunggah.");
    uploadedPaths.push(path);
    const { error: recordError } = await admin.from("purchase_down_payment_documents").insert({
      tenant_id: args.tenantId,
      down_payment_id: args.downPaymentId,
      bucket_id: DOWN_PAYMENT_BUCKET,
      document_type: args.documentType,
      storage_path: path,
      file_name: file.name.slice(0, 255),
      mime_type: file.type,
      file_size: file.size,
      uploaded_by: args.actorUserId,
    });
      if (recordError) throw new Error("Pencatatan dokumen " + file.name + " gagal.");
    }
    return uploadedPaths;
  } catch (error) {
    if (uploadedPaths.length) {
      await admin.from("purchase_down_payment_documents").delete()
        .eq("tenant_id", args.tenantId).eq("down_payment_id", args.downPaymentId)
        .in("storage_path", uploadedPaths);
      await admin.storage.from(DOWN_PAYMENT_BUCKET).remove(uploadedPaths);
    }
    throw error;
  }
}

export async function createPurchaseDownPaymentRequest(formData: FormData): Promise<Result> {
  let createdDownPaymentId: string | null = null;
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.activeRole !== "Procurement" && actor.tenantRole !== "superadmin") {
      return { ok: false, error: "Pilih Mode Kerja Pembelian untuk membuat permintaan DP." };
    }
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) {
      return { ok: false, error: "Permission transaksi belum diberikan oleh Superadmin perusahaan." };
    }
    const requestId = String(formData.get("requestId") ?? "");
    const amount = Number(String(formData.get("amount") ?? "").replace(/\D/g, ""));
    const expectedDate = String(formData.get("expectedDeliveryDate") ?? "");
    const note = String(formData.get("requestNote") ?? "").trim();
    if (!uuid(requestId) || !Number.isFinite(amount) || amount <= 0 ||
        !/^\d{4}-\d{2}-\d{2}$/.test(expectedDate) || note.length > 1000) {
      return { ok: false, error: "PO, nilai DP, dan tanggal perkiraan kedatangan wajib valid." };
    }
    const { data: request } = await getRequest(requestId, actor.tenantId);
    if (!request || request.status !== "Menunggu Barang") {
      return { ok: false, error: "PO tidak tersedia untuk permintaan DP." };
    }
    const { data: outstandingReceivables, error: receivableError } = await createAdminClient().from("supplier_receivables")
      .select("id").eq("tenant_id", actor.tenantId).eq("supplier_id", request.supplier_id).gt("remaining_amount", 0);
    if (receivableError) return { ok: false, error: "Saldo piutang supplier gagal diperiksa. Muat ulang halaman." };
    if ((outstandingReceivables ?? []).length > 0) return { ok: false, error: "DP tidak dapat diajukan: supplier masih memiliki piutang terbuka yang harus diperhitungkan pada pembelian ini." };
    const estimatedPoValue = Number(request.estimated_weight_kg) * Number(request.price_per_kg);
    if (amount > estimatedPoValue) return { ok: false, error: "Nilai DP tidak boleh melebihi estimasi nilai PO (berat estimasi × harga per kg)." };
    await assertProjectAccess(actor.userId, request.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    await assertWarehouseAccess(actor.userId, request.project_id, request.warehouse_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);

    const files = formData.getAll("supportFiles").filter((v): v is File => v instanceof File && v.size > 0);
    if (!files.length || files.length > 15 || files.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 * 1024) {
      return { ok: false, error: "Lampirkan 1–15 dokumen pendukung dengan total maksimal 20 MB." };
    }
    for (const file of files) {
      if (file.size > MAX_FILE || !["application/pdf", "image/jpeg", "image/png"].includes(file.type)) {
        return { ok: false, error: "Dokumen DP harus PDF, JPG, atau PNG dan maksimal 10 MB per file." };
      }
    }

    const admin = createAdminClient();
    const { data: dpId, error } = await admin.rpc("create_purchase_down_payment_request_with_audit", {
      p_purchase_request_id: requestId,
      p_amount: amount,
      p_actor_user_id: actor.userId,
      p_expected_delivery_date: expectedDate,
      p_request_note: note || null,
    });
    if (error || !dpId) return { ok: false, error: error?.message ?? "Permintaan DP gagal dibuat." };
    createdDownPaymentId = dpId as string;

    await uploadDownPaymentFiles({
      downPaymentId: dpId as string,
      tenantId: actor.tenantId!,
      actorUserId: actor.userId,
      files,
      documentType: "request_support",
    });

    await notifyTenantRoles({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      recipientRoles: ["Cashier"],
      eventKey: "purchase.down_payment.requested",
      title: "Permintaan DP Pembelian",
      body: "Permintaan DP " + request.code + " menunggu pemeriksaan Kasir.",
      entityType: "purchase_down_payment_request",
      entityId: dpId as string,
      projectId: request.project_id,
      targetPath: `/dashboard/pembelian?open=dp&downPaymentId=${dpId}`,
    });
    revalidatePath("/dashboard/pembelian");
    return { ok: true, id: dpId as string };
  } catch (error) {
    return { ok: false, error: (error instanceof Error ? error.message : "Permintaan DP gagal disimpan.") + (createdDownPaymentId ? " Permintaan sudah tercatat; unggah ulang dokumen pendukung dari antrean DP." : ""), id: createdDownPaymentId ?? undefined };
  }
}


export async function uploadPurchaseDownPaymentSupport(downPaymentId: string, formData: FormData): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.activeRole !== "Procurement" && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Pembelian untuk mengunggah dokumen pendukung DP." };
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission transaksi belum diberikan oleh Superadmin perusahaan." };
    if (!uuid(downPaymentId)) return { ok: false, error: "Permintaan DP tidak valid." };
    const context = await getDownPaymentContext(downPaymentId, actor.tenantId);
    if (!context || context.dp.status !== "Menunggu Persetujuan") return { ok: false, error: "Dokumen pendukung hanya dapat ditambah saat DP menunggu persetujuan." };
    await assertProjectAccess(actor.userId, context.request.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    await assertWarehouseAccess(actor.userId, context.request.project_id, context.request.warehouse_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const files = formData.getAll("files").filter((v): v is File => v instanceof File && v.size > 0);
    if (!files.length || files.length > 15 || files.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 * 1024) return { ok: false, error: "Pilih 1–15 dokumen dengan total maksimal 20 MB." };
    await uploadDownPaymentFiles({ downPaymentId, tenantId: actor.tenantId!, actorUserId: actor.userId, files, documentType: "request_support" });
    revalidatePath("/dashboard/pembelian");
    return { ok: true };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Dokumen pendukung DP gagal diunggah." }; }
}

export async function approvePurchaseDownPayment(downPaymentId: string): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Cashier"]);
    if (actor.activeRole !== "Cashier" && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Kasir untuk menyetujui DP." };
    if (!(await hasPermission(actor.userId, "payment.post", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission pembayaran belum diberikan oleh Superadmin perusahaan." };
    if (!uuid(downPaymentId)) return { ok: false, error: "Permintaan DP tidak valid." };
    const context = await getDownPaymentContext(downPaymentId, actor.tenantId);
    if (!context) return { ok: false, error: "Permintaan DP tidak ditemukan." };
    await assertProjectAccess(actor.userId, context.request.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const { error } = await createAdminClient().rpc("approve_purchase_down_payment_with_audit", {
      p_down_payment_id: downPaymentId, p_actor_user_id: actor.userId,
    });
    if (error) return { ok: false, error: error.message };
    await notifyTenantRoles({
      tenantId: actor.tenantId, actorUserId: actor.userId, recipientRoles: ["Procurement"],
      eventKey: "purchase.down_payment.approved", title: "DP Disetujui",
      body: "Permintaan DP " + context.request.code + " disetujui. Silakan lanjutkan pembayaran.",
      entityType: "purchase_down_payment_request", entityId: downPaymentId,
      projectId: context.request.project_id, targetPath: `/dashboard/pembelian?purchaseRequestId=${context.request.id}`,
    });
    await notifyTenantRoles({
      tenantId: actor.tenantId, actorUserId: actor.userId, recipientRoles: ["Finance"],
      eventKey: "purchase.down_payment.payment_pending", title: "DP Menunggu Pembayaran",
      body: "DP untuk PO " + context.request.code + " telah disetujui. Silakan unggah bukti transfer dan proses pembayaran.",
      entityType: "purchase_down_payment_request", entityId: downPaymentId,
      projectId: context.request.project_id, targetPath: `/dashboard/pembelian?bucket=dp&downPaymentId=${downPaymentId}`,
    });
    revalidatePath("/dashboard/pembelian");
    return { ok: true };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Persetujuan DP gagal." }; }
}

export async function rejectPurchaseDownPayment(downPaymentId: string, reason: string): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Cashier"]);
    if (actor.activeRole !== "Cashier" && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Kasir untuk menolak DP." };
    if (!(await hasPermission(actor.userId, "payment.post", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission pembayaran belum diberikan oleh Superadmin perusahaan." };
    if (!uuid(downPaymentId) || reason.trim().length < 3 || reason.trim().length > 1000) return { ok: false, error: "Alasan penolakan wajib diisi." };
    const context = await getDownPaymentContext(downPaymentId, actor.tenantId);
    if (!context) return { ok: false, error: "Permintaan DP tidak ditemukan." };
    await assertProjectAccess(actor.userId, context.request.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const { error } = await createAdminClient().rpc("reject_purchase_down_payment_with_audit", {
      p_down_payment_id: downPaymentId, p_actor_user_id: actor.userId, p_rejection_reason: reason.trim(),
    });
    if (error) return { ok: false, error: error.message };
    await notifyTenantRoles({
      tenantId: actor.tenantId, actorUserId: actor.userId, recipientRoles: ["Procurement"],
      eventKey: "purchase.down_payment.rejected", title: "DP Ditolak",
      body: "Permintaan DP " + context.request.code + " ditolak dan PO dibatalkan.",
      entityType: "purchase_down_payment_request", entityId: downPaymentId,
      projectId: context.request.project_id, targetPath: "/dashboard/pembelian",
    });
    revalidatePath("/dashboard/pembelian");
    return { ok: true };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Penolakan DP gagal." }; }
}

export async function uploadPurchaseDownPaymentEvidence(downPaymentId: string, formData: FormData): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Cashier", "Finance"]);
    if (!["Cashier", "Finance"].includes(actor.activeRole ?? "") && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Finance atau Kasir untuk mengunggah bukti DP." };
    if (!(await hasPermission(actor.userId, "payment.post", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission pembayaran belum diberikan oleh Superadmin perusahaan." };
    if (!uuid(downPaymentId)) return { ok: false, error: "Permintaan DP tidak valid." };
    const context = await getDownPaymentContext(downPaymentId, actor.tenantId);
    if (!context || context.dp.status !== "Disetujui") return { ok: false, error: "DP belum disetujui untuk dibayar." };
    await assertProjectAccess(actor.userId, context.request.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const files = formData.getAll("files").filter((v): v is File => v instanceof File && v.size > 0);
    if (!files.length || files.length > 15 || files.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 * 1024) return { ok: false, error: "Pilih 1–15 file bukti dengan total maksimal 20 MB." };
    await uploadDownPaymentFiles({ downPaymentId, tenantId: actor.tenantId!, actorUserId: actor.userId, files, documentType: "payment_proof" });
    revalidatePath("/dashboard/pembelian");
    return { ok: true };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Bukti DP gagal diunggah." }; }
}

export async function payPurchaseDownPayment(downPaymentId: string): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Cashier", "Finance"]);
    if (!["Cashier", "Finance"].includes(actor.activeRole ?? "") && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Finance atau Kasir untuk membayar DP." };
    if (!(await hasPermission(actor.userId, "payment.post", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission pembayaran belum diberikan oleh Superadmin perusahaan." };
    if (!uuid(downPaymentId)) return { ok: false, error: "Permintaan DP tidak valid." };
    const context = await getDownPaymentContext(downPaymentId, actor.tenantId);
    if (!context || context.dp.status !== "Disetujui") return { ok: false, error: "DP belum disetujui atau sudah diproses." };
    await assertProjectAccess(actor.userId, context.request.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const { error } = await createAdminClient().rpc("pay_purchase_down_payment_with_audit", {
      p_down_payment_id: downPaymentId, p_actor_user_id: actor.userId,
    });
    if (error) return { ok: false, error: error.message };
    await notifyTenantRoles({
      tenantId: actor.tenantId, actorUserId: actor.userId, recipientRoles: ["Procurement", "Finance", "Management"],
      eventKey: "purchase.down_payment.paid", title: "DP Pembelian Dibayar",
      body: "Pembayaran DP untuk PO " + context.request.code + " telah dicatat.",
      entityType: "purchase_down_payment_request", entityId: downPaymentId,
      projectId: context.request.project_id, targetPath: `/dashboard/pembelian?bucket=dp&downPaymentId=${downPaymentId}`,
    });
    revalidatePath("/dashboard/pembelian");
    return { ok: true };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Pembayaran DP gagal." }; }
}

export async function setSupplierReceivableDecision(
  receivableId: string, acceptOffset: boolean, note: string
): Promise<Result> {
  try {
    const actor = await requireAnyRole(["Procurement"]);
    if (actor.activeRole !== "Procurement" && actor.tenantRole !== "superadmin") return { ok: false, error: "Pilih Mode Kerja Pembelian untuk mencatat keputusan supplier." };
    if (!(await hasPermission(actor.userId, "transaction.post_recognition", actor.tenantRole === "superadmin", actor.tenantId))) return { ok: false, error: "Permission transaksi belum diberikan oleh Superadmin perusahaan." };
    if (!uuid(receivableId) || typeof acceptOffset !== "boolean" || note.trim().length > 1000) return { ok: false, error: "Keputusan piutang supplier tidak valid." };
    const admin = createAdminClient();
    const { data: receivable } = await admin.from("supplier_receivables")
      .select("id,source_down_payment_id,supplier_id,status,remaining_amount")
      .eq("tenant_id", actor.tenantId).eq("id", receivableId).maybeSingle();
    if (!receivable) return { ok: false, error: "Piutang supplier tidak ditemukan." };
    const context = await getDownPaymentContext(receivable.source_down_payment_id, actor.tenantId);
    if (!context) return { ok: false, error: "Sumber piutang supplier tidak ditemukan." };
    await assertProjectAccess(actor.userId, context.request.project_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    await assertWarehouseAccess(actor.userId, context.request.project_id, context.request.warehouse_id, actor.tenantRole === "superadmin", actor.roles, actor.tenantId);
    const { error } = await admin.rpc("set_supplier_receivable_decision_with_audit", {
      p_supplier_receivable_id: receivableId, p_actor_user_id: actor.userId,
      p_accept_offset: acceptOffset, p_decision_note: note.trim() || null,
    });
    if (error) return { ok: false, error: error.message };
    await notifyTenantRoles({
      tenantId: actor.tenantId, actorUserId: actor.userId, recipientRoles: ["Cashier", "Finance"],
      eventKey: acceptOffset ? "supplier.receivable.offset_accepted" : "supplier.receivable.offset_refused",
      title: acceptOffset ? "Pemotongan Piutang Disetujui" : "Pemotongan Piutang Ditolak",
      body: "Keputusan supplier untuk piutang " + rupiahPlaceholder(receivable.remaining_amount) + " telah dicatat.",
      entityType: "supplier_receivable", entityId: receivableId,
      projectId: context.request.project_id, targetPath: "/dashboard/pembelian",
    });
    revalidatePath("/dashboard/pembelian");
    return { ok: true };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Keputusan supplier gagal disimpan." }; }
}

function rupiahPlaceholder(value: number) {
  return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Number(value));
}
