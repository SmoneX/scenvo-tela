/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Node navigator.
 *
 * Steps through every node in reading order with the arrow keys or the buttons.
 * The counter tells you where you are in the sequence, which matters when the
 * job is "check all twelve keyframes" rather than "find one thing".
 */

import { ChevronDown, ChevronUp, Crosshair } from 'lucide-react'
import { useEffect, useMemo } from 'react'

import { useCanvasStore } from '@/store/canvasStore'
import { useI18n, useUiStore } from '@/store/uiStore'

/**
 * Reading order: top-to-bottom, then left-to-right.
 *
 * The sort must not depend on what is currently selected — a sequence that
 * reshuffles mid-walk is worse than no sequence at all.
 */
function readingOrder(
  nodes: { id: string; type: string; position: { x: number; y: number } }[],
): string[] {
  return nodes
    .filter((node) => node.type !== 'group')
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
    .map((node) => node.id)
}

export function NodeNavigator() {
  const { t } = useI18n()
  const nodes = useCanvasStore((s) => s.doc.nodes)
  const selection = useCanvasStore((s) => s.selection)
  const setSelection = useCanvasStore((s) => s.setSelection)
  const flowApi = useUiStore((s) => s.flowApi)

  const activeId = selection.length === 1 ? selection[0] : undefined

  const order = useMemo(() => readingOrder(nodes), [nodes])
  const index = activeId ? order.indexOf(activeId) : -1

  const step = (delta: number) => {
    if (order.length === 0) return

    // With nothing selected, "next" starts at the first node rather than
    // failing silently.
    const nextIndex =
      index === -1
        ? delta > 0
          ? 0
          : order.length - 1
        : (index + delta + order.length) % order.length

    const id = order[nextIndex]
    if (!id) return
    setSelection([id])
    flowApi?.fitView({ padding: 0.6, duration: 220 })
  }

  // Only offered once there is a sequence worth stepping through.
  if (order.length < 2) return null

  return (
    <div className="pointer-events-auto flex items-center gap-0.5 rounded-md border border-line
      bg-surface-1/92 px-0.5 py-0.5 shadow-float backdrop-blur">
      <button
        type="button"
        className="flex h-5 w-5 items-center justify-center rounded text-ink-2
          transition-colors hover:bg-surface-2 hover:text-ink-1"
        onClick={() => step(-1)}
        title={t('action.prevNode')}
        aria-label={t('action.prevNode')}
      >
        <ChevronUp size={12} />
      </button>

      <button
        type="button"
        data-nav-counter
        className="min-w-[46px] rounded px-1 text-2xs tabular-nums text-ink-2
          transition-colors hover:bg-surface-2 hover:text-ink-1"
        onClick={() => {
          if (activeId) flowApi?.fitView({ padding: 0.1, duration: 280 })
        }}
        title={t('menu.locate')}
      >
        {index === -1 ? `— / ${order.length}` : `${index + 1} / ${order.length}`}
      </button>

      <button
        type="button"
        className="flex h-5 w-5 items-center justify-center rounded text-ink-2
          transition-colors hover:bg-surface-2 hover:text-ink-1"
        onClick={() => step(1)}
        title={t('action.nextNode')}
        aria-label={t('action.nextNode')}
      >
        <ChevronDown size={12} />
      </button>

      {activeId ? (
        <button
          type="button"
          className="flex h-5 w-5 items-center justify-center rounded text-ink-2
            transition-colors hover:bg-surface-2 hover:text-ink-1"
          onClick={() => flowApi?.fitView({ padding: 0.08, duration: 280 })}
          title={t('menu.focus')}
          aria-label={t('menu.focus')}
        >
          <Crosshair size={11} />
        </button>
      ) : null}
    </div>
  )
}

/**
 * Binds `[` and `]` to node stepping.
 *
 * Registered separately from the main shortcut hook so the navigator owns its
 * own keys and the dispatcher stays readable.
 */
export function useNodeStepping(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return
      }

      if (event.key !== '[' && event.key !== ']') return
      if (event.ctrlKey || event.metaKey || event.altKey) return

      const store = useCanvasStore.getState()
      const ui = useUiStore.getState()
      const order = readingOrder(store.doc.nodes)
      if (order.length === 0) return

      const current = store.selection.length === 1 ? store.selection[0] : undefined
      const index = current ? order.indexOf(current) : -1
      const delta = event.key === ']' ? 1 : -1
      const nextIndex =
        index === -1 ? 0 : (index + delta + order.length) % order.length

      const id = order[nextIndex]
      if (!id) return

      event.preventDefault()
      store.setSelection([id])
      ui.flowApi?.fitView({ padding: 0.6, duration: 220 })
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
