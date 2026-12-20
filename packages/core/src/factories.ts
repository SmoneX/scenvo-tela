/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Node and edge factories. All default values live here so a new node looks the
 * same whether it was created by the UI, a template, or an agent.
 */

import { nanoid } from 'nanoid'

import { DEFAULT_AUDIO_PARAMS } from './audioGeneration.js'
import { DEFAULT_VIDEO_PARAMS } from './generation.js'
import { DEFAULT_IMAGE_PARAMS } from './imageGeneration.js'
import { NODE_SPECS } from './ports.js'
import type {
  AudioNodeData,
  GroupNodeData,
  ImageNodeData,
  NodeData,
  NodeType,
  Point,
  ScenvoEdge,
  ScenvoNode,
  ScriptNodeData,
  Shot,
  TextNodeData,
  VideoNodeData,
} from './types.js'

/** Short, URL-safe id. Collisions are not a practical concern at this scale. */
export function newId(prefix = 'n'): string {
  return `${prefix}_${nanoid(10)}`
}

const DEFAULT_SIZE: Record<NodeType, { width: number; height: number }> = {
  text: NODE_SPECS.text.size,
  image: NODE_SPECS.image.size,
  video: NODE_SPECS.video.size,
  audio: NODE_SPECS.audio.size,
  script: NODE_SPECS.script.size,
  group: NODE_SPECS.group.size,
}

function defaultData(type: NodeType): NodeData {
  switch (type) {
    case 'text':
      return { text: '' } satisfies TextNodeData
    case 'image':
      return {
        fit: 'contain',
        alt: '',
        params: { ...DEFAULT_IMAGE_PARAMS },
      } satisfies ImageNodeData
    case 'video':
      return {
        muted: true,
        loop: true,
        // Copied, not shared: node data is mutated in place by the reducer.
        params: { ...DEFAULT_VIDEO_PARAMS },
      } satisfies VideoNodeData
    case 'audio':
      return { volume: 1, params: { ...DEFAULT_AUDIO_PARAMS } } satisfies AudioNodeData
    case 'script':
      return { synopsis: '', shots: [] } satisfies ScriptNodeData
    case 'group':
      return { label: 'Group' } satisfies GroupNodeData
  }
}

export function createEmptyShot(index = 1): Shot {
  return {
    id: newId('shot'),
    number: String(index).padStart(2, '0'),
    scene: '',
    description: '',
    shotSize: 'Medium',
    cameraMove: '',
    dialogue: '',
    duration: 3,
  }
}

export interface CreateNodeOptions {
  position?: Point
  title?: string
  data?: Partial<NodeData>
  size?: { width: number; height: number }
}

export function createNode<T extends NodeType>(
  type: T,
  options: CreateNodeOptions = {},
): ScenvoNode<T> {
  const size = options.size ?? DEFAULT_SIZE[type]
  const base = defaultData(type)

  return {
    id: newId(type === 'group' ? 'grp' : type),
    type,
    position: options.position ?? { x: 0, y: 0 },
    size: { width: size.width, height: size.height },
    title: options.title,
    data: { ...base, ...(options.data ?? {}) } as ScenvoNode<T>['data'],
  } as ScenvoNode<T>
}

export function createEdge(
  source: string,
  target: string,
  sourceHandle = 'out',
  targetHandle = 'in',
): ScenvoEdge {
  return {
    id: newId('e'),
    source,
    target,
    sourceHandle,
    targetHandle,
  }
}

/**
 * Produces a copy of a node with a fresh id. `offset` nudges the duplicate so it
 * does not land exactly on top of the original.
 */
export function cloneNode(node: ScenvoNode, offset = 32): ScenvoNode {
  return {
    ...structuredClone(node),
    id: newId(node.type === 'group' ? 'grp' : node.type),
    position: { x: node.position.x + offset, y: node.position.y + offset },
    // Drop stale preview URLs; they are re-derived from the asset store.
    data: dropPreviewUrls(structuredClone(node.data)),
  } as ScenvoNode
}

/**
 * Preview URLs are object URLs scoped to a page session. Persisting or copying
 * them produces dead links, so they are stripped on every clone or save.
 */
export function dropPreviewUrls<T extends NodeData>(data: T): T {
  return { ...data, previewUrl: undefined } as T
}

export function isTextData(data: NodeData): data is TextNodeData {
  return 'text' in data
}

export function isScriptData(data: NodeData): data is ScriptNodeData {
  return 'shots' in data
}

export function isMediaData(
  data: NodeData,
): data is ImageNodeData | VideoNodeData | AudioNodeData {
  return 'assetId' in data || 'previewUrl' in data || 'mime' in data
}
