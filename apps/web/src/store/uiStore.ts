/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Interface preferences and transient UI state. Persisted to localStorage
 * separately from project data, so opening a project never changes the theme.
 */

import { create } from 'zustand'

import { detectLocale, messages, format, type Locale, type MessageKey } from '@/i18n/messages'

export type Theme = 'dark' | 'light'

const STORAGE_KEY = 'scenvo.ui.v1'

interface PersistedUi {
  locale: Locale
  theme: Theme
  libraryOpen: boolean
  inspectorOpen: boolean
  snapEnabled: boolean
  edgesVisible: boolean
  inspectorWidth: number
}

function readPersisted(): Partial<PersistedUi> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    return JSON.parse(raw) as Partial<PersistedUi>
  } catch {
    return {}
  }
}

function writePersisted(state: PersistedUi): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Private browsing or a full quota: preferences simply do not persist.
  }
}

export type ToastKind = 'info' | 'success' | 'error'

export interface Toast {
  id: string
  kind: ToastKind
  message: string
}

/**
 * The canvas exposes a couple of React Flow helpers so chrome outside the
 * provider (toolbar, command palette) can place nodes in world coordinates.
 */
export interface FlowApi {
  screenToFlowPosition: (point: { x: number; y: number }) => { x: number; y: number }
  fitView: (options?: { padding?: number; duration?: number }) => void
  zoomIn: () => void
  zoomOut: () => void
  /** Jumps to a specific zoom level, for the percentage presets. */
  zoomTo: (level: number) => void
}

interface UiStore {
  locale: Locale
  theme: Theme
  libraryOpen: boolean
  inspectorOpen: boolean
  helpOpen: boolean
  hostOpen: boolean
  searchOpen: boolean
  /** When true the canvas is a viewer: no edits, no drags, no generation. */
  readOnly: boolean
  /** Whether dragged nodes snap to alignment guides. */
  snapEnabled: boolean
  /** Whether connections are drawn. Hiding them clarifies structure. */
  edgesVisible: boolean
  inspectorWidth: number
  toasts: Toast[]
  flowApi: FlowApi | null

  setLocale: (locale: Locale) => void
  toggleTheme: () => void
  setLibraryOpen: (open: boolean) => void
  setInspectorOpen: (open: boolean) => void
  setHelpOpen: (open: boolean) => void
  setHostOpen: (open: boolean) => void
  setSearchOpen: (open: boolean) => void
  setReadOnly: (readOnly: boolean) => void
  toggleSnap: () => void
  toggleEdges: () => void
  setInspectorWidth: (width: number) => void
  setFlowApi: (api: FlowApi | null) => void
  pushToast: (message: string, kind?: ToastKind) => void
  dismissToast: (id: string) => void
}

const persisted = readPersisted()

export const useUiStore = create<UiStore>((set, get) => ({
  locale: persisted.locale ?? detectLocale(),
  theme: persisted.theme ?? 'dark',
  libraryOpen: persisted.libraryOpen ?? true,
  inspectorOpen: persisted.inspectorOpen ?? false,
  helpOpen: false,
  hostOpen: false,
  searchOpen: false,
  readOnly: false,
  snapEnabled: persisted.snapEnabled ?? true,
  edgesVisible: persisted.edgesVisible ?? true,
  inspectorWidth: persisted.inspectorWidth ?? 232,
  toasts: [],
  flowApi: null,

  setLocale: (locale) => {
    set({ locale })
    persist(get())
  },

  toggleTheme: () => {
    set({ theme: get().theme === 'dark' ? 'light' : 'dark' })
    persist(get())
  },

  setLibraryOpen: (libraryOpen) => {
    set({ libraryOpen })
    persist(get())
  },

  setInspectorOpen: (inspectorOpen) => {
    set({ inspectorOpen })
    persist(get())
  },

  setHelpOpen: (helpOpen) => set({ helpOpen }),

  setHostOpen: (hostOpen) => set({ hostOpen }),

  setSearchOpen: (searchOpen) => set({ searchOpen }),

  setReadOnly: (readOnly) => set({ readOnly }),

  toggleSnap: () => {
    set({ snapEnabled: !get().snapEnabled })
    persist(get())
  },

  toggleEdges: () => {
    set({ edgesVisible: !get().edgesVisible })
    persist(get())
  },

  setInspectorWidth: (inspectorWidth) => {
    set({ inspectorWidth: Math.min(420, Math.max(200, Math.round(inspectorWidth))) })
    persist(get())
  },

  setFlowApi: (flowApi) => set({ flowApi }),

  pushToast: (message, kind = 'info') => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    set({ toasts: [...get().toasts, { id, kind, message }] })
    setTimeout(() => {
      set({ toasts: get().toasts.filter((t) => t.id !== id) })
    }, 3600)
  },

  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}))

function persist(state: UiStore): void {
  writePersisted({
    locale: state.locale,
    theme: state.theme,
    libraryOpen: state.libraryOpen,
    inspectorOpen: state.inspectorOpen,
    snapEnabled: state.snapEnabled,
    edgesVisible: state.edgesVisible,
    inspectorWidth: state.inspectorWidth,
  })
}

/** Applies the theme class to <html> so CSS variables resolve. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement
  root.classList.toggle('dark', theme === 'dark')
  // Also expose the current theme as a data attribute: the light theme has no
  // class of its own, so this is what tooling and tests read.
  root.dataset.theme = theme
  root.style.colorScheme = theme
}

/**
 * Translation hook. The component re-renders when the locale changes because
 * `locale` is subscribed; the returned `t` is stable per locale.
 */
export function useI18n(): {
  t: (key: MessageKey, params?: Record<string, string | number>) => string
  locale: Locale
  setLocale: (locale: Locale) => void
} {
  const locale = useUiStore((s) => s.locale)
  const setLocale = useUiStore((s) => s.setLocale)

  const t = (key: MessageKey, params?: Record<string, string | number>): string => {
    const table = messages[locale]
    return format(table[key] ?? key, params)
  }

  return { t, locale, setLocale }
}
