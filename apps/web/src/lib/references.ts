/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * References wired into a node, numbered the way multimodal models expect.
 *
 * MiniMax H3 and friends take up to nine images, three clips and three audio
 * tracks, and the prompt addresses them as `Image 1`, `Video 1`, `Audio 1`.
 * The numbering therefore has to come from the graph, in edge order, so that
 * adding a fourth image renumbers nothing that came before it.
 */

import { referenceToken, type NamingLocale, type ScenvoDocument } from '@scenvo/core'

export type ReferenceKind = 'image' | 'video' | 'audio'

export interface NodeReference {
  nodeId: string
  kind: ReferenceKind
  /** 1-based index within this kind, matching the token. */
  index: number
  /** Text inserted into a prompt, e.g. `@图片1`. */
  token: string
  /** Short label for the chip, e.g. `图片1`. */
  label: string
  /** Node title, shown as the chip's tooltip. */
  title: string
  previewUrl?: string
  mime?: string
  duration?: number
}

const KIND_BY_NODE: Record<string, ReferenceKind | undefined> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
}

const KIND_LABEL: Record<ReferenceKind, { zh: string; en: string }> = {
  image: { zh: '图片', en: 'Image' },
  video: { zh: '视频', en: 'Video' },
  audio: { zh: '音频', en: 'Audio' },
}

/**
 * Collects the media nodes feeding `nodeId`, in connection order.
 *
 * Edges are visited in document order rather than sorted, because document
 * order is the order the user connected them, and that is the order they will
 * describe in the prompt.
 */
export function collectReferences(
  doc: ScenvoDocument,
  nodeId: string,
  locale: NamingLocale = 'zh',
): NodeReference[] {
  const counters: Record<ReferenceKind, number> = { image: 0, video: 0, audio: 0 }
  const out: NodeReference[] = []
  const seen = new Set<string>()

  for (const edge of doc.edges) {
    if (edge.target !== nodeId) continue
    if (seen.has(edge.source)) continue

    const source = doc.nodes.find((node) => node.id === edge.source)
    if (!source) continue

    const kind = KIND_BY_NODE[source.type]
    if (!kind) continue

    seen.add(edge.source)
    counters[kind] += 1
    const index = counters[kind]

    const data = source.data as {
      previewUrl?: string
      mime?: string
      duration?: number
    }

    out.push({
      nodeId: source.id,
      kind,
      index,
      token: referenceToken(kind, index, locale),
      label: `${KIND_LABEL[kind][locale]}${index}`,
      title: source.title ?? '',
      previewUrl: data.previewUrl,
      mime: data.mime,
      duration: data.duration,
    })
  }

  return out
}

/** Reference counts by kind, for comparing against a model's limits. */
export function countReferences(refs: readonly NodeReference[]): Record<ReferenceKind, number> {
  const counts: Record<ReferenceKind, number> = { image: 0, video: 0, audio: 0 }
  for (const ref of refs) counts[ref.kind] += 1
  return counts
}
