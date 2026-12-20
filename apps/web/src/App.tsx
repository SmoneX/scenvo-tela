/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect } from 'react'

import { createDocument } from '@scenvo/core'

import { ArrangeBar } from '@/components/ArrangeBar'
import { Canvas } from '@/components/Canvas'
import { HelpDialog } from '@/components/HelpDialog'
import { HostDialog } from '@/components/panels/HostDialog'
import { Inspector } from '@/components/Inspector'
import { LibraryPanel } from '@/components/LibraryPanel'
import { NodeNavigator, useNodeStepping } from '@/components/NodeNavigator'
import { ResizeHandle } from '@/components/ResizeHandle'
import { SearchPalette } from '@/components/SearchPalette'
import { StatusBar } from '@/components/StatusBar'
import { Toasts } from '@/components/Toasts'
import { TopBar } from '@/components/TopBar'
import { useShortcuts } from '@/hooks/useShortcuts'
import { listProjects, putProject } from '@/lib/db'
import {
  compactLegacyAudioNodes,
  fitLegacyImageNodes,
  hydrateMediaPreviews,
  squareLegacyNodes,
} from '@/lib/hydrate'
import { broadcastTasks, subscribeTabMessages } from '@/lib/tabSync'
import { useCanvasStore } from '@/store/canvasStore'
import { useComfyStore } from '@/providers/comfy/comfyStore'
import { reconcile, startMonitoring, stopMonitoring } from '@/providers/comfy/runtime'
import { useTelaStore } from '@/providers/tela/telaStore'
import { startAutosave, useProjectStore } from '@/store/projectStore'
import { applyTheme, useI18n, useUiStore } from '@/store/uiStore'

export function App() {
  const theme = useUiStore((s) => s.theme)
  const inspectorOpen = useUiStore((s) => s.inspectorOpen)
  const libraryOpen = useUiStore((s) => s.libraryOpen)
  const inspectorWidth = useUiStore((s) => s.inspectorWidth)
  const setInspectorWidth = useUiStore((s) => s.setInspectorWidth)
  const pushToast = useUiStore((s) => s.pushToast)
  const engine = useTelaStore((s) => s.engine)
  const { t } = useI18n()

  useShortcuts()
  useNodeStepping()

  // Reachability and queue are polled once, at the app level: a component-level
  // poll would restart on every tab switch and duplicate the subscription. The
  // engine choice is a dependency so switching ComfyUI <-> tela starts the
  // matching monitor rather than leaving the old one running.
  useEffect(() => {
    stopMonitoring()
    startMonitoring()
    return () => stopMonitoring()
  }, [engine])

  // A project opened after a reload may still have a queued prompt running on the
  // server. Reattach to it rather than showing a node stuck at "queued" forever.
  useEffect(() => {
    void reconcile()
  }, [engine])

  // Theme is applied to <html> so the CSS variables used by Tailwind resolve.
  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  // Autosave runs for the whole session; the cleanup cancels a pending write.
  useEffect(() => startAutosave(), [])

  // Ask for persistent storage so the browser cannot evict local projects under
  // disk pressure. Chrome may decline until the site has engagement, so the
  // first interaction is a second attempt; the status bar mirrors the result.
  useEffect(() => {
    void useProjectStore.getState().protectStorage()
    const retry = () => {
      void useProjectStore.getState().protectStorage()
    }
    window.addEventListener('pointerdown', retry, { once: true })
    return () => window.removeEventListener('pointerdown', retry)
  }, [])

  /**
   * Mirrors this tab's tasks to other tabs.
   *
   * A render keeps producing progress after the tab that started it loses
   * focus; without this the other tab's panel would sit at whatever it last
   * loaded. The channel helper throttles to four messages a second.
   */
  useEffect(() => {
    let last = useComfyStore.getState().tasks
    return useComfyStore.subscribe((state) => {
      if (state.tasks === last) return
      last = state.tasks
      broadcastTasks(state.tasks)
    })
  }, [])

  /**
   * Follows the other tab.
   *
   * A save elsewhere reloads this tab from the copy on disk — but only when
   * nothing is unsaved here, because last-write-wins is the wrong answer for
   * two people typing in one document. Live task updates are applied quietly
   * so this tab does not autosave job progress it does not own.
   */
  useEffect(() => {
    return subscribeTabMessages((message) => {
      if (message.type === 'doc-saved') {
        const canvas = useCanvasStore.getState()
        if (canvas.doc.meta.id !== message.projectId || canvas.dirty) return
        void useProjectStore
          .getState()
          .openProject(message.projectId)
          .then((opened) => {
            if (opened) void hydrateMediaPreviews()
          })
        return
      }

      useComfyStore.getState().mergeTasks(message.tasks)
      const canvas = useCanvasStore.getState()
      for (const task of message.tasks) {
        const node = canvas.doc.nodes.find(
          (entry) =>
            (entry.data as { job?: { promptId?: string } }).job?.promptId === task.promptId,
        )
        if (!node) continue
        canvas.patchJob(
          node.id,
          {
            status: task.status,
            progress: task.progress,
            currentNode: task.currentNode,
            message: task.message,
          },
          { quiet: true },
        )
      }
    })
  }, [])

  /**
   * Reconnect media whenever a project becomes the open one.
   *
   * Preview URLs are per-session, so a document that arrived from disk or from
   * IndexedDB has dead ones. Watching the open project id — rather than poking
   * this from every call site that can load a document — keeps the rule in one
   * place: open a project, get its pictures back.
   */
  useEffect(() => {
    let cancelled = false

    const reconnect = (projectId: string) => {
      // Sizes first: a document written before the audio node was compacted,
      // before image nodes took their picture's shape, or before every default
      // became square still carries an old default, and the point of those
      // changes is that those nodes are the wrong size to leave as they were.
      compactLegacyAudioNodes()
      fitLegacyImageNodes()
      squareLegacyNodes()

      void hydrateMediaPreviews().catch((error: Error) => {
        if (!cancelled) pushToast(`Could not reconnect media: ${error.message}`, 'error')
      })
      return projectId
    }

    reconnect(useCanvasStore.getState().doc.meta.id)

    const unsubscribe = useCanvasStore.subscribe((state, previous) => {
      if (state.doc.meta.id === previous.doc.meta.id) return
      reconnect(state.doc.meta.id)
    })

    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [pushToast])

  // Open the most recent project on first load, or create one to start from.
  useEffect(() => {
    let cancelled = false

    const boot = async () => {
      const projectStore = useProjectStore.getState()
      await projectStore.refresh()
      if (cancelled) return

      const projects = await listProjects()
      if (cancelled) return

      if (projects.length > 0 && projects[0]) {
        useCanvasStore.getState().loadDocument(projects[0].doc, projects[0].id)
        return
      }

      // First run: a fresh document, persisted immediately so a refresh does
      // not lose it.
      const doc = createDocument(t('app.untitled'))
      useCanvasStore.getState().loadDocument(doc, doc.meta.id)
      await putProject({
        id: doc.meta.id,
        name: doc.meta.name,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        doc,
      })
      await useProjectStore.getState().refresh()
    }

    void boot().catch((error: Error) => {
      pushToast(`Could not load local projects: ${error.message}`, 'error')
    })

    return () => {
      cancelled = true
    }
  }, [pushToast, t])

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-surface-0">
      <TopBar />

      <div className="flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1">
          <Canvas
            onUnsupportedDrop={(fileName) =>
              pushToast(`Unsupported file type: ${fileName}`, 'error')
            }
          />
          {/* Chrome floats over the canvas: the rail is a viewport control, not
              a column, so it must not push the graph sideways. */}
          {libraryOpen ? <LibraryPanel /> : null}
          <ArrangeBar />
          <div className="pointer-events-none absolute bottom-3 left-3 z-20">
            <NodeNavigator />
          </div>
          <SearchPalette />
          <Toasts />
          <HelpDialog />
          <HostDialog />
        </main>

        {inspectorOpen ? (
          <>
            <ResizeHandle
              side="right"
              width={inspectorWidth}
              onResize={setInspectorWidth}
              label={t('panel.inspector')}
            />
            <div style={{ width: inspectorWidth }} className="flex min-h-0 shrink-0">
              <Inspector />
            </div>
          </>
        ) : null}
      </div>

      <StatusBar />
    </div>
  )
}
