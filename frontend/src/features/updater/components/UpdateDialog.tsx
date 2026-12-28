"use client"

import { useEffect, useRef } from "react"
import {
  AlertCircle,
  ArrowRight,
  Download,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from "@/src/shared/components/icons"
import { useDialogFocus } from "@/src/shared/hooks/useDialogFocus"
import { useUpdaterStore } from "../store/updater.store"
import { formatBytes, formatUpdateDate } from "../utils/updater.utils"
import styles from "./UpdateDialog.module.css"

function getActiveStageLabel(status: string): string {
  switch (status) {
    case "downloading":
      return "Descargando actualización..."
    case "preparing":
      return "Deteniendo servicios locales..."
    case "installing":
      return "Instalando actualización..."
    case "relaunching":
      return "Reiniciando PosEngine..."
    default:
      return "Preparando actualización..."
  }
}

export function UpdateDialog() {
  const supported = useUpdaterStore((state) => state.supported)
  const status = useUpdaterStore((state) => state.status)
  const availableVersion = useUpdaterStore((state) => state.availableVersion)
  const currentVersion = useUpdaterStore((state) => state.currentVersion)
  const releaseNotes = useUpdaterStore((state) => state.releaseNotes)
  const releaseDate = useUpdaterStore((state) => state.releaseDate)
  const dialogOpen = useUpdaterStore((state) => state.dialogOpen)
  const requiresRestart = useUpdaterStore((state) => state.requiresRestart)
  const progress = useUpdaterStore((state) => state.progress)
  const errorMessage = useUpdaterStore((state) => state.errorMessage)
  const errorPhase = useUpdaterStore((state) => state.errorPhase)
  const checkManually = useUpdaterStore((state) => state.checkManually)
  const deferUpdate = useUpdaterStore((state) => state.deferUpdate)
  const closeDialog = useUpdaterStore((state) => state.closeDialog)
  const installAvailableUpdate = useUpdaterStore((state) => state.installAvailableUpdate)
  const relaunchApp = useUpdaterStore((state) => state.relaunchApp)

  const dialogRef = useRef<HTMLDivElement>(null)
  const primaryButtonRef = useRef<HTMLButtonElement>(null)
  const wasLockedRef = useRef(false)

  const isLocked =
    status === "downloading"
    || status === "preparing"
    || status === "installing"
    || status === "relaunching"
  const isError = status === "error"

  useDialogFocus(dialogRef, dialogOpen, primaryButtonRef)

  useEffect(() => {
    if (!dialogOpen) {
      wasLockedRef.current = false
      return
    }

    const dialog = dialogRef.current
    if (!dialog) return

    if (isLocked) {
      wasLockedRef.current = true
      if (!dialog.contains(document.activeElement)) {
        dialog.focus()
      }
      return
    }

    const activeElement = document.activeElement
    const focusLostOrOnContainer =
      !activeElement
      || !dialog.contains(activeElement)
      || activeElement === dialog

    if (wasLockedRef.current || focusLostOrOnContainer) {
      wasLockedRef.current = false
      ;(primaryButtonRef.current ?? dialog).focus()
    }
  }, [dialogOpen, isLocked, status, requiresRestart])

  useEffect(() => {
    if (!dialogOpen) return

    const handleCaptureKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        if (!isLocked) {
          if (isError) closeDialog()
          else deferUpdate()
        }
        return
      }

      const isSinglePrintable =
        event.key.length === 1
        && !event.ctrlKey
        && !event.altKey
        && !event.metaKey
        && event.key !== " "

      const isShortcutFunctionKey =
        event.key === "F2"
        || event.key === "F8"
        || event.key === "F9"
        || event.key === "F12"

      if (isSinglePrintable || isShortcutFunctionKey) {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    const handleDocumentBubbleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") {
        event.stopPropagation()
      }
    }

    window.addEventListener("keydown", handleCaptureKeyDown, { capture: true })
    document.addEventListener("keydown", handleDocumentBubbleKeyDown)

    return () => {
      window.removeEventListener("keydown", handleCaptureKeyDown, { capture: true })
      document.removeEventListener("keydown", handleDocumentBubbleKeyDown)
    }
  }, [dialogOpen, isLocked, isError, closeDialog, deferUpdate])

  if (!supported || !dialogOpen) {
    return null
  }

  const formattedDate = formatUpdateDate(releaseDate)
  const showProgress = isLocked || progress !== null

  const handleBackdropClick = () => {
    if (!isLocked) {
      if (isError) closeDialog()
      else deferUpdate()
    }
  }

  return (
    <div className={styles.overlay} onClick={handleBackdropClick}>
      <div
        ref={dialogRef}
        data-pos-modal
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="updater-dialog-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            <div
              className={`${styles.iconWrapper} ${
                isError ? styles.iconError : styles.iconInfo
              }`}
            >
              {isError ? (
                <AlertCircle size={22} />
              ) : isLocked ? (
                <Loader2 size={22} className={styles.spinner} />
              ) : (
                <Sparkles size={22} />
              )}
            </div>
            <div className={styles.titleGroup}>
              <h2 id="updater-dialog-title" className={styles.title}>
                {isError
                  ? "Error de actualización"
                  : isLocked
                    ? "Actualizando PosEngine"
                    : "Actualización disponible"}
              </h2>
              {formattedDate && (
                <div className={styles.metaDate}>
                  Publicada el {formattedDate}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            className={styles.closeButton}
            onClick={isError ? closeDialog : deferUpdate}
            disabled={isLocked}
            aria-label="Cerrar diálogo de actualización"
          >
            <X size={18} />
          </button>
        </div>

        <div className={styles.body}>
          {availableVersion && (
            <div className={styles.versionRow}>
              <span className={styles.versionLabel}>Versión:</span>
              <span className={styles.versionCurrent}>
                {currentVersion ? `v${currentVersion}` : "Actual"}
              </span>
              <ArrowRight size={14} className={styles.versionArrow} />
              <span className={styles.versionNext}>v{availableVersion}</span>
            </div>
          )}

          <div className={styles.notesSection}>
            <div className={styles.notesHeading}>Notas de la versión</div>
            <div className={styles.notesBox}>
              {releaseNotes?.trim()
                ? releaseNotes
                : "Mejoras de estabilidad, rendimiento y correcciones incluidas en esta actualización."}
            </div>
          </div>

          {showProgress && progress && (
            <div className={styles.progressSection}>
              <div className={styles.progressHeader}>
                <span>{getActiveStageLabel(status)}</span>
                {progress.percent !== null && (
                  <span className={styles.progressPercent}>{progress.percent}%</span>
                )}
              </div>

              <div
                className={styles.progressTrack}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress.percent ?? undefined}
              >
                {progress.indeterminate ? (
                  <div className={styles.progressIndeterminate} />
                ) : (
                  <div
                    className={styles.progressFill}
                    style={{ width: `${progress.percent ?? 0}%` }}
                  />
                )}
              </div>

              <div className={styles.progressBytes}>
                {progress.totalBytes !== null
                  ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`
                  : `${formatBytes(progress.downloadedBytes)} descargados`}
              </div>
            </div>
          )}

          {isError && errorMessage && (
            <div className={styles.errorBox} role="alert">
              <AlertCircle size={18} className={styles.errorIcon} />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>

        <div className={styles.footer}>
          {isError && requiresRestart ? (
            <button
              ref={primaryButtonRef}
              type="button"
              className={styles.primaryButton}
              onClick={() => void relaunchApp()}
            >
              <RotateCcw size={16} />
              Reiniciar PosEngine
            </button>
          ) : isError ? (
            <>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={closeDialog}
              >
                Cerrar
              </button>
              <button
                ref={primaryButtonRef}
                type="button"
                className={styles.primaryButton}
                onClick={() => {
                  if (errorPhase === "check") {
                    closeDialog()
                    void checkManually()
                    return
                  }
                  void installAvailableUpdate()
                }}
              >
                {errorPhase === "check" ? <RefreshCw size={16} /> : <Download size={16} />}
                Reintentar
              </button>
            </>
          ) : isLocked ? (
            <button
              ref={primaryButtonRef}
              type="button"
              className={styles.primaryButton}
              disabled
            >
              <Loader2 size={16} className={styles.spinner} />
              {getActiveStageLabel(status)}
            </button>
          ) : (
            <>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={deferUpdate}
              >
                Más tarde
              </button>
              <button
                ref={primaryButtonRef}
                type="button"
                className={styles.primaryButton}
                onClick={() => void installAvailableUpdate()}
              >
                <Download size={16} />
                Instalar ahora
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
