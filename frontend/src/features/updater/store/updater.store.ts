"use client"

import { create } from "zustand"
import { toast } from "sonner"
import {
  createTauriUpdaterRuntime,
  createUpdaterController,
} from "../services/updater.service.ts"
import type { UpdaterState } from "../types/updater.types.ts"

interface UpdaterStoreActions {
  checkOnStartup: (pathname?: string) => Promise<UpdaterState>
  checkManually: () => Promise<UpdaterState>
  openDialog: () => void
  closeDialog: () => void
  deferUpdate: () => void
  dismissBanner: () => void
  installAvailableUpdate: () => Promise<boolean>
  relaunchApp: () => Promise<void>
}

export type UpdaterStore = UpdaterState & UpdaterStoreActions

const controller = createUpdaterController(createTauriUpdaterRuntime())

export const useUpdaterStore = create<UpdaterStore>()(() => ({
  ...controller.getState(),
  checkOnStartup: (pathname?: string) => controller.checkOnStartup(pathname),
  checkManually: async () => {
    const nextState = await controller.checkManually()
    if (nextState.status === "up-to-date") {
      toast.success("PosEngine está actualizado", {
        description: "Ya tenés la última versión instalada.",
      })
    } else if (nextState.status === "error" && nextState.errorPhase === "check") {
      toast.error("No se pudieron buscar actualizaciones", {
        description: nextState.errorMessage ?? "Intentá nuevamente más tarde.",
      })
    }
    return nextState
  },
  openDialog: () => controller.openDialog(),
  closeDialog: () => controller.closeDialog(),
  deferUpdate: () => controller.deferUpdate(),
  dismissBanner: () => controller.dismissBanner(),
  installAvailableUpdate: () => controller.installAvailableUpdate(),
  relaunchApp: () => controller.relaunchApp(),
}))

controller.subscribe(() => {
  useUpdaterStore.setState(controller.getState())
})
