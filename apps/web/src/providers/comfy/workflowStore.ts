/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * ComfyUI workflows the user imported.
 *
 * Apart from the optional built-in H3 preset, Scenvo ships no graph. Each node
 * kind has a contract, and the graph that satisfies it belongs to the person
 * running ComfyUI: their models, their LoRAs, their third-party nodes, their
 * choices. Keeping those graphs in
 * local storage rather than in a project file is deliberate — a workflow
 * describes a machine, not a scene, and moving a project to another machine
 * should not silently carry somebody else's backend setup with it.
 */

import { create } from 'zustand'

import { isApiGraph, type ApiGraph } from './apiGraph'

export type WorkflowKind = 'video' | 'image' | 'audio'

export const WORKFLOW_KINDS: readonly WorkflowKind[] = ['video', 'image', 'audio']

/** Files above this are almost certainly the wrong export; refuse before parsing. */
export const MAX_WORKFLOW_BYTES = 5 * 1024 * 1024

export interface StoredWorkflow {
  graph: ApiGraph
  fileName: string
  importedAt: number
}

type StoredWorkflows = Partial<Record<WorkflowKind, StoredWorkflow>>

interface WorkflowStore {
  workflows: StoredWorkflows
  /**
   * Saves a validated graph. Throws if the browser refuses storage, so the
   * import UI can report a quota error instead of pretending it worked.
   */
  setWorkflow: (kind: WorkflowKind, workflow: StoredWorkflow) => void
  clearWorkflow: (kind: WorkflowKind) => void
}

const STORAGE_KEY = 'scenvo.comfy.workflows.v1'

function readWorkflows(): StoredWorkflows {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

    const out: StoredWorkflows = {}
    for (const kind of WORKFLOW_KINDS) {
      const record = (parsed as Record<string, unknown>)[kind]
      if (!record || typeof record !== 'object' || Array.isArray(record)) continue
      const { graph, fileName, importedAt } = record as Partial<StoredWorkflow>
      if (!isApiGraph(graph)) continue
      if (typeof fileName !== 'string' || !fileName) continue
      if (typeof importedAt !== 'number' || !Number.isFinite(importedAt)) continue
      out[kind] = { graph, fileName, importedAt }
    }
    return out
  } catch {
    // Storage may be unavailable, or the value may predate a shape change.
    return {}
  }
}

function persist(workflows: StoredWorkflows): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(workflows))
}

export const useWorkflowStore = create<WorkflowStore>((set, get) => ({
  workflows: readWorkflows(),

  setWorkflow: (kind, workflow) => {
    const next = { ...get().workflows, [kind]: workflow }
    persist(next)
    set({ workflows: next })
  },

  clearWorkflow: (kind) => {
    const next = { ...get().workflows }
    delete next[kind]
    persist(next)
    set({ workflows: next })
  },
}))
