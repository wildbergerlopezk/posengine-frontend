"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { ErrorIllustration } from "./ErrorIllustration"
import styles from "./ErrorScreen.module.css"

const ERRORS = {
  "401": {
    title: "Tu sesión venció",
    text: "Volvé a iniciar sesión para seguir trabajando.",
    href: "/login",
    action: "Iniciar sesión",
    retry: false,
  },
  "403": {
    title: "No tenés permiso",
    text: "Tu usuario no puede ver esta sección. Pedile acceso al administrador.",
    href: "/dashboard",
    action: "Volver al Dashboard",
    retry: false,
  },
  "404": {
    title: "No encontramos esta página",
    text: "La dirección está mal escrita o la página ya no existe.",
    href: "/dashboard",
    action: "Volver al Dashboard",
    retry: false,
  },
  "500": {
    title: "Algo salió mal",
    text: "No pudimos completar la operación. Si era una venta o un pago, revisá el historial antes de repetirlo.",
    href: "/dashboard",
    action: "Volver al Dashboard",
    retry: true,
  },
  "503": {
    title: "Servicio no disponible",
    text: "El sistema no está respondiendo. Esperá un momento y probá de nuevo.",
    href: "/dashboard",
    action: "Volver al Dashboard",
    retry: true,
  },
}

export type ErrorCode = keyof typeof ERRORS

interface ErrorScreenProps {
  code: ErrorCode
  onRetry?: () => void
}

export function ErrorScreen({ code, onRetry }: ErrorScreenProps) {
  const router = useRouter()
  const { title, text, href, action, retry } = ERRORS[code]

  return (
    <main className={styles.screen}>
      <div className={styles.content}>
        <p className={styles.code}>Error {code}</p>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.text}>{text}</p>

        <div className={styles.actions}>
          {retry && (
            <button
              type="button"
              className={styles.primary}
              onClick={onRetry ?? (() => router.refresh())}
            >
              Reintentar
            </button>
          )}
          <Link href={href} className={retry ? styles.secondary : styles.primary}>
            {action}
          </Link>
        </div>
      </div>

      <ErrorIllustration code={code} className={styles.illustration} />
    </main>
  )
}
