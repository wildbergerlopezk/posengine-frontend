"use client"

import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import type { AuthResponse } from "../types/auth.types"
import { clearLabelDraftOnLogout } from "@/src/features/labels/store/labelDraft.store"
import { invalidateCommercialCapabilities } from "@/src/shared/hooks/commercialCapabilitiesCache.mjs"

type AuthUser = AuthResponse["user"]

interface AuthState {
  user: AuthUser | null
  accessToken: string | null
  refreshToken: string | null
  isAuthenticated: boolean
  rememberMe: boolean
  setAuth: (data: AuthResponse, options?: { remember?: boolean }) => void
  logout: () => void
}

const AUTH_STORAGE_KEY = "auth-storage"

const authStateStorage: StateStorage = {
  getItem: (name) => {
    if (typeof window === "undefined") return null
    return window.sessionStorage.getItem(name) ?? window.localStorage.getItem(name)
  },
  setItem: (name, value) => {
    if (typeof window === "undefined") return
    let rememberMe = false
    try {
      const parsed = JSON.parse(value) as { state?: { rememberMe?: boolean } }
      rememberMe = Boolean(parsed?.state?.rememberMe)
    } catch {
      rememberMe = false
    }
    if (rememberMe) {
      window.localStorage.setItem(name, value)
      window.sessionStorage.removeItem(name)
    } else {
      window.sessionStorage.setItem(name, value)
      window.localStorage.removeItem(name)
    }
  },
  removeItem: (name) => {
    if (typeof window === "undefined") return
    window.sessionStorage.removeItem(name)
    window.localStorage.removeItem(name)
  },
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      accessToken: null,
      refreshToken: null,
      isAuthenticated: false,
      rememberMe: false,

      setAuth: ({ user, accessToken, refreshToken }, options) => {
        invalidateCommercialCapabilities()
        const rememberMe = options?.remember ?? get().rememberMe
        set({
          user,
          accessToken,
          refreshToken: refreshToken || null,
          isAuthenticated: true,
          rememberMe,
        })
      },

      logout: () => {
        invalidateCommercialCapabilities()
        clearLabelDraftOnLogout()
        if (typeof window !== "undefined") {
          window.sessionStorage.removeItem(AUTH_STORAGE_KEY)
          window.localStorage.removeItem(AUTH_STORAGE_KEY)
        }
        set({
          user: null,
          accessToken: null,
          refreshToken: null,
          isAuthenticated: false,
          rememberMe: false,
        })
      },
    }),
    {
      name: AUTH_STORAGE_KEY,
      storage: createJSONStorage(() => authStateStorage),
    }
  )
)
