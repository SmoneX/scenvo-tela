/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reconnecting nodes to their stored media.
 *
 * A node cannot keep a picture inside the document: the document stores an
 * `assetId` and a `previewUrl`, and a preview URL is an object URL — a handle
 * into *this* tab's lifetime. Reload the page and every one of them is dead,
 * which is why a reopened project used to show empty frames even though the
 * bytes were sitting in IndexedDB.
 *
 * So on load each node with an asset gets a fresh URL, pointing at the display
 * derivative rather than the original. Doing it here rather than at save time
 * also gives older projects the derivative upgrade for free.
 *
 * This must not touch history: reconnecting media is not an edit the user made,
 * and an undo that only removes pictures would be a bug.
 */

import { produce } from 'immer'

import { fitImageNodeSizeForCrop, NODE_SPECS, type CropRect } from '@scenvo/core'

import { useCanvasStore } from '@/store/canvasStore'

import { ensureDerivatives, releasePreview } from './media'

/** Reads the fields a media node needs, without assuming its node type. */
interface MediaData {
  assetId?: string
  previewUrl?: string
  width?: number
  height?: number
  maskAssetId?: string
  maskPreviewUrl?: string
}

/**
 * Releases an object URL only when no node still displays it.
 *
 * Two nodes can point at the same URL: a duplicate keeps its original's until
 * `hydrateMediaPreviews` gives it one of its own, and a project loaded from disk
 * briefly shares them too. Revoking a URL another node is still drawing blanks
 * that node — and it looks like the *other* node failed to load, which is a
 * miserable thing to debug.
 */
export function releasePreviewIfUnused(
  url: string | undefined | null,
  exceptNodeId: string,
): void {
  if (!url) return

  const used = useCanvasStore
    .getState()
    .doc.nodes.some(
      (node) =>
        node.id !== exceptNodeId &&
        (node.data as { previewUrl?: string }).previewUrl === url,
    )

  if (!used) releasePreview(url)
}

/**
 * Puts audio nodes back on their intended defaults.
 *
 * The default node size is only read at creation, so changing the spec in
 * `NODE_SPECS` leaves every existing project with the size it was created at.
 * A node holding a track belongs on the 294×78 waveform strip, so a legacy
 * 420×112 card shrinks to it. An empty node belongs on the current standard
 * square, so one sitting at an old default (420×112, 294×78 or the older
 * 280×200 card) grows back to that.
 *
 * Only nodes at *exactly* a known default are touched: a node somebody resized by
 * hand carries a size they chose, including one that happens to be near it. Like
 * media reconnection this is applied outside the command stack — opening a project
 * is not an edit, and an undo entry for "the nodes got smaller" would be nonsense.
 */
const LEGACY_AUDIO_SIZE = { width: 420, height: 112 }
const COMPACT_AUDIO_SIZE = { width: 294, height: 78 }
/** The card every node type used before the square defaults. */
const LEGACY_CARD_SIZE = { width: 280, height: 200 }

const sameSize = (
  node: { width: number; height: number },
  size: { width: number; height: number },
) => node.width === size.width && node.height === size.height

export function compactLegacyAudioNodes(): number {
  const store = useCanvasStore.getState()
  const doc = store.doc

  /**
   * Two directions, decided by whether the node holds a track.
   *
   * An empty node belongs on the standard square — that is the shape every new
   * node starts with, and all three old defaults (420×112, 294×78 and 280×200)
   * are wrong for it. A node that already holds a track keeps the waveform
   * strip; a legacy oversized card shrinks to that strip.
   */
  const targets = new Map<string, { width: number; height: number }>()
  for (const node of doc.nodes) {
    if (node.type !== 'audio') continue
    const audio = node.data as { assetId?: string; previewUrl?: string }
    const loaded = Boolean(audio.assetId || audio.previewUrl)

    if (loaded) {
      if (sameSize(node.size, LEGACY_AUDIO_SIZE)) {
        targets.set(node.id, COMPACT_AUDIO_SIZE)
      }
      continue
    }

    if (
      sameSize(node.size, LEGACY_AUDIO_SIZE) ||
      sameSize(node.size, COMPACT_AUDIO_SIZE) ||
      sameSize(node.size, LEGACY_CARD_SIZE)
    ) {
      targets.set(node.id, NODE_SPECS.audio.size)
    }
  }
  if (targets.size === 0) return 0

  const next = produce(doc, (draft) => {
    for (const node of draft.nodes) {
      const size = targets.get(node.id)
      if (size) node.size = { ...size }
    }
  })

  useCanvasStore.setState({ doc: next })
  return targets.size
}

/**
 * Reshapes image nodes that are still at the old fixed square.
 *
 * Image nodes now take the shape of the picture they hold, and the old default
 * was a 320×320 box for every aspect. A project written before that change would
 * keep its squares until each node was re-fitted by hand, which for a storyboard
 * is every node.
 *
 * Same rule as the audio compaction: only a node sitting at exactly the old
 * default is touched, because that is the only size that is known to be the app's
 * choice rather than the user's. Not an edit, so not in the undo stack and not
 * marked dirty.
 */
const LEGACY_IMAGE_SIZE = { width: 320, height: 320 }

export function fitLegacyImageNodes(): number {
  const store = useCanvasStore.getState()
  const doc = store.doc

  const targets = doc.nodes.filter((node) => {
    if (node.type !== 'image') return false
    if (node.size.width !== LEGACY_IMAGE_SIZE.width) return false
    if (node.size.height !== LEGACY_IMAGE_SIZE.height) return false
    const data = node.data as { width?: number; height?: number }
    return Number(data.width ?? 0) > 0 && Number(data.height ?? 0) > 0
  })
  if (targets.length === 0) return 0

  const ids = new Set(targets.map((node) => node.id))
  const next = produce(doc, (draft) => {
    for (const node of draft.nodes) {
      if (!ids.has(node.id) || node.type !== 'image') continue
      const data = node.data as { width?: number; height?: number; crop?: CropRect }
      node.size = fitImageNodeSizeForCrop(data.width ?? 0, data.height ?? 0, data.crop)
    }
  })

  useCanvasStore.setState({ doc: next })
  return targets.length
}

/**
 * Squares nodes still sitting on the old non-square defaults.
 *
 * New nodes are 1:1, but size is written into the document at creation, so a
 * project made before that change keeps its 280×200 cards. Width is the part
 * the old default got right, so only the height grows.
 *
 * Audio is left to `compactLegacyAudioNodes`, which knows the waveform strip.
 * Image nodes are only squared while empty: a filled one takes its picture's
 * shape, and a picture around 1.4:1 can legitimately sit at exactly 280×200.
 * Script and group cards have no media, so their old defaults are safe to move.
 */
const LEGACY_SCRIPT_SIZE = { width: 520, height: 380 }
const LEGACY_GROUP_SIZE = { width: 480, height: 360 }

export function squareLegacyNodes(): number {
  const store = useCanvasStore.getState()
  const doc = store.doc

  const targets = new Map<string, { width: number; height: number }>()
  for (const node of doc.nodes) {
    if (node.type === 'audio') continue

    if (node.type === 'text' || node.type === 'video') {
      if (sameSize(node.size, LEGACY_CARD_SIZE)) {
        targets.set(node.id, NODE_SPECS[node.type].size)
      }
      continue
    }

    if (node.type === 'image') {
      if (!sameSize(node.size, LEGACY_CARD_SIZE)) continue
      const data = node.data as { assetId?: string; previewUrl?: string }
      if (data.assetId || data.previewUrl) continue
      targets.set(node.id, NODE_SPECS.image.size)
      continue
    }

    if (node.type === 'script' && sameSize(node.size, LEGACY_SCRIPT_SIZE)) {
      targets.set(node.id, NODE_SPECS.script.size)
    }

    if (node.type === 'group' && sameSize(node.size, LEGACY_GROUP_SIZE)) {
      targets.set(node.id, NODE_SPECS.group.size)
    }
  }
  if (targets.size === 0) return 0

  const next = produce(doc, (draft) => {
    for (const node of draft.nodes) {
      const size = targets.get(node.id)
      if (size) node.size = { ...size }
    }
  })

  useCanvasStore.setState({ doc: next })
  return targets.size
}

/**
 * Reconnects nodes to their stored media.
 *
 * `only` limits the work to specific nodes. That is what a duplicate or a paste
 * uses: a copy is created with the *same* object URL as its original — the blob
 * is identical and both live in the same session — and that is only safe until
 * someone replaces the media on one of them, at which point the old URL is
 * revoked and the other node's picture disappears with it. Giving every copy its
 * own URL removes the coupling.
 */
export async function hydrateMediaPreviews(only?: string[]): Promise<void> {
  const doc = useCanvasStore.getState().doc
  const wanted = only ? new Set(only) : null

  const candidates = doc.nodes
    .filter((node) => !wanted || wanted.has(node.id))
    .map((node) => ({ node, data: node.data as MediaData }))
    .filter((entry) => Boolean(entry.data.assetId))

  if (candidates.length === 0) return

  const projectId = doc.meta.id
  const updates: { id: string; expected: string | undefined; data: Record<string, unknown> }[] = []

  // Sequential on purpose: the first open of an older project may have to
  // generate derivatives for every image, and doing that in parallel decodes all
  // of them at once — the exact thing this change exists to avoid.
  for (const { node, data } of candidates) {
    const patch: Record<string, unknown> = {}

    if (data.assetId) {
      const record = await ensureDerivatives(data.assetId)
      if (record) {
        const blob = record.preview ?? record.blob
        if (blob) {
          patch.assetId = data.assetId
          patch.previewUrl = URL.createObjectURL(blob)
          patch.width = record.width ?? data.width
          patch.height = record.height ?? data.height
        }
      }
    }

    // A painted mask is stored the same way but is not a node of its own, so it
    // would otherwise come back after a reload with a dead object URL.
    if (data.maskAssetId) {
      const mask = await ensureDerivatives(data.maskAssetId)
      const blob = mask?.preview ?? mask?.blob
      if (blob) {
        patch.maskAssetId = data.maskAssetId
        patch.maskPreviewUrl = URL.createObjectURL(blob)
      }
    }

    if (Object.keys(patch).length === 0) continue

    updates.push({
      id: node.id,
      expected: data.previewUrl,
      data: patch,
    })

    // The document might have been swapped (another project opened) while the
    // derivatives were being generated. Dropping the URLs avoids handing them to
    // nodes that no longer exist.
    if (useCanvasStore.getState().doc.meta.id !== projectId) {
      for (const update of updates) {
        releasePreview(update.data.previewUrl as string | undefined)
        releasePreview(update.data.maskPreviewUrl as string | undefined)
      }
      return
    }
  }

  useCanvasStore.getState().applyMediaPreviews(updates)
}
