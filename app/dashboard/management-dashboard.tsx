"use client";

import { useState } from "react";
import Link from "next/link";
import styles from "./management-dashboard.module.css";

export type ManagementMetric = { title:string; value:string; subtitle:string; detail:string; href:string; tone:string; secondary:string; secondaryHref?:string; secondaryLinkLabel?:string };
export type GradeMargin = { grade:number; unit:string; margin:number; marginPct:number; revenue:number; count:number };
type ProjectOption = { id:string; code:string; name:string };

export default function ManagementDashboard({companyName,roleLabel,metrics,grades,period,periodLabel,selectedProject,projectLabel,projects,showGradeChart=true}:{companyName:string;roleLabel:string;metrics:ManagementMetric[];grades:GradeMargin[];period:string;periodLabel:string;selectedProject:string;projectLabel:string;projects:ProjectOption[];showGradeChart?:boolean}){
 const [active,setActive]=useState<ManagementMetric|null>(null);
 const [activeGrade,setActiveGrade]=useState<GradeMargin|null>(null);
 const money=(v:number)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(v);
 const maxMargin=Math.max(1,...grades.map(g=>Math.abs(g.margin)));
 const query=(href:string)=>{const params=new URLSearchParams({period,...(selectedProject!=="all"?{project:selectedProject}:{})});return href+(href.includes("?")?"&":"?")+params.toString();};
 return <main className={styles.page}>
  <header className={styles.header}>
   <div><p className={styles.eyebrow}>{companyName} · MANAGEMENT</p><h1>Dashboard {roleLabel}</h1><p>Ringkasan aktivitas sesuai Role dan area kerja Anda.</p></div>
   <form className={styles.filters} action="/dashboard" method="get">
    <label>Periode<select name="period" defaultValue={period}><option value="monthly">Bulanan</option><option value="quarterly">Kuartalan</option><option value="yearly">Tahunan</option></select></label>
    <label>Project<select name="project" defaultValue={selectedProject}><option value="all">Semua Project</option>{projects.map(p=><option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
    <button type="submit" className={styles.apply}>Terapkan</button>
   </form>
  </header>
  <div className={styles.filterContext}>Periode: <b>{periodLabel}</b><span>·</span> Area: <b>{projectLabel}</b></div>
  <section className={styles.grid} aria-label="Ringkasan Management">
   {metrics.map((metric,index)=><button key={metric.title} type="button" className={`${styles.widget} ${styles[metric.tone]}`} onClick={()=>setActive(metric)} style={{animationDelay:`${index*45}ms`}}>
    <span className={styles.widgetTop}><span className={styles.icon} aria-hidden="true">{["◈","▦","⌁","↗","▤","⇄"][index]}</span><span className={styles.arrow}>↗</span></span>
    <span className={styles.widgetTitle}>{metric.title}</span><strong className={styles.value}>{metric.value}</strong>
    <span className={styles.subtitle}>{metric.subtitle}</span><span className={styles.hint}>Buka detail <span aria-hidden="true">→</span></span>
   </button>)}
  </section>
  {showGradeChart&&<section className={styles.chartCard}>
   <div className={styles.chartHeading}><div><p className={styles.eyebrow}>ANALISIS PRODUK</p><h2>Margin per Grade Produk</h2><p>Perbandingan margin nominal dan persentase per grade pada periode terpilih.</p></div></div>
   {!grades.length?<div className={styles.chartEmpty}><span aria-hidden="true">▥</span><strong>Belum ada data BA selesai pada periode ini</strong><small>Pilih periode atau project lain untuk melihat analisis margin.</small></div>:<div className={styles.gradeChart}>
    {grades.map(g=><button type="button" className={styles.gradeRow+" "+styles.gradeButton} key={g.grade+"-"+g.unit} onClick={()=>setActiveGrade(g)}>
     <div className={styles.gradeLabel}><b>{g.grade.toLocaleString("id-ID")} {g.unit}</b><small>{g.count} BA · Penjualan {money(g.revenue)}</small></div>
     <div className={styles.barTrack}><div className={styles.barFill} style={{width:`${Math.max(2,Math.abs(g.margin)/maxMargin*100)}%`}}/></div>
     <div className={styles.gradeValue}><b>{g.marginPct.toFixed(1)}%</b><small>{money(g.margin)}</small></div>
    </button>)}
   </div>}
  </section>}
  {active&&<div className={styles.overlay} role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setActive(null);}}>
   <section className={styles.detail} role="dialog" aria-modal="true" aria-labelledby="detail-title">
    <button type="button" className={styles.close} onClick={()=>setActive(null)} aria-label="Tutup detail">×</button>
    <p className={styles.eyebrow}>RINGKASAN MANAGEMENT · {periodLabel}</p><h2 id="detail-title">{active.title}</h2>
    <strong className={styles.detailValue}>{active.value}</strong><p>{active.detail}</p>
    {active.secondary&&<div className={styles.detailNotice}>{active.secondary}</div>}
    <div className={styles.detailLinks}><Link href={query(active.href)} className={styles.openLink}>{active.title==="Hutang Piutang"?"Buka hutang supplier":"Buka halaman detail"} <span aria-hidden="true">→</span></Link>{active.secondaryHref&&<Link href={query(active.secondaryHref)} className={styles.openLink+" "+styles.secondaryLink}>{active.secondaryLinkLabel??"Buka rincian"} <span aria-hidden="true">→</span></Link>}</div>
   </section>
  </div>}
  {activeGrade&&<div className={styles.overlay} role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setActiveGrade(null);}}>
   <section className={styles.detail} role="dialog" aria-modal="true" aria-labelledby="grade-detail-title">
    <button type="button" className={styles.close} onClick={()=>setActiveGrade(null)} aria-label="Tutup detail grade">×</button>
    <p className={styles.eyebrow}>DETAIL GRADE PRODUK</p><h2 id="grade-detail-title">Grade {activeGrade.grade.toLocaleString("id-ID")} {activeGrade.unit}</h2>
    <strong className={styles.detailValue}>{money(activeGrade.margin)}</strong>
    <p>Margin {activeGrade.marginPct.toFixed(2)}% dari penjualan {money(activeGrade.revenue)} pada {activeGrade.count} BA di periode {periodLabel}.</p>
    <div className={styles.detailNotice}>Rincian BA dan komponen biaya dapat ditelusuri pada laporan BA dan biaya berdasarkan periode dan project yang sama.</div>
    <Link href={query("/dashboard/laporan-biaya-penjualan")} className={styles.openLink}>Buka laporan BA dan biaya <span aria-hidden="true">→</span></Link>
   </section>
  </div>}
 </main>;
}
