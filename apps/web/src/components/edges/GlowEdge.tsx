/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Connection edge.
 *
 * A link has to say three things at a glance, and a plain bezier says none of
 * them: that two nodes are joined, which way the data runs, and whether work is
 * currently moving along it.
 *
 * The answer here is light — not a hairline, and not a marching-ants dashes
 * pattern either. A short streak travels down the curve over a dim rail, so the
 * direction reads without a legend, and the streak accelerates and brightens
 * while the source node is producing something.
 *
 * Four paths, in this order:
 *
 *   1. the rail, a dim stroke that gives the curve its shape;
 *   2. two wide strokes, stacked, that stand in for a bloom;
 *   3. the streak itself, a rounded dash that reads as the moving highlight;
 *   4. a fat transparent path that supplies the hover target.
 *
 * The dash pattern is chosen so its period exactly equals the offset the
 * keyframes travel: `stroke-dasharray: 18 222` plus `stroke-dashoffset: -240`
 * loops with no visible seam.
 */

import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react'
import { Scissors } from 'lucide-react'
import { useState, type CSSProperties } from 'react'

export interface ScenvoEdgeData {
  /** Payload kind, used for the colour. */
  kind?: string
  /** Colour resolved by the canvas, so this component stays presentational. */
  color?: string
  /** True while the source node is producing a result. */
  running?: boolean
}

/** Distance one streak travels per cycle: dash (18) + gap (222). */
const FLOW_PERIOD = 240

const DASH = `18 ${FLOW_PERIOD - 18}`

export function GlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data,
}: EdgeProps) {
  const [hovered, setHovered] = useState(false)
  const payload = (data ?? {}) as ScenvoEdgeData
  // A real colour, not a bare triplet: it also feeds `drop-shadow`, which needs
  // a complete colour value.
  const color = payload.color ?? 'rgb(var(--line-strong))'
  const running = Boolean(payload.running)

  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  })

  const active = selected || hovered

  // Faster light means busier wire. Idle still flows, just slowly, so a finished
  // graph does not look like a screenshot.
  const duration = running ? 850 : active ? 1500 : 2400

  /**
   * Each wire starts mid-cycle, seeded from its own id.
   *
   * Without this every streak on the canvas leaves at the same instant and the
   * whole graph pulses in lockstep, which reads as a global animation rather
   * than as independent connections.
   */
  const phase = -((hashCode(id) % FLOW_PERIOD) | 0)

  const flowStyle = (strokeWidth: number, opacity: number): CSSProperties => ({
    stroke: color,
    strokeWidth,
    strokeDasharray: DASH,
    strokeLinecap: 'round',
    opacity,
    // No `filter` anywhere on these paths, deliberately.
    //
    // A blurred or drop-shadowed stroke has to be re-rasterised whenever the
    // dash offset changes — which, on an always-running animation, means every
    // frame, on every edge, forever. On a machine without hardware acceleration
    // (an old GPU driver is enough) that is a permanently busy CPU. Two or three
    // plain strokes at different widths and opacities read as a glow and cost
    // nothing per frame.
    //
    // The animation is written as longhands rather than the `animation`
    // shorthand: mixing the two in one style object is a styling bug waiting to
    // happen — depending on the order React writes them, the shorthand can reset
    // the per-edge `animationDelay` that staggers the wires.
    animationName: 'scenvo-edge-flow',
    animationDuration: `${duration}ms`,
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
    animationDelay: `${phase}ms`,
    pointerEvents: 'none',
    transition: 'opacity 180ms ease',
  })

  return (
    <>
      {/* The rail. Dim on purpose: the streak should be the brightest thing. */}
      <BaseEdge
        id={id}
        path={path}
        style={{
          stroke: color,
          strokeWidth: active ? 2 : 1.6,
          opacity: active ? 0.85 : 0.42,
          transition: 'opacity 160ms ease, stroke-width 160ms ease',
        }}
      />

      {/* Bloom, as two wide strokes rather than a blur: a soft outer halo and a
          tighter one under the streak. Same light, no per-frame filtering. */}
      <path d={path} fill="none" style={flowStyle(11, running ? 0.16 : active ? 0.13 : 0.08)} />
      <path d={path} fill="none" style={flowStyle(5.5, running ? 0.3 : active ? 0.24 : 0.16)} />

      {/* The streak. */}
      <path d={path} fill="none" style={flowStyle(2.2, running ? 1 : active ? 0.95 : 0.8)} />

      {/* A transparent fat path supplies the hover target. Without it the
          scissors could only be reached by landing on the visible line. */}
      <path
        d={path}
        fill="none"
        stroke="transparent"
        strokeWidth={18}
        style={{ cursor: 'pointer' }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      />

      {active ? (
        <EdgeLabelRenderer>
          <button
            type="button"
            data-edge-cut={id}
            className="nodrag nopan pointer-events-auto absolute flex h-6 w-6 items-center justify-center
              rounded-full border border-line bg-surface-1 text-ink-2 shadow-float
              transition-colors hover:border-kind-danger/60 hover:text-kind-danger"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            // The click is the whole gesture: no menu, no confirmation. Cutting
            // a wire is cheap and undoable.
            onClick={(event) => {
              event.stopPropagation()
              document.dispatchEvent(
                new CustomEvent('scenvo:cut-edge', { detail: { edgeId: id } }),
              )
            }}
            title="Cut connection"
            aria-label="Cut connection"
          >
            <Scissors size={11} />
          </button>
        </EdgeLabelRenderer>
      ) : null}
    </>
  )
}

/** Deterministic 32-bit hash, used only to stagger the animation phase. */
function hashCode(value: string): number {
  let hash = 0
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(index)
    hash |= 0
  }
  return Math.abs(hash)
}
