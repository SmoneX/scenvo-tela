/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automatic node names.
 *
 * Every node gets a name when it is created — `图片1`, `图片2`, `音频1` — so that
 * a canvas full of media is readable before anyone renames anything, and so a
 * prompt can point at a specific reference by name.
 *
 * Numbering is per type and never reuses a number that is still on the canvas.
 * Deleting the second image does not make the third one become "图片2": a name
 * that shifts under you is worse than a gap in the sequence.
 */

import type { NodeType } from './types.js'

export type NamingLocale = 'zh' | 'en'

/** Base word for each node kind, in the two shipped locales. */
export const NODE_TYPE_NAME: Record<NodeType, { zh: string; en: string }> = {
  text: { zh: '文本', en: 'Text' },
  image: { zh: '图片', en: 'Image' },
  video: { zh: '视频', en: 'Video' },
  audio: { zh: '音频', en: 'Audio' },
  script: { zh: '脚本', en: 'Script' },
  group: { zh: '分组', en: 'Group' },
}

/** Reference words used by the `@` mention list in a prompt. */
export const REFERENCE_WORD: Record<'image' | 'video' | 'audio', { zh: string; en: string }> = {
  image: { zh: '图片', en: 'Image' },
  video: { zh: '视频', en: 'Video' },
  audio: { zh: '音频', en: 'Audio' },
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Next free name of `base` for the given type.
 *
 * Names without a trailing number are ignored, so a renamed node ("片头空镜")
 * neither reserves a number nor disturbs the sequence.
 */
export function nextNumberedName(
  existing: readonly (string | undefined)[],
  base: string,
): string {
  const pattern = new RegExp(`^${escapeRegExp(base)}\\s*(\\d+)$`)
  let highest = 0

  for (const name of existing) {
    if (!name) continue
    const match = pattern.exec(name.trim())
    if (!match) continue
    const index = Number(match[1])
    if (Number.isFinite(index) && index > highest) highest = index
  }

  // Latin base words need a space before the number ("Image 2"); CJK does not
  // ("图片2").
  const separator = /[A-Za-z0-9]$/.test(base) ? ' ' : ''
  return `${base}${separator}${highest + 1}`
}

/** Convenience wrapper that reads the names off a node list. */
export function nextNodeName(
  nodes: readonly { type: NodeType; title?: string }[],
  type: NodeType,
  locale: NamingLocale = 'zh',
): string {
  const base = NODE_TYPE_NAME[type][locale]
  const names = nodes.filter((node) => node.type === type).map((node) => node.title)
  return nextNumberedName(names, base)
}

/**
 * `@` token for the nth reference of a kind, e.g. `@图片2`.
 *
 * The token is plain text inside the prompt: providers that accept numbered
 * references receive the literal string, and a provider that does not still
 * gets a prompt that reads correctly to a human.
 */
export function referenceToken(
  kind: 'image' | 'video' | 'audio',
  index: number,
  locale: NamingLocale = 'zh',
): string {
  const word = REFERENCE_WORD[kind][locale]
  return locale === 'zh' ? `@${word}${index}` : `@${word} ${index}`
}
