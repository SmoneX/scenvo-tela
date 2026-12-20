/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which inference engine the canvas talks to, and where it lives.
 *
 * Scenvo-tela keeps the ComfyUI adapter from upstream Scenvo but defaults to
 * tela. When the host service is reachable, tela is reached through its `/tela`
 * proxy on the same origin; otherwise the client falls back to talking to a
 * separately started `tela serve` directly.
 */

import { create } from 'zustand'

export type EngineKind = 'comfy' | 'tela'

export type TelaHealth = Record<string, unknown>

const ENGINE_KEY = 'scenvo.engine'
const TELA_URL_KEY = 'scenvo.tela.url'
const TELA_KEY = 'scenvo.tela.key'
const HOST_TOKEN_KEY = 'scenvo.host.token'

export const DEFAULT_TELA_URL = 'http://127.0.0.1:8765'

function read(key: string, fallback = ''): string {
  try {
    return localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    /* private mode: preference simply does not persist */
  }
}

export function hostToken(): string {
  return read(HOST_TOKEN_KEY)
}

interface TelaStore {
  engine: EngineKind
  /** Direct tela address, used when the host proxy is unavailable. */
  url: string
  apiKey: string
  hostToken: string
  /** True when the Scenvo-tela host answered and `/tela/*` can be used. */
  viaHost: boolean
  hostChecked: boolean
  online: boolean
  probing: boolean
  health: TelaHealth | null
  error: string | null
  /** Steps the host launches tela with (`--steps`, or the AnyFlow2 4-step schedule). */
  scheduleSteps: number | null

  setEngine: (engine: EngineKind) => void
  setUrl: (url: string) => void
  setApiKey: (apiKey: string) => void
  setHostToken: (token: string) => void
  setViaHost: (viaHost: boolean) => void
  setProbing: (probing: boolean) => void
  setHealth: (health: TelaHealth | null, error?: string | null) => void
  setScheduleSteps: (steps: number | null) => void
}

export const useTelaStore = create<TelaStore>((set) => ({
  engine: (read(ENGINE_KEY, 'tela') as EngineKind) === 'comfy' ? 'comfy' : 'tela',
  url: read(TELA_URL_KEY, DEFAULT_TELA_URL),
  apiKey: read(TELA_KEY),
  hostToken: read(HOST_TOKEN_KEY),
  viaHost: false,
  hostChecked: false,
  online: false,
  probing: false,
  health: null,
  error: null,
  scheduleSteps: null,

  setEngine: (engine) => {
    write(ENGINE_KEY, engine)
    set({ engine })
  },
  setUrl: (url) => {
    const trimmed = url.trim().replace(/\/+$/, '') || DEFAULT_TELA_URL
    write(TELA_URL_KEY, trimmed)
    set({ url: trimmed, online: false, error: null })
  },
  setApiKey: (apiKey) => {
    write(TELA_KEY, apiKey.trim())
    set({ apiKey: apiKey.trim() })
  },
  setHostToken: (token) => {
    write(HOST_TOKEN_KEY, token.trim())
    set({ hostToken: token.trim() })
  },
  setViaHost: (viaHost) => set({ viaHost, hostChecked: true }),
  setProbing: (probing) => set({ probing }),
  setHealth: (health, error = null) =>
    set({
      health,
      online: Boolean(health),
      error: health ? null : (error ?? 'tela is not reachable'),
    }),
  setScheduleSteps: (scheduleSteps) => set({ scheduleSteps }),
}))
