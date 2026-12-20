/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Hash stability.
 *
 * The byte-level FNV-1a exists for speed, but its output has to stay identical
 * to the BigInt formulation it replaced: asset ids are content hashes, and they
 * are written into `.scv` files and IndexedDB. A different digest would orphan
 * every image in every existing project.
 *
 * So the reference implementation below is the slow, obvious BigInt version,
 * and the fast one is checked against it byte for byte.
 */

import { describe, expect, it } from 'vitest'

import { fnv1a64, fnv1a64Bytes, fnv1a64Chunked } from '../hash.js'

const FNV_OFFSET = 0xcbf29ce484222325n
const FNV_PRIME = 0x100000001b3n
const MASK_64 = 0xffffffffffffffffn

/** The formulation the byte-level version must reproduce exactly. */
function reference(bytes: Uint8Array): string {
  let hash = FNV_OFFSET
  for (const byte of bytes) {
    hash ^= BigInt(byte)
    hash = (hash * FNV_PRIME) & MASK_64
  }
  return hash.toString(16).padStart(16, '0')
}

/** Deterministic pseudo-random bytes, so a failure is reproducible. */
function seededBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length)
  let state = seed >>> 0
  for (let i = 0; i < length; i += 1) {
    state = (state * 1664525 + 1013904223) >>> 0
    out[i] = (state >>> 16) & 0xff
  }
  return out
}

describe('fnv1a64Bytes', () => {
  it('matches the BigInt reference for random inputs', () => {
    for (const seed of [1, 2, 7, 42, 1234, 99999]) {
      for (const length of [0, 1, 2, 3, 17, 255, 4096, 70000]) {
        const bytes = seededBytes(length, seed)
        expect(fnv1a64Bytes(bytes)).toBe(reference(bytes))
      }
    }
  })

  it('matches the reference for the strings the app actually hashes', () => {
    const samples = [
      '',
      'a',
      'scenvo',
      '图片1',
      '{"params":{"duration":6},"inputs":[]}',
      '0a1b2c3d4e5f6071:abc:65536',
    ]
    for (const sample of samples) {
      const bytes = new TextEncoder().encode(sample)
      expect(fnv1a64Bytes(bytes)).toBe(reference(bytes))
      expect(fnv1a64(sample)).toBe(reference(bytes))
    }
  })

  it('agrees with the string form on multi-byte UTF-8', () => {
    // Every byte of the encoding must participate, not just the code units.
    const bytes = new TextEncoder().encode('alpha · bravo · 🎋')
    expect(fnv1a64Bytes(bytes)).toBe(reference(bytes))
  })

  it('is sensitive to a single flipped bit', () => {
    const a = seededBytes(1024, 5)
    const b = Uint8Array.from(a)
    b[1000] = (b[1000]! ^ 0x01) & 0xff
    expect(fnv1a64Bytes(a)).not.toBe(fnv1a64Bytes(b))
  })
})

describe('fnv1a64Chunked', () => {
  /**
   * The original formulation, verbatim: build a latin-1 string per 64 KiB chunk
   * and fold it in with a BigInt FNV over its UTF-8 bytes.
   */
  function legacy(bytes: Uint8Array, chunkSize = 64 * 1024): string {
    let acc = ''
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length))
      let text = ''
      for (const byte of slice) text += String.fromCharCode(byte)
      acc = reference(new TextEncoder().encode(`${acc}:${text}:${slice.length}`))
    }
    return acc
  }

  it('reproduces the legacy digest for files of every interesting size', () => {
    // Around, on, and across the 64 KiB chunk boundary.
    for (const length of [0, 1, 1023, 65535, 65536, 65537, 131072, 200000]) {
      const bytes = seededBytes(length, length + 3)
      expect(fnv1a64Chunked(bytes)).toBe(legacy(bytes))
    }
  })

  it('folds identically at a different chunk size, so the boundary is not luck', () => {
    const bytes = seededBytes(50000, 11)
    expect(fnv1a64Chunked(bytes, 4096)).toBe(legacy(bytes, 4096))
  })

  it('changes when a byte deep inside a later chunk changes', () => {
    const bytes = seededBytes(150000, 17)
    const mutated = Uint8Array.from(bytes)
    mutated[140000] = (mutated[140000]! ^ 0xff) & 0xff
    expect(fnv1a64Chunked(bytes)).not.toBe(fnv1a64Chunked(mutated))
  })
})
