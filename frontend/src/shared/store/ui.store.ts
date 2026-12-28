import { create } from "zustand"

interface UIStore {
  isShortcutsModalOpen: boolean
  toggleShortcutsModal: () => void
  openShortcutsModal: () => void
  closeShortcutsModal: () => void
  isPageHelpOpen: boolean
  togglePageHelp: () => void
  openPageHelp: () => void
  closePageHelp: () => void
}

export const useUIStore = create<UIStore>((set) => ({
  isShortcutsModalOpen: false,
  toggleShortcutsModal: () => set((state) => ({ isShortcutsModalOpen: !state.isShortcutsModalOpen })),
  openShortcutsModal: () => set({ isShortcutsModalOpen: true }),
  closeShortcutsModal: () => set({ isShortcutsModalOpen: false }),
  isPageHelpOpen: false,
  togglePageHelp: () => set((state) => ({ isPageHelpOpen: !state.isPageHelpOpen })),
  openPageHelp: () => set({ isPageHelpOpen: true }),
  closePageHelp: () => set({ isPageHelpOpen: false }),
}))
