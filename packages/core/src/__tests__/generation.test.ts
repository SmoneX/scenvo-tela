/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Generation parameters, checked against ComfyUI's own arithmetic.
 *
 * The size and frame-count functions reimplement what the workflow computes —
 * ResolutionSelector's megapixel solve and the ComfyMathExpression 17-frame
 * stride. They are tested against the values that workflow actually produces,
 * because a reimplementation that disagrees with the server is worse than no
 * readout at all.
 */

import { describe, expect, it } from 'vitest'

import {
  ALL_RATIOS,
  DEFAULT_VIDEO_PARAMS,
  DURATION_PRESETS,
  LANDSCAPE_RATIOS,
  MAX_DURATION,
  MIN_DURATION,
  PORTRAIT_RATIOS,
  RESOLUTION_PRESETS,
  STEPS_DEFAULT,
  durationToFrames,
  isExtendedDuration,
  isLandscape,
  normalizeParams,
  randomSeed,
  ratioLabel,
  ratioName,
  ratioParts,
  resolveOutputSize,
} from '../generation.js'
import { createDocument, fromScv, toScv } from '../serialize.js'
import { createNode } from '../factories.js'
import type { ScenvoNode, VideoNodeData } from '../types.js'

describe('ratio helpers', () => {
  it('parses the official labels', () => {
    expect(ratioParts('16:9 (Widescreen)')).toEqual([16, 9])
    expect(ratioParts('9:16 (Portrait Widescreen)')).toEqual([9, 16])
    expect(ratioParts('21:9 (Ultrawide)')).toEqual([21, 9])
  })

  it('falls back to 16:9 on anything malformed', () => {
    expect(ratioParts('garbage' as never)).toEqual([16, 9])
  })

  it('separates the number from its name', () => {
    expect(ratioLabel('16:9 (Widescreen)')).toBe('16:9')
    expect(ratioName('16:9 (Widescreen)')).toBe('Widescreen')
  })

  it('classifies landscape and portrait', () => {
    expect(isLandscape('16:9 (Widescreen)')).toBe(true)
    expect(isLandscape('9:16 (Portrait Widescreen)')).toBe(false)
    expect(isLandscape('1:1 (Square)')).toBe(true)
  })

  it('lists every official ratio exactly once, split into two groups', () => {
    expect(ALL_RATIOS).toHaveLength(8)
    expect(new Set(ALL_RATIOS).size).toBe(8)
    expect(LANDSCAPE_RATIOS.length + PORTRAIT_RATIOS.length).toBe(8)
  })
})

describe('resolveOutputSize', () => {
  it('reproduces ComfyUI node_resolution.py at 1.0 MP / 16:9', () => {
    // Python: total = 1.0 * 1024 * 1024; scale = sqrt(total / 144); then each
    // edge snapped to 32. The binary megabyte is the detail that is easy to miss.
    expect(resolveOutputSize('16:9 (Widescreen)', 1.0)).toEqual({ width: 1376, height: 768 })
  })

  it('lands on a true 2K frame at 3.5 MP', () => {
    expect(resolveOutputSize('16:9 (Widescreen)', 3.5)).toEqual({ width: 2560, height: 1440 })
  })

  it('overshoots 2K at 4.0 MP, which is why the preset is 3.5', () => {
    expect(resolveOutputSize('16:9 (Widescreen)', 4.0)).toEqual({ width: 2720, height: 1536 })
  })

  it('matches the 1920×1088 recorded in the workflow\'s own preview', () => {
    // The workflow's saved preview is 1920×1088, which is exactly 2.0 MP here.
    expect(resolveOutputSize('16:9 (Widescreen)', 2.0)).toEqual({ width: 1920, height: 1088 })
  })

  it('flips for a portrait ratio', () => {
    const { width, height } = resolveOutputSize('9:16 (Portrait Widescreen)', 1.0)
    expect(height).toBeGreaterThan(width)
    expect(width).toBe(768)
    expect(height).toBe(1376)
  })

  it('gives 1024 square at 1.0 MP', () => {
    expect(resolveOutputSize('1:1 (Square)', 1.0)).toEqual({ width: 1024, height: 1024 })
  })

  it('widens for ultrawide', () => {
    expect(resolveOutputSize('21:9 (Ultrawide)', 1.0)).toEqual({ width: 1568, height: 672 })
    expect(1568 / 672).toBeCloseTo(21 / 9, 2)
  })

  it('aligns every combination to the 32px multiple', () => {
    for (const ratio of ALL_RATIOS) {
      for (const preset of RESOLUTION_PRESETS) {
        const { width, height } = resolveOutputSize(ratio, preset.megapixels)
        expect(width % 32).toBe(0)
        expect(height % 32).toBe(0)
      }
    }
  })

  it('honours a different multiple, as the workflow exposes one', () => {
    const { width } = resolveOutputSize('16:9 (Widescreen)', 1.0, 64)
    expect(width % 64).toBe(0)
  })

  it('names its presets by the short edge they produce', () => {
    const byLabel = new Map(RESOLUTION_PRESETS.map((preset) => [preset.label, preset.megapixels]))
    const at768 = resolveOutputSize('16:9 (Widescreen)', byLabel.get('768p') as number)
    expect(at768.height).toBe(768)

    const at2k = resolveOutputSize('16:9 (Widescreen)', byLabel.get('2K') as number)
    expect(at2k).toEqual({ width: 2560, height: 1440 })
  })
})

describe('durationToFrames', () => {
  it('matches the workflow expression for the values it is given', () => {
    // Mirrors Python: max(5, round(a * 24)) + (5 - (max(5, round(a * 24)) % 17)) % 17
    const expected = (seconds: number) => {
      const raw = Math.max(5, Math.round(seconds * 24))
      return raw + ((5 - (raw % 17) + 17) % 17)
    }
    for (let seconds = MIN_DURATION; seconds <= MAX_DURATION; seconds += 1) {
      expect(durationToFrames(seconds)).toBe(expected(seconds))
    }
    expect(durationToFrames(1)).toBe(39)
    expect(durationToFrames(2)).toBe(56)
    expect(durationToFrames(4)).toBe(107)
    expect(durationToFrames(6)).toBe(158)
    expect(durationToFrames(12)).toBe(294)
  })

  it('always lands on the 17-frame stride', () => {
    for (let seconds = MIN_DURATION; seconds <= MAX_DURATION; seconds += 1) {
      expect(durationToFrames(seconds) % 17).toBe(5)
    }
  })

  it('never asks for fewer than five frames', () => {
    expect(durationToFrames(0.1)).toBeGreaterThanOrEqual(5)
  })
})

describe('normalizeParams', () => {
  it('produces a complete object from nothing', () => {
    expect(normalizeParams(undefined)).toEqual(DEFAULT_VIDEO_PARAMS)
  })

  it('keeps a valid set untouched', () => {
    const params = normalizeParams({
      aspectRatio: '9:16 (Portrait Widescreen)',
      megapixels: 2.0,
      duration: 10,
      steps: 20,
      seed: 42,
    })
    expect(params).toMatchObject({
      aspectRatio: '9:16 (Portrait Widescreen)',
      megapixels: 2.0,
      duration: 10,
      steps: 20,
      seed: 42,
    })
  })

  it('rejects a ratio the workflow does not offer', () => {
    const params = normalizeParams({ aspectRatio: '5:4 (Odd)' as never })
    expect(params.aspectRatio).toBe(DEFAULT_VIDEO_PARAMS.aspectRatio)
  })

  it('clamps the duration into the supported range', () => {
    expect(normalizeParams({ duration: 0 }).duration).toBe(MIN_DURATION)
    expect(normalizeParams({ duration: 999 }).duration).toBe(MAX_DURATION)
  })

  it('rounds a fractional duration to whole seconds', () => {
    expect(normalizeParams({ duration: 7.6 }).duration).toBe(8)
  })

  it('clamps megapixels and keeps one decimal', () => {
    expect(normalizeParams({ megapixels: 0 }).megapixels).toBe(0.1)
    expect(normalizeParams({ megapixels: 99 }).megapixels).toBe(16)
    expect(normalizeParams({ megapixels: 1.234 }).megapixels).toBe(1.2)
  })

  it('never allows zero steps, which ComfyUI would reject', () => {
    expect(normalizeParams({ steps: 0 }).steps).toBe(1)
    expect(normalizeParams({ steps: -4 }).steps).toBe(1)
    expect(normalizeParams({ steps: 1000 }).steps).toBe(60)
  })

  it('defaults steps to four', () => {
    expect(normalizeParams({}).steps).toBe(STEPS_DEFAULT)
    expect(STEPS_DEFAULT).toBe(4)
  })

  it('keeps a null seed null, which means randomise', () => {
    expect(normalizeParams({ seed: null }).seed).toBeNull()
  })

  it('clamps the seed into the accepted range', () => {
    expect(normalizeParams({ seed: -1 }).seed).toBe(0)
    expect(normalizeParams({ seed: 1e12 }).seed).toBe(0x7fffffff)
  })
})

describe('duration presets', () => {
  it('covers the values the local build is asked for', () => {
    for (const value of [15, 20, 25, 30]) {
      expect(DURATION_PRESETS).toContain(value)
    }
  })

  it('marks everything past the documented ceiling', () => {
    expect(isExtendedDuration(15)).toBe(false)
    expect(isExtendedDuration(20)).toBe(true)
  })
})

describe('seeds', () => {
  it('stay inside the range ComfyUI accepts', () => {
    for (let index = 0; index < 50; index += 1) {
      const seed = randomSeed()
      expect(seed).toBeGreaterThanOrEqual(0)
      expect(seed).toBeLessThanOrEqual(0x7fffffff)
    }
  })
})

describe('parameters in a document', () => {
  function docWithVideo() {
    const doc = createDocument('params')
    const node = createNode('video', { position: { x: 0, y: 0 } })
    doc.nodes = [node]
    return { doc, node }
  }

  it('creates video nodes with the workflow defaults', () => {
    const { node } = docWithVideo()
    const params = (node.data as VideoNodeData).params
    expect(params).toEqual(DEFAULT_VIDEO_PARAMS)
    expect(params?.steps).toBe(4)
  })

  it('survives a save → open round trip', () => {
    const { doc, node } = docWithVideo()
    ;(node.data as VideoNodeData).params = normalizeParams({
      aspectRatio: '21:9 (Ultrawide)',
      megapixels: 2.0,
      duration: 12,
      steps: 24,
      seed: 777,
    })

    const parsed = fromScv(toScv(doc))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const restored = parsed.document.nodes[0] as ScenvoNode<'video'>
    expect(restored.data.params).toMatchObject({
      aspectRatio: '21:9 (Ultrawide)',
      megapixels: 2.0,
      duration: 12,
      steps: 24,
      seed: 777,
    })
  })

  it('clamps impossible values on save, so the file is always runnable', () => {
    const { doc, node } = docWithVideo()
    ;(node.data as VideoNodeData).params = {
      aspectRatio: '16:9 (Widescreen)',
      megapixels: 99,
      duration: 999,
      steps: 0,
      seed: null,
    }

    const parsed = fromScv(toScv(doc))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const restored = parsed.document.nodes[0] as ScenvoNode<'video'>
    expect(restored.data.params).toMatchObject({
      megapixels: 16,
      duration: MAX_DURATION,
      steps: 1,
    })
  })

  it('is byte-stable across two saves after a round trip', () => {
    const { doc, node } = docWithVideo()
    ;(node.data as VideoNodeData).params = normalizeParams({ duration: 8 })

    const first = toScv(doc)
    const parsed = fromScv(first)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    expect(toScv(parsed.document)).toBe(first)
  })

  it('writes a job request to the file', () => {
    const { doc, node } = docWithVideo()
    ;(node.data as VideoNodeData).job = {
      status: 'queued',
      requestedAt: 1730000000000,
      promptId: 'abc-123',
    }

    const parsed = fromScv(toScv(doc))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const restored = parsed.document.nodes[0] as ScenvoNode<'video'>
    expect(restored.data.job?.promptId).toBe('abc-123')
  })
})
