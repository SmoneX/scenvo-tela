/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Empty-state guidance drawn over the canvas. Pointer events pass through so
 * the user can still pan, marquee and double-click underneath it.
 */

import { Sparkles } from 'lucide-react'

import { useCanvasStore } from '@/store/canvasStore'
import { useI18n } from '@/store/uiStore'

export function CanvasOverlay() {
  const nodeCount = useCanvasStore((s) => s.doc.nodes.length)
  const { t } = useI18n()

  if (nodeCount > 0) return null

  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <div className="animate-fade-in flex flex-col items-center gap-2 text-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface-1/80">
          <Sparkles size={18} className="text-ink-3" />
        </div>
        <p className="text-[13px] font-medium text-ink-2">{t('empty.title')}</p>
        <p className="max-w-[260px] text-[11.5px] leading-relaxed text-ink-3">
          {t('empty.hint')}
        </p>
        <p className="mt-1 text-2xs text-ink-3/80">{t('empty.shortcuts')}</p>
      </div>
    </div>
  )
}
