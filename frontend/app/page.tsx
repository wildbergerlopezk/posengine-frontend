"use client"

import { useEffect } from "react"
import { useAuthStore } from "@/src/features/auth/store/auth.store"
import { isAccessTokenValid } from "@/src/features/auth/utils/auth.utils"
import { useHydrated } from "@/src/shared/hooks/useHydrated"
import styles from "./home.module.css"

export default function HomePage() {
  const { isAuthenticated, accessToken, refreshToken } = useAuthStore()
  const mounted = useHydrated()

  useEffect(() => {
    if (!mounted || typeof window === 'undefined') return

    const shouldRedirectToDashboard =
      isAuthenticated && (isAccessTokenValid(accessToken) || Boolean(refreshToken))
    window.location.href = shouldRedirectToDashboard ? "/dashboard/sales/pos" : "/login"
  }, [accessToken, isAuthenticated, mounted, refreshToken])

  return (
    <div className={styles.container}>
      <div className={styles.loader}>
        <div className={styles.spinner} />
        <span className={styles.text}>Cargando...</span>
      </div>
    </div>
  )
}