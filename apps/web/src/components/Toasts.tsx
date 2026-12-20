/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Transient notifications. Toasts stack bottom-centre so they never cover the
 * toolbar or the inspector.
 */

import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'

import { useUiStore, type ToastKind } from '@/store/uiStore'

const ICONS: Record<ToastKind, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  error: AlertCircle,
}

const COLORS: Record<ToastKind, string> = {
  info: 'text-accent',
  success: 'text-success',
  error: 'text-kind-danger',
}

export function Toasts() {
  const toasts = useUiStore((s) => s.toasts)
  const dismiss = useUiStore((s) => s.dismissToast)

  if (toasts.length === 0) return null

  return (
    <div className="pointer-events-none absolute bottom-10 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-1.5">
      {toasts.map((toast) => {
        const Icon = ICONS[toast.kind]
        return (
          <div
            key={toast.id}
            className="animate-fade-in pointer-events-auto flex max-w-[420px] items-start gap-2
              rounded-lg border border-line bg-surface-1 px-3 py-2 shadow-panel"
          >
            <Icon size={13} className={`mt-0.5 shrink-0 ${COLORS[toast.kind]}`} />
            <span className="text-[11.5px] leading-relaxed text-ink-1">{toast.message}</span>
            <button
              type="button"
              className="ml-1 shrink-0 rounded p-0.5 text-ink-3 transition-colors hover:text-ink-1"
              onClick={() => dismiss(toast.id)}
              aria-label="Dismiss"
            >
              <X size={11} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
