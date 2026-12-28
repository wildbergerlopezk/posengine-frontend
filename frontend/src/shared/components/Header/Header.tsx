"use client"

import { useHydrated } from "@/src/shared/hooks/useHydrated"
import { isTauri } from "@tauri-apps/api/core"
import {
  Sun,
  Moon,
  Menu,
  HelpCircle,
  Keyboard,
  RefreshCw,
  Download,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RotateCcw,
} from "@/src/shared/components/icons"
import { useTheme } from "next-themes"
import { useAuthStore } from "@/src/features/auth/store/auth.store"
import { useUpdaterStore } from "@/src/features/updater"
import { useUIStore } from "@/src/shared/store/ui.store"
import styles from "./Header.module.css"

interface HeaderProps {
  title: string
  subtitle?: string
  onMenuClick?: () => void
}

export function Header({
  title,
  subtitle,
  onMenuClick,
}: HeaderProps) {
  const { user } = useAuthStore()

  const { resolvedTheme, setTheme } = useTheme()
  const mounted = useHydrated()
  const { toggleShortcutsModal, togglePageHelp } = useUIStore()

  const updaterStatus = useUpdaterStore((state) => state.status)
  const availableVersion = useUpdaterStore((state) => state.availableVersion)
  const updaterProgress = useUpdaterStore((state) => state.progress)
  const requiresRestart = useUpdaterStore((state) => state.requiresRestart)
  const checkManually = useUpdaterStore((state) => state.checkManually)
  const openUpdateDialog = useUpdaterStore((state) => state.openDialog)

  const toggleTheme = () => {
    setTheme(resolvedTheme === "dark" ? "light" : "dark")
  }

  const isDark = resolvedTheme === "dark"
  const showUpdater = mounted && isTauri()

  const isActiveInstall =
    updaterStatus === "downloading"
    || updaterStatus === "preparing"
    || updaterStatus === "installing"
    || updaterStatus === "relaunching"

  const isUpdateReady = updaterStatus === "available"

  const renderUpdaterButton = () => {
    if (!showUpdater) return null

    if (updaterStatus === "checking") {
      return (
        <button
          type="button"
          className={styles.updaterButton}
          disabled
          aria-label="Buscando actualizaciones"
          title="Buscando actualizaciones..."
        >
          <RefreshCw size={16} className={styles.updaterSpin} />
          <span className={styles.updaterLabel}>Buscando...</span>
        </button>
      )
    }

    if (isActiveInstall) {
      const progressText =
        updaterProgress?.percent !== null && updaterProgress?.percent !== undefined
          ? `${updaterProgress.percent}%`
          : "Actualizando..."
      return (
        <button
          type="button"
          className={`${styles.updaterButton} ${styles.updaterButtonAvailable}`}
          onClick={openUpdateDialog}
          aria-label="Ver progreso de actualización"
          title="Ver progreso de actualización"
        >
          <Loader2 size={16} className={styles.updaterSpin} />
          <span className={styles.updaterLabel}>{progressText}</span>
        </button>
      )
    }

    if (updaterStatus === "error" && requiresRestart) {
      return (
        <button
          type="button"
          className={`${styles.updaterButton} ${styles.updaterButtonError}`}
          onClick={openUpdateDialog}
          aria-label="Reinicio requerido para continuar con PosEngine"
          title="Los servicios locales se detuvieron. Clic para reiniciar PosEngine"
        >
          <RotateCcw size={16} />
          <span className={styles.updaterLabel}>Reiniciar PosEngine</span>
        </button>
      )
    }

    if (isUpdateReady) {
      return (
        <button
          type="button"
          className={`${styles.updaterButton} ${styles.updaterButtonAvailable}`}
          onClick={openUpdateDialog}
          aria-label={
            availableVersion
              ? `Actualización disponible v${availableVersion}`
              : "Actualización disponible"
          }
          title={
            availableVersion
              ? `Actualización disponible: v${availableVersion}`
              : "Actualización disponible"
          }
        >
          <Download size={16} />
          <span className={styles.updaterLabel}>
            {availableVersion ? `Actualizar v${availableVersion}` : "Actualizar"}
          </span>
          <span className={styles.updaterDot} aria-hidden="true" />
        </button>
      )
    }

    if (updaterStatus === "up-to-date") {
      return (
        <button
          type="button"
          className={`${styles.updaterButton} ${styles.updaterButtonUpToDate}`}
          onClick={() => void checkManually()}
          aria-label="PosEngine está actualizado. Buscar actualizaciones nuevamente"
          title="PosEngine está actualizado (clic para buscar nuevamente)"
        >
          <CheckCircle2 size={16} />
          <span className={styles.updaterLabel}>Actualizado</span>
        </button>
      )
    }

    if (updaterStatus === "error") {
      return (
        <button
          type="button"
          className={`${styles.updaterButton} ${styles.updaterButtonError}`}
          onClick={() => void checkManually()}
          aria-label="Error al buscar actualizaciones. Reintentar"
          title="Error al buscar actualizaciones (clic para reintentar)"
        >
          <AlertCircle size={16} />
          <span className={styles.updaterLabel}>Reintentar</span>
        </button>
      )
    }

    return (
      <button
        type="button"
        className={styles.updaterButton}
        onClick={() => void checkManually()}
        aria-label="Buscar actualizaciones"
        title="Buscar actualizaciones"
      >
        <RefreshCw size={16} />
        <span className={styles.updaterLabel}>Actualizaciones</span>
      </button>
    )
  }

  return (
    <header className={styles.header}>
      <div className={styles.titleSection}>
        {onMenuClick && (
          <button
            className={styles.menuButton}
            onClick={onMenuClick}
            aria-label="Abrir menú"
          >
            <Menu size={20} />
          </button>
        )}

        <div>
          <h1 className={styles.title}>{title}</h1>
          {subtitle && (
            <p className={styles.subtitle}>
              {subtitle}
            </p>
          )}
        </div>
      </div>

      <div className={styles.actions}>
        {renderUpdaterButton()}

        <button
          type="button"
          className={styles.iconButton}
          onClick={togglePageHelp}
          aria-label="Ayuda de esta sección"
          title="¿Cómo funciona esta sección?"
        >
          <HelpCircle size={18} />
        </button>

        <button
          type="button"
          className={styles.iconButton}
          onClick={toggleShortcutsModal}
          aria-label="Atajos de teclado"
          title="Atajos de teclado (Ctrl + ?)"
        >
          <Keyboard size={18} />
        </button>

        <button
          type="button"
          className={styles.iconButton}
          onClick={toggleTheme}
          aria-label={
            isDark
              ? "Cambiar a modo claro"
              : "Cambiar a modo oscuro"
          }
          title={
            isDark
              ? "Modo claro"
              : "Modo oscuro"
          }
          disabled={!mounted}
        >
          {!mounted ? (
            <span
              style={{
                width: 18,
                height: 18,
                display: "block",
              }}
            />
          ) : isDark ? (
            <Sun size={18} />
          ) : (
            <Moon size={18} />
          )}
        </button>

        <button className={styles.userButton}>
          <div className={styles.avatar}>
            {user?.name
              ?.charAt(0)
              .toUpperCase() || "U"}
          </div>
          <span className={styles.userName}>
            {user?.name || "Usuario"}
          </span>
        </button>
      </div>
    </header>
  )
}
