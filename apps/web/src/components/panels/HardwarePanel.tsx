/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Hardware.
 *
 * ComfyUI already reports VRAM and RAM through `/system_stats`; the point of
 * showing it here is to answer the question a stuck generation raises — is it
 * working, or has it run out of memory? A 24GB card rendering H3 sits near the
 * ceiling, so "6% free" is normal and "0.2GB free" is a warning.
 */

import { Cpu, MemoryStick } from 'lucide-react'

import { useComfyStore } from '@/providers/comfy/comfyStore'

const GB = 1024 ** 3

function formatGb(bytes: number): string {
  return `${(bytes / GB).toFixed(1)}`
}

export function HardwarePanel() {
  const stats = useComfyStore((s) => s.stats)
  const online = useComfyStore((s) => s.online)
  const running = useComfyStore((s) => s.running)

  if (!online || !stats) {
    return (
      <div className="flex-1 px-2 py-3 text-[10.5px] leading-relaxed text-ink-3">
        ComfyUI is not connected, so there is nothing to report.
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
      {stats.devices.map((device) => {
        const used = device.vramTotal - device.vramFree
        const ratio = device.vramTotal > 0 ? used / device.vramTotal : 0
        return (
          <div key={device.name} data-device={device.name}>
            <div className="mb-1 flex items-center gap-1.5">
              <Cpu size={11} className="shrink-0 text-ink-2" />
              <span className="nowrap-ellipsis flex-1 text-[10px] text-ink-1" title={device.name}>
                {device.name.replace(/^cuda:\d+\s*/, '')}
              </span>
            </div>

            <Bar ratio={ratio} danger={ratio > 0.96} label="VRAM" />

            <p className="mt-0.5 flex justify-between text-[9px] tabular-nums text-ink-3">
              <span>
                {formatGb(used)} / {formatGb(device.vramTotal)} GB
              </span>
              <span>{formatGb(device.vramFree)} GB free</span>
            </p>
          </div>
        )
      })}

      <div className="mt-1 border-t border-line pt-2">
        <div className="mb-1 flex items-center gap-1.5">
          <MemoryStick size={11} className="shrink-0 text-kind-text" />
          <span className="flex-1 text-[10px] text-ink-1">System RAM</span>
        </div>
        <Bar
          ratio={stats.ramTotal > 0 ? (stats.ramTotal - stats.ramFree) / stats.ramTotal : 0}
          danger={false}
          label="RAM"
        />
        <p className="mt-0.5 flex justify-between text-[9px] tabular-nums text-ink-3">
          <span>
            {formatGb(stats.ramTotal - stats.ramFree)} / {formatGb(stats.ramTotal)} GB
          </span>
          <span>{formatGb(stats.ramFree)} GB free</span>
        </p>
      </div>

      <dl className="mt-1 border-t border-line pt-2 text-[9px] tabular-nums text-ink-3">
        <div className="flex justify-between">
          <dt>ComfyUI</dt>
          <dd>{stats.comfyVersion}</dd>
        </div>
        <div className="flex justify-between">
          <dt>Python</dt>
          <dd className="truncate pl-2">{stats.pythonVersion}</dd>
        </div>
        <div className="flex justify-between">
          <dt>Active jobs</dt>
          <dd>{running.length}</dd>
        </div>
      </dl>
    </div>
  )
}

function Bar({ ratio, danger, label }: { ratio: number; danger: boolean; label: string }) {
  const percent = Math.round(Math.max(0, Math.min(1, ratio)) * 100)
  return (
    <div
      className="h-1.5 overflow-hidden rounded-full bg-surface-2"
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={`h-full transition-[width] duration-500 ${danger ? 'bg-kind-danger' : 'bg-accent'}`}
        style={{ width: `${percent}%` }}
      />
    </div>
  )
}
