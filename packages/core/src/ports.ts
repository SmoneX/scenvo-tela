/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Port declarations and connection rules.
 *
 * Every node type declares the ports it exposes. Edges are only valid when the
 * kinds line up. Keeping this table as data (rather than branching on node type
 * at each call site) is what lets new node types be added without touching the
 * connection logic.
 */

import type { NodeType, PortKind } from './types.js'

export interface PortSpec {
  id: string
  /** Short label shown next to the port dot. */
  label: string
  kind: PortKind
  /** Whether more than one edge may land on this input. */
  multiple?: boolean
  /** Whether the port must be connected before the node can run. */
  required?: boolean
}

export interface NodeTypeSpec {
  type: NodeType
  /** Default size used when the node is created. */
  size: { width: number; height: number }
  inputs: PortSpec[]
  outputs: PortSpec[]
  /** Minimum size the node can be resized to. */
  minSize: { width: number; height: number }
}

const IN_TEXT: PortSpec = { id: 'prompt', label: 'Prompt', kind: 'text', required: false }

/**
 * The single input a media node exposes.
 *
 * Media nodes have exactly one input, and it accepts anything. The distinction
 * that matters is not "what kind of value is this" but "which reference did I
 * wire in" — the workflow sorts what arrives by its own type and assigns the
 * next slot of that kind, which is also what decides the `@图片1` numbering.
 * Declaring a port per accepted kind would put two dots on the same edge of the
 * same node and ask the user to pick a type the app can already infer.
 */
const IN_REFERENCE: PortSpec = { id: 'reference', label: 'Reference', kind: 'any', multiple: true }

/**
 * The audio node's only input.
 *
 * Speech needs two things — the line to say and the voice to say it in — but
 * which one a wire carries is something the node can tell by itself: a text node
 * is the line, an audio node is the voice. A port per kind would ask the user to
 * make a choice the graph already makes, and would put two dots on the same edge
 * of a 78px node.
 */
const IN_AUDIO: PortSpec = { id: 'reference', label: 'Text / Audio', kind: 'any', multiple: true }

export const NODE_SPECS: Record<NodeType, NodeTypeSpec> = {
  text: {
    type: 'text',
    // Every node starts as the same square, so a fresh canvas reads as a set of
    // equal cards instead of five different default sizes.
    size: { width: 280, height: 280 },
    minSize: { width: 180, height: 96 },
    inputs: [],
    outputs: [{ id: 'out', label: 'Text', kind: 'text' }],
  },
  image: {
    type: 'image',
    // The frame is resized to the picture's own shape when a file lands in it
    // (see `fitImageNodeSize`), so this is only the size of an empty node — big
    // enough to say "drop a picture here" and small enough not to reserve the
    // canvas for a picture that may never arrive.
    size: { width: 280, height: 280 },
    minSize: { width: 140, height: 120 },
    inputs: [IN_REFERENCE],
    outputs: [{ id: 'out', label: 'Image', kind: 'image' }],
  },
  video: {
    type: 'video',
    // The card is the player, nothing else: prompt, references and generate
    // controls live in a panel that hangs below the node, so an empty node is
    // the same 280×280 card as every other new node.
    size: { width: 280, height: 280 },
    minSize: { width: 240, height: 150 },
    /**
     * One input, one output.
     *
     * The workflow exposes twenty separate reference slots — nine images, three
     * videos, three video soundtracks, three audio tracks, a prompt and two
     * frame pins — because ComfyUI needs them addressable individually. A person
     * wiring a shot does not. Anything connected here is sorted by its own type
     * and assigned the next slot of that kind, which is also what decides the
     * `@图片1` numbering in the prompt.
     */
    inputs: [IN_REFERENCE],
    outputs: [{ id: 'out', label: 'Video', kind: 'video' }],
  },
  audio: {
    type: 'audio',
    // An empty audio node is the standard square. Once a recording or a take is
    // loaded it collapses to a 294×78 waveform strip, because a waveform is a
    // horizontal object and a tall box wastes canvas either side of it.
    size: { width: 280, height: 280 },
    minSize: { width: 168, height: 72 },
    /**
     * One input, one output. A line wired from a text node and a voice wired
     * from an audio node both land here; the workflow tells them apart by the
     * source node's type.
     */
    inputs: [IN_AUDIO],
    outputs: [{ id: 'out', label: 'Audio', kind: 'audio' }],
  },
  script: {
    type: 'script',
    size: { width: 520, height: 520 },
    minSize: { width: 320, height: 200 },
    inputs: [IN_TEXT],
    outputs: [
      { id: 'out', label: 'Script', kind: 'text' },
      { id: 'keyframes', label: 'Keyframes', kind: 'image', multiple: true },
    ],
  },
  group: {
    type: 'group',
    size: { width: 480, height: 480 },
    minSize: { width: 160, height: 120 },
    inputs: [],
    outputs: [],
  },
}

/** Kinds that may be used as a drop target when dragging from `kind`. */
const COERCIONS: Record<PortKind, PortKind[]> = {
  text: ['text', 'any'],
  image: ['image', 'any'],
  video: ['video', 'any'],
  audio: ['audio', 'any'],
  any: ['text', 'image', 'video', 'audio', 'any'],
}

/**
 * Whether a value of `sourceKind` may enter a port of `targetKind`.
 *
 * Scenvo is deliberately strict: a video cannot silently become an image
 * because that would mean the downstream node needs to know how to extract a
 * frame. Node types that accept a still frame declare an `image` input and the
 * user connects an image node, which keeps the graph honest.
 */
export function kindsCompatible(sourceKind: PortKind, targetKind: PortKind): boolean {
  return COERCIONS[sourceKind].includes(targetKind)
}

export function findPort(
  nodeType: NodeType,
  direction: 'in' | 'out',
  portId: string,
): PortSpec | undefined {
  const spec = NODE_SPECS[nodeType]
  const list = direction === 'in' ? spec.inputs : spec.outputs
  return list.find((p) => p.id === portId)
}

/** The kind a port carries, or `undefined` when the port does not exist. */
export function portKind(
  nodeType: NodeType,
  direction: 'in' | 'out',
  portId: string,
): PortKind | undefined {
  return findPort(nodeType, direction, portId)?.kind
}

/**
 * Input port ids that older documents still contain.
 *
 * Media nodes used to declare a port per accepted kind — an image had `prompt`
 * and `reference`, a video had `ref` — and those ids are written into `.scv`
 * files. Collapsing them to one port would leave every existing edge pointing at
 * a handle that no longer exists, which renders as a wire attached to nothing.
 * Aliasing keeps old projects loading correctly without keeping the extra ports
 * in the UI.
 */
const LEGACY_INPUT_ALIASES: Partial<Record<NodeType, Record<string, string>>> = {
  image: { prompt: 'reference' },
  video: { ref: 'reference' },
  // The audio node's line used to have its own `prompt` port before the two
  // inputs were collapsed into one.
  audio: { prompt: 'reference' },
}

/**
 * Resolves a handle id coming from the UI to a concrete port id.
 *
 * React Flow supplies the generic strings `'in'` and `'out'` when a connection
 * is made without an explicit handle, and `undefined` when a node has exactly
 * one port. Both cases mean "the node's primary port", so they resolve to the
 * first declared port rather than failing.
 */
export function resolvePortId(
  nodeType: NodeType,
  direction: 'in' | 'out',
  requested?: string | null,
): string | undefined {
  const spec = NODE_SPECS[nodeType]
  const list = direction === 'in' ? spec.inputs : spec.outputs
  const fallback = list[0]?.id

  if (list.length === 0) return undefined
  if (!requested) return fallback

  const exact = list.find((p) => p.id === requested)
  if (exact) return exact.id

  // Generic defaults emitted by React Flow.
  if (requested === 'in' || requested === 'out') return fallback

  if (direction === 'in') {
    const alias = LEGACY_INPUT_ALIASES[nodeType]?.[requested]
    if (alias && list.some((p) => p.id === alias)) return alias
  }

  return undefined
}
