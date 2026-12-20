/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Group frame. Rendered behind its children and never connects to anything;
 * it exists to keep a cluster of nodes visually together and to let a whole
 * stage be moved as a unit.
 */

import { NodeResizer, type NodeProps } from '@xyflow/react'
import { FolderOpen } from 'lucide-react'

import type { GroupNodeData } from '@scenvo/core'

import { useStoreNode } from './NodeShell'
import { useCanvasStore } from '@/store/canvasStore'
import { useI18n } from '@/store/uiStore'

export function GroupNode(props: NodeProps) {
  const node = useStoreNode(props.id, 'group')
  const setNodeTitle = useCanvasStore((s) => s.setNodeTitle)
  const ungroup = useCanvasStore((s) => s.ungroup)
  const { t } = useI18n()

  const data = (node?.data ?? { label: 'Group' }) as GroupNodeData
  const selected = Boolean(props.selected)
  const accent = data.color ?? '#707278'

  return (
    <>
      <NodeResizer
        isVisible={selected}
        minWidth={160}
        minHeight={120}
        lineStyle={{ borderWidth: 0 }}
        handleStyle={{
          width: 9,
          height: 9,
          borderRadius: 2,
          background: accent,
          border: '1.5px solid var(--surface-1)',
        }}
      />

      <div
        className="scenvo-node flex h-full w-full flex-col rounded-xl"
        style={{
          background: selected ? `${accent}14` : `${accent}0A`,
          border: `1px ${selected ? 'solid' : 'dashed'} ${selected ? accent : `${accent}80`}`,
        }}
      >
        <div className="flex h-8 shrink-0 items-center gap-1.5 px-2.5">
          <FolderOpen size={11} style={{ color: accent }} />
          <input
            className="nodrag min-w-0 flex-1 rounded bg-transparent px-1 py-0.5 text-[11.5px]
              font-medium text-ink-2 focus:bg-surface-1 focus:text-ink-1"
            value={data.label}
            onChange={(event) => setNodeTitle(props.id, event.target.value)}
            aria-label="Group label"
          />
          {selected ? (
            <button
              type="button"
              className="nodrag rounded px-1.5 py-0.5 text-2xs text-ink-3
                transition-colors hover:bg-surface-3 hover:text-ink-1"
              onClick={() => ungroup(props.id)}
            >
              {t('action.ungroup')}
            </button>
          ) : null}
        </div>
      </div>
    </>
  )
}
