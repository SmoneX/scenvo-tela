/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Asset library.
 *
 * Everything Scenvo has ever imported, as it sits in IndexedDB. An asset is
 * content-addressed, so the same file dragged in twice appears once — which also
 * means this list is the honest answer to "what can I reuse?" rather than a pile
 * of duplicates.
 */

import { FileImage, Film, Music, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { KIND_COLOR } from '@/components/nodes/NodeShell'
import { placeAssetAsNode } from '@/lib/attach'
import { listAssets, type AssetRecord } from '@/lib/db'
import { formatBytes, formatDuration } from '@/lib/media'
import { useCanvasStore } from '@/store/canvasStore'
import { useI18n, useUiStore } from '@/store/uiStore'

type Filter = 'all' | 'image' | 'video' | 'audio'

function kindOf(mime: string): Filter {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return 'all'
}

export function AssetsPanel() {
  const { t } = useI18n()
  const flowApi = useUiStore((s) => s.flowApi)
  const pushToast = useUiStore((s) => s.pushToast)
  const docNodeCount = useCanvasStore((s) => s.doc.nodes.length)

  const [assets, setAssets] = useState<AssetRecord[]>([])
  const [filter, setFilter] = useState<Filter>('all')
  const [loading, setLoading] = useState(false)

  const refresh = async () => {
    setLoading(true)
    try {
      setAssets(await listAssets())
    } finally {
      setLoading(false)
    }
  }

  // Reload whenever the node count changes: that is the cheapest signal that a
  // generation finished or a file was imported.
  useEffect(() => {
    void refresh()
  }, [docNodeCount])

  const visible = useMemo(
    () => (filter === 'all' ? assets : assets.filter((asset) => kindOf(asset.mime) === filter)),
    [assets, filter],
  )

  /**
   * Places an asset at the middle of the viewport.
   *
   * This writes the node data directly. It used to dispatch a custom event that
   * the canvas listened for, except the event was created without `bubbles` while
   * the listener sat on `document` — so it never arrived and the node stayed
   * empty. A data operation does not need an event bus.
   */
  const place = (asset: AssetRecord) => {
    const center = flowApi
      ? flowApi.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
      : { x: 0, y: 0 }

    void placeAssetAsNode(asset.id, center).then((id) => {
      if (!id) {
        pushToast(t('assets.placeFailed', { name: asset.name }), 'error')
        return
      }
      pushToast(t('assets.placed', { name: asset.name }), 'success')
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 px-2 pb-1.5">
        {(['all', 'image', 'video', 'audio'] as Filter[]).map((value) => (
          <button
            key={value}
            type="button"
            data-asset-filter={value}
            aria-pressed={filter === value}
            className={`h-5 flex-1 rounded text-[9.5px] transition-colors ${
              filter === value
                ? 'bg-accent/15 text-accent'
                : 'text-ink-3 hover:bg-surface-2 hover:text-ink-1'
            }`}
            onClick={() => setFilter(value)}
          >
            {t(`assets.filter.${value}`)}
          </button>
        ))}
        <button
          type="button"
          className="flex h-5 w-5 items-center justify-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink-1"
          onClick={() => void refresh()}
          title={t('assets.refresh')}
          aria-label={t('assets.refresh')}
        >
          <RefreshCw size={10} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {visible.length === 0 ? (
          <p className="px-1 py-3 text-[10.5px] leading-relaxed text-ink-3">{t('assets.empty')}</p>
        ) : (
          <ul className="space-y-0.5">
            {visible.map((asset) => (
              <li key={asset.id}>
                <button
                  type="button"
                  data-asset={asset.id}
                  // Dragging a row onto the canvas creates a node there. The
                  // click path places it in the middle of the view, which is
                  // right when you are not aiming at anything.
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData('application/scenvo-asset', asset.id)
                    event.dataTransfer.effectAllowed = 'copy'
                  }}
                  className="flex w-full items-center gap-1.5 rounded px-1 py-1 text-left
                    transition-colors hover:bg-surface-2"
                  onClick={() => place(asset)}
                  title={`${asset.name} — ${formatBytes(asset.size)}`}
                >
                  <AssetThumb asset={asset} />
                  <span className="min-w-0 flex-1">
                    <span className="nowrap-ellipsis block text-[10.5px] text-ink-1">
                      {asset.name}
                    </span>
                    <span className="block text-[9px] tabular-nums text-ink-3">
                      {asset.width && asset.height ? `${asset.width}×${asset.height}` : null}
                      {asset.duration ? ` ${formatDuration(asset.duration)}` : null}
                      {!asset.width && !asset.duration ? formatBytes(asset.size) : null}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="shrink-0 border-t border-line px-2 py-1 text-[9px] tabular-nums text-ink-3">
        {t('assets.count', { count: assets.length })}
      </p>
    </div>
  )
}

function AssetThumb({ asset }: { asset: AssetRecord }) {
  const [url, setUrl] = useState<string | null>(null)
  const kind = kindOf(asset.mime)

  // The 160px derivative, not the original: a list of twenty photographs would
  // otherwise decode a few gigapixels of pixels into 28px boxes, every time the
  // panel refreshes.
  const source = asset.thumb ?? asset.preview ?? asset.blob

  useEffect(() => {
    // Object URLs leak until revoked; one per visible thumbnail is affordable,
    // but it has to be released when the row goes away.
    const next = URL.createObjectURL(source)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [source])

  if (kind === 'image' && url) {
    return (
      <img
        src={url}
        alt=""
        className="h-7 w-7 shrink-0 rounded-sm object-cover"
        draggable={false}
      />
    )
  }

  const Icon = kind === 'video' ? Film : kind === 'audio' ? Music : FileImage
  const color =
    kind === 'video' ? KIND_COLOR.video : kind === 'audio' ? KIND_COLOR.audio : KIND_COLOR.image

  return (
    <span
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm"
      style={{ background: `${color}22`, color }}
    >
      <Icon size={12} />
    </span>
  )
}
