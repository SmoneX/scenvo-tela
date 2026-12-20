/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Graph algorithms over the canvas document.
 */

import { kindsCompatible, portKind, resolvePortId } from './ports.js'
import type { ScenvoEdge, ScenvoNode } from './types.js'

/** Adjacency map built once and reused by the traversals below. */
export interface Adjacency {
  /** node id -> ids of nodes that consume its output */
  downstream: Map<string, string[]>
  /** node id -> ids of nodes that feed its input */
  upstream: Map<string, string[]>
}

export function buildAdjacency(edges: readonly ScenvoEdge[]): Adjacency {
  const downstream = new Map<string, string[]>()
  const upstream = new Map<string, string[]>()

  for (const edge of edges) {
    const out = downstream.get(edge.source)
    if (out) out.push(edge.target)
    else downstream.set(edge.source, [edge.target])

    const inn = upstream.get(edge.target)
    if (inn) inn.push(edge.source)
    else upstream.set(edge.target, [edge.source])
  }

  return { downstream, upstream }
}

/**
 * Collects every node reachable by following edges in one direction.
 * The starting node is not included.
 */
function reachable(
  startId: string,
  index: Map<string, string[]>,
): Set<string> {
  const seen = new Set<string>()
  const stack = [...(index.get(startId) ?? [])]

  while (stack.length > 0) {
    const id = stack.pop()
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    const next = index.get(id)
    if (next) stack.push(...next)
  }

  return seen
}

/** All nodes that depend, directly or transitively, on `nodeId`. */
export function descendants(nodeId: string, edges: readonly ScenvoEdge[]): Set<string> {
  return reachable(nodeId, buildAdjacency(edges).downstream)
}

/** All nodes `nodeId` depends on, directly or transitively. */
export function ancestors(nodeId: string, edges: readonly ScenvoEdge[]): Set<string> {
  return reachable(nodeId, buildAdjacency(edges).upstream)
}

/** True when adding source -> target would introduce a cycle. */
export function wouldCreateCycle(
  edges: readonly ScenvoEdge[],
  source: string,
  target: string,
): boolean {
  if (source === target) return true
  // Adding source -> target closes a loop only if target already reaches source.
  return descendants(target, edges).has(source)
}

export type ConnectResult =
  | {
      ok: true
      /** Concrete port ids, resolved from any generic `in`/`out` defaults. */
      sourceHandle: string
      targetHandle: string
    }
  | { ok: false; reason: ConnectFailure; message: string }

export type ConnectFailure =
  | 'missing-node'
  | 'same-node'
  | 'cycle'
  | 'duplicate'
  | 'unknown-port'
  | 'kind-mismatch'
  | 'input-occupied'
  | 'group-node'

/**
 * Validates a proposed connection. Pure: does not mutate anything, so the UI
 * can call it on every drag and show a reason instead of failing silently.
 */
export function validateConnection(
  nodes: readonly ScenvoNode[],
  edges: readonly ScenvoEdge[],
  source: string,
  target: string,
  sourceHandle: string = 'out',
  targetHandle: string = 'in',
): ConnectResult {
  if (source === target) {
    return { ok: false, reason: 'same-node', message: 'A node cannot connect to itself.' }
  }

  const sourceNode = nodes.find((n) => n.id === source)
  const targetNode = nodes.find((n) => n.id === target)

  if (!sourceNode || !targetNode) {
    return { ok: false, reason: 'missing-node', message: 'One of the nodes no longer exists.' }
  }

  if (sourceNode.type === 'group' || targetNode.type === 'group') {
    return { ok: false, reason: 'group-node', message: 'Groups cannot be connected.' }
  }

  const outPortId = resolvePortId(sourceNode.type, 'out', sourceHandle)
  const inPortId = resolvePortId(targetNode.type, 'in', targetHandle)

  if (!outPortId || !inPortId) {
    return { ok: false, reason: 'unknown-port', message: 'That port does not exist on this node.' }
  }

  const outKind = portKind(sourceNode.type, 'out', outPortId)
  const inKind = portKind(targetNode.type, 'in', inPortId)

  if (!outKind || !inKind) {
    return { ok: false, reason: 'unknown-port', message: 'That port does not exist on this node.' }
  }

  if (!kindsCompatible(outKind, inKind)) {
    return {
      ok: false,
      reason: 'kind-mismatch',
      message: `Cannot feed ${outKind} into a ${inKind} input.`,
    }
  }

  // Existing edges may store generic handles from an older build, so both
  // sides of the comparison are normalised to concrete port ids.
  const duplicate = edges.some(
    (e) =>
      e.source === source &&
      e.target === target &&
      (resolvePortId(sourceNode.type, 'out', e.sourceHandle) ?? e.sourceHandle) === outPortId &&
      (resolvePortId(targetNode.type, 'in', e.targetHandle) ?? e.targetHandle) === inPortId,
  )
  if (duplicate) {
    return { ok: false, reason: 'duplicate', message: 'These nodes are already connected.' }
  }

  if (wouldCreateCycle(edges, source, target)) {
    return { ok: false, reason: 'cycle', message: 'That would create a loop in the graph.' }
  }

  return { ok: true, sourceHandle: outPortId, targetHandle: inPortId }
}

/**
 * Kahn topological sort. Returns `null` when the graph contains a cycle, which
 * is the signal callers use to refuse execution.
 */
export function topologicalOrder(
  nodes: readonly ScenvoNode[],
  edges: readonly ScenvoEdge[],
): ScenvoNode[] | null {
  const executable = nodes.filter((n) => n.type !== 'group')
  const ids = new Set(executable.map((n) => n.id))
  const indegree = new Map<string, number>()
  const adjacency = buildAdjacency(edges)

  for (const node of executable) indegree.set(node.id, 0)

  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target)) continue
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1)
  }

  // Queue seeded with every source node, sorted by id for deterministic output.
  const queue = [...indegree.entries()]
    .filter(([, degree]) => degree === 0)
    .map(([id]) => id)
    .sort()

  const ordered: ScenvoNode[] = []
  const byId = new Map(executable.map((n) => [n.id, n]))

  while (queue.length > 0) {
    const id = queue.shift()
    if (id === undefined) break
    const node = byId.get(id)
    if (node) ordered.push(node)

    for (const next of adjacency.downstream.get(id) ?? []) {
      const remaining = (indegree.get(next) ?? 0) - 1
      indegree.set(next, remaining)
      if (remaining === 0) {
        queue.push(next)
        queue.sort()
      }
    }
  }

  return ordered.length === executable.length ? ordered : null
}

/** Ids of nodes that would need re-running if `nodeId` changes. */
export function invalidatedBy(nodeId: string, edges: readonly ScenvoEdge[]): Set<string> {
  const affected = descendants(nodeId, edges)
  affected.add(nodeId)
  return affected
}

/** Bounding box of a set of nodes, in world coordinates. */
export function boundsOf(nodes: readonly ScenvoNode[]): {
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
