/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared media ingestion hook used by the image, video and audio nodes.
 */

import { useCallback, useState } from 'react'

import { pickMediaFile } from '@/lib/files'
import { releasePreviewIfUnused } from '@/lib/hydrate'
import { importFile, kindOfFile, MediaImportError, type MediaKind } from '@/lib/media'
import { useCanvasStore } from '@/store/canvasStore'
import { useUiStore } from '@/store/uiStore'

export interface MediaImportState {
  busy: boolean
  error: string | null
  browse: () => Promise<void>
  accept: (file: File) => Promise<void>
  clear: () => void
}

export function useMediaImport(nodeId: string, expected: MediaKind): MediaImportState {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const applyMedia = useCanvasStore((s) => s.applyMedia)
  const updateNodeData = useCanvasStore((s) => s.updateNodeData)
  const pushToast = useUiStore((s) => s.pushToast)

  const accept = useCallback(
    async (file: File) => {
      const kind = kindOfFile(file)
      if (!kind) {
        setError(`Unsupported file: ${file.name}`)
        pushToast(`Unsupported file: ${file.name}`, 'error')
        return
      }

      if (kind !== expected) {
        const message = `This node accepts ${expected} files, got ${kind}.`
        setError(message)
        pushToast(message, 'error')
        return
      }

      setBusy(true)
      setError(null)
      try {
        const media = await importFile(file)
        const previous = useCanvasStore
          .getState()
          .doc.nodes.find((node) => node.id === nodeId)?.data as
          | { previewUrl?: string }
          | undefined

        // `applyMedia`, not `updateNodeData`: an image node also takes the
        // picture's shape here, in the same undo step.
        applyMedia(nodeId, {
          assetId: media.assetId,
          previewUrl: media.previewUrl,
          fileName: media.name,
          mime: media.mime,
          width: media.width,
          height: media.height,
          duration: media.duration,
          waveform: media.waveform,
        })

        // The node now shows the new URL; the old one is dead weight — unless
        // another node is still drawing it.
        if (previous?.previewUrl && previous.previewUrl !== media.previewUrl) {
          releasePreviewIfUnused(previous.previewUrl, nodeId)
        }
      } catch (caught) {
        const message =
          caught instanceof MediaImportError ? caught.message : 'Could not read this file.'
        setError(message)
        pushToast(message, 'error')
      } finally {
        setBusy(false)
      }
    },
    [applyMedia, expected, nodeId, pushToast],
  )

  const browse = useCallback(async () => {
    const file = await pickMediaFile(expected)
    if (file) await accept(file)
  }, [accept, expected])

  const clear = useCallback(() => {
    updateNodeData(nodeId, {
      assetId: undefined,
      previewUrl: undefined,
      fileName: undefined,
      mime: undefined,
      width: undefined,
      height: undefined,
      duration: undefined,
      waveform: undefined,
    })
    setError(null)
  }, [nodeId, updateNodeData])

  return { busy, error, browse, accept, clear }
}
