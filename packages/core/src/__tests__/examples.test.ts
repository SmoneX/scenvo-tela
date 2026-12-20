/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Guards the shipped example against schema drift. If a change to the document
 * model breaks `examples/demo.scv`, users importing it would hit an error the
 * moment they try the project — so the example is part of the test suite.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { fromScv, toScv } from '../serialize.js'
import { topologicalOrder, validateConnection } from '../graph.js'

const demoPath = fileURLToPath(new URL('../../../../examples/demo.scv', import.meta.url))

describe('examples/demo.scv', () => {
  const text = readFileSync(demoPath, 'utf8')

  it('parses without errors', () => {
    const result = fromScv(text)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.warnings).toEqual([])
  })

  it('contains every node type the demo claims to show', () => {
    const result = fromScv(text)
    if (!result.ok) throw new Error(result.error)

    const types = new Set(result.document.nodes.map((n) => n.type))
    expect(types).toEqual(new Set(['text', 'script', 'image', 'video', 'audio']))
  })

  it('has only valid connections', () => {
    const result = fromScv(text)
    if (!result.ok) throw new Error(result.error)
    const { nodes, edges } = result.document

    for (const edge of edges) {
      // Validate each edge against the graph without that edge present, so the
      // duplicate check sees the document as it was while the link was made.
      const others = edges.filter((e) => e.id !== edge.id)
      const check = validateConnection(
        nodes,
        others,
        edge.source,
        edge.target,
        edge.sourceHandle,
        edge.targetHandle,
      )
      expect(check.ok, `${edge.id}: ${check.ok ? '' : check.message}`).toBe(true)
    }
  })

  it('has no cycles and produces an execution order', () => {
    const result = fromScv(text)
    if (!result.ok) throw new Error(result.error)

    const ordered = topologicalOrder(result.document.nodes, result.document.edges)
    expect(ordered).not.toBeNull()
    expect(ordered).toHaveLength(result.document.nodes.length)
  })

  it('round-trips through serialisation without loss', () => {
    const first = fromScv(text)
    if (!first.ok) throw new Error(first.error)

    const second = fromScv(toScv(first.document))
    if (!second.ok) throw new Error(second.error)

    expect(second.document.nodes).toHaveLength(first.document.nodes.length)
    expect(second.document.edges).toHaveLength(first.document.edges.length)
    expect(toScv(second.document)).toBe(toScv(first.document))
  })

  it('carries no media references, since assets are not shipped', () => {
    const result = fromScv(text)
    if (!result.ok) throw new Error(result.error)

    for (const node of result.document.nodes) {
      const assetId = (node.data as { assetId?: string }).assetId
      expect(assetId).toBeUndefined()
    }
  })
})
