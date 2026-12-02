"use client"

import { useEffect } from "react"
import { usePathname } from "next/navigation"
import { isTauri } from "@tauri-apps/api/core"
import { useHydrated } from "@/src/shared/hooks/useHydrated"
import { useUpdaterStore } from "../store/updater.store"
import { UpdateBanner } from "./UpdateBanner"
import { UpdateDialog } from "./UpdateDialog"

export function UpdaterManager() {
  const mounted = useHydrated()
  const pathname = usePathname()
  const checkOnStartup = useUpdaterStore((state) => state.checkOnStartup)

  useEffect(() => {
    if (!mounted || !isTauri()) {
      return
    }
    if (pathname === "/") {
      return
    }
    void checkOnStartup(pathname)
  }, [mounted, pathname, checkOnStartup])

  if (!mounted || !isTauri()) {
    return null
  }

  return (
    <>
      <UpdateBanner />
      <UpdateDialog />
    </>
  )
}
