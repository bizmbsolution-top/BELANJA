"use client";
import {useState,type FormEvent,type CSSProperties} from "react";
import {useRouter} from "next/navigation";
import {saveInvoiceDeduction} from "./actions";

type Component={id:string;code:string;name:string;tax_type:string;tax_direction:string;applies_to:string[];calculation_method:string;default_value:number;is_active:boolean;sort_order:number;notes:string|null;ar_tax_treatment:string;ap_tax_treatment:string};
const TAXES=[
 {code:"PPN",name:"Pajak Pertambahan Nilai",type:"PPN",treatment:"add"},
 {code:"PPNBM",name:"Pajak Penjualan atas Barang Mewah",type:"OTHER",treatment:"add"},
 {code:"PPH22",name:"PPh Pasal 22",type:"PPH",treatment:"withhold"},
 {code:"PPH23",name:"PPh Pasal 23",type:"PPH",treatment:"withhold"},
 {code:"PPH4(2)",name:"PPh Final Pasal 4 ayat (2)",type:"PPH",treatment:"withhold"},
 {code:"METERAI",name:"Bea Meterai",type:"OTHER",treatment:"add"},
] as const;
const empty={code:"PPN",appliesTo:["AR","AP"],value:"",notes:"",active:true};
const money=(v:number)=>new Intl.NumberFormat("id-ID",{minimumFractionDigits:2,maximumFractionDigits:2}).format(v);
const rupiah=(v:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(v);
export default function DeductionMaster({components}:{components:Component[]}){
 const router=useRouter();const [form,setForm]=useState(empty);const [editId,setEditId]=useState("");const [open,setOpen]=useState(false);const [busy,setBusy]=useState(false);const [error,setError]=useState("");const [message,setMessage]=useState("");
 const selected=TAXES.find(t=>t.code===form.code)??TAXES[0];
 function edit(x:Component){setEditId(x.id);setForm({code:x.code,appliesTo:x.applies_to??["AR","AP"],value:money(Number(x.default_value)),notes:x.notes??"",active:x.is_active});setOpen(true);setError("");}
 function add(){setEditId("");setForm(empty);setOpen(true);setError("");}
 function parseValue(s:string){return Number(s.replace(/\./g,"").replace(",", "."));}
 async function save(e:FormEvent){e.preventDefault();setBusy(true);setError("");const r=await saveInvoiceDeduction({id:editId||undefined,code:form.code,appliesTo:form.appliesTo,value:String(parseValue(form.value)),notes:form.notes,active:form.active});setBusy(false);if(!r.ok){setError(r.error);return;}setOpen(false);setMessage("Master Pajak berhasil disimpan.");router.refresh();}
 return <main style={{maxWidth:1000,margin:"0 auto",padding:"28px 18px 56px",color:"var(--ink,#172b4d)"}}>
  <header style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"end",flexWrap:"wrap"}}><div><p style={{fontSize:11,fontWeight:800,color:"#155eef",letterSpacing:".12em"}}>DATA MASTER · OWNER</p><h1 style={{fontSize:30,margin:"4px 0"}}>Master Pajak</h1><p style={{color:"var(--muted,#62718a)",fontSize:13}}>Enam jenis pajak perdagangan untuk AR dan AP. Pajak hanya dihitung jika dipilih pada transaksi.</p></div><button onClick={add} style={primary}>+ Tambah Pajak</button></header>
  {message&&<p style={notice}>{message}</p>}{error&&<p style={{...notice,color:"#b42318"}}>{error}</p>}
  <section style={panel}><h2 style={{fontSize:17}}>Daftar Pajak</h2><p style={{fontSize:12,color:"#64748b"}}>Perlakuan pajak ditetapkan oleh sistem: pajak tambah menambah nilai tagihan, sedangkan pajak potong mengurangi nilai bersih yang dibayar/diterima.</p>
   {components.map(x=>{const tax=TAXES.find(t=>t.code===x.code);return <article key={x.id} style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",padding:"13px 0",borderTop:"1px solid #e2e8f0"}}><div><b>{tax?.name??x.name}</b> <small style={{color:"#64748b"}}>· {x.code} · {x.is_active?"Aktif":"Nonaktif"}</small><div style={{fontSize:12,color:"#64748b",marginTop:4}}>AR: {x.ar_tax_treatment==="add"?"Tambah":x.ar_tax_treatment==="withhold"?"Potong":"Tidak diterapkan"} · AP: {x.ap_tax_treatment==="add"?"Tambah":x.ap_tax_treatment==="withhold"?"Potong":"Tidak diterapkan"} · {x.calculation_method==="percent"?money(Number(x.default_value))+"%":rupiah(Number(x.default_value))}</div>{x.notes&&<small style={{color:"#64748b"}}>{x.notes}</small>}</div><button style={secondary} onClick={()=>edit(x)}>Ubah</button></article>})}
   {!components.length&&<p>Belum ada pajak. Tambahkan pajak yang diperlukan.</p>}
  </section>
  {open&&<section style={panel}><h2 style={{fontSize:17}}>{editId?"Ubah Pajak":"Tambah Pajak"}</h2><form onSubmit={save} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12}}>
   <label style={field}>Kode Pajak<select style={control} value={form.code} disabled={!!editId} onChange={e=>setForm(v=>({...v,code:e.target.value}))}>{TAXES.map(t=><option key={t.code} value={t.code}>{t.code} — {t.name}</option>)}</select></label>
   <div style={field}><span>Modul penggunaan</span><div style={{display:"flex",gap:16,flexWrap:"wrap"}}>{["AR","AP"].map(v=><label key={v} style={{display:"flex",alignItems:"center",gap:6,fontWeight:500}}><input type="checkbox" checked={form.appliesTo.includes(v)} onChange={e=>setForm(old=>({...old,appliesTo:e.target.checked?[...old.appliesTo,v]:old.appliesTo.filter(x=>x!==v)}))}/>{v}</label>)}</div></div>
   <label style={field}>Nilai Pajak ({form.code==="METERAI"?"Rp":"%"})<input style={control} required type="text" inputMode="decimal" value={form.value} onChange={e=>setForm(v=>({...v,value:e.target.value.replace(/[^0-9,.]/g,"")}))} onBlur={()=>{const n=parseValue(form.value);if(Number.isFinite(n))setForm(v=>({...v,value:money(n)}));}} placeholder={form.code==="METERAI"?"Contoh: 10.000":"Contoh: 11,00"}/></label>
   <label style={{...field,gridColumn:"1/-1"}}>Keterangan (opsional)<input style={control} maxLength={500} value={form.notes} onChange={e=>setForm(v=>({...v,notes:e.target.value}))}/></label>
   <label style={{...field,gridColumn:"1/-1",display:"flex",alignItems:"center",gap:8}}><input type="checkbox" checked={form.active} onChange={e=>setForm(v=>({...v,active:e.target.checked}))}/> Aktif untuk transaksi berikutnya</label>
   <p style={{gridColumn:"1/-1",fontSize:12,color:"#64748b",margin:0}}>Perlakuan sistem: <b>{selected.treatment==="add"?"Menambah tagihan":"Memotong nilai bersih"}</b> pada AR maupun AP. Tidak ada pajak yang otomatis dikenakan.</p>
   <div style={{gridColumn:"1/-1",display:"flex",justifyContent:"end",gap:8}}><button type="button" style={secondary} onClick={()=>setOpen(false)}>Batal</button><button style={primary} disabled={busy||!form.appliesTo.length}>{busy?"Menyimpan...":"Simpan"}</button></div>
  </form></section>}
  <p style={{fontSize:12,color:"#64748b",marginTop:14}}>Perubahan Master Pajak tidak mengubah transaksi lama. Setiap transaksi menyimpan snapshot pajak yang digunakan.</p>
 </main>;
}
const panel:CSSProperties={background:"var(--surface,#fff)",border:"1px solid var(--line,#e2e8f0)",borderRadius:14,padding:18,marginTop:18};
const primary:CSSProperties={background:"#155eef",color:"#fff",border:0,borderRadius:9,padding:"11px 15px",fontWeight:800,cursor:"pointer"};
const secondary:CSSProperties={background:"transparent",color:"inherit",border:"1px solid #cbd5e1",borderRadius:8,padding:"8px 12px",fontWeight:700,cursor:"pointer"};
const notice:CSSProperties={padding:10,borderRadius:8,background:"#eef6ff",color:"#155eef",fontSize:12};
const field:CSSProperties={display:"grid",gap:6,fontSize:12,fontWeight:700};
const control:CSSProperties={width:"100%",minHeight:40,border:"1px solid #cbd5e1",borderRadius:8,padding:"8px 10px",background:"var(--surface,#fff)",color:"inherit",font:"inherit"};
