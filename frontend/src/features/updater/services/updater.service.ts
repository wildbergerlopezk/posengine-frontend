import type {
  UpdaterCheckOptions,
  UpdaterController,
  UpdaterRuntime,
  UpdaterSessionStorage,
  UpdaterState,
  UpdaterStatus,
  UpdaterUpdateHandle,
} from "../types/updater.types.ts"
import {
  createInitialDownloadProgress,
  getUpdaterErrorMessage,
  reduceDownloadProgress,
} from "../utils/updater.utils.ts"

export const UPDATER_SESSION_CHECKED_KEY = "posengine_updater_auto_checked"

const ACTIVE_INSTALL_STATUSES = new Set<UpdaterStatus>([
  "downloading",
  "preparing",
  "installing",
  "relaunching",
])

function getBrowserSessionStorageSafely(): UpdaterSessionStorage | null {
  try {
    if (typeof globalThis === "undefined") return null
    const candidate = (globalThis as { sessionStorage?: unknown }).sessionStorage
    if (
      candidate !== null
      && typeof candidate === "object"
      && typeof (candidate as UpdaterSessionStorage).getItem === "function"
      && typeof (candidate as UpdaterSessionStorage).setItem === "function"
    ) {
      return candidate as UpdaterSessionStorage
    }
    return null
  } catch {
    return null
  }
}

export function createTauriUpdaterRuntime(): UpdaterRuntime {
  return {
    isTauri: () => Boolean((globalThis as { isTauri?: unknown }).isTauri),
    checkForUpdate: async () => {
      const { check } = await import("@tauri-apps/plugin-updater")
      return check()
    },
    prepareForUpdate: async () => {
      const { invoke } = await import("@tauri-apps/api/core")
      await invoke<void>("prepare_for_update")
    },
    relaunch: async () => {
      const { relaunch } = await import("@tauri-apps/plugin-process")
      await relaunch()
    },
    getSessionStorage: getBrowserSessionStorageSafely,
  }
}

async function closeUpdateSafely(handle: UpdaterUpdateHandle | null): Promise<void> {
  if (!handle || typeof handle.close !== "function") {
    return
  }

  try {
    await handle.close()
  } catch {
    // Ignore close errors so cleanup never breaks updater transitions
  }
}

function createInitialState(supported: boolean): UpdaterState {
  return {
    supported,
    status: supported ? "idle" : "unavailable",
    checkSource: null,
    availableVersion: null,
    currentVersion: null,
    releaseNotes: null,
    releaseDate: null,
    dialogOpen: false,
    bannerDismissed: false,
    dismissedVersion: null,
    requiresRestart: false,
    progress: null,
    errorMessage: null,
    errorPhase: null,
  }
}

export function createUpdaterController(runtime: UpdaterRuntime): UpdaterController {
  let state: UpdaterState = createInitialState(runtime.isTauri())
  let pendingUpdate: UpdaterUpdateHandle | null = null
  let inFlightCheck: Promise<UpdaterState> | null = null
  let inFlightManual = false
  let startupCheckAttempted = false
  let disposed = false
  const listeners = new Set<() => void>()

  const notify = () => {
    for (const listener of listeners) {
      listener()
    }
  }

  const setState = (patch: Partial<UpdaterState>) => {
    state = { ...state, ...patch }
    notify()
  }

  const readSessionStorage = (): UpdaterSessionStorage | null => {
    if (typeof runtime.getSessionStorage !== "function") {
      return null
    }
    try {
      return runtime.getSessionStorage()
    } catch {
      return null
    }
  }

  const markUnavailable = (): UpdaterState => {
    if (state.supported || state.status !== "unavailable") {
      setState(createInitialState(false))
    }
    return state
  }

  const runCheck = (manual: boolean): Promise<UpdaterState> => {
    if (inFlightCheck) {
      if (manual && !inFlightManual) {
        inFlightManual = true
        if (!disposed && state.status === "checking" && state.checkSource !== "manual") {
          setState({ checkSource: "manual" })
        }
      }
      return inFlightCheck
    }

    if (disposed || state.requiresRestart || ACTIVE_INSTALL_STATUSES.has(state.status)) {
      return Promise.resolve(state)
    }

    inFlightManual = manual
    setState({
      supported: true,
      status: "checking",
      checkSource: manual ? "manual" : "auto",
      errorMessage: null,
      errorPhase: null,
    })

    const promise = (async (): Promise<UpdaterState> => {
      try {
        const nextUpdate = await runtime.checkForUpdate()

        if (disposed) {
          await closeUpdateSafely(nextUpdate)
          return state
        }

        if (!nextUpdate) {
          const previous = pendingUpdate
          pendingUpdate = null
          await closeUpdateSafely(previous)

          if (disposed) {
            return state
          }

          const checkSource = inFlightManual ? "manual" : "auto"
          setState({
            supported: true,
            status: "up-to-date",
            checkSource,
            availableVersion: null,
            currentVersion: null,
            releaseNotes: null,
            releaseDate: null,
            dialogOpen: false,
            bannerDismissed: false,
            dismissedVersion: null,
            requiresRestart: false,
            progress: null,
            errorMessage: null,
            errorPhase: null,
          })
          return state
        }

        const previous = pendingUpdate
        pendingUpdate = nextUpdate
        if (previous && previous !== nextUpdate) {
          await closeUpdateSafely(previous)
        }

        if (disposed) {
          if (pendingUpdate === nextUpdate) {
            pendingUpdate = null
            await closeUpdateSafely(nextUpdate)
          }
          return state
        }

        const isManual = inFlightManual
        setState({
          supported: true,
          status: "available",
          checkSource: isManual ? "manual" : "auto",
          availableVersion: nextUpdate.version,
          currentVersion: nextUpdate.currentVersion ?? null,
          releaseNotes: nextUpdate.body ?? null,
          releaseDate: nextUpdate.date ?? null,
          dialogOpen: isManual,
          bannerDismissed: false,
          dismissedVersion: null,
          requiresRestart: false,
          progress: null,
          errorMessage: null,
          errorPhase: null,
        })
        return state
      } catch (error) {
        if (disposed) {
          return state
        }

        const previous = pendingUpdate
        pendingUpdate = null
        await closeUpdateSafely(previous)

        if (disposed) {
          return state
        }

        const isManual = inFlightManual
        setState({
          supported: true,
          status: "error",
          checkSource: isManual ? "manual" : "auto",
          availableVersion: null,
          currentVersion: null,
          releaseNotes: null,
          releaseDate: null,
          dialogOpen: false,
          bannerDismissed: isManual ? state.bannerDismissed : true,
          dismissedVersion: null,
          requiresRestart: false,
          progress: null,
          errorMessage: getUpdaterErrorMessage(error, "check"),
          errorPhase: "check",
        })
        return state
      } finally {
        inFlightCheck = null
        inFlightManual = false
      }
    })()

    inFlightCheck = promise
    return promise
  }

  const checkOnStartup = async (pathname?: string): Promise<UpdaterState> => {
    if (disposed) {
      return state
    }

    if (!runtime.isTauri()) {
      return markUnavailable()
    }

    if (pathname === "/") {
      return state
    }

    if (state.requiresRestart || ACTIVE_INSTALL_STATUSES.has(state.status)) {
      return state
    }

    if (startupCheckAttempted) {
      return inFlightCheck ?? state
    }

    const storage = readSessionStorage()
    let alreadyCheckedInSession = false
    try {
      alreadyCheckedInSession = storage?.getItem(UPDATER_SESSION_CHECKED_KEY) === "1"
    } catch {
      alreadyCheckedInSession = false
    }

    if (alreadyCheckedInSession) {
      startupCheckAttempted = true
      return state
    }

    startupCheckAttempted = true
    try {
      storage?.setItem(UPDATER_SESSION_CHECKED_KEY, "1")
    } catch {
      // Ignore storage quota / privacy mode failures
    }

    return runCheck(false)
  }

  const checkManually = async (): Promise<UpdaterState> => {
    if (disposed) {
      return state
    }

    if (!runtime.isTauri()) {
      return markUnavailable()
    }

    if (state.requiresRestart || ACTIVE_INSTALL_STATUSES.has(state.status)) {
      return state
    }

    return runCheck(true)
  }

  const checkForUpdates = async (options?: UpdaterCheckOptions): Promise<UpdaterState> => {
    if (options?.manual) {
      return checkManually()
    }
    return checkOnStartup(options?.pathname)
  }

  const openDialog = () => {
    if (disposed || !runtime.isTauri()) {
      return
    }
    if (state.status === "error" && state.errorPhase === "check") {
      return
    }
    if (
      pendingUpdate !== null
      || state.availableVersion !== null
      || ACTIVE_INSTALL_STATUSES.has(state.status)
      || state.requiresRestart
    ) {
      setState({ dialogOpen: true })
    }
  }

  const closeDialog = () => {
    if (disposed || ACTIVE_INSTALL_STATUSES.has(state.status)) {
      return
    }
    setState({ dialogOpen: false })
  }

  const deferUpdate = () => {
    if (disposed || ACTIVE_INSTALL_STATUSES.has(state.status)) {
      return
    }
    setState({
      dialogOpen: false,
      bannerDismissed: true,
      dismissedVersion: state.availableVersion,
    })
  }

  const dismissBanner = () => {
    if (disposed) {
      return
    }
    setState({
      bannerDismissed: true,
      dismissedVersion: state.availableVersion,
    })
  }

  const installAvailableUpdate = async (): Promise<boolean> => {
    if (disposed) {
      return false
    }

    if (!runtime.isTauri()) {
      markUnavailable()
      return false
    }

    if (state.requiresRestart) {
      return false
    }

    const activeUpdate = pendingUpdate
    if (!activeUpdate || ACTIVE_INSTALL_STATUSES.has(state.status) || inFlightCheck !== null) {
      return false
    }

    setState({
      status: "downloading",
      dialogOpen: true,
      progress: createInitialDownloadProgress(),
      errorMessage: null,
      errorPhase: null,
      requiresRestart: false,
    })

    try {
      await activeUpdate.download((event) => {
        if (disposed) {
          return
        }
        const nextProgress = reduceDownloadProgress(
          state.progress ?? createInitialDownloadProgress(),
          event,
        )
        setState({ progress: nextProgress })
      })
    } catch (error) {
      if (disposed) {
        return false
      }
      setState({
        status: "error",
        errorMessage: getUpdaterErrorMessage(error, "download"),
        errorPhase: "download",
        requiresRestart: false,
      })
      return false
    }

    if (disposed) {
      return false
    }

    setState({ status: "preparing" })

    try {
      await runtime.prepareForUpdate()
    } catch (error) {
      if (disposed) {
        return false
      }
      setState({
        status: "error",
        errorMessage: getUpdaterErrorMessage(error, "prepare"),
        errorPhase: "prepare",
        requiresRestart: true,
      })
      return false
    }

    if (disposed) {
      return false
    }

    setState({ status: "installing" })

    try {
      await activeUpdate.install()
    } catch (error) {
      if (disposed) {
        return false
      }
      setState({
        status: "error",
        errorMessage: getUpdaterErrorMessage(error, "install"),
        errorPhase: "install",
        requiresRestart: true,
      })
      return false
    }

    if (disposed) {
      return false
    }

    setState({ status: "relaunching" })

    try {
      await runtime.relaunch()
      return true
    } catch (error) {
      if (disposed) {
        return false
      }
      setState({
        status: "error",
        errorMessage: getUpdaterErrorMessage(error, "relaunch"),
        errorPhase: "relaunch",
        requiresRestart: true,
      })
      return false
    }
  }

  const relaunchApp = async (): Promise<void> => {
    if (disposed || !runtime.isTauri()) {
      return
    }
    try {
      await runtime.relaunch()
    } catch (error) {
      if (disposed) {
        return
      }
      setState({
        status: "error",
        errorMessage: getUpdaterErrorMessage(error, "relaunch"),
        errorPhase: "relaunch",
        requiresRestart: true,
      })
    }
  }

  const dispose = async (): Promise<void> => {
    disposed = true
    const previous = pendingUpdate
    pendingUpdate = null
    await closeUpdateSafely(previous)
    listeners.clear()
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      if (disposed) {
        return () => {}
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    checkOnStartup,
    checkManually,
    checkForUpdates,
    openDialog,
    closeDialog,
    deferUpdate,
    dismissBanner,
    installAvailableUpdate,
    relaunchApp,
    dispose,
  }
}

export const createUpdaterService = createUpdaterController
