"use client";

import { useEffect, useState } from "react";

type PushStatus = { publicKey: string; enabled: boolean };

function decodeApplicationServerKey(value: string): ArrayBuffer {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const raw = window.atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes.buffer;
}

export default function NotificationPushControl() {
  const [status, setStatus] = useState<PushStatus>({ publicKey: "", enabled: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/notifications/push", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Status notifikasi tidak dapat dimuat.");
        return response.json() as Promise<PushStatus>;
      })
      .then((data) => { if (active) setStatus(data); })
      .catch(() => { if (active) setError("Status notifikasi belum dapat diperiksa."); })
      .finally(() => { if (active) setLoading(false); });
    return (
    <div className="notificationPushControl">
      <button className="notificationPushButton" type="button" onClick={() => void togglePush()} disabled={loading}>
        <span aria-hidden="true">♧</span>
        {loading ? "Memeriksa..." : status.enabled ? "Matikan Notifikasi" : "Aktifkan Notifikasi"}
      </button>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
