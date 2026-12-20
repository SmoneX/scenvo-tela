/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * The small toolset every workflow builder shares.
 *
 * ComfyUI's API format is a flat map of nodes whose inputs point at other nodes
 * by `[id, outputIndex]`. There is no schema to lean on and no stable node
 * numbering: a user who re-saves their workflow in ComfyUI may renumber
 * everything. So builders find their anchors by `class_type` and treat the
 * exported JSON as the single source of truth for the chains they do not own.
 */

export type ApiNode = {
  class_type: string
  inputs: Record<string, unknown>
}

export type ApiGraph = Record<string, ApiNode>

/** Local import limit, high enough for a large tuned graph and low enough to stop a mistake. */
export const MAX_WORKFLOW_NODES = 5_000

/**
 * Checks that a parsed JSON value has the shape `/prompt` expects.
 *
 * This is the boundary between a file the user picked and the graph builders.
 * It deliberately does not know which classes a workflow needs; that is each
 * builder's `resolveAnchors`, which can explain the missing node by name.
 */
export function parseApiGraph(value: unknown): ApiGraph {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The file is not a ComfyUI API-format workflow.')
  }

  const entries = Object.entries(value)
  if (entries.length === 0) {
    throw new Error('The workflow contains no nodes.')
  }
  if (entries.length > MAX_WORKFLOW_NODES) {
    throw new Error(`The workflow has more than ${MAX_WORKFLOW_NODES} nodes.`)
  }

  for (const [id, entry] of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Node "${id}" is not an object.`)
    }
    const node = entry as Partial<ApiNode>
    if (typeof node.class_type !== 'string' || !node.class_type) {
      throw new Error(`Node "${id}" has no class_type.`)
    }
    if (!node.inputs || typeof node.inputs !== 'object' || Array.isArray(node.inputs)) {
      throw new Error(`Node "${id}" has no inputs object.`)
    }
  }

  return value as ApiGraph
}

/** Shape check used when re-reading saved workflows. */
export function isApiGraph(value: unknown): value is ApiGraph {
  try {
    parseApiGraph(value)
    return true
  } catch {
    return false
  }
}

/** A media file already sitting in ComfyUI's input directory. */
export interface UploadedMedia {
  /** Name as returned by ComfyUI, possibly relative to a subfolder. */
  name: string
  subfolder?: string
  kind: 'image' | 'video' | 'audio'
}

export interface BuiltPrompt {
  graph: ApiGraph
  nodeCount: number
}

export function findOne(graph: ApiGraph, classType: string): string | null {
  for (const [id, node] of Object.entries(graph)) {
    if (node.class_type === classType) return id
  }
  return null
}

/** Follows an input link to the node that feeds it. */
export function upstream(graph: ApiGraph, nodeId: string, input: string): string | null {
  const link = graph[nodeId]?.inputs?.[input]
  return Array.isArray(link) && typeof link[0] === 'string' ? link[0] : null
}

/**
 * Removes every node not reachable from the output.
 *
 * A dropped reference leaves its loader behind, and ComfyUI validates every node
 * it is given — a LoadImage pointing at a file that is no longer uploaded fails
 * the whole run, even though nothing reads it.
 */
export function pruneUnreachable(graph: ApiGraph, keepFrom: string): ApiGraph {
  const keep = new Set<string>()
  const stack = [keepFrom]

  while (stack.length > 0) {
    const id = stack.pop() as string
    if (keep.has(id)) continue
    keep.add(id)
    const node = graph[id]
    if (!node) continue
    for (const value of Object.values(node.inputs ?? {})) {
      if (Array.isArray(value) && typeof value[0] === 'string') stack.push(value[0])
    }
  }

  const pruned: ApiGraph = {}
  for (const [id, node] of Object.entries(graph)) {
    if (keep.has(id)) pruned[id] = node
  }
  return pruned
}

/**
 * Nodes that put one uploaded file into the graph, and the output to wire from.
 *
 * Only nodes shipped with ComfyUI are used. The video path is two nodes because
 * the conditioning slot wants an IMAGE batch, not a container: `LoadVideo` opens
 * the file and `GetVideoComponents` decodes it into frames. Its first output is
 * exactly that batch; the audio track is deliberately left unconnected, because
 * a video's own soundtrack feeds a *separate* reference slot the model has to be
 * told to use.
 */
export function loadMedia(
  media: UploadedMedia,
  id: string,
): { nodes: ApiGraph; source: [string, number] } {
  const path = media.subfolder ? `${media.subfolder}/${media.name}` : media.name

  if (media.kind === 'image') {
    return { nodes: { [id]: { class_type: 'LoadImage', inputs: { image: path } } }, source: [id, 0] }
  }

  if (media.kind === 'video') {
    const loader = `${id}_file`
    return {
      nodes: {
        [loader]: { class_type: 'LoadVideo', inputs: { file: path } },
        [id]: { class_type: 'GetVideoComponents', inputs: { video: [loader, 0] } },
      },
      source: [id, 0],
    }
  }

  return { nodes: { [id]: { class_type: 'LoadAudio', inputs: { audio: path } } }, source: [id, 0] }
}
