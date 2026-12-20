/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Putting a stored asset into a node.
 *
 * There used to be a custom event between the asset library and the canvas, and
 * it was broken twice in two different ways: first the canvas dispatched it with
 * no listener on the other end, then — after a listener was added — the event was
 * created without `bubbles: true` while the listener sat on `document`, so it
 * never left the element it was fired on. Both times the symptom was identical: a
 * node appeared with no file in it.
 *
 * The lesson is not "remember to set bubbles". It is that this is a plain data
 * operation — one asset id, one node id — and there is no reason to route it
 * through the event bus at all.
 */

import { NODE_SPECS, type NodeType } from '@scenvo/core'

import { useCanvasStore } from '@/store/canvasStore'

import { getAsset, type AssetRecord } from './db'
import { releasePreviewIfUnused } from './hydrate'
import { ensureDerivatives } from './media'

/** Which kind of node an asset belongs in, or null when it is not media. */
export function mediaKindOf(mime: string): NodeType | null {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return null
}

/**
 * Writes an asset into an existing node.
 *
 * Returns false when either end is missing, so callers can fall back rather than
 * showing a toast about something that half-happened.
 */
export async function fillNodeFromAsset(
  nodeId: string,
  assetId: string,
): Promise<boolean> {
  const record = await ensureDerivatives(assetId)
  if (!record) return false

  const node = useCanvasStore.getState().doc.nodes.find((entry) => entry.id === nodeId)
  if (!node) return false

  attach(nodeId, record)
  return true
}

/**
 * Creates a node of the asset's own kind at `at` and fills it.
 *
 * The node type comes from the asset's mime, not from whatever was selected in
 * the library: dragging a clip onto the canvas should not depend on a filter
 * button being on the right setting.
 */
export async function placeAssetAsNode(
  assetId: string,
  at: { x: number; y: number },
): Promise<string | null> {
  const record = await getAsset(assetId)
  if (!record) return null

  const kind = mediaKindOf(record.mime)
  if (!kind) return null

  const size = NODE_SPECS[kind].size
  const id = useCanvasStore.getState().addNode(kind, {
    x: Math.round(at.x - size.width / 2),
    y: Math.round(at.y - size.height / 2),
  })
  if (!id) return null

  // Re-read through ensureDerivatives so an asset imported before display
  // derivatives existed gets them now, instead of being drawn at full size.
  const prepared = await ensureDerivatives(assetId)
  if (prepared) attach(id, prepared, at)

  return id
}

/**
 * The single write.
 *
 * The node displays the derivative; the original stays untouched for cropping and
 * for uploads to a model. Anything that puts media into a node — a click in the
 * library, a drag onto the canvas, a future import — goes through here.
 */
function attach(nodeId: string, record: AssetRecord, center?: { x: number; y: number }): void {
  const store = useCanvasStore.getState()
  const node = store.doc.nodes.find((entry) => entry.id === nodeId)
  if (!node) return

  const previous = (node.data as { previewUrl?: string }).previewUrl
  const previewUrl = URL.createObjectURL(record.preview ?? record.blob)

  store.applyMedia(
    nodeId,
    {
      assetId: record.id,
      previewUrl,
      fileName: record.name,
      mime: record.mime,
      width: record.width,
      height: record.height,
      duration: record.duration,
      waveform: record.waveform,
    },
    // Placing an asset centres the node on the drop point, which is only known
    // after the picture has decided the node's size.
    center ? { center } : undefined,
  )

  if (previous && previous !== previewUrl) releasePreviewIfUnused(previous, nodeId)
}
