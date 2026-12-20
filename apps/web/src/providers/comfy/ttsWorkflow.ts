/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Builds a ComfyUI prompt for IndexTTS 2.5 voice synthesis.
 *
 * The imported workflow is one node plus an output, so unlike H3 there is no
 * chain to preserve: the graph records the model wiring, and Scenvo fills in
 * text, language, speed, emotion and the voice reference.
 */

import { randomSeed, ttsEmotionVector, type AudioGenerationParams } from '@scenvo/core'

import {
  findOne,
  loadMedia,
  pruneUnreachable,
  type ApiGraph,
  type UploadedMedia,
} from './apiGraph'

export interface TtsBuildOptions {
  text: string
  params: AudioGenerationParams
  /** The voice to clone. IndexTTS cannot synthesise without one. */
  voice: UploadedMedia
  filenamePrefix?: string
}

export interface TtsAnchors {
  tts: string
  output: string
}

export interface BuiltTtsPrompt {
  graph: ApiGraph
  anchors: TtsAnchors
  nodeCount: number
}

export function resolveTtsAnchors(graph: ApiGraph): TtsAnchors {
  const tts = findOne(graph, 'IndexTTS2_5Node')
  if (!tts) throw new Error('The audio workflow has no IndexTTS2_5Node.')

  // `SaveAudio` (FLAC) is the older official saver; accepted so a re-exported
  // workflow that still uses it keeps working.
  const output = findOne(graph, 'SaveAudioMP3') ?? findOne(graph, 'SaveAudio')
  if (!output) throw new Error('The audio workflow has no audio output node.')

  return { tts, output }
}

export function buildTtsPrompt(source: ApiGraph, options: TtsBuildOptions): BuiltTtsPrompt {
  const { text, params, voice } = options
  const graph = structuredClone(source)
  const anchors = resolveTtsAnchors(graph)

  const node = graph[anchors.tts]!
  node.inputs.text = text
  node.inputs.language = params.language
  node.inputs.duration_factor = params.durationFactor
  node.inputs.seed = params.seed ?? randomSeed()

  // `emo_vector` overrides any reference-audio emotion, so writing it is the
  // whole of the emotion feature: eight one-hot numbers and how strongly they
  // apply. `auto` leaves both inputs alone and the model infers from the voice.
  if (params.emotion !== 'auto') {
    node.inputs.emo_vector = ttsEmotionVector(params.emotion)
    node.inputs.emo_alpha = params.emotionStrength
  }

  const built = loadMedia(voice, 'scenvo_tts_voice')
  Object.assign(graph, built.nodes)
  node.inputs.reference_audio = built.source

  if (options.filenamePrefix) {
    graph[anchors.output]!.inputs.filename_prefix = options.filenamePrefix
  }

  const pruned = pruneUnreachable(graph, anchors.output)
  return { graph: pruned, anchors, nodeCount: Object.keys(pruned).length }
}
