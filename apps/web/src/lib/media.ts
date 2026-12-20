/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Media ingestion.
 *
 * One code path handles every file that can be dropped on the canvas: hash it,
 * store the blob once, extract whatever metadata the node needs, and hand back a
 * short-lived object URL for display.
 *
 * The original file is never what gets drawn. A photo straight off a camera is
 * 4000–12000px wide, which is 48–550 MB once decoded, and the canvas shows it in
 * a box roughly 320px across — so the browser would decode a billboard to paint a
 * postage stamp, and the compositor would keep re-resampling it on every pan.
 * Instead the import produces two derivatives, stored next to the original:
 *
 *   preview  ≤ 1600px, what the node and the crop dialog draw;
 *   thumb    ≤ 160px,  what the asset library lists.
 *
 * The original stays untouched for cropping and for sending to a model, which
 * are the only two places that need its pixels.
 */

import { fnv1a64Chunked } from '@scenvo/core'

import { getAsset, putAsset, type AssetRecord } from './db'

export type MediaKind = 'image' | 'video' | 'audio'

export interface ImportedMedia {
  assetId: string
  kind: MediaKind
  name: string
  mime: string
  size: number
  previewUrl: string
  width?: number
  height?: number
  duration?: number
  waveform?: number[]
}

/** Files above this size are refused rather than silently killing the tab. */
const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024

/** Waveform resolution: enough detail for a 320px-wide node. */
const WAVEFORM_BUCKETS = 220

/**
 * Longest edge the canvas ever draws.
 *
 * A node can be resized, and the crop dialog shows the image larger than a node
 * does, but neither exceeds roughly a thousand pixels. 1600 leaves headroom for
 * a 2× display without decoding a 24-megapixel frame.
 */
const PREVIEW_MAX_EDGE = 1600

/** Asset library thumbnails, drawn at 28px but kept sharp on a 3× screen. */
const THUMB_MAX_EDGE = 160

export function kindOfFile(file: File): MediaKind | null {
  const type = (file.type || '').toLowerCase()
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'

  // Some systems report an empty mime for files dragged from archives.
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'].includes(ext)) return 'image'
  if (['mp4', 'webm', 'mov', 'mkv', 'avi'].includes(ext)) return 'video'
  if (['mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac'].includes(ext)) return 'audio'
  return null
}

export class MediaImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MediaImportError'
  }
}

/**
 * Content hash of the file, so dropping the same image twice stores one copy.
 *
 * The digest is computed over the raw bytes in 64 KiB chunks. Building a string
 * per chunk and handing it to a BigInt hash — what this used to do — cost 780 ms
 * of blocked main thread for a 20 MB photo, which is long enough to look like
 * the app has hung while the import spinner sits still.
 */
async function hashFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer()
  return fnv1a64Chunked(new Uint8Array(buffer))
}

export async function importFile(file: File): Promise<ImportedMedia> {
  if (file.size > MAX_FILE_BYTES) {
    throw new MediaImportError('File is larger than the 2 GB limit.')
  }

  const kind = kindOfFile(file)
  if (!kind) {
    throw new MediaImportError(`Unsupported file type: ${file.type || file.name}`)
  }

  const assetId = await hashFile(file)
  let record = await getAsset(assetId)

  if (!record) {
    const meta = kind === 'image' ? undefined : await probe(file, kind)
    record = {
      id: assetId,
      name: file.name,
      mime: file.type || `${kind}/unknown`,
      size: file.size,
      blob: file,
      createdAt: Date.now(),
      ...meta,
    }

    if (kind === 'image') {
      // One decode, not two: the dimensions and both derivatives come from the
      // same bitmap, and the bitmap is released before the record is written. A
      // 24-megapixel frame is ~100 MB while it lives, so holding a second copy
      // just to read `width` was the most expensive line in this file.
      const prepared = await prepareImage(file)
      if (prepared) {
        record.width = prepared.width
        record.height = prepared.height
        record.preview = prepared.preview
        record.thumb = prepared.thumb
      } else {
        // createImageBitmap refused the file; keep it usable as a plain blob and
        // let the dimension probe try on its own.
        Object.assign(record, await probe(file, kind))
      }
    }

    await putAsset(record)
  } else if (kind === 'image' && (!record.preview || !record.thumb)) {
    // A record written before derivatives existed gets them the first time it is
    // touched again, so an older project recovers instead of staying heavy.
    record = (await ensureDerivatives(assetId)) ?? record
  }

  return {
    assetId,
    kind,
    name: record.name,
    mime: record.mime,
    size: record.size,
    previewUrl: URL.createObjectURL(record.preview ?? record.blob),
    width: record.width,
    height: record.height,
    duration: record.duration,
    waveform: record.waveform,
  }
}

/**
 * Makes sure an image asset has its display derivatives, generating and storing
 * them on first use.
 *
 * Called when a project is opened as well as when a file is imported: a project
 * created before derivatives existed still holds full-resolution images, and
 * re-importing files by hand to fix that is not something to ask of anyone.
 */
export async function ensureDerivatives(assetId: string): Promise<AssetRecord | undefined> {
  const record = await getAsset(assetId)
  if (!record) return undefined
  if (!record.mime.startsWith('image/')) return record
  if (record.preview && record.thumb) return record

  const prepared = await prepareImage(record.blob)
  if (!prepared) return record

  const next: AssetRecord = {
    ...record,
    width: record.width ?? prepared.width,
    height: record.height ?? prepared.height,
    preview: prepared.preview ?? record.preview,
    thumb: prepared.thumb ?? record.thumb,
  }
  await putAsset(next)
  return next
}

interface PreparedImage {
  width: number
  height: number
  preview?: Blob
  thumb?: Blob
}

/**
 * Decodes an image once and produces its display derivatives.
 *
 * Returns null when the browser cannot read the file at all — the caller then
 * stores it as a plain blob rather than failing the import.
 */
async function prepareImage(blob: Blob): Promise<PreparedImage | null> {
  if (typeof createImageBitmap !== 'function') return null

  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await createImageBitmap(blob)
    const width = bitmap.width
    const height = bitmap.height

    // Animated GIFs are flattened by this path, and they are small anyway, so
    // they keep their animation and are drawn from the original.
    const animated = blob.type === 'image/gif' || blob.type === 'image/svg+xml'
    if (animated) return { width, height }

    const [preview, thumb] = await Promise.all([
      encodeScaled(bitmap, PREVIEW_MAX_EDGE, 'image/webp', 0.88),
      encodeScaled(bitmap, THUMB_MAX_EDGE, 'image/webp', 0.8),
    ])

    return { width, height, preview, thumb }
  } catch {
    return null
  } finally {
    bitmap?.close()
  }
}

/**
 * Re-encodes a decoded bitmap so its longest edge is at most `maxEdge`.
 *
 * Returns undefined when the source is already small enough: re-encoding a
 * 400px screenshot would only make it blurrier at the same size.
 */
async function encodeScaled(
  bitmap: ImageBitmap,
  maxEdge: number,
  mime: string,
  quality: number,
): Promise<Blob | undefined> {
  const longest = Math.max(bitmap.width, bitmap.height)
  if (longest <= maxEdge) return undefined

  const scale = maxEdge / longest
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))

  try {
    const canvas = createCanvas(width, height)
    const context = canvas.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null
    if (!context) return undefined

    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, width, height)

    return await toBlob(canvas, mime, quality)
  } catch {
    // A derivative is an optimisation. Failing to make one must never stop the
    // import: the node falls back to drawing the original.
    return undefined
  }
}

/** OffscreenCanvas where available, a detached canvas otherwise. */
function createCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

async function toBlob(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  mime: string,
  quality: number,
): Promise<Blob | undefined> {
  if ('convertToBlob' in canvas) {
    return canvas.convertToBlob({ type: mime, quality })
  }
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob ?? undefined), mime, quality)
  })
}

/** Derives a preview URL for an asset already in the store. */
export async function previewUrlFor(assetId: string): Promise<string | null> {
  const record = await getAsset(assetId)
  if (!record) return null
  return URL.createObjectURL(record.preview ?? record.blob)
}

/**
 * Releases a preview URL that a node no longer shows.
 *
 * Every import mints a fresh object URL for the same blob, so re-dropping a file
 * on a node would otherwise leave the previous URL — and whatever it keeps alive
 * — attached to the document for the rest of the session.
 */
export function releasePreview(url: string | undefined | null): void {
  if (!url || !url.startsWith('blob:')) return
  URL.revokeObjectURL(url)
}

interface ProbeResult {
  width?: number
  height?: number
  duration?: number
  waveform?: number[]
}

async function probe(file: File, kind: MediaKind): Promise<ProbeResult> {
  try {
    switch (kind) {
      case 'image':
        return await probeImage(file)
      case 'video':
        return await probeVideo(file)
      case 'audio':
        return await probeAudio(file)
    }
  } catch {
    // Metadata is a nicety: a file that fails to probe still imports.
    return {}
  }
}

async function probeImage(file: File): Promise<ProbeResult> {
  const bitmap = await createImageBitmap(file)
  const result = { width: bitmap.width, height: bitmap.height }
  bitmap.close()
  return result
}

function probeVideo(file: File): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    video.preload = 'metadata'
    video.muted = true

    const cleanup = () => {
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
    }

    video.onloadedmetadata = () => {
      const result: ProbeResult = {
        width: video.videoWidth || undefined,
        height: video.videoHeight || undefined,
        duration: Number.isFinite(video.duration) ? video.duration : undefined,
      }
      cleanup()
      resolve(result)
    }

    video.onerror = () => {
      cleanup()
      reject(new Error('Could not read video metadata.'))
    }

    video.src = url
  })
}

async function probeAudio(file: File): Promise<ProbeResult> {
  const AudioCtx: typeof AudioContext | undefined =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext

  if (!AudioCtx) return {}

  const buffer = await file.arrayBuffer()
  const context = new AudioCtx()

  try {
    const decoded = await context.decodeAudioData(buffer)
    return {
      duration: decoded.duration,
      waveform: downsampleWaveform(decoded, WAVEFORM_BUCKETS),
    }
  } finally {
    void context.close()
  }
}

/**
 * Reduces an audio buffer to peak amplitudes per bucket, which is what a
 * waveform thumbnail actually needs. Peak rather than RMS so quiet passages
 * still read as sound.
 */
function downsampleWaveform(buffer: AudioBuffer, buckets: number): number[] {
  const channel = buffer.getChannelData(0)
  const step = Math.max(1, Math.floor(channel.length / buckets))
  const peaks: number[] = []

  for (let i = 0; i < buckets; i += 1) {
    const start = i * step
    const end = Math.min(start + step, channel.length)
    let peak = 0
    for (let j = start; j < end; j += 1) {
      const value = Math.abs(channel[j] ?? 0)
      if (value > peak) peak = value
    }
    peaks.push(Number(peak.toFixed(3)))
  }

  // Normalise so the tallest peak reaches 1, otherwise quiet files look flat.
  const max = Math.max(...peaks, 0.0001)
  return peaks.map((p) => Number((p / max).toFixed(3)))
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function formatDuration(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return '—'
  const total = Math.round(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`
}

/** Human-readable wall time for a render, e.g. `4 分 50 秒` / `4m 50s`. */
export function formatRenderTime(ms: number, locale: string): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const seconds = ms / 1000
  if (seconds < 60) return locale === 'zh' ? `${seconds.toFixed(1)} 秒` : `${seconds.toFixed(1)}s`
  const total = Math.round(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return locale === 'zh' ? `${m} 分 ${s} 秒` : `${m}m ${s}s`
}
