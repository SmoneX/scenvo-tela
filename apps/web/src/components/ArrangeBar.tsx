/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Floating arrange bar.
 *
 * Appears only when two or more nodes are selected, carrying what a group of
 * nodes is usually selected for: a cascading stack, a group, and four layouts.
 * Per-edge alignment is not repeated here — it reads as a wall of
 * indistinguishable glyphs at this size, and the canvas menu already offers it.
 */

import {
  ArrowDown,
  ArrowRight,
  ChevronDown,
  FolderPlus,
  Layers,
  LayoutGrid,
  MousePointer2,
  Ungroup,
  Wand2,
} from 'lucide-react'
import { useEffect, useRef, useState, type ComponentType } from 'react'

import { useCanvasStore, type ArrangeMode } from '@/store/canvasStore'
import { useI18n } from '@/store/uiStore'


const LAYOUTS: {
  mode: ArrangeMode
  labelKey: Parameters<ReturnType<typeof useI18n>['t']>[0]
  icon: ComponentType<{ size?: number | string; className?: string }>
}[] = [
  { mode: 'grid', labelKey: 'layout.grid', icon: LayoutGrid },
  { mode: 'smart', labelKey: 'layout.smart', icon: Wand2 },
  { mode: 'row', labelKey: 'layout.row', icon: ArrowRight },
  { mode: 'column', labelKey: 'layout.column', icon: ArrowDown },
]

type Menu = 'group' | 'layout' | null

export function ArrangeBar() {
  const { t } = useI18n()
  const doc = useCanvasStore((s) => s.doc)
  const selection = useCanvasStore((s) => s.selection)
  const arrangeSelection = useCanvasStore((s) => s.arrangeSelection)
  const groupSelection = useCanvasStore((s) => s.groupSelection)
  const ungroup = useCanvasStore((s) => s.ungroup)

  const [menu, setMenu] = useState<Menu>(null)
  const barRef = useRef<HTMLDivElement>(null)

  // A click anywhere else dismisses the open menu. Capture phase, so the menu
  // closes before the click reaches a node and selects it.
  useEffect(() => {
    if (!menu) return
    const onDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) setMenu(null)
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [menu])

  if (selection.length < 2) return null

  const selectedGroups = selection.filter(
    (id) => doc.nodes.find((node) => node.id === id)?.type === 'group',
  )

  const arrange = (mode: ArrangeMode) => {
    arrangeSelection(selection, mode)
    setMenu(null)
  }

  return (
    <div
      ref={barRef}
      className="pointer-events-auto absolute left-1/2 top-[62px] z-20 flex -translate-x-1/2
        items-center gap-0.5 rounded-xl border border-line bg-surface-1/95 px-1.5 py-1
        shadow-panel backdrop-blur-md"
      role="toolbar"
      aria-label={t('toolbar.arrange')}
    >
      <span
        data-arrange-count
        className="flex h-6 items-center gap-1 rounded-md bg-surface-2 px-1.5 text-[10.5px]
          font-medium tabular-nums text-ink-2"
      >
        <MousePointer2 size={11} />
        {t('toolbar.selected', { count: selection.length })}
      </span>

      <BarDivider />

      <button
        type="button"
        data-action="arrange-stack"
        className={TOOL}
        title={t('toolbar.stack')}
        onClick={() => arrange('stack')}
      >
        <Layers size={13} />
        {t('toolbar.stack')}
      </button>

      <div className="relative">
        <button
          type="button"
          data-action="arrange-group"
          aria-expanded={menu === 'group'}
          className={`${TOOL} ${menu === 'group' ? 'bg-surface-2 text-ink-1' : ''}`}
          onClick={() => setMenu(menu === 'group' ? null : 'group')}
          title={t('toolbar.group')}
        >
          <FolderPlus size={13} />
          {t('toolbar.group')}
          <ChevronDown size={11} className="opacity-60" />
        </button>

        {menu === 'group' ? (
          <div
            className="absolute left-0 top-full z-30 mt-1 w-36 overflow-hidden rounded-lg border
              border-line bg-surface-1 py-1 shadow-panel"
            role="menu"
          >
            <MenuItem
              icon={FolderPlus}
              label={t('action.group')}
              onClick={() => {
                setMenu(null)
                groupSelection()
              }}
            />
            <MenuItem
              icon={Ungroup}
              label={t('action.ungroup')}
              disabled={selectedGroups.length === 0}
              onClick={() => {
                setMenu(null)
                for (const id of selectedGroups) ungroup(id)
              }}
            />
          </div>
        ) : null}
      </div>

      <div className="relative">
        <button
          type="button"
          data-action="arrange-layout"
          aria-expanded={menu === 'layout'}
          className={`${TOOL} ${menu === 'layout' ? 'bg-surface-2 text-ink-1' : ''}`}
          onClick={() => setMenu(menu === 'layout' ? null : 'layout')}
          title={t('toolbar.layout')}
        >
          <LayoutGrid size={13} />
          {t('toolbar.layout')}
          <ChevronDown size={11} className="opacity-60" />
        </button>

        {menu === 'layout' ? (
          <div
            className="absolute left-0 top-full z-30 mt-1 w-36 overflow-hidden rounded-lg border
              border-line bg-surface-1 py-1 shadow-panel"
            role="menu"
          >
            {LAYOUTS.map(({ mode, labelKey, icon: Icon }) => (
              <MenuItem
                key={mode}
                icon={Icon}
                label={t(labelKey)}
                onClick={() => arrange(mode)}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}

const TOOL =
  'flex h-6 items-center gap-1 rounded-md px-1.5 text-[10.5px] text-ink-2 transition-colors ' +
  'hover:bg-surface-2 hover:text-ink-1'

function BarDivider() {
  return <span aria-hidden className="mx-0.5 h-4 w-px bg-line" />
}

function MenuItem({
  icon: Icon,
  label,
  disabled = false,
  onClick,
}: {
  icon: ComponentType<{ size?: number | string; className?: string }>
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[10.5px]
        text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink-1
        disabled:opacity-30 disabled:hover:bg-transparent"
      onClick={onClick}
    >
      <Icon size={12} className="shrink-0" />
      {label}
    </button>
  )
}
