/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Project lifecycle: listing, opening, saving and the autosave loop.
 */

import { create } from 'zustand'

import { createDocument, fromScv, toScv, type ScenvoDocument } from '@scenvo/core'

import { useCanvasStore } from './canvasStore'
import {
  collectGarbage,
  deleteProject,
  estimateUsage,
  getProject,
  isPersistenceAvailable,
  isStoragePersisted,
  listProjects,
  putProject,
  requestPersistentStorage,
  type ProjectRecord,
} from '@/lib/db'
import { postTabMessage } from '@/lib/tabSync'

export interface ProjectSummary {
  id: string
  name: string
  updatedAt: number
  createdAt: number
  nodeCount: number
}

interface ProjectStore {
  projects: ProjectSummary[]
  /** True while the initial IndexedDB scan is running. */
  loading: boolean
  saving: boolean
  lastError: string | null
  /** Whether the browser promised not to evict this origin's storage. */
  persisted: boolean | null
  /** Bytes this origin occupies in IndexedDB, refreshed after saves. */
  usage: number | null
  quota: number | null

  refresh: () => Promise<void>
  saveCurrent: () => Promise<void>
  openProject: (id: string) => Promise<boolean>
  createProject: (name?: string) => Promise<void>
  duplicateProject: (id: string) => Promise<void>
  removeProject: (id: string) => Promise<void>
  importDocument: (text: string, fileName: string) => Promise<{ ok: boolean; message?: string }>
  protectStorage: () => Promise<void>
  refreshStorage: () => Promise<void>
}

function summarize(record: ProjectRecord): ProjectSummary {
  return {
    id: record.id,
    name: record.name,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    nodeCount: record.doc.nodes.length,
  }
}

/** Autosave debounce. Long enough to survive typing, short enough to be safe. */
const AUTOSAVE_DELAY = 1200

let autosaveTimer: ReturnType<typeof setTimeout> | null = null

export const useProjectStore = create<ProjectStore>((set, get) => ({
  projects: [],
  loading: true,
  saving: false,
  lastError: null,
  persisted: null,
  usage: null,
  quota: null,

  refresh: async () => {
    if (!isPersistenceAvailable()) {
      set({ loading: false, lastError: 'This browser does not support local storage.' })
      return
    }

    try {
      const records = await listProjects()
      set({ projects: records.map(summarize), loading: false, lastError: null })
      void get().refreshStorage()
    } catch (error) {
      set({ loading: false, lastError: (error as Error).message })
    }
  },

  saveCurrent: async () => {
    const canvas = useCanvasStore.getState()
    const doc = canvas.doc

    set({ saving: true })
    try {
      const now = Date.now()
      const existing = await getProject(doc.meta.id)

      await putProject({
        id: doc.meta.id,
        name: doc.meta.name,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        doc,
        thumbnail: existing?.thumbnail,
      })

      // A change made while this write was in flight still needs a save: leave
      // the document dirty so the next tick (or the hide flush) picks it up.
      if (useCanvasStore.getState().doc === doc) canvas.markSaved(doc.meta.id)
      set({ saving: false, lastError: null })
      // Another tab showing this project reloads from the copy just written.
      postTabMessage({ type: 'doc-saved', projectId: doc.meta.id })
      void get().refreshStorage()
      await get().refresh()
    } catch (error) {
      set({ saving: false, lastError: (error as Error).message })
    }
  },

  /**
   * Asks the browser for persistent storage.
   *
   * Called at boot and again on the first interaction: Chrome only grants the
   * request once a site has engagement, so an early refusal is worth retrying
   * from a user gesture. A project that lives in evictable storage is still
   * usable — the status bar just says so.
   */
  protectStorage: async () => {
    if (get().persisted === true) return
    const granted = await requestPersistentStorage()
    set({ persisted: granted })
    if (granted) void get().refreshStorage()
  },

  refreshStorage: async () => {
    if (!isPersistenceAvailable()) return
    try {
      const [persisted, footprint] = await Promise.all([isStoragePersisted(), estimateUsage()])
      set({
        persisted,
        usage: footprint?.usage ?? null,
        quota: footprint?.quota ?? null,
      })
    } catch {
      set({ persisted: false })
    }
  },

  openProject: async (id) => {
    const record = await getProject(id)
    if (!record) {
      set({ lastError: 'Project not found in local storage.' })
      return false
    }
    useCanvasStore.getState().loadDocument(record.doc, id)
    return true
  },

  createProject: async (name) => {
    const doc = createDocument(name)
    useCanvasStore.getState().loadDocument(doc, doc.meta.id)
    await get().saveCurrent()
  },

  duplicateProject: async (id) => {
    const record = await getProject(id)
    if (!record) return

    const copy: ScenvoDocument = structuredClone(record.doc)
    copy.meta = {
      ...copy.meta,
      id: `prj_${Math.random().toString(36).slice(2, 12)}`,
      name: `${record.name} copy`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    await putProject({
      id: copy.meta.id,
      name: copy.meta.name,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      doc: copy,
    })
    await get().refresh()
  },

  removeProject: async (id) => {
    await deleteProject(id)

    const canvas = useCanvasStore.getState()
    if (canvas.doc.meta.id === id) {
      const remaining = await listProjects()
      const next = remaining[0]
      if (next) {
        canvas.loadDocument(next.doc, next.id)
      } else {
        const fresh = createDocument()
        canvas.loadDocument(fresh, fresh.meta.id)
        await putProject({
          id: fresh.meta.id,
          name: fresh.meta.name,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          doc: fresh,
        })
      }
    }

    await collectGarbage()
    await get().refresh()
  },

  importDocument: async (text, fileName) => {
    const result = fromScv(text)
    if (!result.ok) return { ok: false, message: result.error }

    const doc = result.document

    // An imported file may collide with an existing project id. Re-key it so
    // importing never silently overwrites the project the user has open.
    const existing = await getProject(doc.meta.id)
    if (existing) {
      doc.meta.id = `prj_${Math.random().toString(36).slice(2, 12)}`
      if (!doc.meta.name?.trim()) doc.meta.name = fileName.replace(/\.scv$/i, '')
    }

    useCanvasStore.getState().loadDocument(doc, doc.meta.id)
    await get().saveCurrent()

    const warning =
      result.warnings.length > 0 ? `${result.warnings.length} notice(s) on import.` : undefined
    return { ok: true, message: warning }
  },
}))

/**
 * Writes a pending autosave now.
 *
 * The 1.2s debounce is what keeps a drag from writing on every pointer move; it
 * also means a tab closed inside that window would lose the last edit. Hiding
 * the page or leaving it flushes immediately. The write is best-effort —
 * IndexedDB may not finish during `pagehide` — but `visibilitychange` fires
 * early enough that a normal tab switch or close persists.
 */
export function flushAutosave(): void {
  if (autosaveTimer) {
    clearTimeout(autosaveTimer)
    autosaveTimer = null
  }
  if (!useCanvasStore.getState().dirty) return
  void useProjectStore.getState().saveCurrent()
}

/**
 * Starts the autosave loop. Returns an unsubscribe function.
 *
 * The subscription fires on every document change but only schedules a save
 * once the canvas has been idle for `AUTOSAVE_DELAY`, so dragging a node does
 * not write to IndexedDB on every pointer move.
 */
export function startAutosave(): () => void {
  const unsubscribe = useCanvasStore.subscribe((state, previous) => {
    if (state.doc === previous.doc) return
    if (!state.dirty) return

    if (autosaveTimer) clearTimeout(autosaveTimer)
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null
      void useProjectStore.getState().saveCurrent()
    }, AUTOSAVE_DELAY)
  })

  const onHidden = () => {
    if (document.visibilityState === 'hidden') flushAutosave()
  }
  document.addEventListener('visibilitychange', onHidden)
  window.addEventListener('pagehide', flushAutosave)

  return () => {
    if (autosaveTimer) {
      clearTimeout(autosaveTimer)
      autosaveTimer = null
    }
    document.removeEventListener('visibilitychange', onHidden)
    window.removeEventListener('pagehide', flushAutosave)
    unsubscribe()
  }
}

/** Serialises the open document, used by the export action. */
export function currentScv(): { text: string; name: string } {
  const doc = useCanvasStore.getState().doc
  return { text: toScv(doc), name: doc.meta.name }
}
