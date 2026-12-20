/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest'

import { normalizeAudioParams, normalizeImageParams, normalizeParams } from '@scenvo/core'

import { parseApiGraph, type ApiGraph } from './apiGraph'
import { buildH3Prompt } from './h3Workflow'
import { MINIMAX_H3_TEMPLATE } from './minimaxH3Template'
import { buildQwenPrompt } from './qwenWorkflow'
import { buildTtsPrompt } from './ttsWorkflow'
import { validateWorkflow } from './workflowContract'

/**
 * These are interface fixtures, not usable model graphs. They contain only the
 * classes each contract resolves and no real model filenames, so they can live
 * in the repository while real workflows stay private and user-supplied.
 */
function videoGraph(): ApiGraph {
  return {
    '1': {
      class_type: 'MiniMaxH3ReferenceToVideo',
      inputs: { prompt: ['2', 0], width: ['3', 0], length: ['4', 0] },
    },
    '2': { class_type: 'Text', inputs: { text: 'placeholder' } },
    '3': {
      class_type: 'ResolutionSelector',
      inputs: { aspect_ratio: '16:9 (Widescreen)', megapixels: 1 },
    },
    '4': { class_type: 'PrimitiveFloat', inputs: { value: 5 } },
    '5': { class_type: 'RandomNoise', inputs: { noise_seed: 1, sigmas: ['6', 0] } },
    '6': { class_type: 'BasicScheduler', inputs: { steps: 10 } },
    '7': {
      class_type: 'SaveVideo',
      inputs: { images: ['1', 0], video: ['5', 0], filename_prefix: 'Scenvo' },
    },
  }
}

function imageGraph(): ApiGraph {
  return {
    '1': {
      class_type: 'TextEncodeQwenImage21',
      inputs: { prompt: 'placeholder', resolution: 1024 },
    },
    '2': {
      class_type: 'SamplerCustomAdvanced',
      inputs: { noise: ['3', 0], latent_image: ['1', 2] },
    },
    '3': { class_type: 'RandomNoise', inputs: { noise_seed: 1 } },
    '4': { class_type: 'VAEDecode', inputs: { samples: ['2', 0], vae: ['5', 0] } },
    '5': { class_type: 'VAELoader', inputs: { vae_name: 'placeholder.safetensors' } },
    '6': { class_type: 'SaveImage', inputs: { images: ['4', 0], filename_prefix: 'Scenvo' } },
  }
}

function audioGraph(): ApiGraph {
  return {
    '1': { class_type: 'IndexTTS2_5Node', inputs: { text: 'placeholder' } },
    '2': { class_type: 'SaveAudioMP3', inputs: { audio: ['1', 0], filename_prefix: 'Scenvo' } },
  }
}

describe('workflow contracts', () => {
  it('accepts a graph whose required classes and wiring are present', () => {
    expect(validateWorkflow('video', videoGraph())).toBeTruthy()
    expect(validateWorkflow('image', imageGraph())).toBeTruthy()
    expect(validateWorkflow('audio', audioGraph())).toBeTruthy()
  })

  it('names the missing class when a contract cannot be satisfied', () => {
    const graph = videoGraph()
    delete graph['1']
    expect(() => validateWorkflow('video', graph)).toThrow(/MiniMaxH3ReferenceToVideo/)
  })

  it('rejects a UI-format workflow before it reaches a builder', () => {
    expect(() => parseApiGraph({ nodes: [], links: [] })).toThrow(/not an object/)
  })

  it('rejects a video graph whose duration is not sourced from a node', () => {
    const graph = videoGraph()
    graph['1']!.inputs.length = 121
    expect(() => validateWorkflow('video', graph)).toThrow(/duration source/)
  })
})

describe('workflow builders', () => {
  it('patches the values the video node owns and injects references', () => {
    const built = buildH3Prompt(videoGraph(), {
      params: normalizeParams({ aspectRatio: '16:9 (Widescreen)', duration: 3, steps: 4, seed: 42 }),
      prompt: 'A test shot',
      references: [{ name: 'ref.png', kind: 'image' }],
      filenamePrefix: 'Test',
    })

    expect(built.graph['1']!.inputs.prompt).toBe('A test shot')
    expect(built.graph['4']!.inputs.value).toBe(3)
    expect(built.graph['5']!.inputs.noise_seed).toBe(42)
    expect(built.graph['7']!.inputs.filename_prefix).toBe('Test')
    expect(Object.values(built.graph).some((node) => node.class_type === 'LoadImage')).toBe(true)
  })

  it('patches the MiniMax-H3 template built into Scenvo', () => {
    const built = buildH3Prompt(MINIMAX_H3_TEMPLATE, {
      params: normalizeParams({ aspectRatio: '16:9 (Widescreen)', megapixels: 0.4, duration: 3, steps: 4, seed: 42 }),
      prompt: '<Picture 1> walks through snow',
      references: [{ name: 'ref.png', kind: 'image' }],
      filenamePrefix: 'Scenvo',
    })

    expect(validateWorkflow('video', MINIMAX_H3_TEMPLATE)).toBeTruthy()
    expect(built.graph['7']!.inputs.value).toBe(3)
    expect(built.graph['11']!.inputs.noise_seed).toBe(42)
    expect(built.graph['13']!.inputs.steps).toBe(4)
    expect(built.graph['19']!.inputs.filename_prefix).toBe('Scenvo')
    expect(Object.values(built.graph).some((node) => node.class_type === 'PrimitiveStringMultiline')).toBe(false)
    expect(Object.values(built.graph).some((node) => node.class_type === 'LoadImage')).toBe(true)
  })

  it('patches the image prompt and seed without a source picture', () => {
    const built = buildQwenPrompt(imageGraph(), {
      prompt: 'A test picture',
      params: normalizeImageParams({ mode: 'text', seed: 7 }),
      references: [],
    })

    expect(built.graph['1']!.inputs.prompt).toBe('A test picture')
    expect(built.graph['3']!.inputs.noise_seed).toBe(7)
  })

  it('patches the speech node and connects the voice', () => {
    const built = buildTtsPrompt(audioGraph(), {
      text: 'Hello',
      params: normalizeAudioParams({ seed: 9 }),
      voice: { name: 'voice.wav', kind: 'audio' },
    })

    expect(built.graph['1']!.inputs.text).toBe('Hello')
    expect(built.graph['1']!.inputs.seed).toBe(9)
    expect(Object.values(built.graph).some((node) => node.class_type === 'LoadAudio')).toBe(true)
  })
})
