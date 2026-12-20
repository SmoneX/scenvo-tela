/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Video generation parameters.
 *
 * Scenvo targets one model — MiniMax H3, run locally in ComfyUI — and the
 * parameter set is deliberately the workflow's own:
 *
 *   aspect ratio  → ResolutionSelector.aspect_ratio   (eight official values)
 *   megapixels    → ResolutionSelector.megapixels     (0.1 – 16)
 *   duration (s)  → PrimitiveFloat → ComfyMathExpression → length in frames
 *   steps         → BasicScheduler.steps
 *   seed          → RandomNoise.noise_seed
 *
 * Nothing here invents a knob the workflow cannot honour. A control that exists
 * in the UI but not in the graph is a lie, and this project is not going to tell
 * it.
 *
 * Values are clamped on every edit and again on save, so a hand-edited project
 * file cannot put a request into a state ComfyUI will reject.
 */

/** The eight aspect ratios ComfyUI's ResolutionSelector offers. */
export type AspectRatio =
  | '1:1 (Square)'
  | '2:3 (Portrait Photo)'
  | '3:2 (Photo)'
  | '3:4 (Portrait Standard)'
  | '4:3 (Standard)'
  | '9:16 (Portrait Widescreen)'
  | '16:9 (Widescreen)'
  | '21:9 (Ultrawide)'

export interface VideoGenerationParams {
  aspectRatio: AspectRatio
  /** Target megapixels, which is how the workflow sets resolution. */
  megapixels: number
  /** Clip length in whole seconds. */
  duration: number
  /** Sampler steps for BasicScheduler. */
  steps: number
  /** `null` means "let ComfyUI randomise", which is its own control mode. */
  seed: number | null
}

export interface ResolutionPreset {
  megapixels: number
  /** Short edge it produces at 16:9, used as the familiar name for the tier. */
  label: string
}

/**
 * Resolution tiers, named by the short edge they produce at 16:9.
 *
 * The numbers are round megapixel values because that is the real control; the
 * label is a convenience so a user can think in "768p" without having to know
 * that 1.0 MP happens to land on 1344×768.
 */
export const RESOLUTION_PRESETS: readonly ResolutionPreset[] = [
  { megapixels: 0.4, label: '480p' },
  { megapixels: 1.0, label: '768p' },
  { megapixels: 2.0, label: '1080p' },
  // 3.5 MP is the value that lands exactly on 2560×1440 at 16:9; 4 MP overshoots
  // to 2720×1536, which is not a 2K frame.
  { megapixels: 3.5, label: '2K' },
]

export const MEGAPIXEL_RANGE = { min: 0.1, max: 16 }

export const MIN_DURATION = 1
export const MAX_DURATION = 30

/**
 * Duration presets, in seconds.
 *
 * H3 documents 4–15s. The local build renders past that, with drift, so the
 * longer entries exist and are flagged rather than hidden — the panel warns, and
 * the user decides.
 */
export const DURATION_PRESETS: readonly number[] = [3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30]

/** Beyond this the vendor's documentation no longer applies. */
export const OFFICIAL_MAX_DURATION = 15

/** MiniMax-H3 turbo LoRA runs at 4 steps; tela owns its own step schedule. */
export const STEPS_DEFAULT = 4
export const STEP_RANGE = { min: 1, max: 60 }

export const FRAME_RATE = 24

/** Parses `16:9 (Widescreen)` into `[16, 9]`. */
export function ratioParts(ratio: AspectRatio): [number, number] {
  const match = /^(\d+):(\d+)/.exec(ratio)
  if (!match) return [16, 9]
  return [Number(match[1]), Number(match[2])]
}

/** Aspect ratios whose width is greater than their height. */
export function isLandscape(ratio: AspectRatio): boolean {
  const [width, height] = ratioParts(ratio)
  return width >= height
}

/** Drops the parenthetical, for a compact chip. */
export function ratioLabel(ratio: AspectRatio): string {
  return ratio.split(' ')[0] ?? ratio
}

/** Human-readable name of the parenthetical, e.g. `Widescreen`. */
export function ratioName(ratio: AspectRatio): string {
  const match = /\(([^)]+)\)/.exec(ratio)
  return match?.[1] ?? ''
}

export const LANDSCAPE_RATIOS: readonly AspectRatio[] = [
  '21:9 (Ultrawide)',
  '16:9 (Widescreen)',
  '3:2 (Photo)',
  '4:3 (Standard)',
]

export const PORTRAIT_RATIOS: readonly AspectRatio[] = [
  '9:16 (Portrait Widescreen)',
  '2:3 (Portrait Photo)',
  '3:4 (Portrait Standard)',
  '1:1 (Square)',
]

export const ALL_RATIOS: readonly AspectRatio[] = [...LANDSCAPE_RATIOS, ...PORTRAIT_RATIOS]

export const DEFAULT_VIDEO_PARAMS: VideoGenerationParams = {
  aspectRatio: '16:9 (Widescreen)',
  megapixels: 1.0,
  duration: 5,
  steps: STEPS_DEFAULT,
  seed: null,
}

/**
 * Rounds half to even, the way Python's `round` does.
 *
 * JavaScript's `Math.round` rounds half away from zero, which differs on exact
 * halves. ComfyUI's ResolutionSelector is Python, so the difference would show up
 * as an off-by-one-multiple size in the preview — the sort of discrepancy that
 * makes a user distrust every other number on screen.
 */
function roundHalfEven(value: number): number {
  const floor = Math.floor(value)
  const diff = value - floor
  if (diff > 0.5) return floor + 1
  if (diff < 0.5) return floor
  return floor % 2 === 0 ? floor : floor + 1
}

/** Multiple the H3 workflow's ResolutionSelector is set to. */
export const RESOLUTION_MULTIPLE = 32

/**
 * Pixel size a set of parameters produces.
 *
 * A faithful port of `comfy_extras/nodes_resolution.py`:
 *
 *   total  = megapixels * 1024 * 1024          ← binary megabytes, not 10^6
 *   scale  = sqrt(total / (ratio_w * ratio_h))
 *   width  = round(ratio_w * scale / multiple) * multiple
 *   height = round(ratio_h * scale / multiple) * multiple
 *
 * Getting this exactly right matters: 1.0 MP at 16:9 is 1376×768, not 1344×768,
 * and 3.5 MP is what lands on a true 2560×1440. The node prints this number, so
 * it has to be the number the render will produce.
 */
export function resolveOutputSize(
  ratio: AspectRatio,
  megapixels: number,
  multiple = RESOLUTION_MULTIPLE,
): { width: number; height: number } {
  const [ratioW, ratioH] = ratioParts(ratio)
  const totalPixels = Math.max(MEGAPIXEL_RANGE.min, megapixels) * 1024 * 1024
  const scale = Math.sqrt(totalPixels / (ratioW * ratioH))
  const align = (value: number) => Math.max(multiple, roundHalfEven(value / multiple) * multiple)

  return {
    width: align(ratioW * scale),
    height: align(ratioH * scale),
  }
}

/**
 * Frames a clip of `duration` seconds becomes.
 *
 * The workflow derives `length` from seconds with
 * `max(5, round(a * 24)) + (5 - (max(5, round(a * 24)) % 17)) % 17`, because the
 * model's temporal stride is 17 frames. Reproduced here so the UI can report the
 * exact frame count without asking the server.
 */
export function durationToFrames(duration: number, fps = FRAME_RATE): number {
  const raw = Math.max(5, Math.round(duration * fps))
  // JavaScript's `%` keeps the dividend's sign, Python's does not; add one
  // stride so the offset matches the workflow expression.
  return raw + ((5 - (raw % 17) + 17) % 17)
}

/** True when the duration is past what the vendor documents. */
export function isExtendedDuration(duration: number): boolean {
  return duration > OFFICIAL_MAX_DURATION
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/**
 * Clamps parameters into what the workflow accepts.
 *
 * Runs on every change and on load. A duration outside 1–30, a step count of
 * zero, or a negative megapixel count would all be rejected by ComfyUI far from
 * the control that produced them; catching it here keeps the failure local.
 */
export function normalizeParams(
  params: Partial<VideoGenerationParams> | undefined,
): VideoGenerationParams {
  const input = params ?? {}

  const aspectRatio = ALL_RATIOS.includes(input.aspectRatio as AspectRatio)
    ? (input.aspectRatio as AspectRatio)
    : DEFAULT_VIDEO_PARAMS.aspectRatio

  const megapixels =
    typeof input.megapixels === 'number' && Number.isFinite(input.megapixels)
      ? Math.round(clamp(input.megapixels, MEGAPIXEL_RANGE.min, MEGAPIXEL_RANGE.max) * 10) / 10
      : DEFAULT_VIDEO_PARAMS.megapixels

  const duration =
    typeof input.duration === 'number' && Number.isFinite(input.duration)
      ? clamp(Math.round(input.duration), MIN_DURATION, MAX_DURATION)
      : DEFAULT_VIDEO_PARAMS.duration

  const steps =
    typeof input.steps === 'number' && Number.isFinite(input.steps)
      ? clamp(Math.round(input.steps), STEP_RANGE.min, STEP_RANGE.max)
      : STEPS_DEFAULT

  const seed =
    input.seed === null || input.seed === undefined
      ? null
      : clamp(Math.round(input.seed), 0, 0x7fffffff)

  return { aspectRatio, megapixels, duration, steps, seed }
}

/** One-line summary for the node footer. */
export function describeParams(params: VideoGenerationParams): string {
  const { width, height } = resolveOutputSize(params.aspectRatio, params.megapixels)
  return `${ratioLabel(params.aspectRatio)} · ${width}×${height} · ${params.duration}s`
}

/** A seed ComfyUI will accept as an explicit value. */
export function randomSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff)
}
