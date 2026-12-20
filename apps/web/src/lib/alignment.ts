/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Alignment guides.
 *
 * While a node is dragged, its edges and centre lines are compared against
 * every other node. Close matches produce a guide line and, optionally, a small
 * snap. The threshold is expressed in screen pixels and converted to world units
 * so the behaviour feels identical at any zoom level.
 */

import type { ScenvoNode } from '@scenvo/core'

/** A guide line in world coordinates. */
export interface Guide {
  axis: 'x' | 'y'
  /** World coordinate of the line: an x value for vertical guides. */
  position: number
  /** Extent of the line along its other axis, world coordinates. */
  from: number
  to: number
}

export interface AlignResult {
  guides: Guide[]
  /** Offset to apply to the dragged node so it sits exactly on the guide. */
  snapX: number
  snapY: number
}

/** Screen-space tolerance before a guide appears. */
const THRESHOLD_PX = 6

interface Box {
  left: number
  centerX: number
  right: number
  top: number
  centerY: number
  bottom: number
}

function boxOf(node: ScenvoNode): Box {
  const left = node.position.x
  const top = node.position.y
  return {
    left,
    top,
    right: left + node.size.width,
    bottom: top + node.size.height,
    centerX: left + node.size.width / 2,
    centerY: top + node.size.height / 2,
  }
}

/**
 * Computes guides for the nodes currently being dragged.
 *
 * `others` should exclude the dragged set. `zoom` converts the pixel tolerance
 * into world units.
 */
export function computeAlignment(
  dragged: ScenvoNode[],
  others: ScenvoNode[],
  zoom: number,
  options: { snap?: boolean } = {},
): AlignResult {
  if (dragged.length === 0 || others.length === 0) {
    return { guides: [], snapX: 0, snapY: 0 }
  }

  const threshold = THRESHOLD_PX / Math.max(zoom, 0.01)

  // Compare the bounding box of the whole dragged set, not each node: dragging
  // three nodes should align the group, not each member individually.
  const first = dragged[0]
  if (!first) return { guides: [], snapX: 0, snapY: 0 }

  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY

  for (const node of dragged) {
    left = Math.min(left, node.position.x)
    top = Math.min(top, node.position.y)
    right = Math.max(right, node.position.x + node.size.width)
    bottom = Math.max(bottom, node.position.y + node.size.height)
  }

  const moving: Box = {
    left,
    top,
    right,
    bottom,
    centerX: (left + right) / 2,
    centerY: (top + bottom) / 2,
  }

  let bestX: { delta: number; position: number } | null = null
  let bestY: { delta: number; position: number } | null = null
  const guides: Guide[] = []

  for (const other of others) {
    const target = boxOf(other)

    // --- vertical guides (x axis) ---
    const xPairs: [number, number][] = [
      [moving.left, target.left],
      [moving.left, target.right],
      [moving.left, target.centerX],
      [moving.centerX, target.centerX],
      [moving.centerX, target.left],
      [moving.centerX, target.right],
      [moving.right, target.left],
      [moving.right, target.right],
      [moving.right, target.centerX],
    ]

    for (const [movingValue, targetValue] of xPairs) {
      const delta = targetValue - movingValue
      if (Math.abs(delta) > threshold) continue
      if (!bestX || Math.abs(delta) < Math.abs(bestX.delta)) {
        bestX = { delta, position: targetValue }
      }
    }

    // --- horizontal guides (y axis) ---
    const yPairs: [number, number][] = [
      [moving.top, target.top],
      [moving.top, target.bottom],
      [moving.top, target.centerY],
      [moving.centerY, target.centerY],
      [moving.centerY, target.top],
      [moving.centerY, target.bottom],
      [moving.bottom, target.top],
      [moving.bottom, target.bottom],
      [moving.bottom, target.centerY],
    ]

    for (const [movingValue, targetValue] of yPairs) {
      const delta = targetValue - movingValue
      if (Math.abs(delta) > threshold) continue
      if (!bestY || Math.abs(delta) < Math.abs(bestY.delta)) {
        bestY = { delta, position: targetValue }
      }
    }
  }

  const snapX = options.snap && bestX ? bestX.delta : 0
  const snapY = options.snap && bestY ? bestY.delta : 0

  // Recompute the guide extents after snapping so lines reach the right places.
  const finalLeft = moving.left + snapX
  const finalRight = moving.right + snapX
  const finalTop = moving.top + snapY
  const finalBottom = moving.bottom + snapY

  if (bestX) {
    let from = finalTop
    let to = finalBottom
    for (const other of others) {
      const target = boxOf(other)
      const relevant = [
        target.left,
        target.centerX,
        target.right,
      ].some((value) => Math.abs(value - bestX.position) < 0.5)
      if (relevant) {
        from = Math.min(from, target.top)
        to = Math.max(to, target.bottom)
      }
    }
    guides.push({ axis: 'x', position: bestX.position, from: from - 12, to: to + 12 })
  }

  if (bestY) {
    let from = finalLeft
    let to = finalRight
    for (const other of others) {
      const target = boxOf(other)
      const relevant = [
        target.top,
        target.centerY,
        target.bottom,
      ].some((value) => Math.abs(value - bestY.position) < 0.5)
      if (relevant) {
        from = Math.min(from, target.left)
        to = Math.max(to, target.right)
      }
    }
    guides.push({ axis: 'y', position: bestY.position, from: from - 12, to: to + 12 })
  }

  return { guides, snapX, snapY }
}
