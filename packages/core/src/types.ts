/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Scenvo document model.
 *
 * A Scenvo project is a directed graph of typed nodes. The graph is stored as
 * plain JSON (`.scv`) so that it can live in version control, be diffed, and be
 * inspected without Scenvo itself.
 */

import type { AudioGenerationParams } from './audioGeneration.js'
import type { VideoGenerationParams } from './generation.js'
import type { ImageEditParams } from './imageGeneration.js'

/** The kind of value that can travel along an edge. */
export type PortKind = 'text' | 'image' | 'video' | 'audio' | 'any'

/** Node discriminators. Kept as a closed union so exhaustiveness is checked. */
export type NodeType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'script'
  | 'group'

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Viewport {
  x: number
  y: number
  zoom: number
}

/** One shot inside a script node. Mirrors the columns a director expects. */
export interface Shot {
  id: string
  /** Shot number as displayed, e.g. "1-03". Free-form on purpose. */
  number: string
  /** Scene / location for this shot. */
  scene: string
  /** What the camera sees. */
  description: string
  /** Shot size: wide, medium, close-up, and so on. Free-form. */
  shotSize: string
  /** Camera movement, if any. */
  cameraMove: string
  /** Dialogue or voice-over for the shot. */
  dialogue: string
  /** Target duration in seconds. */
  duration: number
  /** Optional reference to an image node used as the shot's keyframe. */
  keyframeNodeId?: string
}

interface NodeDataBase {
  /** Arbitrary user notes attached to the node. */
  note?: string
}

export interface TextNodeData extends NodeDataBase {
  text: string
}

export interface MediaAssetRef {
  /** Id of the asset in the asset store. */
  assetId?: string
  /** Object URL for preview. Never persisted; dropped on save and import. */
  previewUrl?: string
  /** Original file name, for display. */
  fileName?: string
  /** Mime type of the underlying asset. */
  mime?: string
  /** Natural dimensions, when known. */
  width?: number
  height?: number
  /** Duration in seconds, for time-based media. */
  duration?: number
  /** Normalised waveform samples (0..1) for audio preview. */
  waveform?: number[]
}

export interface ImageNodeData extends NodeDataBase, MediaAssetRef {
  /** Prompt used to produce this image, if it was generated. */
  prompt?: string
  /** Alt text for accessibility and search. */
  alt?: string
  /** Whether the image is displayed fitted or cropped. */
  fit?: 'contain' | 'cover'
  /**
   * View-only orientation, in degrees clockwise. Non-destructive: the underlying
   * asset is never rewritten, so rotating back restores the original.
   */
  rotation?: 0 | 90 | 180 | 270
  flipX?: boolean
  flipY?: boolean
  /**
   * Visible region, normalised to the source image (0..1).
   *
   * Non-destructive like `rotation`: cropping only changes what is displayed.
   * Producing a real cropped file is an explicit action that creates a new node.
   */
  crop?: CropRect
  /**
   * Painted mask for the removal and repaint workflows.
   *
   * Stored as a full-size white-on-black picture, so it survives a reload and
   * maps back onto the source without knowing anything about the brush that drew
   * it. `maskPreviewUrl` is an object URL like `previewUrl` and is dropped on
   * save and import.
   */
  maskAssetId?: string
  maskPreviewUrl?: string
  /** Mode, resolution, seed and outpaint border for the Qwen turbo workflows. */
  params?: ImageEditParams
  job?: GenerationJob
}

/** A rectangle in normalised source-image coordinates. */
export interface CropRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * State of a generation request attached to a node.
 *
 * Kept in the document on purpose: reopening a project should show that a clip
 * was requested and never finished, rather than silently presenting an empty
 * node as if nothing had happened.
 */
export type GenerationStatus = 'queued' | 'running' | 'done' | 'failed'

export interface GenerationJob {
  status: GenerationStatus
  /** Epoch milliseconds when the request was queued. */
  requestedAt: number
  /** ComfyUI's prompt id, so the job can be followed or cancelled. */
  promptId?: string
  /** Progress of the current node, 0..1. */
  progress?: number
  /** Node class being executed, e.g. `SamplerCustomAdvanced`. */
  currentNode?: string
  /** Why it failed, or what it is waiting for. Shown verbatim in the node. */
  message?: string
}

export interface VideoNodeData extends NodeDataBase, MediaAssetRef {
  prompt?: string
  muted?: boolean
  loop?: boolean
  /** Aspect ratio, megapixels, duration and steps for the H3 workflow. */
  params?: VideoGenerationParams
  /** Engine-reported render time of the last generated clip, in milliseconds. */
  renderMs?: number
  job?: GenerationJob
}

export interface AudioNodeData extends NodeDataBase, MediaAssetRef {
  prompt?: string
  /** Playback volume 0..1. */
  volume?: number
  /** Language, speed and seed for the IndexTTS workflow. */
  params?: AudioGenerationParams
  job?: GenerationJob
}

export interface ScriptNodeData extends NodeDataBase {
  /** Project logline / synopsis shown above the shot list. */
  synopsis: string
  shots: Shot[]
}

export interface GroupNodeData extends NodeDataBase {
  label: string
  /** Accent colour for the group frame. */
  color?: string
}

export type NodeData =
  | TextNodeData
  | ImageNodeData
  | VideoNodeData
  | AudioNodeData
  | ScriptNodeData
  | GroupNodeData

export interface ScenvoNode<T extends NodeType = NodeType> {
  id: string
  type: T
  position: Point
  size: Size
  /** Paint order within the canvas. Higher renders later. */
  zIndex?: number
  /** Collapsed nodes render as a compact header only. */
  collapsed?: boolean
  /** Locked nodes cannot be moved or resized. */
  locked?: boolean
  /** Optional display title overriding the default for the node type. */
  title?: string
  data: T extends 'text'
    ? TextNodeData
    : T extends 'image'
      ? ImageNodeData
      : T extends 'video'
        ? VideoNodeData
        : T extends 'audio'
          ? AudioNodeData
          : T extends 'script'
            ? ScriptNodeData
            : T extends 'group'
              ? GroupNodeData
              : NodeData
}

export interface ScenvoEdge {
  id: string
  source: string
  target: string
  /** Which output port on the source node. Defaults to 'out'. */
  sourceHandle?: string
  /** Which input port on the target node. Defaults to 'in'. */
  targetHandle?: string
  /** Cached value kind, used to colour the edge without walking the graph. */
  kind?: PortKind
}

export interface ProjectMeta {
  id: string
  name: string
  description?: string
  createdAt: string
  updatedAt: string
}

export interface ScenvoDocument {
  /** File format marker. Anything else is rejected on import. */
  format: 'scenvo'
  /** Document schema version, bumped when a migration is required. */
  version: number
  meta: ProjectMeta
  viewport: Viewport
  nodes: ScenvoNode[]
  edges: ScenvoEdge[]
}

/** Current document schema version written by this build. */
export const DOCUMENT_VERSION = 1
