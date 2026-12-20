/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Keyboard shortcut reference. The list is derived from one table so the dialog
 * and the handler cannot drift apart.
 */

import { X } from 'lucide-react'
import { useEffect } from 'react'

import type { MessageKey } from '@/i18n/messages'
import { useI18n, useUiStore } from '@/store/uiStore'

interface Shortcut {
  action: MessageKey
  keys: MessageKey
}

const SHORTCUTS: Shortcut[] = [
  { action: 'help.pan', keys: 'help.panKey' },
  { action: 'help.zoom', keys: 'help.zoomKey' },
  { action: 'help.multiselect', keys: 'help.multiselectKey' },
  { action: 'help.addText', keys: 'help.addTextKey' },
  { action: 'help.undo', keys: 'help.undoKey' },
  { action: 'help.redo', keys: 'help.redoKey' },
  { action: 'help.duplicate', keys: 'help.duplicateKey' },
  { action: 'help.group', keys: 'help.groupKey' },
  { action: 'help.selectAll', keys: 'help.selectAllKey' },
  { action: 'help.delete', keys: 'help.deleteKey' },
  { action: 'help.fit', keys: 'help.fitKey' },
]

export function HelpDialog() {
  const { t } = useI18n()
  const open = useUiStore((s) => s.helpOpen)
  const setOpen = useUiStore((s) => s.setHelpOpen)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])

  if (!open) return null

  return (
    <div
      className="absolute inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[1px]"
      onClick={() => setOpen(false)}
      role="presentation"
    >
      <div
        className="animate-fade-in w-[420px] rounded-xl border border-line bg-surface-1 shadow-panel"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('help.title')}
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-medium text-ink-1">{t('help.title')}</h2>
          <button
            type="button"
            className="rounded p-1 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink-1"
            onClick={() => setOpen(false)}
            aria-label={t('help.close')}
          >
            <X size={13} />
          </button>
        </div>

        <dl className="divide-y divide-line px-4 py-1">
          {SHORTCUTS.map(({ action, keys }) => (
            <div key={action} className="flex items-center justify-between py-1.5">
              <dt className="text-[11.5px] text-ink-2">{t(action)}</dt>
              <dd>
                <kbd className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-2xs text-ink-2">
                  {t(keys)}
                </kbd>
              </dd>
            </div>
          ))}
        </dl>

        <div className="border-t border-line px-4 py-2.5">
          <p className="text-2xs leading-relaxed text-ink-3">
            Scenvo stores projects in this browser. Export to <code>.scv</code> to move a project
            to another machine or keep it in version control.
          </p>
        </div>
      </div>
    </div>
  )
}
