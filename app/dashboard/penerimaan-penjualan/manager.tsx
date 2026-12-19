"use client";
import {useMemo,useState,type FormEvent} from "react";
import {useRouter} from "next/navigation";
import {recordSalesOrderReceipt} from "./actions";
import styles from "./receipt.module.css";
type Order={id:string;code:string;customer_id:string;project_id:string;final_amount:number;pph_amount:number;tax_additions_amount:number;tax_deductions_amount:number;initial_ar_amount:number;due_date:string;payment_terms_days:number;received_weight_kg:number;final_grade_value:number;final_grade_unit:string;ba_number:string;ba_date:string;customer_name:string;project_label:string};
type Receipt={id:string;sales_order_id:string;amount:number;received_at:string;payment_method:string;payment_reference:string|null;notes:string|null;evidence_file_name:string|null;evidence_url:string|null};
type Filter="Semua"|"Belum Dibayar"|"Dibayar Sebagian"|"Jatuh Tempo"|"Lunas";
const money=(n:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(n);
const formatAmountInput=(raw:string)=>raw?new Intl.NumberFormat("id-ID",{maximumFractionDigits:0}).format(Number(raw)): "";
const date=(v:string)=>new Intl.DateTimeFormat("id-ID",{dateStyle:"medium",timeZone:"Asia/Jakarta"}).format(new Date(v+(v.length===10?"T00:00:00":"")));
const dateTime=(v:string)=>new Intl.DateTimeFormat("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"}).format(new Date(v));
const today=()=>{const d=new Date();d.setMinutes(d.getMinutes()-d.getTimezoneOffset());return d.toISOString().slice(0,10)};
const paymentStatus=(o:{received:number;outstanding:number;due_date:string})=>o.outstanding<=0?"Lunas":o.due_date<today()?(o.received>0?"Dibayar Sebagian · Jatuh Tempo":"Jatuh Tempo"):o.received>0?"Dibayar Sebagian":"Belum Dibayar";
const matchesFilter=(status:string,filter:Filter)=>filter==="Semua"||(filter==="Jatuh Tempo"?status.includes("Jatuh Tempo"):filter==="Dibayar Sebagian"?status.startsWith("Dibayar Sebagian"):status===filter);
export default function ReceiptManager({orders,receipts}:{orders:Order[];receipts:Receipt[]}){
 const router=useRouter();
 const [selected,setSelected]=useState("");const [paymentFor,setPaymentFor]=useState("");const [amount,setAmount]=useState("");const [method,setMethod]=useState("Transfer");
 const [receivedAt,setReceivedAt]=useState(new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16));
 const [reference,setReference]=useState("");const [notes,setNotes]=useState("");const [file,setFile]=useState<File|null>(null);const [requestId,setRequestId]=useState("");
 const [busy,setBusy]=useState(false);const [error,setError]=useState("");const [message,setMessage]=useState("");const [query,setQuery]=useState("");const [filter,setFilter]=useState<Filter>("Semua");
 const rows=useMemo(()=>orders.map(o=>{const history=receipts.filter(r=>r.sales_order_id===o.id);const received=history.reduce((s,r)=>s+Number(r.amount),0);const outstanding=Math.max(0,Number(o.initial_ar_amount)-received);return {...o,history,received,outstanding,status:paymentStatus({received,outstanding,due_date:o.due_date})};}),[orders,receipts]);
 const openRows=rows.filter(o=>o.outstanding>0);const paidRows=rows.filter(o=>o.outstanding<=0);const overdueRows=openRows.filter(o=>o.due_date<today());const partialRows=openRows.filter(o=>o.received>0);
 const totalOutstanding=openRows.reduce((s,o)=>s+o.outstanding,0);const totalReceived=receipts.reduce((s,r)=>s+Number(r.amount),0);const order=rows.find(o=>o.id===paymentFor);
 const filtered=useMemo(()=>rows.filter(o=>{const q=query.trim().toLowerCase();const searchable=[o.ba_number,o.code,o.customer_name,o.project_label].some(v=>String(v??"").toLowerCase().includes(q));return searchable&&matchesFilter(o.status,filter);}),[rows,query,filter]);
 async function submit(e:FormEvent){e.preventDefault();if(!order)return;setError("");setMessage("");if(Number(amount)>order.outstanding){setError("Nominal melebihi sisa piutang.");return;}if(Number(amount)<=0){setError("Nominal penerimaan harus lebih dari nol.");return;}if(!file){setError("Lampirkan bukti penerimaan.");return;}
  const stableRequestId=requestId||crypto.randomUUID();setRequestId(stableRequestId);setBusy(true);
  const result=await recordSalesOrderReceipt({salesOrderId:order.id,amount,paymentMethod:method,receivedAt,paymentReference:reference,notes,requestId:stableRequestId},file);
  setBusy(false);if(!result.ok){setError(result.error);return;}setMessage("Penerimaan piutang berhasil dicatat.");setSelected("");setPaymentFor("");setAmount("");setReference("");setNotes("");setFile(null);setRequestId("");router.refresh();
 }
 function openPayment(o:typeof rows[number]){setSelected(o.id);setPaymentFor(o.id);setAmount(String(Math.round(o.outstanding)));setError("");setMessage("");}
 function badgeClass(status:string){return status==="Lunas"?styles.badgePaid:status.includes("Jatuh Tempo")?styles.badgeOverdue:status==="Dibayar Sebagian"?styles.badgePartial:styles.badge;}
 return <main className={styles.page}>
  <header className={styles.header}><div><p className={styles.eyebrow}>FINANCE · ACCOUNTS RECEIVABLE</p><h1>Penerimaan Piutang</h1><p>Kelola penerimaan pembayaran pelanggan berdasarkan Berita Acara (BA), termasuk pembayaran bertahap dan sisa piutang setelah pajak.</p></div></header>
  <section className={styles.summary} aria-label="Ringkasan piutang"><div><span>Total BA belum lunas</span><strong>{openRows.length.toLocaleString("id-ID")}</strong></div><div><span>Total penerimaan tercatat</span><strong>{money(totalReceived)}</strong></div><div><span>Total sisa piutang</span><strong>{money(totalOutstanding)}</strong></div></section>
  <section className={styles.statusGrid} aria-label="Filter status piutang">
   {([["Semua",rows.length,"Seluruh BA selesai"],["Belum Dibayar",openRows.filter(o=>o.received===0&&!overdueRows.includes(o)).length,"Belum ada penerimaan"],["Dibayar Sebagian",partialRows.length,"Sudah ada pembayaran"],["Jatuh Tempo",overdueRows.length,"Belum lunas melewati jatuh tempo"],["Lunas",paidRows.length,"Piutang sudah tertutup"]] as [Filter,number,string][]).map(([key,count,description])=><button type="button" key={key} className={filter===key?styles.statusWidgetActive:styles.statusWidget} onClick={()=>setFilter(key)}><strong>{count.toLocaleString("id-ID")}</strong><span>{key}</span><small>{description}</small></button>)}
  </section>
  {message&&<p className={styles.success} role="status">{message}</p>}{error&&!order&&<p className={styles.error} role="alert">{error}</p>}
  <section className={styles.panel}>
   <div className={styles.listHead}><div><h2>Daftar Piutang Penjualan</h2><p>{filtered.length.toLocaleString("id-ID")} BA ditampilkan</p></div><div className={styles.filters}><input aria-label="Cari BA, pelanggan, atau project" placeholder="Cari BA, pelanggan, project..." value={query} onChange={e=>setQuery(e.target.value)}/><select aria-label="Filter status" value={filter} onChange={e=>setFilter(e.target.value as Filter)}><option value="Semua">Semua Status</option><option value="Belum Dibayar">Belum Dibayar</option><option value="Dibayar Sebagian">Dibayar Sebagian</option><option value="Jatuh Tempo">Jatuh Tempo</option><option value="Lunas">Lunas</option></select></div></div>
   {!filtered.length?<div className={styles.empty}>Tidak ada BA yang sesuai dengan pencarian atau filter ini.</div>:<div className={styles.list}>{filtered.map(o=><article className={styles.item} key={o.id}>
    <div className={styles.itemTop}><div><span className={styles.code}>BA {o.ba_number}</span><span className={badgeClass(o.status)}>{o.status}</span></div><span className={styles.code}>{date(o.ba_date)}</span></div>
    <div className={styles.itemMain}><div><h3>{o.customer_name}</h3><p>{o.project_label} · Jatuh tempo {date(o.due_date)} · TOP {o.payment_terms_days} hari</p><p>Piutang awal {money(Number(o.initial_ar_amount))} · Diterima {money(o.received)}</p></div><div className={styles.amount}>{money(o.outstanding)}<small>{o.outstanding>0?"Sisa piutang":"Lunas"}</small></div></div>
    <div className={styles.itemActions}><button type="button" className={styles.detailButton} onClick={()=>{if(selected===o.id){setSelected("");setPaymentFor("");}else setSelected(o.id);}}>{selected===o.id?"Tutup Rincian":"Lihat Rincian"}</button>{o.outstanding>0&&<button type="button" className={styles.primary} onClick={()=>openPayment(o)}>+ Catat Pembayaran</button>}</div>
    {selected===o.id&&<div className={styles.detailBody}>
     <div className={styles.detailToolbar}><strong>Rincian BA {o.ba_number}</strong><span className={badgeClass(o.status)}>{o.status}</span></div>
     <div className={styles.summaryBox}><span>Nilai bruto BA</span><b>{money(Number(o.final_amount))}</b><span>Pajak ditambahkan</span><b>{money(Number(o.tax_additions_amount??0))}</b><span>Pajak dipotong (termasuk PPh23)</span><b>− {money(Number(o.tax_deductions_amount??o.pph_amount??0))}</b><span>Piutang awal setelah pajak</span><b>{money(Number(o.initial_ar_amount))}</b><span>Sudah diterima</span><b>{money(o.received)}</b><span>Sisa piutang</span><b>{money(o.outstanding)}</b></div>
     {o.history.length>0&&<div><h3 style={{fontSize:13,margin:"0 0 8px"}}>Riwayat Pembayaran BA</h3><div className={styles.historyList}>{o.history.map(r=><div className={styles.historyItem} key={r.id}><div><strong>{money(Number(r.amount))}</strong><p>{dateTime(r.received_at)} · {r.payment_method} · {r.payment_reference??"Tanpa referensi"}</p>{r.notes&&<p>{r.notes}</p>}{r.evidence_url&&<a className={styles.link} href={r.evidence_url} target="_blank" rel="noreferrer">Buka bukti: {r.evidence_file_name??"Lampiran"}</a>}</div><span className={styles.badgePaid}>Diterima</span></div>)}</div></div>}
     {paymentFor===o.id&&o.outstanding>0&&<div><h3 style={{fontSize:13,margin:"0 0 10px"}}>Catat Penerimaan Pembayaran</h3>{error&&<p className={styles.error} role="alert">{error}</p>}<form className={styles.form} onSubmit={submit}>
      <label>Nominal Penerimaan (Rp)<input required type="text" inputMode="numeric" autoComplete="off" placeholder="Contoh: 1.000.000" value={formatAmountInput(amount)} onChange={e=>setAmount(e.target.value.replace(/\\D/g,""))}/></label>
      <label>Tanggal & Waktu<input required type="datetime-local" value={receivedAt} onChange={e=>setReceivedAt(e.target.value)}/></label>
      <label>Metode<select value={method} onChange={e=>setMethod(e.target.value)}><option>Transfer</option><option>Tunai</option></select></label>
      <label>Referensi Transfer<input maxLength={120} value={reference} onChange={e=>setReference(e.target.value)} placeholder="Nomor referensi (opsional)"/></label>
      <label className={styles.wide}>Catatan<input maxLength={500} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Catatan penerimaan (opsional)"/></label>
      <label className={styles.wide}>Bukti Penerimaan (PDF/JPG/PNG, maks. 10 MB)<input required type="file" accept="application/pdf,image/jpeg,image/png" onChange={e=>setFile(e.target.files?.[0]??null)}/></label>
      <p className={styles.formNote}>Nominal tidak boleh melebihi sisa piutang. Satu BA dapat memiliki beberapa penerimaan pembayaran.</p>
      <div className={[styles.formActions,styles.wide].join(" ")}><button type="button" className={styles.secondary} onClick={()=>{setSelected("");setPaymentFor("");setError("");}}>Batal</button><button className={styles.primary} disabled={busy||!file||Number(amount)<=0||Number(amount)>o.outstanding}>{busy?"Menyimpan...":"Simpan Penerimaan"}</button></div>
     </form></div>}
    </div>}
   </article>)}</div>}
  </section>
  <section className={styles.panel}><div className={styles.listHead}><div><h2>Riwayat Penerimaan</h2><p>{receipts.length.toLocaleString("id-ID")} transaksi pembayaran tercatat</p></div></div>
   {!receipts.length?<div className={styles.empty}>Belum ada penerimaan piutang.</div>:<div className={styles.historyList}>{receipts.map(r=>{const o=orders.find(x=>x.id===r.sales_order_id);return <article className={styles.historyItem} key={r.id}><div><strong>BA {o?.ba_number??"—"} · {o?.customer_name??"Pelanggan"}</strong><p>{dateTime(r.received_at)} · {r.payment_method} · {r.payment_reference??"Tanpa referensi"}</p>{r.notes&&<p>{r.notes}</p>}{r.evidence_url&&<a className={styles.link} href={r.evidence_url} target="_blank" rel="noreferrer">Buka bukti: {r.evidence_file_name??"Lampiran"}</a>}</div><span className={styles.historyAmount}>{money(Number(r.amount))}</span></article>})}</div>}
  </section>
 </main>;
}
