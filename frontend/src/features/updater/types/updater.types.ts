import type { DownloadEvent } from "@tauri-apps/plugin-updater"

export type UpdaterStatus =
  | "unavailable"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "preparing"
  | "installing"
  | "relaunching"
  | "error"

export type UpdaterCheckSource = "auto" | "manual"

export type UpdaterErrorPhase =
  | "check"
  | "download"
  | "prepare"
  | "install"
  | "relaunch"

export interface UpdaterDownloadProgress {
  downloadedBytes: number
  totalBytes: number | null
  percent: number | null
  indeterminate: boolean
  finished: boolean
}

export interface UpdaterUpdateHandle {
  currentVersion?: string
  version: string
  date?: string
  body?: string
  download(onEvent?: (event: DownloadEvent) => void): Promise<void>
  install(): Promise<void>
  close?(): Promise<void>
}

export interface UpdaterSessionStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface UpdaterRuntime {
  isTauri: () => boolean
  checkForUpdate: () => Promise<UpdaterUpdateHandle | null>
  prepareForUpdate: () => Promise<void>
  relaunch: () => Promise<void>
  getSessionStorage?: () => UpdaterSessionStorage | null
}

export interface UpdaterCheckOptions {
  manual?: boolean
  pathname?: string
}

export interface UpdaterState {
  supported: boolean
  status: UpdaterStatus
  checkSource: UpdaterCheckSource | null
  availableVersion: string | null
  currentVersion: string | null
  releaseNotes: string | null
  releaseDate: string | null
  dialogOpen: boolean
  bannerDismissed: boolean
  dismissedVersion: string | null
  requiresRestart: boolean
  progress: UpdaterDownloadProgress | null
  errorMessage: string | null
  errorPhase: UpdaterErrorPhase | null
}

export interface UpdaterController {
  getState: () => UpdaterState
  subscribe: (listener: () => void) => () => void
  checkOnStartup: (pathname?: string) => Promise<UpdaterState>
  checkManually: () => Promise<UpdaterState>
  checkForUpdates: (options?: UpdaterCheckOptions) => Promise<UpdaterState>
  openDialog: () => void
  closeDialog: () => void
  deferUpdate: () => void
  dismissBanner: () => void
  installAvailableUpdate: () => Promise<boolean>
  relaunchApp: () => Promise<void>
  dispose: () => Promise<void>
}
