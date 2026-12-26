"use client";

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { exit } from "@tauri-apps/plugin-process";

type StartupPhase = "starting" | "ready" | "error";

interface StartupStatus {
  phase: StartupPhase;
  detail: string;
}

function isTauriDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function StartupGate({ children }: { children: React.ReactNode }) {
  const [isDesktop, setIsDesktop] = useState(false);
  const [status, setStatus] = useState<StartupStatus>({
    phase: "starting",
    detail: "Iniciando sistema local...",
  });

  useEffect(() => {
    if (!isTauriDesktop()) return;
    setIsDesktop(true);

    let active = true;
    let unlisten: (() => void) | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;

    const refreshStatus = async () => {
      try {
        const next = await invoke<StartupStatus>("get_backend_status");
        if (!active) return;
        setStatus(next);
        if (next.phase !== "starting" && pollTimer) {
          clearInterval(pollTimer);
          pollTimer = undefined;
        }
      } catch {
        // Keep current status until next poll or event.
      }
    };

    void listen<StartupStatus>("posengine://backend-status", (event) => {
      if (!active) return;
      setStatus(event.payload);
      if (event.payload.phase !== "starting" && pollTimer) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });

    void refreshStatus();
    pollTimer = setInterval(() => {
      void refreshStatus();
    }, 400);

    return () => {
      active = false;
      if (unlisten) unlisten();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, []);

  if (!isDesktop || status.phase === "ready") {
    return <>{children}</>;
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        width: "100%",
        backgroundColor: "#0a0a0a",
        color: "#fafafa",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "1.5rem",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "420px",
          backgroundColor: "#141414",
          border: status.phase === "error" ? "1px solid rgba(239, 68, 68, 0.45)" : "1px solid #262626",
          borderRadius: "0.75rem",
          padding: "2rem 1.75rem",
          textAlign: "center",
          boxShadow: "0 16px 40px rgba(0, 0, 0, 0.45)",
        }}
      >
        <div
          style={{
            fontSize: "1.25rem",
            fontWeight: 700,
            letterSpacing: "0.08em",
            color: "#22c55e",
            marginBottom: "1.25rem",
          }}
        >
          POSENGINE
        </div>

        {status.phase === "starting" ? (
          <>
            <div
              aria-hidden="true"
              style={{
                width: "2.25rem",
                height: "2.25rem",
                margin: "0 auto 1rem",
                borderRadius: "9999px",
                border: "3px solid #262626",
                borderTopColor: "#22c55e",
                animation: "posengine-spin 0.85s linear infinite",
              }}
            />
            <style>{`@keyframes posengine-spin { to { transform: rotate(360deg); } }`}</style>
            <div style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.4rem" }}>
              Iniciando sistema local...
            </div>
            <div style={{ fontSize: "0.875rem", color: "#a3a3a3" }}>
              {status.detail}
            </div>
          </>
        ) : (
          <>
            <div style={{ fontSize: "1rem", fontWeight: 600, color: "#f87171", marginBottom: "0.6rem" }}>
              No se pudo iniciar el sistema local
            </div>
            <div
              style={{
                fontSize: "0.85rem",
                color: "#d4d4d4",
                backgroundColor: "rgba(239, 68, 68, 0.08)",
                border: "1px solid rgba(239, 68, 68, 0.25)",
                borderRadius: "0.5rem",
                padding: "0.75rem",
                marginBottom: "1.25rem",
                wordBreak: "break-word",
              }}
            >
              {status.detail}
            </div>
            <button
              type="button"
              onClick={() => void exit(1)}
              style={{
                backgroundColor: "#ef4444",
                color: "#ffffff",
                border: "none",
                borderRadius: "0.5rem",
                padding: "0.6rem 1.25rem",
                fontSize: "0.875rem",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Cerrar PosEngine
            </button>
          </>
        )}
      </div>
    </div>
  );
}
