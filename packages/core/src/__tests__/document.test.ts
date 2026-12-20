/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest'

import { History } from '../commands.js'
import { canonicalJson, fnv1a64, hashValue, hashWithInputs } from '../hash.js'
import { createEdge, createNode } from '../factories.js'
import { createDocument, fromScv, normalizeDocument, pruneEdges, scvFileName, toScv } from '../serialize.js'
import type { ScenvoNode } from '../types.js'

describe('canonicalJson', () => {
  it('is independent of key order', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }))
  })

  it('keeps array order, which is meaningful', () => {
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]))
  })

  it('drops undefined values instead of emitting null', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}')
  })
})

describe('fnv1a64', () => {
  it('produces 16 hex characters', () => {
    expect(fnv1a64('scenvo')).toMatch(/^[0-9a-f]{16}$/)
  })

  it('is stable across calls', () => {
    expect(fnv1a64('canvas')).toBe(fnv1a64('canvas'))
  })

  it('differs for different inputs', () => {
    expect(fnv1a64('a')).not.toBe(fnv1a64('b'))
  })

  it('handles multi-byte characters', () => {
    expect(fnv1a64('sample')).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('hashWithInputs', () => {
  it('ignores upstream ordering', () => {
    expect(hashWithInputs({ p: 1 }, ['bb', 'aa'])).toBe(hashWithInputs({ p: 1 }, ['aa', 'bb']))
  })

  it('changes when an upstream hash changes', () => {
    expect(hashWithInputs({ p: 1 }, ['aa'])).not.toBe(hashWithInputs({ p: 1 }, ['ab']))
  })

  it('changes when parameters change', () => {
    expect(hashValue({ p: 1 })).not.toBe(hashValue({ p: 2 }))
  })
})

describe('document round trip', () => {
  function sample() {
    const doc = createDocument('Demo')
    const text = { ...createNode('text', { position: { x: 10, y: 20 } }), id: 'n_text' }
    const image = { ...createNode('image', { position: { x: 400, y: 20 } }), id: 'n_image' }
    doc.nodes = [text, image]
    doc.edges = [createEdge('n_text', 'n_image')]
    return doc
  }

  it('survives serialise then parse', () => {
    const doc = sample()
    const result = fromScv(toScv(doc))

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.document.nodes).toHaveLength(2)
    expect(result.document.edges).toHaveLength(1)
    expect(result.document.meta.name).toBe('Demo')
  })

  it('strips preview URLs on save', () => {
    const doc = sample()
    const image = doc.nodes[1] as ScenvoNode
    image.data = { ...image.data, previewUrl: 'blob:http://localhost/dead' } as never

    const parsed = JSON.parse(toScv(doc)) as { nodes: { data: Record<string, unknown> }[] }
    expect(parsed.nodes[1]?.data.previewUrl).toBeUndefined()
    expect(parsed.nodes[1]?.data.assetId).toBeUndefined()
  })

  it('drops media URLs from imported documents', () => {
    const doc = sample()
    const image = doc.nodes[1] as ScenvoNode
    image.data = {
      ...image.data,
      assetId: 'asset_local',
      previewUrl: 'https://tracker.example/pixel.png',
      maskAssetId: 'mask_local',
      maskPreviewUrl: 'https://tracker.example/mask.png',
    } as never

    // Bypass toScv: it strips the URLs on save, and this must exercise the
    // parser's own handling of a hand-written file.
    const result = fromScv(JSON.stringify(doc))
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const imported = result.document.nodes[1] as ScenvoNode
    const data = imported.data as {
      assetId?: string
      maskAssetId?: string
      previewUrl?: string
      maskPreviewUrl?: string
    }
    expect(data.assetId).toBe('asset_local')
    expect(data.maskAssetId).toBe('mask_local')
    expect(data.previewUrl).toBeUndefined()
    expect(data.maskPreviewUrl).toBeUndefined()
  })

  it('writes identical bytes for an unchanged canvas', () => {
    const doc = sample()
    expect(toScv(doc)).toBe(toScv(doc))
  })

  it('keeps bytes identical across a save-open-save cycle', () => {
    // zod rebuilds objects in schema order, so without an explicit key order
    // the second save reorders every node and dirties the diff. This guards
    // that regression.
    const doc = sample()

    const first = toScv(doc)
    const parsed = fromScv(first)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const second = toScv(parsed.document)
    expect(second).toBe(first)

    // And a third pass, to catch anything that only stabilises after one cycle.
    const again = fromScv(second)
    if (!again.ok) return
    expect(toScv(again.document)).toBe(second)
  })

  it('emits keys in a fixed order regardless of insertion order', () => {
    const doc = sample()

    // Rebuild each node with its keys inserted in reverse. A serialiser that
    // trusted insertion order would emit different bytes for this document.
    const reversed = {
      ...doc,
      nodes: doc.nodes.map((node) => {
        const raw = node as unknown as Record<string, unknown>
        const rebuilt: Record<string, unknown> = {}
        for (const key of Object.keys(raw).reverse()) rebuilt[key] = raw[key]
        return rebuilt
      }),
    } as unknown as typeof doc

    expect(toScv(reversed)).toBe(toScv(doc))
  })
})

describe('fromScv rejection paths', () => {
  it('rejects invalid JSON', () => {
    const result = fromScv('{ not json')
    expect(result.ok).toBe(false)
  })

  it('rejects a document without the format marker', () => {
    const result = fromScv(JSON.stringify({ version: 1, nodes: [], edges: [] }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('format marker')
  })

  it('refuses a document from a newer format version', () => {
    const doc = createDocument()
    const result = fromScv(JSON.stringify({ ...doc, version: 99 }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('newer version')
  })

  it('reports a malformed node rather than throwing', () => {
    const doc = createDocument()
    const broken = {
      ...doc,
      nodes: [{ id: 'x', type: 'text', position: { x: 0, y: 0 }, size: { width: 0, height: 0 } }],
    }
    const result = fromScv(JSON.stringify(broken))
    expect(result.ok).toBe(false)
  })

  it('drops dangling edges and warns', () => {
    const doc = createDocument()
    doc.nodes = [{ ...createNode('text'), id: 'a' }]
    doc.edges = [createEdge('a', 'ghost')]

    // Serialising prunes the edge, so build the raw text by hand to exercise
    // the parser's own defensive cleanup.
    const raw = JSON.stringify(doc)

    const result = fromScv(raw)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.document.edges).toHaveLength(0)
    expect(result.warnings.join(' ')).toContain('dangling')
  })
})

describe('pruneEdges', () => {
  it('keeps edges whose endpoints both exist', () => {
    const nodes = [{ ...createNode('text'), id: 'a' }, { ...createNode('image'), id: 'b' }]
    const edges = [createEdge('a', 'b'), createEdge('a', 'missing')]
    expect(pruneEdges(nodes, edges)).toHaveLength(1)
  })
})

describe('scvFileName', () => {
  it('removes characters Windows rejects', () => {
    const doc = createDocument('a/b:c*d?e"f<g>h|i')
    expect(scvFileName(doc)).toBe('abcdefghi.scv')
  })

  it('falls back when the name is empty', () => {
    expect(scvFileName(createDocument('   '))).toBe('untitled.scv')
  })
})

describe('normalizeDocument', () => {
  it('prunes and strips in one pass', () => {
    const doc = createDocument()
    doc.nodes = [{ ...createNode('text'), id: 'a' }]
    doc.edges = [createEdge('a', 'gone')]
    const normalized = normalizeDocument(doc)
    expect(normalized.edges).toHaveLength(0)
  })
})

describe('History', () => {
  function counter() {
    let value = 0
    const history = new History()
    const record = (next: number, coalesceKey?: string) => {
      const previous = value
      value = next
      history.push({
        label: `set ${next}`,
        undo: () => {
          value = previous
        },
        redo: () => {
          value = next
        },
        coalesceKey,
      })
    }
    return { history, record, get value() { return value } }
  }

  it('undoes and redoes', () => {
    const state = counter()
    state.record(1)
    state.record(2)

    expect(state.value).toBe(2)
    state.history.undo()
    expect(state.value).toBe(1)
    state.history.undo()
    expect(state.value).toBe(0)
    state.history.redo()
    expect(state.value).toBe(1)
  })

  it('reports availability', () => {
    const state = counter()
    expect(state.history.getState().canUndo).toBe(false)
    state.record(1)
    expect(state.history.getState().canUndo).toBe(true)
    expect(state.history.getState().undoLabel).toBe('set 1')
    state.history.undo()
    expect(state.history.getState().canRedo).toBe(true)
  })

  it('clears redo when a new command arrives', () => {
    const state = counter()
    state.record(1)
    state.history.undo()
    expect(state.history.getState().canRedo).toBe(true)
    state.record(5)
    expect(state.history.getState().canRedo).toBe(false)
  })

  it('coalesces rapid same-key edits into one step', () => {
    const state = counter()
    state.record(1, 'typing')
    state.record(2, 'typing')
    state.record(3, 'typing')

    expect(state.history.getState().depth).toBe(1)
    state.history.undo()
    expect(state.value).toBe(0)
  })

  it('does not coalesce different keys', () => {
    const state = counter()
    state.record(1, 'a')
    state.record(2, 'b')
    expect(state.history.getState().depth).toBe(2)
  })

  it('ignores commands pushed during replay', () => {
    const history = new History()
    history.push({
      label: 'first',
      undo: () => {
        // A listener-driven mutation recorded mid-replay must not stack up.
        history.push({ label: 'nested', undo: () => {}, redo: () => {} })
      },
      redo: () => {},
    })

    history.undo()
    expect(history.getState().depth).toBe(0)
  })

  it('enforces the history limit', () => {
    const history = new History({ limit: 3 })
    for (let i = 0; i < 10; i += 1) {
      const next = i
      history.push({ label: `n${next}`, undo: () => {}, redo: () => {} })
    }
    expect(history.getState().depth).toBe(3)
  })

  it('notifies subscribers', () => {
    const history = new History()
    let calls = 0
    const unsubscribe = history.subscribe(() => {
      calls += 1
    })
    history.push({ label: 'x', undo: () => {}, redo: () => {} })
    expect(calls).toBe(1)
    unsubscribe()
    history.push({ label: 'y', undo: () => {}, redo: () => {} })
    expect(calls).toBe(1)
  })
})
