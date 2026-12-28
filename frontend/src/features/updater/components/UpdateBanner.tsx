"use client"

import { Download, X } from "@/src/shared/components/icons"
import { useUpdaterStore } from "../store/updater.store"
import styles from "./UpdateBanner.module.css"

export function UpdateBanner() {
  const supported = useUpdaterStore((state) => state.supported)
  const status = useUpdaterStore((state) => state.status)
  const availableVersion = useUpdaterStore((state) => state.availableVersion)
  const dialogOpen = useUpdaterStore((state) => state.dialogOpen)
  const bannerDismissed = useUpdaterStore((state) => state.bannerDismissed)
  const openDialog = useUpdaterStore((state) => state.openDialog)
  const deferUpdate = useUpdaterStore((state) => state.deferUpdate)

  if (
    !supported
    || status !== "available"
    || !availableVersion
    || dialogOpen
    || bannerDismissed
  ) {
    return null
  }

  return (
    <aside
      className={styles.banner}
      role="status"
      aria-live="polite"
      aria-label="Actualización disponible"
    >
      <div className={styles.topRow}>
        <div className={styles.iconBadge}>
          <Download size={18} />
        </div>
        <div className={styles.textBlock}>
          <div className={styles.title}>Actualización disponible</div>
          <p className={styles.subtitle}>
            La versión{" "}
            <span className={styles.versionPill}>v{availableVersion}</span>{" "}
            está lista para instalarse cuando vos decidas.
          </p>
        </div>
        <button
          type="button"
          className={styles.closeButton}
          onClick={deferUpdate}
          aria-label="Posponer actualización"
          title="Posponer"
        >
          <X size={16} />
        </button>
      </div>

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.laterButton}
          onClick={deferUpdate}
        >
          Más tarde
        </button>
        <button
          type="button"
          className={styles.viewButton}
          onClick={openDialog}
        >
          Ver actualización
        </button>
      </div>
    </aside>
  )
}
