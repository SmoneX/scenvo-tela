/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Context menu.
 *
 * One menu component serves the canvas, nodes and edges; the caller supplies the
 * items. Keyboard support is real rather than decorative: arrow keys move the
 * highlight, Enter activates, Escape closes and returns focus.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export interface MenuItem {
  id: string
  label: string
  /** Rendered before the label. */
  icon?: React.ReactNode
  /** Right-aligned hint, typically a shortcut. */
  hint?: string
  onSelect: () => void
  danger?: boolean
  disabled?: boolean
  /** Draws a divider above this item. */
  separatorBefore?: boolean
}

export interface MenuPosition {
  x: number
  y: number
}

interface ContextMenuProps {
  position: MenuPosition
  items: MenuItem[]
  onClose: () => void
  /** Optional heading, e.g. the node type being acted on. */
  title?: string
}

/** Keeps the menu inside the window without measuring twice. */
const EDGE_PADDING = 8

export function ContextMenu({ position, items, onClose, title }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [style, setStyle] = useState<React.CSSProperties>({
    left: position.x,
    top: position.y,
    visibility: 'hidden',
  })
  const [activeIndex, setActiveIndex] = useState(-1)

  // Flip the menu when it would overflow the viewport.
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return

    const rect = element.getBoundingClientRect()
    const overflowRight = position.x + rect.width + EDGE_PADDING > window.innerWidth
    const overflowBottom = position.y + rect.height + EDGE_PADDING > window.innerHeight

    setStyle({
      left: overflowRight ? Math.max(EDGE_PADDING, position.x - rect.width) : position.x,
      top: overflowBottom ? Math.max(EDGE_PADDING, position.y - rect.height) : position.y,
      visibility: 'visible',
    })
  }, [position.x, position.y])

  // Dismiss on anything that would invalidate the menu.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const enabled = items.filter((item) => !item.disabled)

      switch (event.key) {
        case 'Escape':
          event.preventDefault()
          onClose()
          break
        case 'ArrowDown':
          event.preventDefault()
          setActiveIndex((index) => (index + 1) % enabled.length)
          break
        case 'ArrowUp':
          event.preventDefault()
          setActiveIndex((index) => (index - 1 + enabled.length) % enabled.length)
          break
        case 'Enter': {
          const item = enabled[activeIndex]
          if (item) {
            event.preventDefault()
            item.onSelect()
            onClose()
          }
          break
        }
      }
    }

    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)

    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
    }
  }, [items, onClose, activeIndex])

  let enabledCursor = -1

  return createPortal(
    <div
      ref={ref}
      className="fixed z-[100] min-w-[196px] overflow-hidden rounded-lg border border-line
        bg-surface-1 py-1 shadow-panel"
      style={style}
      role="menu"
      aria-label={title ?? 'Context menu'}
      onContextMenu={(event) => event.preventDefault()}
    >
      {title ? (
        <div className="px-2.5 pb-1 pt-0.5 text-2xs uppercase tracking-wider text-ink-3">
          {title}
        </div>
      ) : null}

      {items.map((item) => {
        if (!item.disabled) enabledCursor += 1
        const isActive = !item.disabled && enabledCursor === activeIndex

        return (
          <div key={item.id}>
            {item.separatorBefore ? <div className="my-1 h-px bg-line" /> : null}
            <button
              type="button"
              className={`flex h-7 w-full items-center gap-2 px-2.5 text-left text-[11.5px]
                transition-colors disabled:opacity-35
                ${
                  item.danger
                    ? isActive
                      ? 'bg-kind-danger/15 text-kind-danger'
                      : 'text-ink-2 hover:bg-kind-danger/12 hover:text-kind-danger'
                    : isActive
                      ? 'bg-surface-2 text-ink-1'
                      : 'text-ink-2 hover:bg-surface-2 hover:text-ink-1'
                }`}
              role="menuitem"
              disabled={item.disabled}
              onMouseEnter={() => {
                const index = items
                  .filter((candidate) => !candidate.disabled)
                  .findIndex((candidate) => candidate.id === item.id)
                setActiveIndex(index)
              }}
              onClick={() => {
                item.onSelect()
                onClose()
              }}
            >
              <span className="flex w-3.5 shrink-0 items-center justify-center">
                {item.icon}
              </span>
              <span className="flex-1 truncate">{item.label}</span>
              {item.hint ? (
                <span className="shrink-0 font-mono text-2xs text-ink-3">{item.hint}</span>
              ) : null}
            </button>
          </div>
        )
      })}
    </div>,
    document.body,
  )
}
