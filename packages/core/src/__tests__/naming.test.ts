/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest'

import { nextNodeName, nextNumberedName, referenceToken } from '../naming.js'
import { createNode } from '../factories.js'

function titled(type: 'image' | 'text', title: string) {
  const node = createNode(type)
  node.title = title
  return node
}

describe('nextNumberedName', () => {
  it('starts at one', () => {
    expect(nextNumberedName([], '图片')).toBe('图片1')
  })

  it('continues from the highest number in use', () => {
    expect(nextNumberedName(['图片1', '图片2'], '图片')).toBe('图片3')
  })

  it('does not reuse a gap in the sequence', () => {
    // Deleting the second image must not make the third one become 图片2.
    expect(nextNumberedName(['图片1', '图片3'], '图片')).toBe('图片4')
  })

  it('ignores renamed nodes so a custom name does not reserve a number', () => {
    expect(nextNumberedName(['片头空镜', '图片1'], '图片')).toBe('图片2')
  })

  it('is not confused by a name that merely starts with the base word', () => {
    expect(nextNumberedName(['图片合集', '图片1'], '图片')).toBe('图片2')
  })

  it('handles a space before the number, from an older build', () => {
    expect(nextNumberedName(['图片 7'], '图片')).toBe('图片8')
  })

  it('escapes regex characters in the base word', () => {
    // A latin base gets a space before the number, so the match must allow it.
    expect(nextNumberedName(['a+b 1'], 'a+b')).toBe('a+b 2')
    // And a literal `+` must not behave as "one or more".
    expect(nextNumberedName(['aab 9'], 'a+b')).toBe('a+b 1')
  })
})

describe('nextNodeName', () => {
  it('counts only nodes of the same type', () => {
    const nodes = [
      titled('image', '图片1'),
      titled('text', '文本1'),
      titled('image', '图片2'),
      titled('text', '文本2'),
    ]
    expect(nextNodeName(nodes, 'image')).toBe('图片3')
    expect(nextNodeName(nodes, 'text')).toBe('文本3')
    expect(nextNodeName(nodes, 'audio')).toBe('音频1')
  })

  it('uses the requested locale', () => {
    const nodes = [titled('image', 'Image 1')]
    expect(nextNodeName(nodes, 'image', 'en')).toBe('Image 2')
    // The zh sequence is separate from the en one, which is fine: switching
    // language does not rewrite names that already exist.
    expect(nextNodeName(nodes, 'image', 'zh')).toBe('图片1')
  })
})

describe('referenceToken', () => {
  it('writes a compact token in Chinese', () => {
    expect(referenceToken('image', 2, 'zh')).toBe('@图片2')
  })

  it('keeps the space English needs between word and number', () => {
    expect(referenceToken('image', 2, 'en')).toBe('@Image 2')
  })

  it('covers every reference kind', () => {
    expect(referenceToken('video', 1, 'zh')).toBe('@视频1')
    expect(referenceToken('audio', 3, 'zh')).toBe('@音频3')
  })
})
