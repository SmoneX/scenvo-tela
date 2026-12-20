/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * tela runtime: turns a media node into tela HTTP work.
 *
 * Where the ComfyUI runtime edits an imported API-format graph, this one sends
 * the node's prompt, parameters and wired media straight to `tela serve`:
 * `POST /v1/videos` for clips (async, polled) and `/v1/images/*` for stills
 * (sync). Runtime state is mirrored into the existing comfy store so the
 * status bar, hardware panel and task list keep working unchanged.
 */

import {
  durationToFrames,
  imageWorkflowPrompt,
  normalizeImageParams,
  normalizeParams,
  outpaintPadPixels,
  outpaintSize,
  qwenWorkingSize,
  resolveOutputSize,
  textImageSize,
  type GenerationJob,
  type ImageEditParams,
  type ImageMode,
  type ImagePad,
  type ScenvoDocument,
  type ScenvoNode,
  type VideoGenerationParams,
} from '@scenvo/core'

import { messages, translate } from '@/i18n/messages'
import { useCanvasStore } from '@/store/canvasStore'
import { useUiStore } from '@/store/uiStore'
import { getAsset } from '@/lib/db'
import { importFile, type ImportedMedia } from '@/lib/media'
import { collectReferences } from '@/lib/references'
import { resolveImageMaskSelection } from '@/lib/selection'
import { useComfyStore } from '@/providers/comfy/comfyStore'
import type { ComfyQueueItem, ComfyStats } from '@/providers/comfy/client'
import { hostFetch } from '@/providers/host/client'

import { telaClient, type TelaImageResponse, type TelaVideoJob } from './client'
import { useTelaStore } from './telaStore'

type MediaKind = 'image' | 'video' | 'audio'

export type TelaSubmitFailure =
  | {
      ok: false
      reason:
        | 'not-media'
        | 'empty-prompt'
        | 'no-source'
        | 'no-mask'
        | 'no-pad'
        | 'no-voice'
        | 'no-workflow'
        | 'offline'
        | 'upload'
        | 'rejected'
      message: string
    }
  | { ok: true; promptId: string }

function fail(reason: Extract<TelaSubmitFailure, { ok: false }>['reason'], message: string): TelaSubmitFailure {
  return { ok: false, reason, message }
}

function toast(key: keyof typeof messages.zh, params?: Record<string, string | number>): void {
  const ui = useUiStore.getState()
  ui.pushToast(translate(ui.locale, key, params), 'success')
}

interface HostStatusShape {
  ok?: boolean
  ram?: { total: number; free: number }
  engine?: { status?: string; health?: Record<string, unknown> | null }
  config?: { launch?: { extraArgs?: unknown } }
}

function parseLaunchSteps(extraArgs: unknown): number | null {
  if (!Array.isArray(extraArgs)) return null
  const args = extraArgs.filter((item): item is string => typeof item === 'string')
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    const inline = /^--steps=(\d+)$/.exec(arg)
    if (inline) return Number(inline[1])
    if (arg === '--steps' && args[i + 1]) {
      const n = Number(args[i + 1])
      if (Number.isFinite(n) && n > 0) return Math.round(n)
    }
  }
  if (args.some((arg) => /anyflow2/i.test(arg))) return 4
  return null
}

// ---------------------------------------------------------------------------
// probe & monitoring
// ---------------------------------------------------------------------------

function readPath(source: unknown, dotted: string): unknown {
  let current: unknown = source
  for (const part of dotted.split('.')) {
    if (current && typeof current === 'object') current = (current as Record<string, unknown>)[part]
    else return undefined
  }
  return current
}

function healthNumber(health: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = readPath(health, key)
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

function healthString(health: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = readPath(health, key)
    if (typeof value === 'string' && value) return value
  }
  return undefined
}

/** Folds tela's `/health` (and the host's RAM reading) into the shape the panels draw. */
export function mapHealthToStats(
  health: Record<string, unknown>,
  ram: { total: number; free: number } | null,
): ComfyStats {
  const gpuName = healthString(health, ['gpu.name', 'gpu_name', 'gpu', 'device.name']) ?? 'GPU'
  const totalMb = healthNumber(health, [
    'gpu.vram_total_mb',
    'vram_total_mb',
    'gpu.total_mb',
    'vram_total_mb_total',
  ])
  const freeMb = healthNumber(health, ['gpu.vram_free_mb', 'vram_free_mb', 'gpu.free_mb'])
  const totalBytes = healthNumber(health, ['gpu.vram_total_bytes', 'vram_total_bytes'])
  const freeBytes = healthNumber(health, ['gpu.vram_free_bytes', 'vram_free_bytes'])

  const vramTotal = totalBytes ?? (totalMb ? totalMb * 1024 * 1024 : 0)
  const vramFree = freeBytes ?? (freeMb ? freeMb * 1024 * 1024 : 0)

  const version = healthString(health, ['version', 'tela_version', 'server_version']) ?? ''

  return {
    comfyVersion: version ? `tela ${version}` : 'tela',
    pythonVersion: gpuName,
    ramTotal: ram?.total ?? 0,
    ramFree: ram?.free ?? 0,
    devices: gpuName || vramTotal ? [{ name: gpuName, type: 'cuda', vramTotal, vramFree }] : [],
  }
}

export async function probe(): Promise<void> {
  const store = useTelaStore.getState()
  store.setProbing(true)

  let viaHost = false
  let ram: { total: number; free: number } | null = null
  let launchSteps: number | null = null
  try {
    const status = await hostFetch<HostStatusShape>('/api/host/status')
    viaHost = Boolean(status?.ok)
    if (status?.ram) ram = status.ram
    launchSteps = parseLaunchSteps(status?.config?.launch?.extraArgs)
  } catch {
    viaHost = false
  }
  useTelaStore.getState().setViaHost(viaHost)
  useTelaStore.getState().setScheduleSteps(viaHost ? launchSteps : null)

  try {
    const health = await telaClient.health()
    useTelaStore.getState().setHealth(health)
    useComfyStore.getState().setStats(mapHealthToStats(health, ram))
    void refreshQueue()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    useTelaStore.getState().setHealth(null, message)
    useComfyStore.getState().setStats(null, `tela: ${message}`)
  } finally {
    useTelaStore.getState().setProbing(false)
  }
}

export async function refreshQueue(): Promise<void> {
  try {
    const list = await telaClient.listVideos()
    const items = Array.isArray(list?.data) ? list.data : []
    const running: ComfyQueueItem[] = []
    const pending: ComfyQueueItem[] = []
    items.forEach((job, index) => {
      const item = { promptId: job.id, number: index + 1 }
      if (job.status === 'in_progress') running.push(item)
      else if (job.status === 'queued') pending.push(item)
    })
    useComfyStore.getState().setQueue(running, pending)
  } catch {
    /* probe already reports reachability */
  }
}

let monitorTimer: ReturnType<typeof setInterval> | null = null

export function startMonitoring(intervalMs = 5000): void {
  if (monitorTimer) return
  void probe()
  monitorTimer = setInterval(() => void probe(), intervalMs)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('focus', onVisible)
}

export function stopMonitoring(): void {
  if (monitorTimer) clearInterval(monitorTimer)
  monitorTimer = null
  document.removeEventListener('visibilitychange', onVisible)
  window.removeEventListener('focus', onVisible)
}

function onVisible(): void {
  if (document.visibilityState !== 'visible') return
  void probe()
}

// ---------------------------------------------------------------------------
// helpers shared with the node model
// ---------------------------------------------------------------------------

/** Scenvo writes `@图片1`; tela speaks `<Picture 1>` / `<Video 1>` / `<Audio 1>`. */
export function toTelaPrompt(text: string): string {
  return text
    .replace(/@(?:图片|Image|image)\s*(\d+)/g, '<Picture $1>')
    .replace(/@(?:视频|Video|video)\s*(\d+)/g, '<Video $1>')
    .replace(/@(?:音频|Audio|audio)\s*(\d+)/g, '<Audio $1>')
    .replace(/<image\s*(\d+)>/gi, '<Picture $1>')
}

function wiredPromptText(doc: ScenvoDocument, nodeId: string): string {
  for (const edge of doc.edges) {
    if (edge.target !== nodeId) continue
    const source = doc.nodes.find((node) => node.id === edge.source)
    if (source?.type !== 'text') continue
    const text = (source.data as { text?: string }).text?.trim()
    if (text) return text
  }
  return ''
}

function referencedNodes(
  doc: ScenvoDocument,
  nodeId: string,
  kinds: readonly MediaKind[],
): ScenvoNode[] {
  return collectReferences(doc, nodeId, 'zh')
    .filter((ref) => kinds.includes(ref.kind))
    .map((ref) => doc.nodes.find((node) => node.id === ref.nodeId))
    .filter((node): node is ScenvoNode => Boolean(node))
}

function extensionFor(name: string, mime: string): string {
  const fromName = /\.[a-z0-9]{2,5}$/i.exec(name)?.[0]
  if (fromName) return fromName.toLowerCase()
  if (mime.startsWith('video/')) return '.mp4'
  if (mime.startsWith('audio/')) return '.wav'
  return '.png'
}

async function appendAsset(form: FormData, field: string, assetId: string | undefined, refId: string): Promise<boolean> {
  if (!assetId) return false
  const record = await getAsset(assetId)
  if (!record) return false
  const ext = extensionFor(record.name, record.mime)
  const name = `${refId.slice(0, 12).replace(/[^a-z0-9]/gi, '')}${ext}`
  form.append(field, new File([record.blob], name, { type: record.mime }), name)
  return true
}

function recordQueued(promptId: string, node: ScenvoNode, kind: 'image' | 'video'): void {
  useCanvasStore.getState().patchJob(node.id, {
    status: 'queued',
    promptId,
    requestedAt: Date.now(),
    progress: 0,
    message: undefined,
  })
  useComfyStore.getState().addTask({
    promptId,
    nodeId: node.id,
    nodeTitle: node.title ?? kind[0]!.toUpperCase() + kind.slice(1),
    progress: 0,
    queuedAt: Date.now(),
    status: 'queued',
  })
}

function fallbackMime(kind: MediaKind): string {
  return kind === 'video' ? 'video/mp4' : kind === 'image' ? 'image/png' : 'audio/mpeg'
}

function attachImageResult(sourceId: string, imported: ImportedMedia): void {
  const canvas = useCanvasStore.getState()
  const source = canvas.doc.nodes.find((entry) => entry.id === sourceId)
  if (!source || source.type !== 'image') return

  const data = source.data as { params?: ImageEditParams; prompt?: string }
  canvas.addLinkedNode(
    sourceId,
    'image',
    {
      x: Math.round(source.position.x + source.size.width + 72),
      y: Math.round(source.position.y),
    },
    {
      assetId: imported.assetId,
      previewUrl: imported.previewUrl,
      fileName: imported.name,
      mime: imported.mime,
      width: imported.width,
      height: imported.height,
      params: data.params,
      prompt: data.prompt,
    },
    { select: false },
  )
}

function attachInPlace(
  nodeId: string,
  kind: MediaKind,
  imported: ImportedMedia,
  renderMs?: number,
): void {
  const patch: Record<string, unknown> = {
    assetId: imported.assetId,
    previewUrl: imported.previewUrl,
    fileName: imported.name,
    mime: imported.mime,
    duration: imported.duration,
  }
  if (kind === 'audio') {
    patch.waveform = imported.waveform
  } else {
    patch.width = imported.width
    patch.height = imported.height
  }
  if (kind === 'video') patch.renderMs = renderMs
  useCanvasStore
    .getState()
    .applyMedia(nodeId, patch, { label: kind === 'audio' ? 'Voice ready' : 'Clip ready' })
}

// ---------------------------------------------------------------------------
// video jobs
// ---------------------------------------------------------------------------

interface TrackedJob {
  nodeId: string
}

const tracked = new Map<string, TrackedJob>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const finalizing = new Set<string>()
const errorCounts = new Map<string, number>()
const abortMap = new Map<string, AbortController>()

function locate(promptId: string): TrackedJob | null {
  const known = tracked.get(promptId)
  if (known) return known
  for (const node of useCanvasStore.getState().doc.nodes) {
    if (node.type !== 'video' && node.type !== 'image') continue
    const job = (node.data as { job?: GenerationJob }).job
    if (job?.promptId !== promptId) continue
    const entry = { nodeId: node.id }
    tracked.set(promptId, entry)
    return entry
  }
  return null
}

function clearTimer(promptId: string): void {
  const timer = timers.get(promptId)
  if (timer) clearTimeout(timer)
  timers.delete(promptId)
}

function markFailed(promptId: string, message: string): void {
  clearTimer(promptId)
  tracked.delete(promptId)
  errorCounts.delete(promptId)
  const target = locate(promptId)
  if (target) {
    useCanvasStore.getState().patchJob(target.nodeId, { status: 'failed', message })
    useCanvasStore.getState().setRunningNode(null)
  }
  useComfyStore.getState().patchTask(promptId, { status: 'failed', message })
}

function schedulePoll(promptId: string, delayMs: number): void {
  clearTimer(promptId)
  const timer = setTimeout(() => {
    timers.delete(promptId)
    void pollOnce(promptId)
  }, delayMs)
  timers.set(promptId, timer)
}

function ensurePolling(promptId: string, nodeId?: string): void {
  if (nodeId) tracked.set(promptId, { nodeId })
  if (!timers.has(promptId) && !finalizing.has(promptId)) schedulePoll(promptId, 600)
}

async function pollOnce(promptId: string): Promise<void> {
  if (finalizing.has(promptId)) return
  let job: TelaVideoJob
  try {
    job = await telaClient.getVideo(promptId)
    errorCounts.delete(promptId)
  } catch (error) {
    const count = (errorCounts.get(promptId) ?? 0) + 1
    errorCounts.set(promptId, count)
    if (count >= 30) {
      markFailed(promptId, `与 tela 的连接中断: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    schedulePoll(promptId, 1500)
    return
  }

  const status = String(job.status ?? '')
  const progress =
    typeof job.progress === 'number' ? Math.max(0, Math.min(1, job.progress / 100)) : undefined

  if (status === 'completed') {
    await finalizeVideo(promptId, job)
    return
  }
  if (status === 'failed' || status === 'cancelled') {
    const raw = job.error
    const message =
      typeof raw === 'string' ? raw : raw?.message ?? 'tela 渲染失败'
    markFailed(promptId, message)
    return
  }

  const mapped: 'queued' | 'running' = status === 'in_progress' ? 'running' : 'queued'
  const target = locate(promptId)
  if (target) {
    useCanvasStore.getState().patchJob(target.nodeId, {
      status: mapped,
      progress: progress ?? 0,
    })
    if (mapped === 'running') useCanvasStore.getState().setRunningNode(target.nodeId)
  }
  useComfyStore.getState().patchTask(promptId, { status: mapped, progress: progress ?? 0 })
  schedulePoll(promptId, 1000)
}

function resolveRenderMs(job: TelaVideoJob | undefined, requestedAt: number | undefined): number | undefined {
  const wall = job?.tela?.wall_ms
  if (typeof wall === 'number' && wall > 0) return Math.round(wall)
  if (typeof job?.elapsed_s === 'number' && job.elapsed_s > 0) return Math.round(job.elapsed_s * 1000)
  if (typeof requestedAt === 'number') return Math.max(0, Date.now() - requestedAt)
  return undefined
}

async function finalizeVideo(promptId: string, job?: TelaVideoJob): Promise<void> {
  if (finalizing.has(promptId)) return
  finalizing.add(promptId)
  clearTimer(promptId)
  const target = locate(promptId)

  try {
    const blob = await telaClient.videoContent(promptId)
    const file = new File([blob], `scenvo_${promptId}.mp4`, {
      type: blob.type || fallbackMime('video'),
    })
    const imported = await importFile(file)

    if (target) {
      const node = useCanvasStore.getState().doc.nodes.find((entry) => entry.id === target.nodeId)
      const requestedAt = (node?.data as { job?: GenerationJob } | undefined)?.job?.requestedAt
      const renderMs = resolveRenderMs(job, requestedAt)
      attachInPlace(target.nodeId, 'video', imported, renderMs)
      useCanvasStore.getState().patchJob(target.nodeId, {
        status: 'done',
        progress: 1,
        message: undefined,
        currentNode: undefined,
      })
      useCanvasStore.getState().setRunningNode(null)
    }
    useComfyStore.getState().patchTask(promptId, { status: 'done', progress: 1 })
    toast('video.done')
    void telaClient.deleteVideo(promptId).catch(() => undefined)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not download the result.'
    if (target) {
      useCanvasStore.getState().patchJob(target.nodeId, { status: 'failed', message })
      useCanvasStore.getState().setRunningNode(null)
    }
    useComfyStore.getState().patchTask(promptId, { status: 'failed', message })
  } finally {
    tracked.delete(promptId)
    finalizing.delete(promptId)
    errorCounts.delete(promptId)
  }
}

// ---------------------------------------------------------------------------
// submission
// ---------------------------------------------------------------------------

export async function submitGeneration(nodeId: string): Promise<TelaSubmitFailure> {
  const doc = useCanvasStore.getState().doc
  const node = doc.nodes.find((entry) => entry.id === nodeId)
  if (!node) return fail('not-media', 'No such node.')

  switch (node.type) {
    case 'video':
      return submitVideo(doc, node as ScenvoNode<'video'>)
    case 'image':
      return submitImage(doc, node as ScenvoNode<'image'>)
    case 'audio':
      return fail('no-workflow', 'tela 不提供语音合成（TTS）。音频节点请切换到 ComfyUI 引擎。')
    default:
      return fail('not-media', 'This node cannot be generated.')
  }
}

function offlineCheck(): TelaSubmitFailure | null {
  const store = useTelaStore.getState()
  if (store.online) return null
  return fail(
    'offline',
    `tela 服务不可用${store.error ? `（${store.error}）` : ''}。请先在本机引擎面板启动 tela serve。`,
  )
}

async function submitVideo(
  doc: ScenvoDocument,
  node: ScenvoNode<'video'>,
): Promise<TelaSubmitFailure> {
  const params: VideoGenerationParams = normalizeParams(node.data.params)
  const typed = node.data.prompt?.trim() ?? ''
  const wired = wiredPromptText(doc, node.id)
  const rawPrompt = typed || wired
  if (!rawPrompt) return fail('empty-prompt', 'Write a prompt, or wire a text node in.')

  const down = offlineCheck()
  if (down) return down

  const form = new FormData()
  form.append('prompt', toTelaPrompt(rawPrompt))

  const frames = durationToFrames(params.duration)
  form.append('frames', String(frames))
  const { width, height } = resolveOutputSize(params.aspectRatio, params.megapixels)
  form.append('size', `${width}x${height}`)
  // Step count is deliberately not sent: the launch flags hold the schedule
  // that matches the loaded LoRA (4-step AnyFlow2 vs 6-step base), and a
  // per-request override from the ComfyUI-oriented node default (10) would
  // break that match.
  form.append('seed', String(params.seed ?? -1))

  for (const ref of referencedNodes(doc, node.id, ['image', 'video', 'audio'])) {
    const kind = ref.type === 'image' ? 'image' : ref.type === 'video' ? 'video' : 'audio'
    const assetId = (ref.data as { assetId?: string }).assetId
    await appendAsset(form, kind, assetId, ref.id)
  }

  try {
    const job = await telaClient.createVideo(form)
    if (!job?.id) throw new Error('tela 没有返回任务 id')
    recordQueued(job.id, node, 'video')
    if (!node.data.prompt?.trim() && wired) {
      useCanvasStore.getState().updateNodeData(node.id, { prompt: wired })
    }
    useCanvasStore.getState().updateVideoParams(node.id, params)
    ensurePolling(job.id, node.id)
    return { ok: true, promptId: job.id }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    useCanvasStore.getState().patchJob(node.id, { status: 'failed', message })
    return fail('rejected', message)
  }
}

/**
 * Fixed half of the outpaint and removal prompts, matching the ComfyUI
 * workflows. Outpaint really does fill the new border with gray; removal has no
 * green overlay here because tela repaints the mask directly.
 */
const TELA_BASE_PROMPT: Partial<Record<ImageMode, string>> = {
  outpaint: '移除图像中的灰色区域，无缝自然延展为完整图像。',
  remove: '移除选中区域内的内容，自然补全背景。',
}

function telaImagePrompt(mode: ImageMode, detail: string): string {
  const base = TELA_BASE_PROMPT[mode]
  if (!base) return detail
  return detail ? `${base} ${detail}` : base
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('无法生成扩边画布'))),
      'image/png',
    )
  })
}

interface OutpaintCanvas {
  canvas: Blob
  mask: Blob
  width: number
  height: number
}

/** Outpaint output size on tela: the padded frame rounded up to a 32-px grid. */
export function telaOutpaintSize(
  source: { width: number; height: number },
  pad: ImagePad,
): { width: number; height: number } {
  const padded = outpaintSize(source, pad)
  const align = (value: number) => Math.max(32, Math.ceil(value / 32) * 32)
  return { width: align(padded.width), height: align(padded.height) }
}

/** Grows the source into a gray padded canvas plus a white-border edit mask. */
async function buildOutpaintCanvas(blob: Blob, pad: ImagePad): Promise<OutpaintCanvas> {
  const bitmap = await createImageBitmap(blob)
  const width = bitmap.width
  const height = bitmap.height
  const left = outpaintPadPixels(width, pad.left)
  const top = outpaintPadPixels(height, pad.top)
  const { width: outW, height: outH } = telaOutpaintSize({ width, height }, pad)
  const right = outW - left - width
  const bottom = outH - top - height

  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建扩边画布')
  // The same neutral gray ImagePadForOutpaint fills the new border with.
  ctx.fillStyle = '#808080'
  ctx.fillRect(0, 0, outW, outH)
  ctx.drawImage(bitmap, left, top)
  bitmap.close()

  const mask = document.createElement('canvas')
  mask.width = outW
  mask.height = outH
  const mctx = mask.getContext('2d')
  if (!mctx) throw new Error('无法创建扩边蒙版')
  mctx.fillStyle = '#000'
  mctx.fillRect(0, 0, outW, outH)
  mctx.fillStyle = '#fff'
  if (top > 0) mctx.fillRect(0, 0, outW, top)
  if (bottom > 0) mctx.fillRect(0, outH - bottom, outW, bottom)
  const middleH = outH - top - bottom
  if (left > 0 && middleH > 0) mctx.fillRect(0, top, left, middleH)
  if (right > 0 && middleH > 0) mctx.fillRect(outW - right, top, right, middleH)

  return {
    canvas: await canvasToBlob(canvas),
    mask: await canvasToBlob(mask),
    width: outW,
    height: outH,
  }
}

function nodeSize(node: ScenvoNode | undefined): { width: number; height: number } | undefined {
  const data = node?.data as { width?: number; height?: number } | undefined
  return data?.width && data?.height ? { width: data.width, height: data.height } : undefined
}

async function submitImage(
  doc: ScenvoDocument,
  node: ScenvoNode<'image'>,
): Promise<TelaSubmitFailure> {
  const params = normalizeImageParams(node.data.params)
  const mode: ImageMode = params.mode
  const typed = node.data.prompt?.trim() ?? ''
  const wired = wiredPromptText(doc, node.id)
  const prompt = toTelaPrompt(telaImagePrompt(mode, imageWorkflowPrompt(typed || wired)))

  if ((mode === 'text' || mode === 'edit' || mode === 'inpaint') && !prompt) {
    return fail(
      'empty-prompt',
      mode === 'inpaint'
        ? 'Describe what should appear in the mask.'
        : mode === 'text'
          ? 'Describe the picture first.'
          : 'Describe the edit first.',
    )
  }

  const own = Boolean((node.data as { assetId?: string }).assetId)
  const wiredImages = mode === 'text' ? [] : referencedNodes(doc, node.id, ['image'])
  if (mode === 'outpaint' && !own) {
    return fail('no-source', 'Load a picture into this node first.')
  }
  if ((mode === 'remove' || mode === 'inpaint') && !own && wiredImages.length === 0) {
    return fail('no-source', 'Load a picture into this node first.')
  }
  if (
    mode === 'outpaint' &&
    params.pad.left === 0 &&
    params.pad.top === 0 &&
    params.pad.right === 0 &&
    params.pad.bottom === 0
  ) {
    return fail('no-pad', 'Choose how much to extend on at least one side.')
  }

  const selection = resolveImageMaskSelection(doc, node.id)
  if ((mode === 'remove' || mode === 'inpaint') && !selection) {
    return fail('no-mask', 'Paint the area to change first.')
  }

  const down = offlineCheck()
  if (down) return down

  const promptId = `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const controller = new AbortController()
  abortMap.set(promptId, controller)
  recordQueued(promptId, node, 'image')
  useCanvasStore.getState().patchJob(node.id, { status: 'running', progress: 0.1 })
  useComfyStore.getState().patchTask(promptId, { status: 'running', progress: 0.1 })

  try {
    let response: TelaImageResponse

    if (mode === 'text') {
      const frame = textImageSize(params.resolution, params.aspect)
      response = await telaClient.generateImage(
        {
          prompt,
          // `auto` has no table frame; a square at the chosen budget keeps the
          // encoder's native latent shape the way the ComfyUI workflow does.
          size: frame
            ? `${frame.width}x${frame.height}`
            : `${params.resolution}x${params.resolution}`,
          seed: params.seed ?? -1,
          n: 1,
          response_format: 'b64_json',
        },
        controller.signal,
      )
    } else {
      const imageNodes = [...(own ? [node] : []), ...wiredImages]
      const form = new FormData()
      form.append('prompt', prompt)
      if (params.seed !== null) form.append('seed', String(params.seed))
      let attached = 0
      if (mode === 'outpaint') {
        const ownId = (node.data as { assetId?: string }).assetId
        const record = ownId ? await getAsset(ownId) : undefined
        if (!record) throw new Error('没有可用的输入图片')
        const padded = await buildOutpaintCanvas(record.blob, params.pad)
        form.append(
          'image',
          new File([padded.canvas], 'outpaint_canvas.png', { type: 'image/png' }),
          'outpaint_canvas.png',
        )
        form.append(
          'mask',
          new File([padded.mask], 'outpaint_mask.png', { type: 'image/png' }),
          'outpaint_mask.png',
        )
        form.append('size', `${padded.width}x${padded.height}`)
        attached = 1
        for (const ref of wiredImages) {
          const assetId = (ref.data as { assetId?: string }).assetId
          if (await appendAsset(form, 'image', assetId, ref.id)) attached += 1
        }
      } else {
        for (const ref of imageNodes) {
          const assetId = (ref.data as { assetId?: string }).assetId
          if (await appendAsset(form, 'image', assetId, ref.id)) attached += 1
        }
        if ((mode === 'remove' || mode === 'inpaint') && selection) {
          await appendAsset(form, 'mask', selection.maskAssetId, `${node.id}_mask`)
        }
        const selectionSource = selection?.upstream
          ? doc.nodes.find((entry) => entry.id === selection.nodeId)
          : undefined
        const sourceSize = nodeSize(selectionSource ?? node) ?? nodeSize(wiredImages[0])
        if (sourceSize) {
          const working = qwenWorkingSize(sourceSize, params.resolution)
          form.append('size', `${working.width}x${working.height}`)
        }
      }
      if (attached === 0) throw new Error('没有可用的输入图片')
      response = await telaClient.editImage(form, controller.signal)
    }

    // A cancel arriving just as the response lands must not show up as a
    // finished picture.
    if (controller.signal.aborted) throw new Error('Cancelled.')
    const b64 = response?.data?.[0]?.b64_json
    if (!b64) throw new Error('tela 返回了空图片结果')
    const binary = atob(b64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const file = new File([bytes], `scenvo-${mode}-${Date.now()}.png`, { type: 'image/png' })
    const imported = await importFile(file)
    if (controller.signal.aborted) throw new Error('Cancelled.')

    attachImageResult(node.id, imported)
    useCanvasStore.getState().patchJob(node.id, {
      status: 'done',
      progress: 1,
      message: undefined,
      currentNode: undefined,
    })
    useCanvasStore.getState().setRunningNode(null)
    useComfyStore.getState().patchTask(promptId, { status: 'done', progress: 1 })
    toast('image.done')

    if (!node.data.prompt?.trim() && wired) {
      useCanvasStore.getState().updateNodeData(node.id, { prompt: wired })
    }
    useCanvasStore.getState().updateImageParams(node.id, params)
    return { ok: true, promptId }
  } catch (error) {
    const cancelled = controller.signal.aborted
    const message = cancelled
      ? 'Cancelled.'
      : error instanceof Error
        ? error.message
        : String(error)
    useCanvasStore.getState().patchJob(node.id, { status: 'failed', message })
    useCanvasStore.getState().setRunningNode(null)
    useComfyStore.getState().patchTask(promptId, { status: 'failed', message })
    return fail('rejected', message)
  } finally {
    abortMap.delete(promptId)
  }
}

export async function cancelGeneration(promptId: string): Promise<void> {
  abortMap.get(promptId)?.abort()
  if (promptId.startsWith('vid_')) {
    await telaClient.deleteVideo(promptId).catch(() => undefined)
  }
  clearTimer(promptId)
  const target = locate(promptId)
  if (target) {
    useCanvasStore.getState().patchJob(target.nodeId, { status: 'failed', message: 'Cancelled.' })
    useCanvasStore.getState().setRunningNode(null)
  }
  useComfyStore.getState().patchTask(promptId, { status: 'failed', message: 'Cancelled.' })
  tracked.delete(promptId)
  errorCounts.delete(promptId)
}

/** Re-attaches to video jobs queued before a reload. */
export async function reconcile(): Promise<void> {
  if (useTelaStore.getState().engine !== 'tela') return
  const canvas = useCanvasStore.getState()

  for (const node of canvas.doc.nodes) {
    if (node.type !== 'image' && node.type !== 'video') continue
    const job = (node.data as { job?: GenerationJob }).job
    if (!job?.promptId) continue
    if (job.status !== 'queued' && job.status !== 'running') continue

    if (job.promptId.startsWith('vid_')) {
      tracked.set(job.promptId, { nodeId: node.id })
      ensurePolling(job.promptId)
    } else if (job.promptId.startsWith('img_')) {
      canvas.patchJob(node.id, {
        status: 'failed',
        message: '页面刷新后无法继续等待这张同步生成的图片，请重新生成。',
      })
    }
  }
}
