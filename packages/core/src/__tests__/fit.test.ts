/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest'

import {
  IMAGE_NODE_CHROME,
  IMAGE_PICTURE_BOX,
  fitImageNodeSize,
  fitImageNodeSizeForCrop,
  fitImagePicture,
} from '../fit.js'

describe('fitImagePicture', () => {
  it('gives a wide frame a wide, short box', () => {
    const box = fitImagePicture(1920, 1080)
    expect(box.width).toBe(IMAGE_PICTURE_BOX.maxWidth)
    expect(box.height).toBeGreaterThan(160)
    expect(box.height).toBeLessThan(180)
  })

  it('gives a tall frame a narrow, tall box', () => {
    const box = fitImagePicture(1080, 1920)
    expect(box.height).toBe(IMAGE_PICTURE_BOX.maxHeight)
    // 1080:1920 through a 260px height is 146px wide, and that is already above
    // the minimum, so the ratio survives intact.
    expect(box.width).toBe(146)
  })

  it('caps a square by area, not by the box', () => {
    const box = fitImagePicture(1000, 1000)
    expect(box.width).toBe(240)
    expect(box.height).toBe(240)
    expect(box.width * box.height).toBeLessThanOrEqual(IMAGE_PICTURE_BOX.maxArea)
  })

  it('keeps a panorama readable by clamping the short side', () => {
    const box = fitImagePicture(4000, 1000)
    expect(box.width).toBe(IMAGE_PICTURE_BOX.maxWidth)
    expect(box.height).toBe(IMAGE_PICTURE_BOX.minHeight)
  })

  it('clamps a very tall strip to a usable width', () => {
    const box = fitImagePicture(100, 1000)
    expect(box.width).toBe(IMAGE_PICTURE_BOX.minWidth)
    expect(box.height).toBeLessThanOrEqual(IMAGE_PICTURE_BOX.maxHeight)
  })

  it('never exceeds the box, whatever the input', () => {
    const sizes: [number, number][] = [
      [1, 1],
      [3, 2],
      [2, 3],
      [21, 9],
      [9, 21],
      [12000, 9000],
      [16000, 240],
      [240, 16000],
    ]

    for (const [width, height] of sizes) {
      const box = fitImagePicture(width, height)
      expect(box.width).toBeLessThanOrEqual(IMAGE_PICTURE_BOX.maxWidth)
      expect(box.height).toBeLessThanOrEqual(IMAGE_PICTURE_BOX.maxHeight)
      expect(box.width).toBeGreaterThanOrEqual(IMAGE_PICTURE_BOX.minWidth)
      expect(box.height).toBeGreaterThanOrEqual(IMAGE_PICTURE_BOX.minHeight)
    }
  })

  it('preserves aspect for the common ratios', () => {
    for (const [width, height] of [
      [1920, 1080],
      [1080, 1920],
      [1600, 1200],
    ] as [number, number][]) {
      const box = fitImagePicture(width, height)
      const expected = width / height
      const actual = box.width / box.height
      // Within 3%: the short side is rounded to whole pixels, and the 9:16 case
      // is clamped up to the minimum width, which bends the ratio slightly.
      expect(Math.abs(actual - expected) / expected).toBeLessThan(0.03)
    }
  })

  it('falls back to a box for a file whose size is unknown', () => {
    expect(fitImagePicture(0, 0)).toEqual({ width: 240, height: 180 })
    expect(fitImagePicture(Number.NaN, 10)).toEqual({ width: 240, height: 180 })
  })
})

describe('fitImageNodeSize', () => {
  it('adds the chrome the shell draws around the picture', () => {
    const picture = fitImagePicture(1920, 1080)
    const node = fitImageNodeSize(1920, 1080)
    expect(node.width).toBe(picture.width)
    expect(node.height).toBe(picture.height + IMAGE_NODE_CHROME)
  })

  it('is smaller than the old fixed square for a wide shot', () => {
    const node = fitImageNodeSize(1920, 1080)
    expect(node.width * node.height).toBeLessThan(320 * 320 * 0.75)
  })

  it('follows the visible slice when the picture is cropped', () => {
    // A wide photo cropped to a tall slice should give a tall node.
    const full = fitImageNodeSizeForCrop(4000, 3000)
    const cropped = fitImageNodeSizeForCrop(4000, 3000, { width: 0.25, height: 1 })
    expect(cropped.width).toBeLessThan(full.width)
    expect(cropped.height).toBeGreaterThanOrEqual(full.height)
  })
})
