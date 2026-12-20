/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * ComfyUI connection state.
 *
 * Separate from the canvas store on purpose: this is volatile runtime state about
 * a server, not part of the document. Losing it on reload costs nothing; writing
 * it into a `.scv` would make a project file depend on somebody's GPU.
 */

import { create } from 'zustand'

import type { ComfyQueueItem, ComfyStats } from './client'

export interface ComfyTask {
  promptId: string
  /** Node that asked for it, so the panel can jump to it. Empty for external. */
  nodeId: string
  nodeTitle: string
  /** 0..1 across the current node. */
  progress: number
  /** Class currently executing, for a readable label. */
  currentNode?: string
  queuedAt: number
  status: 'queued' | 'running' | 'done' | 'failed'
  message?: string
  /**
   * True for a prompt on the ComfyUI queue that no node in the open document
   * claims — another browser, or a run whose project is not open here.
   */
  external?: boolean
}

interface ComfyStore {
  url: string
  /** True once `/system_stats` answers. */
  online: boolean
  /** True while a probe is in flight. */
  probing: boolean
  stats: ComfyStats | null
  /** Last connection error, shown in the panel rather than thrown. */
  error: string | null

  running: ComfyQueueItem[]
  pending: ComfyQueueItem[]
  tasks: ComfyTask[]
  /** Prompts on the server that the open document does not own. */
  external: ComfyTask[]

  setUrl: (url: string) => void
  setProbing: (probing: boolean) => void
  setStats: (stats: ComfyStats | null, error?: string | null) => void
  setQueue: (running: ComfyQueueItem[], pending: ComfyQueueItem[]) => void

  addTask: (task: ComfyTask) => void
  patchTask: (promptId: string, patch: Partial<ComfyTask>) => void
  setExternal: (tasks: ComfyTask[]) => void
  patchExternal: (promptId: string, patch: Partial<ComfyTask>) => void
  /** Merges tasks from another tab, never moving a finished task backwards. */
  mergeTasks: (incoming: ComfyTask[]) => void
  removeTask: (promptId: string) => void
  clearFinished: () => void
}

const STORAGE_KEY = 'scenvo.comfy.url'
export const DEFAULT_COMFY_URL = 'http://127.0.0.1:8188'

function readUrl(): string {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored) return stored
  } catch {
    /* private mode; fall through */
  }
  return DEFAULT_COMFY_URL
}

export const useComfyStore = create<ComfyStore>((set, get) => ({
  url: readUrl(),
  online: false,
  probing: false,
  stats: null,
  error: null,
  running: [],
  pending: [],
  tasks: [],
  external: [],

  setUrl: (url) => {
    const trimmed = url.trim().replace(/\/+$/, '') || DEFAULT_COMFY_URL
    try {
      localStorage.setItem(STORAGE_KEY, trimmed)
    } catch {
      /* ignore */
    }
    set({ url: trimmed, online: false, stats: null, error: null })
  },

  setProbing: (probing) => set({ probing }),

  setStats: (stats, error = null) =>
    set({
      stats,
      online: Boolean(stats),
      error: stats ? null : (error ?? 'ComfyUI is not reachable'),
    }),

  setQueue: (running, pending) => set({ running, pending }),

  addTask: (task) => set({ tasks: [task, ...get().tasks].slice(0, 40) }),

  patchTask: (promptId, patch) =>
    set({
      tasks: get().tasks.map((task) =>
        task.promptId === promptId ? { ...task, ...patch } : task,
      ),
    }),

  setExternal: (external) => set({ external }),

  patchExternal: (promptId, patch) =>
    set({
      external: get().external.map((task) =>
        task.promptId === promptId ? { ...task, ...patch } : task,
      ),
    }),

  mergeTasks: (incoming) => {
    const byId = new Map(get().tasks.map((task) => [task.promptId, task]))
    let changed = false
    for (const task of incoming) {
      const existing = byId.get(task.promptId)
      if (existing && (existing.status === 'done' || existing.status === 'failed')) continue
      const next = { ...existing, ...task, external: false }
      if (
        !existing ||
        existing.status !== next.status ||
        existing.progress !== next.progress ||
        existing.currentNode !== next.currentNode ||
        existing.message !== next.message ||
        existing.nodeId !== next.nodeId
      ) {
        changed = true
      }
      byId.set(task.promptId, next)
    }
    if (!changed) return

    const tasks = [...byId.values()]
      .sort((a, b) => b.queuedAt - a.queuedAt)
      .slice(0, 40)
    set({ tasks })
  },

  removeTask: (promptId) => set({ tasks: get().tasks.filter((task) => task.promptId !== promptId) }),

  clearFinished: () =>
    set({
      tasks: get().tasks.filter(
        (task) => task.status !== 'done' && task.status !== 'failed',
      ),
    }),
}))
