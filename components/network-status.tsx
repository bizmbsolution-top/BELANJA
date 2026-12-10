"use client";

import { useEffect, useState } from "react";

type NetworkState = "online" | "offline" | "weak" | "reconnected";
type ConnectionInfo = { effectiveType?: string; downlink?: number; rtt?: number };
type NavigatorWithConnection = Navigator & {
  connection?: ConnectionInfo & EventTarget;
  mozConnection?: ConnectionInfo & EventTarget;
  webkitConnection?: ConnectionInfo & EventTarget;
};

function hasWeakConnection() {
  const nav = navigator as NavigatorWithConnection;
  const connection = nav.connection ?? nav.mozConnection ?? nav.webkitConnection;
  return Boolean(
    connection &&
      (connection.effectiveType === "slow-2g" ||
        connection.effectiveType === "2g" ||
        (typeof connection.downlink === "number" && connection.downlink > 0 && connection.downlink < 0.5) ||
        (typeof connection.rtt === "number" && connection.rtt > 1500))
  );
}

export default function NetworkStatus() {
  const [networkState, setNetworkState] = useState<NetworkState>("online");

  useEffect(() => {
    let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
    let requestTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let connectionWasWeak = false;

    const showRecovery = () => {
      setNetworkState("reconnected");
      if (recoveryTimer) clearTimeout(recoveryTimer);
      recoveryTimer = setTimeout(() => {
        if (!disposed) setNetworkState("online");
      }, 4000);
    };

    const handleOffline = () => {
      if (recoveryTimer) clearTimeout(recoveryTimer);
      setNetworkState("offline");
    };

    const handleOnline = () => {
      if (hasWeakConnection()) {
        connectionWasWeak = true;
        setNetworkState("weak");
      } else {
        connectionWasWeak = false;
        showRecovery();
      }
    };

    const handleConnectionChange = () => {
      if (hasWeakConnection()) {
        connectionWasWeak = true;
        setNetworkState("weak");
      } else if (navigator.onLine && connectionWasWeak) {
        connectionWasWeak = false;
        showRecovery();
      }
    };

    const checkConnection = async () => {
      if (!navigator.onLine) {
        setNetworkState("offline");
        return;
      }

      const controller = new AbortController();
      requestTimer = setTimeout(() => controller.abort(), 8000);

      try {
        const response = await fetch("/manifest.webmanifest", {
          method: "HEAD",
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Network check failed");

        if (hasWeakConnection()) {
          connectionWasWeak = true;
          setNetworkState("weak");
        } else if (connectionWasWeak) {
          connectionWasWeak = false;
          showRecovery();
        }
      } catch {
        if (navigator.onLine) {
          connectionWasWeak = true;
          setNetworkState("weak");
        }
      } finally {
        if (requestTimer) clearTimeout(requestTimer);
      }
    };

    const initiallyWeak = hasWeakConnection();
    connectionWasWeak = initiallyWeak;
    setNetworkState(
      !navigator.onLine ? "offline" : initiallyWeak ? "weak" : "online"
    );

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);

    const nav = navigator as NavigatorWithConnection;
    const connection = nav.connection ?? nav.mozConnection ?? nav.webkitConnection;
    connection?.addEventListener("change", handleConnectionChange);

    void checkConnection();
    const healthTimer = setInterval(() => void checkConnection(), 45000);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // PWA enhancement is optional; the application remains usable without it.
      });
    }

    return () => {
      disposed = true;
      if (recoveryTimer) clearTimeout(recoveryTimer);
      if (healthTimer) clearInterval(healthTimer);
      if (requestTimer) clearTimeout(requestTimer);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      connection?.removeEventListener("change", handleConnectionChange);
    };
  }, []);

  if (networkState === "online") return null;

  const isOffline = networkState === "offline";
  const isWeak = networkState === "weak";

  return (
    <div
      role={isOffline || isWeak ? "alert" : "status"}
      aria-live={isOffline || isWeak ? "assertive" : "polite"}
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
        background: isOffline ? "#7f1d1d" : isWeak ? "#854d0e" : "#14532d",
        color: "#ffffff",
        boxShadow: "0 8px 28px rgba(0,0,0,.22)",
        fontSize: "13px",
        fontWeight: 700,
        lineHeight: 1.45,
      }}
    >
      <span aria-hidden="true" style={{ fontSize: "17px" }}>
        {isOffline ? "⚠" : isWeak ? "!" : "✓"}
      </span>
      <span>
        {isOffline
          ? "Koneksi internet terputus. Periksa jaringan Anda."
          : isWeak
            ? "Koneksi internet lemah atau tidak stabil. Simpan transaksi setelah jaringan membaik."
            : "Koneksi internet tersambung kembali."}
      </span>
    </div>
  );
}
