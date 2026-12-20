/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest'

import {
  clampCrop,
  cropAspect,
  cropToPixels,
  dragCropCorner,
  fitAspectInside,
  isFullCrop,
  moveCrop,
} from '../crop.js'

const SQUARE = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }

describe('clampCrop', () => {
  it('leaves a valid rect alone', () => {
    expect(clampCrop(SQUARE)).toEqual(SQUARE)
  })

  it('pulls an overflowing rect back inside', () => {
    const rect = clampCrop({ x: 0.8, y: -0.2, width: 0.5, height: 0.4 })
    expect(rect.x).toBeCloseTo(0.5)
    expect(rect.y).toBe(0)
    expect(rect.x + rect.width).toBeLessThanOrEqual(1)
  })

  it('enforces a minimum size', () => {
    const rect = clampCrop({ x: 0.5, y: 0.5, width: 0, height: 0 })
    expect(rect.width).toBeGreaterThan(0)
    expect(rect.height).toBeGreaterThan(0)
  })
})

describe('cropAspect', () => {
  it('reports the pixel aspect, not the normalised one', () => {
    // A square in normalised space is not a square in pixels unless the image is.
    expect(cropAspect(SQUARE, 1000, 1000)).toBeCloseTo(1)
    expect(cropAspect(SQUARE, 2000, 1000)).toBeCloseTo(2)
  })
})

describe('fitAspectInside', () => {
  it('gives a square crop on a square image', () => {
    const rect = fitAspectInside({ x: 0, y: 0, width: 1, height: 1 }, 1, 1000, 1000)
    expect(rect.width).toBeCloseTo(1)
    expect(rect.height).toBeCloseTo(1)
  })

  it('gives a 16:9 window on a square image', () => {
    const rect = fitAspectInside({ x: 0, y: 0, width: 1, height: 1 }, 16 / 9, 1000, 1000)
    expect(rect.width).toBeCloseTo(1)
    expect(rect.height).toBeCloseTo(9 / 16)
    // Centred vertically.
    expect(rect.y).toBeCloseTo((1 - 9 / 16) / 2)
  })

  it('keeps the result inside the original rect', () => {
    const rect = fitAspectInside(SQUARE, 16 / 9, 1000, 1000)
    expect(rect.width).toBeLessThanOrEqual(SQUARE.width + 1e-9)
    expect(rect.height).toBeLessThanOrEqual(SQUARE.height + 1e-9)
    expect(rect.x).toBeGreaterThanOrEqual(SQUARE.x - 1e-9)
  })

  it('produces the requested pixel aspect', () => {
    const rect = fitAspectInside({ x: 0, y: 0, width: 1, height: 1 }, 16 / 9, 1600, 900)
    expect(cropAspect(rect, 1600, 900)).toBeCloseTo(16 / 9, 5)
  })

  it('survives a nonsense aspect instead of dividing by zero', () => {
    expect(fitAspectInside(SQUARE, 0, 100, 100)).toEqual(SQUARE)
  })
})

describe('moveCrop', () => {
  it('translates without resizing', () => {
    const moved = moveCrop(SQUARE, 0.1, -0.1)
    expect(moved.width).toBe(SQUARE.width)
    expect(moved.x).toBeCloseTo(0.35)
    expect(moved.y).toBeCloseTo(0.15)
  })

  it('stops at the edge rather than shrinking', () => {
    const moved = moveCrop(SQUARE, 1, 1)
    expect(moved.width).toBe(SQUARE.width)
    expect(moved.x).toBeCloseTo(0.5)
    expect(moved.y).toBeCloseTo(0.5)
  })
})

describe('dragCropCorner', () => {
  const full = { x: 0, y: 0, width: 1, height: 1 }

  it('drags the south-east corner inward', () => {
    const rect = dragCropCorner(full, 'se', { x: 0.6, y: 0.4 }, { imageWidth: 1, imageHeight: 1 })
    expect(rect.x).toBe(0)
    expect(rect.y).toBe(0)
    expect(rect.width).toBeCloseTo(0.6)
    expect(rect.height).toBeCloseTo(0.4)
  })

  it('drags the north-west corner inward, keeping the opposite corner fixed', () => {
    const rect = dragCropCorner(full, 'nw', { x: 0.2, y: 0.3 }, { imageWidth: 1, imageHeight: 1 })
    expect(rect.x).toBeCloseTo(0.2)
    expect(rect.y).toBeCloseTo(0.3)
    expect(rect.x + rect.width).toBeCloseTo(1)
    expect(rect.y + rect.height).toBeCloseTo(1)
  })

  it('respects a requested aspect while dragging', () => {
    const rect = dragCropCorner(
      full,
      'se',
      { x: 0.8, y: 0.3 },
      { aspect: 1, imageWidth: 1000, imageHeight: 1000 },
    )
    // The shorter dimension wins, so the rect stays inside the pointer box.
    expect(rect.width).toBeCloseTo(rect.height)
    expect(rect.width).toBeLessThanOrEqual(0.8 + 1e-9)
  })

  it('never escapes the image bounds', () => {
    const rect = dragCropCorner(
      full,
      'se',
      { x: 1.4, y: 1.2 },
      { imageWidth: 1, imageHeight: 1 },
    )
    expect(rect.x + rect.width).toBeLessThanOrEqual(1 + 1e-9)
    expect(rect.y + rect.height).toBeLessThanOrEqual(1 + 1e-9)
  })

  it('cannot shrink below the minimum', () => {
    const rect = dragCropCorner(full, 'se', { x: 0, y: 0 }, { imageWidth: 1, imageHeight: 1 })
    expect(rect.width).toBeGreaterThan(0)
    expect(rect.height).toBeGreaterThan(0)
  })
})

describe('cropToPixels', () => {
  it('maps a half-size crop to integer pixels', () => {
    expect(cropToPixels({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }, 1000, 800)).toEqual({
      sx: 500,
      sy: 400,
      sw: 500,
      sh: 400,
    })
  })

  it('clamps the size so the blit never runs past the source edge', () => {
    const { sx, sw } = cropToPixels({ x: 0.9, y: 0, width: 0.2, height: 1 }, 1000, 800)
    expect(sx + sw).toBeLessThanOrEqual(1000)
  })

  it('always produces at least one pixel', () => {
    const pixels = cropToPixels({ x: 0, y: 0, width: 0.001, height: 0.001 }, 100, 100)
    expect(pixels.sw).toBeGreaterThanOrEqual(1)
    expect(pixels.sh).toBeGreaterThanOrEqual(1)
  })
})

describe('isFullCrop', () => {
  it('treats a missing crop as the whole image', () => {
    expect(isFullCrop(undefined)).toBe(true)
  })

  it('detects the whole image', () => {
    expect(isFullCrop({ x: 0, y: 0, width: 1, height: 1 })).toBe(true)
  })

  it('detects a real crop', () => {
    expect(isFullCrop(SQUARE)).toBe(false)
  })
})
