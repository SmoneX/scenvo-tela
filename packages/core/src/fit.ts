/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * How large an image node should be for the picture inside it.
 *
 * An image node used to be a fixed square. A 16:9 frame then left two bars of
 * empty canvas above and below it, and a portrait frame left two bars either
 * side: the node took the space of the largest picture it might hold rather than
 * the one it does hold, and a row of shots read as a row of identical grey boxes.
 *
 * Sizing the frame to the picture costs a little arithmetic and removes all of
 * that. It also shrinks the canvas: the same shot now occupies roughly 60% of the
 * area it used to, because the wasted bars are gone.
 *
 * The geometry lives here, away from React, for the same reason the crop maths
 * does — it is easy to get subtly wrong, and a node that is 20px too short
 * letterboxes a picture that should have filled it.
 */

import type { Size } from './types.js'

/**
 * Height an image node spends on everything that is not the picture.
 *
 * Kept in step with `NodeShell`: a 30px header, an 18px meta footer (present as
 * soon as the picture has dimensions, which is exactly when this is used), and
 * the node's own 1px border top and bottom.
 */
export const IMAGE_NODE_CHROME = 30 + 18 + 2

/** The box a picture is fitted into, in CSS pixels. */
export const IMAGE_PICTURE_BOX = {
  maxWidth: 300,
  maxHeight: 260,
  /**
   * Area cap, applied after the box fit.
   *
   * Without it a square picture takes the full 260px height and reads as the most
   * important thing on the canvas no matter what else is on screen. With it the
   * common shapes land near the same visual weight: a square is about 240px, a
   * 16:9 frame 300px wide, a portrait about 150×240.
   */
  maxArea: 240 * 240,
  /** Shortest side, so an extreme panorama still has room for a header. */
  minWidth: 140,
  minHeight: 80,
} as const

/**
 * The picture's own box for an image of `width × height` source pixels.
 *
 * Aspect is preserved; only the extremes are clamped, and `contain` absorbs the
 * sub-pixel difference between the clamped box and the real ratio.
 */
export function fitImagePicture(width: number, height: number): Size {
  const box = IMAGE_PICTURE_BOX

  if (!(width > 0) || !(height > 0)) {
    return { width: 240, height: 180 }
  }

  let scale = Math.min(box.maxWidth / width, box.maxHeight / height)

  const area = width * height * scale * scale
  if (area > box.maxArea) scale *= Math.sqrt(box.maxArea / area)

  let pictureWidth = width * scale
  let pictureHeight = height * scale

  // A 10:1 panorama would come out 30px tall, which has no room for the header
  // and no picture left. Clamp the short side and let the node letterbox.
  if (pictureHeight < box.minHeight) {
    pictureWidth = Math.min((pictureWidth * box.minHeight) / pictureHeight, box.maxWidth)
    pictureHeight = box.minHeight
  }

  if (pictureWidth < box.minWidth) {
    pictureHeight = Math.min((pictureHeight * box.minWidth) / pictureWidth, box.maxHeight)
    pictureWidth = box.minWidth
  }

  return {
    width: Math.max(1, Math.round(pictureWidth)),
    height: Math.max(1, Math.round(pictureHeight)),
  }
}

/** Node size that gives the picture above exactly the box it asked for. */
export function fitImageNodeSize(width: number, height: number): Size {
  const picture = fitImagePicture(width, height)
  return { width: picture.width, height: picture.height + IMAGE_NODE_CHROME }
}

/**
 * The crop of a picture changes which shape the node should be.
 *
 * A crop is stored normalised, so the visible region is `width × height` of the
 * source; passing the crop in means a node framing a tall slice of a landscape
 * photo becomes tall.
 */
export function fitImageNodeSizeForCrop(
  width: number,
  height: number,
  crop?: { width: number; height: number },
): Size {
  const visibleWidth = width * (crop?.width ?? 1)
  const visibleHeight = height * (crop?.height ?? 1)
  return fitImageNodeSize(visibleWidth, visibleHeight)
}
