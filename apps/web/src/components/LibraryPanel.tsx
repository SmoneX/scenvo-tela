/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Left rail.
 *
 * A floating icon rail, not a docked column: the canvas is the product, so the
 * chrome lives on top of it and folds away. Four tabs, in the order work
 * happens: build the graph, reuse an asset, watch the queue, check the GPU.
 * Clicking the active tab closes the flyout, so the canvas can be one click
 * wider without losing the rail.
 *
 * The flyout keeps the inner components the docked panel had; only the frame
 * moved. The open tab is transient UI state — it is not persisted, because
 * reopening on the tab you left a week ago is rarely what you want.
 */

import {
  Boxes,
  Clapperboard,
  Cpu,
  Film,
  Image as ImageIcon,
  ListChecks,
  Music,
  Plus,
  Trash2,
  Type,
  X,
} from 'lucide-react'
import { useRef, useState } from 'react'

import { NODE_SPECS, type NodeType } from '@scenvo/core'

import { KIND_COLOR } from './nodes/NodeShell'
import { AssetsPanel } from './panels/AssetsPanel'
import { HardwarePanel } from './panels/HardwarePanel'
import { TasksPanel } from './panels/TasksPanel'
import { useComfyStore } from '@/providers/comfy/comfyStore'
import { useCanvasStore } from '@/store/canvasStore'
import { useProjectStore } from '@/store/projectStore'
import { useI18n, useUiStore } from '@/store/uiStore'

type Tab = 'nodes' | 'assets' | 'tasks' | 'hardware'

const TABS: { id: Tab; icon: typeof Type; label: Parameters<ReturnType<typeof useI18n>['t']>[0] }[] = [
  { id: 'nodes', icon: Boxes, label: 'tab.nodes' },
  { id: 'assets', icon: ImageIcon, label: 'tab.assets' },
  { id: 'tasks', icon: ListChecks, label: 'tab.tasks' },
  { id: 'hardware', icon: Cpu, label: 'tab.hardware' },
]

const PALETTE: { type: NodeType; icon: typeof Type; label: Parameters<ReturnType<typeof useI18n>['t']>[0] }[] = [
  { type: 'text', icon: Type, label: 'node.text' },
  { type: 'image', icon: ImageIcon, label: 'node.image' },
  { type: 'video', icon: Film, label: 'node.video' },
  { type: 'audio', icon: Music, label: 'node.audio' },
  { type: 'script', icon: Clapperboard, label: 'node.script' },
]

export function LibraryPanel() {
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>('nodes')
  // The rail is the resting state; the flyout covers the canvas, so it waits for
  // a click on a tab instead of being there on every fresh window.
  const [flyoutOpen, setFlyoutOpen] = useState(false)
  const flyoutRef = useRef<HTMLElement>(null)
  const online = useComfyStore((s) => s.online)
  const activeTasks = useComfyStore(
    (s) =>
      s.tasks.filter((task) => task.status === 'queued' || task.status === 'running').length +
      s.external.filter((task) => task.status === 'queued' || task.status === 'running').length,
  )
  const addNode = useCanvasStore((s) => s.addNode)
  const flowApi = useUiStore((s) => s.flowApi)
  const pushToast = useUiStore((s) => s.pushToast)

  const projects = useProjectStore((s) => s.projects)
  const activeId = useCanvasStore((s) => s.doc.meta.id)
  const openProject = useProjectStore((s) => s.openProject)
  const createProject = useProjectStore((s) => s.createProject)
  const removeProject = useProjectStore((s) => s.removeProject)

  const activeTab = TABS.find((entry) => entry.id === tab) ?? TABS[0]!
  const ActiveIcon = activeTab.icon

  const selectTab = (id: Tab) => {
    if (id === tab) {
      setFlyoutOpen((open) => !open)
      return
    }
    setTab(id)
    setFlyoutOpen(true)
  }

  /**
   * Centres a new node in the part of the canvas the flyout does not cover.
   * The window centre would also count the top and status bars, and on a narrow
   * window it would drop the node straight underneath the flyout.
   */
  const createAtCenter = (type: NodeType) => {
    const size = NODE_SPECS[type].size
    const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
    const covered = flyoutOpen ? (flyoutRef.current?.getBoundingClientRect().right ?? 0) : 0
    const left = pane ? Math.max(pane.left, covered) : 0
    const center =
      flowApi && pane
        ? flowApi.screenToFlowPosition({
            x: left + (pane.right - left) / 2,
            y: pane.top + pane.height / 2,
          })
        : { x: 0, y: 0 }
    addNode(type, {
      x: Math.round(center.x - size.width / 2),
      y: Math.round(center.y - size.height / 2),
    })
  }

  return (
    <div className="pointer-events-none absolute inset-y-0 left-0 z-30 flex items-center gap-2 p-3">
      <nav
        aria-label={t('panel.library')}
        className="pointer-events-auto flex shrink-0 flex-col items-center gap-0.5 rounded-2xl
          border border-line bg-surface-1/90 p-1.5 shadow-[0_24px_60px_-32px_rgba(0,0,0,.95)]
          backdrop-blur-md"
      >
        <button
          type="button"
          onClick={() => {
            setTab('nodes')
            setFlyoutOpen(true)
          }}
          className="mb-1 flex h-8 w-8 items-center justify-center rounded-full bg-ink-1 text-surface-0
            transition-transform hover:scale-105 active:scale-95"
          title={t('menu.addNode')}
          aria-label={t('menu.addNode')}
        >
          <Plus size={15} strokeWidth={2.5} />
        </button>

        <span aria-hidden className="mb-1 h-px w-4 bg-line" />

        {TABS.map(({ id, icon: Icon, label }) => {
          const active = flyoutOpen && tab === id
          return (
            <button
              key={id}
              type="button"
              data-tab={id}
              aria-pressed={active}
              aria-label={t(label)}
              className={`group relative flex h-8 w-8 items-center justify-center rounded-xl
                transition-colors ${
                  active
                    ? 'bg-surface-3 text-ink-1'
                    : 'text-ink-3 hover:bg-surface-2 hover:text-ink-1'
                }`}
              onClick={() => selectTab(id)}
            >
              <Icon size={15} />

              {id === 'tasks' && activeTasks > 0 ? (
                <span
                  className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent"
                  aria-hidden
                />
              ) : null}

              {/* Labels only while the flyout is shut: once it is open the
                  header already names the panel. */}
              {!flyoutOpen ? (
                <span
                  className="pointer-events-none absolute left-[calc(100%+10px)] top-1/2 z-10
                    -translate-y-1/2 whitespace-nowrap rounded-md border border-line bg-surface-2
                    px-2 py-1 text-[10.5px] leading-none text-ink-1 opacity-0 shadow-lg
                    transition-opacity delay-150 group-hover:opacity-100"
                  role="tooltip"
                >
                  {t(label)}
                </span>
              ) : null}
            </button>
          )
        })}
      </nav>

      {flyoutOpen ? (
        <section
          ref={flyoutRef}
          aria-label={t(activeTab.label)}
          className="pointer-events-auto flex w-[132px] min-w-0 flex-col overflow-hidden
            rounded-2xl border border-line bg-surface-1/95 shadow-[0_28px_70px_-36px_rgba(0,0,0,.95)]
            backdrop-blur-md"
          style={{ height: 'min(480px, 100%)' }}
        >
          <header className="flex h-9 shrink-0 items-center gap-1.5 border-b border-line px-2">
            <ActiveIcon size={12} className="text-ink-3" />
            <span className="flex-1 text-[11px] font-medium text-ink-2">
              {t(activeTab.label)}
            </span>
            <button
              type="button"
              className="flex h-5 w-5 items-center justify-center rounded text-ink-3
                transition-colors hover:bg-surface-2 hover:text-ink-1"
              onClick={() => setFlyoutOpen(false)}
              title={t('action.close')}
              aria-label={t('action.close')}
            >
              <X size={12} />
            </button>
          </header>

          {tab === 'nodes' ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="p-2">
                <SectionLabel>{t('panel.library')}</SectionLabel>

                <div className="mt-1.5 flex flex-col gap-0.5">
                  {PALETTE.map(({ type, icon: Icon, label }) => (
                    <button
                      key={type}
                      type="button"
                      draggable
                      data-palette={type}
                      onDragStart={(event) => {
                        event.dataTransfer.setData('application/scenvo-node', type)
                        event.dataTransfer.effectAllowed = 'copy'
                      }}
                      onClick={() => createAtCenter(type)}
                      className="group flex h-7 cursor-grab items-center gap-1.5 rounded-md border
                        border-line bg-surface-2/40 px-1.5 text-left transition-colors
                        hover:border-line-strong hover:bg-surface-2 active:cursor-grabbing"
                      title={`${t(label)} — drag onto the canvas`}
                    >
                      <Icon size={12} className="shrink-0" style={{ color: KIND_COLOR[type] }} />
                      <span className="nowrap-ellipsis text-[11px] text-ink-2 group-hover:text-ink-1">
                        {t(label)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="mx-2 h-px bg-line" />

              <div className="flex min-h-0 flex-1 flex-col p-2">
                <div className="flex items-center justify-between">
                  <SectionLabel>{t('panel.projects')}</SectionLabel>
                  <button
                    type="button"
                    className="flex h-5 w-5 items-center justify-center rounded text-ink-3
                      transition-colors hover:bg-surface-2 hover:text-ink-1"
                    onClick={() => {
                      void createProject(t('app.untitled'))
                      pushToast(t('toast.projectCreated'), 'success')
                    }}
                    title={t('project.new')}
                    aria-label={t('project.new')}
                  >
                    <Plus size={12} />
                  </button>
                </div>

                <div className="nowheel mt-1.5 min-h-0 flex-1 space-y-0.5 overflow-y-auto scrollbar-thin">
                  {projects.length === 0 ? (
                    <p className="px-1 py-3 text-2xs text-ink-3">{t('project.empty')}</p>
                  ) : (
                    projects.map((project) => (
                      <div
                        key={project.id}
                        className={`group flex items-center gap-1 rounded-md px-1.5 py-1.5 transition-colors ${
                          project.id === activeId
                            ? 'bg-surface-2 text-ink-1'
                            : 'text-ink-2 hover:bg-surface-2'
                        }`}
                      >
                        <button
                          type="button"
                          className="min-w-0 flex-1 text-left"
                          onClick={() => void openProject(project.id)}
                          title={project.name}
                        >
                          <span className="nowrap-ellipsis block text-[11.5px]">{project.name}</span>
                          <span className="text-2xs text-ink-3">
                            {project.nodeCount} · {relativeTime(project.updatedAt)}
                          </span>
                        </button>

                        <button
                          type="button"
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-3
                            opacity-0 transition-all hover:bg-kind-danger/15 hover:text-kind-danger
                            group-hover:opacity-100"
                          onClick={() => {
                            if (window.confirm(t('confirm.deleteProject', { name: project.name }))) {
                              void removeProject(project.id).then(() =>
                                pushToast(t('toast.projectDeleted'), 'success'),
                              )
                            }
                          }}
                          title={t('project.delete')}
                          aria-label={t('project.delete')}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {tab === 'assets' ? (
            <div className="flex min-h-0 flex-1 flex-col pt-2">
              <AssetsPanel />
            </div>
          ) : null}

          {tab === 'tasks' ? (
            <div className="flex min-h-0 flex-1 flex-col pt-2">
              <TasksPanel />
            </div>
          ) : null}

          {tab === 'hardware' ? (
            <div className="flex min-h-0 flex-1 flex-col pt-2">
              <HardwarePanel />
            </div>
          ) : null}

          {tab === 'tasks' ? (
            <p className="shrink-0 border-t border-line px-3 py-1 text-[9px] text-ink-3">
              {online ? t('tasks.connected') : t('tasks.offline')}
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-2xs font-medium uppercase tracking-wider text-ink-3">{children}</span>
  )
}

/** Compact "time ago" so the project list stays one line per entry. */
function relativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp
  const minutes = Math.floor(diff / 60000)

  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  return `${Math.floor(days / 30)}mo`
}
