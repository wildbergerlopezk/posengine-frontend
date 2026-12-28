"use client"

import { useEffect, useRef } from "react"
import { usePathname } from "next/navigation"
import { X } from "@/src/shared/components/icons"
import { resolvePageHelp } from "./page-help.content"
import styles from "./PageHelpModal.module.css"

interface PageHelpModalProps {
  onClose: () => void
}

export function PageHelpModal({ onClose }: PageHelpModalProps) {
  const pathname = usePathname()
  const initialPathnameRef = useRef(pathname)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const help = resolvePageHelp(pathname)

  useEffect(() => {
    if (pathname !== initialPathnameRef.current) {
      onClose()
    }
  }, [pathname, onClose])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    dialog.focus()
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [])

  return (
    <dialog
      ref={dialogRef}
      data-pos-modal
      tabIndex={-1}
      className={styles.dialog}
      aria-labelledby="page-help-title"
      // Se dispara con Esc. La comprobación evita que se cierre solo
      // cuando React (Strict Mode) monta el efecto dos veces.
      onClose={() => {
        if (!dialogRef.current?.open) onClose()
      }}
      // Clic en el fondo oscuro
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className={styles.panel}>
        <button
          type="button"
          className={styles.close}
          onClick={onClose}
          aria-label="Cerrar ayuda"
        >
          <X size={18} />
        </button>

        <header className={styles.header}>
          <h2 id="page-help-title" className={styles.title}>
            {help.title}
          </h2>
        </header>

        <section className={styles.section}>
          <h3 className={styles.sectionLabel}>Objetivo de esta sección</h3>
          <p className={styles.objective}>{help.objective}</p>
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionLabel}>Cómo se usa</h3>
          <ol className={styles.steps}>
            {help.howToUse.map((step, index) => (
              <li key={step} className={styles.step}>
                <span className={styles.number}>{index + 1}.</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </section>

        {help.tip && <p className={styles.tip}>{help.tip}</p>}

        <button type="button" className={styles.confirm} onClick={onClose}>
          Entendido
        </button>
      </div>
    </dialog>
  )
}
