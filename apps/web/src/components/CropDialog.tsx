/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Crop editor.
 *
 * Opens over the whole window rather than inside the node: an image node is a
 * few hundred pixels wide, which is not enough room to place a crop handle
 * accurately. The dialog keeps the source picture at its natural aspect and only
 * ever talks in normalised coordinates, so what you frame here is exactly what
 * `cropBlobToFile` will blit.
 */

import { Crop, Loader2, RotateCcw, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import {
  CROP_RATIOS,
  clampCrop,
  cropAspect,
  dragCropCorner,
  fitAspectInside,
  isFullCrop,
  type CropCorner,
  type CropRect,
} from '@scenvo/core'

import { useElementSize } from '@/hooks/useElementSize'

export interface CropDialogProps {
  open: boolean
  imageUrl: string
  imageWidth: number
  imageHeight: number
  initialCrop?: CropRect
  busy?: boolean
  onCancel: () => void
  /** Keeps the crop non-destructively on the node. */
  onApply: (crop: CropRect) => void
  /** Writes the crop to a new asset and a new node. */
  onProduce: (crop: CropRect) => void
}

interface DragState {
  mode: 'move' | 'corner'
  corner?: CropCorner
  startX: number
  startY: number
  origin: CropRect
}

export function CropDialog({
  open,
  imageUrl,
  imageWidth,
  imageHeight,
  initialCrop,
  busy = false,
  onCancel,
  onApply,
  onProduce,
}: CropDialogProps) {
  const [crop, setCrop] = useState<CropRect>(
    () => initialCrop ?? { x: 0, y: 0, width: 1, height: 1 },
  )
  const [ratioId, setRatioId] = useState('free')
  const [wrapRef, wrap] = useElementSize<HTMLDivElement>()
  const drag = useRef<DragState | null>(null)

  // Reset whenever the dialog is opened for a different node.
  useEffect(() => {
    if (!open) return
    setCrop(initialCrop ? clampCrop(initialCrop) : { x: 0, y: 0, width: 1, height: 1 })
    setRatioId('free')
  }, [open, initialCrop])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onCancel])

  // The picture is letterboxed inside the available area, so crop coordinates
  // can be mapped to the pointer without guessing at the layout.
  const safeW = Math.max(1, imageWidth)
  const safeH = Math.max(1, imageHeight)
  const scale =
    wrap.width > 0 && wrap.height > 0
      ? Math.min(wrap.width / safeW, wrap.height / safeH)
      : 0
  const dispW = safeW * scale
  const dispH = safeH * scale
  const offsetX = Math.max(0, (wrap.width - dispW) / 2)
  const offsetY = Math.max(0, (wrap.height - dispH) / 2)

  const toNormalised = useCallback(
    (clientX: number, clientY: number, node: HTMLElement) => {
      const rect = node.getBoundingClientRect()
      return {
        x: (clientX - rect.left - offsetX) / (dispW || 1),
        y: (clientY - rect.top - offsetY) / (dispH || 1),
      }
    },
    [offsetX, offsetY, dispW, dispH],
  )

  const activeAspect =
    CROP_RATIOS.find((ratio) => ratio.id === ratioId)?.value ?? null

  const beginMove = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    drag.current = {
      mode: 'move',
      startX: event.clientX,
      startY: event.clientY,
      origin: crop,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const beginCorner = (corner: CropCorner) => (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    drag.current = {
      mode: 'corner',
      corner,
      startX: event.clientX,
      startY: event.clientY,
      origin: crop,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = drag.current
    if (!state) return

    if (state.mode === 'move') {
      const dx = (event.clientX - state.startX) / (dispW || 1)
      const dy = (event.clientY - state.startY) / (dispH || 1)
      setCrop(
        clampCrop({
          ...state.origin,
          x: state.origin.x + dx,
          y: state.origin.y + dy,
        }),
      )
      return
    }

    const pointer = toNormalised(event.clientX, event.clientY, event.currentTarget)
    setCrop(
      dragCropCorner(state.origin, state.corner as CropCorner, pointer, {
        aspect: activeAspect,
        imageWidth: safeW,
        imageHeight: safeH,
      }),
    )
  }

  const endDrag = () => {
    drag.current = null
  }

  const chooseRatio = (id: string, value: number | null) => {
    setRatioId(id)
    if (value === null) {
      setCrop(clampCrop(crop))
      return
    }
    setCrop(fitAspectInside(crop, value, safeW, safeH))
  }

  if (!open) return null

  const outW = Math.max(1, Math.round(crop.width * safeW))
  const outH = Math.max(1, Math.round(crop.height * safeH))
  const outAspect = cropAspect(crop, safeW, safeH)

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel()
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Crop image"
      data-crop-dialog
    >
      <div className="flex max-h-full w-full max-w-[920px] flex-col overflow-hidden rounded-xl border border-line bg-surface-1 shadow-float">
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
          <Crop size={14} className="text-kind-image" />
          <span className="flex-1 text-[12.5px] font-medium text-ink-1">
            Crop
          </span>
          <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10.5px] tabular-nums text-ink-2">
            {outW} × {outH} · {outAspect.toFixed(3)}
          </span>
          <button
            type="button"
            className="flex h-6 w-6 items-center justify-center rounded text-ink-2 hover:bg-surface-2 hover:text-ink-1"
            onClick={onCancel}
            disabled={busy}
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </header>

        <div ref={wrapRef} className="relative h-[52vh] min-h-[260px] w-full bg-black/40">
          <div
            className="absolute select-none"
            style={{ left: offsetX, top: offsetY, width: dispW, height: dispH }}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <img
              src={imageUrl}
              alt=""
              className="pointer-events-none absolute inset-0 h-full w-full"
              draggable={false}
            />

            {/* Everything outside the crop is dimmed by four bands, which keeps
                the selected region at full brightness without a second image. */}
            <div className="pointer-events-none absolute inset-0">
              <div
                className="absolute bg-black/60"
                style={{ left: 0, top: 0, right: 0, height: crop.y * dispH }}
              />
              <div
                className="absolute bg-black/60"
                style={{
                  left: 0,
                  top: (crop.y + crop.height) * dispH,
                  right: 0,
                  bottom: 0,
                }}
              />
              <div
                className="absolute bg-black/60"
                style={{
                  left: 0,
                  top: crop.y * dispH,
                  width: crop.x * dispW,
                  height: crop.height * dispH,
                }}
              />
              <div
                className="absolute bg-black/60"
                style={{
                  left: (crop.x + crop.width) * dispW,
                  top: crop.y * dispH,
                  right: 0,
                  height: crop.height * dispH,
                }}
              />
            </div>

            <div
              className="absolute cursor-move border border-white/90"
              style={{
                left: crop.x * dispW,
                top: crop.y * dispH,
                width: crop.width * dispW,
                height: crop.height * dispH,
                boxShadow: '0 0 0 1px rgba(0,0,0,.45)',
              }}
              onPointerDown={beginMove}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
            >
              {/* Thirds, the one grid every editor puts in a crop box. */}
              <div className="pointer-events-none absolute inset-0">
                <div className="absolute left-1/3 top-0 h-full w-px bg-white/25" />
                <div className="absolute left-2/3 top-0 h-full w-px bg-white/25" />
                <div className="absolute left-0 top-1/3 h-px w-full bg-white/25" />
                <div className="absolute left-0 top-2/3 h-px w-full bg-white/25" />
              </div>

              {(['nw', 'ne', 'se', 'sw'] as CropCorner[]).map((corner) => (
                <div
                  key={corner}
                  className="absolute h-3 w-3 rounded-sm border border-black/40 bg-white"
                  style={{
                    left: corner === 'nw' || corner === 'sw' ? -6 : undefined,
                    right: corner === 'ne' || corner === 'se' ? -6 : undefined,
                    top: corner === 'nw' || corner === 'ne' ? -6 : undefined,
                    bottom: corner === 'sw' || corner === 'se' ? -6 : undefined,
                    cursor: `${corner}-resize`,
                  }}
                  onPointerDown={beginCorner(corner)}
                  onPointerMove={onPointerMove}
                  onPointerUp={endDrag}
                />
              ))}
            </div>
          </div>
        </div>

        <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line px-3 py-2">
          <div className="flex flex-wrap items-center gap-1" data-crop-ratios>
            {CROP_RATIOS.map((ratio) => (
              <button
                key={ratio.id}
                type="button"
                data-crop-ratio={ratio.id}
                aria-pressed={ratioId === ratio.id}
                className={`h-6 rounded border px-2 text-[10.5px] tabular-nums transition-colors ${
                  ratioId === ratio.id
                    ? 'border-kind-image/60 bg-kind-image/15 text-kind-image'
                    : 'border-line text-ink-2 hover:bg-surface-2 hover:text-ink-1'
                }`}
                onClick={() => chooseRatio(ratio.id, ratio.value)}
              >
                {ratio.id === 'free' ? '自由' : ratio.label}
              </button>
            ))}
            <button
              type="button"
              className="flex h-6 w-6 items-center justify-center rounded border border-line text-ink-2 hover:bg-surface-2 hover:text-ink-1"
              onClick={() => {
                setRatioId('free')
                setCrop({ x: 0, y: 0, width: 1, height: 1 })
              }}
              title="Reset"
              aria-label="Reset crop"
            >
              <RotateCcw size={11} />
            </button>
          </div>

          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" className="btn h-7" onClick={onCancel} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className="btn h-7"
              onClick={() => onApply(crop)}
              disabled={busy}
              data-crop-apply
            >
              应用
            </button>
            <button
              type="button"
              className="btn btn-primary h-7 gap-1"
              onClick={() => onProduce(crop)}
              disabled={busy || isFullCrop(crop)}
              data-crop-produce
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Crop size={12} />}
              生成新节点
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
