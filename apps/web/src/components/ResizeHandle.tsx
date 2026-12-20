/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Draggable panel divider.
 *
 * A 1px line is impossible to grab, so the hit area is widened with padding
 * that stays transparent. Pointer capture means the drag keeps working when the
 * cursor outruns the handle, which it always does on a fast drag.
 */

import { useCallback, useEffect, useRef, useState } from 'react'

interface ResizeHandleProps {
  /** Which edge the panel sits on, so the cursor and drag direction match. */
  side: 'left' | 'right'
  width: number
  onResize: (width: number) => void
  label: string
}

export function ResizeHandle({ side, width, onResize, label }: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false)
  const startRef = useRef({ x: 0, width: 0 })

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault()
      // Capture keeps the move events flowing to this element even when the
      // pointer leaves it, which is the usual case for a fast drag.
      event.currentTarget.setPointerCapture(event.pointerId)
      startRef.current = { x: event.clientX, width }
      setDragging(true)
    },
    [width],
  )

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!dragging) return
      const delta = event.clientX - startRef.current.x
      // Dragging right grows a left panel and shrinks a right panel.
      const next = startRef.current.width + (side === 'left' ? delta : -delta)
      onResize(next)
    },
    [dragging, onResize, side],
  )

  const endDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setDragging(false)
  }, [])

  // A drag that ends outside the window would otherwise leave the cursor stuck
  // in resize mode.
  useEffect(() => {
    if (!dragging) return
    const previous = document.body.style.cursor
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    return () => {
      document.body.style.cursor = previous
      document.body.style.userSelect = ''
    }
  }, [dragging])

  return (
    <div
      className="group relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => onResize(side === 'left' ? 188 : 232)}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      title={`${label} — drag to resize, double-click to reset`}
    >
      <div
        className={`absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors ${
          dragging ? 'bg-accent' : 'bg-transparent group-hover:bg-accent/50'
        }`}
      />
    </div>
  )
}
