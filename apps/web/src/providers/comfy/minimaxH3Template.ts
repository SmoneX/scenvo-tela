/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Built-in MiniMax H3 workflow for the optional ComfyUI backend.
 *
 * Uses the same model chain as the benchmarked backend: Comfy-Org Ref2VA w6a8
 * DiT + LightX2V turbo 4-step LoRA, NVFP4-AWQ Qwen3-VL text encoder, INT8 video
 * VAE and FP32 audio VAE. The graph satisfies the video contract so the runtime
 * can inject prompt, resolution, duration, steps, seed and references.
 */

import template from './templates/minimax-h3-ref2va.template.json'
import type { ApiGraph } from './apiGraph'

export const MINIMAX_H3_TEMPLATE_FILE = 'minimax-h3-ref2va.template.json'

export const MINIMAX_H3_TEMPLATE = template as unknown as ApiGraph
