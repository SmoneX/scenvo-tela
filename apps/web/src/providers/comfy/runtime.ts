/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * The bridge between a media node and a running ComfyUI.
 *
 * One generation is: collect the references wired into the node, push their
 * bytes into ComfyUI's input folder, build the prompt from the workflow the
 * user imported, queue it, follow progress, then pull the finished file back
 * into the local asset store.
 *
 * Three workflow contracts are wired up, each with its own submission and result
 * rules: MiniMax H3 writes a clip back into the node, Qwen Image 2.1 creates a
 * new linked image node beside the source, and IndexTTS 2.5 replaces the audio
 * in place. Everything is dispatched from `submitGeneration`; the finaliser
 * picks the same branch from the job it recorded.
 *
 * All of that lives here rather than in a component because the work outlives
 * any one render: a clip taking four minutes must keep going while the user
 * pans, edits another node, or closes the inspector.
 */

import {
  imageWorkflowPrompt,
  normalizeAudioParams,
  normalizeImageParams,
  normalizeParams,
  type AudioGenerationParams,
  type GenerationJob,
  type ImageEditParams,
  type ImageMode,
  type ScenvoDocument,
  type ScenvoNode,
  type VideoGenerationParams,
} from '@scenvo/core'

import { messages, translate } from '@/i18n/messages'
import {
  cancelGeneration as cancelTelaGeneration,
  probe as probeTela,
  reconcile as reconcileTela,
  refreshQueue as refreshTelaQueue,
  startMonitoring as startTelaMonitoring,
  stopMonitoring as stopTelaMonitoring,
  submitGeneration as submitTelaGeneration,
  toTelaPrompt,
} from '@/providers/tela/runtime'
import { useTelaStore } from '@/providers/tela/telaStore'
import { hostFetch } from '@/providers/host/client'
import { useCanvasStore } from '@/store/canvasStore'
import { useUiStore } from '@/store/uiStore'
import { getAsset } from '@/lib/db'
import { importFile, type ImportedMedia } from '@/lib/media'
import { collectReferences } from '@/lib/references'
import { resolveImageMaskSelection } from '@/lib/selection'

import type { ApiGraph, UploadedMedia } from './apiGraph'
import {
  ComfyClient,
  ComfyPromptError,
  type ComfyQueueState,
} from './client'
import { useComfyStore, type ComfyTask } from './comfyStore'
import { buildH3Prompt, fitReferences } from './h3Workflow'
import { buildQwenPrompt } from './qwenWorkflow'
import { buildTtsPrompt } from './ttsWorkflow'
import { validateWorkflow } from './workflowContract'
import { useWorkflowStore, type WorkflowKind } from './workflowStore'

type MediaKind = 'image' | 'video' | 'audio'

let client: ComfyClient | null = null
let disconnect: (() => void) | null = null
let probeTimer: ReturnType<typeof setInterval> | null = null

interface PendingJob {
  nodeId: string
  kind: MediaKind
}

/** Prompt id to the node it belongs to, plus which workflow produced it. */
const pendingJobs = new Map<string, PendingJob>()

/** Uploaded assets, so repeats of the same reference do not re-send bytes. */
const uploaded = new Map<string, UploadedMedia>()

/**
 * Where requests go.
 *
 * ComfyUI stays on 127.0.0.1 and never gets CORS headers. In dev the Vite
 * server proxies `/comfy` to the Host, which proxies to ComfyUI; a production
 * page served by the Host uses the same-origin `/comfy` proxy. Only a page
 * opened outside the Host talks to the configured address directly.
 */
function requestBase(url: string): string {
  return import.meta.env.DEV || useTelaStore.getState().viaHost ? '/comfy' : url
}

async function refreshHostPresence(): Promise<void> {
  const store = useTelaStore.getState()
  try {
    const status = await hostFetch<{ ok?: boolean }>('/api/host/status', {
      signal: AbortSignal.timeout(2500),
    })
    store.setViaHost(Boolean(status?.ok))
  } catch {
    store.setViaHost(false)
  }
}

function toast(key: keyof typeof messages.zh, params?: Record<string, string | number>): void {
  const ui = useUiStore.getState()
  ui.pushToast(translate(ui.locale, key, params), 'success')
}

export function getClient(): ComfyClient {
  const { url } = useComfyStore.getState()
  const base = requestBase(url)
  if (!client || client.url !== url || client.base !== base) {
    disconnect?.()
    uploaded.clear()
    client = new ComfyClient({
      url,
      base,
      getToken: () => useTelaStore.getState().hostToken,
    })
    connectEvents(client)
  }
  return client
}

/**
 * Finds the job a prompt belongs to.
 *
 * The map is rebuilt from the document on reload, so an event from ComfyUI can
 * still land on the right node after the tab was closed mid-render.
 */
function locate(promptId: string): PendingJob | null {
  const known = pendingJobs.get(promptId)
  if (known) return known

  for (const node of useCanvasStore.getState().doc.nodes) {
    if (node.type !== 'image' && node.type !== 'video' && node.type !== 'audio') continue
    const job = (node.data as { job?: GenerationJob }).job
    if (job?.promptId !== promptId) continue
    const entry: PendingJob = { nodeId: node.id, kind: node.type }
    pendingJobs.set(promptId, entry)
    return entry
  }
  return null
}

function connectEvents(activeClient: ComfyClient): void {
  disconnect?.()
  disconnect = activeClient.connect((event) => {
    const store = useComfyStore.getState()
    const canvas = useCanvasStore.getState()

    switch (event.type) {
      case 'progress': {
        const target = locate(event.data.promptId)
        const ratio = event.data.max > 0 ? event.data.value / event.data.max : 0
        store.patchTask(event.data.promptId, {
          status: 'running',
          progress: ratio,
          currentNode: event.data.nodeId,
        })
        if (target) {
          canvas.patchJob(target.nodeId, {
            status: 'running',
            progress: ratio,
            currentNode: event.data.nodeId,
          })
          canvas.setRunningNode(target.nodeId)
        } else {
          // A prompt from another browser or tab; still show its progress.
          store.patchExternal(event.data.promptId, {
            status: 'running',
            progress: ratio,
            currentNode: event.data.nodeId,
          })
        }
        break
      }

      case 'executing': {
        if (event.nodeId === null) {
          // ComfyUI sends a null node when the prompt is finished, including the
          // decode and encode steps that follow the sampler.
          const local =
            Boolean(locate(event.promptId)) ||
            useComfyStore.getState().tasks.some((task) => task.promptId === event.promptId)
          if (local) void finalize(event.promptId)
          else store.patchExternal(event.promptId, { status: 'done', progress: 1 })
          break
        }
        if (event.nodeId === '') {
          store.patchTask(event.promptId, { status: 'running' })
          const target = locate(event.promptId)
          if (target) canvas.patchJob(target.nodeId, { status: 'running' })
          else store.patchExternal(event.promptId, { status: 'running' })
        }
        break
      }

      case 'error': {
        const target = locate(event.promptId)
        store.patchTask(event.promptId, {
          status: 'failed',
          message: event.message,
        })
        if (target) {
          canvas.patchJob(target.nodeId, { status: 'failed', message: event.message })
        } else {
          store.patchExternal(event.promptId, { status: 'failed', message: event.message })
        }
        break
      }

      case 'status':
        void refreshQueue()
        break
    }
  })
}

export async function probe(): Promise<void> {
  if (useTelaStore.getState().engine === 'tela') return probeTela()
  const store = useComfyStore.getState()
  store.setProbing(true)
  try {
    await refreshHostPresence()
    const stats = await getClient().stats()
    useComfyStore.getState().setStats(stats)
    await refreshQueue()
  } catch (error) {
    useComfyStore.getState().setStats(null, error instanceof Error ? error.message : String(error))
  } finally {
    useComfyStore.getState().setProbing(false)
  }
}

export async function refreshQueue(): Promise<void> {
  if (useTelaStore.getState().engine === 'tela') return refreshTelaQueue()
  try {
    const state = await getClient().queueState()
    useComfyStore.getState().setQueue(state.running, state.pending)
    void discoverExternalTasks(state)
  } catch {
    /* the probe already reports reachability; a failed queue read is not news */
  }
}

/** Prompts this session submitted, kept even after their node is gone. */
const submittedHere = new Set<string>()

function ownedPromptIds(): Set<string> {
  const ids = new Set(submittedHere)
  for (const node of useCanvasStore.getState().doc.nodes) {
    if (node.type !== 'image' && node.type !== 'video' && node.type !== 'audio') continue
    const promptId = (node.data as { job?: GenerationJob }).job?.promptId
    if (promptId) ids.add(promptId)
  }
  for (const task of useComfyStore.getState().tasks) ids.add(task.promptId)
  return ids
}

let discoveredAt = 0

/**
 * Lists prompts on the server that nothing here owns.
 *
 * ComfyUI's queue is global: another browser, another tab, or a run left behind
 * by a closed session all live in it. Without this the panel could show their
 * count but never their names, and work submitted elsewhere would look like
 * nothing is happening.
 *
 * Throttled because `refreshQueue` runs on every websocket status event, and
 * history is a heavier read than the queue.
 */
async function discoverExternalTasks(queue: ComfyQueueState): Promise<void> {
  if (Date.now() - discoveredAt < 3000) return
  discoveredAt = Date.now()

  const owned = ownedPromptIds()
  const previous = new Map(useComfyStore.getState().external.map((task) => [task.promptId, task]))
  const next: ComfyTask[] = []
  const label = (promptId: string) => `#${promptId.slice(0, 8)}`

  const add = (promptId: string, status: ComfyTask['status'], progress: number) => {
    if (owned.has(promptId)) return
    const was = previous.get(promptId)
    next.push({
      promptId,
      nodeId: '',
      nodeTitle: label(promptId),
      progress,
      queuedAt: was?.queuedAt ?? Date.now(),
      status,
      external: true,
      message: was?.message,
    })
  }

  for (const item of queue.running) {
    if (next.some((task) => task.promptId === item.promptId)) continue
    add(item.promptId, 'running', previous.get(item.promptId)?.progress ?? 0)
  }
  for (const item of queue.pending) {
    if (next.some((task) => task.promptId === item.promptId)) continue
    add(item.promptId, 'queued', 0)
  }

  // History supplies the finished ones; cap them so a long day of renders does
  // not fill the panel with tasks nobody can act on.
  const history = await getClient().historyList(12).catch(() => null)
  let finished = 0
  for (const entry of history ?? []) {
    if (finished >= 6) break
    if (owned.has(entry.promptId)) continue
    if (next.some((task) => task.promptId === entry.promptId)) continue
    next.push({
      promptId: entry.promptId,
      nodeId: '',
      nodeTitle: label(entry.promptId),
      progress: entry.outcome === 'completed' ? 1 : 0,
      queuedAt: previous.get(entry.promptId)?.queuedAt ?? Date.now(),
      status: entry.outcome === 'completed' ? 'done' : 'failed',
      external: true,
      message: entry.error,
    })
    finished += 1
  }

  useComfyStore.getState().setExternal(next)
}

/** Prompts already being finalised, so a slow read is not started twice. */
const finalizing = new Set<string>()

/**
 * A safety net under the websocket.
 *
 * The socket is the fast path for progress, but it is also the only thing that
 * reports completion: if it drops during a four-minute render, the node would
 * sit at "running" forever. This asks the server directly instead, which costs
 * one request every few seconds and makes the difference between a stuck node
 * and a finished one.
 */
async function pollRunningJobs(): Promise<void> {
  for (const node of useCanvasStore.getState().doc.nodes) {
    if (node.type !== 'image' && node.type !== 'video' && node.type !== 'audio') continue
    const job = (node.data as { job?: GenerationJob }).job
    if (!job?.promptId) continue
    if (job.status !== 'queued' && job.status !== 'running') continue
    if (finalizing.has(job.promptId)) continue

    const entry = await getClient()
      .history(job.promptId)
      .catch(() => null)
    if (!entry) continue
    if (entry.outcome === 'unknown' && entry.files.length === 0) continue

    await finalize(job.promptId)
  }
}

/** Starts the reachability poll. Idempotent. */
export function startMonitoring(intervalMs = 5000): void {
  if (useTelaStore.getState().engine === 'tela') return startTelaMonitoring(intervalMs)
  if (probeTimer) return
  void probe()
  // A job may have finished while the page was closed; do not wait for the
  // first tick to notice.
  void pollRunningJobs()
  probeTimer = setInterval(() => {
    void probe()
    void pollRunningJobs()
  }, intervalMs)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('focus', onVisible)
}

export function stopMonitoring(): void {
  stopTelaMonitoring()
  if (probeTimer) clearInterval(probeTimer)
  probeTimer = null
  document.removeEventListener('visibilitychange', onVisible)
  window.removeEventListener('focus', onVisible)
  disconnect?.()
  disconnect = null
  client = null
}

/**
 * Catches up the moment the tab is looked at again.
 *
 * A six-minute render is exactly the kind of wait that sends the tab to the
 * background, and browsers throttle — or freeze — timers there. The websocket
 * completion can be missed for the same reason, leaving the node spinning on a
 * clip that finished long ago. Polling once on return costs a single request
 * and closes that gap without polling harder while hidden.
 */
function onVisible(): void {
  if (document.visibilityState !== 'visible') return
  void probe()
  void pollRunningJobs()
}

/** Media nodes of the given kinds feeding `nodeId`, in wire order. */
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

async function uploadReference(node: ScenvoNode): Promise<UploadedMedia> {
  const data = node.data as {
    assetId?: string
    fileName?: string
    mime?: string
  }

  const cacheKey = `${data.assetId ?? node.id}`
  const cached = uploaded.get(cacheKey)
  if (cached) return cached

  if (!data.assetId) throw new Error(`"${node.title ?? node.id}" has no stored file to send.`)

  const record = await getAsset(data.assetId)
  if (!record) throw new Error(`"${node.title ?? node.id}" is missing from the local store.`)

  const extension = extensionFor(record.name, record.mime)
  const base = data.assetId.slice(0, 16).replace(/[^a-z0-9]/gi, '')
  // Deterministic name: the same asset always lands on the same file, so a
  // re-run overwrites its own input instead of piling up copies.
  const name = `scenvo_${base}${extension}`

  const file = new File([record.blob], name, { type: record.mime })
  const result = await getClient().upload(file, name)

  const media: UploadedMedia = {
    name: result.name,
    subfolder: result.subfolder,
    kind: node.type === 'image' ? 'image' : node.type === 'video' ? 'video' : 'audio',
  }
  uploaded.set(cacheKey, media)
  return media
}

/**
 * Sends a stored asset that is not itself a node.
 *
 * Painted masks live in the asset store next to the pictures they mask, but no
 * node points at them, so they cannot go through `uploadReference`.
 */
async function uploadMask(assetId: string): Promise<UploadedMedia> {
  const cached = uploaded.get(assetId)
  if (cached) return cached

  const record = await getAsset(assetId)
  if (!record) throw new Error('The painted mask is missing from the local store.')

  const base = assetId.slice(0, 16).replace(/[^a-z0-9]/gi, '')
  const name = `scenvo_mask_${base}.png`
  const file = new File([record.blob], name, { type: 'image/png' })
  const result = await getClient().upload(file, name)

  const media: UploadedMedia = {
    name: result.name,
    subfolder: result.subfolder,
    kind: 'image',
  }
  uploaded.set(assetId, media)
  return media
}

export type SubmitFailure =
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

function fail(
  reason: Extract<SubmitFailure, { ok: false }>['reason'],
  message: string,
): SubmitFailure {
  return { ok: false, reason, message }
}

function offline(): SubmitFailure | null {
  const comfy = useComfyStore.getState()
  if (comfy.online) return null
  return fail('offline', `ComfyUI is not reachable at ${comfy.url}.`)
}

const MISSING_WORKFLOW_KEY = {
  video: 'comfy.workflowMissing.video',
  image: 'comfy.workflowMissing.image',
  audio: 'comfy.workflowMissing.audio',
} as const

/**
 * The graph this kind should run, or a readable reason why it cannot.
 *
 * A saved graph can be older than the contract — or edited by hand in local
 * storage — so validation runs again here, not only at import time.
 */
function configuredWorkflow(
  kind: WorkflowKind,
): { ok: true; graph: ApiGraph } | { ok: false; message: string } {
  const record = useWorkflowStore.getState().workflows[kind]
  const locale = useUiStore.getState().locale
  if (!record) {
    return { ok: false, message: translate(locale, MISSING_WORKFLOW_KEY[kind]) }
  }
  try {
    return { ok: true, graph: validateWorkflow(kind, record.graph) }
  } catch (error) {
    return {
      ok: false,
      message: translate(locale, 'comfy.workflowInvalid', {
        message: error instanceof Error ? error.message : String(error),
      }),
    }
  }
}

/** Prompt text from a text node feeding this node. */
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

/**
 * Records a queued prompt on its node and in the task list.
 *
 * The prompt id only exists once `queue` has returned, so this runs immediately
 * afterwards and is the one place all three workflows agree on.
 */
function recordQueued(promptId: string, node: ScenvoNode, kind: MediaKind): void {
  const canvas = useCanvasStore.getState()
  pendingJobs.set(promptId, { nodeId: node.id, kind })
  submittedHere.add(promptId)

  canvas.patchJob(node.id, {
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

  void refreshQueue()
}

/** Queues a graph and turns a rejection into a job failure on the node. */
async function enqueue(
  nodeId: string,
  graph: ApiGraph,
): Promise<{ ok: true; promptId: string } | { ok: false; message: string }> {
  try {
    return { ok: true, promptId: await getClient().queue(graph) }
  } catch (error) {
    const detail =
      error instanceof ComfyPromptError
        ? [error.message, ...error.nodeErrors.slice(1, 3)].join(' — ')
        : error instanceof Error
          ? error.message
          : String(error)
    useCanvasStore.getState().patchJob(nodeId, { status: 'failed', message: detail })
    return { ok: false, message: detail }
  }
}

/** Uploads a list of nodes, reporting the first failure as a submit failure. */
async function uploadAll(
  nodes: readonly ScenvoNode[],
): Promise<{ ok: true; media: UploadedMedia[] } | { ok: false; message: string }> {
  const media: UploadedMedia[] = []
  try {
    for (const node of nodes) media.push(await uploadReference(node))
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Could not upload a reference.',
    }
  }
  return { ok: true, media }
}

export async function submitGeneration(nodeId: string): Promise<SubmitFailure> {
  if (useTelaStore.getState().engine === 'tela') return submitTelaGeneration(nodeId)
  const doc = useCanvasStore.getState().doc
  const node = doc.nodes.find((entry) => entry.id === nodeId)
  if (!node) return fail('not-media', 'No such node.')

  switch (node.type) {
    case 'video':
      return submitVideo(doc, node as ScenvoNode<'video'>)
    case 'image':
      return submitImage(doc, node as ScenvoNode<'image'>)
    case 'audio':
      return submitAudio(doc, node as ScenvoNode<'audio'>)
    default:
      return fail('not-media', 'This node cannot be generated.')
  }
}

async function submitVideo(
  doc: ScenvoDocument,
  node: ScenvoNode<'video'>,
): Promise<SubmitFailure> {
  const params: VideoGenerationParams = normalizeParams(node.data.params)
  const typed = node.data.prompt?.trim() ?? ''
  const wired = wiredPromptText(doc, node.id)
  // The workbench writes `@图片1`; the H3 workflow wants `<Picture 1>`.
  const prompt = toTelaPrompt(typed || wired)
  if (!prompt) {
    return fail('empty-prompt', 'Write a prompt, or wire a text node in.')
  }

  const workflow = configuredWorkflow('video')
  if (!workflow.ok) return fail('no-workflow', workflow.message)

  const down = offline()
  if (down) return down

  const uploads = await uploadAll(referencedNodes(doc, node.id, ['image', 'video', 'audio']))
  if (!uploads.ok) return fail('upload', uploads.message)

  const budget = fitReferences(uploads.media)
  if (budget.dropped.length > 0) {
    const ui = useUiStore.getState()
    ui.pushToast(
      translate(ui.locale, 'comfy.skippedRefs', { count: budget.dropped.length }),
      'error',
    )
  }

  const built = buildH3Prompt(workflow.graph, {
    params,
    prompt,
    references: budget.accepted,
    filenamePrefix: 'Scenvo',
  })

  const queued = await enqueue(node.id, built.graph)
  if (!queued.ok) return fail('rejected', queued.message)

  recordQueued(queued.promptId, node, 'video')
  if (!node.data.prompt?.trim() && wired) {
    useCanvasStore.getState().updateNodeData(node.id, { prompt: wired })
  }
  useCanvasStore.getState().updateVideoParams(node.id, params)

  return { ok: true, promptId: queued.promptId }
}

/**
 * Fixed half of the removal and outpaint prompts.
 *
 * Both workflows work by asking the model to take away a colour it can see: the
 * green the removal pass paints over the mask, and the gray
 * `ImagePadForOutpaint` fills the new border with. The user's own sentence is
 * appended, never substituted — dropping the fixed part would leave the model
 * with no instruction about the colour.
 */
const IMAGE_BASE_PROMPT: Partial<Record<ImageMode, string>> = {
  outpaint: '移除图像中的灰色区域，无缝自然延展为完整图像。',
  remove: '移除图像中的绿色区域。',
}

function imagePrompt(mode: ImageMode, detail: string): string {
  const base = IMAGE_BASE_PROMPT[mode]
  if (!base) return detail
  return detail ? `${base} ${detail}` : base
}

const IMAGE_FILE_PREFIX: Record<ImageMode, string> = {
  text: 'Scenvo/QwenText',
  edit: 'Scenvo/QwenEdit',
  outpaint: 'Scenvo/QwenOutpaint',
  remove: 'Scenvo/QwenRemove',
  inpaint: 'Scenvo/QwenInpaint',
}

/**
 * Queues one of the five Qwen turbo workflows.
 *
 * The node's own picture is the first reference — that is what `<image1>` means
 * in the prompt — and the images wired into it follow as `<image2>`, `<image3>`,
 * … An empty node has no own picture, so the first wired image takes that role.
 * Text-to-image is the exception: the prompt is the whole input, so neither the
 * node's picture nor anything wired into it is sent. The result arrives as a
 * *new* node so an edit never destroys its source. Masked modes additionally
 * upload the painted selection of the picture being edited — its own, or the
 * first wired picture's when the node is empty; outpainting needs no mask
 * because the padding node makes one from the border it adds.
 */
async function submitImage(
  doc: ScenvoDocument,
  node: ScenvoNode<'image'>,
): Promise<SubmitFailure> {
  const params: ImageEditParams = normalizeImageParams(node.data.params)
  const mode = params.mode
  const typed = node.data.prompt?.trim() ?? ''
  const wired = wiredPromptText(doc, node.id)
  // The workbench writes `@图片1`; the workflow's text encoder wants
  // `<image1>`. Rewriting here keeps the saved prompt readable and every
  // regeneration consistent with what was queued.
  const prompt = imagePrompt(mode, imageWorkflowPrompt(typed || wired))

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

  const workflow = configuredWorkflow('image')
  if (!workflow.ok) return fail('no-workflow', workflow.message)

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

  // The selection is the mask painted on the picture this run edits: this
  // node's own, or the first wired picture's when the node is empty and that
  // picture is the base the masked branch would work on.
  const selection = resolveImageMaskSelection(doc, node.id)
  if ((mode === 'remove' || mode === 'inpaint') && !selection) {
    return fail('no-mask', 'Paint the area to change first.')
  }

  const down = offline()
  if (down) return down

  const imageNodes = [...(own ? [node] : []), ...wiredImages]
  const uploads =
    mode === 'text'
      ? { ok: true as const, media: [] as UploadedMedia[] }
      : await uploadAll(imageNodes)
  if (!uploads.ok) return fail('upload', uploads.message)

  const references = uploads.media
  if (mode !== 'text' && references.length === 0) {
    return fail('no-source', 'Load a picture into this node, or wire one in.')
  }

  let mask: UploadedMedia | undefined
  if ((mode === 'remove' || mode === 'inpaint') && selection) {
    try {
      mask = await uploadMask(selection.maskAssetId)
    } catch (error) {
      return fail('upload', error instanceof Error ? error.message : 'Could not upload the mask.')
    }
  }

  // Working size and the restore composite follow the picture the mask belongs
  // to, which an empty node inherits from its first wired image.
  const selectionSource = selection?.upstream
    ? doc.nodes.find((entry) => entry.id === selection.nodeId)
    : undefined
  const sizeData = (selectionSource ?? node).data as { width?: number; height?: number }

  const built = buildQwenPrompt(workflow.graph, {
    prompt,
    params,
    references,
    mask,
    sourceSize:
      sizeData.width && sizeData.height
        ? { width: sizeData.width, height: sizeData.height }
        : undefined,
    filenamePrefix: IMAGE_FILE_PREFIX[mode],
  })

  const queued = await enqueue(node.id, built.graph)
  if (!queued.ok) return fail('rejected', queued.message)

  recordQueued(queued.promptId, node, 'image')
  if (!node.data.prompt?.trim() && wired) {
    useCanvasStore.getState().updateNodeData(node.id, { prompt: wired })
  }
  useCanvasStore.getState().updateImageParams(node.id, params)

  return { ok: true, promptId: queued.promptId }
}

/**
 * Queues voice synthesis.
 *
 * IndexTTS clones a voice, so a reference audio is mandatory. A wired audio node
 * wins; otherwise the node's own current clip is used, which is what "say this
 * again" means when the voice is already on the canvas.
 */
async function submitAudio(
  doc: ScenvoDocument,
  node: ScenvoNode<'audio'>,
): Promise<SubmitFailure> {
  const params: AudioGenerationParams = normalizeAudioParams(node.data.params)
  const typed = node.data.prompt?.trim() ?? ''
  const wired = wiredPromptText(doc, node.id)
  const text = typed || wired
  if (!text) return fail('empty-prompt', 'Write what should be spoken.')

  const workflow = configuredWorkflow('audio')
  if (!workflow.ok) return fail('no-workflow', workflow.message)

  const voice =
    referencedNodes(doc, node.id, ['audio'])[0] ??
    ((node.data as { assetId?: string }).assetId ? node : null)
  if (!voice) return fail('no-voice', 'Wire in a voice to clone, or load one into this node.')

  const down = offline()
  if (down) return down

  const uploads = await uploadAll([voice])
  if (!uploads.ok) return fail('upload', uploads.message)
  const reference = uploads.media[0]
  if (!reference) return fail('no-voice', 'Wire in a voice to clone, or load one into this node.')

  const built = buildTtsPrompt(workflow.graph, {
    text,
    params,
    voice: reference,
    filenamePrefix: 'Scenvo/TTS',
  })

  const queued = await enqueue(node.id, built.graph)
  if (!queued.ok) return fail('rejected', queued.message)

  recordQueued(queued.promptId, node, 'audio')
  if (!node.data.prompt?.trim() && wired) {
    useCanvasStore.getState().updateNodeData(node.id, { prompt: text })
  }
  useCanvasStore.getState().updateAudioParams(node.id, params)

  return { ok: true, promptId: queued.promptId }
}

/** Mime type to assume when ComfyUI's `/view` response omits one. */
function fallbackMime(kind: MediaKind): string {
  return kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/mpeg' : 'image/png'
}

/**
 * Adds the edited picture as a linked node beside its source.
 *
 * Editing is non-destructive: the source keeps its picture and its prompt, so
 * the result can be compared with what it came from and edited again.
 */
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
    // The source node is where the progress bar is; moving the selection to the
    // result mid-gesture would be disorienting.
    { select: false },
  )
}

/** Writes a finished result into the node that asked for it. */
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
  // Always overwrite for video: a clip regenerated through a workflow that
  // reports no timing must not keep the previous run's elapsed overlay.
  if (kind === 'video') patch.renderMs = renderMs

  useCanvasStore
    .getState()
    .applyMedia(nodeId, patch, { label: kind === 'audio' ? 'Voice ready' : 'Clip ready' })
}

function stateMessage(nodeId: string | null, patch: Partial<GenerationJob>): void {
  if (!nodeId) return
  useCanvasStore.getState().patchJob(nodeId, patch)
}

/**
 * Reads a finished prompt back and attaches the result.
 *
 * ComfyUI's websocket says "done" before the file is necessarily flushed, so the
 * history read is retried briefly rather than trusted on the first try.
 */
async function finalize(promptId: string): Promise<void> {
  if (finalizing.has(promptId)) return
  finalizing.add(promptId)

  const target = locate(promptId)
  const comfy = useComfyStore.getState()

  try {
    let entry = null
    for (let attempt = 0; attempt < 10; attempt += 1) {
      entry = await getClient().history(promptId).catch(() => null)
      if (entry && (entry.outcome !== 'unknown' || entry.files.length > 0)) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }

    if (!entry) {
      const message = 'No result came back.'
      stateMessage(target?.nodeId ?? null, { status: 'failed', message })
      comfy.patchTask(promptId, { status: 'failed', message })
      return
    }

    if (entry.outcome === 'error') {
      const message = entry.error ?? 'Execution failed.'
      stateMessage(target?.nodeId ?? null, { status: 'failed', message })
      comfy.patchTask(promptId, { status: 'failed', message })
      return
    }

    const kind: MediaKind = target?.kind ?? 'video'
    const output = entry.files.find((file) => file.kind === kind)
    if (!output) {
      const message = `The workflow finished but produced no ${kind}.`
      stateMessage(target?.nodeId ?? null, { status: 'failed', message })
      comfy.patchTask(promptId, { status: 'failed', message })
      return
    }

    const blob = await getClient().download(output)
    const file = new File([blob], output.filename, {
      type: blob.type || fallbackMime(kind),
    })
    const imported = await importFile(file)

    if (target) {
      if (target.kind === 'image') attachImageResult(target.nodeId, imported)
      else attachInPlace(target.nodeId, target.kind, imported, entry.elapsedMs)

      useCanvasStore.getState().patchJob(target.nodeId, {
        status: 'done',
        progress: 1,
        message: undefined,
        currentNode: undefined,
      })
      useCanvasStore.getState().setRunningNode(null)
    }

    comfy.patchTask(promptId, { status: 'done', progress: 1 })
    toast(kind === 'video' ? 'video.done' : kind === 'image' ? 'image.done' : 'audio.done')
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not download the result.'
    stateMessage(target?.nodeId ?? null, { status: 'failed', message })
    comfy.patchTask(promptId, { status: 'failed', message })
  } finally {
    pendingJobs.delete(promptId)
    finalizing.delete(promptId)
  }
}

/** Cancels a queued or running prompt. */
export async function cancelGeneration(promptId: string): Promise<void> {
  if (useTelaStore.getState().engine === 'tela') return cancelTelaGeneration(promptId)
  await getClient().cancel(promptId).catch(() => undefined)
  const target = locate(promptId)
  if (target) {
    useCanvasStore.getState().patchJob(target.nodeId, { status: 'failed', message: 'Cancelled.' })
  }
  useComfyStore.getState().patchTask(promptId, { status: 'failed', message: 'Cancelled.' })
  useComfyStore.getState().patchExternal(promptId, { status: 'failed', message: 'Cancelled.' })
  pendingJobs.delete(promptId)
  void refreshQueue()
}

/** Re-attaches to prompts that were queued before a reload. */
export async function reconcile(): Promise<void> {
  if (useTelaStore.getState().engine === 'tela') return reconcileTela()
  const canvas = useCanvasStore.getState()
  const comfy = useComfyStore.getState()

  for (const node of canvas.doc.nodes) {
    if (node.type !== 'image' && node.type !== 'video' && node.type !== 'audio') continue
    const job = (node.data as { job?: GenerationJob }).job
    if (!job?.promptId) continue
    if (job.status !== 'queued' && job.status !== 'running') continue

    pendingJobs.set(job.promptId, { nodeId: node.id, kind: node.type })

    // A prompt that vanished from history and the queue will never report back.
    const entry = await getClient().history(job.promptId).catch(() => null)
    if (entry) {
      await finalize(job.promptId)
      continue
    }
    const state = comfy.pending.concat(comfy.running)
    if (!state.some((item) => item.promptId === job.promptId)) {
      canvas.patchJob(node.id, {
        status: 'failed',
        message: 'ComfyUI no longer has this task.',
      })
    }
  }
}
