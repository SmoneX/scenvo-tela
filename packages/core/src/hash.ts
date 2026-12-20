/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Deterministic hashing.
 *
 * Node results are cached by hashing the node's parameters together with the
 * hashes of everything feeding it. Two runs with identical inputs therefore
 * resolve to the same key and the second one never reaches a model.
 *
 * The hash must be synchronous and stable across machines, so this is a plain
 * 64-bit FNV-1a over a canonical string encoding rather than an async
 * cryptographic digest.
 */

/** JSON with object keys sorted, so `{a,b}` and `{b,a}` hash identically. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value))
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue)

  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) {
      const entry = source[key]
      if (entry === undefined) continue
      out[key] = sortValue(entry)
    }
    return out
  }

  return value
}

/**
 * 64-bit FNV-1a over the UTF-8 bytes of `input`, rendered as 16 hex characters.
 * Not collision-proof against an adversary, but this is a cache key, not a
 * security boundary.
 */
export function fnv1a64(input: string): string {
  return fnv1a64Bytes(new TextEncoder().encode(input))
}

/**
 * The same hash, over raw bytes, without building a string first.
 *
 * `fnv1a64` is implemented on top of this so there is exactly one algorithm.
 * Two reasons the byte form exists:
 *
 *  - callers hashing files would otherwise have to materialise the bytes as a
 *    JavaScript string, which for a 20 MB image costs hundreds of milliseconds
 *    of main-thread time and doubles the memory;
 *  - the 64-bit multiply is done with 32-bit halves instead of BigInt. BigInt is
 *    the clear way to write it, but it allocates per byte, and a hash that takes
 *    a second to run on a photo is a hash that freezes the window it runs in.
 */
export function fnv1a64Bytes(bytes: Uint8Array): string {
  let hi = 0xcbf29ce4
  let lo = 0x84222325

  for (let index = 0; index < bytes.length; index += 1) {
    lo ^= bytes[index]!

    // FNV prime is 0x100000001b3 = 2^40 + 0x1b3. Multiplying by it is two
    // operations: the 0x1b3 term (a 32×9-bit product, computed exactly by
    // splitting into 16-bit limbs) and the 2^40 term (a 24-bit shift into the
    // high word).
    const low16 = lo & 0xffff
    const high16 = lo >>> 16
    const a = low16 * 0x1b3
    const b = high16 * 0x1b3
    const mid = b + (a >>> 16)

    const nextLo = ((a & 0xffff) | ((mid & 0xffff) << 16)) >>> 0
    // `hi * 0x1b3` stays under 2^41, so the `>>> 0` truncation below is exact.
    const nextHi = ((mid >>> 16) + ((hi * 0x1b3) >>> 0) + (((lo & 0xffffff) << 8) >>> 0)) >>> 0

    lo = nextLo
    hi = nextHi
  }

  return (hi >>> 0).toString(16).padStart(8, '0') + (lo >>> 0).toString(16).padStart(8, '0')
}

/** Stable hash of any JSON-serialisable value. */
export function hashValue(value: unknown): string {
  return fnv1a64(canonicalJson(value))
}

/**
 * Hashes a byte range in fixed-size chunks, folding each chunk's digest into the
 * next.
 *
 * The chunk size and the exact string form being hashed are part of the
 * contract, not an implementation detail: this is how media files are addressed,
 * so changing either would rename every asset in existence. `chunkSize` exists
 * so a test can prove the folding is stable at boundaries.
 *
 * `fnv1a64Bytes` hashes UTF-8 bytes, so the chunk is expanded the way UTF-8
 * would expand a latin-1 string: one byte below 0x80, two above. Doing it by
 * hand beats building a 10 MB JavaScript string and letting `TextEncoder` walk
 * it — same bytes, a fraction of the cost.
 */
export function fnv1a64Chunked(bytes: Uint8Array, chunkSize = 64 * 1024): string {
  // Worst case per chunk: 16 hex digits + ':' + every byte expanding to two +
  // ':' + a decimal length.
  const scratch = new Uint8Array(chunkSize * 2 + 64)
  let acc = ''

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, bytes.length)
    let cursor = 0

    for (let index = 0; index < acc.length; index += 1) scratch[cursor++] = acc.charCodeAt(index)
    scratch[cursor++] = 0x3a

    for (let index = offset; index < end; index += 1) {
      const byte = bytes[index]!
      if (byte < 0x80) {
        scratch[cursor++] = byte
      } else {
        scratch[cursor++] = 0xc0 | (byte >> 6)
        scratch[cursor++] = 0x80 | (byte & 0x3f)
      }
    }

    scratch[cursor++] = 0x3a
    const length = String(end - offset)
    for (let index = 0; index < length.length; index += 1) {
      scratch[cursor++] = length.charCodeAt(index)
    }

    acc = fnv1a64Bytes(scratch.subarray(0, cursor))
  }

  return acc
}

/**
 * Combines a node's own parameters with the upstream hashes it depends on.
 * Sorting upstream hashes keeps the result independent of connection order.
 */
export function hashWithInputs(params: unknown, upstreamHashes: readonly string[]): string {
  const inputs = [...upstreamHashes].sort()
  return hashValue({ params, inputs })
}
