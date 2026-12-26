import { apiClient } from '@/src/shared/api/apiClient'
import type { AuthResponse } from '../types/auth.types'

const QUICK_PIN_DEVICE_STORAGE_KEY = 'posengine_quick_pin_device'

function readStoredDeviceToken(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const token = window.localStorage.getItem(QUICK_PIN_DEVICE_STORAGE_KEY)?.trim()
    return token || null
  } catch {
    return null
  }
}

function saveStoredDeviceToken(token: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(QUICK_PIN_DEVICE_STORAGE_KEY, token)
  } catch {
    // Ignore storage errors (e.g. quota or disabled storage).
  }
}

function clearStoredDeviceToken(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(QUICK_PIN_DEVICE_STORAGE_KEY)
  } catch {
    // Ignore storage errors.
  }
}

function withQuickPinDeviceHeader(): Record<string, string> | undefined {
  const token = readStoredDeviceToken()
  return token ? { 'X-Quick-Pin-Device': token } : undefined
}

function unwrap<T>(value: T | { data: T }): T {
  return value && typeof value === 'object' && 'data' in value ? value.data : value as T
}

export const quickPinApi = {
  async status() {
    const result = unwrap(
      await apiClient.get<{ enabled: boolean; deviceAuthorized: boolean; deviceAuthorizationDays: number }>(
        '/auth/quick-pin/status',
        { credentials: 'include', headers: withQuickPinDeviceHeader() },
      ),
    )
    if (!result.deviceAuthorized) {
      clearStoredDeviceToken()
    }
    return result
  },
  async deviceStatus() {
    const result = unwrap(
      await apiClient.get<{ enabled: boolean; userName?: string }>(
        '/auth/quick-pin/device',
        { skipAuth: true, credentials: 'include', headers: withQuickPinDeviceHeader() },
      ),
    )
    if (!result.enabled) {
      clearStoredDeviceToken()
    }
    return result
  },
  async setup(password: string, pin: string, confirmPin: string) {
    const result = unwrap(
      await apiClient.post<{ enabled: boolean; deviceAuthorizationDays?: number; deviceToken?: string }>(
        '/auth/quick-pin/setup',
        { password, pin, confirmPin },
        { credentials: 'include' },
      ),
    )
    if (typeof result.deviceToken === 'string' && result.deviceToken.trim()) {
      saveStoredDeviceToken(result.deviceToken.trim())
    }
    return result
  },
  async disable(password: string) {
    const result = unwrap(
      await apiClient.delete<{ enabled: boolean }>(
        '/auth/quick-pin',
        { credentials: 'include', headers: withQuickPinDeviceHeader(), body: JSON.stringify({ password }) },
      ),
    )
    clearStoredDeviceToken()
    return result
  },
  async revokeDevice() {
    const result = unwrap(
      await apiClient.delete<{ revoked: boolean }>(
        '/auth/quick-pin/device',
        { credentials: 'include', headers: withQuickPinDeviceHeader() },
      ),
    )
    clearStoredDeviceToken()
    return result
  },
  async login(pin: string) {
    return unwrap(
      await apiClient.post<AuthResponse>(
        '/auth/quick-pin/login',
        { pin },
        { skipAuth: true, credentials: 'include', headers: withQuickPinDeviceHeader() },
      ),
    )
  },
}
