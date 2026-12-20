/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pieces the three generating node types share: the reference chips, the job
 * strip under the prompt, and the floating panel frame.
 *
 * Kept out of `VideoNode` once image editing and voice synthesis needed the same
 * chrome. The strips read the same i18n keys the video node always used —
 * "queued", "running", "failed" say the same thing whatever is being generated.
 */

import { ChevronDown, Film, Image as ImageIcon, Loader2, Music, Play, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import type { GenerationJob } from '@scenvo/core'

import type { NodeReference } from '@/lib/references'
import { useCanvasStore } from '@/store/canvasStore'
import { useI18n } from '@/store/uiStore'

import { KIND_COLOR } from './NodeShell'

/** Gap between the node and a floating panel, in CSS pixels. */
const PANEL_GAP = 10

/**
 * The only way into a file dialog from an empty card.
 *
 * Clicking an empty card now opens its workbench, so the upload target has to
 * be explicit. The button keeps `nodrag`: a press that turns into a drag must
 * move the node, not start a file pick.
 */
export function EmptyPickButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n()
  return (
    <button
      type="button"
      data-empty-pick
      className="nodrag rounded border border-line bg-surface-2 px-2.5 py-1 text-[10.5px]
        font-medium text-ink-2 transition-colors hover:border-line-strong hover:bg-surface-3
        hover:text-ink-1"
      onClick={onClick}
    >
      {t('node.upload')}
    </button>
  )
}

export function ReferenceStrip({ references }: { references: NodeReference[] }) {
  if (references.length === 0) return null

  return (
    <div
      data-ref-strip
      className="flex items-center gap-1 overflow-x-auto pb-0.5"
      title={references.map((ref) => ref.token).join(' ')}
    >
      {references.map((ref) => (
        <span
          key={`${ref.nodeId}-${ref.token}`}
          data-ref-chip={`${ref.kind}${ref.index}`}
          title={ref.title}
          className="flex shrink-0 items-center gap-1 rounded border border-line px-1 py-0.5"
        >
          <RefThumb reference={ref} size={18} />
          <span className="text-[9.5px] tabular-nums text-ink-2">{ref.label}</span>
        </span>
      ))}
    </div>
  )
}

export function RefThumb({ reference, size }: { reference: NodeReference; size: number }) {
  const color =
    reference.kind === 'image'
      ? KIND_COLOR.image
      : reference.kind === 'video'
        ? KIND_COLOR.video
        : KIND_COLOR.audio

  if (reference.kind === 'image' && reference.previewUrl) {
    return (
      <img
        src={reference.previewUrl}
        alt=""
        className="shrink-0 rounded-sm object-cover"
        style={{ width: size, height: size }}
        draggable={false}
      />
    )
  }

  const Icon = reference.kind === 'video' ? Film : reference.kind === 'audio' ? Music : ImageIcon

  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-sm"
      style={{ width: size, height: size, background: `${color}26`, color }}
    >
      <Icon size={Math.round(size * 0.55)} />
    </span>
  )
}

export function JobStrip({
  job,
  online,
  percent,
  onCancel,
  onClear,
}: {
  job: GenerationJob
  online: boolean
  /** 0–100 while running, null otherwise. */
  percent: number | null
  onCancel: () => void
  onClear: () => void
}) {
  const { t } = useI18n()

  const tone =
    job.status === 'failed'
      ? 'text-kind-danger'
      : job.status === 'done'
        ? 'text-kind-image'
        : 'text-kind-video'

  const label =
    job.status === 'queued' && !online
      ? t('video.offline')
      : job.status === 'failed'
        ? (job.message ?? t('video.job.failed'))
        : t(`video.job.${job.status}`)

  return (
    <div
      data-job-strip
      data-job-status={job.status}
      className="flex items-center gap-1.5 rounded bg-surface-2/60 px-1.5 py-1"
    >
      {job.status === 'running' || job.status === 'queued' ? (
        <Loader2 size={11} className={`shrink-0 animate-spin ${tone}`} />
      ) : job.status === 'done' ? (
        <Play size={11} className={`shrink-0 ${tone}`} />
      ) : (
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full bg-current ${tone}`} />
      )}
      <span className={`nowrap-ellipsis flex-1 text-[9.5px] ${tone}`}>{label}</span>
      {percent !== null ? (
        <span
          data-job-percent
          className="shrink-0 font-mono text-[10px] tabular-nums text-ink-2"
        >
          {percent}%
        </span>
      ) : null}
      {job.status === 'queued' || job.status === 'running' ? (
        <button
          type="button"
          className="nodrag shrink-0 rounded px-1 text-[9px] text-ink-3 transition-colors hover:text-kind-danger"
          onClick={onCancel}
        >
          {t('action.cancel')}
        </button>
      ) : (
        <button
          type="button"
          className="nodrag shrink-0 rounded p-0.5 text-ink-3 transition-colors hover:text-kind-danger"
          onClick={onClear}
          title={t('video.clearJob')}
          aria-label={t('video.clearJob')}
        >
          <Trash2 size={10} />
        </button>
      )}
    </div>
  )
}

/**
 * A panel that floats beside its node instead of inside it.
 *
 * Opens to the right normally and to the left when the node sits in the
 * right-hand third of the window, which is the case that would otherwise push
 * half the panel off-screen. `placement="below"` pins it under the node
 * instead, centred, for a node whose own shape leaves no room beside it.
 */
export function FloatingPanel({
  title,
  icon,
  onClose,
  width = 288,
  testId,
  nodeId,
  footer,
  placement = 'side',
  children,
}: {
  title: string
  icon: ReactNode
  onClose: () => void
  width?: number
  testId?: string
  /**
   * The node the panel belongs to. With an id in hand the header shows that
   * node's name and a double-click edits it in place — the same name the card
   * carries, so renaming here and renaming on the canvas are one action.
   */
  nodeId?: string
  /**
   * Pinned under the scrolling body. A panel with more settings than fit on
   * screen would otherwise scroll its run button out of reach — which is the one
   * control the panel exists for.
   */
  footer?: ReactNode
  /** Where the panel sits relative to its node. */
  placement?: 'side' | 'below'
  children: ReactNode
}) {
  const { t } = useI18n()
  const root = useRef<HTMLDivElement | null>(null)
  // Which side of the node the panel sits on. Kept separate from the CSS
  // property it maps to: opening to the right means `left: 100%`, so using the
  // placement name as the property name put every panel on the wrong side.
  const [side, setSide] = useState<'left' | 'right'>('right')

  const nodeTitle = useCanvasStore((s) =>
    nodeId ? s.doc.nodes.find((node) => node.id === nodeId)?.title : undefined,
  )
  const setNodeTitle = useCanvasStore((s) => s.setNodeTitle)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  // Escape unmounts the input, and a blur can arrive with it; the flag keeps
  // that trail from committing the name the user just backed out of.
  const cancelled = useRef(false)

  const beginRename = () => {
    if (!nodeId) return
    // An unnamed node shows the panel's own label above; starting from empty
    // keeps that label from becoming the node's name just because Enter was hit.
    cancelled.current = false
    setDraft(nodeTitle ?? '')
    setRenaming(true)
  }

  const commitTitle = () => {
    setRenaming(false)
    if (!nodeId || cancelled.current) {
      cancelled.current = false
      return
    }
    const next = draft.trim()
    if (next !== (nodeTitle ?? '')) setNodeTitle(nodeId, next)
  }

  const cancelRename = () => {
    cancelled.current = true
    setRenaming(false)
  }

  useEffect(() => {
    if (placement === 'below') return

    const anchor = root.current?.parentElement?.getBoundingClientRect()
    if (!anchor) return

    // Measure against the canvas pane rather than the window: with the sidebars
    // open the pane is much narrower, and a panel placed in the window's right
    // half would sit under the inspector.
    const pane = root.current?.closest('.react-flow')?.getBoundingClientRect()
    const rightEdge = pane?.right ?? window.innerWidth
    const leftEdge = pane?.left ?? 0
    const rightRoom = rightEdge - anchor.right - PANEL_GAP
    const leftRoom = anchor.left - leftEdge - PANEL_GAP

    setSide(rightRoom >= width || rightRoom >= leftRoom ? 'right' : 'left')
  }, [width, placement])

  return (
    <div
      ref={root}
      data-media-panel={testId}
      data-panel-placement={placement}
      className="nodrag nowheel absolute z-40 overflow-hidden rounded-lg border border-line
        bg-surface-1 shadow-float"
      style={
        placement === 'below'
          ? {
              top: `calc(100% + ${PANEL_GAP}px)`,
              left: '50%',
              transform: 'translateX(-50%)',
              width,
            }
          : {
              top: 34,
              width,
              ...(side === 'right'
                ? { left: `calc(100% + ${PANEL_GAP}px)` }
                : { right: `calc(100% + ${PANEL_GAP}px)` }),
            }
      }
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <header className="flex h-8 items-center gap-1.5 border-b border-line px-2.5">
        <span className="flex h-4 w-4 items-center justify-center">{icon}</span>
        {renaming ? (
          <input
            autoFocus
            data-panel-title-input
            value={draft}
            placeholder={nodeTitle ? undefined : title}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitTitle}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitTitle()
              if (event.key === 'Escape') cancelRename()
            }}
            className="nodrag h-5 min-w-0 flex-1 rounded bg-surface-2 px-1 text-[11px] font-medium
              text-ink-1 outline-none ring-1 ring-accent/60"
          />
        ) : (
          <span
            data-panel-title
            title={nodeId ? t('panel.renameHint') : undefined}
            onDoubleClick={beginRename}
            className={`nodrag nowrap-ellipsis flex-1 text-[11px] font-medium text-ink-1 ${
              nodeId ? 'cursor-text select-none' : ''
            }`}
          >
            {nodeTitle || title}
          </span>
        )}
        <button
          type="button"
          className="flex h-5 w-5 items-center justify-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink-1"
          onClick={onClose}
          aria-label={t('action.close')}
        >
          <ChevronDown size={12} className="rotate-180" />
        </button>
      </header>
      <div
        className={`overflow-y-auto px-2.5 py-2 ${footer ? 'max-h-[352px]' : 'max-h-[440px]'}`}
      >
        {children}
      </div>
      {footer ? <div className="border-t border-line px-2.5 py-2">{footer}</div> : null}
    </div>
  )
}
