"use client";

import { useEffect, useState } from "react";

type NetworkState = "online" | "offline" | "reconnected";

export default function NetworkStatus() {
  const [networkState, setNetworkState] = useState<NetworkState>("online");

  useEffect(() => {
    let recoveryTimer: ReturnType<typeof setTimeout> | undefined;

    const handleOffline = () => {
      if (recoveryTimer) clearTimeout(recoveryTimer);
      setNetworkState("offline");
    };

    const handleOnline = () => {
      setNetworkState("reconnected");
      if (recoveryTimer) clearTimeout(recoveryTimer);
      recoveryTimer = setTimeout(() => setNetworkState("online"), 4000);
    };

    setNetworkState(navigator.onLine ? "online" : "offline");
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // PWA enhancement is optional; the application remains usable without it.
      });
    }

    return () => {
      if (recoveryTimer) clearTimeout(recoveryTimer);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, []);

  if (networkState === "online") return null;

  const isOffline = networkState === "offline";

  return (
    <div
      role={isOffline ? "alert" : "status"}
      aria-live={isOffline ? "assertive" : "polite"}
      style={{
        position: "fixed",
        zIndex: 9999,
        top: "12px",
        left: "50%",
        transform: "translateX(-50%)",
        width: "min(calc(100% - 24px), 520px)",
        display: "flex",
        alignItems: "center",
        gap: "10px",
        padding: "12px 16px",
        borderRadius: "12px",
        background: isOffline ? "#7f1d1d" : "#14532d",
        color: "#ffffff",
        boxShadow: "0 8px 28px rgba(0,0,0,.22)",
        fontSize: "13px",
        fontWeight: 700,
        lineHeight: 1.45,
      }}
    >
      <span aria-hidden="true" style={{ fontSize: "17px" }}>{isOffline ? "⚠" : "✓"}</span>
      <span>
        {isOffline
          ? "Koneksi internet terputus. Periksa jaringan Anda."
          : "Koneksi internet tersambung kembali."}
      </span>
    </div>
  );
}
