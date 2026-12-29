"use client";

import { useState, type FormEvent } from "react";
import { saveCustomer } from "@/app/dashboard/pelanggan/actions";
import styles from "./customer-create-overlay.module.css";

type TaxOption = { id:string; code:string; name:string; tax_type:string; tax_direction:string; calculation_method:string; default_value:number };
type Address = { label:string; address:string };
type Props = {
  initialName:string;
  taxOptions:TaxOption[];
  onCancel:()=>void;
  onSaved:(customer:{id:string;addressId:string;name:string})=>void;
};

export default function CustomerCreateOverlay({initialName,taxOptions,onCancel,onSaved}:Props) {
  const [name,setName]=useState(initialName);
  const [phone,setPhone]=useState("");
  const [email,setEmail]=useState("");
  const [billingAddress,setBillingAddress]=useState("");
  const [notes,setNotes]=useState("");
  const [taxComponentIds,setTaxComponentIds]=useState<string[]>([]);
  const [addresses,setAddresses]=useState<Address[]>([{label:"Gudang Utama",address:""}]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");

  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(!addresses.some(a=>a.label.trim()&&a.address.trim())) {
      setError("Isi minimal satu nama dan alamat gudang/pengiriman agar Penjualan dapat dilanjutkan.");
      return;
    }
    setBusy(true);setError("");
    const result=await saveCustomer({
      name,phone,email,billingAddress,notes,active:true,taxComponentIds,
      warehouseAddresses:addresses.filter(a=>a.label.trim()&&a.address.trim()),
    });
    setBusy(false);
    if(!result.ok){setError(result.error);return;}
    if(!result.id||!result.addressId){setError("Pelanggan tersimpan, tetapi alamat pengiriman belum berhasil dibuat. Periksa kembali Master Pelanggan.");return;}
    onSaved({id:result.id,addressId:result.addressId,name:name.trim()});
  }

  return <div className={styles.backdrop} role="presentation">
    <section className={styles.panel} role="dialog" aria-modal="true" aria-labelledby="new-customer-title">
      <header className={styles.header}>
        <div><span className={styles.eyebrow}>MASTER PELANGGAN</span><h2 id="new-customer-title">Pelanggan Baru</h2><p>Lengkapi data pelanggan. Setelah disimpan, Anda akan kembali ke form Penjualan.</p></div>
        <button type="button" className={styles.close} onClick={onCancel} aria-label="Tutup form pelanggan">×</button>
      </header>
      <form className={styles.form} onSubmit={submit}>
        <label>Nama Pelanggan / Pembeli<input autoFocus value={name} onChange={e=>setName(e.target.value)} required minLength={2} maxLength={160}/></label>
        <div className={styles.twoCol}>
          <label>Nomor Telepon<input value={phone} onChange={e=>setPhone(e.target.value)} maxLength={40}/></label>
          <label>Email<input type="email" value={email} onChange={e=>setEmail(e.target.value)} maxLength={160}/></label>
        </div>
        <label>Alamat Billing / Penagihan<textarea value={billingAddress} onChange={e=>setBillingAddress(e.target.value)} rows={2}/></label>
        <section className={styles.addressSection}>
          <div className={styles.sectionTitle}><div><b>Alamat Gudang / Pengiriman</b><small>Minimal satu alamat diperlukan untuk transaksi Penjualan.</small></div><button type="button" className={styles.secondary} onClick={()=>setAddresses(current=>[...current,{label:"",address:""}])}>+ Tambah Alamat</button></div>
          {addresses.map((address,index)=><div className={styles.addressRow} key={index}>
            <label>Nama Lokasi<input value={address.label} onChange={e=>setAddresses(current=>current.map((a,i)=>i===index?{...a,label:e.target.value}:a))} required/></label>
            <label>Alamat<textarea value={address.address} onChange={e=>setAddresses(current=>current.map((a,i)=>i===index?{...a,address:e.target.value}:a))} rows={2} required/></label>
            {addresses.length>1&&<button type="button" className={styles.remove} onClick={()=>setAddresses(current=>current.filter((_,i)=>i!==index))}>Hapus</button>}
          </div>)}
        </section>
        <section className={styles.taxSection}>
          <b>Pajak yang dapat digunakan pada AR</b><small>Konfigurasi ini tidak otomatis mengenakan pajak pada transaksi.</small>
          {taxOptions.length?taxOptions.map(t=><label className={styles.taxOption} key={t.id}><input type="checkbox" checked={taxComponentIds.includes(t.id)} onChange={e=>setTaxComponentIds(current=>e.target.checked?[...current,t.id]:current.filter(id=>id!==t.id))}/><span><b>{t.code} · {t.name}</b><small>{t.calculation_method==="percent"?t.default_value+"%":"Nominal"} · {t.tax_direction==="withholding"?"Pemotongan":"Penambah tagihan"}</small></span></label>):<small>Belum ada pajak AR aktif di Master Pajak.</small>}
        </section>
        <label>Keterangan<textarea value={notes} onChange={e=>setNotes(e.target.value)} rows={2}/></label>
        {error&&<p className={styles.error} role="alert">{error}</p>}
        <footer className={styles.actions}><button type="button" className={styles.secondary} onClick={onCancel} disabled={busy}>Batal</button><button type="submit" className={styles.primary} disabled={busy}>{busy?"Menyimpan...":"Simpan Pelanggan"}</button></footer>
      </form>
    </section>
  </div>;
}
