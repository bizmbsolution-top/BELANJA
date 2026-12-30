"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { cancelPurchaseReturnDraft, createPurchaseReturnDraft, postPurchaseReturn, setPurchaseReturnCreditDecision } from "../pembelian/actions";

type CaseRow={id:string;lotCode:string;lotId:string;quarantinedWeightKg:number;returnedWeightKg:number;releasedWeightKg:number;reservedWeightKg:number;availableWeightKg:number;reason:string;createdAt:string};
type CreditRow={id:string;supplier_id:string;returned_weight_kg:number;unit_price_per_kg:number;credit_amount:number;remaining_amount:number;decision:string;status:string;supplier:{code:string;name:string}|null};
type ReturnRow={id:string;code:string;status:string;return_date:string;reason:string;created_at:string;posted_at:string|null;purchase_return_items:{id:string;weight_kg:number;lot_id:string;inventory_lots:{code:string}|{code:string}[]|null;credit:CreditRow|null}[]};
const kg=(n:number)=>new Intl.NumberFormat("id-ID",{maximumFractionDigits:3}).format(n);
const rupiah=(n:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(n);
export default function ReturnClient({cases,returns}:{cases:CaseRow[];returns:ReturnRow[]}){
 const router=useRouter();
 const [date,setDate]=useState(new Date().toISOString().slice(0,10));
 const [reason,setReason]=useState("");
 const [notes,setNotes]=useState("");
 const [weights,setWeights]=useState<Record<string,string>>({});
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 const [error,setError]=useState("");
 const [activePanel,setActivePanel]=useState<"quarantine"|"history"|null>(null);
 async function createDraft(){
  const items=cases.filter(c=>Number(weights[c.id]??0)>0).map(c=>({quarantineId:c.id,weightKg:weights[c.id]}));
  if(!items.length){setError("Masukkan kuantitas Return minimal pada satu Lot Karantina.");return;}
  setBusy(true);setError("");setMessage("");
  const result=await createPurchaseReturnDraft({returnDate:date,reason,notes,items});
  setBusy(false);
  if(!result.ok){setError(result.error);return;}
  setMessage("Draft Return berhasil dibuat. Stok fisik belum berubah.");
  setWeights({});setReason("");setNotes("");router.refresh();
 }
 async function post(id:string){
  if(!window.confirm("Posted Return? Stok fisik akan berkurang sesuai kuantitas Draft."))return;
  setBusy(true);setError("");setMessage("");
  const result=await postPurchaseReturn(id);setBusy(false);
  if(!result.ok){setError(result.error);return;}
  setMessage("Return berhasil di-Posted. Stok fisik gudang telah diperbarui.");router.refresh();
 }
 async function cancel(id:string){
  if(!window.confirm("Batalkan Draft Return ini? Kuantitas Karantina akan tersedia kembali."))return;
  setBusy(true);setError("");setMessage("");
  const result=await cancelPurchaseReturnDraft(id);setBusy(false);
  if(!result.ok){setError(result.error);return;}
  setMessage("Draft Return dibatalkan.");router.refresh();
 }
 async function decideCredit(id:string,decision:"replacement"|"refund"){
  const label=decision==="replacement"?"Penggantian Barang":"Pengembalian Uang";
  if(!window.confirm("Tetapkan penyelesaian Return sebagai "+label+"?"))return;
  setBusy(true);setError("");setMessage("");
  const result=await setPurchaseReturnCreditDecision(id,decision);setBusy(false);
  if(!result.ok){setError(result.error);return;}
  setMessage("Keputusan "+label+" berhasil disimpan.");router.refresh();
 }
 const totalQuarantined=cases.reduce((sum,c)=>sum+c.quarantinedWeightKg,0);
 const totalAvailable=cases.reduce((sum,c)=>sum+c.availableWeightKg,0);
 const totalReserved=cases.reduce((sum,c)=>sum+c.reservedWeightKg,0);
 const activeLots=cases.filter(c=>c.availableWeightKg>0.0001).length;
 return <main style={{maxWidth:1100,margin:"0 auto",padding:"24px 16px",color:"var(--foreground,#172033)"}}>
  <header style={{marginBottom:24}}><p style={{fontSize:12,letterSpacing:1.4,fontWeight:700,opacity:.65}}>OPERASIONAL · PEMBELIAN</p><h1 style={{fontSize:26,margin:"6px 0"}}>Return Pembelian</h1><p style={{opacity:.72}}>Return hanya berasal dari barang Karantina. Draft tidak mengurangi stok; Posted mencatat barang keluar.</p></header>
  <section aria-label="Status Karantina" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:12,marginBottom:20}}>
   {[
    {label:"Lot Karantina Aktif",value:String(cases.length),detail:activeLots+" lot masih tersedia",panel:"quarantine" as const},
    {label:"Total Dikarantina",value:kg(totalQuarantined)+" kg",detail:"Berat yang ditandai karantina",panel:"quarantine" as const},
    {label:"Siap di-Return",value:kg(totalAvailable)+" kg",detail:"Saldo karantina yang tersedia",panel:"quarantine" as const},
    {label:"Dialokasikan Draft",value:kg(totalReserved)+" kg",detail:"Belum mengurangi stok",panel:"history" as const}
   ].map(item=><button key={item.label} type="button" aria-expanded={activePanel===item.panel} onClick={()=>setActivePanel(current=>current===item.panel?null:item.panel)} style={{textAlign:"left",border:activePanel===item.panel?"2px solid var(--accent,#1c4a70)":"1px solid var(--border,#ddd)",borderRadius:12,padding:"15px 16px",background:activePanel===item.panel?"var(--surface-hover,#eef4f8)":"var(--surface,transparent)",color:"inherit",cursor:"pointer",minHeight:104}}>
    <span style={{display:"block",fontSize:12,opacity:.68,fontWeight:600}}>{item.label}</span><span style={{display:"block",fontSize:23,fontWeight:750,margin:"7px 0 3px",fontVariantNumeric:"tabular-nums"}}>{item.value}</span><span style={{display:"block",fontSize:11,opacity:.62}}>{item.detail}</span><span style={{display:"block",fontSize:11,fontWeight:700,marginTop:8,color:"var(--accent,#1c4a70)"}}>{activePanel===item.panel?"Tutup detail":"Lihat detail →"}</span>
   </button>)}
  </section>
  {message&&<p role="status" style={{padding:12,background:"#e8f5ee",borderRadius:8}}>{message}</p>}
  {error&&<p role="alert" style={{padding:12,background:"#fff0ef",borderRadius:8,color:"#a22"}}>{error}</p>}
  {activePanel==="quarantine"&&(
  <section style={{border:"1px solid var(--border,#ddd)",borderRadius:12,padding:16,marginBottom:24}}>
   <h2 style={{fontSize:18,marginTop:0}}>Buat Draft Return</h2>
   <p style={{fontSize:13,opacity:.7}}>Semua Karantina aktif tetap ditampilkan, termasuk yang seluruh kuantitasnya sudah dialokasikan pada Draft. Hanya saldo yang masih tersedia yang dapat dimasukkan ke Draft baru.</p>
   <div style={{overflowX:"auto"}}>
    <table style={{width:"100%",borderCollapse:"collapse",fontSize:13,minWidth:650}}>
     <thead><tr>{["Lot","Karantina","Sudah Return","Dialokasikan Draft","Tersedia untuk Return","Berat Return (kg)"].map(x=><th key={x} style={{textAlign:"left",padding:9,borderBottom:"1px solid var(--border,#ddd)"}}>{x}</th>)}</tr></thead>
     <tbody>{cases.map(c=><tr key={c.id}>
      <td style={{padding:9,borderBottom:"1px solid var(--border,#ddd)"}}><strong>{c.lotCode}</strong><div style={{opacity:.65}}>{c.reason}</div></td>
      <td style={{padding:9}}>{kg(c.quarantinedWeightKg)} kg</td><td style={{padding:9}}>{kg(c.returnedWeightKg)} kg</td><td style={{padding:9}}>{kg(c.reservedWeightKg)} kg</td><td style={{padding:9}}><strong>{kg(c.availableWeightKg)} kg</strong></td>
      <td style={{padding:9}}><input aria-label={"Berat Return "+c.lotCode} type="number" min="0" max={c.availableWeightKg} step="0.001" disabled={busy||c.availableWeightKg<=0.0001} value={weights[c.id]??""} onChange={e=>setWeights(v=>({...v,[c.id]:e.target.value}))} placeholder={c.availableWeightKg>0.0001?"0":"Sudah dialokasikan"} style={{width:110,padding:8,border:"1px solid var(--border,#ccc)",borderRadius:6}}/></td>
     </tr>)}
     {!cases.length&&<tr><td colSpan={6} style={{padding:18,textAlign:"center",opacity:.65}}>Belum ada data Karantina aktif.</td></tr>}
     </tbody>
    </table>
   </div>
   <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:12,marginTop:16}}>
    <label style={{fontSize:13}}>Tanggal Return<input type="date" value={date} onChange={e=>setDate(e.target.value)} style={{display:"block",width:"100%",padding:9,marginTop:5,border:"1px solid var(--border,#ccc)",borderRadius:6}}/></label>
    <label style={{fontSize:13}}>Alasan Return<input value={reason} onChange={e=>setReason(e.target.value)} placeholder="Contoh: kadar tidak sesuai" style={{display:"block",width:"100%",padding:9,marginTop:5,border:"1px solid var(--border,#ccc)",borderRadius:6}}/></label>
    <label style={{fontSize:13}}>Catatan (opsional)<input value={notes} onChange={e=>setNotes(e.target.value)} style={{display:"block",width:"100%",padding:9,marginTop:5,border:"1px solid var(--border,#ccc)",borderRadius:6}}/></label>
   </div>
   <button type="button" disabled={busy||!cases.length} onClick={createDraft} style={{marginTop:16,padding:"10px 18px",border:0,borderRadius:7,background:"#173d62",color:"white",fontWeight:700,cursor:"pointer"}}>{busy?"Memproses…":"Simpan Draft Return"}</button>
  </section>
  )}
  {activePanel==="history"&&(
  <section style={{border:"1px solid var(--border,#ddd)",borderRadius:12,padding:16}}>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap",marginBottom:12}}>
    <div><h2 style={{fontSize:18,margin:"0 0 4px"}}>Status & Riwayat Return</h2><p style={{fontSize:12,opacity:.68,margin:0}}>Pantau dokumen Return dalam tabel ringkas, bukan daftar kartu.</p></div>
    <div style={{fontSize:12,opacity:.7}}>{returns.length} dokumen</div>
   </div>
   <div style={{overflowX:"auto"}}>
    <table style={{width:"100%",borderCollapse:"collapse",fontSize:13,minWidth:650}}>
     <thead><tr>{["Dokumen","Tanggal","Lot & Berat","Kredit Supplier","Status","Tindakan"].map(x=><th key={x} style={{textAlign:"left",padding:"10px 8px",borderBottom:"1px solid var(--border,#ddd)",whiteSpace:"nowrap"}}>{x}</th>)}</tr></thead>
     <tbody>{returns.map(r=><tr key={r.id}>
      <td style={{padding:10,borderBottom:"1px solid var(--border,#ddd)",verticalAlign:"top"}}><strong>{r.code}</strong><div style={{fontSize:11,opacity:.65}}>{r.reason}</div></td>
      <td style={{padding:10,borderBottom:"1px solid var(--border,#ddd)",whiteSpace:"nowrap",verticalAlign:"top"}}>{r.return_date}</td>
      <td style={{padding:10,borderBottom:"1px solid var(--border,#ddd)",verticalAlign:"top"}}>{(r.purchase_return_items??[]).map(item=>{const lot=Array.isArray(item.inventory_lots)?item.inventory_lots[0]:item.inventory_lots;return <div key={item.id}><strong>{lot?.code??"Lot"}</strong> · {kg(Number(item.weight_kg))} kg</div>;})}</td>
      <td style={{padding:10,borderBottom:"1px solid var(--border,#ddd)",verticalAlign:"top"}}>{(r.purchase_return_items??[]).filter(item=>item.credit).map(item=><div key={item.id}>{item.credit?.supplier?.name??"Supplier"}<div style={{fontSize:11,opacity:.7}}>{rupiah(Number(item.credit?.remaining_amount??0))} · {item.credit?.status==="pending_decision"?"Menunggu keputusan":item.credit?.status==="available"?"Kredit tersedia":item.credit?.status==="partially_used"?"Sebagian digunakan":item.credit?.status==="used"?"Sudah digunakan":item.credit?.status==="refund_pending"?"Menunggu refund":"Selesai"}</div>{item.credit&&(item.credit.status==="pending_decision"||item.credit.status==="available"||item.credit.status==="refund_pending")&&<div style={{display:"flex",gap:5,flexWrap:"wrap",marginTop:5}}><button type="button" disabled={busy} onClick={()=>decideCredit(item.credit!.id,"replacement")} style={{fontSize:11,padding:"5px 7px"}}>Penggantian</button><button type="button" disabled={busy} onClick={()=>decideCredit(item.credit!.id,"refund")} style={{fontSize:11,padding:"5px 7px"}}>Refund</button></div>}</div>)}</td>
      <td style={{padding:10,borderBottom:"1px solid var(--border,#ddd)",verticalAlign:"top"}}><strong>{r.status}</strong><div style={{fontSize:10,opacity:.6}}>{r.posted_at?"Posted "+new Date(r.posted_at).toLocaleDateString("id-ID"):"Belum mengurangi stok"}</div></td>
      <td style={{padding:10,borderBottom:"1px solid var(--border,#ddd)",verticalAlign:"top",whiteSpace:"nowrap"}}>{r.status==="Draft"?<div style={{display:"flex",gap:6,flexDirection:"column"}}><button type="button" disabled={busy} onClick={()=>post(r.id)} style={{padding:"7px 10px",border:0,borderRadius:6,background:"#176342",color:"white"}}>Posted</button><button type="button" disabled={busy} onClick={()=>cancel(r.id)} style={{padding:"7px 10px",border:"1px solid var(--border,#bbb)",borderRadius:6,background:"transparent"}}>Batalkan</button></div>:"—"}</td>
     </tr>)}
     {!returns.length&&<tr><td colSpan={6} style={{padding:20,textAlign:"center",opacity:.65}}>Belum ada dokumen Return.</td></tr>}
     </tbody>
    </table>
   </div>
  </section>
  )}
 </main>;
}
