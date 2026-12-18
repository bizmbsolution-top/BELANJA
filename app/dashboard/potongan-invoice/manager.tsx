"use client";
import {useState,type FormEvent,type CSSProperties} from "react";
import {useRouter} from "next/navigation";
import {saveInvoiceDeduction} from "./actions";
type Component={id:string;customer_id:string|null;code:string;name:string;tax_type:string;tax_direction:string;applies_to:string[];calculation_method:string;default_value:number;is_active:boolean;sort_order:number;notes:string|null};
const empty={code:"",name:"",taxType:"PPH",taxDirection:"withholding",appliesTo:["AR"],method:"percent",value:"",sortOrder:"100",notes:"",active:true};
const directionLabel=(v:string)=>({output:"PPN Keluaran",input:"PPN Masukan",withholding:"PPh Pemotongan",collection:"PPh Pemungutan"} as Record<string,string>)[v]??v;
const money=(v:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(v);
export default function DeductionMaster({components}:{components:Component[]}){
 const router=useRouter();const [form,setForm]=useState(empty);const [editId,setEditId]=useState("");const [open,setOpen]=useState(false);const [busy,setBusy]=useState(false);const [error,setError]=useState("");const [message,setMessage]=useState("");
 function edit(x:Component){setEditId(x.id);setForm({code:x.code,name:x.name,taxType:x.tax_type??"PPH",taxDirection:x.tax_direction??"withholding",appliesTo:x.applies_to??["AR"],method:x.calculation_method,value:String(x.default_value),sortOrder:String(x.sort_order),notes:x.notes??"",active:x.is_active});setOpen(true);setError("");}
 function add(){setEditId("");setForm(empty);setOpen(true);setError("");}
 async function save(e:FormEvent){e.preventDefault();setBusy(true);setError("");const r=await saveInvoiceDeduction({id:editId||undefined,...form});setBusy(false);if(!r.ok){setError(r.error);return;}setOpen(false);setMessage("Master pajak berhasil disimpan.");router.refresh();}
 return <main style={{maxWidth:1000,margin:"0 auto",padding:"28px 18px 56px",color:"var(--ink,#172b4d)"}}>
  <header style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"end",flexWrap:"wrap"}}><div><p style={{fontSize:11,fontWeight:800,color:"#155eef",letterSpacing:".12em"}}>DATA MASTER · OWNER</p><h1 style={{fontSize:30,margin:"4px 0"}}>Master Pajak</h1><p style={{color:"var(--muted,#62718a)",fontSize:13}}>Satu referensi pajak untuk AR dan AP. Pajak hanya diterapkan jika dipilih pada transaksi.</p></div><button onClick={add} style={primary}>+ Tambah Pajak</button></header>
  {message&&<p style={notice}>{message}</p>}{error&&<p style={{...notice,color:"#b42318"}}>{error}</p>}
  <section style={panel}><h2 style={{fontSize:17}}>Daftar Pajak</h2><p style={{fontSize:12,color:"#64748b"}}>Master ini tidak otomatis mengenakan pajak. Customer, Supplier, dan transaksi menentukan penerapannya.</p>
   {components.map(x=><article key={x.id} style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",padding:"13px 0",borderTop:"1px solid #e2e8f0"}}><div><b>{x.name}</b> <small style={{color:"#64748b"}}>· {x.code} · {x.is_active?"Aktif":"Nonaktif"}</small><div style={{fontSize:12,color:"#64748b",marginTop:4}}>{x.tax_type} · {directionLabel(x.tax_direction)} · {(x.applies_to??[]).join(" / ")} · {x.calculation_method==="percent"?x.default_value+"%":money(Number(x.default_value))}</div>{x.notes&&<small style={{color:"#64748b"}}>{x.notes}</small>}</div><button style={secondary} onClick={()=>edit(x)}>Ubah</button></article>)}
   {!components.length&&<p>Belum ada pajak.</p>}
  </section>
  {open&&<section style={panel}><h2 style={{fontSize:17}}>{editId?"Ubah Pajak":"Tambah Pajak"}</h2><form onSubmit={save} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12}}>
   <label style={field}>Jenis Pajak<select style={control} value={form.taxType} onChange={e=>setForm(v=>({...v,taxType:e.target.value,taxDirection:e.target.value==="PPN"?(v.appliesTo.includes("AP")&&!v.appliesTo.includes("AR")?"input":"output"):e.target.value==="PPH"?"withholding":v.taxDirection,appliesTo:e.target.value==="PPN"?(v.appliesTo.includes("AP")&&!v.appliesTo.includes("AR")?["AP"]:["AR"]):v.appliesTo}))}><option value="PPN">PPN</option><option value="PPH">PPh</option></select></label>
   <label style={field}>Arah Pajak<select style={control} value={form.taxDirection} onChange={e=>setForm(v=>({...v,taxDirection:e.target.value}))}><option value="output">PPN Keluaran / Menambah tagihan AR</option><option value="input">PPN Masukan / Komponen AP</option><option value="withholding">PPh Pemotongan / Mengurangi pembayaran</option><option value="collection">PPh Pemungutan</option></select></label>
   <div style={field}><span>Modul yang dapat menggunakan</span><div style={{display:"flex",gap:16,flexWrap:"wrap"}}>{["AR","AP"].map(v=><label key={v} style={{display:"flex",alignItems:"center",gap:6,fontWeight:500}}><input type="checkbox" checked={form.appliesTo.includes(v)} disabled={form.taxType==="PPN"&&((form.taxDirection==="output"&&v==="AP")||(form.taxDirection==="input"&&v==="AR"))} onChange={e=>setForm(old=>({...old,appliesTo:e.target.checked?[...old.appliesTo,v]:old.appliesTo.filter(x=>x!==v)}))}/>{v}</label>)}</div></div>
   <label style={field}>Kode<input style={control} required maxLength={24} value={form.code} onChange={e=>setForm(v=>({...v,code:e.target.value.toUpperCase()}))} placeholder="PPH"/></label>
   <label style={field}>Nama Pajak<input style={control} required maxLength={100} value={form.name} onChange={e=>setForm(v=>({...v,name:e.target.value}))} placeholder="Contoh: SCF PT TIMAH"/></label>
   <label style={field}>Metode Default<select style={control} value={form.method} onChange={e=>setForm(v=>({...v,method:e.target.value}))}><option value="percent">Persentase (%)</option><option value="fixed">Nominal Rupiah</option></select></label>
   <label style={field}>Nilai Default<input style={control} required type="number" min="0" step="0.0001" value={form.value} onChange={e=>setForm(v=>({...v,value:e.target.value}))}/></label>
   <label style={field}>Urutan<input style={control} type="number" step="1" value={form.sortOrder} onChange={e=>setForm(v=>({...v,sortOrder:e.target.value}))}/></label>
   <label style={{...field,gridColumn:"1/-1"}}>Keterangan<input style={control} maxLength={500} value={form.notes} onChange={e=>setForm(v=>({...v,notes:e.target.value}))}/></label>
   <label style={{...field,gridColumn:"1/-1",display:"flex",alignItems:"center",gap:8}}><input type="checkbox" checked={form.active} onChange={e=>setForm(v=>({...v,active:e.target.checked}))}/> Aktif untuk transaksi berikutnya</label>
   <div style={{gridColumn:"1/-1",display:"flex",justifyContent:"end",gap:8}}><button type="button" style={secondary} onClick={()=>setOpen(false)}>Batal</button><button style={primary} disabled={busy}>{busy?"Menyimpan...":"Simpan"}</button></div>
  </form></section>}
  <p style={{fontSize:12,color:"#64748b",marginTop:14}}>Perubahan Master Pajak tidak mengubah transaksi lama. Setiap transaksi menyimpan snapshot jenis, tarif, dan nominal pajak yang digunakan.</p>
 </main>;
}
const panel:CSSProperties={background:"var(--surface,#fff)",border:"1px solid var(--line,#e2e8f0)",borderRadius:14,padding:18,marginTop:18};
const primary:CSSProperties={background:"#155eef",color:"#fff",border:0,borderRadius:9,padding:"11px 15px",fontWeight:800,cursor:"pointer"};
const secondary:CSSProperties={background:"transparent",color:"inherit",border:"1px solid #cbd5e1",borderRadius:8,padding:"8px 12px",fontWeight:700,cursor:"pointer"};
const notice:CSSProperties={padding:10,borderRadius:8,background:"#eef6ff",color:"#155eef",fontSize:12};
const field:CSSProperties={display:"grid",gap:6,fontSize:12,fontWeight:700};
const control:CSSProperties={width:"100%",minHeight:40,border:"1px solid #cbd5e1",borderRadius:8,padding:"8px 10px",background:"var(--surface,#fff)",color:"inherit",font:"inherit"};