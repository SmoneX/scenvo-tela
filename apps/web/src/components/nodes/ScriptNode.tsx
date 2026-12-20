/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Script node — the shot list.
 *
 * A shot list is the one artefact that every video project has, so it gets a
 * first-class editor rather than a generic table. Fields mirror what a director
 * writes on paper: number, scene, frame description, shot size, camera move,
 * dialogue and intended duration.
 */

import type { NodeProps } from '@xyflow/react'
import { ChevronDown, ChevronUp, Clapperboard, GripVertical, Plus, Trash2 } from 'lucide-react'

import type { ScriptNodeData, Shot } from '@scenvo/core'

import { NodeShell, useStoreNode } from './NodeShell'
import { useCanvasStore } from '@/store/canvasStore'
import { useI18n } from '@/store/uiStore'
import { useState } from 'react'

const SHOT_SIZES = [
  'Extreme wide',
  'Wide',
  'Medium',
  'Close-up',
  'Extreme close-up',
  'Over the shoulder',
  'Insert',
]

export function ScriptNode(props: NodeProps) {
  const node = useStoreNode(props.id, 'script')
  const addShot = useCanvasStore((s) => s.addShot)
  const updateShot = useCanvasStore((s) => s.updateShot)
  const removeShot = useCanvasStore((s) => s.removeShot)
  const moveShot = useCanvasStore((s) => s.moveShot)
  const reorderShot = useCanvasStore((s) => s.reorderShot)
  const updateNodeData = useCanvasStore((s) => s.updateNodeData)
  const { t } = useI18n()

  const data = (node?.data ?? { synopsis: '', shots: [] }) as ScriptNodeData
  const totalDuration = data.shots.reduce((sum, shot) => sum + (shot.duration || 0), 0)
  const meta =
    data.shots.length > 0
      ? `${t('node.badge.shots', { count: data.shots.length })} · ${Math.round(totalDuration)}s`
      : undefined

  return (
    <NodeShell
        rfProps={props}
        nodeType="script"
        title={node?.title ?? t('node.script')}
        icon={<Clapperboard size={11} />}
        flush
        meta={meta}
        headerRight={
          <span className="text-2xs text-ink-3">
            {data.shots.length} · {t('script.totalDuration', { seconds: Math.round(totalDuration) })}
          </span>
        }
      >
        <div className="flex h-full flex-col">
          {/* Synopsis ------------------------------------------------- */}
          <textarea
            className="nodrag nowheel mx-2.5 mt-2 h-[46px] shrink-0 resize-none rounded-md
              border border-line bg-surface-2/50 px-2 py-1.5 text-[11.5px] leading-[1.5]
              text-ink-1 placeholder:text-ink-3 focus:border-kind-script/60"
            value={data.synopsis}
            placeholder={t('script.synopsisPlaceholder')}
            spellCheck={false}
            onChange={(event) =>
              updateNodeData(
                props.id,
                { synopsis: event.target.value },
                { coalesceKey: `synopsis:${props.id}`, label: 'Edit synopsis' },
              )
            }
          />

          {/* Shot list ------------------------------------------------- */}
          <div className="nowheel mt-2 min-h-0 flex-1 overflow-y-auto px-2.5 pb-2 scrollbar-thin">
            {data.shots.length === 0 ? (
              <div className="flex h-full min-h-[80px] flex-col items-center justify-center gap-1 text-center">
                <span className="text-[11.5px] text-ink-3">{t('node.script.emptyShots')}</span>
              </div>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {data.shots.map((shot, index) => (
                  <ShotRow
                    key={shot.id}
                    shot={shot}
                    index={index}
                    total={data.shots.length}
                    onPatch={(patch) => updateShot(props.id, shot.id, patch)}
                    onRemove={() => removeShot(props.id, shot.id)}
                    onMove={(delta) => moveShot(props.id, shot.id, delta)}
                    onReorder={(from, to) => reorderShot(props.id, from, to)}
                  />
                ))}
              </ul>
            )}
          </div>

          {/* Footer ---------------------------------------------------- */}
          <div className="shrink-0 border-t border-line px-2.5 py-1.5">
            <button
              type="button"
              className="nodrag flex h-7 w-full items-center justify-center gap-1 rounded-md
                border border-dashed border-line-strong text-[11.5px] text-ink-2
                transition-colors hover:border-kind-script/70 hover:text-kind-script"
              onClick={() => addShot(props.id)}
            >
              <Plus size={11} />
              {t('script.addShot')}
            </button>
          </div>
        </div>
      </NodeShell>
  )
}

interface ShotRowProps {
  shot: Shot
  index: number
  total: number
  onPatch: (patch: Partial<Shot>) => void
  onRemove: () => void
  onMove: (delta: number) => void
  /** Reorders by moving this row to another row's index. */
  onReorder: (from: number, to: number) => void
}

function ShotRow({
  shot,
  index,
  total,
  onPatch,
  onRemove,
  onMove,
  onReorder,
}: ShotRowProps) {
  const { t } = useI18n()
  const [dragOver, setDragOver] = useState(false)

  return (
    <li
      // HTML5 drag is enough here: shots are reordered inside a single list, so
      // there is no cross-window or cross-list case to handle.
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData('application/scenvo-shot', String(index))
        event.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setDragOver(false)
        const from = Number(event.dataTransfer.getData('application/scenvo-shot'))
        if (Number.isNaN(from) || from === index) return
        onReorder(from, index)
      }}
      className={`group/shot rounded-md border p-1.5 transition-colors ${
        dragOver
          ? 'border-kind-script bg-kind-script/10'
          : 'border-line bg-surface-2/40 hover:border-line-strong'
      }`}
      title={t('script.dragRow')}
    >
      <div className="flex items-center gap-1">
        <GripVertical
          size={10}
          className="shrink-0 cursor-grab text-ink-3/60 group-hover/shot:text-ink-3"
          aria-hidden
        />

        <input
          className="nodrag w-9 shrink-0 rounded bg-kind-script/15 px-1 py-0.5 text-center
            text-2xs font-medium text-kind-script focus:ring-1 focus:ring-kind-script/50"
          value={shot.number}
          onChange={(event) => onPatch({ number: event.target.value })}
          aria-label={t('script.shotNumber')}
        />

        <input
          className="nodrag min-w-0 flex-1 rounded bg-transparent px-1 py-0.5 text-[11.5px]
            text-ink-1 placeholder:text-ink-3 focus:bg-surface-1"
          value={shot.scene}
          placeholder={t('script.scene')}
          onChange={(event) => onPatch({ scene: event.target.value })}
          aria-label={t('script.scene')}
        />

        <Divider />

        <select
          className="nodrag h-5 shrink-0 cursor-pointer rounded bg-transparent px-0.5 text-2xs text-ink-2"
          value={shot.shotSize}
          onChange={(event) => onPatch({ shotSize: event.target.value })}
          aria-label={t('script.shotSize')}
        >
          {SHOT_SIZES.map((size) => (
            <option key={size} value={size} className="bg-surface-1">
              {size}
            </option>
          ))}
        </select>

        <Divider />

        <input
          type="number"
          className="nodrag w-9 shrink-0 rounded bg-transparent px-0.5 text-right text-2xs
            text-ink-2 focus:bg-surface-1"
          value={shot.duration}
          min={0}
          step={0.5}
          onChange={(event) => onPatch({ duration: Number(event.target.value) || 0 })}
          aria-label={t('node.duration')}
        />
        <span className="shrink-0 text-2xs text-ink-3">{t('node.seconds')}</span>
      </div>

      <input
        className="nodrag mt-1 w-full rounded bg-transparent px-1 py-0.5 text-[11.5px]
          text-ink-2 placeholder:text-ink-3 focus:bg-surface-1"
        value={shot.description}
        placeholder={t('script.description')}
        onChange={(event) => onPatch({ description: event.target.value })}
        aria-label={t('script.description')}
      />

      {shot.dialogue ? null : (
        <input
          className="nodrag mt-0.5 w-full rounded bg-transparent px-1 py-0.5 text-2xs italic
            text-ink-3 placeholder:text-ink-3 focus:bg-surface-1"
          value={shot.dialogue}
          placeholder={t('script.dialogue')}
          onChange={(event) => onPatch({ dialogue: event.target.value })}
          aria-label={t('script.dialogue')}
        />
      )}

      {/* Row actions appear on hover to keep the list quiet at rest. */}
      <div className="mt-1 hidden items-center justify-end gap-0.5 group-hover/shot:flex">
        <RowButton
          label={t('script.moveUp')}
          disabled={index === 0}
          onClick={() => onMove(-1)}
          icon={<ChevronUp size={10} />}
        />
        <RowButton
          label={t('script.moveDown')}
          disabled={index === total - 1}
          onClick={() => onMove(1)}
          icon={<ChevronDown size={10} />}
        />
        <RowButton
          label={t('script.removeShot')}
          onClick={onRemove}
          icon={<Trash2 size={10} />}
          danger
        />
      </div>
    </li>
  )
}

function Divider() {
  return <span className="h-3 w-px shrink-0 bg-line" aria-hidden />
}

function RowButton({
  label,
  onClick,
  icon,
  disabled,
  danger,
}: {
  label: string
  onClick: () => void
  icon: React.ReactNode
  disabled?: boolean
  danger?: boolean
}) {
  return (
    <button
      type="button"
      className={`nodrag flex h-4.5 w-4.5 items-center justify-center rounded px-1
        transition-colors disabled:opacity-30
        ${danger ? 'text-ink-3 hover:bg-kind-danger/15 hover:text-kind-danger' : 'text-ink-3 hover:bg-surface-3 hover:text-ink-1'}`}
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
    >
      {icon}
    </button>
  )
}
