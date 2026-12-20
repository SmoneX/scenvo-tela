/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Bottom status bar.
 *
 * A quiet readout of what is on the canvas, plus the zoom presets. The presets
 * matter more than they look: at 50% you check composition, at 100% you check
 * text fit, at 200% you check a port or a handle.
 */

import { AlertTriangle, Circle, Cpu, HardDrive } from 'lucide-react'
import { useMemo, useState } from 'react'

import { findOrphans } from '@scenvo/core'

import { useComfyStore } from '@/providers/comfy/comfyStore'
import { useTelaStore } from '@/providers/tela/telaStore'
import { useCanvasStore } from '@/store/canvasStore'
import { useProjectStore } from '@/store/projectStore'
import { useI18n, useUiStore } from '@/store/uiStore'

const ZOOM_PRESETS = [0.5, 1, 2]

function formatSize(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  if (mb >= 100) return `${Math.round(mb)} MB`
  if (mb >= 1) return `${mb.toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function formatGb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)}`
}

/**
 * ComfyUI at a glance: reachability, the two queue counts, and how full the
 * card and RAM are.
 *
 * This is the readout someone glances at while a render runs, so it stays to
 * one line of numbers; the left rail's hardware tab carries the details.
 */
function ComfyReadout() {
  const { t } = useI18n()
  const online = useComfyStore((s) => s.online)
  const engine = useTelaStore((s) => s.engine)
  const running = useComfyStore((s) => s.running.length)
  const pending = useComfyStore((s) => s.pending.length)
  const stats = useComfyStore((s) => s.stats)

  const device = stats?.devices[0]
  const vramPercent =
    device && device.vramTotal > 0
      ? Math.round(((device.vramTotal - device.vramFree) / device.vramTotal) * 100)
      : null
  const ramPercent =
    stats && stats.ramTotal > 0
      ? Math.round(((stats.ramTotal - stats.ramFree) / stats.ramTotal) * 100)
      : null

  return (
    <span
      data-status="comfy"
      data-online={online ? 'true' : 'false'}
      className="hidden items-center gap-1.5 md:flex"
      title={t('status.queueHint', { running, pending })}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${online ? 'bg-success' : 'bg-ink-3'}`}
        aria-hidden
      />
      <span className="text-ink-2">{engine === 'tela' ? t('status.tela') : t('status.comfy')}</span>
      <span>{online ? t('status.comfyOnline') : t('status.comfyOffline')}</span>

      {online ? (
        <>
          <span className="tabular-nums">{t('status.running', { count: running })}</span>
          <span className="text-line-strong/60">/</span>
          <span className="tabular-nums">{t('status.queued', { count: pending })}</span>
        </>
      ) : null}

      {online && vramPercent !== null ? (
        <>
          <span className="text-line-strong/60">·</span>
          <span
            data-status="vram"
            className="flex items-center gap-1 tabular-nums"
            title={
              device
                ? t('status.hardwareHint', {
                    used: formatGb(device.vramTotal - device.vramFree),
                    total: formatGb(device.vramTotal),
                    ramUsed: stats ? formatGb(stats.ramTotal - stats.ramFree) : '0',
                    ramTotal: stats ? formatGb(stats.ramTotal) : '0',
                  })
                : undefined
            }
          >
            <Cpu size={9} />
            {t('status.vram', { percent: vramPercent })}
          </span>
          {ramPercent !== null ? (
            <span className="tabular-nums text-ink-3">
              {t('status.ram', { percent: ramPercent })}
            </span>
          ) : null}
        </>
      ) : null}
    </span>
  )
}

export function StatusBar() {
  const { t, locale } = useI18n()
  const doc = useCanvasStore((s) => s.doc)
  const selection = useCanvasStore((s) => s.selection)
  const setSelection = useCanvasStore((s) => s.setSelection)
  const saving = useProjectStore((s) => s.saving)
  const persisted = useProjectStore((s) => s.persisted)
  const usage = useProjectStore((s) => s.usage)
  const lastSavedAt = useCanvasStore((s) => s.lastSavedAt)
  const flowApi = useUiStore((s) => s.flowApi)
  const readOnly = useUiStore((s) => s.readOnly)
  const snapEnabled = useUiStore((s) => s.snapEnabled)
  const [presetsOpen, setPresetsOpen] = useState(false)

  const orphans = useMemo(() => findOrphans(doc), [doc])
  const savedTime = lastSavedAt
    ? new Date(lastSavedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
    : null

  // The viewport lives in the document, so zoom is read straight from it.
  const zoom = Math.round(doc.viewport.zoom * 100)

  return (
    <footer className="flex h-6 shrink-0 items-center gap-2.5 border-t border-line bg-surface-1 px-3 text-2xs text-ink-3">
      <span className="tabular-nums">{t('status.nodesTotal', { count: doc.nodes.length })}</span>
      <span className="text-line-strong/60">·</span>
      <span className="tabular-nums">{t('status.edgesTotal', { count: doc.edges.length })}</span>

      {selection.length > 0 ? (
        <>
          <span className="text-line-strong/60">·</span>
          <span className="text-ink-2 tabular-nums">
            {t('status.selected', { count: selection.length })}
          </span>
        </>
      ) : null}

      {/* Orphans are the nodes that vanish into a large canvas: nothing links to
          them, so no edge leads the eye there. Clicking selects them all. */}
      {orphans.length > 0 ? (
        <>
          <span className="text-line-strong/60">·</span>
          <button
            type="button"
            data-status="orphans"
            className="flex items-center gap-1 rounded px-1 text-ink-2
              transition-colors hover:bg-surface-2 hover:text-ink-1"
            onClick={() => setSelection(orphans.map((n) => n.id))}
            title={t('status.orphansHint')}
          >
            <AlertTriangle size={9} />
            <span className="tabular-nums">{t('status.orphans', { count: orphans.length })}</span>
          </button>
        </>
      ) : null}

      {readOnly ? (
        <>
          <span className="text-line-strong/60">·</span>
          <span className="rounded bg-accent/15 px-1 text-accent">{t('status.readOnly')}</span>
        </>
      ) : null}

      <div className="flex-1" />

      <ComfyReadout />

      <span className="text-line-strong/60">·</span>

      <span className="hidden items-center gap-1 sm:flex">
        <Circle size={5} className="fill-current" />
        {saving
          ? t('app.saving')
          : savedTime
            ? t('status.savedAt', { time: savedTime })
            : t('app.unsaved')}
      </span>

      {usage != null ? (
        <>
          <span className="text-line-strong/60">·</span>
          <span
            data-status="storage"
            data-persisted={persisted ? 'true' : 'false'}
            className={`hidden items-center gap-1 tabular-nums sm:flex ${
              persisted ? '' : 'text-ink-2'
            }`}
            title={persisted ? t('status.storageProtectedHint') : t('status.storageAtRiskHint')}
          >
            <HardDrive size={9} />
            {t('status.storageUsage', { size: formatSize(usage) })}
            <span className="text-line-strong/60">·</span>
            {persisted ? t('status.storageProtected') : t('status.storageAtRisk')}
          </span>
        </>
      ) : null}

      {!snapEnabled ? (
        <>
          <span className="text-line-strong/60">·</span>
          <span>{t('status.snapOff')}</span>
        </>
      ) : null}

      <span className="text-line-strong/60">·</span>

      <button
        type="button"
        className="rounded px-1 transition-colors hover:bg-surface-2 hover:text-ink-1"
        onClick={() => flowApi?.zoomOut()}
        title={t('action.zoomOut')}
        aria-label={t('action.zoomOut')}
      >
        −
      </button>

      <div className="relative">
        <button
          type="button"
          data-status="zoom"
          className="w-11 rounded px-1 text-center tabular-nums transition-colors
            hover:bg-surface-2 hover:text-ink-1"
          onClick={() => setPresetsOpen((open) => !open)}
          title={t('action.zoomIn')}
        >
          {t('status.zoom', { percent: zoom })}
        </button>

        {presetsOpen ? (
          <div
            className="absolute bottom-full left-1/2 z-30 mb-1 -translate-x-1/2 overflow-hidden
              rounded-md border border-line bg-surface-1 py-0.5 shadow-panel"
            role="menu"
          >
            {ZOOM_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                data-zoom-preset={preset}
                className="block w-full whitespace-nowrap px-3 py-1 text-left text-2xs text-ink-2
                  transition-colors hover:bg-surface-2 hover:text-ink-1"
                onClick={() => {
                  setPresetsOpen(false)
                  flowApi?.zoomTo(preset)
                }}
              >
                {Math.round(preset * 100)}%
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <button
        type="button"
        className="rounded px-1 transition-colors hover:bg-surface-2 hover:text-ink-1"
        onClick={() => flowApi?.zoomIn()}
        title={t('action.zoomIn')}
        aria-label={t('action.zoomIn')}
      >
        +
      </button>
      <button
        type="button"
        data-status="fit"
        className="rounded px-1 transition-colors hover:bg-surface-2 hover:text-ink-1"
        onClick={() => flowApi?.fitView({ padding: 0.18, duration: 240 })}
        title={t('action.fitView')}
        aria-label={t('action.fitView')}
      >
        ⤢
      </button>
    </footer>
  )
}
