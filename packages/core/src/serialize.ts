/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reading and writing `.scv` documents.
 *
 * The on-disk format is deliberately boring: UTF-8 JSON with stable key order,
 * so two saves of an unchanged canvas produce byte-identical files and projects
 * behave well in git.
 */

import { nanoid } from 'nanoid'

import { normalizeAudioParams } from './audioGeneration.js'
import { normalizeParams } from './generation.js'
import { normalizeImageParams } from './imageGeneration.js'
import { documentSchema } from './schema.js'
import { DOCUMENT_VERSION } from './types.js'
import type { AudioGenerationParams } from './audioGeneration.js'
import type { VideoGenerationParams } from './generation.js'
import type { ImageEditParams } from './imageGeneration.js'
import type { ScenvoDocument, ScenvoEdge, ScenvoNode } from './types.js'

export const SCV_EXTENSION = '.scv'
export const SCV_MIME = 'application/json'

export function createDocument(name = 'Untitled project'): ScenvoDocument {
  const now = new Date().toISOString()
  return {
    format: 'scenvo',
    version: DOCUMENT_VERSION,
    meta: {
      id: `prj_${nanoid(10)}`,
      name,
      createdAt: now,
      updatedAt: now,
    },
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
  }
}

/**
 * Object URLs are bound to the page session that created them. They are dropped
 * on save and on import; the asset id is what actually persists, and the UI
 * rehydrates a fresh URL from the asset store on load.
 *
 * Dropping them on import matters for more than dead handles: a `.scv` is
 * untrusted input, and a hand-written `previewUrl` can point at any host. Left
 * in place, the media nodes would fetch it as soon as the project opens.
 */
function stripEphemeral(nodes: readonly ScenvoNode[]): ScenvoNode[] {
  return nodes.map((node) => {
    const data = node.data as Record<string, unknown>
    if (!('previewUrl' in data) && !('maskPreviewUrl' in data)) return node

    const { previewUrl: _dropped, maskPreviewUrl: _droppedMask, ...rest } = data
    return { ...node, data: rest } as ScenvoNode
  })
}

/** Removes edges whose endpoints disappeared, e.g. after a partial paste. */
export function pruneEdges(
  nodes: readonly ScenvoNode[],
  edges: readonly ScenvoEdge[],
): ScenvoEdge[] {
  const ids = new Set(nodes.map((n) => n.id))
  return edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target))
}

export function normalizeDocument(doc: ScenvoDocument): ScenvoDocument {
  return {
    ...doc,
    nodes: doc.nodes.map(normalizeNode),
    edges: pruneEdges(doc.nodes, doc.edges),
  }
}

/**
 * Clamps per-node data on the way out.
 *
 * Generation parameters go through their model's normaliser so a hand-edited
 * project cannot persist a request ComfyUI would reject — the file always
 * describes something runnable.
 */
function normalizeNode(node: ScenvoNode): ScenvoNode {
  const stripped = stripEphemeral([node])[0] as ScenvoNode

  if (node.type === 'video') {
    const video = stripped.data as { params?: Partial<VideoGenerationParams> }
    if (!video.params) return stripped
    return {
      ...stripped,
      data: { ...(stripped.data as object), params: normalizeParams(video.params) },
    } as ScenvoNode
  }

  if (node.type === 'image') {
    const image = stripped.data as { params?: Partial<ImageEditParams> }
    if (!image.params) return stripped
    return {
      ...stripped,
      data: { ...(stripped.data as object), params: normalizeImageParams(image.params) },
    } as ScenvoNode
  }

  if (node.type === 'audio') {
    const audio = stripped.data as { params?: Partial<AudioGenerationParams> }
    if (!audio.params) return stripped
    return {
      ...stripped,
      data: { ...(stripped.data as object), params: normalizeAudioParams(audio.params) },
    } as ScenvoNode
  }

  return stripped
}

/**
 * Serialises a document to the text written into a `.scv` file.
 *
 * Pure: it does not touch `meta.updatedAt`. Timestamps are the caller's
 * responsibility so that serialising the same document twice always produces
 * identical bytes, which is what makes `.scv` files behave well in git.
 *
 * Output is canonicalised to a fixed key order. Relying on insertion order
 * would not survive a round trip: zod rebuilds objects in schema order, so
 * `save → open → save` would reorder keys and dirty every diff even though
 * nothing changed.
 */
export function toScv(doc: ScenvoDocument, pretty = true): string {
  const normalized = normalizeDocument(doc)
  return JSON.stringify(canonicalDocument(normalized), null, pretty ? 2 : 0)
}

/** Key order for each node's `data` payload. */
const DATA_KEY_ORDER: Record<string, string[]> = {
  text: ['text', 'note'],
  image: [
    'assetId',
    'fileName',
    'mime',
    'width',
    'height',
    'fit',
    'rotation',
    'flipX',
    'flipY',
    'crop',
    'prompt',
    'params',
    'job',
    'alt',
    'previewUrl',
    'note',
  ],
  video: [
    'assetId',
    'fileName',
    'mime',
    'width',
    'height',
    'duration',
    'muted',
    'loop',
    'prompt',
    'params',
    'renderMs',
    'job',
    'previewUrl',
    'note',
  ],
  audio: [
    'assetId',
    'fileName',
    'mime',
    'duration',
    'volume',
    'waveform',
    'prompt',
    'params',
    'job',
    'previewUrl',
    'note',
  ],
  script: ['synopsis', 'shots', 'note'],
  group: ['label', 'color', 'note'],
}

const SHOT_KEY_ORDER = [
  'id',
  'number',
  'scene',
  'description',
  'shotSize',
  'cameraMove',
  'dialogue',
  'duration',
  'keyframeNodeId',
]

const NODE_KEY_ORDER = [
  'id',
  'type',
  'position',
  'size',
  'zIndex',
  'collapsed',
  'locked',
  'title',
  'data',
]

const EDGE_KEY_ORDER = ['id', 'source', 'target', 'sourceHandle', 'targetHandle', 'kind']

const PARAM_KEY_ORDER: Record<string, string[]> = {
  video: ['aspectRatio', 'megapixels', 'duration', 'steps', 'seed'],
  image: ['mode', 'aspect', 'resolution', 'seed', 'pad'],
  audio: ['language', 'durationFactor', 'emotion', 'emotionStrength', 'seed'],
}

const JOB_KEY_ORDER = [
  'status',
  'requestedAt',
  'promptId',
  'progress',
  'currentNode',
  'message',
]

const CROP_KEY_ORDER = ['x', 'y', 'width', 'height']

/** Rebuilds an object with the given key order, dropping absent values. */
function orderKeys(source: Record<string, unknown>, order: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}

  for (const key of order) {
    const value = source[key]
    if (value === undefined) continue
    out[key] = value
  }

  // Any field the order table does not know about is still written, after the
  // known ones, so a newer build's data survives a round trip through an older
  // serialiser instead of being silently dropped.
  for (const key of Object.keys(source).sort()) {
    if (key in out || source[key] === undefined) continue
    out[key] = source[key]
  }

  return out
}

function canonicalDocument(doc: ScenvoDocument): Record<string, unknown> {
  return {
    format: doc.format,
    version: doc.version,
    meta: orderKeys(doc.meta as unknown as Record<string, unknown>, [
      'id',
      'name',
      'description',
      'createdAt',
      'updatedAt',
    ]),
    viewport: orderKeys(doc.viewport as unknown as Record<string, unknown>, ['x', 'y', 'zoom']),
    nodes: doc.nodes.map(canonicalNode),
    edges: doc.edges.map((edge) =>
      orderKeys(edge as unknown as Record<string, unknown>, EDGE_KEY_ORDER),
    ),
  }
}

function canonicalNode(node: ScenvoNode): Record<string, unknown> {
  const raw = node as unknown as Record<string, unknown>
  const data = (node.data ?? {}) as Record<string, unknown>

  const ordered = orderKeys(raw, NODE_KEY_ORDER)

  ordered.position = orderKeys(
    (node.position ?? { x: 0, y: 0 }) as unknown as Record<string, unknown>,
    ['x', 'y'],
  )
  ordered.size = orderKeys(
    (node.size ?? { width: 0, height: 0 }) as unknown as Record<string, unknown>,
    ['width', 'height'],
  )

  const dataOrder = DATA_KEY_ORDER[node.type] ?? []
  const orderedData = orderKeys(data, dataOrder)

  if (Array.isArray(data.shots)) {
    orderedData.shots = (data.shots as unknown[]).map((shot) =>
      orderKeys(shot as Record<string, unknown>, SHOT_KEY_ORDER),
    )
  }

  if (node.type === 'image') {
    const crop = data.crop as Record<string, unknown> | undefined
    if (crop) orderedData.crop = orderKeys(crop, CROP_KEY_ORDER)
  }

  if (node.type === 'image' || node.type === 'video' || node.type === 'audio') {
    const params = data.params as Record<string, unknown> | undefined
    if (params) orderedData.params = orderKeys(params, PARAM_KEY_ORDER[node.type] ?? [])

    const job = data.job as Record<string, unknown> | undefined
    if (job) orderedData.job = orderKeys(job, JOB_KEY_ORDER)
  }

  ordered.data = orderedData
  return ordered
}

export type ParseResult =
  | { ok: true; document: ScenvoDocument; warnings: string[] }
  | { ok: false; error: string }

/**
 * Parses and validates text from a `.scv` file.
 *
 * Failures are reported as data rather than thrown, because the caller is
 * usually a file picker that wants to show a message next to the input.
 */
export function fromScv(text: string): ParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: 'This file is not valid JSON.' }
  }

  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, error: 'This file does not contain a Scenvo document.' }
  }

  const marker = raw as { format?: unknown; version?: unknown }
  if (marker.format !== 'scenvo') {
    return { ok: false, error: 'Missing Scenvo format marker. Is this a .scv file?' }
  }

  if (typeof marker.version !== 'number' || marker.version > DOCUMENT_VERSION) {
    return {
      ok: false,
      error: `This project was written by a newer version of Scenvo (format ${String(
        marker.version,
      )}). Update Scenvo to open it.`,
    }
  }

  const migrated = migrate(raw as Record<string, unknown>)
  const warnings = migrated.warnings

  const parsed = documentSchema.safeParse(migrated.document)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const where = first?.path.join('.') ?? 'unknown field'
    return { ok: false, error: `Project data is malformed at ${where}: ${first?.message ?? ''}` }
  }

  const document = parsed.data as unknown as ScenvoDocument

  // Keep the local asset references, but never the URLs: a shared file must not
  // be able to make the app request a remote picture or audio track.
  document.nodes = stripEphemeral(document.nodes)

  const nodeIds = new Set<string>()
  for (const node of document.nodes) {
    if (nodeIds.has(node.id)) {
      warnings.push(`Duplicate node id "${node.id}" was dropped.`)
    }
    nodeIds.add(node.id)
  }

  const before = document.edges.length
  document.edges = pruneEdges(document.nodes, document.edges)
  if (document.edges.length !== before) {
    warnings.push(`${before - document.edges.length} dangling connection(s) were removed.`)
  }

  return { ok: true, document, warnings }
}

/**
 * Applies forward migrations. Version 1 is the first published format, so there
 * is nothing to upgrade yet; the switch exists so future versions have an
 * obvious home.
 */
function migrate(raw: Record<string, unknown>): {
  document: Record<string, unknown>
  warnings: string[]
} {
  const warnings: string[] = []
  const version = typeof raw.version === 'number' ? raw.version : 1

  switch (version) {
    case 1:
      return { document: raw, warnings }
    default:
      warnings.push(`Unknown document version ${String(version)}; opened without migration.`)
      return { document: raw, warnings }
  }
}

/** File name for a document, safe across Windows and POSIX path rules. */
export function scvFileName(doc: ScenvoDocument): string {
  const safe = doc.meta.name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 80)
  return `${safe || 'untitled'}${SCV_EXTENSION}`
}
