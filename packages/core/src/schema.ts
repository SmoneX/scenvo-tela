/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Runtime validation of `.scv` documents.
 *
 * Imported files are untrusted input. Everything is validated with zod before
 * it reaches application state, and unknown keys are stripped rather than
 * rejected so that documents written by a newer build still open in an older
 * one, minus the fields it does not understand.
 */

import { z } from 'zod'

import { DOCUMENT_VERSION } from './types.js'

const pointSchema = z.object({ x: z.number(), y: z.number() })

const sizeSchema = z.object({
  width: z.number().finite().min(1),
  height: z.number().finite().min(1),
})

const shotSchema = z.object({
  id: z.string().min(1),
  number: z.string(),
  scene: z.string(),
  description: z.string(),
  shotSize: z.string(),
  cameraMove: z.string(),
  dialogue: z.string(),
  duration: z.number().finite().min(0),
  keyframeNodeId: z.string().optional(),
})

const mediaFields = {
  assetId: z.string().optional(),
  previewUrl: z.string().optional(),
  fileName: z.string().optional(),
  mime: z.string().optional(),
  width: z.number().finite().optional(),
  height: z.number().finite().optional(),
  duration: z.number().finite().optional(),
  waveform: z.array(z.number()).optional(),
}

const noteField = { note: z.string().optional() }

/**
 * Job and per-workflow parameter schemas.
 *
 * Declared before the node data schemas because `imageDataSchema` and its
 * siblings reference them, and these are `const` bindings rather than hoisted
 * function declarations.
 */
const generationJobSchema = z.object({
  status: z.enum(['queued', 'running', 'done', 'failed']),
  requestedAt: z.number().finite(),
  promptId: z.string().optional(),
  progress: z.number().finite().min(0).max(1).optional(),
  currentNode: z.string().optional(),
  message: z.string().optional(),
})

const ASPECT_RATIOS = [
  '1:1 (Square)',
  '2:3 (Portrait Photo)',
  '3:2 (Photo)',
  '3:4 (Portrait Standard)',
  '4:3 (Standard)',
  '9:16 (Portrait Widescreen)',
  '16:9 (Widescreen)',
  '21:9 (Ultrawide)',
] as const

const imageParamsSchema = z.object({
  mode: z.enum(['text', 'edit', 'outpaint', 'remove', 'inpaint']).optional(),
  // `auto` keeps the square latent; the other modes ignore this field.
  aspect: z.enum(['auto', ...ASPECT_RATIOS] as const).optional(),
  // 0 is TextEncodeQwenImage21's "keep the source size" sentinel.
  resolution: z.number().int().min(0).max(4096).optional(),
  seed: z.number().int().nonnegative().nullable().optional(),
  pad: z
    .object({
      left: z.number().finite().min(0).max(200),
      top: z.number().finite().min(0).max(200),
      right: z.number().finite().min(0).max(200),
      bottom: z.number().finite().min(0).max(200),
    })
    .optional(),
})

const audioParamsSchema = z.object({
  language: z.enum(['zh', 'en', 'ja', 'es', 'ar']).optional(),
  durationFactor: z.number().finite().positive().optional(),
  emotion: z
    .enum([
      'auto',
      'happy',
      'angry',
      'sad',
      'afraid',
      'disgusted',
      'melancholic',
      'surprised',
      'calm',
    ])
    .optional(),
  emotionStrength: z.number().finite().min(0).max(1).optional(),
  seed: z.number().int().nonnegative().nullable().optional(),
})


const textDataSchema = z.object({ text: z.string(), ...noteField })

const imageDataSchema = z.object({
  ...mediaFields,
  ...noteField,
  prompt: z.string().optional(),
  alt: z.string().optional(),
  fit: z.enum(['contain', 'cover']).optional(),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
  flipX: z.boolean().optional(),
  flipY: z.boolean().optional(),
  // Normalised 0..1 relative to the source image. Values are clamped on load so
  // a corrupt crop cannot invert the picture.
  crop: z
    .object({
      x: z.number().finite().min(0).max(1),
      y: z.number().finite().min(0).max(1),
      width: z.number().finite().positive().max(1),
      height: z.number().finite().positive().max(1),
    })
    .optional(),
  params: imageParamsSchema.optional(),
  maskAssetId: z.string().optional(),
  maskPreviewUrl: z.string().optional(),
  job: generationJobSchema.optional(),
})

/**
 * Generation parameters.
 *
 * Every field is optional so a partially-written or older document still loads;
 * `normalizeParams` fills the gaps and clamps anything the workflow cannot do.
 * The enum is duplicated from `generation.ts` because zod needs a literal tuple
 * for inference.
 */
const generationParamsSchema = z.object({
  aspectRatio: z.enum(ASPECT_RATIOS).optional(),
  megapixels: z.number().finite().positive().optional(),
  duration: z.number().finite().positive().optional(),
  steps: z.number().int().positive().optional(),
  seed: z.number().int().nonnegative().nullable().optional(),
})

const videoDataSchema = z.object({
  ...mediaFields,
  ...noteField,
  prompt: z.string().optional(),
  muted: z.boolean().optional(),
  loop: z.boolean().optional(),
  params: generationParamsSchema.optional(),
  renderMs: z.number().finite().nonnegative().optional(),
  job: generationJobSchema.optional(),
})

const audioDataSchema = z.object({
  ...mediaFields,
  ...noteField,
  prompt: z.string().optional(),
  volume: z.number().finite().min(0).max(1).optional(),
  params: audioParamsSchema.optional(),
  job: generationJobSchema.optional(),
})

const scriptDataSchema = z.object({
  ...noteField,
  synopsis: z.string(),
  shots: z.array(shotSchema),
})

const groupDataSchema = z.object({
  ...noteField,
  label: z.string(),
  color: z.string().optional(),
})

const nodeBase = {
  id: z.string().min(1),
  position: pointSchema,
  size: sizeSchema,
  zIndex: z.number().optional(),
  collapsed: z.boolean().optional(),
  locked: z.boolean().optional(),
  title: z.string().optional(),
}

const nodeSchema = z.discriminatedUnion('type', [
  z.object({ ...nodeBase, type: z.literal('text'), data: textDataSchema }),
  z.object({ ...nodeBase, type: z.literal('image'), data: imageDataSchema }),
  z.object({ ...nodeBase, type: z.literal('video'), data: videoDataSchema }),
  z.object({ ...nodeBase, type: z.literal('audio'), data: audioDataSchema }),
  z.object({ ...nodeBase, type: z.literal('script'), data: scriptDataSchema }),
  z.object({ ...nodeBase, type: z.literal('group'), data: groupDataSchema }),
])

const edgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: z.string().optional(),
  targetHandle: z.string().optional(),
  kind: z.enum(['text', 'image', 'video', 'audio', 'any']).optional(),
})

export const documentSchema = z.object({
  format: z.literal('scenvo'),
  version: z.number().int().min(1).max(DOCUMENT_VERSION),
  meta: z.object({
    id: z.string().min(1),
    name: z.string(),
    description: z.string().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  viewport: z.object({
    x: z.number(),
    y: z.number(),
    zoom: z.number().min(0.05).max(8),
  }),
  nodes: z.array(nodeSchema),
  edges: z.array(edgeSchema),
})

export type ParsedDocument = z.infer<typeof documentSchema>
