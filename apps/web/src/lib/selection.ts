/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ScenvoDocument } from '@scenvo/core'

export interface ImageMaskSelection {
  /** The node whose picture carries the painted strokes. */
  nodeId: string
  maskAssetId: string
  /** True when the strokes live on a wired picture rather than this node. */
  upstream: boolean
}

/**
 * The painted selection a masked run applies.
 *
 * A mask belongs to the picture it was drawn on. A node with its own picture
 * therefore always uses its own mask; only an empty node — whose base picture is
 * the first wired image — inherits that image's selection. A later wired picture
 * can never supply it: the base would be a different frame and its strokes would
 * land somewhere else.
 *
 * The node itself is not consulted for a mode: a selection is stored and passed
 * down whichever workflow painted it.
 */
export function resolveImageMaskSelection(
  doc: ScenvoDocument,
  nodeId: string,
): ImageMaskSelection | null {
  const node = doc.nodes.find((entry) => entry.id === nodeId)
  if (!node || node.type !== 'image') return null

  const data = node.data as { assetId?: string; maskAssetId?: string }
  if (data.maskAssetId) {
    return { nodeId, maskAssetId: data.maskAssetId, upstream: false }
  }
  // With a picture of its own, the node's frame is the one being edited; a
  // wired selection would be painted on a different picture.
  if (data.assetId) return null

  for (const edge of doc.edges) {
    if (edge.target !== nodeId) continue
    const source = doc.nodes.find((entry) => entry.id === edge.source)
    if (source?.type !== 'image') continue
    const wired = source.data as { maskAssetId?: string }
    // Only the first wired picture is the base for a masked run, so only its
    // selection can line up with what the workflow edits.
    return wired.maskAssetId
      ? { nodeId: source.id, maskAssetId: wired.maskAssetId, upstream: true }
      : null
  }

  return null
}
