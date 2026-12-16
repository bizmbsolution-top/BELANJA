"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from "react";

type Props = {
  name: string;
  label: string;
  accept?: string;
  cameraAccept?: string;
  multiple?: boolean;
  required?: boolean;
  capture?: boolean;
};

const pickerLabelStyle: CSSProperties = {
  position: "relative",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  minHeight: 42,
  padding: "9px 14px",
  border: "1px solid var(--border, #cbd5e1)",
  borderRadius: 9,
  background: "var(--card, #fff)",
  color: "var(--foreground, #0f172a)",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
  overflow: "hidden",
};

const overlayInputStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  opacity: 0,
  cursor: "pointer",
};

export default function PhotoEvidenceInput({
  name,
  label,
  accept = "image/jpeg,image/png,image/webp",
  cameraAccept = accept,
  multiple = true,
  required = false,
  capture = true,
}: Props) {
  const [files, setFiles] = useState<File[]>([]);
  const formInputRef = useRef<HTMLInputElement>(null);
  const previews = useMemo(
    () => files.map((file) => ({
      file,
      url: URL.createObjectURL(file),
    })),
    [files],
  );

  useEffect(() => {
    return () => previews.forEach((item) => {
      if (item.url) URL.revokeObjectURL(item.url);
    });
  }, [previews]);

  // One canonical input carries the complete, editable file list into FormData.
  useEffect(() => {
    if (!formInputRef.current) return;
    const transfer = new DataTransfer();
    files.forEach((file) => transfer.items.add(file));
    formInputRef.current.files = transfer.files;
  }, [files]);

  useEffect(() => {
    const form = formInputRef.current?.form;
    if (!form) return;
    const clearOnReset = () => setFiles([]);
    form.addEventListener("reset", clearOnReset);
    return () => form.removeEventListener("reset", clearOnReset);
  }, []);

  const addFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.currentTarget.files ?? []);
    if (selected.length) {
      setFiles((current) => multiple ? [...current, ...selected] : selected.slice(0, 1));
    }
    // Reset picker so the same file can be selected again after removal.
    event.currentTarget.value = "";
  };

  const removeFile = (index: number) => {
    setFiles((current) => current.filter((_, fileIndex) => fileIndex !== index));
  };

  return (
    <div style={{ display: "grid", gap: 9, minWidth: 0 }}>
      <strong>{label}</strong>
      <small style={{ color: "var(--muted-foreground, #64748b)" }}>
        Pilih foto menggunakan kamera atau upload file. Maks. 10 MB per file. {required ? "Minimal satu file wajib dilampirkan." : ""}
      </small>

      <input ref={formInputRef} name={name} type="file" multiple={multiple} tabIndex={-1} aria-hidden="true" style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }} />

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {capture && (
          <label style={pickerLabelStyle}>
            <span aria-hidden="true">🖼️</span>
            <span>Foto</span>
            <input
              type="file"
              accept={cameraAccept}
              multiple={multiple}
              capture="environment"
              onChange={addFiles}
              style={overlayInputStyle}
              aria-label={`Pilih foto untuk ${label}`}
            />
          </label>
        )}

        <label style={pickerLabelStyle}>
          <span aria-hidden="true">↥</span>
          <span>Upload File</span>
          <input
            type="file"
            accept={accept}
            multiple={multiple}
            onChange={addFiles}
            style={overlayInputStyle}
            aria-label={`Upload file untuk ${label}`}
          />
        </label>
      </div>

      {!!files.length && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {previews.map(({ file, url }, index) => (
            <figure
              key={file.name + file.lastModified + index}
              style={{ position: "relative", margin: 0, width: 112, minWidth: 0 }}
            >
              {file.type.startsWith("image/") && url ? (
                <img
                  src={url}
                  alt={file.name}
                  style={{
                    display: "block",
                    width: 112,
                    height: 88,
                    objectFit: "cover",
                    borderRadius: 8,
                    border: "1px solid var(--border, #aaa)",
                  }}
                />
              ) : file.type === "application/pdf" ? (
                <a href={url ?? undefined} target="_blank" rel="noreferrer" style={{ width: 112, height: 88, display: "grid", placeItems: "center", border: "1px solid var(--border, #aaa)", borderRadius: 8, background: "var(--card, #fff)", color: "var(--foreground, #0f172a)", fontSize: 12, fontWeight: 700, textDecoration: "none" }}>PDF · Pratinjau</a>
              ) : (
                <div style={{ width: 112, height: 88, display: "grid", placeItems: "center", border: "1px solid var(--border, #aaa)", borderRadius: 8, background: "var(--card, #fff)" }}>📄 File</div>
              )}
              <button
                type="button"
                onClick={() => removeFile(index)}
                aria-label={`Hapus file ${file.name}`}
                title="Hapus file"
                style={{ position: "absolute", top: 5, right: 5, width: 25, height: 25, border: 0, borderRadius: 99, background: "#b42318", color: "#fff", fontSize: 17, lineHeight: 1, fontWeight: 800, cursor: "pointer", boxShadow: "0 1px 4px #0004" }}
              >×</button>
              <figcaption
                style={{
                  marginTop: 3,
                  fontSize: 11,
                  overflowWrap: "anywhere",
                  color: "var(--muted-foreground, #64748b)",
                }}
              >
                {file.name}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </div>
  );
}
