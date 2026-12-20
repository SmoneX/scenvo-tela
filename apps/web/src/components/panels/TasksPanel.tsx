/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Active tasks.
 *
 * What ComfyUI is doing right now, and what it has been asked to do. The panel
 * exists because a clip takes minutes: without it, "did my click register?" has
 * no answer except watching a node's own progress bar.
 */

import { CircleCheck, CircleX, Loader2, ServerCrash, X } from 'lucide-react'

import { useComfyStore } from '@/providers/comfy/comfyStore'
import { cancelGeneration, probe, refreshQueue } from '@/providers/comfy/runtime'
import { useTelaStore } from '@/providers/tela/telaStore'
import { useCanvasStore } from '@/store/canvasStore'
import { useI18n, useUiStore } from '@/store/uiStore'
import { WorkflowSettings } from './WorkflowSettings'

export function TasksPanel() {
  const { t } = useI18n()
  const online = useComfyStore((s) => s.online)
  const url = useComfyStore((s) => s.url)
  const engine = useTelaStore((s) => s.engine)
  const telaUrl = useTelaStore((s) => s.url)
  const viaHost = useTelaStore((s) => s.viaHost)
  const shownUrl = engine === 'tela' ? (viaHost ? 'host /tela → ' + telaUrl.replace(/^https?:\/\//, '') : telaUrl) : url
  const error = useComfyStore((s) => s.error)
  const tasks = useComfyStore((s) => s.tasks)
  const external = useComfyStore((s) => s.external)
  const running = useComfyStore((s) => s.running)
  const pending = useComfyStore((s) => s.pending)
  const clearFinished = useComfyStore((s) => s.clearFinished)
  const setSelection = useCanvasStore((s) => s.setSelection)
  const flowApi = useUiStore((s) => s.flowApi)

  const focusNode = (nodeId: string) => {
    setSelection([nodeId])
    const node = useCanvasStore.getState().doc.nodes.find((entry) => entry.id === nodeId)
    if (!node || !flowApi) return
    const center = {
      x: node.position.x + node.size.width / 2,
      y: node.position.y + node.size.height / 2,
    }
    // Selection alone highlights it; centring makes it findable on a big canvas.
    void center
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 px-2 pb-1.5">
        <span
          className={`h-1.5 w-1.5 rounded-full ${online ? 'bg-success' : 'bg-kind-danger'}`}
        />
        <span className="min-w-0 flex-1 truncate text-[9.5px] text-ink-3" title={shownUrl}>
          {online ? shownUrl.replace(/^https?:\/\//, '') : t('tasks.offline')}
        </span>
        <button
          type="button"
          className="rounded px-1 text-[9px] text-ink-3 hover:text-ink-1"
          onClick={() => void probe()}
        >
          {t('tasks.retry')}
        </button>
        <button
          type="button"
          className="rounded px-1 text-[9px] text-ink-3 hover:text-ink-1"
          onClick={() => void refreshQueue()}
        >
          {t('tasks.refresh')}
        </button>
      </div>

      {!online ? (
        <div className="mx-2 mb-1 flex items-start gap-1.5 rounded border border-line bg-surface-2/50 px-1.5 py-1.5">
          <ServerCrash size={12} className="mt-px shrink-0 text-kind-danger" />
          <span className="text-[9.5px] leading-relaxed text-ink-3">{error ?? t('tasks.offline')}</span>
        </div>
      ) : (
        <p className="px-2 pb-1 text-[9.5px] tabular-nums text-ink-3">
          {t('tasks.queue', { running: running.length, pending: pending.length })}
        </p>
      )}

      {engine === 'comfy' ? <WorkflowSettings /> : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {tasks.length === 0 && external.length === 0 ? (
          <p className="px-1 py-3 text-[10.5px] leading-relaxed text-ink-3">{t('tasks.empty')}</p>
        ) : (
          <>
            {tasks.length > 0 ? (
              <ul className="space-y-1">
                {tasks.map((task) => (
                  <li
                    key={task.promptId}
                    data-task={task.promptId}
                    className="rounded border border-line bg-surface-2/40 px-1.5 py-1"
                  >
                    <div className="flex items-center gap-1.5">
                      {task.status === 'done' ? (
                        <CircleCheck size={11} className="shrink-0 text-success" />
                      ) : task.status === 'failed' ? (
                        <CircleX size={11} className="shrink-0 text-kind-danger" />
                      ) : (
                        <Loader2 size={11} className="shrink-0 animate-spin text-accent" />
                      )}
                      <button
                        type="button"
                        className="nowrap-ellipsis min-w-0 flex-1 text-left text-[10.5px] text-ink-1 hover:text-accent"
                        onClick={() => focusNode(task.nodeId)}
                      >
                        {task.nodeTitle}
                      </button>
                      {task.status === 'queued' || task.status === 'running' ? (
                        <button
                          type="button"
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-ink-3 hover:text-kind-danger"
                          onClick={() => void cancelGeneration(task.promptId)}
                          title={t('action.cancel')}
                          aria-label={t('action.cancel')}
                        >
                          <X size={10} />
                        </button>
                      ) : null}
                    </div>

                    <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-2">
                      <div
                        className={`h-full transition-[width] duration-300 ${
                          task.status === 'failed' ? 'bg-kind-danger' : 'bg-accent'
                        }`}
                        style={{ width: `${Math.round(task.progress * 100)}%` }}
                      />
                    </div>

                    <p className="mt-0.5 flex items-baseline justify-between text-[9px] tabular-nums text-ink-3">
                      <span className="truncate">{task.currentNode ?? t(`video.job.${task.status}`)}</span>
                      <span className="shrink-0">{Math.round(task.progress * 100)}%</span>
                    </p>
                    {task.message ? (
                      <p className="mt-0.5 text-[9px] leading-tight text-kind-danger">{task.message}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}

            {/* Prompts on the ComfyUI queue that this document does not own:
                another browser, another tab, or a run whose project is closed. */}
            {external.length > 0 ? (
              <div className="mt-2" data-external-tasks>
                <p className="px-1 pb-1 text-[9px] uppercase tracking-wide text-ink-3">
                  {t('tasks.external')}
                </p>
                <ul className="space-y-1">
                  {external.map((task) => (
                    <li
                      key={task.promptId}
                      data-external-task={task.promptId}
                      className="rounded border border-dashed border-line bg-surface-2/20 px-1.5 py-1"
                    >
                      <div className="flex items-center gap-1.5">
                        {task.status === 'done' ? (
                          <CircleCheck size={11} className="shrink-0 text-success/70" />
                        ) : task.status === 'failed' ? (
                          <CircleX size={11} className="shrink-0 text-kind-danger/80" />
                        ) : (
                          <Loader2 size={11} className="shrink-0 animate-spin text-accent/80" />
                        )}
                        <span
                          className="nowrap-ellipsis min-w-0 flex-1 text-[10.5px] text-ink-2"
                          title={task.promptId}
                        >
                          {task.nodeTitle}
                        </span>
                        {task.status === 'queued' || task.status === 'running' ? (
                          <button
                            type="button"
                            className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-ink-3 hover:text-kind-danger"
                            onClick={() => void cancelGeneration(task.promptId)}
                            title={t('action.cancel')}
                            aria-label={t('action.cancel')}
                          >
                            <X size={10} />
                          </button>
                        ) : null}
                      </div>

                      {task.status === 'queued' || task.status === 'running' ? (
                        <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-2">
                          <div
                            className="h-full bg-accent/70 transition-[width] duration-300"
                            style={{ width: `${Math.round(task.progress * 100)}%` }}
                          />
                        </div>
                      ) : null}

                      <p className="mt-0.5 flex items-baseline justify-between text-[9px] tabular-nums text-ink-3">
                        <span className="truncate">
                          {task.currentNode ?? t(`video.job.${task.status}`)}
                        </span>
                        <span className="shrink-0">{Math.round(task.progress * 100)}%</span>
                      </p>
                      {task.message ? (
                        <p className="mt-0.5 text-[9px] leading-tight text-kind-danger">
                          {task.message}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        )}
      </div>

      {tasks.some((task) => task.status === 'done' || task.status === 'failed') ? (
        <button
          type="button"
          className="shrink-0 border-t border-line px-2 py-1 text-[9px] text-ink-3 hover:text-ink-1"
          onClick={clearFinished}
        >
          {t('tasks.clear')}
        </button>
      ) : null}
    </div>
  )
}
