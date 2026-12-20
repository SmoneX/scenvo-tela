/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { NodeProps } from '@xyflow/react'
import { Type } from 'lucide-react'

import type { TextNodeData } from '@scenvo/core'

import { NodeShell, useStoreNode } from './NodeShell'
import { useCanvasStore } from '@/store/canvasStore'
import { useI18n } from '@/store/uiStore'

export function TextNode(props: NodeProps) {
  const node = useStoreNode(props.id, 'text')
  const updateNodeData = useCanvasStore((s) => s.updateNodeData)
  const { t } = useI18n()

  const data = (node?.data ?? { text: '' }) as TextNodeData
  const title = node?.title ?? t('node.text')
  const meta = data.text.trim() ? `${data.text.trim().length} chars` : undefined

  return (
    <NodeShell
      rfProps={props}
      nodeType="text"
      title={title}
      icon={<Type size={11} />}
      flush
      meta={meta}
    >
      <textarea
        className="nodrag nowheel h-full w-full resize-none bg-transparent px-2.5 py-2
          text-[12px] leading-[1.65] text-ink-1 placeholder:text-ink-3"
        value={data.text}
        placeholder={t('node.text.placeholder')}
        spellCheck={false}
        onChange={(event) =>
          updateNodeData(
            props.id,
            { text: event.target.value },
            { coalesceKey: `text:${props.id}`, label: 'Edit text' },
          )
        }
      />
    </NodeShell>
  )
}
