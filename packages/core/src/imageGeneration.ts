/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Image parameters for the Qwen 2.1 turbo-9 workflow.
 *
 * One node carries five jobs — text-to-image, a plain edit, outpainting, object
 * removal and a masked repaint — because they share the same model, sampler and
 * step count and differ only in the image handed to the encoder and the prompt.
 * `mode` picks that branch; the rest of the parameters mean the same thing in
 * every branch.
 *
 * Text-to-image is the one branch with no reference: the prompt alone drives the
 * encoder's empty latent, which the workflow already wires into the sampler.
 *
 * `resolution` is the square-equivalent pixel budget the reference is scaled to.
 * Zero keeps the source size, which is what an edit that must not resample
 * anything wants; text-to-image has no source, so zero means the default square.
 *
 * The two text-to-image budgets are the model's own: Qwen-Image-2.1 publishes
 * 2048×2048, 2400×1792, 1792×2400, 2528×1696, 1696×2528, 2752×1536 and
 * 1536×2752 for 2K, and the same ratios at one megapixel (1024×1024, 1152×864,
 * …) are its draft tier. A ratio shows that exact frame rather than a generic
 * square budget redistributed onto it.
 *
 * `aspect` only applies to text-to-image: that is the one branch with no picture
 * to take a frame from, so it is the one branch where the frame is a choice.
 * `auto` leaves the encoder's square latent alone; a ratio stretches the empty
 * latent onto that frame before sampling. Every other mode keeps the first
 * reference's shape — resizing their latent would shift the edit.
 */

import { ratioLabel, type AspectRatio } from './generation.js'

/** Which turbo workflow a run uses. */
export type ImageMode = 'text' | 'edit' | 'outpaint' | 'remove' | 'inpaint'

export const IMAGE_MODES: readonly ImageMode[] = ['text', 'edit', 'outpaint', 'remove', 'inpaint']

/**
 * Frame asked of a text-to-image run.
 *
 * `auto` keeps the encoder's square latent; the rest reuse the eight ratios the
 * video workflow already names, in the order the library lists them.
 */
export type ImageAspect = 'auto' | AspectRatio

export const IMAGE_ASPECTS: readonly ImageAspect[] = [
  'auto',
  '1:1 (Square)',
  '3:4 (Portrait Standard)',
  '16:9 (Widescreen)',
  '4:3 (Standard)',
  '9:16 (Portrait Widescreen)',
  '2:3 (Portrait Photo)',
  '3:2 (Photo)',
  '21:9 (Ultrawide)',
]

export interface ImagePad {
  /** Expansion on each side, as a percentage of the source width/height. */
  left: number
  top: number
  right: number
  bottom: number
}

export interface ImageEditParams {
  /** Which of the five turbo workflows to run. */
  mode: ImageMode
  /** Frame for text-to-image; the other modes follow their source. */
  aspect: ImageAspect
  /** Square-equivalent target in pixels, or 0 to keep the source size. */
  resolution: number
  /** `null` means "pick a fresh seed for every run". */
  seed: number | null
  /** Outpaint border, ignored by the other modes. */
  pad: ImagePad
}

export interface ImageResolutionPreset {
  /** Square-equivalent pixel budget. */
  value: number
  label: string
}

/**
 * The model's two budgets, named the way its own cards name them.
 *
 * Qwen-Image-2.1 trains at 2048 square (4 MP) and its ComfyUI template defaults
 * the encoder to 1024 square (1 MP). Both frame tables below come from the
 * model README, so no tier here is an invented intermediate size.
 */
export const IMAGE_RESOLUTION_PRESETS: readonly ImageResolutionPreset[] = [
  { value: 1024, label: '1K' },
  { value: 2048, label: '2K' },
]

/** The encoder's default one-megapixel budget. */
export const IMAGE_DRAFT_RESOLUTION = 1024

/** Qwen-Image-2.1's native 2K budget, four megapixels. */
export const IMAGE_NATIVE_RESOLUTION = 2048

/** The sentinel `resolution` value that keeps the source size. */
export const IMAGE_SOURCE_RESOLUTION = 0

/** TextEncodeQwenImage21 aligns every reference size to this multiple. */
export const IMAGE_RESOLUTION_MULTIPLE = 32

export const IMAGE_RESOLUTION_RANGE = { min: 256, max: 2048 }

/** ComfyUI's RandomNoise accepts wider values; this is the canvas' safe range. */
export const IMAGE_SEED_MAX = 0x7fffffff

/** Outpaint borders are clamped to this percentage of the source dimension. */
export const IMAGE_PAD_RANGE = { min: 0, max: 200 }

/**
 * One outpaint border in pixels, on the 8px grid `ImagePadForOutpaint` expects.
 *
 * Shared with the node panel's size hint so the number it shows is the number
 * the workflow actually pads.
 */
export function outpaintPadPixels(size: number, percent: number): number {
  if (percent <= 0) return 0
  return Math.max(8, Math.round((size * percent) / 100 / 8) * 8)
}

/** Padded canvas for an outpaint run, from the source size and border percents. */
export function outpaintSize(
  source: { width: number; height: number },
  pad: ImagePad,
): { width: number; height: number } {
  const growW = (percent: number) => outpaintPadPixels(source.width, percent)
  const growH = (percent: number) => outpaintPadPixels(source.height, percent)
  return {
    width: source.width + growW(pad.left) + growW(pad.right),
    height: source.height + growH(pad.top) + growH(pad.bottom),
  }
}

/**
 * Size `TextEncodeQwenImage21` settles on for a picture.
 *
 * The encoder resizes every reference to about `resolution` squared pixels and
 * rounds each side to `IMAGE_RESOLUTION_MULTIPLE`; zero keeps the native size on
 * the same grid. Masked workflows VAE-encode a latent at exactly this size, so
 * they share the formula instead of guessing and drifting from the reference.
 */
export function qwenWorkingSize(
  source: { width: number; height: number },
  resolution: number,
): { width: number; height: number } {
  const width = Math.max(1, Math.round(source.width))
  const height = Math.max(1, Math.round(source.height))
  const align = (value: number) =>
    Math.max(
      IMAGE_RESOLUTION_MULTIPLE,
      Math.round(value / IMAGE_RESOLUTION_MULTIPLE) * IMAGE_RESOLUTION_MULTIPLE,
    )

  if (resolution <= IMAGE_SOURCE_RESOLUTION) {
    return { width: align(width), height: align(height) }
  }

  const ratio = width / height
  return {
    width: align(Math.sqrt(resolution * resolution * ratio)),
    height: align(Math.sqrt((resolution * resolution) / ratio)),
  }
}

/**
 * Qwen-Image-2.1's recommended 2K frames, from the model README.
 *
 * 21:9 is not in that seven-ratio table; it is the same 4 MP budget on the
 * 32px grid, kept because the library has offered that ratio since the video
 * node shipped.
 */
export const IMAGE_NATIVE_FRAMES: Record<AspectRatio, { width: number; height: number }> = {
  '1:1 (Square)': { width: 2048, height: 2048 },
  '4:3 (Standard)': { width: 2400, height: 1792 },
  '3:4 (Portrait Standard)': { width: 1792, height: 2400 },
  '3:2 (Photo)': { width: 2528, height: 1696 },
  '2:3 (Portrait Photo)': { width: 1696, height: 2528 },
  '16:9 (Widescreen)': { width: 2752, height: 1536 },
  '9:16 (Portrait Widescreen)': { width: 1536, height: 2752 },
  '21:9 (Ultrawide)': { width: 3136, height: 1344 },
}

/** The same ratios at the model's one-megapixel draft tier. */
export const IMAGE_DRAFT_FRAMES: Record<AspectRatio, { width: number; height: number }> = {
  '1:1 (Square)': { width: 1024, height: 1024 },
  '4:3 (Standard)': { width: 1152, height: 864 },
  '3:4 (Portrait Standard)': { width: 864, height: 1152 },
  '3:2 (Photo)': { width: 1248, height: 832 },
  '2:3 (Portrait Photo)': { width: 832, height: 1248 },
  '16:9 (Widescreen)': { width: 1536, height: 864 },
  '9:16 (Portrait Widescreen)': { width: 864, height: 1536 },
  '21:9 (Ultrawide)': { width: 1568, height: 672 },
}

/** Pixel frame a text-to-image run asks for, or null to keep the square latent. */
export function textImageSize(
  resolution: number,
  aspect: ImageAspect,
): { width: number; height: number } | null {
  if (aspect === 'auto' || resolution <= IMAGE_SOURCE_RESOLUTION) return null

  // A hand-edited budget between the tiers scales the nearer table instead of
  // inventing a frame the model never recommends.
  const native = resolution >= (IMAGE_DRAFT_RESOLUTION + IMAGE_NATIVE_RESOLUTION) / 2
  const base = native ? IMAGE_NATIVE_FRAMES[aspect] : IMAGE_DRAFT_FRAMES[aspect]
  const baseResolution = native ? IMAGE_NATIVE_RESOLUTION : IMAGE_DRAFT_RESOLUTION
  const scale = resolution / baseResolution
  const align = (value: number) =>
    Math.max(
      IMAGE_RESOLUTION_MULTIPLE,
      Math.round(value / IMAGE_RESOLUTION_MULTIPLE) * IMAGE_RESOLUTION_MULTIPLE,
    )

  return { width: align(base.width * scale), height: align(base.height * scale) }
}

/**
 * Rewrites the prompt's reference tokens into the workflow's `<imageN>` form.
 *
 * The workbench writes `@图片1` like every other node, thumbnail included, and
 * the Qwen workflow's text encoder addresses its image loaders as `<image1>`.
 * The stored prompt keeps the readable token; only the copy handed to ComfyUI
 * is rewritten. Both locales' tokens are accepted, because a project can be
 * edited in either.
 */
export function imageWorkflowPrompt(prompt: string): string {
  return prompt.replace(/@(?:图片|image)\s*(\d+)/gi, '<image$1>')
}

export const DEFAULT_IMAGE_PARAMS: ImageEditParams = {
  mode: 'edit',
  aspect: 'auto',
  resolution: 1024,
  seed: null,
  // Enough room to extend a portrait into a wider frame without a wall of gray.
  pad: { left: 15, top: 15, right: 15, bottom: 15 },
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function normalizePad(pad: Partial<ImagePad> | undefined, fallback: ImagePad): ImagePad {
  const side = (key: keyof ImagePad) => {
    const value = pad?.[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback[key]
    return clamp(Math.round(value), IMAGE_PAD_RANGE.min, IMAGE_PAD_RANGE.max)
  }
  return {
    left: side('left'),
    top: side('top'),
    right: side('right'),
    bottom: side('bottom'),
  }
}

/** Clamps a hand-edited value into what the workflow accepts. */
export function normalizeImageParams(
  params: Partial<ImageEditParams> | undefined,
): ImageEditParams {
  const input = params ?? {}

  let resolution: number
  if (typeof input.resolution === 'number' && Number.isFinite(input.resolution)) {
    resolution =
      input.resolution <= IMAGE_SOURCE_RESOLUTION
        ? IMAGE_SOURCE_RESOLUTION
        : clamp(
            Math.round(input.resolution / IMAGE_RESOLUTION_MULTIPLE) * IMAGE_RESOLUTION_MULTIPLE,
            IMAGE_RESOLUTION_RANGE.min,
            IMAGE_RESOLUTION_RANGE.max,
          )
  } else {
    resolution = DEFAULT_IMAGE_PARAMS.resolution
  }

  const seed =
    input.seed === null || input.seed === undefined
      ? null
      : clamp(Math.round(input.seed), 0, IMAGE_SEED_MAX)

  const mode = IMAGE_MODES.includes(input.mode as ImageMode)
    ? (input.mode as ImageMode)
    : DEFAULT_IMAGE_PARAMS.mode

  const aspect = IMAGE_ASPECTS.includes(input.aspect as ImageAspect)
    ? (input.aspect as ImageAspect)
    : DEFAULT_IMAGE_PARAMS.aspect

  // There is no source to keep in text-to-image, so the "source size" sentinel
  // would ask the encoder for a zero-sized latent.
  if (mode === 'text' && resolution === IMAGE_SOURCE_RESOLUTION) {
    resolution = DEFAULT_IMAGE_PARAMS.resolution
  }

  return {
    mode,
    aspect,
    resolution,
    seed,
    pad: normalizePad(input.pad, DEFAULT_IMAGE_PARAMS.pad),
  }
}

/** One-line summary for the node header. */
export function describeImageParams(params: ImageEditParams): string {
  const size =
    params.resolution === IMAGE_SOURCE_RESOLUTION ? 'source size' : `${params.resolution}px`
  const frame = params.aspect === 'auto' ? '' : ` · ${ratioLabel(params.aspect)}`
  return `${params.mode}${frame} · ${size} · ${params.seed ?? 'random seed'}`
}
