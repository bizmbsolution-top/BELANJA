import {requireAnyRole} from "@/lib/auth/authorization";
import {createAdminClient} from "@/lib/supabase/admin";
import ReceiptManager from "./manager";
import styles from "./receipt.module.css";
export const dynamic="force-dynamic";
export const revalidate=0;
export default async function SalesSettlementPage(){
 const actor=await requireAnyRole(["Finance"]);const db=createAdminClient();
 const [{data:orders,error:ordersError},{data:receipts,error:receiptsError},{data:customers,error:customersError},{data:projects,error:projectsError}]=await Promise.all([
  db.from("sales_orders").select("id,code,customer_id,project_id,final_amount,pph_amount,tax_additions_amount,tax_deductions_amount,initial_ar_amount,due_date,payment_terms_days,received_weight_kg,final_grade_value,final_grade_unit,ba_number,ba_date").eq("tenant_id",actor.tenantId).eq("status","Selesai").not("ba_number","is",null).order("ba_date",{ascending:false}).limit(500),
  db.from("sales_order_receipts").select("id,sales_order_id,amount,received_at,payment_method,payment_reference,notes,evidence_file_name,evidence_storage_path").eq("tenant_id",actor.tenantId).order("received_at",{ascending:false}).limit(2000),
  db.from("customers").select("id,name").eq("tenant_id",actor.tenantId),
  db.from("projects").select("id,code,name").eq("tenant_id",actor.tenantId)
 ]);
 if(ordersError||receiptsError){
  // Keep the real cause in Preview server logs; never mislabel every query error as a missing migration.
  console.error("[AR] Failed to load receivables page data",{
   tenantId:actor.tenantId,
   ordersError:ordersError?{code:ordersError.code,message:ordersError.message}:null,
   receiptsError:receiptsError?{code:receiptsError.code,message:receiptsError.message}:null
  });
  return <main style={{maxWidth:920,margin:"0 auto",padding:"28px 18px",color:"var(--ink,#172b4d)"}}>
   <p style={{fontSize:11,fontWeight:800,color:"#155eef",letterSpacing:".12em"}}>FINANCE · ACCOUNTS RECEIVABLE</p>
   <h1 style={{fontSize:28,margin:"5px 0"}}>Penerimaan Piutang</h1>
   <section style={{marginTop:18,padding:18,border:"1px solid var(--line,#e2e8f0)",borderRadius:14,background:"var(--surface,#fff)"}}>
    <b>Data Penerimaan Piutang belum dapat dimuat</b>
    <p style={{fontSize:13,lineHeight:1.6,color:"var(--muted,#64748b)"}}>Sistem mengalami kendala saat membaca data piutang atau riwayat penerimaan. Ini belum tentu berarti migration belum diterapkan. Belum ada pembayaran baru yang dicatat dari halaman ini. Tim teknis dapat memeriksa detail error pada log Preview.</p>
    <p style={{fontSize:12,color:"var(--muted,#64748b)"}}>Database produksi tidak diubah.</p>
   </section>
  </main>;
 }
 if(customersError)console.error("[AR] Customer lookup failed",customersError.code,customersError.message);
 if(projectsError)console.error("[AR] Project lookup failed",projectsError.code,projectsError.message);
 const customerMap=new Map((customers??[]).map(x=>[x.id,x.name]));const projectMap=new Map((projects??[]).map(x=>[x.id,x.code+" · "+x.name]));
 const history=await Promise.all((receipts??[]).map(async r=>{const signed=r.evidence_storage_path?await db.storage.from("sales-settlement-evidence").createSignedUrl(r.evidence_storage_path,3600):{data:null};return {...r,evidence_url:signed.data?.signedUrl??null};}));
 const rows=(orders??[]).map(o=>({...o,customer_name:customerMap.get(o.customer_id)??"Pembeli",project_label:projectMap.get(o.project_id)??"Project"}));
 return <><div className={styles.page}><a className={styles.backLink} href="/dashboard/laporan">← Kembali ke Pusat Laporan</a></div><ReceiptManager orders={rows} receipts={history}/></>;
}
