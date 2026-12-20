/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * ComfyUI client.
 *
 * Everything Scenvo needs from a running ComfyUI, in one place: upload media to
 * its input directory, submit an API-format prompt, follow execution over its
 * websocket, cancel, and read results back.
 *
 * Deliberately a thin wrapper. The endpoint shapes are ComfyUI's, not ours, and
 * pretending otherwise would make the next ComfyUI release a rewrite. The few
 * places 0.3x differs from older builds are called out where they bite.
 */

export interface ComfyDevice {
  name: string
  type: string
  vramTotal: number
  vramFree: number
}

export interface ComfyStats {
  comfyVersion: string
  pythonVersion: string
  ramTotal: number
  ramFree: number
  devices: ComfyDevice[]
}

export interface ComfyQueueItem {
  /** ComfyUI prompt id (uuid). */
  promptId: string
  /** Queue position, 1-based. */
  number: number
}

export interface ComfyQueueState {
  running: ComfyQueueItem[]
  pending: ComfyQueueItem[]
}

export interface ComfyOutputFile {
  filename: string
  subfolder: string
  type: string
  /** `image`, `video`, `audio` — inferred from the file entry it came from. */
  kind: 'image' | 'video' | 'audio'
  /** Present for animated outputs. */
  format?: string
  frameRate?: number
}

export interface ComfyHistoryEntry {
  promptId: string
  /** `completed`, `error`, or `unknown`. */
  outcome: 'completed' | 'error' | 'unknown'
  files: ComfyOutputFile[]
  error?: string
  /** Wall-clock duration in milliseconds, when ComfyUI reports it. */
  elapsedMs?: number
}

type ComfyHistoryPayload = Record<
  string,
  {
    status?: {
      completed?: boolean
      status_str?: string
      messages?: [string, Record<string, unknown>][]
    }
    outputs?: Record<string, Record<string, unknown>>
  }
>

export function parseHistoryEntry(
  promptId: string,
  entry: ComfyHistoryPayload[string],
): ComfyHistoryEntry {
  const files: ComfyOutputFile[] = []
  for (const output of Object.values(entry.outputs ?? {})) {
    for (const key of ['gifs', 'videos', 'images'] as const) {
      const list = output[key]
      if (!Array.isArray(list)) continue
      for (const item of list as Record<string, unknown>[]) {
        const filename = String(item.filename ?? '')
        if (!filename) continue
        const format = item.format ? String(item.format) : undefined
        const isVideo =
          key !== 'images' || /\.(mp4|webm|mov|mkv)$/i.test(filename) || Boolean(format)
        files.push({
          filename,
          subfolder: String(item.subfolder ?? ''),
          type: String(item.type ?? 'output'),
          kind: isVideo ? 'video' : 'image',
          format,
          frameRate: typeof item.frame_rate === 'number' ? item.frame_rate : undefined,
        })
      }
    }
    for (const key of ['audio'] as const) {
      const list = output[key]
      if (!Array.isArray(list)) continue
      for (const item of list as Record<string, unknown>[]) {
        const filename = String(item.filename ?? '')
        if (!filename) continue
        files.push({
          filename,
          subfolder: String(item.subfolder ?? ''),
          type: String(item.type ?? 'output'),
          kind: 'audio',
        })
      }
    }
  }

  const status = entry.status
  const outcome =
    status?.status_str === 'error'
      ? 'error'
      : status?.completed
        ? 'completed'
        : 'unknown'

  let error: string | undefined
  if (outcome === 'error') {
    const failed = status?.messages?.find(([kind]) => kind === 'execution_error')
    const detail = failed?.[1] as { exception_message?: string; node_type?: string } | undefined
    error = detail?.node_type
      ? `${detail.node_type}: ${detail.exception_message ?? 'execution failed'}`
      : (detail?.exception_message ?? 'execution failed')
  }

  // ComfyUI records execution timestamps in the history status messages; their
  // difference is the render time the node shows as elapsed.
  let startedAt: number | undefined
  let finishedAt: number | undefined
  for (const message of status?.messages ?? []) {
    if (!Array.isArray(message)) continue
    const [kind, data] = message
    const timestamp = typeof data?.timestamp === 'number' ? data.timestamp : undefined
    if (timestamp === undefined || !Number.isFinite(timestamp)) continue
    if (kind === 'execution_start') startedAt = timestamp
    else if (kind === 'execution_success') finishedAt = timestamp
  }
  const elapsedMs =
    startedAt !== undefined && finishedAt !== undefined && finishedAt >= startedAt
      ? finishedAt - startedAt
      : undefined

  return { promptId, outcome, files, error, elapsedMs }
}

export interface ComfyProgress {
  promptId: string
  nodeId: string
  value: number
  max: number
}

export type ComfyEvent =
  | { type: 'progress'; data: ComfyProgress }
  | { type: 'executing'; promptId: string; nodeId: string | null }
  | { type: 'queued'; promptId: string; number: number }
  | { type: 'error'; promptId: string; message: string }
  | { type: 'status'; queueRemaining: number }

export interface ComfyClientOptions {
  /** Base URL, no trailing slash. Used for display and for websocket routing. */
  url: string
  /**
   * Where requests actually go. Differs from `url` when a proxy is in play: the
   * user configures `http://127.0.0.1:8188`, but the browser has to talk to
   * `/comfy` on its own origin because ComfyUI sends no CORS headers.
   */
  base?: string
  /** Client id ties this tab's websocket to the prompts it submitted. */
  clientId?: string
  /** Host access token, read per request; only sent on proxied `/comfy` paths. */
  getToken?: () => string
}

/** Raised when ComfyUI rejects a prompt, carrying its per-node reasons. */
export class ComfyPromptError extends Error {
  readonly nodeErrors: string[]

  constructor(message: string, nodeErrors: string[] = []) {
    super(message)
    this.name = 'ComfyPromptError'
    this.nodeErrors = nodeErrors
  }
}

export interface UploadResult {
  /** Name to pass to a LoadImage / LoadAudio node. */
  name: string
  subfolder: string
  type: string
}

export class ComfyClient {
  /** Configured address, shown in the UI. */
  readonly url: string
  /** Where this client actually sends requests. */
  readonly base: string
  readonly clientId: string
  private readonly getToken?: () => string

  constructor(options: ComfyClientOptions) {
    this.url = options.url.replace(/\/+$/, '')
    this.base = (options.base ?? options.url).replace(/\/+$/, '')
    this.clientId = options.clientId ?? `scenvo-${Math.random().toString(36).slice(2, 10)}`
    this.getToken = options.getToken
  }

  private authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const headers = { ...extra }
    if (this.base.startsWith('/')) {
      const token = this.getToken?.()
      if (token) headers['x-scenvo-token'] = token
    }
    return headers
  }

  private async request<T>(path: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const headers = this.authHeaders((init?.headers as Record<string, string> | undefined) ?? {})
      const response = await fetch(`${this.base}${path}`, { ...init, headers, signal: controller.signal })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`ComfyUI ${path} returned ${response.status}: ${text.slice(0, 300)}`)
      }
      return (await response.json()) as T
    } finally {
      clearTimeout(timer)
    }
  }

  /** Reachability probe. Returns null rather than throwing, for UI polling. */
  async ping(): Promise<ComfyStats | null> {
    try {
      return await this.stats()
    } catch {
      return null
    }
  }

  async stats(): Promise<ComfyStats> {
    const raw = await this.request<{
      system: {
        comfyui_version?: string
        python_version?: string
        ram_total?: number
        ram_free?: number
      }
      devices?: { name?: string; type?: string; vram_total?: number; vram_free?: number }[]
    }>('/system_stats')

    return {
      comfyVersion: raw.system?.comfyui_version ?? 'unknown',
      pythonVersion: raw.system?.python_version ?? 'unknown',
      ramTotal: raw.system?.ram_total ?? 0,
      ramFree: raw.system?.ram_free ?? 0,
      devices: (raw.devices ?? []).map((device) => ({
        name: device.name ?? 'unknown',
        type: device.type ?? 'cuda',
        vramTotal: device.vram_total ?? 0,
        vramFree: device.vram_free ?? 0,
      })),
    }
  }

  /**
   * Uploads a file into ComfyUI's `input` directory.
   *
   * The same endpoint handles images, video and audio; ComfyUI routes by the
   * file's extension, so the filename matters more than the mime type.
   */
  async upload(file: File, name?: string): Promise<UploadResult> {
    const form = new FormData()
    form.append('image', file, name ?? file.name)
    form.append('overwrite', 'true')
    form.append('type', 'input')

    const raw = await this.request<{ name: string; subfolder?: string; type?: string }>(
      '/upload/image',
      { method: 'POST', body: form },
      120000,
    )

    return {
      name: raw.name,
      subfolder: raw.subfolder ?? '',
      type: raw.type ?? 'input',
    }
  }

  /** `/view` URL for an output file. */
  viewUrl(file: { filename: string; subfolder?: string; type?: string }): string {
    const params = new URLSearchParams({
      filename: file.filename,
      subfolder: file.subfolder ?? '',
      type: file.type ?? 'output',
    })
    return `${this.base}/view?${params.toString()}`
  }

  /**
   * Submits an API-format prompt.
   *
   * Validation failures come back as 400 with a `node_errors` map; those are
   * flattened into readable lines because "prompt rejected" alone tells a user
   * nothing about which node is wrong.
   */
  async queue(prompt: Record<string, unknown>, extraData: Record<string, unknown> = {}): Promise<string> {
    const response = await fetch(`${this.base}/prompt`, {
      method: 'POST',
      headers: this.authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prompt, client_id: this.clientId, extra_data: extraData }),
    })

    const text = await response.text()
    let body: {
      prompt_id?: string
      error?: { message?: string; details?: string }
      node_errors?: Record<string, { errors?: { message?: string; details?: string }[] }>
    } = {}
    try {
      body = JSON.parse(text) as typeof body
    } catch {
      /* a non-JSON body only ever accompanies a hard failure */
    }

    if (!response.ok || !body.prompt_id) {
      const lines: string[] = []
      if (body.error?.message) lines.push(body.error.message)
      if (body.error?.details) lines.push(body.error.details)
      for (const [nodeId, entry] of Object.entries(body.node_errors ?? {})) {
        for (const error of entry.errors ?? []) {
          lines.push(`node ${nodeId}: ${error.message ?? error.details ?? 'invalid'}`)
        }
      }
      throw new ComfyPromptError(
        lines[0] ?? `ComfyUI rejected the prompt (${response.status})`,
        lines,
      )
    }

    return body.prompt_id
  }

  async queueState(): Promise<ComfyQueueState> {
    const raw = await this.request<{
      queue_running?: [number, string, Record<string, unknown>, Record<string, unknown>, string[]][]
      queue_pending?: [number, string, Record<string, unknown>, Record<string, unknown>, string[]][]
    }>('/queue')

    const map = (items: typeof raw.queue_running): ComfyQueueItem[] =>
      (items ?? []).map((item) => ({ number: item[0], promptId: item[1] }))

    return { running: map(raw.queue_running), pending: map(raw.queue_pending) }
  }

  /** Cancels a queued prompt, or interrupts it if it is already running. */
  async cancel(promptId: string): Promise<void> {
    const state = await this.queueState().catch(() => ({ running: [], pending: [] }))

    if (state.pending.some((item) => item.promptId === promptId)) {
      await fetch(`${this.base}/queue`, {
        method: 'POST',
        headers: this.authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ delete: [promptId] }),
      })
      return
    }

    if (state.running.some((item) => item.promptId === promptId)) {
      await fetch(`${this.base}/interrupt`, { method: 'POST', headers: this.authHeaders() })
    }
  }

  async history(promptId: string): Promise<ComfyHistoryEntry | null> {
    const raw = await this.request<ComfyHistoryPayload>(`/history/${promptId}`)
    const entry = raw[promptId]
    return entry ? parseHistoryEntry(promptId, entry) : null
  }

  /**
   * Recent history entries, newest first.
   *
   * Used to show work this tab did not submit: another browser, or a prompt
   * queued before a crash. ComfyUI returns the newest `maxItems` prompts in
   * execution order, so the list is reversed for display.
   */
  async historyList(maxItems = 12): Promise<ComfyHistoryEntry[]> {
    const raw = await this.request<ComfyHistoryPayload>(`/history?max_items=${maxItems}`)
    return Object.entries(raw)
      .map(([promptId, entry]) => parseHistoryEntry(promptId, entry))
      .reverse()
  }

  /** Downloads an output file as a Blob. */
  /** Host token for `<img>`/direct download URLs; returns null when direct to ComfyUI. */
  authQuery(): string | null {
    if (!this.base.startsWith('/')) return null
    const token = this.getToken?.()
    return token || null
  }

  async download(file: ComfyOutputFile): Promise<Blob> {
    const response = await fetch(this.viewUrl(file), { headers: this.authHeaders() })
    if (!response.ok) throw new Error(`Could not download ${file.filename} (${response.status})`)
    return response.blob()
  }

  /**
   * Opens the event stream.
   *
   * ComfyUI sends `executing` with a null node when a prompt finishes, which is
   * the only reliable completion signal — `progress` stops at the last node and
   * says nothing about decoding or encoding that follows it.
   */
  connect(onEvent: (event: ComfyEvent) => void): () => void {
    let socket: WebSocket | null = null
    let closed = false
    let retry: ReturnType<typeof setTimeout> | null = null
    let attempts = 0

    const open = () => {
      if (closed) return
      // Derive the socket origin from the request base, which is a real origin
      // in both the direct and the proxied case.
      const origin = this.base.startsWith('http')
        ? this.base
        : `${location.protocol}//${location.host}${this.base}`
      const protocol = origin.startsWith('https') ? 'wss' : 'ws'
      const host = origin.replace(/^https?:\/\//, '')
      const token = this.authQuery()
      const tokenParam = token ? `&token=${encodeURIComponent(token)}` : ''
      socket = new WebSocket(
        `${protocol}://${host}/ws?clientId=${encodeURIComponent(this.clientId)}${tokenParam}`,
      )

      socket.onopen = () => {
        attempts = 0
      }

      socket.onmessage = (event) => {
        if (typeof event.data !== 'string') return
        let message: { type?: string; data?: Record<string, unknown> }
        try {
          message = JSON.parse(event.data)
        } catch {
          return
        }

        const data = message.data ?? {}
        switch (message.type) {
          case 'progress':
            onEvent({
              type: 'progress',
              data: {
                promptId: String(data.prompt_id ?? ''),
                nodeId: String(data.node ?? ''),
                value: Number(data.value ?? 0),
                max: Number(data.max ?? 0),
              },
            })
            break
          case 'executing':
            onEvent({
              type: 'executing',
              promptId: String(data.prompt_id ?? ''),
              nodeId: data.node === null || data.node === undefined ? null : String(data.node),
            })
            break
          case 'execution_start':
            onEvent({
              type: 'executing',
              promptId: String(data.prompt_id ?? ''),
              nodeId: '',
            })
            break
          case 'execution_error':
            onEvent({
              type: 'error',
              promptId: String(data.prompt_id ?? ''),
              message: String(
                (data.exception_message as string | undefined) ?? 'execution failed',
              ),
            })
            break
          case 'status':
            onEvent({
              type: 'status',
              queueRemaining: Number(
                (data.status as { exec_info?: { queue_remaining?: number } } | undefined)?.exec_info
                  ?.queue_remaining ?? 0,
              ),
            })
            break
          default:
            break
        }
      }

      socket.onclose = () => {
        if (closed) return
        // Back off to a slow retry rather than hammering a server that is down.
        attempts += 1
        retry = setTimeout(open, Math.min(15000, 800 * attempts))
      }

      socket.onerror = () => socket?.close()
    }

    open()

    return () => {
      closed = true
      if (retry) clearTimeout(retry)
      socket?.close()
    }
  }
}
