import type { DownloadEvent } from "@tauri-apps/plugin-updater"
import type {
  UpdaterDownloadProgress,
  UpdaterErrorPhase,
} from "../types/updater.types.ts"

export function createInitialDownloadProgress(): UpdaterDownloadProgress {
  return {
    downloadedBytes: 0,
    totalBytes: null,
    percent: null,
    indeterminate: true,
    finished: false,
  }
}

export function calculateProgressPercent(
  downloadedBytes: number,
  totalBytes: number | null | undefined,
): number | null {
  if (
    typeof totalBytes !== "number"
    || !Number.isFinite(totalBytes)
    || totalBytes <= 0
  ) {
    return null
  }

  const safeDownloaded =
    typeof downloadedBytes === "number" && Number.isFinite(downloadedBytes) && downloadedBytes > 0
      ? downloadedBytes
      : 0

  return Math.min(100, Math.max(0, Math.round((safeDownloaded / totalBytes) * 100)))
}

export function reduceDownloadProgress(
  prev: UpdaterDownloadProgress,
  event: DownloadEvent,
): UpdaterDownloadProgress {
  if (event.event === "Started") {
    const rawLength = event.data?.contentLength
    const totalBytes =
      typeof rawLength === "number" && Number.isFinite(rawLength) && rawLength > 0
        ? rawLength
        : null

    return {
      downloadedBytes: 0,
      totalBytes,
      percent: calculateProgressPercent(0, totalBytes),
      indeterminate: totalBytes === null,
      finished: false,
    }
  }

  if (event.event === "Progress") {
    const rawChunk = event.data?.chunkLength
    const chunkLength =
      typeof rawChunk === "number" && Number.isFinite(rawChunk) && rawChunk > 0
        ? rawChunk
        : 0

    const downloadedBytes = prev.downloadedBytes + chunkLength
    const percent = calculateProgressPercent(downloadedBytes, prev.totalBytes)

    return {
      ...prev,
      downloadedBytes,
      percent,
      indeterminate: percent === null,
    }
  }

  return {
    ...prev,
    percent: 100,
    indeterminate: false,
    finished: true,
  }
}

export function formatBytes(bytes: number): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return "0 B"
  }

  if (bytes < 1024) {
    return `${Math.round(bytes)} B`
  }

  const units = ["KB", "MB", "GB"]
  let value = bytes / 1024
  let unitIndex = 0

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }

  const formatted = value >= 100 ? value.toFixed(0) : value.toFixed(1)
  return `${formatted} ${units[unitIndex]}`
}

export function formatUpdateDate(date?: string | null): string | null {
  if (!date || typeof date !== "string") {
    return null
  }

  const trimmed = date.trim()
  if (!trimmed) {
    return null
  }

  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) {
    return null
  }

  try {
    return new Intl.DateTimeFormat("es-PY", {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(parsed)
  } catch {
    return parsed.toISOString().slice(0, 10)
  }
}

function extractRawErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === "string") {
    return error
  }
  if (
    error !== null
    && typeof error === "object"
    && "message" in error
    && typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message
  }
  return ""
}

export function getUpdaterErrorMessage(
  error: unknown,
  phase: UpdaterErrorPhase,
): string {
  const raw = extractRawErrorMessage(error).trim()
  const lower = raw.toLowerCase()

  if (phase === "prepare") {
    return raw
      ? `No se pudieron detener los servicios locales antes de instalar (${raw}). Reiniciá PosEngine e intentá nuevamente.`
      : "No se pudieron detener los servicios locales antes de instalar. Reiniciá PosEngine e intentá nuevamente."
  }

  if (phase === "install") {
    return raw
      ? `No se pudo iniciar el instalador de actualización (${raw}). Reiniciá PosEngine e intentá nuevamente.`
      : "No se pudo iniciar el instalador de actualización. Reiniciá PosEngine e intentá nuevamente."
  }

  if (phase === "relaunch") {
    return "La actualización se aplicó, pero PosEngine no pudo reiniciarse automáticamente. Abrí la aplicación manualmente."
  }

  if (
    lower.includes("network")
    || lower.includes("offline")
    || lower.includes("timed out")
    || lower.includes("timeout")
    || lower.includes("dns")
    || lower.includes("connect")
    || lower.includes("reqwest")
    || lower.includes("econnrefused")
  ) {
    if (phase === "download") {
      return "Se perdió la conexión durante la descarga de la actualización. Verificá tu acceso a internet e intentá nuevamente."
    }
    return "No se pudo conectar con el servidor de actualizaciones. Verificá tu conexión a internet e intentá nuevamente."
  }

  if (lower.includes("signature") || lower.includes("minisign") || lower.includes("verify")) {
    return "No se pudo verificar la firma digital de la actualización. La instalación fue cancelada por seguridad."
  }

  if (phase === "download") {
    return raw
      ? `No se pudo descargar la actualización (${raw}).`
      : "No se pudo descargar la actualización. Intentá nuevamente."
  }

  return raw
    ? `No se pudieron buscar actualizaciones (${raw}).`
    : "No se pudieron buscar actualizaciones. Intentá nuevamente."
}
