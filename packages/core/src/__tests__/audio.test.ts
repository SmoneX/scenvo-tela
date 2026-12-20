/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest'

import {
  AUDIO_DURATION_FACTOR_RANGE,
  DEFAULT_AUDIO_PARAMS,
  TTS_EMOTIONS,
  audioSpeed,
  describeAudioParams,
  durationFactorForSpeed,
  normalizeAudioParams,
  ttsEmotionVector,
} from '../audioGeneration.js'

describe('normalizeAudioParams', () => {
  it('produces a complete object from nothing', () => {
    expect(normalizeAudioParams(undefined)).toEqual(DEFAULT_AUDIO_PARAMS)
  })

  it('keeps a valid set untouched', () => {
    const params = {
      language: 'en' as const,
      durationFactor: 0.85,
      emotion: 'happy' as const,
      emotionStrength: 0.65,
      seed: 42,
    }
    expect(normalizeAudioParams(params)).toEqual(params)
  })

  it('falls back on a language the node does not declare', () => {
    expect(normalizeAudioParams({ language: 'de' as never }).language).toBe('zh')
  })

  it('falls back on an unknown emotion', () => {
    expect(normalizeAudioParams({ emotion: 'furious' as never }).emotion).toBe('auto')
  })

  it('clamps both expressive ranges', () => {
    const params = normalizeAudioParams({ durationFactor: 9, emotionStrength: 3 })
    expect(params.durationFactor).toBe(AUDIO_DURATION_FACTOR_RANGE.max)
    expect(params.emotionStrength).toBe(1)
  })

  it('snaps to the slider steps so the file stays tidy', () => {
    expect(normalizeAudioParams({ durationFactor: 1.234 }).durationFactor).toBe(1.25)
    expect(normalizeAudioParams({ emotionStrength: 0.333 }).emotionStrength).toBe(0.35)
  })

  it('keeps a null seed null, which means randomise', () => {
    expect(normalizeAudioParams({ seed: null }).seed).toBeNull()
  })
})

describe('speed', () => {
  it('is the inverse of the duration factor', () => {
    expect(audioSpeed(1)).toBe(1)
    expect(audioSpeed(0.5)).toBe(2)
    expect(audioSpeed(2)).toBe(0.5)
  })

  it('converts a requested speed back into a valid factor', () => {
    const factor = durationFactorForSpeed(1.2)
    expect(factor).toBe(0.85)
    expect(audioSpeed(factor)).toBeCloseTo(1.18, 2)
  })

  it('clamps speeds outside the node range', () => {
    expect(durationFactorForSpeed(9)).toBe(AUDIO_DURATION_FACTOR_RANGE.min)
    expect(durationFactorForSpeed(0.1)).toBe(AUDIO_DURATION_FACTOR_RANGE.max)
  })
})

describe('emotion vectors', () => {
  it('has one slot per emotion, in the node order', () => {
    expect(TTS_EMOTIONS.map((entry) => entry.id)).toEqual([
      'happy',
      'angry',
      'sad',
      'afraid',
      'disgusted',
      'melancholic',
      'surprised',
      'calm',
    ])
  })

  it('marks exactly one emotion with a one-hot vector', () => {
    expect(ttsEmotionVector('happy')).toBe('1,0,0,0,0,0,0,0')
    expect(ttsEmotionVector('sad')).toBe('0,0,1,0,0,0,0,0')
    expect(ttsEmotionVector('calm')).toBe('0,0,0,0,0,0,0,1')
  })

  it('emits eight numbers for every emotion', () => {
    for (const entry of TTS_EMOTIONS) {
      expect(ttsEmotionVector(entry.id).split(',')).toHaveLength(8)
    }
  })
})

describe('describeAudioParams', () => {
  it('reports speed and the chosen emotion', () => {
    expect(describeAudioParams(normalizeAudioParams({ durationFactor: 0.5 }))).toBe('zh · ×2.00')
    expect(
      describeAudioParams(normalizeAudioParams({ emotion: 'sad', emotionStrength: 0.5 })),
    ).toBe('zh · ×1.00 · sad')
  })
})
