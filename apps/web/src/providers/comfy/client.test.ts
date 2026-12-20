/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it, vi } from 'vitest'

import { ComfyClient, parseHistoryEntry } from './client'

describe('parseHistoryEntry', () => {
  it('computes render time from ComfyUI execution timestamps', () => {
    const entry = parseHistoryEntry('prompt-1', {
      status: {
        completed: true,
        status_str: 'success',
        messages: [
          ['execution_start', { prompt_id: 'prompt-1', timestamp: 1000 }],
          ['execution_cached', { prompt_id: 'prompt-1', timestamp: 1010 }],
          ['execution_success', { prompt_id: 'prompt-1', timestamp: 1250 }],
        ],
      },
      outputs: {
        '19': { images: [{ filename: 'Scenvo_00001.mp4', subfolder: '', type: 'output' }] },
      },
    })

    expect(entry.outcome).toBe('completed')
    expect(entry.elapsedMs).toBe(250)
    expect(entry.files[0]?.kind).toBe('video')
  })

  it('leaves render time undefined when timestamps are missing', () => {
    const entry = parseHistoryEntry('prompt-2', {
      status: { completed: true, status_str: 'success', messages: [] },
    })

    expect(entry.elapsedMs).toBeUndefined()
  })
})

describe('ComfyClient auth', () => {
  it('sends the Host token only when using the /comfy proxy', async () => {
    const seen: Headers[] = []
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(new Headers(init?.headers))
      return new Response(JSON.stringify({ prompt_id: 'p1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const proxied = new ComfyClient({
        url: 'http://127.0.0.1:8188',
        base: '/comfy',
        getToken: () => 'host-token',
      })
      await proxied.queue({ '1': {} })
      const direct = new ComfyClient({
        url: 'http://127.0.0.1:8188',
        getToken: () => 'host-token',
      })
      await direct.queue({ '1': {} })

      expect(seen[0]?.get('x-scenvo-token')).toBe('host-token')
      expect(seen[1]?.get('x-scenvo-token')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
