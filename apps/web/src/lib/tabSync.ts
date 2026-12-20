/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Cross-tab notifications.
 *
 * IndexedDB is shared between tabs of the same browser, but it emits no change
 * events: two tabs on one project would never see each other's work. A
 * BroadcastChannel carries two small, advisory messages:
 *
 * - `doc-saved` tells a tab showing the same project to reload it from disk.
 * - `tasks` mirrors job progress so both task panels agree while a run is live.
 *
 * Nothing here is required for correctness, and the channel never delivers to
 * the sender. A browser without BroadcastChannel simply gets no cross-tab
 * updates; no data leaves the machine either way.
 */

import type { ComfyTask } from '@/providers/comfy/comfyStore'

export type TabMessage =
  | { type: 'doc-saved'; projectId: string }
  | { type: 'tasks'; tasks: ComfyTask[] }

const CHANNEL_NAME = 'scenvo:tabs'

let channel: BroadcastChannel | null = null

function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  channel ??= new BroadcastChannel(CHANNEL_NAME)
  return channel
}

export function postTabMessage(message: TabMessage): void {
  try {
    getChannel()?.postMessage(message)
  } catch {
    /* a closed or unsupported channel is not worth failing a save over */
  }
}

export function subscribeTabMessages(handler: (message: TabMessage) => void): () => void {
  const bus = getChannel()
  if (!bus) return () => {}

  const listener = (event: MessageEvent<TabMessage>) => {
    const message = event.data
    if (message?.type === 'doc-saved' || message?.type === 'tasks') handler(message)
  }
  bus.addEventListener('message', listener)
  return () => bus.removeEventListener('message', listener)
}

let pendingTasks: ComfyTask[] | null = null
let taskTimer: ReturnType<typeof setTimeout> | null = null

/** Sends the task list at most four times a second; progress arrives faster. */
export function broadcastTasks(tasks: ComfyTask[]): void {
  pendingTasks = tasks
  if (taskTimer) return
  taskTimer = setTimeout(() => {
    taskTimer = null
    if (pendingTasks) postTabMessage({ type: 'tasks', tasks: pendingTasks })
    pendingTasks = null
  }, 250)
}
