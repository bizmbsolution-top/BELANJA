"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createPurchaseRequest, savePurchaseDraft, updatePurchaseDraft, submitPurchaseDraft, recordPurchaseReceipt, uploadPurchasePaymentEvidence, payPurchasePayment, cancelReceivedPurchase, createPurchaseDownPaymentRequest, approvePurchaseDownPayment, rejectPurchaseDownPayment, uploadPurchaseDownPaymentEvidence, uploadPurchaseDownPaymentSupport, payPurchaseDownPayment, setSupplierReceivableDecision } from "./actions";
import { createSupplier } from "../supplier/actions";
import styles from "./purchase.module.css";
import PhotoEvidenceInput from "@/components/photo-evidence-input";

type Lookup = { id: string; code: string; name: string };
type RequestRow = { id: string; code: string; request_date: string; expected_delivery_date?: string | null; project_id: string; supplier_id: string; warehouse_id: string; category_id: string; estimated_weight_kg: number; estimated_value: number | null; price_per_kg: number; notes: string | null; status: string; created_at: string; ap_tax_enabled?:boolean; ap_tax_component_ids?:string[] };
type ReceiptRow = { id: string; code: string; purchase_request_id: string; receipt_date: string; value: number; value_unit: string; weight: number; weight_unit: string; accepted_weight_kg: number | null; rejected_weight_kg: number | null; received_weight_kg: number | null; rejection_reason: string | null; notes: string | null; status: string; decision_reason: string | null; completed_at: string | null; gross_purchase_amount?: number | null; supplier_credit_amount?: number | null; net_purchase_amount?: number | null; real_price_per_kg?: number | null };
type TaxOption = {id:string;code:string;name:string;tax_type:string;tax_direction:string;ar_tax_treatment:string;ap_tax_treatment:string;calculation_method:string;default_value:number};
type PaymentRow = { id: string; code: string; receipt_id: string; amount: number; status: string; requested_at: string; paid_at: string | null; payment_method: string | null; paid_amount?: number | null; tax_component_ids?:string[]; tax_added_amount?:number; tax_withheld_amount?:number; net_paid_amount?:number };
type SupplierBankAccount = { id:string; supplier_id:string; bank_name:string; account_name:string; account_number:string; is_primary:boolean };
type PaymentTransactionRow = {id:string;payment_request_id:string;amount:number;payment_method:string;paid_at:string;source_bank_account:string|null;supplier_bank_name:string|null;supplier_account_name:string|null;supplier_account_number:string|null;transfer_reference:string|null;tax_added_amount:number;tax_withheld_amount:number;net_paid_amount:number};
type LotRow = { id: string; source_receipt_id: string; is_problematic: boolean; problematic_reason: string | null; is_cancelled: boolean; cancellation_reason: string | null; is_returned: boolean; returned_weight_kg: number };
type DocRow = { id: string; receipt_id?: string; payment_request_id?: string; evidence_type?: string; file_name: string; mime_type?: string; signed_url: string | null };
type SupplierCreditRow = { id: string; supplier_id: string; returned_weight_kg: number; unit_price_per_kg: number; credit_amount: number; remaining_amount: number; status: string; return_code: string };
type DownPaymentRow = { id: string; purchase_request_id: string; project_id: string; supplier_id: string; code: string; amount: number; paid_amount?: number | null; status: string; request_note: string | null; requested_at: string; expected_delivery_date?: string | null };
type DownPaymentOrder = { id: string; code: string; project_id: string; warehouse_id: string; supplier_id: string; status: string; expected_delivery_date: string | null; estimated_weight_kg: number; price_per_kg: number; estimated_value: number | null; notes: string | null };
type DownPaymentDocRow = { id: string; down_payment_id: string; document_type: string; file_name: string; mime_type: string; signed_url: string | null };
type SupplierReceivableRow = { id: string; supplier_id: string; source_down_payment_id: string; source_receipt_id: string; original_amount: number; remaining_amount: number; status: string; supplier_decision_note: string | null; created_at: string };
type ReceivableAllocationRow = { id: string; receipt_id: string; supplier_receivable_id: string; amount: number };
export type PurchasePageData = { paymentTransactions:PaymentTransactionRow[]; supplierBankAccounts:SupplierBankAccount[]; projectCashBalances: { project_id: string; balance: number }[]; taxOptions:TaxOption[]; actorRoles: string[]; projects: Lookup[]; suppliers: Lookup[]; categories: Lookup[]; warehouses: Lookup[]; requests: RequestRow[]; receipts: ReceiptRow[]; payments: PaymentRow[]; lots: LotRow[]; receiptDocs: DocRow[]; paymentDocs: DocRow[]; warehouseProjects: { warehouse_id: string; project_id: string }[]; supplierCredits: SupplierCreditRow[]; downPayments: DownPaymentRow[]; downPaymentOrders: DownPaymentOrder[]; downPaymentDocs: DownPaymentDocRow[]; supplierReceivables: SupplierReceivableRow[]; receivableAllocations: ReceivableAllocationRow[] };

const rupiah = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);
const dateLabel = (value: string) => new Date(value + (value.length === 10 ? "T00:00:00" : "")).toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
const formatRupiahInput = (value: string) => { const digits = value.replace(/\D/g, ""); return digits ? new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Number(digits)) : ""; };


function PaymentEvidenceUploadForm({
  busy,
  onUpload,
}: {
  busy: boolean;
  onUpload: (form: HTMLFormElement) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [previewUrls, setPreviewUrls] = useState<string[]>([]);

  useEffect(() => {
    const urls = selectedFiles.map(file => URL.createObjectURL(file));
    setPreviewUrls(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [selectedFiles]);

  function removeFile(index: number) {
    const input = inputRef.current;
    if (!input) return;

    const transfer = new DataTransfer();
    Array.from(input.files ?? []).forEach((file, fileIndex) => {
      if (fileIndex !== index) transfer.items.add(file);
    });

    input.files = transfer.files;
    setSelectedFiles(Array.from(transfer.files));
  }

  return (
    <form
      onSubmit={event => {
        event.preventDefault();
        onUpload(event.currentTarget);
      }}
      onReset={() => setSelectedFiles([])}
    >
      <label>
        Upload Bukti Transfer
        <input
          ref={inputRef}
          name="files"
          type="file"
          accept="application/pdf,image/jpeg,image/png"
          multiple
          required
          disabled={busy}
          onChange={event => setSelectedFiles(Array.from(event.currentTarget.files ?? []))}
        />
      </label>

      {selectedFiles.length > 0 && (
        <div className={styles.previewGrid}>
          {selectedFiles.map((file, index) => (
            <div className={styles.previewItem} key={`${file.name}-${index}`}>
              {file.type.startsWith("image/") ? (
                <img className={styles.previewImage} src={previewUrls[index]} alt={`Preview ${file.name}`} />
              ) : (
                <a className={styles.previewPdf} href={previewUrls[index]} target="_blank" rel="noreferrer">
                  PDF · {file.name}
                </a>
              )}
              <span className={styles.previewName}>{file.name}</span>
              <button type="button" className={styles.removeFile} disabled={busy} onClick={() => removeFile(index)}>
                Hapus
              </button>
            </div>
          ))}
        </div>
      )}

      <button className={styles.secondary} type="submit" disabled={busy || selectedFiles.length === 0}>
        {busy ? "Mengunggah..." : "Upload Bukti"}
      </button>
    </form>
  );
}
export default function PurchaseManager({ data }: { data: PurchasePageData }) {
  const router = useRouter();
  const isProcurement = data.actorRoles.includes("Procurement") || data.actorRoles.includes("Superadmin");
  const isCashier = data.actorRoles.includes("Cashier");
  const isFinance = data.actorRoles.includes("Finance");
  const [showRequest, setShowRequest] = useState(false);
  const [editingDraft, setEditingDraft] = useState<RequestRow | null>(null);
  const requestFormRef = useRef<HTMLFormElement>(null);
  const [draftBusy, setDraftBusy] = useState<string | null>(null);
  const [activeBucket, setActiveBucket] = useState<"receipt" | "payment" | "paid" | "draft" | "dp" | "receivable" | null>(null);
  const [filterSupplier, setFilterSupplier] = useState("");
  const [filterWarehouse, setFilterWarehouse] = useState("");
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [filterSearch, setFilterSearch] = useState("");
  const [expandedRequestId, setExpandedRequestId] = useState<string | null>(null);
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const [expandedPaymentId, setExpandedPaymentId] = useState<string | null>(null);
  const [selectedPaymentId, setSelectedPaymentId] = useState<string | null>(null);
  const [selectedPaymentIds, setSelectedPaymentIds] = useState<string[]>([]);
  const [balanceWarning, setBalanceWarning] = useState<{ projectName: string; available: number; requested: number; shortage: number } | null>(null);
  const [receiptFor, setReceiptFor] = useState<RequestRow | null>(null);
  const [dpFor, setDpFor] = useState<RequestRow | null>(null);
  const [dpAmountText, setDpAmountText] = useState("");
  const [receiptWeightInput, setReceiptWeightInput] = useState("");
  const [receiptRejectedInput, setReceiptRejectedInput] = useState("0");
  const [receiptAcceptedInput, setReceiptAcceptedInput] = useState("");
  const [receiptRealPriceInput, setReceiptRealPriceInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [selectedProject, setSelectedProject] = useState("");
  const [paymentBusy, setPaymentBusy] = useState<string | null>(null);
  const [paymentTaxSelections,setPaymentTaxSelections]=useState<Record<string,string[]>>({});
  const [paymentMethods,setPaymentMethods]=useState<Record<string,"Tunai"|"Transfer">>({});
  const [paymentAmounts,setPaymentAmounts]=useState<Record<string,string>>({});
  const [paymentDates,setPaymentDates]=useState<Record<string,string>>({});
  const [sourceBankAccounts,setSourceBankAccounts]=useState<Record<string,string>>({});
  const [supplierBankSelections,setSupplierBankSelections]=useState<Record<string,string>>({});
  const [transferReferences,setTransferReferences]=useState<Record<string,string>>({});
  const [lotStatusBusy, setLotStatusBusy] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState("");
  const [supplierSearch, setSupplierSearch] = useState("");
  const [supplierDropdownOpen, setSupplierDropdownOpen] = useState(false);
  const supplierFieldRef = useRef<HTMLDivElement>(null);
  const [pricePerKgText, setPricePerKgText] = useState("");
  const [estimatedWeightText, setEstimatedWeightText] = useState("");
  const [purchaseTaxEnabled,setPurchaseTaxEnabled]=useState("no");
  const [purchaseTaxSelections,setPurchaseTaxSelections]=useState<string[]>([]);
  const [supplierFormOpen, setSupplierFormOpen] = useState(false);
  const [supplierSaving, setSupplierSaving] = useState(false);
  const [supplierFormError, setSupplierFormError] = useState("");
  const [pendingSupplierName, setPendingSupplierName] = useState("");
  const [supplierForm, setSupplierForm] = useState({ name: "", contactPerson: "", phone: "", email: "", address: "", notes: "" });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const downPaymentId = params.get("downPaymentId");
    if (params.get("open") === "dp" && downPaymentId) {
      setActiveBucket("dp");
      requestAnimationFrame(() => requestAnimationFrame(() => {
        document.getElementById(`down-payment-${downPaymentId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }));
      return;
    }
    const purchaseRequestId = params.get("purchaseRequestId");
    const paymentId = params.get("paymentId");
    if (paymentId) {
      const targetPayment = data.payments.find(row => row.id === paymentId);
      if (!targetPayment) return;
      setActiveBucket(targetPayment.status === "Lunas" ? "paid" : "payment");
      setSelectedPaymentId(targetPayment.id);
      setExpandedPaymentId(targetPayment.id);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        document.getElementById(`purchase-payment-${targetPayment.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }));
      return;
    }
    const receiptId = params.get("receiptId");
    const receiptRequestId = receiptId
      ? data.receipts.find(row => row.id === receiptId)?.purchase_request_id
      : null;
    const targetRequestId = purchaseRequestId || receiptRequestId || (downPaymentId
      ? data.downPayments.find(row => row.id === downPaymentId)?.purchase_request_id
      : null);
    if (!targetRequestId) return;

    // Kasir menindaklanjuti penerimaan dari antrean pembayaran, bukan antrean penerimaan barang.
    const receiptPayment = receiptId
      ? data.payments.find(row => row.receipt_id === receiptId && row.status === "Menunggu Pembayaran")
      : null;
    if (receiptId && data.actorRoles.includes("Cashier") && receiptPayment) {
      setActiveBucket("payment");
      setSelectedPaymentId(receiptPayment.id);
      setExpandedPaymentId(receiptPayment.id);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        document.getElementById(`purchase-payment-${receiptPayment.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }));
      return;
    }

    setActiveBucket("receipt");
    setSelectedRequestId(targetRequestId);
    setExpandedRequestId(targetRequestId);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(`purchase-order-${targetRequestId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }));
  }, [data.actorRoles, data.downPayments, data.payments, data.receipts]);

  useEffect(() => {
    if (!receiptFor) return;
    setReceiptWeightInput("");
    setReceiptRejectedInput("0");
    setReceiptAcceptedInput("");
    setReceiptRealPriceInput(receiptFor ? String(receiptFor.price_per_kg) : "");
  }, [receiptFor?.id, receiptFor?.price_per_kg]);

  const calculateAcceptedWeight = (actual: string, rejected: string) => {
    if (actual.trim() === "") return "";
    const actualNumber = Number(actual);
    const rejectedNumber = rejected.trim() === "" ? 0 : Number(rejected);
    if (!Number.isFinite(actualNumber) || !Number.isFinite(rejectedNumber)) return "";
    return Math.max(0, Math.round((actualNumber - rejectedNumber) * 1000) / 1000).toString();
  };

  const filteredSuppliers = useMemo(() => {
    const term = supplierSearch.trim().toLowerCase();
    return data.suppliers.filter(s => !term || [s.code, s.name].some(v => v.toLowerCase().includes(term)));
  }, [data.suppliers, supplierSearch]);

  useEffect(() => {
    if (!supplierDropdownOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (supplierFieldRef.current && !supplierFieldRef.current.contains(event.target as Node)) setSupplierDropdownOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    return () => document.removeEventListener("pointerdown", closeOnOutsideClick);
  }, [supplierDropdownOpen]);

  useEffect(() => {
    if (!pendingSupplierName) return;
    const created = data.suppliers.find(s => s.name.trim().toLowerCase() === pendingSupplierName.trim().toLowerCase());
    if (created) {
      setSupplierId(created.id);
      setSupplierSearch(`${created.code} · ${created.name}`);
      setPendingSupplierName("");
    }
  }, [data.suppliers, pendingSupplierName]);

  const warehousesForProject = useMemo(() => data.warehouses.filter(w => data.warehouseProjects.some(m => m.warehouse_id === w.id && m.project_id === selectedProject)), [data.warehouses, data.warehouseProjects, selectedProject]);
  const pendingPayments = data.payments.filter(p => p.status === "Menunggu Pembayaran").length;
  const paidPayments = data.payments.filter(p => p.status === "Lunas").length;
  const pendingDPs = data.downPayments.filter(dp => ["Menunggu Persetujuan", "Disetujui"].includes(dp.status)).length;
  const openReceivables = data.supplierReceivables.filter(item => Number(item.remaining_amount) > 0).length;
  const selectedSupplierReceivables = supplierId ? data.supplierReceivables.filter(item => item.supplier_id === supplierId && Number(item.remaining_amount) > 0 && item.status !== "Habis Digunakan") : [];
  const selectedSupplierReceivableTotal = selectedSupplierReceivables.reduce((sum, item) => sum + Number(item.remaining_amount), 0);
  const estimatedPurchaseValue = (Number(estimatedWeightText) || 0) * (Number(pricePerKgText.replace(/\D/g, "")) || 0);
  const selectedPurchaseTaxes=data.taxOptions.filter(t=>purchaseTaxSelections.includes(t.id));
  const estimatedPurchaseTax=selectedPurchaseTaxes.reduce((sum,t)=>sum+(t.calculation_method==="percent"?estimatedPurchaseValue*Number(t.default_value)/100:Number(t.default_value)),0);
  const estimatedPurchaseTotal=estimatedPurchaseValue+selectedPurchaseTaxes.filter(t=>t.ap_tax_treatment==="add").reduce((sum,t)=>sum+(t.calculation_method==="percent"?estimatedPurchaseValue*Number(t.default_value)/100:Number(t.default_value)),0)-selectedPurchaseTaxes.filter(t=>t.ap_tax_treatment==="withhold").reduce((sum,t)=>sum+(t.calculation_method==="percent"?estimatedPurchaseValue*Number(t.default_value)/100:Number(t.default_value)),0);
  const matchesRequest = (request: RequestRow | null) => {
    if (!request) return false;
    const supplier = lookup(data.suppliers, request.supplier_id);
    const warehouse = lookup(data.warehouses, request.warehouse_id);
    const term = filterSearch.trim().toLowerCase();
    const haystack = [request.code, supplier?.name, supplier?.code].filter(Boolean).join(" ").toLowerCase();
    const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 30);
    const withinDefaultHistory = activeBucket !== "paid" || filterFrom || filterTo || new Date(request.request_date + "T00:00:00") >= cutoff;
    return withinDefaultHistory && (!term || haystack.includes(term)) &&
      (!filterSupplier || request.supplier_id === filterSupplier) &&
      (!filterWarehouse || request.warehouse_id === filterWarehouse) &&
      (!filterFrom || request.request_date >= filterFrom) &&
      (!filterTo || request.request_date <= filterTo);
  };
  const visibleRequests = data.requests.filter(request => {
    if (activeBucket === "receipt" && request.status !== "Menunggu Barang" && request.id !== selectedRequestId) return false;
    return matchesRequest(request) && (!selectedRequestId || request.id === selectedRequestId);
  });
  const visiblePayments = data.payments.filter(payment => {
    if (activeBucket === "payment" && payment.status !== "Menunggu Pembayaran") return false;
    if (activeBucket === "paid" && !["Lunas","Dibatalkan"].includes(payment.status)) return false;
    if (activeBucket !== "payment" && activeBucket !== "paid") return false;
    const receipt = data.receipts.find(row => row.id === payment.receipt_id);
    const request = receipt ? data.requests.find(row => row.id === receipt.purchase_request_id) ?? null : null;
    return matchesRequest(request) && (!selectedPaymentId || payment.id === selectedPaymentId);
  });

  async function handleRequestSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setMessage("");
    const form = new FormData(event.currentTarget);
    const result = await createPurchaseRequest({
      requestDate: String(form.get("requestDate") ?? ""), projectId: String(form.get("projectId") ?? ""),
      supplierId: String(form.get("supplierId") ?? ""), warehouseId: String(form.get("warehouseId") ?? ""),
      categoryId: String(form.get("categoryId") ?? ""), estimatedWeightKg: String(form.get("estimatedWeightKg") ?? ""),
      estimatedValue: String(form.get("estimatedValue") ?? ""), pricePerKg: String(form.get("pricePerKg") ?? "").replace(/\./g, ""), notes: String(form.get("notes") ?? ""),
      apTaxEnabled: purchaseTaxEnabled === "yes", apTaxComponentIds: purchaseTaxEnabled === "yes" ? purchaseTaxSelections : [],
    });
    setSaving(false);
    if (!result.ok) { setError(result.error); return; }
    setMessage("Permintaan pembelian berhasil dibuat."); setShowRequest(false); setSelectedProject(""); setPricePerKgText(""); setPurchaseTaxEnabled("no"); setPurchaseTaxSelections([]); router.refresh();
  }


  async function handleDraftSave() {
    const form = requestFormRef.current;
    if (!form) return;
    setSaving(true); setError(""); setMessage("");
    const values = new FormData(form);
    const payload = {
      requestDate: String(values.get("requestDate") ?? ""), projectId: String(values.get("projectId") ?? ""),
      supplierId: String(values.get("supplierId") ?? ""), warehouseId: String(values.get("warehouseId") ?? ""),
      categoryId: String(values.get("categoryId") ?? ""), estimatedWeightKg: String(values.get("estimatedWeightKg") ?? ""),
      estimatedValue: String(values.get("estimatedValue") ?? ""), pricePerKg: String(values.get("pricePerKg") ?? "").replace(/\\./g, ""),
      notes: String(values.get("notes") ?? ""),
      apTaxEnabled: purchaseTaxEnabled === "yes", apTaxComponentIds: purchaseTaxEnabled === "yes" ? purchaseTaxSelections : [],
    };
    const result = editingDraft ? await updatePurchaseDraft(editingDraft.id,payload) : await savePurchaseDraft(payload);
    setSaving(false);
    if (!result.ok) { setError(result.error); return; }
    setMessage(editingDraft ? "Draft pembelian berhasil diperbarui." : "Draft pembelian berhasil disimpan. Draft dapat dikirim ke antrean penerimaan saat sudah siap.");
    setShowRequest(false); setEditingDraft(null); setSelectedProject(""); setSupplierId(""); setSupplierSearch(""); setPricePerKgText(""); setEstimatedWeightText(""); setPurchaseTaxEnabled("no"); setPurchaseTaxSelections([]); form.reset(); router.refresh();
  }

  function handleEditDraft(draft: RequestRow) {
    setError(""); setMessage(""); setEditingDraft(draft);
    setSelectedProject(draft.project_id); setSupplierId(draft.supplier_id);
    const supplier = lookup(data.suppliers,draft.supplier_id);
    setSupplierSearch(supplier ? supplier.code+" · "+supplier.name : "");
    setSupplierDropdownOpen(false); setSupplierFormOpen(false);
    setPricePerKgText(formatRupiahInput(String(draft.price_per_kg)));
    setEstimatedWeightText(String(draft.estimated_weight_kg));
    setPurchaseTaxEnabled(draft.ap_tax_enabled ? "yes" : "no");
    setPurchaseTaxSelections(draft.ap_tax_enabled ? (draft.ap_tax_component_ids ?? []) : []);
    setShowRequest(true);
  }

  async function handleSubmitDraft(id: string) {
    setDraftBusy(id); setError(""); setMessage("");
    const result = await submitPurchaseDraft(id);
    setDraftBusy(null);
    if (!result.ok) { setError(result.error); return; }
    setMessage("Draft berhasil dikirim dan masuk ke status Menunggu Barang.");
    router.refresh();
  }

  async function handleDownPaymentSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dpFor) return;
    setSaving(true); setError(""); setMessage("");
    const form = new FormData(event.currentTarget);
    form.set("requestId", dpFor.id);
    form.set("amount", dpAmountText.replace(/\D/g, ""));
    const result = await createPurchaseDownPaymentRequest(form);
    setSaving(false);
    if (!result.ok) { setError(result.error); if (result.id) setDpFor(null); router.refresh(); return; }
    setMessage("Permintaan DP berhasil dikirim ke antrean Kasir.");
    setDpFor(null); router.refresh();
  }


  async function handleDPSupportUpload(id: string, form: HTMLFormElement) {
    setPaymentBusy(id); setError(""); setMessage("");
    const result = await uploadPurchaseDownPaymentSupport(id, new FormData(form));
    setPaymentBusy(null);
    if (!result.ok) { setError(result.error); return; }
    setMessage("Dokumen pendukung DP berhasil diunggah.");
    form.reset(); router.refresh();
  }

  async function handleApproveDP(id: string) {
    setPaymentBusy(id); setError(""); setMessage("");
    const result = await approvePurchaseDownPayment(id);
    setPaymentBusy(null);
    if (!result.ok) { setError(result.error); return; }
    setMessage("Permintaan DP disetujui. Kasir dapat mengunggah bukti transfer dan membayar.");
    router.refresh();
  }

  async function handleRejectDP(id: string) {
    const reason = window.prompt("Alasan penolakan DP (PO akan dibatalkan):");
    if (reason === null) return;
    if (reason.trim().length < 3) { setError("Alasan penolakan wajib diisi minimal 3 karakter."); return; }
    setPaymentBusy(id); setError(""); setMessage("");
    const result = await rejectPurchaseDownPayment(id, reason.trim());
    setPaymentBusy(null);
    if (!result.ok) { setError(result.error); return; }
    setMessage("DP ditolak dan PO terkait dibatalkan.");
    router.refresh();
  }

  async function handleDPEvidenceUpload(id: string, form: HTMLFormElement) {
    setPaymentBusy(id); setError(""); setMessage("");
    const result = await uploadPurchaseDownPaymentEvidence(id, new FormData(form));
    setPaymentBusy(null);
    if (!result.ok) { setError(result.error); return; }
    setMessage("Bukti transfer DP berhasil diunggah.");
    form.reset(); router.refresh();
  }

  async function handlePayDP(id: string) {
    setPaymentBusy(id); setError(""); setMessage("");
    const result = await payPurchaseDownPayment(id);
    setPaymentBusy(null);
    if (!result.ok) { setError(result.error); return; }
    setMessage("Pembayaran DP berhasil dicatat dan saldo Project diperbarui.");
    router.refresh();
  }

  async function handleSupplierOffsetDecision(id: string, accept: boolean) {
    const note = window.prompt(accept ? "Catatan persetujuan supplier (opsional):" : "Catatan penolakan supplier (opsional):");
    if (note === null) return;
    setPaymentBusy(id); setError(""); setMessage("");
    const result = await setSupplierReceivableDecision(id, accept, note.trim());
    setPaymentBusy(null);
    if (!result.ok) { setError(result.error); return; }
    setMessage(accept ? "Persetujuan pemotongan piutang supplier berhasil dicatat." : "Penolakan supplier dicatat. Pembayaran Kasir akan tetap diblokir selama saldo ini tersisa.");
    router.refresh();
  }

  async function handleSupplierSubmit() {
    setSupplierSaving(true); setSupplierFormError("");
    const result = await createSupplier(supplierForm);
    setSupplierSaving(false);
    if (!result.ok) { setSupplierFormError(result.error); return; }
    setPendingSupplierName(supplierForm.name.trim());
    setSupplierSearch(supplierForm.name.trim());
    setSupplierId(""); setSupplierFormOpen(false); setSupplierDropdownOpen(false);
    setSupplierForm({ name: "", contactPerson: "", phone: "", email: "", address: "", notes: "" });
    router.refresh();
  }

  async function handleReceiptSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!receiptFor) return;
    setSaving(true); setError(""); setMessage("");
    const form = new FormData(event.currentTarget); form.set("requestId", receiptFor.id);
    const result = await recordPurchaseReceipt(form);
    setSaving(false);
    if (!result.ok) { setError(result.error); return; }
    setMessage("Penerimaan berhasil disimpan. Jika diterima, pengajuan pembayaran dibuat otomatis.");
    setReceiptFor(null); router.refresh();
  }

  async function handlePaymentUpload(paymentId: string, form: HTMLFormElement) {
    setPaymentBusy(paymentId); setError(""); setMessage("");
    const result = await uploadPurchasePaymentEvidence(paymentId, new FormData(form));
    setPaymentBusy(null);
    if (!result.ok) { setError(result.error); return; }
    setMessage("Bukti Transfer berhasil diunggah."); form.reset(); router.refresh();
  }

  function paymentNetAmount(payment: PaymentRow) {
    const receipt = data.receipts.find(row => row.id === payment.receipt_id);
    const taxIds = paymentTaxSelections[payment.id] ?? payment.tax_component_ids ?? [];
    const base = Number(receipt?.gross_purchase_amount ?? payment.amount);
    const taxDelta = data.taxOptions.filter(t => taxIds.includes(t.id)).reduce((sum, t) => {
      const amount = t.calculation_method === "percent" ? base * Number(t.default_value) / 100 : Number(t.default_value);
      return sum + (t.ap_tax_treatment === "add" ? amount : -amount);
    }, 0);
    return Math.max(0, Number(payment.amount) + taxDelta);
  }

  function togglePaymentSelection(payment: PaymentRow, projectId: string, projectName: string) {
    if (selectedPaymentIds.includes(payment.id)) {
      setSelectedPaymentIds(current => current.filter(id => id !== payment.id));
      return;
    }
    setSelectedPaymentIds(current => [...current, payment.id]);
  }

  async function handlePay(paymentId: string) {
    const payment=data.payments.find(row=>row.id===paymentId);
    if(!payment)return;
    const method=paymentMethods[paymentId]??"Tunai";
    const amount=Number((paymentAmounts[paymentId]??String(Math.max(0,Number(payment.amount)-Number(payment.paid_amount??0)))).replace(/\\./g,""));
    if(!Number.isFinite(amount)||amount<=0){setError("Nominal pembayaran harus lebih besar dari nol.");return;}
    setPaymentBusy(paymentId); setError(""); setMessage("");
    const result = await payPurchasePayment(paymentId,{amount,paymentMethod:method,paidAt:paymentDates[paymentId]??new Date().toISOString().slice(0,10),sourceBankAccount:sourceBankAccounts[paymentId]??"",supplierBankAccountId:supplierBankSelections[paymentId]??"",transferReference:transferReferences[paymentId]??""},paymentTaxSelections[paymentId]??payment.tax_component_ids??[]);
    setPaymentBusy(null);
    if (!result.ok) { setError(result.error); return; }
    setSelectedPaymentIds(current => current.filter(id => id !== paymentId));
    setMessage("Pembayaran berhasil dicatat. Sisa tagihan tetap tersedia bila pembayaran belum lunas."); router.refresh();
  }

  async function handleCancelReceivedPurchase(paymentId: string) {
    const reason = window.prompt("Alasan pembatalan penerimaan (wajib):");
    if (reason === null) return;
    if (reason.trim().length < 3) { setError("Alasan pembatalan wajib diisi minimal 3 karakter."); return; }
    setPaymentBusy(paymentId); setError(""); setMessage("");
    const result = await cancelReceivedPurchase(paymentId, reason.trim());
    setPaymentBusy(null);
    if (!result.ok) { setError(result.error); return; }
    setMessage("Penerimaan dibatalkan. Pengajuan pembayaran dihentikan dan Lot dikeluarkan dari stok tersedia. Riwayat tetap tersimpan.");
    router.refresh();
  }

  function lookup(list: Lookup[], id: string) { return list.find(item => item.id === id); }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div><p className={styles.eyebrow}>OPERASIONAL</p><h1>Pembelian</h1><p>Permintaan pembelian, pemeriksaan penerimaan, dan pembayaran berdasarkan barang yang diterima.</p></div>
        {isProcurement && <button className={styles.primary} type="button" onClick={() => { setError(""); setSupplierId(""); setSupplierSearch(""); setSupplierFormOpen(false); setPricePerKgText(""); setEstimatedWeightText(""); setShowRequest(true); }}>+ Buat Permintaan</button>}
      </header>
      {!activeBucket && <section className={styles.metrics}>
        <button type="button" className={styles.statusTile} onClick={() => { setActiveBucket("draft"); setSelectedRequestId(null); setSelectedPaymentId(null); }}><strong>{data.requests.filter(r => r.status === "Draft").length}</strong><span>Draft Pembelian</span><small>Belum disubmit</small></button>
        <button type="button" className={styles.statusTile} onClick={() => { setActiveBucket("receipt"); setSelectedRequestId(null); setSelectedPaymentId(null); }}><strong>{data.requests.filter(r => r.status === "Menunggu Barang").length}</strong><span>Tunggu Penerimaan</span><small>Menunggu pemeriksaan barang</small></button>
        <button type="button" className={styles.statusTile} onClick={() => { setActiveBucket("payment"); setSelectedRequestId(null); setSelectedPaymentId(null); }}><strong>{pendingPayments}</strong><span>Tunggu Pelunasan</span><small>Antrean pembayaran</small></button>
        <button type="button" className={styles.statusTile} onClick={() => { setActiveBucket("paid"); setSelectedRequestId(null); setSelectedPaymentId(null); }}><strong>{paidPayments}</strong><span>Pembelian Lunas</span><small>Riwayat pembayaran</small></button>
        <button type="button" className={styles.statusTile} onClick={() => setActiveBucket("dp")}><strong>{pendingDPs}</strong><span>Down Payment</span><small>Antrean persetujuan dan pembayaran</small></button>
        <button type="button" className={styles.statusTile} onClick={() => setActiveBucket("receivable")}><strong>{openReceivables}</strong><span>Piutang Supplier</span><small>Konfirmasi pemotongan</small></button>
      </section>}
      {activeBucket && <section className={styles.section}>
        <div className={styles.sectionHeading}>
          <div><h2>{activeBucket === "draft" ? "Draft Pembelian" : activeBucket === "receipt" ? "Tunggu Penerimaan" : activeBucket === "payment" ? "Tunggu Pelunasan" : activeBucket === "dp" ? "Down Payment" : activeBucket === "receivable" ? "Piutang Supplier" : "Pembelian Lunas"}</h2>
          <p>{activeBucket === "draft" ? data.requests.filter(r => r.status === "Draft").length + " draft pembelian" : activeBucket === "receipt" ? visibleRequests.length + " permintaan" : activeBucket === "dp" ? data.downPayments.length + " permintaan DP" : activeBucket === "receivable" ? data.supplierReceivables.length + " piutang supplier" : visiblePayments.length + " pengajuan pembayaran"}</p></div>
          <button type="button" className={styles.secondary} onClick={() => { setActiveBucket(null); setFilterSupplier(""); setFilterWarehouse(""); setFilterFrom(""); setFilterTo(""); setFilterSearch(""); setExpandedRequestId(null); setExpandedPaymentId(null); setSelectedRequestId(null); setSelectedPaymentId(null); }}>Kembali ke Status</button>
        </div>
        {activeBucket !== "draft" && <div className={styles.filterPanel}>
          <input aria-label="Cari nomor order atau supplier" placeholder="Cari nomor order / supplier..." value={filterSearch} onChange={e => setFilterSearch(e.target.value)} />
          <select aria-label="Filter supplier" value={filterSupplier} onChange={e => setFilterSupplier(e.target.value)}><option value="">Semua Supplier</option>{data.suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          <select aria-label="Filter gudang" value={filterWarehouse} onChange={e => setFilterWarehouse(e.target.value)}><option value="">Semua Gudang</option>{data.warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
          <label>Dari tanggal<input type="date" value={filterFrom} onChange={e => setFilterFrom(e.target.value)} /></label>
          <label>Sampai tanggal<input type="date" value={filterTo} onChange={e => setFilterTo(e.target.value)} /></label>
          <button type="button" className={styles.secondary} onClick={() => { setFilterSupplier(""); setFilterWarehouse(""); setFilterFrom(""); setFilterTo(""); setFilterSearch(""); }}>Reset Filter</button>
        </div>}

        {activeBucket === "dp" && <div className={styles.receipts}>
          {data.downPayments.length === 0 ? <div className={styles.empty}><h3>Belum ada permintaan DP</h3><p>Permintaan Down Payment dari Procurement akan tampil di sini.</p></div> : data.downPayments.map(dp => {
            const po = data.downPaymentOrders.find(row => row.id === dp.purchase_request_id);
            const supplier = lookup(data.suppliers, dp.supplier_id);
            const project = lookup(data.projects, dp.project_id);
            const overdue = Boolean(po?.expected_delivery_date && po.status === "Menunggu Barang" && po.expected_delivery_date < new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date()));
            const docs = data.downPaymentDocs.filter(doc => doc.down_payment_id === dp.id);
            const supportDocs = docs.filter(doc => doc.document_type === "request_support");
            const paymentDocs = docs.filter(doc => doc.document_type === "payment_proof");
            return <article className={styles.paymentCard} id={`down-payment-${dp.id}`} key={dp.id}>
            <div className={styles.cardTop}><div><span className={styles.code}>{dp.code}</span><span className={dp.status === "Lunas" || dp.status === "Selesai" ? styles.good : dp.status === "Ditolak" ? styles.bad : styles.pending}>{dp.status}</span><h3>{po?.code ?? "PO"} · {supplier?.name ?? "Supplier"}</h3><p>{project?.code} {project?.name} · Perkiraan tiba: {po?.expected_delivery_date ? dateLabel(po.expected_delivery_date) : "Belum ditentukan"} {overdue && <span className={styles.bad}>Terlambat</span>}</p></div><strong className={styles.amount}>{rupiah(Number(dp.amount))}</strong></div>
              {dp.request_note && <p className={styles.note}>{dp.request_note}</p>}
              {isProcurement && dp.status === "Menunggu Persetujuan" && supportDocs.length === 0 && <form className={styles.cashierActions} onSubmit={event => { event.preventDefault(); void handleDPSupportUpload(dp.id, event.currentTarget); }}>
                <div><PhotoEvidenceInput name="files" label="Bukti Barang Siap di Gudang Supplier" accept="application/pdf,image/jpeg,image/png" cameraAccept="image/jpeg,image/png" multiple required /><small>PDF, JPG, PNG · maksimal 15 file · 10 MB per file.</small></div>
                <button type="submit" className={styles.secondary} disabled={paymentBusy === dp.id}>{paymentBusy === dp.id ? "Mengunggah..." : "Unggah Dokumen"}</button>
              </form>}

              {po && <div className={styles.facts}><span><small>Estimasi Berat PO</small><b>{Number(po.estimated_weight_kg).toLocaleString("id-ID")} kg</b></span><span><small>Harga/kg</small><b>{rupiah(Number(po.price_per_kg))}</b></span><span><small>Estimasi Nilai PO</small><b>{rupiah(Number(po.estimated_weight_kg) * Number(po.price_per_kg))}</b></span><span><small>Estimasi Kadar</small><b>{po.estimated_value == null ? "—" : Number(po.estimated_value).toLocaleString("id-ID") + " %"}</b></span></div>}
              {po?.notes && <p className={styles.note}>Catatan PO: {po.notes}</p>}
              <div className={styles.docLinks}>{supportDocs.map(doc => doc.signed_url && <a key={doc.id} href={doc.signed_url} target="_blank" rel="noreferrer">Dokumen pendukung · {doc.file_name}</a>)}</div>
              <div className={styles.docLinks}>{paymentDocs.map(doc => doc.signed_url && <a key={doc.id} href={doc.signed_url} target="_blank" rel="noreferrer">Bukti transfer · {doc.file_name}</a>)}</div>
              {isCashier && dp.status === "Menunggu Persetujuan" && <div className={styles.cashierActions}>
                <button type="button" className={styles.primary} disabled={paymentBusy === dp.id} onClick={() => void handleApproveDP(dp.id)}>{paymentBusy === dp.id ? "Memproses..." : "Setujui DP"}</button>
                <button type="button" className={styles.secondary} disabled={paymentBusy === dp.id} onClick={() => void handleRejectDP(dp.id)}>Tolak DP & Batalkan PO</button>
              </div>}
              {(isCashier || isFinance) && dp.status === "Disetujui" && <div className={styles.cashierActions}>
                <PaymentEvidenceUploadForm busy={paymentBusy === dp.id} onUpload={form => void handleDPEvidenceUpload(dp.id, form)} />
                <button type="button" className={styles.primary} disabled={paymentBusy === dp.id || paymentDocs.length === 0} onClick={() => void handlePayDP(dp.id)}>{paymentBusy === dp.id ? "Memproses..." : "Bayar DP"}</button>
                {paymentDocs.length === 0 && <small>Unggah bukti transfer sebelum pembayaran DP dapat dicatat.</small>}
              </div>}
            </article>;
          })}
        </div>}
        {activeBucket === "receivable" && <div className={styles.receipts}>
          {data.supplierReceivables.length === 0 ? <div className={styles.empty}><h3>Belum ada piutang supplier</h3><p>Piutang muncul jika DP yang dibayar melebihi nilai akhir barang yang diterima.</p></div> : data.supplierReceivables.map(item => {
            const dp = data.downPayments.find(row => row.id === item.source_down_payment_id);
            const po = dp ? data.downPaymentOrders.find(row => row.id === dp.purchase_request_id) : null;
            const supplier = lookup(data.suppliers, item.supplier_id);
            const project = dp ? lookup(data.projects, dp.project_id) : null;
            return <article className={styles.paymentCard} key={item.id}>
              <div className={styles.cardTop}><div><span className={styles.code}>{po?.code ?? "PO"}</span><span className={item.status === "Disetujui" ? styles.good : item.status === "Ditolak" ? styles.bad : styles.pending}>{item.status}</span><h3>{supplier?.name ?? "Supplier"}</h3><p>{project?.code} {project?.name} · Dibuat {dateLabel(item.created_at.slice(0,10))}</p></div><strong className={styles.amount}>{rupiah(Number(item.remaining_amount))}</strong></div>
              <div className={styles.facts}><span><small>Piutang Awal</small><b>{rupiah(Number(item.original_amount))}</b></span><span><small>Sisa Piutang</small><b>{rupiah(Number(item.remaining_amount))}</b></span></div>
              {item.supplier_decision_note && <p className={styles.note}>Catatan supplier: {item.supplier_decision_note}</p>}
              {isProcurement && ["Menunggu Konfirmasi Supplier", "Ditolak"].includes(item.status) && Number(item.remaining_amount) > 0 && <div className={styles.cashierActions}>
                <button type="button" className={styles.primary} disabled={paymentBusy === item.id} onClick={() => void handleSupplierOffsetDecision(item.id, true)}>Supplier Setuju Dipotong</button>
                <button type="button" className={styles.secondary} disabled={paymentBusy === item.id} onClick={() => void handleSupplierOffsetDecision(item.id, false)}>Supplier Menolak</button>
              </div>}
              {item.status === "Ditolak" && <p className={styles.notice}>Keputusan sebelumnya menolak pemotongan. Procurement dapat mencatat ulang keputusan jika pada pembelian berikutnya supplier menyetujui pemotongan piutang.</p>}
            </article>;
          })}
        </div>}
        {activeBucket === "draft" && <div className={styles.receipts}>{data.requests.filter(r => r.status === "Draft").length === 0 ? <div className={styles.empty}><h3>Belum ada draft pembelian</h3><p>Draft yang disimpan Procurement akan tampil di sini.</p></div> : data.requests.filter(r => r.status === "Draft").map(draft => { const supplier = lookup(data.suppliers, draft.supplier_id); const project = lookup(data.projects, draft.project_id); const warehouse = lookup(data.warehouses, draft.warehouse_id); const category = lookup(data.categories, draft.category_id); return <article className={styles.requestCard} key={draft.id}><div className={styles.cardTop}><div><span className={styles.code}>{draft.code}</span><span className={styles.neutral}>Draft</span><h3>{supplier?.name ?? "Supplier"}</h3><p>{project?.code} · {project?.name} · {warehouse?.name}</p></div></div><div className={styles.cardQuickFacts}><span><small>Kategori</small><b>{category?.name ?? "—"}</b></span><span><small>Berat</small><b>{Number(draft.estimated_weight_kg).toLocaleString("id-ID")} kg</b></span><span><small>Kadar</small><b>{draft.estimated_value == null ? "—" : Number(draft.estimated_value).toLocaleString("id-ID") + " %"}</b></span><span><small>Harga/kg</small><b>{rupiah(Number(draft.price_per_kg))}</b></span><span><small>Nilai Estimasi 100%</small><b>{rupiah(Number(draft.estimated_weight_kg) * Number(draft.price_per_kg))}</b></span></div>{draft.notes && <p className={styles.note}>{draft.notes}</p>}{isProcurement && <div className={styles.cashierActions}><button type="button" className={styles.secondary} disabled={draftBusy === draft.id} onClick={() => handleEditDraft(draft)}>Edit Draft</button><button type="button" className={styles.primary} disabled={draftBusy === draft.id} onClick={() => void handleSubmitDraft(draft.id)}>{draftBusy === draft.id ? "Mengirim..." : "Kirim ke Menunggu Penerimaan"}</button></div>}</article>; })}</div>}
        {activeBucket === "receipt" && visibleRequests.length === 0 && <div className={styles.empty}><h3>Tidak ada permintaan menunggu penerimaan</h3><p>Coba ubah filter pencarian atau periode.</p></div>}
        {(activeBucket === "payment" || activeBucket === "paid") && visiblePayments.length === 0 && <div className={styles.empty}><h3>Tidak ada data pembayaran</h3><p>Coba ubah filter supplier, gudang, atau tanggal.</p></div>}
      </section>}
      {balanceWarning && <div className={styles.balanceModalBackdrop} role="presentation" onClick={() => setBalanceWarning(null)}>
        <section className={styles.balanceModal} role="alertdialog" aria-modal="true" aria-labelledby="purchase-balance-warning-title" onClick={event => event.stopPropagation()}>
          <h2 id="purchase-balance-warning-title">Saldo Kas Project tidak mencukupi</h2>
          <p>Project {balanceWarning.projectName}</p>
          <div><span>Saldo tersedia</span><b>{rupiah(balanceWarning.available)}</b></div>
          <div><span>Akumulasi pembayaran dipilih</span><b>{rupiah(balanceWarning.requested)}</b></div>
          <div className={styles.balanceShortage}><span>Kekurangan saldo</span><strong>{rupiah(balanceWarning.shortage)}</strong></div>
          <p className={styles.balanceAdvice}>Segera ajukan top up dana kepada Finance sebelum melanjutkan pembayaran.</p>
          <button type="button" className={styles.primary} onClick={() => setBalanceWarning(null)}>Mengerti</button>
        </section>
      </div>}
      {(message || error) && <p className={error ? styles.error : styles.success} role={error ? "alert" : "status"}>{error || message}</p>}

      {showRequest && <section className={styles.formCard}>
        <div className={styles.formTitle}><div><h2>{editingDraft ? "Edit Draft Pembelian · "+editingDraft.code : "Permintaan Pembelian Baru"}</h2><p>Pembayaran diajukan setelah barang diterima dan lolos pemeriksaan.</p></div><button type="button" className={styles.close} onClick={() => { setShowRequest(false); setEditingDraft(null); }}>×</button></div>
        <form key={editingDraft?.id ?? "new-purchase"} ref={requestFormRef} className={styles.form} onSubmit={editingDraft ? event => { event.preventDefault(); void handleDraftSave(); } : handleRequestSubmit}>
          <label>Tanggal Permintaan<input name="requestDate" type="date" defaultValue={editingDraft?.request_date ?? new Date().toISOString().slice(0,10)} required /></label>
          <label>Project<select name="projectId" value={selectedProject} onChange={e => setSelectedProject(e.target.value)} required><option value="">Pilih Project</option>{data.projects.map(p => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
          <div className={styles.supplierField} ref={supplierFieldRef}>
            <label htmlFor="purchase-supplier-search">Supplier</label>
            <input type="hidden" name="supplierId" value={supplierId} />
            <input id="purchase-supplier-search" className={styles.supplierSearch} value={supplierSearch} placeholder="Cari nama atau kode supplier..." autoComplete="off" onFocus={e => { setSupplierDropdownOpen(true); e.currentTarget.select(); }} onChange={e => { setSupplierSearch(e.target.value); setSupplierId(""); setSupplierDropdownOpen(true); }} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (filteredSuppliers.length === 1) { const match = filteredSuppliers[0]; setSupplierId(match.id); setSupplierSearch(match.code + " · " + match.name); setSupplierDropdownOpen(false); } } }} required={!supplierId} aria-expanded={supplierDropdownOpen} aria-controls="purchase-supplier-options" />
            {supplierDropdownOpen && <div className={styles.supplierDropdown} id="purchase-supplier-options">
              {filteredSuppliers.length > 0 ? filteredSuppliers.map(s => <button type="button" className={styles.supplierOption} key={s.id} onClick={() => { setSupplierId(s.id); setSupplierSearch(s.code + " · " + s.name); setSupplierDropdownOpen(false); }}>{s.code} · {s.name}</button>) : <div className={styles.supplierNoResults}><span>Supplier tidak ditemukan.</span><button type="button" className={styles.supplierAdd} onClick={() => { setSupplierFormError(""); setSupplierForm({ ...supplierForm, name: supplierSearch.trim() }); setSupplierFormOpen(true); }}>＋ Add New Supplier</button></div>}
            </div>}
            {supplierFormOpen && <div className={styles.supplierQuickForm} onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }}>
              <div className={styles.formTitle}><div><h2>Master Supplier · Tambah Baru</h2><p>Kode supplier dibuat otomatis saat disimpan.</p></div><button type="button" className={styles.close} onClick={() => setSupplierFormOpen(false)}>×</button></div>
              <div className={styles.supplierQuickGrid}>
                <label>Nama Supplier *<input value={supplierForm.name} onChange={e => setSupplierForm({ ...supplierForm, name: e.target.value })} maxLength={160} required /></label>
                <label>Nama Kontak<input value={supplierForm.contactPerson} onChange={e => setSupplierForm({ ...supplierForm, contactPerson: e.target.value })} maxLength={120} /></label>
                <label>Nomor Telepon<input value={supplierForm.phone} onChange={e => setSupplierForm({ ...supplierForm, phone: e.target.value })} maxLength={40} /></label>
                <label>Email<input type="email" value={supplierForm.email} onChange={e => setSupplierForm({ ...supplierForm, email: e.target.value })} maxLength={254} /></label>
                <label className={styles.supplierQuickWide}>Alamat<textarea rows={2} value={supplierForm.address} onChange={e => setSupplierForm({ ...supplierForm, address: e.target.value })} maxLength={500} /></label>
                <label className={styles.supplierQuickWide}>Catatan<textarea rows={2} value={supplierForm.notes} onChange={e => setSupplierForm({ ...supplierForm, notes: e.target.value })} maxLength={1000} /></label>
              </div>
              {supplierFormError && <p className={styles.error} role="alert">{supplierFormError}</p>}
              <div className={styles.actions}><button type="button" className={styles.secondary} onClick={() => setSupplierFormOpen(false)}>Batal</button><button type="button" className={styles.primary} disabled={supplierSaving || !supplierForm.name.trim()} onClick={() => void handleSupplierSubmit()}>{supplierSaving ? "Menyimpan..." : "Simpan Supplier"}</button></div>
            </div>}
            {supplierId && selectedSupplierReceivables.length > 0 && <div className={styles.notice}>
              <strong>Piutang supplier masih terbuka: {rupiah(selectedSupplierReceivableTotal)}</strong>
              <span>DP tidak diajukan untuk supplier ini. Saat barang pembelian baru diterima, Procurement dapat mencatat persetujuan pemotongan sesuai kesepakatan supplier.</span>
              {selectedSupplierReceivables.map(item => {
                const sourceDp = data.downPayments.find(dp => dp.id === item.source_down_payment_id);
                const sourcePo = sourceDp ? data.downPaymentOrders.find(po => po.id === sourceDp.purchase_request_id) : null;
                return <small key={item.id}>{sourcePo?.code ?? "PO sumber"} · Sisa piutang {rupiah(Number(item.remaining_amount))} · {item.status}</small>;
              })}
            </div>}
          </div>
          <label>Warehouse Tujuan<select name="warehouseId" required defaultValue={editingDraft?.warehouse_id ?? ""} disabled={!selectedProject || warehousesForProject.length===0}><option value="">Pilih Warehouse</option>{warehousesForProject.map(w => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select>{selectedProject && warehousesForProject.length===0 && <small className={styles.warehouseHint}>Belum ada gudang dari Master Gudang yang dihubungkan ke Project ini. Superadmin perlu mengatur hubungan Project–Gudang di menu Master Gudang.</small>}</label>
          <label>Kategori<select name="categoryId" required defaultValue={editingDraft?.category_id ?? ""}><option value="">Pilih Kategori</option>{data.categories.map(c => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select></label>
          <label>Estimasi Berat (kg)<input name="estimatedWeightKg" type="number" min="0.001" step="0.001" required value={estimatedWeightText} onChange={e => setEstimatedWeightText(e.target.value)} placeholder="Contoh: 10000" /></label>
          <label>Estimasi Kadar (%)<input name="estimatedValue" type="number" min="0" max="100" step="0.0001" required defaultValue={editingDraft?.estimated_value ?? ""} placeholder="Contoh: 72.5" /></label>
          <label>Harga Kesepakatan per kg (Rp)<input name="pricePerKg" type="text" inputMode="numeric" value={pricePerKgText} onChange={e => setPricePerKgText(formatRupiahInput(e.target.value))} required placeholder="Contoh: 125.000" autoComplete="off" /></label>
          <div className={styles.notice}><strong>Estimasi Nominal Pembelian: {rupiah(estimatedPurchaseValue)}</strong><span>Estimasi berat × harga kesepakatan per kg. Nilai akhir mengikuti berat dan kesepakatan aktual saat penerimaan.</span></div>
          <section className={styles.taxPanel}>
            <div className={styles.taxPanelHeader}>
              <div><strong>Pengenaan Pajak AP</strong><span>Pilih berdasarkan invoice atau kesepakatan dengan supplier.</span></div>
              <div className={styles.taxChoice} role="group" aria-label="Pengenaan pajak">
                <button type="button" className={purchaseTaxEnabled==="no"?styles.taxChoiceActive:styles.taxChoiceButton} aria-pressed={purchaseTaxEnabled==="no"} onClick={()=>{setPurchaseTaxEnabled("no");setPurchaseTaxSelections([]);}}>Tidak</button>
                <button type="button" className={purchaseTaxEnabled==="yes"?styles.taxChoiceActive:styles.taxChoiceButton} aria-pressed={purchaseTaxEnabled==="yes"} onClick={()=>setPurchaseTaxEnabled("yes")}>Ya, dikenakan</button>
              </div>
            </div>
            {purchaseTaxEnabled==="yes"&&<div className={styles.taxPicker}>
              <div className={styles.taxPickerHeading}><strong>Pilih jenis pajak</strong><small>{purchaseTaxSelections.length} pajak dipilih · dapat memilih lebih dari satu</small></div>
              {data.taxOptions.length===0?<p className={styles.taxEmpty}>Belum ada pajak AP aktif di Master Pajak.</p>:<div className={styles.taxGrid}>{data.taxOptions.map(t=>{
                const checked=purchaseTaxSelections.includes(t.id);
                return <label key={t.id} className={checked?styles.taxOptionSelected:styles.taxOption}>
                  <input type="checkbox" checked={checked} onChange={e=>setPurchaseTaxSelections(old=>e.target.checked?[...old,t.id]:old.filter(id=>id!==t.id))}/>
                  <span className={styles.taxOptionBody}>
                    <span className={styles.taxOptionTop}><b>{t.code}</b><strong>{Number(t.default_value).toLocaleString("id-ID",{maximumFractionDigits:2})}{t.calculation_method==="percent"?"%":" Rp"}</strong></span>
                    <span className={styles.taxOptionName}>{t.name}</span>
                    <span className={t.ap_tax_treatment==="add"?styles.taxTreatmentAdd:styles.taxTreatmentWithhold}>{t.ap_tax_treatment==="add"?"Menambah tagihan":"Mengurangi transfer"}</span>
                  </span>
                </label>;
              })}</div>}
              <p className={styles.taxEstimate}>Estimasi dampak pajak bersih: <b>{rupiah(selectedPurchaseTaxes.reduce((sum,t)=>sum+(t.ap_tax_treatment==="add"?1:-1)*(t.calculation_method==="percent"?estimatedPurchaseValue*Number(t.default_value)/100:Number(t.default_value)),0))}</b><span>Perhitungan final mengikuti berat dan harga aktual saat penerimaan/pembayaran.</span></p>
            </div>}
            <div className={styles.taxTotal}><span>Estimasi total setelah pajak</span><strong>{rupiah(purchaseTaxEnabled==="yes"?estimatedPurchaseTotal:estimatedPurchaseValue)}</strong></div>
            <p className={styles.taxReminder}>Periksa apakah harga kesepakatan sudah termasuk PPN. Jangan menambahkan PPN kembali jika harga sudah termasuk PPN.</p>
          </section>
          <label className={styles.wide}>Keterangan<textarea name="notes" rows={3} maxLength={1000} defaultValue={editingDraft?.notes ?? ""} placeholder="Keterangan pembelian (opsional)" /></label>
          <div className={styles.actions}><button type="button" className={styles.secondary} onClick={() => { setShowRequest(false); setEditingDraft(null); }}>Batal</button><button type="button" className={styles.secondary} disabled={saving} onClick={() => void handleDraftSave()}>{saving ? "Menyimpan..." : editingDraft ? "Simpan Perubahan" : "Simpan Draft"}</button>{!editingDraft && <button type="submit" className={styles.primary} disabled={saving}>{saving ? "Menyimpan..." : "Kirim Permintaan"}</button>}</div>
        </form>
      </section>}


      {dpFor && <section className={styles.formCard}>
        <div className={styles.formTitle}><div><h2>Ajukan Down Payment · {dpFor.code}</h2><p>{lookup(data.suppliers, dpFor.supplier_id)?.name ?? "Supplier"} · {lookup(data.projects, dpFor.project_id)?.name ?? "Project"}</p></div><button type="button" className={styles.close} onClick={() => { setDpFor(null); setDpAmountText(""); }}>×</button></div>
        <div className={styles.notice}><strong>Nilai Pembelian 100%: {rupiah(Number(dpFor.estimated_weight_kg) * Number(dpFor.price_per_kg))}</strong><span>Nilai ini adalah total estimasi PO (berat × harga/kg) dan menjadi acuan penentuan nominal DP. Nilai DP tidak boleh melebihi 100% ini.</span></div>
        <form className={styles.form} onSubmit={handleDownPaymentSubmit}>
          <label>Nilai DP (Rp) *<input name="amount" type="text" inputMode="numeric" autoComplete="off" required value={dpAmountText} onChange={event => setDpAmountText(formatRupiahInput(event.target.value))} placeholder="Masukkan nominal DP" /><small>Wajib diisi. Gunakan angka; pemisah ribuan ditampilkan otomatis.</small></label>
          <label>Perkiraan Tanggal Barang Tiba<input name="expectedDeliveryDate" type="date" min={new Date().toISOString().slice(0,10)} defaultValue={dpFor.expected_delivery_date ?? ""} required /></label>
          <label className={styles.wide}>Catatan Permintaan<textarea name="requestNote" rows={3} maxLength={1000} placeholder="Rincian kesepakatan DP dan informasi supplier (opsional)" /></label>
          <div className={styles.wide}><PhotoEvidenceInput name="supportFiles" label="Bukti Barang Siap di Gudang Supplier · Wajib" accept="application/pdf,image/jpeg,image/png" cameraAccept="image/jpeg,image/png" multiple required /><small>Ambil foto langsung atau unggah PDF/JPG/PNG. Maksimal 15 file, 10 MB per file, total 20 MB.</small></div>
          <div className={styles.actions}><button type="button" className={styles.secondary} onClick={() => { setDpFor(null); setDpAmountText(""); }}>Batal</button><button type="submit" className={styles.primary} disabled={saving}>{saving ? "Mengirim..." : "Kirim Permintaan DP"}</button></div>
        </form>
      </section>}

      {receiptFor && <section className={styles.formCard}>
        <div className={styles.formTitle}><div><h2>Catat Penerimaan · {receiptFor.code}</h2><p>{lookup(data.categories, receiptFor.category_id)?.name} · {lookup(data.warehouses, receiptFor.warehouse_id)?.name}</p></div><button type="button" className={styles.close} onClick={() => setReceiptFor(null)}>×</button></div>
        <div className={styles.wide} style={{ padding: "14px 16px", border: "1px solid #dbe3ef", borderRadius: 10, background: "#ffffff", color: "#172b4d", display: "grid", gap: 8 }}>
          <strong style={{ color: "#172b4d" }}>Draft Pembelian</strong>
          <div className={styles.cardQuickFacts} style={{ background: "#f8fafc", border: "1px solid #e5eaf1", marginTop: 0, color: "#172b4d" }}>
            <span><small style={{ color: "#64748b" }}>Berat Rencana</small><b style={{ color: "#172b4d" }}>{Number(receiptFor.estimated_weight_kg).toLocaleString("id-ID")} kg</b></span>
            <span><small style={{ color: "#64748b" }}>Kadar Rencana</small><b style={{ color: "#172b4d" }}>{receiptFor.estimated_value == null ? "—" : Number(receiptFor.estimated_value).toLocaleString("id-ID") + " %"}</b></span>
          </div>
        </div>
        <form className={styles.form} onSubmit={handleReceiptSubmit}>
          <label>Tanggal Penerimaan<input name="receiptDate" type="date" defaultValue={new Date().toISOString().slice(0,10)} required /></label>
          <label>Value<input name="value" type="number" min="0" step="0.0001" required placeholder="Contoh: 72.5" /></label>
          <label>Satuan Value<input name="valueUnit" defaultValue="%" maxLength={20} required /></label>
          <label>Berat Aktual Datang (total hasil timbang)<input name="weight" type="number" min="0.001" step="0.001" required placeholder="Contoh: 100 kg" value={receiptWeightInput} onChange={event => { const next = event.target.value; const accepted = calculateAcceptedWeight(next, receiptRejectedInput); setReceiptWeightInput(next); setReceiptAcceptedInput(accepted); if (Number(accepted) > 0 && !receiptRealPriceInput && receiptFor) setReceiptRealPriceInput(String(receiptFor.price_per_kg)); }} /><small>Isi total berat barang yang tiba, bukan berat yang diterima. Harus lebih dari 0 kg.</small></label>
          <label>Satuan Berat<select name="weightUnit" defaultValue="kg"><option value="kg">kg</option><option value="ton">ton</option></select></label>
          <label className={styles.wide}>Keterangan<textarea name="notes" rows={2} maxLength={1000} placeholder="Keterangan hasil pemeriksaan" /></label>
          <div className={styles.wide}><PhotoEvidenceInput name="weightFiles" label="Foto Timbangan · Wajib" multiple required /></div>
          <div className={styles.wide}><PhotoEvidenceInput name="valueFiles" label="Foto Barang / Hasil Pemeriksaan · Wajib" multiple required /></div>
          <label className={styles.wide}>Kredit Return Supplier (opsional)
            <select name="supplierCreditId" defaultValue="">
              <option value="">Tanpa menggunakan kredit Return</option>
              {data.supplierCredits.filter(credit => credit.supplier_id === receiptFor.supplier_id).map(credit => (
                <option key={credit.id} value={credit.id}>
                  {credit.return_code} · Sisa kredit {rupiah(Number(credit.remaining_amount))} · {Number(credit.returned_weight_kg).toLocaleString("id-ID")} kg asal
                </option>
              ))}
            </select>
            <small>Kredit hanya tersedia untuk Supplier yang sama. Nilainya mengurangi tagihan, bukan berat fisik yang diterima.</small>
          </label>
          <label className={styles.wide}>Harga Real / kg<input name="realPricePerKg" type="number" min="1" step="1" value={receiptRealPriceInput} onChange={event => setReceiptRealPriceInput(event.target.value)} disabled={Number(receiptAcceptedInput) <= 0} required={Number(receiptAcceptedInput) > 0} placeholder={Number(receiptAcceptedInput) > 0 ? "Salinan harga estimasi, dapat diedit" : "Tidak berlaku jika seluruh barang ditolak"} /><small>Harga disalin dari PO sebagai awal, silakan edit sesuai kadar dan mutu aktual. Harga ini menjadi dasar pembayaran final; kadar tidak dikalikan lagi.</small></label>
          <label>Berat Diterima<input name="acceptedWeight" type="number" min="0" step="0.001" value={receiptAcceptedInput} readOnly required placeholder="Otomatis: berat aktual dikurangi berat ditolak" /></label>
          <label>Berat Ditolak<input name="rejectedWeight" type="number" min="0" step="0.001" max={receiptWeightInput || undefined} value={receiptRejectedInput} required placeholder="Berat yang tidak masuk stok" onChange={event => { const next = event.target.value; const accepted = calculateAcceptedWeight(receiptWeightInput, next); setReceiptRejectedInput(next); setReceiptAcceptedInput(accepted); if (Number(accepted) > 0 && !receiptRealPriceInput && receiptFor) setReceiptRealPriceInput(String(receiptFor.price_per_kg)); if (Number(accepted) <= 0) setReceiptRealPriceInput(""); }} /></label>
          <div className={styles.wide}><button type="button" className={styles.secondary} disabled={!receiptWeightInput || Number(receiptWeightInput) <= 0} onClick={() => { setReceiptRejectedInput(receiptWeightInput); setReceiptAcceptedInput("0"); setReceiptRealPriceInput(""); setError(""); }}>Tolak Seluruh Barang</button><small style={{ marginLeft: 10 }}>Otomatis mengisi Berat Diterima = 0 dan Berat Ditolak = seluruh Berat Aktual Datang.</small></div>
          <label className={styles.wide}>Alasan Penolakan<textarea name="reason" rows={2} maxLength={1000} placeholder="Wajib jika ada berat ditolak" /></label>
          <p className={styles.notice}>Harga real/kg disalin dari harga estimasi PO dan dapat diedit sesuai hasil pemeriksaan. Jika seluruh barang ditolak, harga real otomatis dikosongkan (NULL). Jumlah Berat Diterima + Berat Ditolak harus sama dengan Berat Aktual Datang. Untuk menolak semuanya, isi total Berat Aktual Datang, lalu tekan “Tolak Seluruh Barang” dan isi Alasan Penolakan. Berat Diterima menjadi 0 kg; tidak ada stok atau tagihan pelunasan dari barang tersebut. Bukti foto timbangan dan foto barang/hasil pemeriksaan tetap wajib.</p>
          <div className={styles.actions}><button type="button" className={styles.secondary} onClick={() => setReceiptFor(null)}>Batal</button><button type="submit" className={styles.primary} disabled={saving}>{saving ? "Menyimpan..." : "Selesaikan Penerimaan"}</button></div>
        </form>
      </section>}

      {activeBucket === "receipt" && <section className={styles.section}>
        <div className={styles.sectionHeading}><div><h2>Daftar Order</h2><p>{visibleRequests.length} order ditampilkan</p></div></div>
        {visibleRequests.length === 0 ? <div className={styles.empty}><h3>Belum ada permintaan pembelian</h3><p>Buat permintaan untuk memulai proses pembelian.</p></div> : visibleRequests.map(request => {
          const project = lookup(data.projects, request.project_id), supplier = lookup(data.suppliers, request.supplier_id);
          const warehouse = lookup(data.warehouses, request.warehouse_id), category = lookup(data.categories, request.category_id);
          const receipts = data.receipts.filter(r => r.purchase_request_id === request.id);
          const receivedKg = receipts.reduce((sum,r) => sum + Number(r.accepted_weight_kg ?? (r.status === "Diterima" ? Number(r.weight) * (r.weight_unit === "ton" ? 1000 : 1) : 0)),0);
          return <article className={styles.requestCard} id={`purchase-order-${request.id}`} key={request.id}>
            <div className={styles.cardTop}><div><span className={styles.code}>{request.code}</span><span className={styles.pending}>{request.status}</span><h3>{supplier?.name ?? "Supplier"}</h3><p>{project?.code} · {project?.name} · {warehouse?.name}</p></div>{isProcurement && request.status === "Menunggu Barang" && <div className={styles.cashierActions}><button type="button" className={styles.secondary} onClick={() => { setError(""); setReceiptFor(request); }}>+ Catat Penerimaan</button>{!data.downPayments.some(dp => dp.purchase_request_id === request.id) && !data.supplierReceivables.some(item => item.supplier_id === request.supplier_id && Number(item.remaining_amount) > 0) && <button type="button" className={styles.secondary} onClick={() => { setError(""); setDpAmountText(""); setDpFor(request); }}>+ Ajukan DP</button>}{data.supplierReceivables.some(item => item.supplier_id === request.supplier_id && Number(item.remaining_amount) > 0) && <small className={styles.notice}>DP tidak diajukan: masih ada piutang supplier.</small>}</div>}</div>
            <div className={styles.cardQuickFacts}><span><small>Estimasi Berat</small><b>{Number(request.estimated_weight_kg).toLocaleString("id-ID")} kg</b></span><span><small>Estimasi Kadar</small><b>{request.estimated_value == null ? "—" : Number(request.estimated_value).toLocaleString("id-ID") + " %"}</b></span><span><small>Tanggal PO</small><b>{dateLabel(request.request_date)}</b></span><span><small>Perkiraan Tiba</small><b>{request.expected_delivery_date ? dateLabel(request.expected_delivery_date) : "—"}</b></span></div>
            <button type="button" className={styles.detailToggle} aria-expanded={expandedRequestId === request.id} onClick={() => { const next = selectedRequestId === request.id ? null : request.id; setSelectedRequestId(next); setExpandedRequestId(next); }}>{selectedRequestId === request.id ? "Kembali ke Daftar" : "Lihat Detail"} <span>{expandedRequestId === request.id ? "−" : "+"}</span></button>
            {expandedRequestId === request.id && <>
            <div className={styles.facts}><span><small>Kategori</small><b>{category?.name ?? "—"}</b></span><span><small>Estimasi Berat</small><b>{Number(request.estimated_weight_kg).toLocaleString("id-ID")} kg</b></span><span><small>Estimasi Kadar</small><b>{request.estimated_value == null ? "—" : Number(request.estimated_value).toLocaleString("id-ID") + " %"}</b></span><span><small>Sudah diterima</small><b>{receivedKg.toLocaleString("id-ID")} kg</b></span><span><small>Harga/kg</small><b>{rupiah(Number(request.price_per_kg))}</b></span></div>
            {request.expected_delivery_date && <p className={styles.note}>Perkiraan barang tiba: {dateLabel(request.expected_delivery_date)}</p>}{request.notes && <p className={styles.note}>{request.notes}</p>}
            {receipts.length > 0 && <div className={styles.receipts}><h4>Riwayat Penerimaan</h4>{receipts.map(receipt => {
              const docs = data.receiptDocs.filter(d => d.receipt_id === receipt.id), payment = data.payments.find(p => p.receipt_id === receipt.id);
              return <div className={styles.receiptRow} key={receipt.id}>
                <div><b>{receipt.code}</b><small>{dateLabel(receipt.receipt_date)} · {Number(receipt.weight).toLocaleString("id-ID")} {receipt.weight_unit} · Value {Number(receipt.value).toLocaleString("id-ID")} {receipt.value_unit}</small><span className={receipt.status === "Diterima" ? styles.good : receipt.status === "Ditolak" ? styles.bad : styles.pending}>{receipt.status}</span></div>
                <div className={styles.docLinks}>{docs.map(doc => doc.signed_url && <a key={doc.id} href={doc.signed_url} target="_blank" rel="noreferrer">{doc.evidence_type === "weight" ? "Foto Timbangan" : "Foto Pengukuran"}: {doc.file_name}</a>)}</div>
                {receipt.accepted_weight_kg != null && <div className={styles.paymentLine}><span>Masuk stok: <b>{Number(receipt.accepted_weight_kg).toLocaleString("id-ID")} kg</b></span><span>Ditolak: <b>{Number(receipt.rejected_weight_kg??0).toLocaleString("id-ID")} kg</b></span></div>}
                {(receipt.rejection_reason || receipt.decision_reason) && <small className={styles.note}>Alasan penolakan: {receipt.rejection_reason || receipt.decision_reason}</small>}
                {payment && <div className={styles.paymentLine}><b>{payment.code} · {rupiah(Number(payment.amount))}</b><span className={payment.status === "Lunas" ? styles.good : payment.status === "Dibatalkan" ? styles.bad : styles.pending}>{payment.status}</span></div>}
              </div>;
            })}</div>}
            </>}
          </article>;
        })}
      </section>}

      {(activeBucket === "payment" || activeBucket === "paid") && <section className={styles.section}>
        <div className={styles.sectionHeading}><div><h2>{activeBucket === "paid" ? "Riwayat Pembayaran" : "Pengajuan Pembayaran"}</h2><p>Pembayaran dibuat otomatis dari penerimaan yang lolos pemeriksaan.</p></div></div>
        {visiblePayments.length === 0 ? <div className={styles.empty}><p>Belum ada pengajuan pembayaran.</p></div> : visiblePayments.map(payment => {
          const receipt = data.receipts.find(r => r.id === payment.receipt_id), request = receipt ? data.requests.find(r => r.id === receipt.purchase_request_id) : null;
          const project = request ? lookup(data.projects, request.project_id) : null;
          const supplier = request ? lookup(data.suppliers, request.supplier_id) : null;
          const warehouse = request ? lookup(data.warehouses, request.warehouse_id) : null;
          const docs = data.paymentDocs.filter(d => d.payment_request_id === payment.id);
          const lot = receipt ? data.lots.find(l => l.source_receipt_id === receipt.id) : null;
          const downPayment = request ? data.downPayments.find(dp => dp.purchase_request_id === request.id) : null;
          const dpPaidAmount = Number(downPayment?.paid_amount ?? 0);
          const withholdingTaxes=data.taxOptions.filter(t=>(payment.tax_component_ids??[]).includes(t.id)&&(t.ap_tax_treatment==="withhold"||t.ap_tax_treatment==="add"));
          const selectedWithholding=(paymentTaxSelections[payment.id]??payment.tax_component_ids??[]).filter(id=>withholdingTaxes.some(t=>t.id===id));
          const paymentBaseAmount=Number(paymentAmounts[payment.id]??Math.max(0,Number(payment.amount)-Number(payment.paid_amount??0)));
          const taxBaseAmount=paymentBaseAmount;
          const estimatedTaxAdded=selectedWithholding.reduce((total,id)=>{const t=withholdingTaxes.find(x=>x.id===id)!;return total+(t.ap_tax_treatment==="add"?(t.calculation_method==="percent"?taxBaseAmount*Number(t.default_value)/100:Number(t.default_value)):0);},0);
          const estimatedWithholding=selectedWithholding.reduce((total,id)=>{const t=withholdingTaxes.find(x=>x.id===id)!;return total+(t.ap_tax_treatment==="withhold"?(t.calculation_method==="percent"?paymentBaseAmount*Number(t.default_value)/100:Number(t.default_value)):0);},0);
          const supplierOffsetAmount = receipt ? data.receivableAllocations.filter(a => a.receipt_id === receipt.id).reduce((sum, a) => sum + Number(a.amount), 0) : 0;
          const supplierOpenReceivables = request ? data.supplierReceivables.filter(item => item.supplier_id === request.supplier_id && item.source_receipt_id !== receipt?.id && Number(item.remaining_amount) > 0) : [];
          const supplierOpenReceivableAmount = supplierOpenReceivables.reduce((sum, item) => sum + Number(item.remaining_amount), 0);
          const isSelectedForPayment = selectedPaymentIds.includes(payment.id);
          const appliedPricePerKg = receipt?.real_price_per_kg ?? (Number(receipt?.accepted_weight_kg ?? 0) > 0 ? request?.price_per_kg ?? null : null);
          return <article className={styles.paymentCard} id={`purchase-payment-${payment.id}`} key={payment.id}>
            {isCashier && payment.status === "Menunggu Pembayaran" && <label className={styles.paymentSelect}>
              <input type="checkbox" checked={isSelectedForPayment} onChange={() => togglePaymentSelection(payment, request?.project_id ?? "", project?.code ?? project?.name ?? "Project")} />
              <span>{isSelectedForPayment ? "Dipilih untuk antrean pembayaran" : "Pilih pembayaran ini"}</span>
            </label>}
            <div className={styles.cardTop}><div><span className={styles.code}>{payment.code}</span><span className={payment.status === "Lunas" ? styles.good : styles.pending}>{payment.status}</span><h3>{request?.code ?? "Permintaan"} · {receipt?.code ?? "Penerimaan"}</h3><p>{supplier?.name ?? "Supplier"} · {warehouse?.name ?? "Gudang"} · {project?.code} {project?.name}</p></div>{(isCashier||isFinance)&&payment.status==="Menunggu Pembayaran"?<div className={styles.cashierNetHeadline}><small>Transfer bersih ke supplier</small><strong>{rupiah(Math.max(0,Number(payment.amount)+estimatedTaxAdded-estimatedWithholding))}</strong></div>:<strong className={styles.amount}>{rupiah(Number(payment.amount))}</strong>}</div>
            {lot && <div className={styles.paymentLine}>
              {lot.is_problematic ? <span className={styles.bad}>Karantina</span> : <span className={styles.good}>Stok aktif / dapat diperiksa di Persediaan</span>}
              {Number(lot.returned_weight_kg)>0 && <span className={styles.bad}>{lot.is_returned?"Return seluruhnya":`Return lama · ${Number(lot.returned_weight_kg).toLocaleString("id-ID")} kg`}</span>}
              {lot.is_problematic && lot.problematic_reason && <small className={styles.note}>{lot.problematic_reason}</small>}
              {isProcurement && <Link href="/dashboard/retur-pembelian" className={styles.secondary}>Kelola Karantina & Return →</Link>}
            </div>}
            <div className={styles.cardQuickFacts}>
              <span><small>Berat Aktual Datang</small><b>{receipt ? (Number(receipt.weight) * (receipt.weight_unit === "ton" ? 1000 : 1)).toLocaleString("id-ID") + " kg" : "—"}</b></span>
              <span><small>Berat Ditolak</small><b>{receipt?.rejected_weight_kg == null ? "0 kg" : Number(receipt.rejected_weight_kg).toLocaleString("id-ID") + " kg"}</b></span>
              <span><small>Berat Diterima (Net)</small><b>{receipt?.accepted_weight_kg == null ? "—" : Number(receipt.accepted_weight_kg).toLocaleString("id-ID") + " kg"}</b></span>
              <span><small>Harga Estimasi / kg</small><b>{request?.price_per_kg == null ? "—" : rupiah(Number(request.price_per_kg))}</b></span>
              <span><small>Harga Real / kg</small><b>{appliedPricePerKg == null ? "—" : rupiah(Number(appliedPricePerKg))}</b></span>
              <span><small>Kadar Aktual</small><b>{receipt ? Number(receipt.value).toLocaleString("id-ID") + " " + receipt.value_unit : "—"}</b></span>
              <span><small>Estimasi Kadar</small><b>{request?.estimated_value == null ? "—" : Number(request.estimated_value).toLocaleString("id-ID") + " %"}</b></span>
            </div>
            <button type="button" className={styles.detailToggle} aria-expanded={expandedPaymentId === payment.id} onClick={() => { const next = selectedPaymentId === payment.id ? null : payment.id; setSelectedPaymentId(next); setExpandedPaymentId(next); }}>{selectedPaymentId === payment.id ? "Kembali ke Daftar" : "Lihat Detail Pembayaran"} <span>{expandedPaymentId === payment.id ? "−" : "+"}</span></button>
            {expandedPaymentId === payment.id && <>
            <div className={styles.facts}>
              <span><small>Harga Estimasi / kg</small><b>{request?.price_per_kg == null ? "—" : rupiah(Number(request.price_per_kg))}</b></span>
              <span><small>Harga Real / kg</small><b>{appliedPricePerKg == null ? "—" : rupiah(Number(appliedPricePerKg))}</b></span>
              <span><small>Nilai Barang (Net kg × Harga/kg)</small><b>{receipt?.gross_purchase_amount == null ? "—" : rupiah(Number(receipt.gross_purchase_amount))}</b></span>
              <span><small>Kredit Return</small><b>{receipt?.supplier_credit_amount ? rupiah(Number(receipt.supplier_credit_amount)) : rupiah(0)}</b></span>
              <span><small>DP Dibayar</small><b>{rupiah(dpPaidAmount)}</b></span>
              <span><small>Piutang Supplier Dipotong</small><b>{rupiah(supplierOffsetAmount)}</b></span>
              <span><small>Saldo Piutang Supplier (belum dipotong)</small><b>{rupiah(supplierOpenReceivableAmount)}</b></span>
              <span><small>Nilai Tagihan</small><b>{rupiah(Number(payment.amount))}</b></span><span><small>Pajak Penambah</small><b>{rupiah(Number(payment.tax_added_amount??0))}</b></span><span><small>Pajak Dipotong</small><b>{rupiah(Number(payment.tax_withheld_amount??0))}</b></span><span><small>Sudah Dibayarkan (akumulasi)</small><b>{rupiah(Number(payment.paid_amount??0))}</b></span><span><small>Sisa Tagihan</small><b>{rupiah(Math.max(0,Number(payment.amount)-Number(payment.paid_amount??0)))}</b></span><span><small>Total Bersih Dibayarkan</small><b>{rupiah(Number(payment.net_paid_amount??0))}</b></span>
              {data.paymentTransactions.filter(t=>t.payment_request_id===payment.id).length>0&&<span style={{gridColumn:"1 / -1"}}><small>Riwayat pembayaran bertahap</small>{data.paymentTransactions.filter(t=>t.payment_request_id===payment.id).map(t=><b key={t.id}>{dateLabel(t.paid_at.slice(0,10))} · {t.payment_method} · {rupiah(Number(t.amount))} · bersih {rupiah(Number(t.net_paid_amount))}{t.payment_method==="Transfer"?` · ${t.supplier_bank_name??""} ${t.supplier_account_number??""}`:""}{t.transfer_reference?` · Ref ${t.transfer_reference}`:""}</b>)}</span>}
              {supplierOpenReceivables.length > 0 && <span style={{ gridColumn: "1 / -1" }}><small>Rincian saldo piutang supplier</small><b>{supplierOpenReceivables.map(item => { const sourceReceipt = data.receipts.find(row => row.id === item.source_receipt_id); const sourceRequest = sourceReceipt ? data.requests.find(row => row.id === sourceReceipt.purchase_request_id) : null; return `${sourceRequest?.code ?? "PO sumber"} · ${rupiah(Number(item.remaining_amount))} · ${item.status}`; }).join(" | ")}</b><small>{supplierOpenReceivables.some(item => item.status === "Ditolak") ? "Supplier sebelumnya menolak pemotongan. Saldo tetap tercatat dan belum mengurangi pembayaran ini." : "Saldo piutang ini belum dialokasikan sebagai pemotongan pada penerimaan ini."}</small></span>}
              <span style={{ gridColumn: "1 / -1" }}><small>Dasar Perhitungan Pembayaran</small><b>{receipt?.accepted_weight_kg == null || appliedPricePerKg == null ? "Data berat atau harga real belum tersedia" : `${Number(receipt.accepted_weight_kg).toLocaleString("id-ID")} kg × ${rupiah(Number(appliedPricePerKg))}/kg = ${rupiah(Number(receipt.gross_purchase_amount ?? Number(receipt.accepted_weight_kg) * Number(appliedPricePerKg)))} `}</b></span>
              <span><small>Estimasi Kadar</small><b>{request?.estimated_value == null ? "Belum tersedia" : Number(request.estimated_value).toLocaleString("id-ID") + " %"}</b></span>
              <span><small>Kadar Aktual Diterima</small><b>{receipt ? Number(receipt.value).toLocaleString("id-ID") + " " + receipt.value_unit : "Belum tersedia"}</b></span>
              <span><small>Estimasi Berat</small><b>{request ? Number(request.estimated_weight_kg).toLocaleString("id-ID") + " kg" : "—"}</b></span>
              <span><small>Berat Aktual Datang</small><b>{receipt ? (Number(receipt.weight) * (receipt.weight_unit === "ton" ? 1000 : 1)).toLocaleString("id-ID") + " kg" : "Belum tersedia"}</b></span>
              <span><small>Berat Ditolak</small><b>{receipt?.rejected_weight_kg == null ? "0 kg" : Number(receipt.rejected_weight_kg).toLocaleString("id-ID") + " kg"}</b></span>
              <span><small>Berat Diterima (Net)</small><b>{receipt?.accepted_weight_kg == null ? "—" : Number(receipt.accepted_weight_kg).toLocaleString("id-ID") + " kg"}</b></span>
            </div>
            <div className={styles.savedProofs}>
              {docs.map(doc => doc.signed_url && (
                <div className={styles.savedProofItem} key={doc.id}>
                  {doc.mime_type?.startsWith("image/") ? (
                    <a href={doc.signed_url} target="_blank" rel="noreferrer">
                      <img className={styles.savedProofImage} src={doc.signed_url} alt={`Bukti Transfer ${doc.file_name}`} />
                    </a>
                  ) : (
                    <a className={styles.proof} href={doc.signed_url} target="_blank" rel="noreferrer">
                      PDF · {doc.file_name}
                    </a>
                  )}
                  {doc.mime_type?.startsWith("image/") && <a className={styles.proof} href={doc.signed_url} target="_blank" rel="noreferrer">{doc.file_name}</a>}
                </div>
              ))}
            </div>
            </>}
            {isProcurement && dpPaidAmount <= 0 && supplierOffsetAmount <= 0 && (payment.status === "Menunggu Pembayaran" || (payment.status === "Lunas" && payment.payment_method === "Supplier Credit" && Number(payment.paid_amount ?? 0) === 0)) && <div className={styles.paymentLine}>
              <button type="button" className={styles.secondary} disabled={paymentBusy === payment.id} onClick={() => void handleCancelReceivedPurchase(payment.id)}>
                {paymentBusy === payment.id ? "Memproses..." : "Batalkan Penerimaan"}
              </button>
            </div>}
            {isCashier && isSelectedForPayment && payment.status === "Menunggu Pembayaran" && <div className={styles.cashierPaymentArea}>
              <div className={styles.taxPaymentBreakdown}>
                <div className={styles.taxPaymentTitle}><strong>Rincian pembayaran supplier</strong><small>Periksa nominal dan pajak sebelum mencatat pembayaran.</small></div>
                <div className={styles.taxPaymentRow}><span>Nilai tagihan sebelum pajak</span><b>{rupiah(Number(payment.amount))}</b></div>
                {selectedWithholding.map(id=>{const t=withholdingTaxes.find(x=>x.id===id);if(!t)return null;const base=t.ap_tax_treatment==="add"?taxBaseAmount:Number(payment.amount);const amount=t.calculation_method==="percent"?base*Number(t.default_value)/100:Number(t.default_value);return <div className={styles.taxPaymentRow} key={id}><span>{t.code} · {t.name} ({t.calculation_method==="percent"?String(Number(t.default_value))+"%":"Nominal"})</span><b className={t.ap_tax_treatment==="withhold"?styles.taxMinus:styles.taxPlus}>{t.ap_tax_treatment==="withhold"?"−":"+"}{rupiah(amount)}</b></div>;})}
                {estimatedTaxAdded>0&&<div className={styles.taxPaymentRow}><span>Total pajak penambah</span><b className={styles.taxPlus}>+{rupiah(estimatedTaxAdded)}</b></div>}
                {estimatedWithholding>0&&<div className={styles.taxPaymentRow}><span>Total potongan pajak</span><b className={styles.taxMinus}>−{rupiah(estimatedWithholding)}</b></div>}
                <div className={styles.taxPaymentNet}><span>BERSIH DIBAYARKAN KE SUPPLIER</span><strong>{rupiah(Math.max(0,Number(payment.amount)+estimatedTaxAdded-estimatedWithholding))}</strong></div>
              </div>
              <div className={styles.cashierActions}>
                <label>Metode Pembayaran<select value={paymentMethods[payment.id]??"Tunai"} onChange={e=>setPaymentMethods(v=>({...v,[payment.id]:e.target.value as "Tunai"|"Transfer"}))}><option value="Tunai">Tunai · mengurangi saldo Kasir Project</option><option value="Transfer">Transfer Bank · mengurangi saldo Kasir Project</option></select></label>
                <label>Tanggal Pembayaran<input type="date" value={paymentDates[payment.id]??new Date().toISOString().slice(0,10)} onChange={e=>setPaymentDates(v=>({...v,[payment.id]:e.target.value}))}/></label>
                <label>Nominal Pembayaran<input inputMode="numeric" value={formatRupiahInput(paymentAmounts[payment.id]??String(Math.max(0,Number(payment.amount)-Number(payment.paid_amount??0))))} onChange={e=>setPaymentAmounts(v=>({...v,[payment.id]:e.target.value.replace(/\D/g,"")}))}/></label>
                <small>Sisa tagihan: {rupiah(Math.max(0,Number(payment.amount)-Number(payment.paid_amount??0)))}. Pembayaran dapat dilakukan bertahap.</small>
                {(paymentMethods[payment.id]??"Tunai")==="Transfer" && <>
                  <label>Rekening Asal Perusahaan (informasi)<input value={sourceBankAccounts[payment.id]??""} onChange={e=>setSourceBankAccounts(v=>({...v,[payment.id]:e.target.value}))} placeholder="Nama bank / rekening perusahaan"/></label>
                  <label>Rekening Tujuan Supplier<select value={supplierBankSelections[payment.id]??""} onChange={e=>setSupplierBankSelections(v=>({...v,[payment.id]:e.target.value}))}><option value="">Pilih rekening supplier</option>{data.supplierBankAccounts.filter(x=>x.supplier_id===request?.supplier_id).map(x=><option key={x.id} value={x.id}>{x.bank_name} · {x.account_number} · {x.account_name}{x.is_primary?" (Utama)":""}</option>)}</select></label>
                  <label>Referensi Transfer (opsional)<input value={transferReferences[payment.id]??""} onChange={e=>setTransferReferences(v=>({...v,[payment.id]:e.target.value}))}/></label>
                  <PaymentEvidenceUploadForm busy={paymentBusy===payment.id} onUpload={form=>void handlePaymentUpload(payment.id,form)}/>
                  {docs.length===0&&<small>Bukti transfer wajib diunggah sebelum pencatatan Transfer.</small>}
                </>}
                <button className={styles.primary} type="button" onClick={()=>void handlePay(payment.id)} disabled={paymentBusy===payment.id||((paymentMethods[payment.id]??"Tunai")==="Transfer"&&(docs.length===0||!supplierBankSelections[payment.id]||!(sourceBankAccounts[payment.id]??"").trim()))}>{paymentBusy===payment.id?"Memproses...":"Catat Pembayaran"}</button>
              </div>
            </div>}
          </article>;
        })}
      </section>}
      <p className={styles.footnote}>Stok fisik bertambah saat penerimaan dinyatakan diterima. Lot hanya dapat dijual setelah lunas dan tidak dalam Karantina. Return mengurangi stok sesuai berat yang benar-benar dikembalikan.</p>
    </main>
  );
}
