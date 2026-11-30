"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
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
export type ReportSettlement = { id:string; sales_order_id:string; amount:number; payment_method:string; received_at:string };

const money=(value:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(value);
const monthOf=(date:string)=>date.slice(0,7);
const monthLabel=(value:string)=>new Intl.DateTimeFormat("id-ID",{month:"long",year:"numeric",timeZone:"Asia/Jakarta"}).format(new Date(value+"-01T00:00:00"));
const dateLabel=(value:string)=>new Intl.DateTimeFormat("id-ID",{dateStyle:"medium",timeZone:"Asia/Jakarta"}).format(new Date(value+"T00:00:00"));
const dateTime=(value:string)=>new Intl.DateTimeFormat("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"}).format(new Date(value));
const statusClass=(status:string)=>status==="Dibayar"?styles.paid:status==="Dibatalkan"?styles.cancelled:styles.outstanding;

export default function SalesExpenseReport({orders,items,expenses,apDocuments,apLines,apPayments,settlements,projects,closings,canClose,viewerIsCashier}:{orders:ReportBA[];items:ReportItem[];expenses:ReportExpense[];apDocuments:ReportApDocument[];apLines:ReportApLine[];apPayments:ReportApPayment[];settlements:ReportSettlement[];projects:ReportProject[];closings:ReportClosing[];canClose:boolean;viewerIsCashier:boolean}){
 const router=useRouter();
 const months=useMemo(()=>Array.from(new Set([...orders.map(order=>monthOf(order.ba_date)),...apDocuments.map(doc=>monthOf(doc.expense_date))])).sort(),[orders,apDocuments]);
 const [fromMonth,setFromMonth]=useState(months[months.length-1]??"");
 const [toMonth,setToMonth]=useState(months[months.length-1]??"");
 const [projectFilter,setProjectFilter]=useState("all");
 const [busy,setBusy]=useState("");
 const [message,setMessage]=useState("");
 const [error,setError]=useState("");
 const [breakdown,setBreakdown]=useState<"all"|"paid"|"outstanding"|"missing"|"">("");
 const expenseByItem=new Map(expenses.map(expense=>[expense.sales_order_expense_item_id,expense]));
 const itemsByOrder=new Map<string,ReportItem[]>();
 for(const item of items){const list=itemsByOrder.get(item.sales_order_id)??[];list.push(item);itemsByOrder.set(item.sales_order_id,list);}
 const apLinesByDoc=new Map<string,ReportApLine[]>();
 for(const line of apLines){const list=apLinesByDoc.get(line.expense_id)??[];list.push(line);apLinesByDoc.set(line.expense_id,list);}
 const apPaymentsByDoc=new Map<string,ReportApPayment[]>();
 for(const payment of apPayments){if(payment.status!=="Posted")continue;const list=apPaymentsByDoc.get(payment.expense_id)??[];list.push(payment);apPaymentsByDoc.set(payment.expense_id,list);}
 const apPaid=(doc:ReportApDocument)=>{const posted=(apPaymentsByDoc.get(doc.id)??[]).reduce((sum,payment)=>sum+Number(payment.amount),0);const headerPaid=doc.status==="Dibayar"?Number(doc.paid_amount??doc.amount):0;return Math.min(Number(doc.amount),Math.max(posted,headerPaid));};
 const settlementsByOrder=new Map<string,ReportSettlement[]>();for(const settlement of settlements){const list=settlementsByOrder.get(settlement.sales_order_id)??[];list.push(settlement);settlementsByOrder.set(settlement.sales_order_id,list);}
 const projectById=new Map(projects.map(project=>[project.id,project]));
 const closingByKey=new Map(closings.map(closing=>[closing.project_id+"|"+closing.period_month.slice(0,7),closing]));
 const filteredOrders=orders.filter(order=>(!fromMonth||monthOf(order.ba_date)>=fromMonth)&&(!toMonth||monthOf(order.ba_date)<=toMonth)&&(projectFilter==="all"||order.project_id===projectFilter));
 const filteredApDocuments=apDocuments.filter(doc=>filteredOrders.some(order=>order.id===doc.sales_order_id)&&(projectFilter==="all"||doc.project_id===projectFilter));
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
 const ordersWithCost=new Set<string>();
 for(const item of items){if(item.expense_type==="company_payable"&&item.status!=="Dibatalkan"&&expenseByItem.get(item.id)?.status!=="Dibatalkan")ordersWithCost.add(item.sales_order_id);}
 for(const doc of activeApDocuments){if(doc.sales_order_id)ordersWithCost.add(doc.sales_order_id);}
 const missingCostOrders=filteredOrders.filter(order=>!ordersWithCost.has(order.id));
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
   <button type="button" className={styles.metricButton} aria-pressed={breakdown==="all"} onClick={()=>setBreakdown(breakdown==="all"?"":"all")}><span>Total Biaya Penjualan</span><b>{money(totals.total)}</b><small>Biaya yang sudah diinput · View Details</small></button>
   <button type="button" className={styles.metricButton} aria-pressed={breakdown==="paid"} onClick={()=>setBreakdown(breakdown==="paid"?"":"paid")}><span>Sudah Dibayar</span><b>{money(totals.paid)}</b><small>Realisasi pembayaran biaya · View Details</small></button>
   <button type="button" className={styles.metricButton} aria-pressed={breakdown==="outstanding"} onClick={()=>setBreakdown(breakdown==="outstanding"?"":"outstanding")}><span>Outstanding Biaya</span><b>{money(totals.outstanding)}</b><small>Biaya belum lunas · View Details</small></button>
   <button type="button" className={styles.metricButton+" "+styles.reminderMetric} aria-pressed={breakdown==="missing"} onClick={()=>setBreakdown(breakdown==="missing"?"":"missing")}><span>Belum Dibuatkan Biaya</span><b>{missingCostOrders.length.toLocaleString("id-ID")} BA</b><small>BA final tanpa biaya tercatat · View Details</small></button>
  </section>
  {breakdown&&<section className={styles.panel}>
   <div className={styles.sectionHeading}><div><h2>{breakdown==="all"?"Rincian Total Biaya Penjualan":breakdown==="paid"?"Rincian Biaya Sudah Dibayar":breakdown==="outstanding"?"Rincian Outstanding Biaya":"BA Belum Dibuatkan Biaya"}</h2><p className={styles.muted}>{breakdown==="missing"?"BA sudah final tetapi belum memiliki biaya penjualan yang tercatat.": "Pilih BA untuk melihat rincian dan pembayaran."}</p></div><button type="button" className={styles.closeBreakdown} onClick={()=>setBreakdown("")}>Tutup</button></div>
   {breakdown==="missing"?<div className={styles.baList}>{missingCostOrders.length?missingCostOrders.map(order=><article className={styles.baCard} key={order.id}><div className={styles.baCardTrigger}><div className={styles.baIdentity}><div className={styles.baCodeRow}><span className={styles.baCode}>{order.code}</span><span className={styles.baNumber}>BA {order.ba_number||"—"}</span><span className={styles.baDate}>{dateLabel(order.ba_date)}</span></div><h3>{order.customer_name}</h3><p>{projectById.get(order.project_id)?.code??"Project"} · {projectById.get(order.project_id)?.name??""} · {Number(order.received_weight_kg).toLocaleString("id-ID")} kg</p><p>Nilai BA {money(Number(order.final_amount))}</p></div><Link className={styles.detailLink} href={"/dashboard/laporan-biaya-penjualan/"+order.id}>Buka BA / Buat Biaya →</Link></div></article>):<div className={styles.empty}>Semua BA pada filter ini sudah memiliki biaya penjualan tercatat.</div>}</div>:<div className={styles.baList}>{filteredOrders.filter(order=>{const linked=activeApDocuments.filter(doc=>doc.sales_order_id===order.id);const linkedItems=(itemsByOrder.get(order.id)??[]).filter(item=>item.expense_type==="company_payable"&&item.status!=="Dibatalkan"&&expenseByItem.get(item.id)?.status!=="Dibatalkan");if(breakdown==="all")return linked.length>0||linkedItems.length>0;const amount=linkedItems.reduce((sum,item)=>{const ex=expenseByItem.get(item.id);return sum+Number(ex?.amount??item.final_amount);},0)+linked.reduce((sum,doc)=>sum+Number(doc.amount),0);const paid=linkedItems.reduce((sum,item)=>{const ex=expenseByItem.get(item.id);return sum+(ex?.status==="Dibayar"?Number(ex.paid_amount??ex.amount):Math.min(Number(ex?.paid_amount??0),Number(ex?.amount??item.final_amount)));},0)+linked.reduce((sum,doc)=>sum+apPaid(doc),0);return breakdown==="paid"?paid>0:amount-paid>0;}).map(order=><article className={styles.baCard} key={order.id}><div className={styles.baCardTrigger}><div className={styles.baIdentity}><span className={styles.baCode}>{order.code} · BA {order.ba_number||"—"}</span><h3>{order.customer_name}</h3><p>{projectById.get(order.project_id)?.code??"Project"} · {dateLabel(order.ba_date)}</p></div><Link className={styles.detailLink} href={"/dashboard/laporan-biaya-penjualan/"+order.id}>View Details →</Link></div></article>)}</div>}
  </section>}
  <section className={styles.panel}>
   <div className={styles.sectionHeading}><div><h2>Biaya per Berita Acara</h2><p className={styles.muted}>{filteredOrders.length} BA · Pilih card untuk melihat rincian biaya dan pembayaran.</p></div><span className={styles.sectionCount}>{filteredOrders.length} BA</span></div>
   {!filteredOrders.length?<div className={styles.empty}>Tidak ada BA pada periode ini.</div>:<div className={styles.baList}>{filteredOrders.map(order=>{
    const project=projectById.get(order.project_id);
    const baItems=(itemsByOrder.get(order.id)??[]).filter(item=>item.expense_type==="company_payable");
    const activeItems=baItems.filter(item=>item.status!=="Dibatalkan"&&expenseByItem.get(item.id)?.status!=="Dibatalkan");
    const linkedAp=activeApDocuments.filter(doc=>doc.sales_order_id===order.id);
    const amountOf=(item:ReportItem)=>Number(expenseByItem.get(item.id)?.amount??item.final_amount);
    const paidOf=(item:ReportItem)=>{const expense=expenseByItem.get(item.id);return expense?.status==="Dibayar"?Number(expense.paid_amount??expense.amount):Math.min(amountOf(item),Number(expense?.paid_amount??0));};
    const legacyTotal=activeItems.reduce((sum,item)=>sum+amountOf(item),0);
    const legacyPaid=activeItems.reduce((sum,item)=>sum+paidOf(item),0);
    const apTotal=linkedAp.reduce((sum,doc)=>sum+Number(doc.amount),0);
    const apPaidTotal=linkedAp.reduce((sum,doc)=>sum+apPaid(doc),0);
    const total=legacyTotal+apTotal,paid=legacyPaid+apPaidTotal,outstanding=Math.max(0,total-paid);
    const baReceipts=settlementsByOrder.get(order.id)??[];const received=baReceipts.reduce((sum,row)=>sum+Number(row.amount),0);const baPaymentStatus=received>=Number(order.final_amount)&&Number(order.final_amount)>0?"Lunas":received>0?"Sebagian":"Belum Dibayar";const latestReceipt=baReceipts[0];
    return <article className={styles.baCard} key={order.id}>
     <div className={styles.baCardTrigger}>
      <div className={styles.baIdentity}>
       <div className={styles.baCodeRow}><span className={styles.baCode}>{order.code}</span><span className={styles.baNumber}>BA {order.ba_number||"—"}</span><span className={styles.baDate}>{dateLabel(order.ba_date)}</span></div>
       <h3>{order.customer_name}</h3>
       <p>{project?project.code+" · "+project.name:"Project"} <span>·</span> {Number(order.received_weight_kg).toLocaleString("id-ID")} kg <span>·</span> Nilai BA {money(Number(order.final_amount))}</p>
      </div>
      <div className={styles.baCardRight}><div className={styles.baAmount}><small>Total biaya</small><strong>{money(total)}</strong></div><Link className={styles.detailLink} href={"/dashboard/laporan-biaya-penjualan/"+order.id}>View Details <span aria-hidden="true">→</span></Link></div>
      <div className={styles.baQuickStats}>
       <span><small>Status BA</small><b>{baPaymentStatus}</b></span><span><small>Tanggal bayar</small><b>{baPaymentStatus==="Lunas"&&latestReceipt?dateTime(latestReceipt.received_at):"—"}</b></span><span><small>Paid biaya</small><b>{money(paid)}</b></span><span><small>Outstanding biaya</small><b>{money(outstanding)}</b></span>
      </div>
     </div>
    </article>;
   })}</div>}
  </section>
  {breakdown==="all"&&<section className={styles.panel}><h2>Closing Kasir per Project</h2><p className={styles.muted}>Closing lama saat ini hanya menghitung komponen biaya BA. Jika periode memiliki AP manual, closing ditahan sampai rumus closing AP disertakan agar nilai closing tidak kurang saji.</p>
   {[...monthGroups.values()].sort((a,b)=>b.month.localeCompare(a.month)||a.project.code.localeCompare(b.project.code)).map(group=>{
    const key=group.project.id+"|"+group.month,closing=closingByKey.get(key);
    const activeItems=group.items.filter(item=>item.status!=="Dibatalkan"&&expenseByItem.get(item.id)?.status!=="Dibatalkan");
    const allSettled=group.items.length>0&&group.items.every(item=>item.status==="Dibatalkan"||["Dibayar","Dibatalkan"].includes(expenseByItem.get(item.id)?.status??""));
    const paidLegacy=activeItems.reduce((sum,item)=>{const expense=expenseByItem.get(item.id);return sum+(expense?.status==="Dibayar"?Number(expense.paid_amount??expense.amount):Math.min(Number(expense?.paid_amount??0),Number(expense?.amount??item.final_amount)));},0);
    const outstandingLegacy=activeItems.reduce((sum,item)=>{const expense=expenseByItem.get(item.id),amount=Number(expense?.amount??item.final_amount);return sum+Math.max(0,amount-(expense?.status==="Dibayar"?Number(expense.paid_amount??expense.amount):Number(expense?.paid_amount??0)));},0);
    const paidAp=group.apDocs.reduce((sum,doc)=>sum+Math.min(Number(doc.amount),apPaid(doc)),0);
    const outstandingAp=group.apDocs.reduce((sum,doc)=>sum+Math.max(0,Number(doc.amount)-Math.min(Number(doc.amount),apPaid(doc))),0);
    const paidTotal=paidLegacy+paidAp,outstanding=outstandingLegacy+outstandingAp,apBlocksClosing=group.apDocs.length>0;
    return <article className={styles.closing} key={key}><div><span className={styles.code}>{group.project.code} · {monthLabel(group.month)}</span><h3>{group.project.name}</h3><p>{group.orders.length} BA · {group.items.length} komponen BA · {group.apDocs.length} AP manual · Paid {money(paidTotal)} · Outstanding {money(outstanding)}</p>
     {closing?<span className={styles.closed}>CLOSED · {dateTime(closing.closed_at)} · {closing.voucher_count} voucher</span>:apBlocksClosing?<span className={styles.outstanding}>Closing menunggu integrasi AP manual</span>:<span className={outstanding===0&&allSettled?styles.paid:styles.outstanding}>{allSettled?"Siap Closing":"Belum dapat Closing"}</span>}
    </div>{!closing&&canClose&&!apBlocksClosing&&<button className={styles.closeButton} disabled={!allSettled||busy===key} onClick={()=>close(group.project.id,group.month)}>{busy===key?"Memproses...":"Closing Project"}</button>}{closing&&<b>{money(Number(closing.total_paid_amount))}</b>}</article>;
   })}
   {!monthGroups.size&&<div className={styles.empty}>Tidak ada data biaya BA atau AP untuk dibuat closing.</div>}
  </section>}
  {!viewerIsCashier&&<p className={styles.muted}>Mode Finance / Management: laporan dan riwayat closing dapat dilihat, tetapi closing hanya dilakukan oleh Kasir Project.</p>}
 </main>;
}
