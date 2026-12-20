/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Global keyboard handling.
 *
 * Shortcuts are ignored while the user is typing in a field, otherwise Ctrl+A
 * in a textarea would select the whole canvas.
 */

import { useEffect } from 'react'

import { hydrateMediaPreviews } from '@/lib/hydrate'
import { useCanvasStore } from '@/store/canvasStore'
import { useProjectStore } from '@/store/projectStore'
import { useUiStore } from '@/store/uiStore'

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  )
}

export function useShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const store = useCanvasStore.getState()
      const ui = useUiStore.getState()
      const mod = event.ctrlKey || event.metaKey
      const typing = isTypingTarget(event.target)

      // Escape always clears selection, even from a field.
      if (mod && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        ui.setSearchOpen(true)
        return
      }

      if (event.key === 'Escape') {
        if (typing) return
        store.clearSelection()
        return
      }

      // Arrow keys nudge the selection. Shift makes the step larger, the way
      // every design tool behaves.
      if (!typing && event.key.startsWith('Arrow')) {
        if (store.selection.length === 0) return
        event.preventDefault()
        const step = event.shiftKey ? 16 : 1
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
        store.nudgeNodes(store.selection, dx, dy)
        return
      }

      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void useProjectStore.getState().saveCurrent()
        return
      }

      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) store.redo()
        else store.undo()
        return
      }

      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        store.redo()
        return
      }

      // Remaining shortcuts are suppressed while typing.
      if (typing) return

      if (mod && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        store.selectAllNodes()
        return
      }

      if (mod && event.key.toLowerCase() === 'c') {
        event.preventDefault()
        if (store.selection.length > 0) {
          const count = store.copyNodes(store.selection)
          if (count > 0) ui.pushToast(`Copied ${count} node(s)`, 'success')
        }
        return
      }

      if (mod && event.key.toLowerCase() === 'v') {
        event.preventDefault()
        const at = ui.flowApi
          ? ui.flowApi.screenToFlowPosition({
              x: window.innerWidth / 2,
              y: window.innerHeight / 2,
            })
          : undefined
        const pasted = store.pasteNodes(at)
        if (pasted.length === 0) {
          ui.pushToast('Nothing to paste', 'info')
        } else {
          // Each pasted node gets its own object URL; see hydrateMediaPreviews.
          void hydrateMediaPreviews(pasted)
        }
        return
      }

      if (mod && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        if (store.selection.length > 0) {
          const copies = store.duplicateNodes(store.selection, 'below')
          void hydrateMediaPreviews(copies)
        }
        return
      }

      if (mod && event.key.toLowerCase() === 'g') {
        event.preventDefault()
        store.groupSelection()
        return
      }

      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (store.selection.length > 0) {
          event.preventDefault()
          store.removeNodes(store.selection)
          ui.pushToast(`Deleted ${store.selection.length} node(s)`, 'info')
        }
        return
      }

      if (event.key === '1' && event.shiftKey) {
        event.preventDefault()
        ui.flowApi?.fitView({ padding: 0.18, duration: 240 })
        return
      }

      if (event.key.toLowerCase() === 't' && !mod && !event.altKey) {
        const center = ui.flowApi
          ? ui.flowApi.screenToFlowPosition({
              x: window.innerWidth / 2,
              y: window.innerHeight / 2,
            })
          : { x: 0, y: 0 }
        event.preventDefault()
        store.addNode('text', { x: Math.round(center.x - 150), y: Math.round(center.y - 100) })
        return
      }

      if (event.key === '=' || event.key === '+') {
        ui.flowApi?.zoomIn()
        return
      }

      if (event.key === '-' || event.key === '_') {
        ui.flowApi?.zoomOut()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
