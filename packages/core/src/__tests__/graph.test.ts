/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest'

import { createEdge, createNode } from '../factories.js'
import {
  ancestors,
  boundsOf,
  descendants,
  invalidatedBy,
  topologicalOrder,
  validateConnection,
  wouldCreateCycle,
} from '../graph.js'
import type { ScenvoNode } from '../types.js'

function textNode(id: string, x = 0): ScenvoNode {
  const node = createNode('text', { position: { x, y: 0 } })
  return { ...node, id }
}

function imageNode(id: string): ScenvoNode {
  const node = createNode('image')
  return { ...node, id }
}

function videoNode(id: string): ScenvoNode {
  const node = createNode('video')
  return { ...node, id }
}

describe('validateConnection', () => {
  it('accepts a text output feeding an image reference', () => {
    const nodes = [textNode('a'), imageNode('b')]
    expect(validateConnection(nodes, [], 'a', 'b').ok).toBe(true)
  })

  it('accepts an image output feeding an image reference', () => {
    const nodes = [imageNode('a'), imageNode('b')]
    expect(validateConnection(nodes, [], 'a', 'b', 'out', 'reference').ok).toBe(true)
  })

  /**
   * Most nodes now take a single `any`-kinded input, so a mismatch has to be
   * tested on a node that still declares a typed input — the script node's
   * prompt takes text, not pictures.
   */
  it('rejects an image feeding a text-only input', () => {
    const nodes = [imageNode('a'), createNode('script')]
    const target = nodes[1]
    if (!target) throw new Error('fixture missing')
    const result = validateConnection(nodes, [], 'a', target.id, 'out', 'prompt')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('kind-mismatch')
  })

  it('resolves a legacy image prompt handle to its reference port', () => {
    // Documents written before the ports were collapsed still say `prompt`.
    const nodes = [textNode('a'), imageNode('b')]
    expect(validateConnection(nodes, [], 'a', 'b', 'out', 'prompt').ok).toBe(true)
  })

  it('lands a text line and a voice on the audio node\'s single input', () => {
    const text = textNode('a')
    const voice = createNode('audio')
    const speech = createNode('audio')
    if (!voice || !speech) throw new Error('fixture missing')
    voice.id = 'voice'
    const nodes = [text, voice, speech]

    expect(validateConnection(nodes, [], 'a', speech.id, 'out').ok).toBe(true)
    expect(validateConnection(nodes, [], 'voice', speech.id, 'out').ok).toBe(true)
  })

  it('resolves the audio prompt handle the two-port layout wrote', () => {
    const nodes = [textNode('a'), createNode('audio')]
    const target = nodes[1]
    if (!target) throw new Error('fixture missing')
    expect(validateConnection(nodes, [], 'a', target.id, 'out', 'prompt').ok).toBe(true)
  })

  it('rejects self-connection', () => {
    const nodes = [textNode('a')]
    const result = validateConnection(nodes, [], 'a', 'a')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('same-node')
  })

  it('rejects a connection that closes a loop', () => {
    const nodes = [imageNode('a'), imageNode('b')]
    const edges = [createEdge('a', 'b', 'out', 'reference')]
    // image -> image is valid through the `reference` port, so the only thing
    // that can reject it is the loop.
    const result = validateConnection(nodes, edges, 'b', 'a', 'out', 'reference')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('cycle')
  })

  it('rejects input into a source-only node', () => {
    const nodes = [imageNode('a'), textNode('b')]
    const result = validateConnection(nodes, [], 'a', 'b')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('unknown-port')
  })

  it('rejects duplicate edges', () => {
    const nodes = [textNode('a'), imageNode('b')]
    const edges = [createEdge('a', 'b')]
    const result = validateConnection(nodes, edges, 'a', 'b')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('duplicate')
  })

  it('refuses to connect a group', () => {
    const nodes = [textNode('a'), createNode('group')]
    const group = nodes[1]
    if (!group) throw new Error('fixture missing')
    const result = validateConnection(nodes, [], 'a', group.id)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('group-node')
  })

  it('reports a missing node instead of throwing', () => {
    const result = validateConnection([], [], 'ghost', 'other')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('missing-node')
  })
})

describe('traversal', () => {
  const edges = [
    createEdge('a', 'b'),
    createEdge('b', 'c'),
    createEdge('c', 'd'),
    createEdge('x', 'c'),
  ]

  it('finds descendants transitively', () => {
    expect([...descendants('a', edges)].sort()).toEqual(['b', 'c', 'd'])
  })

  it('finds ancestors transitively', () => {
    expect([...ancestors('d', edges)].sort()).toEqual(['a', 'b', 'c', 'x'])
  })

  it('includes the node itself when listing invalidation', () => {
    expect([...invalidatedBy('b', edges)].sort()).toEqual(['b', 'c', 'd'])
  })

  it('returns an empty set for a leaf', () => {
    expect(descendants('d', edges).size).toBe(0)
  })

  it('detects cycles without looping forever', () => {
    const cyclic = [createEdge('a', 'b'), createEdge('b', 'a')]
    expect(wouldCreateCycle(cyclic, 'b', 'a')).toBe(true)
    // In a cycle the start node is reachable from itself, so it appears in the
    // result. That is the behaviour invalidation relies on.
    expect(descendants('a', cyclic)).toEqual(new Set(['b', 'a']))
  })
})

describe('topologicalOrder', () => {
  it('orders dependencies before dependants', () => {
    const nodes = [textNode('a'), imageNode('b'), videoNode('c')]
    const edges = [createEdge('a', 'b'), createEdge('b', 'c')]
    const ordered = topologicalOrder(nodes, edges)

    expect(ordered).not.toBeNull()
    expect(ordered?.map((n) => n.id)).toEqual(['a', 'b', 'c'])
  })

  it('produces a deterministic order for independent branches', () => {
    const nodes = [textNode('c'), textNode('a'), textNode('b')]
    const first = topologicalOrder(nodes, [])?.map((n) => n.id)
    const second = topologicalOrder([...nodes].reverse(), [])?.map((n) => n.id)
    expect(first).toEqual(['a', 'b', 'c'])
    expect(second).toEqual(first)
  })

  it('excludes group nodes from execution order', () => {
    const nodes = [textNode('a'), createNode('group')]
    const ordered = topologicalOrder(nodes, [])
    expect(ordered?.map((n) => n.id)).toEqual(['a'])
  })

  it('returns null when the graph has a cycle', () => {
    const nodes = [imageNode('a'), imageNode('b')]
    const edges = [createEdge('a', 'b'), createEdge('b', 'a')]
    expect(topologicalOrder(nodes, edges)).toBeNull()
  })
})

describe('boundsOf', () => {
  it('returns null for an empty selection', () => {
    expect(boundsOf([])).toBeNull()
  })

  it('covers every node', () => {
    const a = textNode('a', 0)
    const b = { ...textNode('b'), position: { x: 100, y: 50 } }
    const bounds = boundsOf([a, b])
    expect(bounds).toEqual({
      x: 0,
      y: 0,
      width: 100 + b.size.width,
      height: 50 + b.size.height,
    })
  })
})
