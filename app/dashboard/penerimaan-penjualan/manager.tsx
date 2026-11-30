"use client";
import {useMemo,useState,type FormEvent,type CSSProperties} from "react";
import {useRouter} from "next/navigation";
import {recordSalesOrderReceipt} from "./actions";
type Order={id:string;code:string;customer_id:string;project_id:string;final_amount:number;pph_amount:number;initial_ar_amount:number;due_date:string;payment_terms_days:number;received_weight_kg:number;final_grade_value:number;final_grade_unit:string;ba_number:string;ba_date:string;customer_name:string;project_label:string};
type Receipt={id:string;sales_order_id:string;amount:number;received_at:string;payment_method:string;payment_reference:string|null;notes:string|null;evidence_file_name:string|null;evidence_url:string|null};
const money=(n:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(n);
const date=(v:string)=>new Date(v+"T00:00:00").toLocaleDateString("id-ID");
const formatThousands=(v:string)=>{const digits=v.replace(/\D/g,"");return digits?new Intl.NumberFormat("id-ID").format(Number(digits)):"";};
export default function ReceiptManager({orders,receipts}:{orders:Order[];receipts:Receipt[]}){
 const router=useRouter();const [selected,setSelected]=useState("");const [statusFilter,setStatusFilter]=useState<"all"|"not_due"|"due_today"|"overdue">("all");const [expandedOrders,setExpandedOrders]=useState<string[]>([]);const [amount,setAmount]=useState("");const [method,setMethod]=useState("Transfer");const [receivedAt,setReceivedAt]=useState(new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16));const [reference,setReference]=useState("");const [notes,setNotes]=useState("");const [file,setFile]=useState<File|null>(null);const [requestId,setRequestId]=useState("");const [busy,setBusy]=useState(false);const [error,setError]=useState("");const [message,setMessage]=useState("");
 const rows=useMemo(()=>orders.map(o=>{const history=receipts.filter(r=>r.sales_order_id===o.id);const received=history.reduce((s,r)=>s+Number(r.amount),0);const outstanding=Math.max(0,Number(o.initial_ar_amount)-received);return {...o,history,received,outstanding};}),[orders,receipts]);
 const todayKey=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Jakarta",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
 const statusOf=(o:typeof rows[number])=>o.outstanding<=0?"paid":o.due_date<todayKey?"overdue":o.due_date===todayKey?"due_today":"not_due";
 const totalOutstanding=rows.reduce((s,o)=>s+o.outstanding,0);
 const notDueTotal=rows.filter(o=>statusOf(o)==="not_due").reduce((s,o)=>s+o.outstanding,0);
 const dueTodayTotal=rows.filter(o=>statusOf(o)==="due_today").reduce((s,o)=>s+o.outstanding,0);
 const overdueTotal=rows.filter(o=>statusOf(o)==="overdue").reduce((s,o)=>s+o.outstanding,0);
 const openRows=rows.filter(o=>statusFilter==="all"?o.outstanding>0:statusOf(o)===statusFilter);
 const order=rows.find(o=>o.id===selected);
 async function submit(e:FormEvent){e.preventDefault();if(!order)return;setError("");setMessage("");if(Number(amount)>order.outstanding){setError("Nominal melebihi sisa piutang.");return;}if(!file){setError("Lampirkan bukti penerimaan.");return;}
  const stableRequestId=requestId||crypto.randomUUID();setRequestId(stableRequestId);setBusy(true);const result=await recordSalesOrderReceipt({salesOrderId:order.id,amount,paymentMethod:method,receivedAt,paymentReference:reference,notes,requestId:stableRequestId},file);setBusy(false);
  if(!result.ok){setError(result.error);return;}setMessage("Penerimaan piutang berhasil dicatat.");setSelected("");setAmount("");setReference("");setNotes("");setFile(null);setRequestId("");router.refresh();
 }
 return <main style={{maxWidth:1120,margin:"0 auto",padding:"26px 18px 56px",color:"var(--ink,#172b4d)"}}>
  <header style={{marginBottom:18}}><p style={{fontSize:11,fontWeight:800,color:"#155eef",letterSpacing:".12em"}}>FINANCE · ACCOUNTS RECEIVABLE</p><h1 style={{fontSize:30,margin:"4px 0"}}>Penerimaan Piutang</h1><p style={muted}>Catat pembayaran pembeli secara penuh atau parsial. PPh sudah mengurangi nilai awal piutang pada saat BA difinalisasi.</p></header>
  {message&&<p style={notice}>{message}</p>}{error&&<p style={{...notice,color:"#b42318",background:"var(--danger-bg,#fff1f0)"}}>{error}</p>}
  <section aria-label="Ringkasan penerimaan piutang" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12,marginBottom:16}}>
   {([
    {key:"all",label:"Total Outstanding",value:totalOutstanding,description:"Seluruh sisa piutang"},
    {key:"not_due",label:"Belum Jatuh Tempo",value:notDueTotal,description:"Masih dalam periode TOP"},
    {key:"due_today",label:"Jatuh Tempo Hari Ini",value:dueTodayTotal,description:"Perlu ditindaklanjuti hari ini"},
    {key:"overdue",label:"Terlambat",value:overdueTotal,description:"Sudah melewati jatuh tempo"}
   ] as const).map(card=><button key={card.key} type="button" onClick={()=>setStatusFilter(card.key)} aria-pressed={statusFilter===card.key} style={{textAlign:"left",cursor:"pointer",padding:15,borderRadius:13,border:statusFilter===card.key?"2px solid #155eef":"1px solid var(--line,#e2e8f0)",background:"var(--surface,#fff)",color:"inherit",minWidth:0}}>
    <span style={{display:"block",fontSize:12,fontWeight:700,color:"var(--muted,#64748b)"}}>{card.label}</span><strong style={{display:"block",fontSize:20,lineHeight:1.35,marginTop:7,fontVariantNumeric:"tabular-nums"}}>{money(card.value)}</strong><span style={{display:"block",fontSize:11,color:"var(--muted,#64748b)",marginTop:5}}>{card.description}</span>
   </button>)}
  </section>
  <section style={panel}><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}><h2 style={h2}>Daftar Piutang per BA</h2><button type="button" style={secondary} onClick={()=>setStatusFilter("all")}>Tampilkan Semua</button></div>{!openRows.length?<p style={muted}>Belum ada BA yang membentuk piutang.</p>:openRows.map(o=><article key={o.id} style={{...row,alignItems:"flex-start",flexWrap:"wrap"}}><div style={{minWidth:0,flex:"1 1 300px"}}><b>BA {o.ba_number} · {o.customer_name}</b><div style={muted}>{o.project_label} · BA {date(o.ba_date)} · Jatuh tempo {date(o.due_date)} · TOP {o.payment_terms_days} hari</div><div style={muted}>AR awal {money(Number(o.initial_ar_amount))} · PPh {money(Number(o.pph_amount))} · Diterima {money(o.received)}</div><b style={{display:"block",marginTop:5}}>Sisa piutang {money(o.outstanding)}</b><button type="button" style={secondary} onClick={()=>setExpandedOrders(v=>v.includes(o.id)?v.filter(x=>x!==o.id):[...v,o.id])}>{expandedOrders.includes(o.id)?"Tutup Details":"View Details"}</button>{expandedOrders.includes(o.id)&&<div style={{...summary,marginTop:12,width:"100%"}}><b>Riwayat Penerimaan</b>{receipts.filter(r=>r.sales_order_id===o.id).length===0?<span>Belum ada penerimaan</span>:receipts.filter(r=>r.sales_order_id===o.id).map(r=><div key={r.id} style={{gridColumn:"1/-1",paddingTop:8,borderTop:"1px solid var(--line,#e2e8f0)"}}><b>{money(Number(r.amount))}</b><span>{new Date(r.received_at).toLocaleString("id-ID")} · {r.payment_method} · {r.payment_reference??"Tanpa referensi"}</span>{r.notes&&<small>{r.notes}</small>}{r.evidence_url&&<a href={r.evidence_url} target="_blank" rel="noreferrer">Buka bukti: {r.evidence_file_name??"Lampiran"}</a>}</div>)}</div>}</div>{o.outstanding>0&&<button type="button" style={primary} onClick={()=>{setSelected(o.id);setAmount(String(Math.round(o.outstanding)));setError("");}}>Catat Pembayaran</button>}<span style={{...badge,background:statusOf(o)==="overdue"?"var(--danger-bg,#fff1f0)":statusOf(o)==="due_today"?"var(--warning-bg,#fff7e6)":statusOf(o)==="paid"?"var(--success-bg,#e8f7ee)":"var(--info-bg,#eef6ff)",color:statusOf(o)==="overdue"?"#b42318":statusOf(o)==="due_today"?"#9a6700":statusOf(o)==="paid"?"#18794e":"#155eef"}}>{statusOf(o)==="paid"?"Lunas":statusOf(o)==="overdue"?"Terlambat":statusOf(o)==="due_today"?"Jatuh Tempo Hari Ini":"Belum Jatuh Tempo"}</span></article>)}</section>
  {order&&<section style={panel}><h2 style={h2}>Penerimaan BA {order.ba_number}</h2><p style={muted}>{order.customer_name} · {order.project_label} · Jatuh tempo {date(order.due_date)}</p>
   <div style={summary}><span>Nilai bruto BA</span><b>{money(Number(order.final_amount))}</b><span>PPh wajib ({Number(order.pph_amount)>0?((Number(order.pph_amount)/Number(order.final_amount))*100).toFixed(2):"0"}%)</span><b>{money(Number(order.pph_amount))}</b><span>Piutang awal</span><b>{money(Number(order.initial_ar_amount))}</b><span>Sudah diterima</span><b>{money(order.received)}</b><span>Sisa piutang</span><b style={{fontSize:20,color:"#155eef"}}>{money(order.outstanding)}</b></div>
   <form onSubmit={submit} style={{display:"grid",gap:12,marginTop:15}}>
    <div style={formGrid}>
     <label style={field}>Nominal Penerimaan (Rp)<input required type="text" inputMode="numeric" value={formatThousands(amount)} onChange={e=>setAmount(e.target.value.replace(/\D/g,""))} style={control}/></label>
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
const notice:CSSProperties={padding:10,borderRadius:8,background:"var(--info-bg,#eef6ff)",color:"var(--info,#155eef)",fontSize:12};
