import {requireAnyRole} from "@/lib/auth/authorization";
import {createAdminClient} from "@/lib/supabase/admin";
import styles from "./report.module.css";
export const dynamic="force-dynamic";
export const revalidate=0;
const money=(v:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(v);
const date=(v:string|null)=>v?new Date(v+"T00:00:00Z").toLocaleDateString("id-ID",{timeZone:"UTC"}):"—";
type Receipt={id:string;sales_order_id:string;amount:number;received_at:string;payment_method:string;payment_reference:string|null;notes:string|null};
export default async function SalesReportPage({searchParams}:{searchParams:Promise<{detail?:string}>}){
 const params=await searchParams;const detail=params.detail??"";
 const actor=await requireAnyRole(["Finance","Management"]);const db=createAdminClient();
 const [{data:orders,error},{data:receipts,error:receiptError},{data:customers},{data:projects}]=await Promise.all([
  db.from("sales_orders").select("id,code,customer_id,project_id,status,final_amount,ba_number,ba_date,payment_terms_days,pph_rate,pph_amount,initial_ar_amount,due_date").eq("tenant_id",actor.tenantId).eq("status","Selesai").not("ba_number","is",null).order("ba_date",{ascending:false}).limit(500),
  db.from("sales_order_receipts").select("id,sales_order_id,amount,received_at,payment_method,payment_reference,notes").eq("tenant_id",actor.tenantId).order("received_at",{ascending:false}).limit(2000),
  db.from("customers").select("id,name").eq("tenant_id",actor.tenantId),
  db.from("projects").select("id,code,name").eq("tenant_id",actor.tenantId)
 ]);
 if(error||receiptError){
  const missingSchema=[error?.message,receiptError?.message].filter(Boolean).join(" · ");
  return <main className={styles.page}>
   <header className={styles.header}><div><p className={styles.eyebrow}>LAPORAN FINANCE</p><h1>Laporan Piutang (AR)</h1><p>Piutang pembeli berdasarkan BA final, jatuh tempo, dan penerimaan bertahap.</p></div></header>
   <section className={styles.note}>
    <b>Modul AR belum siap di database</b>
    <p>Halaman ini sudah menyiapkan tampilan laporan AR, tetapi struktur database untuk TOP, PPh wajib, jatuh tempo, dan penerimaan parsial belum tersedia. Tidak ada angka piutang yang akan ditebak atau dihitung dari settlement lama.</p>
    <p>Setelah migrasi AR disiapkan, ditinjau, dan diterapkan dengan persetujuan terpisah, laporan ini akan menampilkan Outstanding, Belum Jatuh Tempo, Jatuh Tempo Hari Ini, Terlambat, Aging, dan riwayat penerimaan per BA.</p>
    <small>{missingSchema.includes("does not exist")||missingSchema.includes("column")?"Status: struktur AR belum tersedia.":"Status: data AR belum dapat dibaca; perlu pemeriksaan konfigurasi database."}</small>
   </section>
  </main>;
 }
 const customerMap=new Map((customers??[]).map(x=>[x.id,x.name]));
 const projectMap=new Map((projects??[]).map(x=>[x.id,x.code+" · "+x.name]));
 const receiptMap=new Map<string,Receipt[]>();
 for(const receipt of (receipts??[]) as Receipt[]){const list=receiptMap.get(receipt.sales_order_id)??[];list.push(receipt);receiptMap.set(receipt.sales_order_id,list);}
 const today=new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Jakarta"});
 const rows=(orders??[]).map(o=>{
  const history=receiptMap.get(o.id)??[];
  const received=history.reduce((sum,r)=>sum+Number(r.amount??0),0);
  const initial=o.initial_ar_amount===null?null:Number(o.initial_ar_amount);
  const outstanding=initial===null?null:Math.max(0,Math.round((initial-received)*100)/100);
  const due=o.due_date as string|null;
  const status=initial===null?"Data Lama · Perlu Rekonsiliasi":outstanding===0?"Lunas":!due?"Perlu Pemeriksaan":today<due?"Belum Jatuh Tempo":today===due?"Jatuh Tempo":"Terlambat";
  const overdueDays=outstanding!==null&&outstanding>0&&due&&today>due?Math.floor((Date.parse(today+"T00:00:00Z")-Date.parse(due+"T00:00:00Z"))/86400000):0;
  return {...o,history,received,initial,outstanding,due,status,overdueDays};
 });
 const legacyCount=rows.filter(r=>r.initial===null).length;
 const sum=(fn:(r:typeof rows[number])=>number)=>rows.reduce((s,r)=>s+fn(r),0);
 const outstanding=sum(r=>r.outstanding??0);
 const notDue=sum(r=>r.status==="Belum Jatuh Tempo"?(r.outstanding??0):0);
 const dueToday=sum(r=>r.status==="Jatuh Tempo"?(r.outstanding??0):0);
 const overdue=sum(r=>r.status==="Terlambat"?(r.outstanding??0):0);
 const aging=[
  {label:"Belum jatuh tempo",value:notDue},
  {label:"1–30 hari",value:sum(r=>r.overdueDays>=1&&r.overdueDays<=30?(r.outstanding??0):0)},
  {label:"31–60 hari",value:sum(r=>r.overdueDays>=31&&r.overdueDays<=60?(r.outstanding??0):0)},
  {label:"61–90 hari",value:sum(r=>r.overdueDays>=61&&r.overdueDays<=90?(r.outstanding??0):0)},
  {label:"Lebih dari 90 hari",value:sum(r=>r.overdueDays>90?(r.outstanding??0):0)}
 ];
 return <main className={styles.page}>
  <header className={styles.header}><div><p className={styles.eyebrow}>LAPORAN FINANCE</p><h1>Laporan Piutang (AR)</h1><p>Piutang pembeli berdasarkan BA final, jatuh tempo, dan seluruh penerimaan parsial.</p></div><span className={styles.period}>{rows.length} BA terbaru · {legacyCount} BA lama perlu rekonsiliasi · Maks. 500 BA</span></header>
  <section className={styles.metrics}>
   <a className={styles.metricLink} href="?detail=outstanding"><span>Total Outstanding</span><b>{money(outstanding)}</b><small>Sisa piutang seluruh BA · View Details</small></a>
   <a className={styles.metricLink} href="?detail=not-due"><span>Belum Jatuh Tempo</span><b>{money(notDue)}</b><small>Masih dalam TOP · View Details</small></a>
   <a className={styles.metricLink} href="?detail=due-today"><span>Jatuh Tempo Hari Ini</span><b>{money(dueToday)}</b><small>Belum lunas hari ini · View Details</small></a>
   <a className={`${styles.metricLink} ${styles.loss}`} href="?detail=overdue"><span>Terlambat</span><b>{money(overdue)}</b><small>Melewati jatuh tempo · View Details</small></a>
  </section>

  <section className={styles.tableCard}><div className={styles.tableHeading}><div><h2>AR Aging</h2><p>Pengelompokan sisa piutang berdasarkan umur keterlambatan dari tanggal jatuh tempo</p></div></div>
   <div className={styles.agingGrid}>{aging.map((a,i)=><a className={styles.agingLink} key={a.label} href={`?detail=aging-${i}`}><span>{a.label}</span><b>{money(a.value)}</b><small>View Details</small></a>)}</div>
  </section>
  {detail&&<section className={styles.tableCard}><div className={styles.tableHeading}><div><h2>Daftar Piutang per BA</h2><p>{rows.length} BA ditampilkan · Pembayaran parsial dihitung kumulatif</p></div><a href="/dashboard/laporan-penjualan">Kembali ke Ringkasan</a></div>
   {!rows.length?<div className={styles.empty}>Belum ada BA final yang membentuk piutang.</div>:<div className={styles.tableScroll}><table>
    <thead><tr><th>BA / Pembeli</th><th>Project</th><th>Tanggal BA</th><th>TOP</th><th>Jatuh Tempo</th><th>Nilai Bruto</th><th>PPh</th><th>AR Awal</th><th>Sudah Diterima</th><th>Outstanding</th><th>Status</th><th>Riwayat Penerimaan</th></tr></thead>
    <tbody>{rows.filter(r=>detail==="outstanding"?r.outstanding!==null&&r.outstanding>0:detail==="not-due"?r.status==="Belum Jatuh Tempo":detail==="due-today"?r.status==="Jatuh Tempo":detail==="overdue"?r.status==="Terlambat":detail==="aging-0"?r.status==="Belum Jatuh Tempo":detail==="aging-1"?r.overdueDays>=1&&r.overdueDays<=30:detail==="aging-2"?r.overdueDays>=31&&r.overdueDays<=60:detail==="aging-3"?r.overdueDays>=61&&r.overdueDays<=90:detail==="aging-4"?r.overdueDays>90:false).map(r=><tr key={r.id}>
     <td><b>{r.ba_number??r.code}</b><small>{customerMap.get(r.customer_id)??"Pembeli"}</small></td>
     <td>{projectMap.get(r.project_id)??"—"}</td><td>{date(r.ba_date)}</td><td>{r.payment_terms_days??"—"} hari</td><td>{date(r.due)}</td>
     <td>{money(Number(r.final_amount??0))}</td><td>{money(Number(r.pph_amount??0))}<small>{Number(r.pph_rate??0)}%</small></td>
     <td>{r.initial===null?"—":money(r.initial)}</td><td>{r.initial===null?"—":money(r.received)}</td><td><b>{r.outstanding===null?"—":money(r.outstanding)}</b></td>
     <td><span className={styles.status}>{r.status}</span></td>
     <td>{r.history.length===0?"Belum ada penerimaan":r.history.map((h)=><small key={h.id}>{date(h.received_at.slice(0,10))} · {money(Number(h.amount))} · {h.payment_method}{h.payment_reference?" · "+h.payment_reference:""}</small>)}</td>
    </tr>)}</tbody>
   </table></div>}
  </section>}
 </main>;
}
