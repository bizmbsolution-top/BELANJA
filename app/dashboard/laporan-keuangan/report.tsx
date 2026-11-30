"use client";
import { useMemo, useState } from "react";
import styles from "./report.module.css";
export type FinancialOrder = { id:string; code:string; customer_id:string; customer_name:string; project_id:string; status:string; dispatched_weight_kg:number|null; received_weight_kg:number|null; final_amount:number|null; dispatched_purchase_cost:number|null; ba_number:string|null; ba_date:string };
export type FinancialProject = { id:string; code:string; name:string };
export type FinancialExpenseItem = { id:string; sales_order_id:string; master_code_snapshot:string; master_name_snapshot:string; expense_type:string; final_amount:number; recipient_name_snapshot:string|null };
export type FinancialVoucher = { id:string; code:string; status:string; amount:number; paid_amount:number|null; sales_order_expense_item_id:string };
export type FinancialSettlement = { id:string; sales_order_id:string; gross_amount:number|null; total_deductions:number|null; amount:number; payment_method:string; received_at:string };
export type FinancialDeduction = { settlement_id:string; component_code:string|null; component_name:string; deduction_amount:number };
export type FinancialApDocument = { id:string; code:string; expense_date:string; project_id:string; sales_order_id:string|null; recipient_name:string|null; description:string|null; amount:number; status:string; paid_amount:number|null; paid_at:string|null; paid_method:string|null };
const money=(n:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(n);
const percent=(n:number)=>new Intl.NumberFormat("id-ID",{minimumFractionDigits:1,maximumFractionDigits:2}).format(n)+"%";
const month=(d:string)=>d.slice(0,7);
const monthName=(m:string)=>new Intl.DateTimeFormat("id-ID",{month:"long",year:"numeric",timeZone:"Asia/Jakarta"}).format(new Date(m+"-01T00:00:00"));
export default function FinancialReport({orders,projects,expenseItems,apDocuments,vouchers,settlements,deductions}:{orders:FinancialOrder[];projects:FinancialProject[];expenseItems:FinancialExpenseItem[];apDocuments:FinancialApDocument[];vouchers:FinancialVoucher[];settlements:FinancialSettlement[];deductions:FinancialDeduction[]}){
 const months=useMemo(()=>Array.from(new Set([...orders.map(o=>month(o.ba_date)),...apDocuments.map(d=>month(d.expense_date))])).sort(),[orders,apDocuments]);
 const [from,setFrom]=useState(months[0]??""); const [to,setTo]=useState(months[months.length-1]??""); const [project,setProject]=useState("all");
 const projectMap=new Map(projects.map(p=>[p.id,p])); const apByOrder=new Map<string,FinancialApDocument[]>(); apDocuments.filter(d=>d.sales_order_id&&d.status!=="Dibatalkan").forEach(d=>apByOrder.set(d.sales_order_id!,[...(apByOrder.get(d.sales_order_id!)??[]),d])); const voucherMap=new Map(vouchers.map(v=>[v.sales_order_expense_item_id,v])); const settlementMap=new Map(settlements.map(s=>[s.sales_order_id,s]));
 const deductionMap=new Map<string,FinancialDeduction[]>(); deductions.forEach(d=>{const list=deductionMap.get(d.settlement_id)??[];list.push(d);deductionMap.set(d.settlement_id,list);});
 const rows=orders.filter(o=>(!from||month(o.ba_date)>=from)&&(!to||month(o.ba_date)<=to)&&(project==="all"||o.project_id===project)).map(o=>{
  const gross=Number(o.final_amount??0),cost=Number(o.dispatched_purchase_cost??0);
  const costs=expenseItems.filter(i=>i.sales_order_id===o.id&&i.expense_type==="company_payable");
  const active=costs.filter(i=>voucherMap.get(i.id)?.status!=="Dibatalkan");
  const linkedAp=apByOrder.get(o.id)??[];
  const apCost=linkedAp.reduce((s,d)=>s+Number(d.amount),0);
  const salesExpense=active.reduce((s,i)=>s+Number(i.final_amount),0)+apCost;
  const settlement=settlementMap.get(o.id); const detail=settlement?deductionMap.get(settlement.id)??[]:[];
  const scf=detail.filter(d=>(d.component_code??"").toUpperCase().includes("SCF")||d.component_name.toUpperCase().includes("SCF")).reduce((s,d)=>s+Number(d.deduction_amount),0);
  const pph=detail.filter(d=>(d.component_code??"").toUpperCase().includes("PPH")||d.component_name.toUpperCase().includes("PPH")).reduce((s,d)=>s+Number(d.deduction_amount),0);
  const other=detail.filter(d=>!((d.component_code??"").toUpperCase().includes("SCF")||d.component_name.toUpperCase().includes("SCF")||(d.component_code??"").toUpperCase().includes("PPH")||d.component_name.toUpperCase().includes("PPH"))).reduce((s,d)=>s+Number(d.deduction_amount),0);
  const totalInvoiceDeductions=scf+pph+other;
  const paid=active.reduce((s,i)=>{const v=voucherMap.get(i.id);return s+(v?.status==="Dibayar"?Number(v.paid_amount??v.amount):Math.min(Number(i.final_amount),Number(v?.paid_amount??0)));},0)+linkedAp.reduce((s,d)=>s+Math.min(Number(d.amount),Number(d.paid_amount??(d.status==="Dibayar"?d.amount:0))),0);
  const outstanding=active.reduce((s,i)=>{const v=voucherMap.get(i.id);return s+Math.max(0,Number(i.final_amount)-(v?.status==="Dibayar"?Number(v.paid_amount??v.amount):Number(v?.paid_amount??0)));},0)+linkedAp.reduce((s,d)=>s+Math.max(0,Number(d.amount)-Math.min(Number(d.amount),Number(d.paid_amount??(d.status==="Dibayar"?d.amount:0)))),0);
  const grossProfit=gross-cost;
  const ebitda=grossProfit-salesExpense-scf;
  const finalRemaining=grossProfit-salesExpense-totalInvoiceDeductions;
  return {order:o,gross,cost,grossProfit,grossMargin:gross>0?(grossProfit/gross)*100:null,salesExpense,scf,pph,other,totalInvoiceDeductions,ebitda,finalRemaining,finalMargin:gross>0?(finalRemaining/gross)*100:null,settlement,netReceived:settlement?Number(settlement.amount):0,paid,outstanding};
 });
 const generalAp=apDocuments.filter(d=>!d.sales_order_id&&d.status!=="Dibatalkan"&&(!from||month(d.expense_date)>=from)&&(!to||month(d.expense_date)<=to)&&(project==="all"||d.project_id===project));
 const generalApTotal=generalAp.reduce((s,d)=>s+Number(d.amount),0);
 const total=rows.reduce((a,r)=>({sales:a.sales+r.gross,cost:a.cost+r.cost,gp:a.gp+r.grossProfit,expense:a.expense+r.salesExpense,scf:a.scf+r.scf,pph:a.pph+r.pph,other:a.other+r.other,ebitda:a.ebitda+r.ebitda,finalRemaining:a.finalRemaining+r.finalRemaining,net:a.net+r.netReceived}),{sales:0,cost:0,gp:0,expense:0,scf:0,pph:0,other:0,ebitda:0,finalRemaining:0,net:0});
 const totalMargin=total.sales>0?(total.gp/total.sales)*100:null;
 const finalMargin=total.sales>0?(total.finalRemaining/total.sales)*100:null;
 return <main className={styles.page}>
  <header className={styles.header}><div><p className={styles.eyebrow}>SENTRALOGIS · LAPORAN MANAJEMEN</p><h1>Laporan Keuangan</h1><p>Ringkasan hasil penjualan per Berita Acara, biaya, penerimaan, dan estimasi margin akhir.</p></div></header>
  <section className={styles.filters}>
   <label>Bulan dari<select value={from} onChange={e=>setFrom(e.target.value)}><option value="">Semua</option>{months.map(m=><option key={m} value={m}>{monthName(m)}</option>)}</select></label>
   <label>Sampai bulan<select value={to} onChange={e=>setTo(e.target.value)}><option value="">Semua</option>{months.map(m=><option key={m} value={m}>{monthName(m)}</option>)}</select></label>
   <label>Project<select value={project} onChange={e=>setProject(e.target.value)}><option value="all">Semua Project</option>{projects.map(p=><option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
  </section>
  <section className={styles.metrics}>
   <article><span>Penjualan Bruto</span><b>{money(total.sales)}</b></article><article><span>Harga Pokok Lot</span><b>{money(total.cost)}</b></article><article><span>Gross Profit</span><b>{money(total.gp)}</b></article><article><span>Biaya BA Terhubung</span><b>{money(total.expense)}</b></article><article><span>Biaya Umum AP (tanpa BA)</span><b>{money(generalApTotal)}</b></article><article><span>Total Potongan Invoice</span><b>{money(total.scf+total.pph+total.other)}</b></article><article className={total.finalRemaining>=0?styles.positive:styles.negative}><span>Sisa Margin Akhir*</span><b>{money(total.finalRemaining)}</b></article>
  </section>
  <section className={styles.secondary}><article><span>Gross Margin</span><b>{totalMargin===null?"—":percent(totalMargin)}</b></article><article className={total.finalRemaining>=0?styles.positive:styles.negative}><span>Margin Akhir*</span><b>{finalMargin===null?"—":percent(finalMargin)}</b></article><article><span>Penerimaan Bersih dari Pembeli</span><b>{money(total.net)}</b></article><article><span>PPh Dipotong Pembeli (termasuk di sisa margin)</span><b>{money(total.pph)}</b></article></section>
  <section className={styles.note}><b>Dasar pembacaan laporan</b><p>Gross Profit = nilai BA final dikurangi biaya pembelian Lot. Sisa Margin Akhir* = Gross Profit dikurangi seluruh biaya penjualan perusahaan dan seluruh potongan invoice yang tercatat (SCF, PPh, serta potongan lainnya). Margin Akhir* = Sisa Margin Akhir dibagi Penjualan Bruto. PPh tetap ditampilkan terpisah untuk klasifikasi, tetapi ikut mengurangi sisa margin sesuai permintaan.</p><p>Potongan invoice baru masuk kalkulasi setelah settlement BA dicatat dan rincian potongannya diinput. BA yang belum memiliki settlement dihitung sementara tanpa potongan invoice. Biaya penjualan per BA mencakup komponen BA lama dan AP v2 yang secara eksplisit memilih BA tersebut. AP tanpa BA ditampilkan terpisah sebagai biaya umum dan tidak mengurangi margin BA. Angka ini belum memasukkan biaya operasional umum, gaji, administrasi, dan biaya lain yang belum dicatat.</p></section>
  {generalAp.length>0&&<section className={styles.panel}><div className={styles.panelHead}><div><h2>Biaya Umum Perusahaan</h2><p>AP yang dibuat tanpa memilih BA. Tidak dibebankan ke margin BA mana pun.</p></div></div><div className={styles.tableWrap}><table><thead><tr><th>Tanggal</th><th>AP</th><th>Penerima</th><th>Keterangan</th><th>Project</th><th>Nominal</th><th>Status</th></tr></thead><tbody>{generalAp.map(d=><tr key={d.id}><td>{d.expense_date}</td><td><b>{d.code}</b></td><td>{d.recipient_name??"—"}</td><td>{d.description??"—"}</td><td>{projectMap.get(d.project_id)?.code??"—"}</td><td>{money(Number(d.amount))}</td><td>{d.status}</td></tr>)}</tbody></table></div></section>}
  <section className={styles.panel}><div className={styles.panelHead}><div><h2>Rincian Hasil per Berita Acara</h2><p>{rows.length} BA ditampilkan · periode mengikuti tanggal BA</p></div></div>
   {!rows.length?<div className={styles.empty}>Belum ada BA pada filter ini.</div>:<div className={styles.tableWrap}><table><thead><tr><th>BA / Pembeli</th><th>Project</th><th>Penjualan</th><th>Harga Pokok Lot</th><th>Gross Profit</th><th>Gross Margin</th><th>Biaya Penjualan</th><th>SCF</th><th>PPh</th><th>Potongan Lain</th><th>Sisa Margin Akhir</th><th>Margin Akhir</th><th>Penerimaan Bersih</th></tr></thead><tbody>{rows.map(r=><tr key={r.order.id}><td><b>{r.order.code}</b><small>BA {r.order.ba_number||"—"} · {r.order.ba_date}</small><small>{r.order.customer_name}</small></td><td>{projectMap.get(r.order.project_id)?.code??"—"}<small>{projectMap.get(r.order.project_id)?.name??""}</small></td><td>{money(r.gross)}</td><td>{money(r.cost)}</td><td className={r.grossProfit>=0?styles.good:styles.bad}>{money(r.grossProfit)}</td><td className={r.grossMargin!==null&&r.grossMargin>=0?styles.good:styles.bad}>{r.grossMargin===null?"—":percent(r.grossMargin)}</td><td>{money(r.salesExpense)}<small>Paid {money(r.paid)}</small><small>Outstanding {money(r.outstanding)}</small></td><td>{money(r.scf)}</td><td>{money(r.pph)}</td><td>{money(r.other)}</td><td className={r.finalRemaining>=0?styles.good:styles.bad}>{money(r.finalRemaining)}</td><td className={r.finalMargin!==null&&r.finalMargin>=0?styles.good:styles.bad}>{r.finalMargin===null?"—":percent(r.finalMargin)}</td><td>{r.settlement?money(r.netReceived):"Belum diterima"}</td></tr>)}</tbody></table></div>}
  </section><p className={styles.foot}>*Sisa Margin Akhir dan Margin Akhir merupakan estimasi berdasarkan data biaya dan potongan yang telah dicatat. Potongan invoice belum tersedia sebelum settlement direkam.</p>
 </main>;
}
