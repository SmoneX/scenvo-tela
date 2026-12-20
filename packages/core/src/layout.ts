/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automatic layout.
 *
 * A layered arrangement: nodes are placed in columns by their distance from a
 * source, and stacked vertically within a column. This suits a dependency graph
 * far better than a force simulation, which produces pleasing pictures but
 * scrambles reading order and moves every node on every run.
 *
 * The algorithm is deterministic: the same graph always produces the same
 * layout, so "tidy up" does not jitter between presses.
 */

import { buildAdjacency, topologicalOrder } from './graph.js'
import type { ScenvoDocument, ScenvoNode } from './types.js'

export interface LayoutOptions {
  /** Horizontal distance between layers. */
  layerGap?: number
  /** Vertical distance between nodes in the same layer. */
  nodeGap?: number
  /** Space above a group frame's first child. */
  groupHeader?: number
  /** Padding inside a group frame. */
  groupPadding?: number
}

const DEFAULTS: Required<LayoutOptions> = {
  layerGap: 120,
  nodeGap: 40,
  groupHeader: 56,
  groupPadding: 28,
}

export interface LayoutResult {
  /** New positions keyed by node id. Groups included. */
  positions: Map<string, { x: number; y: number }>
  /** Groups that grew or shrank to fit their children. */
  groupSizes: Map<string, { width: number; height: number }>
}

/**
 * Assigns each node a layer.
 *
 * The layer is the longest path from any source, so a node that consumes two
 * branches is placed after the longer one. Using the longest path rather than
 * the shortest keeps edges pointing forward: with the shortest path, a node can
 * land in the same column as its own input and the edge runs backwards.
 */
function assignLayers(nodes: ScenvoNode[], doc: ScenvoDocument): Map<string, number> {
  const ordered = topologicalOrder(nodes, doc.edges)
  const layers = new Map<string, number>()
  const adjacency = buildAdjacency(doc.edges)

  // A cycle would make `ordered` null; fall back to declaration order so the
  // command still does something reasonable instead of failing.
  const sequence = ordered ?? nodes.filter((n) => n.type !== 'group')

  for (const node of sequence) {
    let layer = 0
    for (const parentId of adjacency.upstream.get(node.id) ?? []) {
      const parentLayer = layers.get(parentId)
      if (parentLayer !== undefined) layer = Math.max(layer, parentLayer + 1)
    }
    layers.set(node.id, layer)
  }

  // Nodes the traversal could not reach (a cycle) get layer 0.
  for (const node of nodes) {
    if (!layers.has(node.id)) layers.set(node.id, 0)
  }

  return layers
}

/**
 * Computes a tidy arrangement for the given document.
 *
 * Group frames are handled after their members: the frame is resized to wrap
 * whatever ended up inside it, so grouping survives a re-layout instead of
 * being destroyed by it.
 */
export function computeLayout(
  doc: ScenvoDocument,
  options: LayoutOptions = {},
): LayoutResult {
  const config = { ...DEFAULTS, ...options }
  const positions = new Map<string, { x: number; y: number }>()
  const groupSizes = new Map<string, { width: number; height: number }>()

  const flowNodes = doc.nodes.filter((n) => n.type !== 'group')
  const groups = doc.nodes.filter((n) => n.type === 'group')

  const layers = assignLayers(flowNodes, doc)

  // Bucket by layer, preserving the deterministic order from the traversal.
  const byLayer = new Map<number, ScenvoNode[]>()
  for (const node of flowNodes) {
    const layer = layers.get(node.id) ?? 0
    const bucket = byLayer.get(layer)
    if (bucket) bucket.push(node)
    else byLayer.set(layer, [node])
  }

  // Column widths are derived from the widest node in each layer, so a wide
  // node does not overlap its neighbour's column.
  const layerIndices = [...byLayer.keys()].sort((a, b) => a - b)
  const columnX = new Map<number, number>()
  let cursorX = 0

  for (const layer of layerIndices) {
    columnX.set(layer, cursorX)
    const widest = Math.max(
      ...(byLayer.get(layer) ?? []).map((n) => n.size.width),
      0,
    )
    cursorX += widest + config.layerGap
  }

  for (const layer of layerIndices) {
    const bucket = byLayer.get(layer) ?? []
    let cursorY = 0

    for (const node of bucket) {
      positions.set(node.id, {
        x: Math.round(columnX.get(layer) ?? 0),
        y: Math.round(cursorY),
      })
      cursorY += node.size.height + config.nodeGap
    }
  }

  // --- groups ------------------------------------------------------------

  // Groups are wrapped around whatever ended up inside them. Members are never
  // shifted: the layered arrangement above already chose their positions, and
  // moving them again would break the layering for the sake of the frame.
  // The lowest edge of the arrangement, not just its lowest top-left corner: a
  // tall node's bottom is what a frame parked "below the graph" has to clear.
  const heights = new Map(flowNodes.map((node) => [node.id, node.size.height]))
  let belowGraph = 0
  for (const [id, position] of positions) {
    belowGraph = Math.max(belowGraph, position.y + (heights.get(id) ?? 0))
  }

  for (const group of groups) {
    // Which nodes belong to this group is judged by their *old* positions —
    // grouping is a spatial intent the user expressed by dragging nodes in.
    const members = flowNodes.filter(
      (node) =>
        node.position.x >= group.position.x &&
        node.position.y >= group.position.y &&
        node.position.x + node.size.width <= group.position.x + group.size.width &&
        node.position.y + node.size.height <= group.position.y + group.size.height,
    )

    if (members.length === 0) {
      // An empty frame keeps its size and is parked below the graph, so it
      // neither overlaps the arrangement nor disappears.
      positions.set(group.id, { x: 0, y: belowGraph + 240 })
      belowGraph += group.size.height + 80
      continue
    }

    const minX = Math.min(...members.map((m) => positions.get(m.id)?.x ?? 0))
    const minY = Math.min(...members.map((m) => positions.get(m.id)?.y ?? 0))
    const maxX = Math.max(
      ...members.map((m) => (positions.get(m.id)?.x ?? 0) + m.size.width),
    )
    const maxY = Math.max(
      ...members.map((m) => (positions.get(m.id)?.y ?? 0) + m.size.height),
    )

    positions.set(group.id, {
      x: Math.round(minX - config.groupPadding),
      y: Math.round(minY - config.groupHeader),
    })
    groupSizes.set(group.id, {
      width: Math.round(maxX - minX + config.groupPadding * 2),
      height: Math.round(maxY - minY + config.groupHeader + config.groupPadding),
    })
  }

  return { positions, groupSizes }
}

/**
 * Finds nodes with no connections at all.
 *
 * These are the ones that vanish into a large canvas: nothing links to them, so
 * no edge leads the eye there. Surfacing a count lets the user decide whether
 * to wire them up or delete them.
 */
export function findOrphans(doc: ScenvoDocument): ScenvoNode[] {
  const connected = new Set<string>()
  for (const edge of doc.edges) {
    connected.add(edge.source)
    connected.add(edge.target)
  }

  return doc.nodes.filter((node) => node.type !== 'group' && !connected.has(node.id))
}

/**
 * Bounding box of every node, used to frame the graph after a layout change.
 */
export function graphBounds(nodes: readonly ScenvoNode[]): {
  x: number
  y: number
  width: number
  height: number
} | null {
  if (nodes.length === 0) return null

  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const node of nodes) {
    minX = Math.min(minX, node.position.x)
    minY = Math.min(minY, node.position.y)
    maxX = Math.max(maxX, node.position.x + node.size.width)
    maxY = Math.max(maxY, node.position.y + node.size.height)
  }

  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}
