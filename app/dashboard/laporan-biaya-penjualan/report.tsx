"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { closeSalesExpensePeriod } from "./actions";
import styles from "./report.module.css";

export type ReportBA = { id:string; code:string; customer_id:string; customer_name:string; project_id:string; ba_number:string; ba_date:string; received_weight_kg:number; final_amount:number };
export type ReportItem = { id:string; sales_order_id:string; master_code_snapshot:string; master_name_snapshot:string; expense_type:string; final_amount:number; recipient_name_snapshot:string|null; status:string };
export type ReportExpense = { id:string; code:string; status:string; amount:number; paid_amount:number|null; paid_at:string|null; paid_method:string|null; sales_order_expense_item_id:string };
export type ReportApDocument = { id:string; code:string; expense_date:string; project_id:string; project:string; sales_order_id:string|null; ba_code:string|null; ba_number:string|null; recipient_name:string; description:string; amount:number; status:string; paid_amount:number|null; paid_at:string|null; paid_method:string|null; created_at:string };
export type ReportApLine = { id:string; expense_id:string; line_number:number; expense_category_id:string; description:string; amount:number; category_name:string };
export type ReportApPayment = { id:string; expense_id:string; payment_date:string; amount:number; payment_method:string; payment_reference:string|null; status:string };
export type ReportProject = { id:string; code:string; name:string };
export type ReportClosing = { id:string; project_id:string; period_month:string; total_paid_amount:number; voucher_count:number; component_count:number; closed_by:string; closed_at:string };

const money=(value:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(value);
const monthOf=(date:string)=>date.slice(0,7);
const monthLabel=(value:string)=>new Intl.DateTimeFormat("id-ID",{month:"long",year:"numeric",timeZone:"Asia/Jakarta"}).format(new Date(value+"-01T00:00:00"));
const dateLabel=(value:string)=>new Intl.DateTimeFormat("id-ID",{dateStyle:"medium",timeZone:"Asia/Jakarta"}).format(new Date(value+"T00:00:00"));
const dateTime=(value:string)=>new Intl.DateTimeFormat("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"}).format(new Date(value));
const statusClass=(status:string)=>status==="Dibayar"?styles.paid:status==="Dibatalkan"?styles.cancelled:styles.outstanding;

export default function SalesExpenseReport({orders,items,expenses,apDocuments,apLines,apPayments,projects,closings,canClose,viewerIsCashier}:{orders:ReportBA[];items:ReportItem[];expenses:ReportExpense[];apDocuments:ReportApDocument[];apLines:ReportApLine[];apPayments:ReportApPayment[];projects:ReportProject[];closings:ReportClosing[];canClose:boolean;viewerIsCashier:boolean}){
 const router=useRouter();
 const months=useMemo(()=>Array.from(new Set([...orders.map(order=>monthOf(order.ba_date)),...apDocuments.map(doc=>monthOf(doc.expense_date))])).sort(),[orders,apDocuments]);
 const [fromMonth,setFromMonth]=useState(months[months.length-1]??"");
 const [toMonth,setToMonth]=useState(months[months.length-1]??"");
 const [projectFilter,setProjectFilter]=useState("all");
 const [busy,setBusy]=useState("");
 const [message,setMessage]=useState("");
 const [error,setError]=useState("");
 const expenseByItem=new Map(expenses.map(expense=>[expense.sales_order_expense_item_id,expense]));
 const itemsByOrder=new Map<string,ReportItem[]>();
 for(const item of items){const list=itemsByOrder.get(item.sales_order_id)??[];list.push(item);itemsByOrder.set(item.sales_order_id,list);}
 const apLinesByDoc=new Map<string,ReportApLine[]>();
 for(const line of apLines){const list=apLinesByDoc.get(line.expense_id)??[];list.push(line);apLinesByDoc.set(line.expense_id,list);}
 const apPaymentsByDoc=new Map<string,ReportApPayment[]>();
 for(const payment of apPayments){if(payment.status!=="Posted")continue;const list=apPaymentsByDoc.get(payment.expense_id)??[];list.push(payment);apPaymentsByDoc.set(payment.expense_id,list);}
 const apPaid=(doc:ReportApDocument)=>{const posted=(apPaymentsByDoc.get(doc.id)??[]).reduce((sum,payment)=>sum+Number(payment.amount),0);const headerPaid=doc.status==="Dibayar"?Number(doc.paid_amount??doc.amount):0;return Math.min(Number(doc.amount),Math.max(posted,headerPaid));};
 const projectById=new Map(projects.map(project=>[project.id,project]));
 const closingByKey=new Map(closings.map(closing=>[closing.project_id+"|"+closing.period_month.slice(0,7),closing]));
 const filteredOrders=orders.filter(order=>(!fromMonth||monthOf(order.ba_date)>=fromMonth)&&(!toMonth||monthOf(order.ba_date)<=toMonth)&&(projectFilter==="all"||order.project_id===projectFilter));
 const filteredApDocuments=apDocuments.filter(doc=>(!fromMonth||monthOf(doc.expense_date)>=fromMonth)&&(!toMonth||monthOf(doc.expense_date)<=toMonth)&&(projectFilter==="all"||doc.project_id===projectFilter));
 const activeApDocuments=filteredApDocuments.filter(doc=>doc.status!=="Dibatalkan");
 const baTotals=filteredOrders.reduce((acc,order)=>{
  for(const item of itemsByOrder.get(order.id)??[]){
   if(item.expense_type!=="company_payable"||item.status==="Dibatalkan")continue;
   const expense=expenseByItem.get(item.id);
   if(expense?.status==="Dibatalkan")continue;
   const amount=Number(expense?.amount??item.final_amount);
   const paid=expense?.status==="Dibayar"?Number(expense.paid_amount??expense.amount):Math.min(amount,Number(expense?.paid_amount??0));
   acc.total+=amount;acc.paid+=paid;acc.outstanding+=Math.max(0,amount-paid);
  }
  return acc;
 },{total:0,paid:0,outstanding:0});
 const apTotals=activeApDocuments.reduce((acc,doc)=>{
  const amount=Number(doc.amount),paid=Math.min(amount,apPaid(doc));
  acc.total+=amount;acc.paid+=paid;acc.outstanding+=Math.max(0,amount-paid);return acc;
 },{total:0,paid:0,outstanding:0});
 const totals={total:baTotals.total+apTotals.total,paid:baTotals.paid+apTotals.paid,outstanding:baTotals.outstanding+apTotals.outstanding};
 const monthGroups=new Map<string,{project:ReportProject;month:string;orders:ReportBA[];items:ReportItem[];apDocs:ReportApDocument[]}>();
 for(const order of filteredOrders){const month=monthOf(order.ba_date),key=order.project_id+"|"+month,group=monthGroups.get(key)??{project:projectById.get(order.project_id)!,month,orders:[],items:[],apDocs:[]};group.orders.push(order);group.items.push(...(itemsByOrder.get(order.id)??[]).filter(item=>item.expense_type==="company_payable"));monthGroups.set(key,group);}
 for(const doc of activeApDocuments){const month=monthOf(doc.expense_date),key=doc.project_id+"|"+month,group=monthGroups.get(key)??{project:projectById.get(doc.project_id)!,month,orders:[],items:[],apDocs:[]};group.apDocs.push(doc);monthGroups.set(key,group);}
 async function close(projectId:string,month:string){
  if(!window.confirm("Konfirmasi closing biaya penjualan untuk "+(projectById.get(projectId)?.code??"Project")+" · "+monthLabel(month)+"? Closing hanya dapat dilakukan sekali."))return;
  setBusy(projectId+"|"+month);setError("");setMessage("");
  const result=await closeSalesExpensePeriod({projectId,periodMonth:month+"-01"});
  setBusy("");if(!result.ok){setError(result.error);return;}
  setMessage("Closing berhasil disimpan. Periode ini sekarang terkunci.");router.refresh();
 }
 return <main className={styles.page}>
  <header className={styles.header}><div><p className={styles.eyebrow}>LAPORAN FINANCE · KASIR PROJECT</p><h1>Laporan Biaya Penjualan</h1><p>Rincian biaya BA lama dan AP manual, penerima pembayaran, status, serta closing bulanan per Project.</p></div></header>
  {message&&<p className={styles.success}>{message}</p>}{error&&<p className={styles.error}>{error}</p>}
  <section className={styles.filters}>
   <label>Bulan dari<select value={fromMonth} onChange={event=>setFromMonth(event.target.value)}><option value="">Semua</option>{months.map(month=><option key={month} value={month}>{monthLabel(month)}</option>)}</select></label>
   <label>Sampai bulan<select value={toMonth} onChange={event=>setToMonth(event.target.value)}><option value="">Semua</option>{months.map(month=><option key={month} value={month}>{monthLabel(month)}</option>)}</select></label>
   <label>Project<select value={projectFilter} onChange={event=>setProjectFilter(event.target.value)}><option value="all">Semua Project</option>{projects.map(project=><option key={project.id} value={project.id}>{project.code} · {project.name}</option>)}</select></label>
  </section>
  <section className={styles.metrics}>
   <article><span>Total biaya aktif · BA + AP</span><b>{money(totals.total)}</b></article>
   <article><span>Paid</span><b>{money(totals.paid)}</b></article>
   <article><span>Outstanding</span><b>{money(totals.outstanding)}</b></article>
  </section>
  <section className={styles.panel}><h2>Rincian Biaya per Berita Acara</h2><p className={styles.muted}>{filteredOrders.length} BA ditampilkan · biaya BA lama ditampilkan terpisah dari AP manual.</p>
   {!filteredOrders.length?<div className={styles.empty}>Tidak ada BA pada periode ini.</div>:filteredOrders.map(order=>{
    const project=projectById.get(order.project_id);
    const baItems=(itemsByOrder.get(order.id)??[]).filter(item=>item.expense_type==="company_payable");
    const active=baItems.filter(item=>item.status!=="Dibatalkan"&&expenseByItem.get(item.id)?.status!=="Dibatalkan");
    const amountOf=(item:ReportItem)=>Number(expenseByItem.get(item.id)?.amount??item.final_amount);
    const paidOf=(item:ReportItem)=>{const expense=expenseByItem.get(item.id);return expense?.status==="Dibayar"?Number(expense.paid_amount??expense.amount):Math.min(amountOf(item),Number(expense?.paid_amount??0));};
    const total=active.reduce((sum,item)=>sum+amountOf(item),0);
    const paid=active.reduce((sum,item)=>sum+paidOf(item),0);
    const outstanding=Math.max(0,total-paid);
    return <article className={styles.ba} key={order.id}>
     <div className={styles.baHead}><div><span className={styles.code}>{order.code} · BA {order.ba_number||"—"} · {dateLabel(order.ba_date)}</span><h3>{order.customer_name}</h3><p>{project?project.code+" · "+project.name:"Project"} · {Number(order.received_weight_kg).toLocaleString("id-ID")} kg · Nilai BA {money(Number(order.final_amount))}</p></div><div className={styles.baTotal}><b>{money(total)}</b><small>Total biaya BA aktif</small></div></div>
     {!baItems.length?<p className={styles.muted}>Tidak ada komponen biaya perusahaan untuk BA ini.</p>:<div className={styles.tableWrap}><table><thead><tr><th>Komponen</th><th>Penerima</th><th>Voucher</th><th>Nominal</th><th>Status</th><th>Pembayaran</th></tr></thead><tbody>{baItems.map(item=>{const expense=expenseByItem.get(item.id);const status=item.status==="Dibatalkan"?"Dibatalkan":expense?.status??"Belum ada voucher";return <tr key={item.id}><td><b>{item.master_name_snapshot}</b><small>{item.master_code_snapshot}</small></td><td>{item.recipient_name_snapshot||"Belum ditentukan"}</td><td>{expense?.code??"—"}</td><td>{money(Number(expense?.amount??item.final_amount))}</td><td><span className={statusClass(status)}>{status==="Menunggu Pembayaran"?"Outstanding":status==="Dibayar"?"Paid":status}</span></td><td>{expense?.status==="Dibayar"?<>{expense.paid_method??"—"}<small>{expense.paid_at?dateTime(expense.paid_at):"Tanggal tidak tersedia"}</small></>: "—"}</td></tr>;})}</tbody></table></div>}
     <div className={styles.baSummary}><span>Total: <b>{money(total)}</b></span><span>Paid: <b>{money(paid)}</b></span><span>Outstanding: <b>{money(outstanding)}</b></span></div>
    </article>;
   })}
  </section>
  <section className={styles.panel}><h2>Pengeluaran AP Manual</h2><p className={styles.muted}>AP versi baru ditampilkan terpisah dari komponen biaya BA lama agar sumber biaya mudah ditelusuri. Pembayaran dihitung dari transaksi AP berstatus Posted.</p>
   {!filteredApDocuments.length?<div className={styles.empty}>Tidak ada AP manual pada periode dan Project ini.</div>:<div className={styles.tableWrap}><table><thead><tr><th>No. Pengeluaran / Tanggal</th><th>Penerima</th><th>Project / BA</th><th>Rincian</th><th>Nominal</th><th>Paid</th><th>Outstanding</th><th>Status</th></tr></thead><tbody>{filteredApDocuments.map(doc=>{
    const amount=Number(doc.amount),paid=doc.status==="Dibatalkan"?0:Math.min(amount,apPaid(doc.id)),outstanding=doc.status==="Dibatalkan"?0:Math.max(0,amount-paid);
    const lines=apLinesByDoc.get(doc.id)??[],payments=apPaymentsByDoc.get(doc.id)??[];
    const status=doc.status==="Dibatalkan"?"Dibatalkan":outstanding<=0?"Dibayar":paid>0?"Partial":doc.status;
    const methods=payments.map(p=>p.payment_method).filter((v,i,a)=>a.indexOf(v)===i).join(", ");
    return <tr key={doc.id}><td><b>{doc.code}</b><small>{dateLabel(doc.expense_date)}</small></td><td>{doc.recipient_name||"—"}</td><td>{doc.project}{doc.ba_code?<small>{doc.ba_code}{doc.ba_number?" · BA "+doc.ba_number:""}</small>:<small>AP tanpa referensi BA</small>}</td><td>{lines.map(line=>line.description+" ("+line.category_name+")").join(" · ")||doc.description||"—"}<small>{lines.length} rincian</small></td><td>{money(amount)}</td><td>{money(paid)}{payments.length>0&&<small>{payments.map(p=>p.payment_method+" · "+dateLabel(p.payment_date)).join("; ")}</small>}{methods&&!payments.length&&<small>{methods}</small>}</td><td>{money(outstanding)}</td><td><span className={statusClass(status)}>{status==="Menunggu Pembayaran"?"Outstanding":status==="Dibayar"?"Paid":status}</span></td></tr>;
   })}</tbody></table></div>}
  </section>
  <section className={styles.panel}><h2>Closing Kasir per Project</h2><p className={styles.muted}>Closing lama saat ini hanya menghitung komponen biaya BA. Jika periode memiliki AP manual, closing ditahan sampai rumus closing AP disertakan agar nilai closing tidak kurang saji.</p>
   {[...monthGroups.values()].sort((a,b)=>b.month.localeCompare(a.month)||a.project.code.localeCompare(b.project.code)).map(group=>{
    const key=group.project.id+"|"+group.month,closing=closingByKey.get(key);
    const activeItems=group.items.filter(item=>item.status!=="Dibatalkan"&&expenseByItem.get(item.id)?.status!=="Dibatalkan");
    const allSettled=group.items.length>0&&group.items.every(item=>item.status==="Dibatalkan"||["Dibayar","Dibatalkan"].includes(expenseByItem.get(item.id)?.status??""));
    const paidLegacy=activeItems.reduce((sum,item)=>{const expense=expenseByItem.get(item.id);return sum+(expense?.status==="Dibayar"?Number(expense.paid_amount??expense.amount):Math.min(Number(expense?.paid_amount??0),Number(expense?.amount??item.final_amount)));},0);
    const outstandingLegacy=activeItems.reduce((sum,item)=>{const expense=expenseByItem.get(item.id),amount=Number(expense?.amount??item.final_amount);return sum+Math.max(0,amount-(expense?.status==="Dibayar"?Number(expense.paid_amount??expense.amount):Number(expense?.paid_amount??0)));},0);
    const paidAp=group.apDocs.reduce((sum,doc)=>sum+Math.min(Number(doc.amount),apPaid(doc.id)),0);
    const outstandingAp=group.apDocs.reduce((sum,doc)=>sum+Math.max(0,Number(doc.amount)-Math.min(Number(doc.amount),apPaid(doc.id))),0);
    const paidTotal=paidLegacy+paidAp,outstanding=outstandingLegacy+outstandingAp,apBlocksClosing=group.apDocs.length>0;
    return <article className={styles.closing} key={key}><div><span className={styles.code}>{group.project.code} · {monthLabel(group.month)}</span><h3>{group.project.name}</h3><p>{group.orders.length} BA · {group.items.length} komponen BA · {group.apDocs.length} AP manual · Paid {money(paidTotal)} · Outstanding {money(outstanding)}</p>
     {closing?<span className={styles.closed}>CLOSED · {dateTime(closing.closed_at)} · {closing.voucher_count} voucher</span>:apBlocksClosing?<span className={styles.outstanding}>Closing menunggu integrasi AP manual</span>:<span className={outstanding===0&&allSettled?styles.paid:styles.outstanding}>{allSettled?"Siap Closing":"Belum dapat Closing"}</span>}
    </div>{!closing&&canClose&&!apBlocksClosing&&<button className={styles.closeButton} disabled={!allSettled||busy===key} onClick={()=>close(group.project.id,group.month)}>{busy===key?"Memproses...":"Closing Project"}</button>}{closing&&<b>{money(Number(closing.total_paid_amount))}</b>}</article>;
   })}
   {!monthGroups.size&&<div className={styles.empty}>Tidak ada data biaya BA atau AP untuk dibuat closing.</div>}
  </section>
  {!viewerIsCashier&&<p className={styles.muted}>Mode Finance / Management: laporan dan riwayat closing dapat dilihat, tetapi closing hanya dilakukan oleh Kasir Project.</p>}
 </main>;
}
