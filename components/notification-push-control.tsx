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
    return () => { active = false; };
  }, []);

  async function togglePush() {
    setLoading(true);
    setError("");
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        throw new Error("Browser atau perangkat ini belum mendukung notifikasi push.");
      }

      const registration = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();

      if (status.enabled) {
        if (existing) {
          const response = await fetch("/api/notifications/push", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ endpoint: existing.endpoint }),
          });
          if (!response.ok) throw new Error("Notifikasi gagal dinonaktifkan.");
          await existing.unsubscribe();
        }
        const refreshed = await fetch("/api/notifications/push", { cache: "no-store" });
        const next = refreshed.ok ? await refreshed.json() as PushStatus : status;
        setStatus(next);
        setStatus((current) => ({ ...current, enabled: false }));
        return;
      }

      if (Notification.permission === "denied") {
        throw new Error("Izin notifikasi diblokir. Aktifkan melalui pengaturan browser/perangkat.");
      }
      const permission = Notification.permission === "granted"
        ? "granted"
        : await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Izin notifikasi belum diberikan.");
      if (!status.publicKey) throw new Error("Kunci notifikasi belum tersedia di Preview.");

      const subscription = existing ?? await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeApplicationServerKey(status.publicKey),
      });
      const response = await fetch("/api/notifications/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: subscription.toJSON(), deviceLabel: "Perangkat ini" }),
      });
      if (!response.ok) {
        if (!existing) await subscription.unsubscribe();
        const result = await response.json().catch(() => ({}));
        throw new Error(typeof result.error === "string" ? result.error : "Pendaftaran notifikasi gagal.");
      }
      setStatus((current) => ({ ...current, enabled: true }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Notifikasi gagal diperbarui.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="notificationPushControl">
      <button type="button" onClick={() => void togglePush()} disabled={loading}>
        {loading ? "Memeriksa notifikasi..." : status.enabled ? "Matikan notifikasi perangkat ini" : "Aktifkan notifikasi perangkat ini"}
      </button>
      {error ? <small role="alert">{error}</small> : (
        <small>{status.enabled ? "Notifikasi perangkat ini aktif." : "Aktifkan agar pemberitahuan dapat masuk saat aplikasi tidak dibuka."}</small>
      )}
    </div>
  );
}
