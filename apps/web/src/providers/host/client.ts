/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Thin fetch wrapper for the Scenvo-tela host API.
 *
 * On loopback no token is needed. When the page was opened over the LAN, every
 * request carries the access token in `x-scenvo-token`; EventSource URLs put it
 * in the query string because the API has no custom headers.
 */

import { useTelaStore } from '@/providers/tela/telaStore'

export class HostError extends Error {
  status: number
  constructor(message: string, status = 0) {
    super(message)
    this.status = status
  }
}

function token(): string {
  return useTelaStore.getState().hostToken
}

export async function hostFetch<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  const current = token()
  if (current) headers.set('x-scenvo-token', current)
  const res = await fetch(path, { ...init, headers })
  const text = await res.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  if (!res.ok) {
    const message =
      (body as { error?: string } | null)?.error ?? `${res.status} ${res.statusText}`
    throw new HostError(message, res.status)
  }
  return body as T
}

export function hostGet<T = unknown>(path: string): Promise<T> {
  return hostFetch<T>(path)
}

export function hostPost<T = unknown>(path: string, body: unknown = {}): Promise<T> {
  return hostFetch<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export function hostPut<T = unknown>(path: string, body: unknown): Promise<T> {
  return hostFetch<T>(path, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export function hostSseUrl(path: string): string {
  const current = token()
  if (!current) return path
  return `${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(current)}`
}

/** True when the page is being served by the host service. */
export async function detectHost(): Promise<boolean> {
  try {
    const res = await fetch('/api/host/status', {
      headers: token() ? { 'x-scenvo-token': token() } : {},
      signal: AbortSignal.timeout(2500),
    })
    if (!res.ok) return false
    const body = (await res.json()) as { ok?: boolean }
    return Boolean(body?.ok)
  } catch {
    return false
  }
}
