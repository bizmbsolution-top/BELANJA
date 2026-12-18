"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from "react";

type ReceiptPhoto = { file: File; note: string; key: string };

export default function ReceiptPhotoEvidenceInput() {
  const [photos, setPhotos] = useState<ReceiptPhoto[]>([]);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const previews = useMemo(() => photos.map((photo) => ({
    ...photo,
    url: URL.createObjectURL(photo.file),
  })), [photos]);

  useEffect(() => {
    return () => previews.forEach((photo) => URL.revokeObjectURL(photo.url));
  }, [previews]);

  useLayoutEffect(() => {
    photos.forEach((photo) => {
      const input = inputRefs.current[photo.key];
      if (!input) return;
      const transfer = new DataTransfer();
      transfer.items.add(photo.file);
      input.files = transfer.files;
    });
  }, [photos]);

  const addFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.currentTarget.files ?? []);
    if (selected.length) {
      setPhotos((current) => {
        const accepted = selected.filter((file) => file.size > 0 && file.size <= 10 * 1024 * 1024 && ["image/jpeg", "image/png"].includes(file.type));
        const remaining = Math.max(0, 8 - current.length);
        return [...current, ...accepted.slice(0, remaining).map((file) => ({ file, note: "", key: crypto.randomUUID() }))];
      });
    }
    event.currentTarget.value = "";
  };

  const updateNote = (key: string, note: string) => {
    setPhotos((current) => current.map((photo) => photo.key === key ? { ...photo, note } : photo));
  };

  return (
    <section style={{ display: "grid", gap: 14, lineHeight: 1.5 }}>
      <div>
        <strong>Foto Bukti Penerimaan Gudang Pembeli</strong>
        <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--muted-foreground, #64748b)" }}>
          Tambahkan maksimal 8 foto JPG/PNG per simpan, maksimal 10 MB per foto. Isi catatan masing-masing foto.
        </p>
      </div>
      {photos.map((photo) => (
        <input
          key={photo.key}
          ref={(node) => { inputRefs.current[photo.key] = node; }}
          type="file"
          name="receiptPhotos"
          accept="image/jpeg,image/png"
          tabIndex={-1}
          aria-hidden="true"
          style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
        />
      ))}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        <label style={{ position: "relative", display: "inline-flex", alignItems: "center", minHeight: 40, padding: "8px 13px", border: "1px solid var(--border, #cbd5e1)", borderRadius: 9, cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
          📷 Ambil Foto
          <input type="file" accept="image/jpeg,image/png" capture="environment" multiple onChange={addFiles} aria-label="Ambil foto penerimaan" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer" }} />
        </label>
        <label style={{ position: "relative", display: "inline-flex", alignItems: "center", minHeight: 40, padding: "8px 13px", border: "1px solid var(--border, #cbd5e1)", borderRadius: 9, cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
          ↥ Pilih dari Galeri
          <input type="file" accept="image/jpeg,image/png" multiple onChange={addFiles} aria-label="Pilih foto penerimaan dari galeri" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer" }} />
        </label>
      </div>
      {previews.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(190px,1fr))", gap: 14 }}>
          {previews.map((photo, index) => (
            <article key={photo.key} style={{ minWidth: 0, border: "1px solid var(--border, #d1d5db)", borderRadius: 10, padding: 10, display: "grid", gap: 10, lineHeight: 1.5 }}>
              <div style={{ position: "relative" }}>
                <img src={photo.url} alt={photo.file.name} style={{ width: "100%", height: 132, objectFit: "cover", borderRadius: 7, display: "block" }} />
                <button type="button" onClick={() => setPhotos((current) => current.filter((item) => item.key !== photo.key))} aria-label={`Hapus foto ${index + 1}`} style={{ position: "absolute", top: 5, right: 5, width: 25, height: 25, border: 0, borderRadius: 20, background: "#b42318", color: "white", cursor: "pointer", fontSize: 17 }}>×</button>
              </div>
              <b style={{ fontSize: 12 }}>Foto {index + 1}</b>
              <small style={{ overflowWrap: "anywhere", color: "var(--muted-foreground, #64748b)" }}>{photo.file.name}</small>
              <input type="hidden" name="receiptPhotoNotes" value={photo.note} />
              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                Catatan foto
                <textarea value={photo.note} onChange={(event) => updateNote(photo.key, event.currentTarget.value)} maxLength={500} rows={3} placeholder="Contoh: Berat aktual pada timbangan pembeli" style={{ width: "100%", resize: "vertical", padding: 8, border: "1px solid var(--border, #cbd5e1)", borderRadius: 7, background: "var(--card, white)", color: "var(--foreground, #111827)", font: "inherit" }} />
              </label>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
