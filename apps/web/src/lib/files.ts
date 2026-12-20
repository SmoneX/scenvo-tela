/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * File import and export helpers.
 */

import { scvFileName, toScv, type ScenvoDocument } from '@scenvo/core'

export function downloadText(text: string, fileName: string, mime = 'application/json'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)

  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()

  // Give the browser a tick to start the download before releasing the blob.
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export function exportDocument(doc: ScenvoDocument): string {
  const name = scvFileName(doc)
  downloadText(toScv(doc), name)
  return name
}

/** Stable id so a leftover element from a cancelled picker can be found again. */
const SCV_INPUT_ID = 'scenvo-scv-input'
const MEDIA_INPUT_ID = 'scenvo-media-input'

/**
 * Opens a file picker restricted to `.scv`. Resolves to `null` when the user
 * cancels, which is not an error condition.
 *
 * Cancelling a picker fires no event in most browsers, so nothing tells us the
 * element is dead. Rather than leaking one input per cancelled attempt — which
 * also makes "the" file input ambiguous to anything driving the page — any
 * previous element is cleared before a new one is created, and the element is
 * removed once a selection is made.
 */
export function pickScvFile(): Promise<File | null> {
  return openPicker({
    id: SCV_INPUT_ID,
    accept: '.scv,application/json',
  })
}

/**
 * Opens a picker that accepts any media type.
 *
 * Used where the node type is decided by the file rather than by the button that
 * opened the dialog.
 */
export function pickAnyMediaFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*,video/*,audio/*'
    input.style.display = 'none'

    input.onchange = () => {
      const file = input.files?.[0] ?? null
      input.remove()
      resolve(file)
    }

    document.body.appendChild(input)
    input.click()
  })
}

export function pickMediaFile(kind: 'image' | 'video' | 'audio'): Promise<File | null> {
  const accept: Record<string, string> = {
    image: 'image/*',
    video: 'video/*',
    audio: 'audio/*',
  }

  return openPicker({
    id: `${MEDIA_INPUT_ID}-${kind}`,
    accept: accept[kind] ?? '*/*',
  })
}

interface PickerOptions {
  id: string
  accept: string
}

function openPicker({ id, accept }: PickerOptions): Promise<File | null> {
  return new Promise((resolve) => {
    document.getElementById(id)?.remove()

    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.id = id
    input.style.display = 'none'

    let settled = false
    const settle = (file: File | null) => {
      if (settled) return
      settled = true
      resolve(file)
    }

    input.onchange = () => {
      settle(input.files?.[0] ?? null)
      // Keep the element alive briefly so the caller can finish reading the
      // file, then drop it.
      window.setTimeout(() => input.remove(), 1000)
    }

    document.body.appendChild(input)
    input.click()

    // A cancelled picker is silent. Give up waiting after a while so the
    // promise never hangs; the element is cleaned up by the next call.
    window.setTimeout(() => settle(null), 30000)
  })
}

export function readTextFile(file: File): Promise<string> {
  return file.text()
}
