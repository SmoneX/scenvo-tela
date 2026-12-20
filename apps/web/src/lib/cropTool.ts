/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Turning a crop into a real file.
 *
 * The crop stored on a node is only a view. This is the other half: when the
 * user asks for the crop to be produced, the pixels are blitted into a canvas
 * at source resolution and handed back as a File, which then goes through the
 * same import path as a dropped image. That keeps one code path for "an image
 * entered the project".
 */

import { cropToPixels, type CropRect } from '@scenvo/core'

import { getAsset } from './db'

/**
 * Crops an image blob and returns a PNG file.
 *
 * PNG rather than JPEG: a crop usually feeds a model as a reference, and
 * recompressing an already-compressed frame is a quality loss nobody asked for.
 */
export async function cropBlobToFile(
  blob: Blob,
  crop: CropRect,
  fileName: string,
): Promise<File> {
  const bitmap = await createImageBitmap(blob)
  try {
    const { sx, sy, sw, sh } = cropToPixels(crop, bitmap.width, bitmap.height)

    const canvas = document.createElement('canvas')
    canvas.width = sw
    canvas.height = sh

    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not create a 2D context for the crop.')

    context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh)

    const encoded = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((value) => resolve(value), 'image/png'),
    )
    if (!encoded) throw new Error('Could not encode the cropped image.')

    return new File([encoded], fileName, { type: 'image/png' })
  } finally {
    bitmap.close()
  }
}

/** Loads an asset's blob, or throws with a message the UI can show. */
export async function assetBlob(assetId: string | undefined): Promise<Blob> {
  if (!assetId) throw new Error('This node has no stored asset to crop.')
  const record = await getAsset(assetId)
  if (!record) throw new Error('The asset is missing from the local store.')
  return record.blob
}

/** `photo.png` + crop → `photo-crop.png`, safe on Windows and POSIX. */
export function cropFileName(source: string | undefined, fallback = 'image'): string {
  const base = (source ?? fallback)
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .trim()
  return `${base || fallback}-crop.png`
}
