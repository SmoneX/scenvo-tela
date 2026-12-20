/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * tela HTTP client.
 *
 * Every request goes through the host's `/tela` proxy when it is available (the
 * host injects the engine key); otherwise the client talks to a bare
 * `tela serve` at the configured URL with the optional x-api-key header.
 */

import { DEFAULT_TELA_URL, useTelaStore } from './telaStore'

export class TelaError extends Error {
  status: number
  constructor(message: string, status = 0) {
    super(message)
    this.status = status
  }
}

function requestBase(): string {
  const state = useTelaStore.getState()
  if (state.viaHost) return '/tela'
  return (state.url || DEFAULT_TELA_URL).replace(/\/+$/, '')
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const state = useTelaStore.getState()
  const headers: Record<string, string> = { ...extra }
  if (state.apiKey) headers['x-api-key'] = state.apiKey
  if (state.hostToken) headers['x-scenvo-token'] = state.hostToken
  return headers
}

async function fail(res: Response): Promise<never> {
  let detail = `HTTP ${res.status} ${res.statusText}`
  try {
    const body = (await res.json()) as {
      error?: { message?: string; code?: string } | string
    }
    if (typeof body.error === 'string') detail = body.error
    else if (body.error?.message) detail = body.error.message
    else if (body.error?.code) detail = body.error.code
  } catch {
    /* keep the status line */
  }
  throw new TelaError(detail, res.status)
}

async function jsonFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${requestBase()}${path}`, {
    ...init,
    headers: authHeaders((init.headers as Record<string, string>) ?? {}),
  })
  if (!res.ok) await fail(res)
  return (await res.json()) as T
}

export interface TelaVideoJob {
  id: string
  object?: string
  status: 'queued' | 'in_progress' | 'completed' | 'failed' | string
  progress?: number
  prompt?: string
  elapsed_s?: number
  width?: number
  height?: number
  tela?: {
    wall_ms?: number
    dit_ms?: number
    encode_ms?: number
    decode_ms?: number
    io_ms?: number
    cache_hit?: boolean
  }
  error?: { message?: string } | string | null
}

export interface TelaImageResponse {
  data?: { b64_json?: string; url?: string }[]
  error?: unknown
}

export const telaClient = {
  health(): Promise<Record<string, unknown>> {
    return jsonFetch('/health', { signal: AbortSignal.timeout(4000) })
  },

  models(): Promise<{ data?: { id: string }[] }> {
    return jsonFetch('/v1/models', { signal: AbortSignal.timeout(8000) })
  },

  free(): Promise<unknown> {
    return jsonFetch('/free', { method: 'POST', signal: AbortSignal.timeout(30000) })
  },

  generateImage(body: Record<string, unknown>, signal?: AbortSignal): Promise<TelaImageResponse> {
    return jsonFetch('/v1/images/generations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  },

  editImage(form: FormData, signal?: AbortSignal): Promise<TelaImageResponse> {
    return jsonFetch('/v1/images/edits', { method: 'POST', body: form, signal })
  },

  createVideo(form: FormData, signal?: AbortSignal): Promise<TelaVideoJob> {
    return jsonFetch('/v1/videos', { method: 'POST', body: form, signal })
  },

  getVideo(id: string): Promise<TelaVideoJob> {
    return jsonFetch(`/v1/videos/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(5000),
    })
  },

  listVideos(): Promise<{ data?: TelaVideoJob[] }> {
    return jsonFetch('/v1/videos?limit=50&order=desc', { signal: AbortSignal.timeout(6000) })
  },

  async deleteVideo(id: string): Promise<void> {
    const res = await fetch(`${requestBase()}/v1/videos/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    })
    if (!res.ok && res.status !== 404) await fail(res)
  },

  async videoContent(id: string): Promise<Blob> {
    const res = await fetch(`${requestBase()}/v1/videos/${encodeURIComponent(id)}/content`, {
      headers: authHeaders(),
    })
    if (!res.ok) await fail(res)
    return res.blob()
  },
}
