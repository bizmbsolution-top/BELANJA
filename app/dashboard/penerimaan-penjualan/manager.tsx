"use client";
import {useMemo,useState,type FormEvent,type CSSProperties} from "react";
import {useRouter} from "next/navigation";
import {recordSalesOrderReceipt} from "./actions";
type Order={id:string;code:string;customer_id:string;project_id:string;final_amount:number;pph_amount:number;tax_additions_amount:number;tax_deductions_amount:number;initial_ar_amount:number;due_date:string;payment_terms_days:number;received_weight_kg:number;final_grade_value:number;final_grade_unit:string;ba_number:string;ba_date:string;customer_name:string;project_label:string};
type Receipt={id:string;sales_order_id:string;amount:number;received_at:string;payment_method:string;payment_reference:string|null;notes:string|null;evidence_file_name:string|null;evidence_url:string|null};
const money=(n:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(n);
const formatAmountInput=(raw:string)=>raw?new Intl.NumberFormat("id-ID",{maximumFractionDigits:0}).format(Number(raw)): "";
const date=(v:string)=>new Date(v+"T00:00:00").toLocaleDateString("id-ID");
const today=()=>{const d=new Date();d.setMinutes(d.getMinutes()-d.getTimezoneOffset());return d.toISOString().slice(0,10)};
const paymentStatus=(o:{received:number;outstanding:number;due_date:string})=>o.outstanding<=0?"Lunas":o.due_date<today()?(o.received>0?"Dibayar Sebagian · Jatuh Tempo":"Jatuh Tempo"):o.received>0?"Dibayar Sebagian":"Belum Dibayar";
export default function ReceiptManager({orders,receipts}:{orders:Order[];receipts:Receipt[]}){
 const router=useRouter();const [selected,setSelected]=useState("");const [amount,setAmount]=useState("");const [method,setMethod]=useState("Transfer");const [receivedAt,setReceivedAt]=useState(new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16));const [reference,setReference]=useState("");const [notes,setNotes]=useState("");const [file,setFile]=useState<File|null>(null);const [requestId,setRequestId]=useState("");const [busy,setBusy]=useState(false);const [error,setError]=useState("");const [message,setMessage]=useState("");
 const rows=useMemo(()=>orders.map(o=>{const history=receipts.filter(r=>r.sales_order_id===o.id);const received=history.reduce((s,r)=>s+Number(r.amount),0);const outstanding=Math.max(0,Number(o.initial_ar_amount)-received);return {...o,history,received,outstanding};}),[orders,receipts]);
 const openRows=rows.filter(o=>o.outstanding>0);const paidRows=rows.filter(o=>o.outstanding<=0);const order=rows.find(o=>o.id===selected);
 async function submit(e:FormEvent){e.preventDefault();if(!order)return;setError("");setMessage("");if(Number(amount)>order.outstanding){setError("Nominal melebihi sisa piutang.");return;}if(!file){setError("Lampirkan bukti penerimaan.");return;}
  const stableRequestId=requestId||crypto.randomUUID();setRequestId(stableRequestId);setBusy(true);const result=await recordSalesOrderReceipt({salesOrderId:order.id,amount,paymentMethod:method,receivedAt,paymentReference:reference,notes,requestId:stableRequestId},file);setBusy(false);
  if(!result.ok){setError(result.error);return;}setMessage("Penerimaan piutang berhasil dicatat.");setSelected("");setAmount("");setReference("");setNotes("");setFile(null);setRequestId("");router.refresh();
 }
 return <main style={{maxWidth:1120,margin:"0 auto",padding:"26px 18px 56px",color:"var(--ink,#172b4d)"}}>
  <header style={{marginBottom:18}}><p style={{fontSize:11,fontWeight:800,color:"#155eef",letterSpacing:".12em"}}>FINANCE · ACCOUNTS RECEIVABLE</p><h1 style={{fontSize:30,margin:"4px 0"}}>Penerimaan Piutang</h1><p style={muted}>Catat pembayaran pembeli secara penuh atau parsial. Pajak yang dipilih pada finalisasi BA sudah diperhitungkan dalam nilai awal piutang.</p></header>
  {message&&<p style={notice}>{message}</p>}{error&&<p style={{...notice,color:"#b42318",background:"var(--danger-bg,#fff1f0)"}}>{error}</p>}
  <section style={panel}><h2 style={h2}>Piutang Belum Lunas</h2>{!openRows.length?<p style={muted}>Tidak ada piutang yang masih terbuka.</p>:openRows.map(o=><article key={o.id} style={row}><div style={{minWidth:0}}><div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}><b>BA {o.ba_number} · {o.customer_name}</b><span style={statusBadge(paymentStatus(o))}>{paymentStatus(o)}</span></div><div style={muted}>{o.project_label} · BA {date(o.ba_date)} · Jatuh tempo {date(o.due_date)} · TOP {o.payment_terms_days} hari</div><div style={muted}>AR awal {money(Number(o.initial_ar_amount))} · Pajak ditambahkan {money(Number(o.tax_additions_amount??0))} · Pajak dipotong {money(Number(o.tax_deductions_amount??o.pph_amount??0))} · Diterima {money(o.received)}</div><b style={{display:"block",marginTop:5}}>Sisa piutang {money(o.outstanding)}</b></div><button type="button" style={primary} onClick={()=>{setSelected(o.id);setAmount(String(Math.round(o.outstanding)));setError("");}}>Catat Pembayaran</button></article>)}</section>
  <section style={panel}><h2 style={h2}>BA dengan Status Lunas</h2>{!paidRows.length?<p style={muted}>Belum ada BA yang lunas.</p>:paidRows.map(o=><article key={o.id} style={row}><div><b>BA {o.ba_number} · {o.customer_name}</b><div style={muted}>{o.project_label} · Jatuh tempo {date(o.due_date)}</div><div style={muted}>Piutang awal {money(Number(o.initial_ar_amount))} · Diterima {money(o.received)}</div></div><span style={statusBadge("Lunas")}>Lunas</span></article>)}</section>
  {order&&<section style={panel}><h2 style={h2}>Penerimaan BA {order.ba_number}</h2><p style={muted}>{order.customer_name} · {order.project_label} · Jatuh tempo {date(order.due_date)}</p>
   <div style={summary}><span>Nilai bruto BA</span><b>{money(Number(order.final_amount))}</b><span>Pajak ditambahkan</span><b>{money(Number(order.tax_additions_amount??0))}</b><span>Pajak dipotong</span><b>{money(Number(order.tax_deductions_amount??order.pph_amount??0))}</b><span>Piutang awal</span><b>{money(Number(order.initial_ar_amount))}</b><span>Sudah diterima</span><b>{money(order.received)}</b><span>Sisa piutang</span><b style={{fontSize:20,color:"#155eef"}}>{money(order.outstanding)}</b></div>
   <form onSubmit={submit} style={{display:"grid",gap:12,marginTop:15}}>
    <div style={formGrid}>
     <label style={field}>Nominal Penerimaan (Rp)<input required type="text" inputMode="numeric" autoComplete="off" placeholder="Contoh: 1.000.000" value={formatAmountInput(amount)} onChange={e=>setAmount(e.target.value.replace(/\D/g,""))} style={control}/></label>
     <label style={field}>Tanggal & Waktu<input required type="datetime-local" value={receivedAt} onChange={e=>setReceivedAt(e.target.value)} style={control}/></label>
     <label style={field}>Metode<select style={control} value={method} onChange={e=>setMethod(e.target.value)}><option>Transfer</option><option>Tunai</option></select></label>
     <label style={field}>Referensi Transfer<input maxLength={120} value={reference} onChange={e=>setReference(e.target.value)} style={control}/></label>
     <label style={{...field,gridColumn:"1/-1"}}>Catatan<input maxLength={500} value={notes} onChange={e=>setNotes(e.target.value)} style={control}/></label>
     <label style={{...field,gridColumn:"1/-1"}}>Bukti Penerimaan (PDF/JPG/PNG, maks. 10 MB)<input required type="file" accept="application/pdf,image/jpeg,image/png" onChange={e=>setFile(e.target.files?.[0]??null)}/></label>
    </div>
    <p style={muted}>Sistem menolak nominal yang melebihi outstanding. Satu BA dapat memiliki beberapa penerimaan.</p>
    <div style={{display:"flex",justifyContent:"end",gap:8}}><button type="button" style={secondary} onClick={()=>setSelected("")}>Batal</button><button style={primary} disabled={busy||!file||Number(amount)<=0||Number(amount)>order.outstanding}>{busy?"Menyimpan...":"Simpan Penerimaan"}</button></div>
   </form>
  </section>}
  <section style={panel}><h2 style={h2}>Riwayat Penerimaan</h2>{!receipts.length?<p style={muted}>Belum ada penerimaan piutang.</p>:receipts.map(r=>{const o=orders.find(x=>x.id===r.sales_order_id);return <article key={r.id} style={row}><div><b>BA {o?.ba_number??"—"} · {o?.customer_name??"Pembeli"}</b><div style={muted}>{new Date(r.received_at).toLocaleString("id-ID")} · {r.payment_method} · {r.payment_reference??"Tanpa referensi"}</div><b style={{display:"block",marginTop:4}}>{money(Number(r.amount))}</b>{r.notes&&<small style={muted}>{r.notes}</small>}{r.evidence_url&&<a href={r.evidence_url} target="_blank" rel="noreferrer" style={{display:"inline-block",marginTop:6,fontSize:12,fontWeight:700}}>Buka bukti: {r.evidence_file_name??"Lampiran"}</a>}</div><span style={badge}>Diterima</span></article>})}</section>
 </main>;
}
const panel:CSSProperties={background:"var(--surface,#fff)",border:"1px solid var(--line,#e2e8f0)",borderRadius:14,padding:17,marginTop:16};
const h2:CSSProperties={fontSize:17,margin:"0 0 10px"};
const muted:CSSProperties={display:"block",fontSize:12,color:"var(--muted,#64748b)",marginTop:4};
const row:CSSProperties={display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,padding:"13px 0",borderTop:"1px solid var(--line,#e2e8f0)",fontSize:13};
const primary:CSSProperties={background:"#155eef",color:"#fff",border:0,borderRadius:9,padding:"10px 14px",fontWeight:800,cursor:"pointer",whiteSpace:"nowrap"};
const secondary:CSSProperties={background:"transparent",color:"inherit",border:"1px solid #cbd5e1",borderRadius:8,padding:"9px 13px",fontWeight:700,cursor:"pointer"};
const control:CSSProperties={width:"100%",minHeight:42,border:"1px solid #cbd5e1",borderRadius:8,padding:"8px 10px",background:"var(--surface,#fff)",color:"inherit",font:"inherit"};
const field:CSSProperties={display:"grid",gap:6,fontSize:12,fontWeight:700};
const formGrid:CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:12};
const summary:CSSProperties={display:"grid",gridTemplateColumns:"1fr auto",gap:7,alignItems:"center",padding:13,borderRadius:10,background:"var(--surface-secondary,#f1f5f9)",fontSize:13};
const badge:CSSProperties={padding:"5px 9px",borderRadius:20,background:"var(--success-bg,#e8f7ee)",color:"var(--success,#18794e)",fontSize:11,fontWeight:800};
const statusBadge=(status:string):CSSProperties=>({padding:"5px 9px",borderRadius:20,background:status==="Lunas"?"var(--success-bg,#e8f7ee)":status.includes("Jatuh Tempo")?"var(--danger-bg,#fff1f0)":"var(--info-bg,#eef6ff)",color:status==="Lunas"?"var(--success,#18794e)":status.includes("Jatuh Tempo")?"#b42318":"var(--info,#155eef)",fontSize:11,fontWeight:800});
const notice:CSSProperties={padding:10,borderRadius:8,background:"var(--info-bg,#eef6ff)",color:"var(--info,#155eef)",fontSize:12};
