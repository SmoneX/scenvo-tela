/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Crop geometry.
 *
 * A crop is stored normalised to the source image (0..1) so that it survives a
 * thumbnail being replaced by a full-resolution file, and so a project opened on
 * another machine with different preview sizes still frames the same region.
 *
 * All the arithmetic lives here, away from React, because getting it wrong is
 * easy and quiet: a crop that drifts by a percent per drag looks fine in a
 * screenshot and wrong in the render.
 */

import type { CropRect } from './types.js'

/** Smallest crop, as a fraction of the source. Below this the handles overlap. */
export const MIN_CROP_SIZE = 0.04

export const FULL_CROP: CropRect = { x: 0, y: 0, width: 1, height: 1 }

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value))
}

/** Keeps a rect inside 0..1 and above the minimum size. */
export function clampCrop(rect: CropRect, minSize = MIN_CROP_SIZE): CropRect {
  const width = clamp(rect.width, minSize, 1)
  const height = clamp(rect.height, minSize, 1)
  return {
    x: clamp(rect.x, 0, 1 - width),
    y: clamp(rect.y, 0, 1 - height),
    width,
    height,
  }
}

/** Pixel aspect ratio (width ÷ height) of a crop against a source image. */
export function cropAspect(rect: CropRect, imageWidth: number, imageHeight: number): number {
  const w = rect.width * imageWidth
  const h = rect.height * imageHeight
  if (h <= 0) return 1
  return w / h
}

/**
 * Largest rect with `aspect` (pixel width ÷ height) centred inside `rect`.
 *
 * Used when the user picks a ratio: keeping the existing framing as much as
 * possible is less jarring than resetting to the image centre.
 */
export function fitAspectInside(
  rect: CropRect,
  aspect: number,
  imageWidth: number,
  imageHeight: number,
): CropRect {
  if (!(aspect > 0) || imageWidth <= 0 || imageHeight <= 0) return clampCrop(rect)

  // In normalised space the required ratio is aspect adjusted by how the image
  // is shaped: wNorm * iw / (hNorm * ih) = aspect.
  const norm = aspect * (imageHeight / imageWidth)

  let width = rect.width
  let height = width / norm
  if (height > rect.height) {
    height = rect.height
    width = height * norm
  }

  width = clamp(width, MIN_CROP_SIZE, 1)
  height = clamp(height, MIN_CROP_SIZE, 1)

  return clampCrop({
    width,
    height,
    x: rect.x + (rect.width - width) / 2,
    y: rect.y + (rect.height - height) / 2,
  })
}

/** Moves a rect by a normalised delta, keeping its size and staying in bounds. */
export function moveCrop(rect: CropRect, dx: number, dy: number): CropRect {
  return clampCrop({
    ...rect,
    x: rect.x + dx,
    y: rect.y + dy,
  })
}

export type CropCorner = 'nw' | 'ne' | 'se' | 'sw'

/**
 * New rect for a corner drag.
 *
 * `pointer` is the normalised position the corner is being dragged to. When
 * `aspect` is given the rect is projected onto that ratio, using whichever of
 * the two pointer axes leaves the rectangle inside the pointer's box — growing
 * past the pointer feels like the handle is fighting the mouse.
 */
export function dragCropCorner(
  rect: CropRect,
  corner: CropCorner,
  pointer: { x: number; y: number },
  options: { aspect?: number | null; imageWidth: number; imageHeight: number } = {
    imageWidth: 1,
    imageHeight: 1,
  },
): CropRect {
  const min = MIN_CROP_SIZE

  // The corner opposite the one being dragged stays put.
  const anchorX = corner === 'nw' || corner === 'sw' ? rect.x + rect.width : rect.x
  const anchorY = corner === 'nw' || corner === 'ne' ? rect.y + rect.height : rect.y

  const px = clamp(pointer.x, 0, 1)
  const py = clamp(pointer.y, 0, 1)

  let width = Math.abs(px - anchorX)
  let height = Math.abs(py - anchorY)

  if (options.aspect && options.aspect > 0) {
    const norm = (options.aspect * options.imageHeight) / options.imageWidth
    if (width / Math.max(height, 1e-6) > norm) {
      height = width / norm
    } else {
      width = height * norm
    }
  }

  // Never let the rect escape the image: shorten it rather than clamping the
  // moving corner, which would desynchronise the pointer and the handle.
  const maxWidth = corner === 'nw' || corner === 'sw' ? anchorX : 1 - anchorX
  const maxHeight = corner === 'nw' || corner === 'ne' ? anchorY : 1 - anchorY
  width = clamp(width, min, Math.max(min, maxWidth))
  height = clamp(height, min, Math.max(min, maxHeight))

  return clampCrop({
    x: corner === 'nw' || corner === 'sw' ? anchorX - width : anchorX,
    y: corner === 'nw' || corner === 'ne' ? anchorY - height : anchorY,
    width,
    height,
  })
}

/** True when the rect covers the whole image, within a rounding tolerance. */
export function isFullCrop(rect: CropRect | undefined): boolean {
  if (!rect) return true
  const eps = 0.001
  return (
    rect.x <= eps &&
    rect.y <= eps &&
    rect.width >= 1 - eps &&
    rect.height >= 1 - eps
  )
}

export interface PixelCrop {
  sx: number
  sy: number
  sw: number
  sh: number
}

/** Converts a normalised crop into integer source pixels for a canvas blit. */
export function cropToPixels(
  rect: CropRect,
  imageWidth: number,
  imageHeight: number,
): PixelCrop {
  const safe = clampCrop(rect)
  const sx = Math.round(safe.x * imageWidth)
  const sy = Math.round(safe.y * imageHeight)
  const sw = Math.max(1, Math.round(safe.width * imageWidth))
  const sh = Math.max(1, Math.round(safe.height * imageHeight))

  return {
    sx,
    sy,
    // Guard against a rounding overshoot at the right/bottom edge.
    sw: Math.min(sw, Math.max(1, imageWidth - sx)),
    sh: Math.min(sh, Math.max(1, imageHeight - sy)),
  }
}

/** Common crop ratios offered by the editor, as pixel width ÷ height. */
export const CROP_RATIOS: { id: string; label: string; value: number | null }[] = [
  { id: 'free', label: '自由', value: null },
  { id: '1:1', label: '1:1', value: 1 },
  { id: '16:9', label: '16:9', value: 16 / 9 },
  { id: '9:16', label: '9:16', value: 9 / 16 },
  { id: '4:3', label: '4:3', value: 4 / 3 },
  { id: '3:4', label: '3:4', value: 3 / 4 },
  { id: '21:9', label: '21:9', value: 21 / 9 },
]
