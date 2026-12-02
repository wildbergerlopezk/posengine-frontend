import assert from "node:assert/strict"
import test from "node:test"
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks"
import {
  createTauriUpdaterRuntime,
  createUpdaterController,
  createUpdaterService,
  UPDATER_SESSION_CHECKED_KEY,
} from "../src/features/updater/services/updater.service.ts"
import {
  calculateProgressPercent,
  createInitialDownloadProgress,
  formatBytes,
  formatUpdateDate,
  getUpdaterErrorMessage,
  reduceDownloadProgress,
} from "../src/features/updater/utils/updater.utils.ts"

function createMemorySessionStorage() {
  const store = new Map()
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value)
    },
  }
}

function createFakeUpdate(overrides = {}) {
  let closeCalls = 0
  let downloadCalls = 0
  let installCalls = 0

  return {
    currentVersion: "0.1.0",
    version: "0.2.0",
    date: "2026-12-02T10:00:00Z",
    body: "Correcciones de caja y rendimiento",
    get closeCalls() {
      return closeCalls
    },
    get downloadCalls() {
      return downloadCalls
    },
    get installCalls() {
      return installCalls
    },
    async download(onEvent) {
      downloadCalls += 1
      if (overrides.onDownload) {
        await overrides.onDownload(onEvent)
        return
      }
      onEvent?.({ event: "Started", data: { contentLength: 200 } })
      onEvent?.({ event: "Progress", data: { chunkLength: 100 } })
      onEvent?.({ event: "Progress", data: { chunkLength: 100 } })
      onEvent?.({ event: "Finished" })
    },
    async install() {
      installCalls += 1
      if (overrides.onInstall) {
        await overrides.onInstall()
      }
    },
    async close() {
      closeCalls += 1
      if (overrides.onClose) {
        await overrides.onClose()
      }
    },
    ...overrides.metadata,
  }
}

test("non-Tauri environment returns unavailable and performs zero runtime calls", async () => {
  let checkCalls = 0
  let prepareCalls = 0
  let relaunchCalls = 0

  const controller = createUpdaterService({
    isTauri: () => false,
    checkForUpdate: async () => {
      checkCalls += 1
      return null
    },
    prepareForUpdate: async () => {
      prepareCalls += 1
    },
    relaunch: async () => {
      relaunchCalls += 1
    },
  })

  assert.equal(controller.getState().supported, false)
  assert.equal(controller.getState().status, "unavailable")

  const startupState = await controller.checkOnStartup("/dashboard")
  assert.equal(startupState.status, "unavailable")

  const manualState = await controller.checkManually()
  assert.equal(manualState.status, "unavailable")

  controller.openDialog()
  assert.equal(controller.getState().dialogOpen, false)

  const installed = await controller.installAvailableUpdate()
  assert.equal(installed, false)

  assert.equal(checkCalls, 0)
  assert.equal(prepareCalls, 0)
  assert.equal(relaunchCalls, 0)
})

test("startup auto-check skips root redirect route '/', runs once per sessionStorage, and ignores offline errors silently", async () => {
  const sessionStorage = createMemorySessionStorage()
  let checkCalls = 0

  const runtime = {
    isTauri: () => true,
    getSessionStorage: () => sessionStorage,
    checkForUpdate: async () => {
      checkCalls += 1
      throw new Error("Network offline: failed to connect")
    },
    prepareForUpdate: async () => {},
    relaunch: async () => {},
  }

  const controller = createUpdaterController(runtime)

  // Redirect route "/" must be skipped without consuming session guard
  const rootState = await controller.checkOnStartup("/")
  assert.equal(rootState.status, "idle")
  assert.equal(checkCalls, 0)
  assert.equal(sessionStorage.getItem(UPDATER_SESSION_CHECKED_KEY), null)

  // Concurrent startup checks on /dashboard coalesce into a single network check
  const [first, second] = await Promise.all([
    controller.checkOnStartup("/dashboard"),
    controller.checkOnStartup("/dashboard/sales"),
  ])

  assert.equal(checkCalls, 1)
  assert.equal(sessionStorage.getItem(UPDATER_SESSION_CHECKED_KEY), "1")
  assert.equal(first.status, "error")
  assert.equal(first.checkSource, "auto")
  assert.equal(first.dialogOpen, false)
  assert.equal(first.bannerDismissed, true)
  assert.equal(second.status, "error")

  // A new controller in the same browser session respects sessionStorage once-guard
  const secondController = createUpdaterController(runtime)
  await secondController.checkOnStartup("/dashboard")
  assert.equal(checkCalls, 1)
})

test("startup auto-check surfaces non-blocking banner without opening modal dialog", async () => {
  const update = createFakeUpdate()
  const controller = createUpdaterController({
    isTauri: () => true,
    getSessionStorage: () => createMemorySessionStorage(),
    checkForUpdate: async () => update,
    prepareForUpdate: async () => {},
    relaunch: async () => {},
  })

  const state = await controller.checkOnStartup("/dashboard/sales")

  assert.equal(state.status, "available")
  assert.equal(state.checkSource, "auto")
  assert.equal(state.availableVersion, "0.2.0")
  assert.equal(state.currentVersion, "0.1.0")
  assert.equal(state.bannerDismissed, false)
  assert.equal(state.dialogOpen, false)
})

test("manual check overrides prior dismissal and handles available, up-to-date, and error outcomes", async () => {
  const firstUpdate = createFakeUpdate({ metadata: { version: "0.2.0" } })
  const secondUpdate = createFakeUpdate({ metadata: { version: "0.3.0" } })

  let mode = "first"
  const controller = createUpdaterController({
    isTauri: () => true,
    getSessionStorage: () => createMemorySessionStorage(),
    checkForUpdate: async () => {
      if (mode === "first") return firstUpdate
      if (mode === "second") return secondUpdate
      if (mode === "none") return null
      throw new Error("Connection timed out")
    },
    prepareForUpdate: async () => {},
    relaunch: async () => {},
  })

  await controller.checkOnStartup("/dashboard")
  controller.deferUpdate()
  assert.equal(controller.getState().bannerDismissed, true)
  assert.equal(controller.getState().dismissedVersion, "0.2.0")
  assert.equal(controller.getState().dialogOpen, false)

  // Manual check with newer update opens dialog, clears dismissal, and closes superseded Update
  mode = "second"
  const availableState = await controller.checkManually()
  assert.equal(availableState.status, "available")
  assert.equal(availableState.checkSource, "manual")
  assert.equal(availableState.availableVersion, "0.3.0")
  assert.equal(availableState.dialogOpen, true)
  assert.equal(availableState.dismissedVersion, null)
  assert.equal(firstUpdate.closeCalls, 1)

  // Manual check returning null closes pending Update and reports up-to-date
  mode = "none"
  const upToDateState = await controller.checkManually()
  assert.equal(upToDateState.status, "up-to-date")
  assert.equal(upToDateState.availableVersion, null)
  assert.equal(upToDateState.dialogOpen, false)
  assert.equal(secondUpdate.closeCalls, 1)

  // Manual check error reports manual error state without throwing
  mode = "error"
  const errorState = await controller.checkManually()
  assert.equal(errorState.status, "error")
  assert.equal(errorState.checkSource, "manual")
  assert.equal(errorState.errorPhase, "check")
  assert.match(errorState.errorMessage ?? "", /conexión/i)
})

test("progress math computes accurate percentage for known contentLength and clamps overflow", () => {
  assert.equal(calculateProgressPercent(50, 200), 25)
  assert.equal(calculateProgressPercent(260, 200), 100)
  assert.equal(calculateProgressPercent(-10, 200), 0)

  let progress = createInitialDownloadProgress()
  progress = reduceDownloadProgress(progress, {
    event: "Started",
    data: { contentLength: 200 },
  })
  assert.deepEqual(progress, {
    downloadedBytes: 0,
    totalBytes: 200,
    percent: 0,
    indeterminate: false,
    finished: false,
  })

  progress = reduceDownloadProgress(progress, {
    event: "Progress",
    data: { chunkLength: 50 },
  })
  assert.equal(progress.downloadedBytes, 50)
  assert.equal(progress.percent, 25)

  progress = reduceDownloadProgress(progress, {
    event: "Progress",
    data: { chunkLength: 180 },
  })
  assert.equal(progress.downloadedBytes, 230)
  assert.equal(progress.percent, 100)

  progress = reduceDownloadProgress(progress, { event: "Finished" })
  assert.equal(progress.finished, true)
  assert.equal(progress.percent, 100)
  assert.equal(progress.indeterminate, false)
})

test("progress math handles missing or zero contentLength without NaN and formats helpers safely", () => {
  assert.equal(calculateProgressPercent(1024, null), null)
  assert.equal(calculateProgressPercent(1024, 0), null)
  assert.equal(calculateProgressPercent(1024, undefined), null)

  for (const startedEvent of [
    { event: "Started", data: {} },
    { event: "Started", data: { contentLength: 0 } },
  ]) {
    let progress = createInitialDownloadProgress()
    progress = reduceDownloadProgress(progress, startedEvent)
    assert.equal(progress.totalBytes, null)
    assert.equal(progress.percent, null)
    assert.equal(progress.indeterminate, true)

    progress = reduceDownloadProgress(progress, {
      event: "Progress",
      data: { chunkLength: 1024 },
    })
    assert.equal(progress.downloadedBytes, 1024)
    assert.equal(progress.totalBytes, null)
    assert.equal(progress.percent, null)
    assert.equal(progress.indeterminate, true)
    assert.equal(Number.isNaN(progress.downloadedBytes), false)

    progress = reduceDownloadProgress(progress, { event: "Finished" })
    assert.equal(progress.finished, true)
    assert.equal(progress.percent, 100)
    assert.equal(progress.indeterminate, false)
  }

  assert.equal(formatBytes(0), "0 B")
  assert.equal(formatBytes(512), "512 B")
  assert.equal(formatBytes(1024), "1.0 KB")
  assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB")
  assert.equal(formatUpdateDate(""), null)
  assert.equal(formatUpdateDate("not-a-date"), null)
  assert.ok(formatUpdateDate("2026-12-02T10:00:00Z"))
  assert.match(getUpdaterErrorMessage(new Error("minisign verify failed"), "download"), /firma digital/i)
})

test("deferring update keeps update available and allows installing later without premature shutdown", async () => {
  let prepareCalls = 0
  let relaunchCalls = 0
  const update = createFakeUpdate()

  const controller = createUpdaterController({
    isTauri: () => true,
    checkForUpdate: async () => update,
    prepareForUpdate: async () => {
      prepareCalls += 1
    },
    relaunch: async () => {
      relaunchCalls += 1
    },
  })

  await controller.checkManually()
  assert.equal(controller.getState().dialogOpen, true)

  controller.deferUpdate()
  assert.equal(controller.getState().dialogOpen, false)
  assert.equal(controller.getState().bannerDismissed, true)
  assert.equal(controller.getState().status, "available")
  assert.equal(prepareCalls, 0)
  assert.equal(update.downloadCalls, 0)
  assert.equal(update.installCalls, 0)
  assert.equal(update.closeCalls, 0)
  assert.equal(relaunchCalls, 0)

  const ok = await controller.installAvailableUpdate()
  assert.equal(ok, true)
  assert.equal(update.downloadCalls, 1)
  assert.equal(prepareCalls, 1)
  assert.equal(update.installCalls, 1)
  assert.equal(relaunchCalls, 1)
})

test("confirming install enforces strict order: download -> prepare_for_update -> install -> relaunch", async () => {
  const callLog = []
  const statusHistory = []

  const update = createFakeUpdate({
    onDownload: async (onEvent) => {
      callLog.push("download")
      onEvent?.({ event: "Started", data: { contentLength: 100 } })
      onEvent?.({ event: "Progress", data: { chunkLength: 100 } })
      onEvent?.({ event: "Finished" })
    },
    onInstall: async () => {
      callLog.push("install")
    },
  })

  const controller = createUpdaterController({
    isTauri: () => true,
    checkForUpdate: async () => update,
    prepareForUpdate: async () => {
      callLog.push("prepare_for_update")
    },
    relaunch: async () => {
      callLog.push("relaunch")
    },
  })

  controller.subscribe(() => {
    const nextStatus = controller.getState().status
    if (statusHistory[statusHistory.length - 1] !== nextStatus) {
      statusHistory.push(nextStatus)
    }
  })

  await controller.checkManually()
  const ok = await controller.installAvailableUpdate()

  assert.equal(ok, true)
  assert.deepEqual(callLog, ["download", "prepare_for_update", "install", "relaunch"])
  assert.deepEqual(statusHistory, [
    "checking",
    "available",
    "downloading",
    "preparing",
    "installing",
    "relaunching",
  ])
})

test("download failure aborts fail-closed before prepare_for_update, install, or relaunch and allows retry", async () => {
  let prepareCalls = 0
  let relaunchCalls = 0
  let shouldFailDownload = true

  const update = createFakeUpdate({
    onDownload: async (onEvent) => {
      if (shouldFailDownload) {
        throw new Error("checksum mismatch")
      }
      onEvent?.({ event: "Started", data: { contentLength: 100 } })
      onEvent?.({ event: "Finished" })
    },
  })

  const controller = createUpdaterController({
    isTauri: () => true,
    checkForUpdate: async () => update,
    prepareForUpdate: async () => {
      prepareCalls += 1
    },
    relaunch: async () => {
      relaunchCalls += 1
    },
  })

  await controller.checkManually()
  const firstAttempt = await controller.installAvailableUpdate()

  assert.equal(firstAttempt, false)
  assert.equal(controller.getState().status, "error")
  assert.equal(controller.getState().errorPhase, "download")
  assert.equal(controller.getState().requiresRestart, false)
  assert.match(controller.getState().errorMessage ?? "", /checksum mismatch/)
  assert.equal(prepareCalls, 0)
  assert.equal(update.installCalls, 0)
  assert.equal(relaunchCalls, 0)

  // Modal remains recoverable and can retry download -> prepare -> install -> relaunch
  shouldFailDownload = false
  const retryAttempt = await controller.installAvailableUpdate()
  assert.equal(retryAttempt, true)
  assert.equal(prepareCalls, 1)
  assert.equal(update.installCalls, 1)
  assert.equal(relaunchCalls, 1)
})

test("prepare_for_update failure aborts before install and relaunch and flags requiresRestart", async () => {
  let relaunchCalls = 0
  const update = createFakeUpdate()

  const controller = createUpdaterController({
    isTauri: () => true,
    checkForUpdate: async () => update,
    prepareForUpdate: async () => {
      throw new Error("supervisor shutdown failed")
    },
    relaunch: async () => {
      relaunchCalls += 1
    },
  })

  await controller.checkManually()
  const ok = await controller.installAvailableUpdate()

  assert.equal(ok, false)
  assert.equal(controller.getState().status, "error")
  assert.equal(controller.getState().errorPhase, "prepare")
  assert.equal(controller.getState().requiresRestart, true)
  assert.equal(update.downloadCalls, 1)
  assert.equal(update.installCalls, 0)
  assert.equal(relaunchCalls, 0)
})

test("install failure aborts before relaunch, flags requiresRestart, and close() runs on dispose", async () => {
  let relaunchCalls = 0
  const update = createFakeUpdate({
    onInstall: async () => {
      throw new Error("NSIS launch denied")
    },
  })

  const controller = createUpdaterController({
    isTauri: () => true,
    checkForUpdate: async () => update,
    prepareForUpdate: async () => {},
    relaunch: async () => {
      relaunchCalls += 1
    },
  })

  await controller.checkManually()
  const ok = await controller.installAvailableUpdate()

  assert.equal(ok, false)
  assert.equal(controller.getState().status, "error")
  assert.equal(controller.getState().errorPhase, "install")
  assert.equal(controller.getState().requiresRestart, true)
  assert.equal(relaunchCalls, 0)

  await controller.dispose()
  assert.equal(update.closeCalls, 1)
})

test("Layer 2: createTauriUpdaterRuntime reports unavailable outside Tauri with zero IPC calls", async () => {
  const originalWindow = globalThis.window
  const originalIsTauri = globalThis.isTauri

  try {
    delete globalThis.isTauri
    const controller = createUpdaterController(createTauriUpdaterRuntime())
    const state = await controller.checkManually()
    assert.equal(state.supported, false)
    assert.equal(state.status, "unavailable")
  } finally {
    if (originalIsTauri === undefined) delete globalThis.isTauri
    else globalThis.isTauri = originalIsTauri
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

test("Layer 2: createTauriUpdaterRuntime executes real Tauri plugin-updater, Channel, prepare_for_update, install, relaunch, and close via mockIPC", async () => {
  const originalWindow = globalThis.window
  const originalIsTauri = globalThis.isTauri
  const ipcLog = []
  let checkCount = 0

  try {
    globalThis.window = globalThis
    globalThis.isTauri = true

    mockIPC((cmd, args) => {
      ipcLog.push({ cmd, args })

      if (cmd === "plugin:updater|check") {
        checkCount += 1
        if (checkCount === 1) {
          return {
            rid: 101,
            currentVersion: "0.1.0",
            version: "0.2.0",
            date: "2026-12-01T00:00:00Z",
            body: "Primera versión",
            rawJson: { version: "0.2.0" },
          }
        }
        return {
          rid: 102,
          currentVersion: "0.1.0",
          version: "0.3.0",
          date: "2026-12-02T00:00:00Z",
          body: "Versión con mejoras offline",
          rawJson: { version: "0.3.0" },
        }
      }

      if (cmd === "plugin:updater|download") {
        const channelRef = args?.onEvent
        const channelId =
          typeof channelRef === "string" && channelRef.startsWith("__CHANNEL__:")
            ? Number(channelRef.slice("__CHANNEL__:".length))
            : channelRef?.id

        globalThis.window.__TAURI_INTERNALS__.runCallback(channelId, {
          index: 0,
          message: { event: "Started", data: { contentLength: 1000 } },
        })
        globalThis.window.__TAURI_INTERNALS__.runCallback(channelId, {
          index: 1,
          message: { event: "Progress", data: { chunkLength: 400 } },
        })
        globalThis.window.__TAURI_INTERNALS__.runCallback(channelId, {
          index: 2,
          message: { event: "Progress", data: { chunkLength: 600 } },
        })
        globalThis.window.__TAURI_INTERNALS__.runCallback(channelId, {
          index: 3,
          message: { event: "Finished" },
        })
        globalThis.window.__TAURI_INTERNALS__.runCallback(channelId, {
          index: 4,
          end: true,
        })
        return 202
      }

      if (cmd === "prepare_for_update") {
        return null
      }

      if (cmd === "plugin:updater|install") {
        return null
      }

      if (cmd === "plugin:process|restart") {
        return null
      }

      if (cmd === "plugin:resources|close") {
        return null
      }

      throw new Error(`Unexpected IPC command: ${cmd}`)
    })

    const controller = createUpdaterController(createTauriUpdaterRuntime())

    // First check returns rid 101; second check supersedes it and closes rid 101
    const firstState = await controller.checkManually()
    assert.equal(firstState.status, "available")
    assert.equal(firstState.availableVersion, "0.2.0")

    const secondState = await controller.checkManually()
    assert.equal(secondState.status, "available")
    assert.equal(secondState.availableVersion, "0.3.0")

    const ok = await controller.installAvailableUpdate()
    assert.equal(ok, true)
    assert.deepEqual(controller.getState().progress, {
      downloadedBytes: 1000,
      totalBytes: 1000,
      percent: 100,
      indeterminate: false,
      finished: true,
    })

    assert.deepEqual(
      ipcLog.map((entry) => entry.cmd),
      [
        "plugin:updater|check",
        "plugin:updater|check",
        "plugin:resources|close",
        "plugin:updater|download",
        "prepare_for_update",
        "plugin:updater|install",
        "plugin:process|restart",
      ],
    )

    const closeEntry = ipcLog.find((entry) => entry.cmd === "plugin:resources|close")
    assert.equal(closeEntry?.args?.rid, 101)

    const installEntry = ipcLog.find((entry) => entry.cmd === "plugin:updater|install")
    assert.equal(installEntry?.args?.updateRid, 102)
    assert.equal(installEntry?.args?.bytesRid, 202)
  } finally {
    clearMocks()
    if (originalIsTauri === undefined) delete globalThis.isTauri
    else globalThis.isTauri = originalIsTauri
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

test("EDGE 2: manual check joining an in-flight startup check coalesces and upgrades outcome to manual", async () => {
  let resolveCheck
  let rejectCheck
  let checkCalls = 0
  const update = createFakeUpdate({ metadata: { version: "0.2.0" } })

  // Outcome A: available update opens dialog because manual check joined
  const availableController = createUpdaterController({
    isTauri: () => true,
    getSessionStorage: () => createMemorySessionStorage(),
    checkForUpdate: async () => {
      checkCalls += 1
      return new Promise((resolve) => {
        resolveCheck = resolve
      })
    },
    prepareForUpdate: async () => {},
    relaunch: async () => {},
  })

  const autoAvailable = availableController.checkOnStartup("/dashboard")
  const manualAvailable = availableController.checkManually()
  assert.equal(checkCalls, 1)

  resolveCheck(update)
  const [autoAvailableState, manualAvailableState] = await Promise.all([
    autoAvailable,
    manualAvailable,
  ])
  assert.equal(manualAvailableState.status, "available")
  assert.equal(manualAvailableState.checkSource, "manual")
  assert.equal(manualAvailableState.dialogOpen, true)
  assert.equal(autoAvailableState.checkSource, "manual")
  assert.equal(autoAvailableState.dialogOpen, true)
  assert.equal(availableController.getState().dialogOpen, true)

  // Outcome B: up-to-date via checkForUpdates({ manual: true }) preserves manual source
  let upToDateCalls = 0
  const upToDateController = createUpdaterController({
    isTauri: () => true,
    getSessionStorage: () => createMemorySessionStorage(),
    checkForUpdate: async () => {
      upToDateCalls += 1
      return new Promise((resolve) => {
        resolveCheck = resolve
      })
    },
    prepareForUpdate: async () => {},
    relaunch: async () => {},
  })

  const autoUpToDate = upToDateController.checkForUpdates({ pathname: "/dashboard" })
  const manualUpToDate = upToDateController.checkForUpdates({ manual: true })
  assert.equal(upToDateCalls, 1)

  resolveCheck(null)
  const [, manualUpToDateState] = await Promise.all([autoUpToDate, manualUpToDate])
  assert.equal(manualUpToDateState.status, "up-to-date")
  assert.equal(manualUpToDateState.checkSource, "manual")
  assert.equal(manualUpToDateState.dialogOpen, false)

  // Outcome C: error preserves manual checkSource
  let errorCalls = 0
  const errorController = createUpdaterController({
    isTauri: () => true,
    getSessionStorage: () => createMemorySessionStorage(),
    checkForUpdate: async () => {
      errorCalls += 1
      return new Promise((_, reject) => {
        rejectCheck = reject
      })
    },
    prepareForUpdate: async () => {},
    relaunch: async () => {},
  })

  const autoError = errorController.checkOnStartup("/dashboard")
  const manualError = errorController.checkManually()
  assert.equal(errorCalls, 1)

  rejectCheck(new Error("Connection timed out"))
  const [, manualErrorState] = await Promise.all([autoError, manualError])
  assert.equal(manualErrorState.status, "error")
  assert.equal(manualErrorState.errorPhase, "check")
  assert.equal(manualErrorState.checkSource, "manual")
  assert.equal(manualErrorState.dialogOpen, false)
})

test("EDGE 4: installAvailableUpdate refuses to re-run after prepare or install failure sets requiresRestart", async () => {
  // Case A: prepare_for_update failure
  let prepareCalls = 0
  let relaunchCalls = 0
  const prepareFailUpdate = createFakeUpdate()
  const prepareController = createUpdaterController({
    isTauri: () => true,
    checkForUpdate: async () => prepareFailUpdate,
    prepareForUpdate: async () => {
      prepareCalls += 1
      throw new Error("supervisor shutdown failed")
    },
    relaunch: async () => {
      relaunchCalls += 1
    },
  })

  await prepareController.checkManually()
  assert.equal(await prepareController.installAvailableUpdate(), false)
  assert.equal(prepareController.getState().requiresRestart, true)
  assert.equal(prepareController.getState().errorPhase, "prepare")

  const retryAfterPrepare = await prepareController.installAvailableUpdate()
  assert.equal(retryAfterPrepare, false)
  assert.equal(prepareFailUpdate.downloadCalls, 1)
  assert.equal(prepareCalls, 1)
  assert.equal(prepareFailUpdate.installCalls, 0)
  assert.equal(relaunchCalls, 0)
  assert.equal(prepareController.getState().status, "error")
  assert.equal(prepareController.getState().errorPhase, "prepare")
  assert.equal(prepareController.getState().requiresRestart, true)

  // Case B: install failure
  let installPhasePrepareCalls = 0
  let installPhaseRelaunchCalls = 0
  const installFailUpdate = createFakeUpdate({
    onInstall: async () => {
      throw new Error("NSIS launch denied")
    },
  })
  const installController = createUpdaterController({
    isTauri: () => true,
    checkForUpdate: async () => installFailUpdate,
    prepareForUpdate: async () => {
      installPhasePrepareCalls += 1
    },
    relaunch: async () => {
      installPhaseRelaunchCalls += 1
    },
  })

  await installController.checkManually()
  assert.equal(await installController.installAvailableUpdate(), false)
  assert.equal(installController.getState().requiresRestart, true)
  assert.equal(installController.getState().errorPhase, "install")

  const retryAfterInstall = await installController.installAvailableUpdate()
  assert.equal(retryAfterInstall, false)
  assert.equal(installFailUpdate.downloadCalls, 1)
  assert.equal(installPhasePrepareCalls, 1)
  assert.equal(installFailUpdate.installCalls, 1)
  assert.equal(installPhaseRelaunchCalls, 0)
  assert.equal(installController.getState().status, "error")
  assert.equal(installController.getState().errorPhase, "install")
  assert.equal(installController.getState().requiresRestart, true)
})

test("EDGE 5: checkManually and checkOnStartup do not clear requiresRestart after prepare failure", async () => {
  let checkCalls = 0
  const update = createFakeUpdate()
  const controller = createUpdaterController({
    isTauri: () => true,
    getSessionStorage: () => createMemorySessionStorage(),
    checkForUpdate: async () => {
      checkCalls += 1
      return update
    },
    prepareForUpdate: async () => {
      throw new Error("supervisor pipe closed")
    },
    relaunch: async () => {},
  })

  await controller.checkManually()
  assert.equal(await controller.installAvailableUpdate(), false)
  assert.equal(checkCalls, 1)
  assert.equal(controller.getState().requiresRestart, true)

  const afterManual = await controller.checkManually()
  const afterOptionsManual = await controller.checkForUpdates({ manual: true })
  const afterStartup = await controller.checkOnStartup("/dashboard/sales")

  assert.equal(checkCalls, 1)
  for (const snapshot of [afterManual, afterOptionsManual, afterStartup]) {
    assert.equal(snapshot.requiresRestart, true)
    assert.equal(snapshot.status, "error")
    assert.equal(snapshot.errorPhase, "prepare")
  }

  // Dialog remains accessible so user can trigger "Reiniciar PosEngine"
  controller.closeDialog()
  assert.equal(controller.getState().dialogOpen, false)
  controller.openDialog()
  assert.equal(controller.getState().dialogOpen, true)
})

test("EDGE 6: dispose() while checkForUpdate() is in-flight closes resolved Update handle without mutating state", async () => {
  let resolveCheck
  let rejectCheck
  const resolvedUpdate = createFakeUpdate({ metadata: { version: "0.2.0" } })

  const controller = createUpdaterController({
    isTauri: () => true,
    getSessionStorage: () => createMemorySessionStorage(),
    checkForUpdate: async () => new Promise((resolve) => {
      resolveCheck = resolve
    }),
    prepareForUpdate: async () => {},
    relaunch: async () => {},
  })

  let notifications = 0
  let disposedFlag = false
  let notificationsAfterDispose = 0
  controller.subscribe(() => {
    notifications += 1
    if (disposedFlag) {
      notificationsAfterDispose += 1
    }
  })

  const pendingCheck = controller.checkManually()
  assert.equal(notifications, 1)

  disposedFlag = true
  await controller.dispose()
  resolveCheck(resolvedUpdate)
  await pendingCheck

  assert.equal(resolvedUpdate.closeCalls, 1)
  assert.equal(controller.getState().availableVersion, null)
  assert.equal(controller.getState().dialogOpen, false)
  assert.equal(notificationsAfterDispose, 0)

  // Rejected in-flight check after dispose() must not transition state to error
  const rejectingController = createUpdaterController({
    isTauri: () => true,
    getSessionStorage: () => createMemorySessionStorage(),
    checkForUpdate: async () => new Promise((_, reject) => {
      rejectCheck = reject
    }),
    prepareForUpdate: async () => {},
    relaunch: async () => {},
  })

  const pendingRejection = rejectingController.checkOnStartup("/dashboard")
  await rejectingController.dispose()
  rejectCheck(new Error("aborted after unmount"))
  await pendingRejection
  assert.notEqual(rejectingController.getState().status, "error")
})

test("EDGE 8: failed subsequent checkManually() prevents openDialog() on check-error state and recovers cleanly", async () => {
  const firstUpdate = createFakeUpdate({ metadata: { version: "0.2.0" } })
  const secondUpdate = createFakeUpdate({ metadata: { version: "0.3.0" } })
  let mode = "first"

  const controller = createUpdaterController({
    isTauri: () => true,
    getSessionStorage: () => createMemorySessionStorage(),
    checkForUpdate: async () => {
      if (mode === "first") return firstUpdate
      if (mode === "second") return secondUpdate
      throw new Error("Connection timed out")
    },
    prepareForUpdate: async () => {},
    relaunch: async () => {},
  })

  await controller.checkOnStartup("/dashboard")
  controller.deferUpdate()
  assert.equal(controller.getState().status, "available")
  assert.equal(controller.getState().availableVersion, "0.2.0")

  mode = "error"
  const errorState = await controller.checkManually()
  assert.equal(errorState.status, "error")
  assert.equal(errorState.errorPhase, "check")
  assert.equal(errorState.dialogOpen, false)

  // Must not open dialog in check-error state where dialog "Reintentar" calls installAvailableUpdate()
  controller.openDialog()
  assert.equal(controller.getState().dialogOpen, false)

  // Subsequent successful manual check recovers and ensures prior handle is closed
  mode = "second"
  const recoveredState = await controller.checkManually()
  assert.equal(recoveredState.status, "available")
  assert.equal(recoveredState.availableVersion, "0.3.0")
  assert.equal(recoveredState.dialogOpen, true)
  assert.equal(firstUpdate.closeCalls, 1)

  await controller.dispose()
  assert.equal(secondUpdate.closeCalls, 1)
})

test("EDGE 10: getUpdaterErrorMessage prioritizes prepare, install, and relaunch phases over network/signature keywords", () => {
  const prepareConnectMsg = getUpdaterErrorMessage(
    new Error("failed to connect to supervisor pipe"),
    "prepare",
  )
  assert.match(prepareConnectMsg, /servicios locales/i)
  assert.match(prepareConnectMsg, /Reiniciá PosEngine/i)
  assert.doesNotMatch(prepareConnectMsg, /servidor de actualizaciones|conexión a internet/i)

  const prepareVerifyMsg = getUpdaterErrorMessage(
    new Error("could not verify supervisor shutdown"),
    "prepare",
  )
  assert.match(prepareVerifyMsg, /servicios locales/i)
  assert.doesNotMatch(prepareVerifyMsg, /firma digital/i)

  const installVerifyMsg = getUpdaterErrorMessage(
    new Error("could not verify installer exit code"),
    "install",
  )
  assert.match(installVerifyMsg, /instalador/i)
  assert.match(installVerifyMsg, /Reiniciá PosEngine/i)
  assert.doesNotMatch(installVerifyMsg, /firma digital/i)

  const installTimeoutMsg = getUpdaterErrorMessage(
    new Error("connect timeout launching setup.exe"),
    "install",
  )
  assert.match(installTimeoutMsg, /instalador/i)
  assert.doesNotMatch(installTimeoutMsg, /conexión a internet/i)

  const relaunchConnectMsg = getUpdaterErrorMessage(
    new Error("failed to connect window after relaunch"),
    "relaunch",
  )
  assert.match(relaunchConnectMsg, /reiniciarse automáticamente/i)
  assert.doesNotMatch(relaunchConnectMsg, /conexión a internet/i)

  // Check and download phases continue classifying network and signature errors
  assert.match(
    getUpdaterErrorMessage(new Error("failed to connect"), "check"),
    /conexión a internet/i,
  )
  assert.match(
    getUpdaterErrorMessage(new Error("network timeout"), "download"),
    /durante la descarga/i,
  )
  assert.match(
    getUpdaterErrorMessage(new Error("minisign signature verify failed"), "check"),
    /firma digital/i,
  )
})

test("sessionStorage.getItem SecurityError falls back safely to in-memory startup guard", async () => {
  let checkCalls = 0
  const throwingStorage = {
    getItem() {
      throw new DOMException("Access is denied for this document.", "SecurityError")
    },
    setItem() {
      throw new DOMException("Access is denied for this document.", "SecurityError")
    },
  }

  const controller = createUpdaterController({
    isTauri: () => true,
    getSessionStorage: () => throwingStorage,
    checkForUpdate: async () => {
      checkCalls += 1
      return null
    },
    prepareForUpdate: async () => {},
    relaunch: async () => {},
  })

  const first = await controller.checkOnStartup("/dashboard")
  assert.equal(first.status, "up-to-date")
  assert.equal(checkCalls, 1)

  const second = await controller.checkOnStartup("/dashboard/sales")
  assert.equal(second.status, "up-to-date")
  assert.equal(checkCalls, 1)

  // Also verify createTauriUpdaterRuntime().getSessionStorage reading globalThis.sessionStorage
  const originalSessionStorageDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage",
  )
  let globalCheckCalls = 0

  try {
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      writable: true,
      value: throwingStorage,
    })

    const runtime = createTauriUpdaterRuntime()
    const browserController = createUpdaterController({
      ...runtime,
      isTauri: () => true,
      checkForUpdate: async () => {
        globalCheckCalls += 1
        return null
      },
    })

    const globalFirst = await browserController.checkOnStartup("/dashboard")
    assert.equal(globalFirst.status, "up-to-date")
    assert.equal(globalCheckCalls, 1)

    const globalSecond = await browserController.checkOnStartup("/dashboard/pos")
    assert.equal(globalSecond.status, "up-to-date")
    assert.equal(globalCheckCalls, 1)
  } finally {
    if (originalSessionStorageDescriptor) {
      Object.defineProperty(globalThis, "sessionStorage", originalSessionStorageDescriptor)
    } else {
      delete globalThis.sessionStorage
    }
  }
})

test("Layer 2 (mockIPC): prepare_for_update failure blocks re-download (no bytesRid leak) and closes all RIDs on dispose", async () => {
  const originalWindow = globalThis.window
  const originalIsTauri = globalThis.isTauri
  let checkCount = 0
  let downloadCount = 0
  let prepareCount = 0
  let installCount = 0
  let restartCount = 0
  const issuedByteRids = []
  const closedRids = []

  try {
    globalThis.window = globalThis
    globalThis.isTauri = true

    mockIPC((cmd, args) => {
      if (cmd === "plugin:updater|check") {
        checkCount += 1
        return {
          rid: 101,
          currentVersion: "0.1.0",
          version: "0.2.0",
          date: "2026-12-02T00:00:00Z",
          body: "Actualización de prueba",
          rawJson: { version: "0.2.0" },
        }
      }

      if (cmd === "plugin:updater|download") {
        downloadCount += 1
        const channelRef = args?.onEvent
        const channelId =
          typeof channelRef === "string" && channelRef.startsWith("__CHANNEL__:")
            ? Number(channelRef.slice("__CHANNEL__:".length))
            : channelRef?.id

        globalThis.window.__TAURI_INTERNALS__.runCallback(channelId, {
          index: 0,
          message: { event: "Started", data: { contentLength: 500 } },
        })
        globalThis.window.__TAURI_INTERNALS__.runCallback(channelId, {
          index: 1,
          message: { event: "Progress", data: { chunkLength: 500 } },
        })
        globalThis.window.__TAURI_INTERNALS__.runCallback(channelId, {
          index: 2,
          message: { event: "Finished" },
        })
        globalThis.window.__TAURI_INTERNALS__.runCallback(channelId, {
          index: 3,
          end: true,
        })

        const bytesRid = 200 + downloadCount
        issuedByteRids.push(bytesRid)
        return bytesRid
      }

      if (cmd === "prepare_for_update") {
        prepareCount += 1
        throw new Error("supervisor shutdown failed")
      }

      if (cmd === "plugin:updater|install") {
        installCount += 1
        return null
      }

      if (cmd === "plugin:process|restart") {
        restartCount += 1
        return null
      }

      if (cmd === "plugin:resources|close") {
        closedRids.push(args?.rid)
        return null
      }

      throw new Error(`Unexpected IPC command: ${cmd}`)
    })

    const controller = createUpdaterController(createTauriUpdaterRuntime())
    await controller.checkManually()

    const firstInstall = await controller.installAvailableUpdate()
    assert.equal(firstInstall, false)
    assert.equal(controller.getState().status, "error")
    assert.equal(controller.getState().errorPhase, "prepare")
    assert.equal(controller.getState().requiresRestart, true)

    // Retry and checkManually must both be blocked when requiresRestart is true
    const secondInstall = await controller.installAvailableUpdate()
    assert.equal(secondInstall, false)

    const postErrorCheck = await controller.checkManually()
    assert.equal(postErrorCheck.requiresRestart, true)
    assert.equal(postErrorCheck.status, "error")

    assert.equal(checkCount, 1)
    assert.equal(downloadCount, 1)
    assert.equal(prepareCount, 1)
    assert.equal(installCount, 0)
    assert.equal(restartCount, 0)
    assert.deepEqual(issuedByteRids, [201])

    await controller.dispose()
    assert.equal(closedRids.includes(201), true)
    assert.equal(closedRids.includes(101), true)
    assert.equal(new Set(closedRids).size, 2)
  } finally {
    clearMocks()
    if (originalIsTauri === undefined) delete globalThis.isTauri
    else globalThis.isTauri = originalIsTauri
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

