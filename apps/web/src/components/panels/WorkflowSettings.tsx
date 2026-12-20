/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Per-kind workflow import.
 *
 * Imported graphs belong to the person running ComfyUI; the built-in H3 preset
 * is the one convenience copy shipped with Scenvo-tela. This panel is where
 * they enter Scenvo: one API-format JSON per node kind, validated against the
 * same contract the runtime uses before it is saved.
 */

import { ChevronDown, FileJson, Upload, X } from 'lucide-react'
import { useRef, useState } from 'react'

import {
  MINIMAX_H3_TEMPLATE,
  MINIMAX_H3_TEMPLATE_FILE,
} from '@/providers/comfy/minimaxH3Template'
import { validateWorkflow } from '@/providers/comfy/workflowContract'
import {
  MAX_WORKFLOW_BYTES,
  WORKFLOW_KINDS,
  useWorkflowStore,
  type WorkflowKind,
} from '@/providers/comfy/workflowStore'
import { useI18n, useUiStore } from '@/store/uiStore'

export function WorkflowSettings() {
  const { t } = useI18n()
  const pushToast = useUiStore((s) => s.pushToast)
  const workflows = useWorkflowStore((s) => s.workflows)
  const setWorkflow = useWorkflowStore((s) => s.setWorkflow)
  const clearWorkflow = useWorkflowStore((s) => s.clearWorkflow)

  const [open, setOpen] = useState(() =>
    WORKFLOW_KINDS.some((kind) => !useWorkflowStore.getState().workflows[kind]),
  )
  const [pendingKind, setPendingKind] = useState<WorkflowKind | null>(null)
  const [error, setError] = useState<{ kind: WorkflowKind; message: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const kindLabels: Record<WorkflowKind, string> = {
    video: t('node.video'),
    image: t('node.image'),
    audio: t('node.audio'),
  }

  const configured = WORKFLOW_KINDS.filter((kind) => workflows[kind]).length

  const pick = (kind: WorkflowKind) => {
    setError(null)
    setPendingKind(kind)
    fileRef.current?.click()
  }

  const onFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    const kind = pendingKind
    input.value = ''
    setPendingKind(null)
    if (!file || !kind) return

    try {
      if (!/\.json$/i.test(file.name)) throw new Error(t('tasks.workflowNotJson'))
      if (file.size > MAX_WORKFLOW_BYTES) {
        throw new Error(
          t('tasks.workflowTooLarge', { mb: Math.round(MAX_WORKFLOW_BYTES / 1024 / 1024) }),
        )
      }

      const graph = validateWorkflow(kind, JSON.parse(await file.text()) as unknown)
      setWorkflow(kind, { graph, fileName: file.name, importedAt: Date.now() })
      setError(null)
      pushToast(t('tasks.workflowImported', { kind: kindLabels[kind] }), 'success')
    } catch (caught) {
      setError({
        kind,
        message: caught instanceof Error ? caught.message : String(caught),
      })
      setOpen(true)
    }
  }

  const loadBundledVideo = () => {
    try {
      const graph = validateWorkflow('video', MINIMAX_H3_TEMPLATE)
      setWorkflow('video', { graph, fileName: MINIMAX_H3_TEMPLATE_FILE, importedAt: Date.now() })
      setError(null)
      pushToast(t('tasks.workflowImported', { kind: kindLabels.video }), 'success')
    } catch (caught) {
      setError({
        kind: 'video',
        message: caught instanceof Error ? caught.message : String(caught),
      })
      setOpen(true)
    }
  }

  const clear = (kind: WorkflowKind) => {
    try {
      clearWorkflow(kind)
      if (error?.kind === kind) setError(null)
      pushToast(t('tasks.workflowCleared', { kind: kindLabels[kind] }), 'success')
    } catch (caught) {
      setError({
        kind,
        message: caught instanceof Error ? caught.message : String(caught),
      })
      setOpen(true)
    }
  }

  return (
    <div className="mx-2 mb-1.5 rounded border border-line bg-surface-2/30">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-1.5 py-1 text-left"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <FileJson size={10} className="shrink-0 text-ink-3" />
        <span className="min-w-0 flex-1 text-[9.5px] text-ink-2">{t('tasks.workflows')}</span>
        <span className="text-[9px] tabular-nums text-ink-3">
          {configured}/{WORKFLOW_KINDS.length}
        </span>
        <ChevronDown
          size={10}
          className={`shrink-0 text-ink-3 transition-transform ${open ? '' : '-rotate-90'}`}
        />
      </button>

      {open ? (
        <div className="px-1.5 pb-1.5">
          <p className="pb-1 text-[8.5px] leading-relaxed text-ink-3">
            {t('tasks.workflowsHint')}
          </p>

          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(event) => void onFile(event)}
          />

          <ul className="space-y-1">
            {WORKFLOW_KINDS.map((kind) => {
              const record = workflows[kind]
              const failed = error?.kind === kind
              return (
                <li key={kind} data-workflow={kind}>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        record ? 'bg-success' : 'bg-ink-3/50'
                      }`}
                      aria-hidden
                    />
                    <span className="w-6 shrink-0 text-[9px] text-ink-3">
                      {kindLabels[kind]}
                    </span>
                    <span
                      className={`nowrap-ellipsis min-w-0 flex-1 text-[9.5px] ${
                        record ? 'text-ink-2' : 'text-ink-3'
                      }`}
                      title={record?.fileName}
                    >
                      {record ? record.fileName : t('tasks.workflowMissing')}
                    </span>
                    {kind === 'video' ? (
                      <button
                        type="button"
                        data-workflow-bundled="video"
                        className="shrink-0 rounded px-1 py-0.5 text-[8.5px] text-accent hover:bg-accent/10"
                        onClick={loadBundledVideo}
                        title={t('tasks.workflowBundledHint')}
                      >
                        {t('tasks.workflowBundled')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-[8.5px]
                        text-accent hover:bg-accent/10"
                      onClick={() => pick(kind)}
                    >
                      <Upload size={8} />
                      {record ? t('tasks.workflowReplace') : t('tasks.workflowImport')}
                    </button>
                    {record ? (
                      <button
                        type="button"
                        className="flex h-4 w-4 shrink-0 items-center justify-center rounded
                          text-ink-3 hover:text-kind-danger"
                        onClick={() => clear(kind)}
                        title={t('tasks.workflowClear')}
                        aria-label={t('tasks.workflowClear')}
                      >
                        <X size={9} />
                      </button>
                    ) : null}
                  </div>
                  {failed ? (
                    <p className="ml-3 mt-0.5 text-[8.5px] leading-tight text-kind-danger">
                      {t('error.importFailed', { message: error?.message ?? '' })}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </div>
  )
}
