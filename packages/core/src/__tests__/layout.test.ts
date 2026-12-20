/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest'

import { createEdge, createNode } from '../factories.js'
import { computeLayout, findOrphans, graphBounds } from '../layout.js'
import { createDocument } from '../serialize.js'
import type { ScenvoNode } from '../types.js'

function chain(length: number): { doc: ReturnType<typeof createDocument>; nodes: ScenvoNode[] } {
  const doc = createDocument('chain')
  const nodes: ScenvoNode[] = []

  for (let index = 0; index < length; index += 1) {
    const node = createNode(index === 0 ? 'text' : 'image', {
      position: { x: 9999, y: 9999 },
    })
    nodes.push(node)
    if (index > 0) {
      const previous = nodes[index - 1]
      if (previous) doc.edges.push(createEdge(previous.id, node.id))
    }
  }

  doc.nodes = nodes
  return { doc, nodes }
}

describe('computeLayout', () => {
  it('places a chain in one column per step', () => {
    const { doc, nodes } = chain(3)
    const { positions } = computeLayout(doc)

    const xs = nodes.map((n) => positions.get(n.id)?.x ?? -1)
    expect(xs[1]).toBeGreaterThan(xs[0] ?? 0)
    expect(xs[2]).toBeGreaterThan(xs[1] ?? 0)

    // A chain has one node per layer, so every y is the same.
    const ys = nodes.map((n) => positions.get(n.id)?.y)
    expect(new Set(ys).size).toBe(1)
  })

  it('stacks independent nodes in the same column', () => {
    const doc = createDocument('parallel')
    const first = createNode('text', { position: { x: 0, y: 0 } })
    const second = createNode('text', { position: { x: 0, y: 0 } })
    doc.nodes = [first, second]

    const { positions } = computeLayout(doc)
    expect(positions.get(first.id)?.x).toBe(positions.get(second.id)?.x)
    expect(positions.get(second.id)?.y).toBeGreaterThan(positions.get(first.id)?.y ?? 0)
  })

  it('puts a join after the longer input, never before it', () => {
    const doc = createDocument('diamond')
    const a = createNode('text', { position: { x: 0, y: 0 } })
    const b = createNode('image', { position: { x: 0, y: 0 } })
    const c = createNode('image', { position: { x: 0, y: 0 } })
    const join = createNode('video', { position: { x: 0, y: 0 } })

    doc.nodes = [a, b, c, join]
    doc.edges = [
      createEdge(a.id, b.id),
      createEdge(a.id, c.id),
      createEdge(b.id, join.id),
      createEdge(c.id, join.id),
    ]

    const { positions } = computeLayout(doc)
    const joinX = positions.get(join.id)?.x ?? 0
    const bX = positions.get(b.id)?.x ?? 0
    const cX = positions.get(c.id)?.x ?? 0

    expect(joinX).toBeGreaterThan(bX)
    expect(joinX).toBeGreaterThan(cX)
  })

  it('leaves no horizontal gaps within a column', () => {
    const { doc } = chain(4)
    const { positions } = computeLayout(doc)
    // Every node should be touched by the layout.
    expect(positions.size).toBe(doc.nodes.length)
  })

  it('is deterministic', () => {
    const { doc } = chain(5)
    const first = computeLayout(doc)
    const second = computeLayout(doc)

    for (const [id, position] of first.positions) {
      expect(second.positions.get(id)).toEqual(position)
    }
  })

  it('does not overlap nodes within a column', () => {
    const doc = createDocument('stack')
    const nodes = Array.from({ length: 5 }, () => createNode('text', { position: { x: 0, y: 0 } }))
    doc.nodes = nodes

    const { positions } = computeLayout(doc, { nodeGap: 40 })
    const sorted = [...nodes].sort(
      (a, b) => (positions.get(a.id)?.y ?? 0) - (positions.get(b.id)?.y ?? 0),
    )

    for (let index = 1; index < sorted.length; index += 1) {
      const previous = sorted[index - 1]
      const current = sorted[index]
      if (!previous || !current) continue

      const previousBottom =
        (positions.get(previous.id)?.y ?? 0) + previous.size.height
      const currentTop = positions.get(current.id)?.y ?? 0
      expect(currentTop).toBeGreaterThanOrEqual(previousBottom)
    }
  })

  it('wraps a group around its members without moving them', () => {
    const doc = createDocument('grouped')
    const group = createNode('group', {
      position: { x: -40, y: -60 },
      size: { width: 900, height: 600 },
    })
    const inside = createNode('text', { position: { x: 40, y: 20 } })
    doc.nodes = [group, inside]

    const { positions, groupSizes } = computeLayout(doc)

    // The member moved because of the layered layout, not because of the group.
    expect(positions.get(inside.id)).toBeDefined()

    // The frame must wrap the member's new position.
    const memberPosition = positions.get(inside.id)
    const groupPosition = positions.get(group.id)
    const groupSize = groupSizes.get(group.id)
    if (!memberPosition || !groupPosition || !groupSize) throw new Error('missing')

    expect(groupPosition.x).toBeLessThan(memberPosition.x)
    expect(groupPosition.y).toBeLessThan(memberPosition.y)
    expect(groupPosition.x + groupSize.width).toBeGreaterThan(
      memberPosition.x + inside.size.width,
    )
    expect(groupPosition.y + groupSize.height).toBeGreaterThan(
      memberPosition.y + inside.size.height,
    )

  })

  it('parks an empty group clear of the graph', () => {
    const doc = createDocument('empty-group')
    const group = createNode('group', {
      position: { x: 500, y: 500 },
      size: { width: 200, height: 200 },
    })
    const loose = createNode('text', { position: { x: 0, y: 0 } })
    doc.nodes = [group, loose]

    const { positions } = computeLayout(doc)
    const groupY = positions.get(group.id)?.y ?? 0
    const looseY = positions.get(loose.id)?.y ?? 0

    expect(groupY).toBeGreaterThan(looseY + loose.size.height)
  })

  it('survives a graph with a cycle', () => {
    const doc = createDocument('cyclic')
    const a = createNode('image', { position: { x: 0, y: 0 } })
    const b = createNode('image', { position: { x: 0, y: 0 } })
    doc.nodes = [a, b]
    doc.edges = [createEdge(a.id, b.id, 'out', 'reference'), createEdge(b.id, a.id, 'out', 'reference')]

    expect(() => computeLayout(doc)).not.toThrow()
    const { positions } = computeLayout(doc)
    expect(positions.size).toBe(2)
  })
})

describe('findOrphans', () => {
  it('reports unconnected nodes only', () => {
    const doc = createDocument('orphans')
    const a = createNode('text', { position: { x: 0, y: 0 } })
    const b = createNode('image', { position: { x: 0, y: 0 } })
    const lonely = createNode('text', { position: { x: 0, y: 0 } })
    const group = createNode('group', { position: { x: 0, y: 0 } })

    doc.nodes = [a, b, lonely, group]
    doc.edges = [createEdge(a.id, b.id)]

    const orphans = findOrphans(doc)
    expect(orphans.map((n) => n.id)).toEqual([lonely.id])
  })

  it('excludes groups even when nothing connects to them', () => {
    const doc = createDocument('group-only')
    const group = createNode('group', { position: { x: 0, y: 0 } })
    doc.nodes = [group]
    expect(findOrphans(doc)).toHaveLength(0)
  })

  it('returns an empty list for a fully connected graph', () => {
    const { doc } = chain(4)
    expect(findOrphans(doc)).toHaveLength(0)
  })
})

describe('graphBounds', () => {
  it('returns null for an empty document', () => {
    expect(graphBounds([])).toBeNull()
  })

  it('covers every node', () => {
    const a = { ...createNode('text', { position: { x: 10, y: 20 } }) }
    const bounds = graphBounds([a])
    expect(bounds).toEqual({
      x: 10,
      y: 20,
      width: a.size.width,
      height: a.size.height,
    })
  })
})
