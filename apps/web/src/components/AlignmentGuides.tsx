/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Guides overlay.
 *
 * Lines are drawn in world coordinates inside a transformed group, so they stay
 * attached to the nodes as the camera moves instead of needing recomputation.
 */

import { useViewport } from '@xyflow/react'

import type { Guide } from '@/lib/alignment'

export function AlignmentGuides({ guides }: { guides: Guide[] }) {
  const { x, y, zoom } = useViewport()

  if (guides.length === 0) return null

  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full"
      style={{ zIndex: 6 }}
      aria-hidden
    >
      <g transform={`translate(${x},${y}) scale(${zoom})`}>
        {guides.map((guide, index) =>
          guide.axis === 'x' ? (
            <line
              key={`x-${index}-${guide.position}`}
              x1={guide.position}
              y1={guide.from}
              x2={guide.position}
              y2={guide.to}
              stroke="#C2C4C9"
              strokeWidth={1 / Math.max(zoom, 0.01)}
              strokeDasharray={`${4 / Math.max(zoom, 0.01)} ${3 / Math.max(zoom, 0.01)}`}
            />
          ) : (
            <line
              key={`y-${index}-${guide.position}`}
              x1={guide.from}
              y1={guide.position}
              x2={guide.to}
              y2={guide.position}
              stroke="#C2C4C9"
              strokeWidth={1 / Math.max(zoom, 0.01)}
              strokeDasharray={`${4 / Math.max(zoom, 0.01)} ${3 / Math.max(zoom, 0.01)}`}
            />
          ),
        )}
      </g>
    </svg>
  )
}
