/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest'

import {
  DEFAULT_IMAGE_PARAMS,
  IMAGE_ASPECTS,
  IMAGE_MODES,
  IMAGE_SOURCE_RESOLUTION,
  imageWorkflowPrompt,
  normalizeImageParams,
  qwenWorkingSize,
  textImageSize,
} from '../imageGeneration.js'

describe('qwenWorkingSize', () => {
  it('matches the encoder for a wide frame at one megapixel', () => {
    expect(qwenWorkingSize({ width: 1920, height: 1080 }, 1024)).toEqual({
      width: 1376,
      height: 768,
    })
  })

  it('keeps a square frame square', () => {
    expect(qwenWorkingSize({ width: 1024, height: 1024 }, 1024)).toEqual({
      width: 1024,
      height: 1024,
    })
  })

  it('aligns the native size to 32 when the resolution is zero', () => {
    expect(qwenWorkingSize({ width: 1920, height: 1080 }, 0)).toEqual({
      width: 1920,
      height: 1088,
    })
  })

  it('never returns a side below 32', () => {
    const size = qwenWorkingSize({ width: 7, height: 5 }, 1024)
    expect(size.width).toBeGreaterThanOrEqual(32)
    expect(size.height).toBeGreaterThanOrEqual(32)
  })
})

describe('textImageSize', () => {
  it('keeps the encoder square for auto', () => {
    expect(textImageSize(1024, 'auto')).toBeNull()
  })

  it('uses the model one-megapixel frames at the draft tier', () => {
    expect(textImageSize(1024, '9:16 (Portrait Widescreen)')).toEqual({
      width: 864,
      height: 1536,
    })
    expect(textImageSize(1024, '16:9 (Widescreen)')).toEqual({ width: 1536, height: 864 })
    expect(textImageSize(1024, '21:9 (Ultrawide)')).toEqual({ width: 1568, height: 672 })
    expect(textImageSize(1024, '1:1 (Square)')).toEqual({ width: 1024, height: 1024 })
  })

  it('uses the README native 2K frames at the top tier', () => {
    expect(textImageSize(2048, '16:9 (Widescreen)')).toEqual({ width: 2752, height: 1536 })
    expect(textImageSize(2048, '9:16 (Portrait Widescreen)')).toEqual({ width: 1536, height: 2752 })
    expect(textImageSize(2048, '4:3 (Standard)')).toEqual({ width: 2400, height: 1792 })
    expect(textImageSize(2048, '1:1 (Square)')).toEqual({ width: 2048, height: 2048 })
  })

  it('leaves a source-size budget alone, like auto', () => {
    expect(textImageSize(IMAGE_SOURCE_RESOLUTION, '16:9 (Widescreen)')).toBeNull()
  })
})

describe('imageWorkflowPrompt', () => {
  it('turns the editor tokens into the workflow image names', () => {
    expect(imageWorkflowPrompt('把 @图片2 作为场景，人物 @图片1')).toBe(
      '把 <image2> 作为场景，人物 <image1>',
    )
  })

  it('accepts the English token, with or without its space', () => {
    expect(imageWorkflowPrompt('Use @Image 1 as the scene')).toBe('Use <image1> as the scene')
    expect(imageWorkflowPrompt('Use @image2 beside it')).toBe('Use <image2> beside it')
  })

  it('leaves a prompt with no tokens alone', () => {
    expect(imageWorkflowPrompt('一只橘猫坐在窗台上')).toBe('一只橘猫坐在窗台上')
    expect(imageWorkflowPrompt('')).toBe('')
  })
})

describe('normalizeImageParams', () => {
  it('accepts text-to-image as a mode', () => {
    expect(IMAGE_MODES).toContain('text')
    expect(normalizeImageParams({ mode: 'text' }).mode).toBe('text')
  })

  it('defaults the frame to auto and keeps any listed ratio', () => {
    expect(normalizeImageParams({ mode: 'text' }).aspect).toBe('auto')
    expect(IMAGE_ASPECTS).toContain('9:16 (Portrait Widescreen)')
    expect(normalizeImageParams({ mode: 'text', aspect: '9:16 (Portrait Widescreen)' }).aspect).toBe(
      '9:16 (Portrait Widescreen)',
    )
    expect(normalizeImageParams({ aspect: '4:7' as never }).aspect).toBe('auto')
  })

  it('turns the source-size sentinel into a real square for text-to-image', () => {
    const params = normalizeImageParams({ mode: 'text', resolution: IMAGE_SOURCE_RESOLUTION })
    expect(params.resolution).toBe(DEFAULT_IMAGE_PARAMS.resolution)
  })

  it('keeps the source-size sentinel for edit', () => {
    expect(normalizeImageParams({ mode: 'edit', resolution: 0 }).resolution).toBe(
      IMAGE_SOURCE_RESOLUTION,
    )
  })

  it('falls back to edit for an unknown mode', () => {
    expect(normalizeImageParams({ mode: 'sketch' as never }).mode).toBe('edit')
  })
})
