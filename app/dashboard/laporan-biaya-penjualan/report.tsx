"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { closeSalesExpensePeriod } from "./actions";
import styles from "./report.module.css";

export type ReportBA = { id:string; code:string; customer_id:string; customer_name:string; project_id:string; ba_number:string; ba_date:string; received_weight_kg:number; final_grade_value:number|string|null; final_amount:number };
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
 const latestMonth=months[months.length-1]??new Date().toISOString().slice(0,7);
 const [periodType,setPeriodType]=useState<"monthly"|"quarterly"|"yearly">("monthly");
 const [selectedMonth,setSelectedMonth]=useState(latestMonth);
 const [selectedQuarter,setSelectedQuarter]=useState(String(Math.floor((Number(latestMonth.slice(5,7))-1)/3)+1));
 const [selectedYear,setSelectedYear]=useState(latestMonth.slice(0,4));
 const [projectFilter,setProjectFilter]=useState("all");
 const fromMonth=periodType==="monthly"?selectedMonth:periodType==="quarterly"?selectedYear+"-"+String((Number(selectedQuarter)-1)*3+1).padStart(2,"0"):selectedYear+"-01";
 const toMonth=periodType==="monthly"?selectedMonth:periodType==="quarterly"?selectedYear+"-"+String(Number(selectedQuarter)*3).padStart(2,"0"):selectedYear+"-12";
 const availableYears=Array.from(new Set(months.map(value=>value.slice(0,4)))).sort();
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
 const revenueTotal=filteredOrders.reduce((sum,order)=>sum+Number(order.final_amount??0),0);
 const orderCost=(orderId:string)=>{
  const baCost=(itemsByOrder.get(orderId)??[]).filter(item=>item.expense_type==="company_payable"&&item.status!=="Dibatalkan"&&expenseByItem.get(item.id)?.status!=="Dibatalkan").reduce((sum,item)=>sum+Number(expenseByItem.get(item.id)?.amount??item.final_amount),0);
  const apCost=activeApDocuments.filter(doc=>doc.sales_order_id===orderId).reduce((sum,doc)=>sum+Number(doc.amount),0);
  return baCost+apCost;
 };
 const gradeMap=new Map<string,{grade:string;count:number;weight:number;revenue:number;cost:number;margin:number}>();
 for(const order of filteredOrders){
  const grade=order.final_grade_value===null||order.final_grade_value===undefined||String(order.final_grade_value).trim()===""?"Tidak diisi":String(order.final_grade_value);
  const row=gradeMap.get(grade)??{grade,count:0,weight:0,revenue:0,cost:0,margin:0};
  row.count++;row.weight+=Number(order.received_weight_kg??0);row.revenue+=Number(order.final_amount??0);row.cost+=orderCost(order.id);row.margin=row.revenue-row.cost;gradeMap.set(grade,row);
 }
 const gradeRows=[...gradeMap.values()].sort((a,b)=>a.grade.localeCompare(b.grade,"id",{numeric:true}));
 const periodTitle=periodType==="monthly"?monthLabel(selectedMonth):periodType==="quarterly"?"Q"+selectedQuarter+" "+selectedYear:selectedYear;
 const detailRows=filteredOrders.map(order=>({order,grade:order.final_grade_value===null||order.final_grade_value===undefined||String(order.final_grade_value).trim()===""?"Tidak diisi":String(order.final_grade_value),cost:orderCost(order.id)}));
 const costDetailRows=filteredOrders.flatMap(order=>{
  const baCosts=(itemsByOrder.get(order.id)??[]).filter(item=>item.expense_type==="company_payable"&&item.status!=="Dibatalkan"&&expenseByItem.get(item.id)?.status!=="Dibatalkan").map(item=>({ba:order.code,source:expenseByItem.get(item.id)?.code??"Komponen BA",category:item.master_name_snapshot,description:item.recipient_name_snapshot??item.master_name_snapshot,amount:Number(expenseByItem.get(item.id)?.amount??item.final_amount)}));
  const apCosts=activeApDocuments.filter(doc=>doc.sales_order_id===order.id).flatMap(doc=>{
   const lines=apLinesByDoc.get(doc.id)??[];
   return lines.length?lines.map(line=>({ba:order.code,source:doc.code,category:line.category_name,description:line.description,amount:Number(line.amount)})):[{ba:order.code,source:doc.code,category:"AP Manual",description:doc.description,amount:Number(doc.amount)}];
  });
  return [...baCosts,...apCosts];
 });
 const xmlEscape=(value:unknown)=>String(value??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");
 function exportExcel(){
  const rows:unknown[][]=[["PRODUCT VALUE PROFITABILITY ANALYSIS"],["Periode",periodTitle],["Project",projectFilter==="all"?"Semua Project":projectById.get(projectFilter)?.name??""],[],["RINGKASAN PER KADAR"],["Kadar / Value","Jumlah BA","Volume (kg)","Pendapatan","Total Biaya","Margin","Margin %"],...gradeRows.map(row=>[row.grade,row.count,row.weight,row.revenue,row.cost,row.margin,row.revenue?row.margin/row.revenue*100:0]),[],["DETAIL TRANSAKSI BA"],["Kode BA","Nomor BA","Tanggal BA","Project","Pelanggan","Kadar / Value","Volume (kg)","Pendapatan","Total Biaya","Margin","Margin %"],...detailRows.map(({order,grade,cost})=>[order.code,order.ba_number,dateLabel(order.ba_date),projectById.get(order.project_id)?.name??"",order.customer_name,grade,Number(order.received_weight_kg),Number(order.final_amount),cost,Number(order.final_amount)-cost,Number(order.final_amount)?(Number(order.final_amount)-cost)/Number(order.final_amount)*100:0]),[],["RINCIAN KOMPONEN BIAYA"],["Kode BA","Sumber Voucher/Komponen","Kategori","Keterangan","Nilai Biaya"],...costDetailRows.map(row=>[row.ba,row.source,row.category,row.description,row.amount])];
  const table=rows.map(row=>"<Row>"+row.map(value=>'<Cell><Data ss:Type="'+(typeof value==="number"?"Number":"String")+'">'+xmlEscape(value)+"</Data></Cell>").join("")+"</Row>").join("");
  const workbook='<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Profitabilitas"><Table>'+table+"</Table></Worksheet></Workbook>";
  const blob=new Blob([workbook],{type:"application/vnd.ms-excel;charset=utf-8"});const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download="profitabilitas-kadar-"+periodTitle.replace(/[^a-z0-9]+/gi,"-")+".xls";link.click();URL.revokeObjectURL(url);
 }
 function exportPdf(){
  const popup=window.open("","_blank");if(!popup){setError("Popup diblokir browser. Izinkan popup untuk mengunduh PDF.");return;}
  const gradeHtml=gradeRows.map(row=>"<tr><td>"+xmlEscape(row.grade)+"</td><td>"+row.count+"</td><td>"+row.weight.toLocaleString("id-ID")+"</td><td>"+money(row.revenue)+"</td><td>"+money(row.cost)+"</td><td>"+money(row.margin)+"</td><td>"+(row.revenue?(row.margin/row.revenue*100).toFixed(2)+"%":"—")+"</td></tr>").join("");
  const detailHtml=detailRows.map(({order,grade,cost})=>"<tr><td>"+xmlEscape(order.code)+"</td><td>"+xmlEscape(order.ba_number)+"</td><td>"+dateLabel(order.ba_date)+"</td><td>"+xmlEscape(grade)+"</td><td>"+Number(order.received_weight_kg).toLocaleString("id-ID")+"</td><td>"+money(Number(order.final_amount))+"</td><td>"+money(cost)+"</td><td>"+money(Number(order.final_amount)-cost)+"</td></tr>").join("");
  const costHtml=costDetailRows.map(row=>"<tr><td>"+xmlEscape(row.ba)+"</td><td>"+xmlEscape(row.source)+"</td><td>"+xmlEscape(row.category)+"</td><td>"+xmlEscape(row.description)+"</td><td>"+money(row.amount)+"</td></tr>").join("");
  const html='<!doctype html><html><head><title>Profitabilitas Kadar - '+xmlEscape(periodTitle)+'</title><style>body{font:12px Arial,sans-serif;color:#172b4d;padding:28px}h1{font-size:20px}h2{font-size:15px;margin-top:28px}p{color:#53647b}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #d8e0eb;padding:7px;text-align:left;font-size:10px}th{background:#f0f4f9}.summary{display:flex;gap:28px;margin:18px 0}.summary b{display:block;font-size:15px;margin-top:4px}@media print{body{padding:0}thead{display:table-header-group}}</style></head><body><h1>Product Value Profitability Analysis</h1><p>Periode: '+xmlEscape(periodTitle)+' · Project: '+xmlEscape(projectFilter==="all"?"Semua Project":projectById.get(projectFilter)?.name??"")+'</p><div class="summary"><div>Total Pendapatan<b>'+money(revenueTotal)+'</b></div><div>Total Biaya<b>'+money(totals.total)+'</b></div><div>Total Margin<b>'+money(revenueTotal-totals.total)+'</b></div></div><h2>Ringkasan per Kadar</h2><table><thead><tr><th>Kadar</th><th>BA</th><th>Volume kg</th><th>Pendapatan</th><th>Biaya</th><th>Margin</th><th>Margin %</th></tr></thead><tbody>'+gradeHtml+'</tbody></table><h2>Detail Transaksi BA</h2><table><thead><tr><th>Kode BA</th><th>Nomor BA</th><th>Tanggal</th><th>Kadar</th><th>Volume kg</th><th>Pendapatan</th><th>Biaya</th><th>Margin</th></tr></thead><tbody>'+detailHtml+'</tbody></table><h2>Rincian Komponen Biaya</h2><table><thead><tr><th>Kode BA</th><th>Sumber Voucher/Komponen</th><th>Kategori</th><th>Keterangan</th><th>Nilai Biaya</th></tr></thead><tbody>'+costHtml+'</tbody></table><script>window.onload=function(){window.print()}</script></body></html>';
  popup.document.write(html);popup.document.close();
 }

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
  <header className={styles.header}><div><p className={styles.eyebrow}>MANAGEMENT · PRODUCT PROFITABILITY</p><h1>Profitabilitas Kadar Produk</h1><p>Analisis pendapatan, biaya, dan margin per kadar produk. BA menjadi referensi transaksi dan penelusuran biaya.</p></div></header>
  {message&&<p className={styles.success}>{message}</p>}{error&&<p className={styles.error}>{error}</p>}
  <section className={styles.filters}>
   <label>Jenis periode<select value={periodType} onChange={event=>setPeriodType(event.target.value as "monthly"|"quarterly"|"yearly")}><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="yearly">Yearly</option></select></label>
   {periodType==="monthly"?<label>Bulan transaksi<select value={selectedMonth} onChange={event=>setSelectedMonth(event.target.value)}>{months.map(month=><option key={month} value={month}>{monthLabel(month)}</option>)}</select></label>:<label>Tahun<select value={selectedYear} onChange={event=>setSelectedYear(event.target.value)}>{availableYears.map(year=><option key={year} value={year}>{year}</option>)}</select></label>}
   {periodType==="quarterly"&&<label>Kuartal<select value={selectedQuarter} onChange={event=>setSelectedQuarter(event.target.value)}><option value="1">Q1 · Jan–Mar</option><option value="2">Q2 · Apr–Jun</option><option value="3">Q3 · Jul–Sep</option><option value="4">Q4 · Okt–Des</option></select></label>}
   <label>Project<select value={projectFilter} onChange={event=>setProjectFilter(event.target.value)}><option value="all">Semua Project</option>{projects.map(project=><option key={project.id} value={project.id}>{project.code} · {project.name}</option>)}</select></label>
  </section>
  <section className={styles.metrics}>
   <article><span>Total pendapatan</span><b>{money(revenueTotal)}</b></article>
   <article><span>Total biaya BA + AP</span><b>{money(totals.total)}</b></article>
   <article><span>Total margin</span><b>{money(revenueTotal-totals.total)}</b></article>
   <article><span>Margin periode</span><b>{revenueTotal>0?((revenueTotal-totals.total)/revenueTotal*100).toFixed(2).replace(".",",")+"%":"—"}</b></article>
   <article><span>Biaya sudah dibayar</span><b>{money(totals.paid)}</b></article>
   <article><span>Biaya outstanding</span><b>{money(totals.outstanding)}</b></article>
  </section>
  <section className={styles.panel}>
   <div className={styles.exportBar}><div><h2>Profitabilitas per Kadar Produk</h2><p className={styles.muted}>Kadar menjadi kelompok analisis utama. BA menjadi referensi transaksi.</p></div><div className={styles.exportButtons}><button type="button" onClick={exportExcel}>Export Excel</button><button type="button" onClick={exportPdf}>Export PDF</button></div></div>
   <div className={styles.tableWrap}><table><thead><tr><th>Kadar / Value</th><th>Jumlah BA</th><th>Volume (kg)</th><th>Pendapatan</th><th>Total Biaya</th><th>Margin</th><th>Margin %</th></tr></thead><tbody>{gradeRows.map(row=><tr key={row.grade}><td><b>{row.grade}</b></td><td>{row.count}</td><td>{row.weight.toLocaleString("id-ID")}</td><td>{money(row.revenue)}</td><td>{money(row.cost)}</td><td><b>{money(row.margin)}</b></td><td>{row.revenue>0?(row.margin/row.revenue*100).toFixed(2).replace(".",",")+"%":"—"}</td></tr>)}{!gradeRows.length&&<tr><td colSpan={7}>Tidak ada transaksi pada periode ini.</td></tr>}</tbody></table></div>
  </section>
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
  <section className={styles.panel}><h2>Closing Kasir per Project</h2><p className={styles.muted}>Closing lama saat ini hanya menghitung komponen biaya BA. Jika periode memiliki AP manual, closing ditahan sampai rumus closing AP disertakan agar nilai closing tidak kurang saji.</p>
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
  </section>
  {!viewerIsCashier&&<p className={styles.muted}>Mode Finance / Management: laporan dan riwayat closing dapat dilihat, tetapi closing hanya dilakukan oleh Kasir Project.</p>}
 </main>;
}
