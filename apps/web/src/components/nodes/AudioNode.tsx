/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Audio node.
 *
 * A waveform is a horizontal object, so the node is long and low: one row with a
 * play button, the waveform, and the elapsed time. The older layout stacked a
 * transport row, a caption row and a footer that repeated the duration already
 * shown in the header — three rows of chrome around one 40px picture.
 *
 * The waveform is a single SVG path rather than a bar per sample. A ten-minute
 * track has hundreds of peaks, and hundreds of `<span>` elements per audio node
 * is a lot of layout for a decoration: one path, drawn twice (played and
 * unplayed) and clipped against the playhead, stays sharp at any node width.
 */

import type { NodeProps } from '@xyflow/react'
import {
  ChevronsUpDown,
  FileText,
  Loader2,
  Maximize2,
  Mic,
  Music,
  Pause,
  Play,
  Plus,
  RotateCw,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'

import {
  AUDIO_EMOTION_STRENGTH_RANGE,
  AUDIO_SPEED_RANGE,
  NODE_SPECS,
  TTS_EMOTIONS,
  TTS_LANGUAGES,
  audioSpeed,
  durationFactorForSpeed,
  normalizeAudioParams,
  randomSeed,
  type AudioGenerationParams,
  type AudioNodeData,
  type GenerationJob,
  type TtsEmotion,
} from '@scenvo/core'

import { EmptyPickButton, FloatingPanel, JobStrip, RefThumb } from './MediaChrome'
import { NodeShell, useStoreNode } from './NodeShell'
import { useMediaImport } from '@/hooks/useMediaImport'
import { pickMediaFile } from '@/lib/files'
import { releasePreviewIfUnused } from '@/lib/hydrate'
import { formatDuration, importFile, kindOfFile } from '@/lib/media'
import { collectReferences, type NodeReference } from '@/lib/references'
import { useComfyStore } from '@/providers/comfy/comfyStore'
import { cancelGeneration, submitGeneration } from '@/providers/comfy/runtime'
import { useCanvasStore } from '@/store/canvasStore'
import { useI18n, useUiStore } from '@/store/uiStore'

/**
 * Fallback shape used when a file could not be decoded for waveform data.
 *
 * Deliberately flat: a file whose bytes never reached the decoder should look
 * like an empty track, not like a convincing sine wave that turns out to be
 * decoration. `data-wave="placeholder"` marks it so a test can tell the two
 * apart.
 */
const PLACEHOLDER_WAVE = Array.from({ length: 48 }, () => 0.14)

/** Vertical space the wave uses, in the path's own 0–100 units. */
const WAVE_CENTER = 50
const WAVE_AMPLITUDE = 44

const VOICE_CONSENT_KEY = 'scenvo.voiceConsent.v1'

/**
 * One-time acknowledgement before a voice is cloned.
 *
 * Checked both when a reference is chosen and when a run is submitted, so a
 * project opened with a voice already wired in is still gated. The answer is
 * remembered per browser; the panel keeps the rule visible either way.
 */
function confirmVoiceConsent(message: string): boolean {
  try {
    if (window.localStorage.getItem(VOICE_CONSENT_KEY) === '1') return true
  } catch {
    // Storage can be unavailable; ask again rather than assuming consent.
  }

  if (!window.confirm(message)) return false

  try {
    window.localStorage.setItem(VOICE_CONSENT_KEY, '1')
  } catch {
    // Consent still applies to this action if storage is blocked.
  }

  return true
}

export function AudioNode(props: NodeProps) {
  const node = useStoreNode(props.id, 'audio')
  const { t } = useI18n()
  const media = useMediaImport(props.id, 'audio')

  const doc = useCanvasStore((s) => s.doc)
  const updateNodeData = useCanvasStore((s) => s.updateNodeData)
  const updateAudioParams = useCanvasStore((s) => s.updateAudioParams)
  const clearGeneration = useCanvasStore((s) => s.clearGeneration)
  const applyMedia = useCanvasStore((s) => s.applyMedia)
  const addLinkedNode = useCanvasStore((s) => s.addLinkedNode)
  const removeEdges = useCanvasStore((s) => s.removeEdges)
  const locale = useUiStore((s) => s.locale)
  const pushToast = useUiStore((s) => s.pushToast)
  const online = useComfyStore((s) => s.online)

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [synthOpen, setSynthOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [pickingVoice, setPickingVoice] = useState(false)

  /**
   * Where the last press on the node started.
   *
   * Selecting and dragging a node both begin with a press on it, so selection
   * cannot tell a click from a drag. Comparing the press point with the click
   * point is what lets a drag move the node without opening its settings, while
   * a real click toggles them.
   */
  const pressAt = useRef<{ x: number; y: number } | null>(null)

  /**
   * Recorded on `window` in the capture phase, not on the node.
   *
   * React Flow stops propagation on `pointerdown` to start its own drag, so a
   * handler on the node never runs — the position stayed null and a drag would
   * read as "no movement".
   */
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      pressAt.current = { x: event.clientX, y: event.clientY }
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [])

  useEffect(() => {
    if (!props.selected) setSynthOpen(false)
  }, [props.selected])

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const press = pressAt.current
    pressAt.current = null
    // A press that travelled is a drag, not a click. The 4px allowance keeps a
    // trackpad's stray movement from swallowing the gesture.
    if (!press || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4) return
    // The second click of a double click belongs to the title rename.
    if (event.detail > 1) return

    // The node's controls and the panel act on their own; only the background
    // and header toggle the panel.
    const target = event.target as HTMLElement | null
    if (target?.closest('button, a, input, textarea, select, [role="slider"], [data-media-panel]')) {
      return
    }

    // Every click that is not a control opens the workbench, empty or not. The
    // file picker is the explicit button in the empty state, so the card has no
    // invisible upload region and no thin border to aim at.
    setSynthOpen((open) => !open)
  }

  const data = (node?.data ?? {}) as AudioNodeData
  const hasAudio = Boolean(data.previewUrl)
  const params = useMemo(() => normalizeAudioParams(data.params), [data.params])
  const job = data.job
  const busy = job?.status === 'queued' || job?.status === 'running'
  const percent =
    busy && typeof job?.progress === 'number' ? Math.round(job.progress * 100) : null

  /** Audio wired into this node; the first one is the voice to clone. */
  const voices = useMemo(
    () =>
      node
        ? collectReferences(doc, props.id, locale).filter((ref) => ref.kind === 'audio')
        : [],
    [doc, node, props.id, locale],
  )
  const wiredVoice = voices[0]

  const voiceLabel = wiredVoice
    ? t('audio.voiceWired', { name: wiredVoice.title || 'Audio 1' })
    : hasAudio
      ? t('audio.voiceOwn')
      : t('audio.needVoice')
  const hasVoice = Boolean(wiredVoice) || hasAudio

  /** Text wired into the prompt port, used when this node's own line is empty. */
  const wiredText = useMemo(() => {
    for (const edge of doc.edges) {
      if (edge.target !== props.id) continue
      const source = doc.nodes.find((entry) => entry.id === edge.source)
      if (source?.type !== 'text') continue
      const value = (source.data as { text?: string }).text?.trim()
      if (value) return source.title ?? ''
    }
    return null
  }, [doc, props.id])

  /**
   * Picks the recording IndexTTS clones from.
   *
   * A reference is a node, never a file on the node being generated: the voice
   * has to stay put while the node is re-synthesised. Replacing an already
   * wired voice loads into that node instead of creating a second one, so the
   * reference numbering does not jump when a take is re-recorded.
   */
  const pickVoice = async () => {
    if (!confirmVoiceConsent(t('audio.consent'))) return

    const file = await pickMediaFile('audio')
    if (!file) return
    if (kindOfFile(file) !== 'audio') {
      pushToast(t('audio.referenceFailed'), 'error')
      return
    }

    setPickingVoice(true)
    try {
      const media = await importFile(file)
      const patch = {
        assetId: media.assetId,
        previewUrl: media.previewUrl,
        fileName: media.name,
        mime: media.mime,
        duration: media.duration,
        waveform: media.waveform,
      }

      if (wiredVoice) {
        const previous = useCanvasStore
          .getState()
          .doc.nodes.find((entry) => entry.id === wiredVoice.nodeId)?.data as
          | { previewUrl?: string }
          | undefined
        applyMedia(wiredVoice.nodeId, patch, { label: 'Load voice' })
        if (previous?.previewUrl && previous.previewUrl !== media.previewUrl) {
          releasePreviewIfUnused(previous.previewUrl, wiredVoice.nodeId)
        }
        pushToast(t('audio.referenceReplaced'), 'info')
        return
      }

      if (!node) return
      const created = addLinkedNode(
        props.id,
        'audio',
        {
          x: node.position.x - NODE_SPECS.audio.size.width - 60,
          y: node.position.y + 32,
        },
        patch,
        { direction: 'before', targetHandle: 'reference', select: false },
      )
      pushToast(
        created ? t('audio.referenceAdded') : t('audio.referenceFailed'),
        created ? 'info' : 'error',
      )
    } catch (caught) {
      pushToast(caught instanceof Error ? caught.message : t('audio.referenceFailed'), 'error')
    } finally {
      setPickingVoice(false)
    }
  }

  const unlinkVoice = () => {
    if (!wiredVoice) return
    const ids = doc.edges
      .filter((edge) => edge.target === props.id && edge.source === wiredVoice.nodeId)
      .map((edge) => edge.id)
    if (ids.length > 0) removeEdges(ids)
  }

  const generate = async () => {
    if (hasVoice && !confirmVoiceConsent(t('audio.consent'))) return

    setSubmitting(true)
    try {
      const result = await submitGeneration(props.id)
      if (!result.ok) {
        pushToast(result.message, 'error')
        return
      }
      pushToast(t('audio.queuedToast'), 'info')
    } finally {
      setSubmitting(false)
    }
  }


  const hasWaveform = Boolean(data.waveform?.length)
  const wave = hasWaveform ? (data.waveform as number[]) : PLACEHOLDER_WAVE

  // Stop playback when the source changes or the node unmounts, otherwise a
  // deleted node keeps playing from a detached element.
  useEffect(() => {
    return () => {
      const el = audioRef.current
      if (el) {
        el.pause()
        el.src = ''
      }
    }
  }, [])

  useEffect(() => {
    setPlaying(false)
    setProgress(0)
  }, [data.previewUrl])

  /**
   * One path for the whole waveform.
   *
   * Each sample becomes a vertical segment at its own x, drawn in a 0–100 box
   * that the SVG stretches to whatever the node's width is. `non-scaling-stroke`
   * keeps the line weight readable no matter how wide the node gets.
   */
  const wavePath = useMemo(() => {
    if (wave.length === 0) return ''
    const step = 100 / wave.length
    const segments: string[] = []
    for (let index = 0; index < wave.length; index += 1) {
      const peak = Math.max(0.02, Math.min(1, wave[index] ?? 0))
      const x = (index + 0.5) * step
      const half = (peak * WAVE_AMPLITUDE) / 2
      segments.push(
        `M${x.toFixed(2)} ${(WAVE_CENTER - half).toFixed(2)} L${x.toFixed(2)} ${(WAVE_CENTER + half).toFixed(2)}`,
      )
    }
    return segments.join(' ')
  }, [wave])

  const toggle = useCallback(() => {
    const el = audioRef.current
    if (!el) return
    if (el.paused) {
      void el.play()
      setPlaying(true)
    } else {
      el.pause()
      setPlaying(false)
    }
  }, [])

  const seek = (fraction: number) => {
    const el = audioRef.current
    if (!el || !Number.isFinite(el.duration) || el.duration === 0) return
    const next = Math.max(0, Math.min(1, fraction))
    el.currentTime = next * el.duration
    setProgress(next)
  }

  return (
    <NodeShell
      rfProps={props}
      nodeType="audio"
      title={node?.title ?? data.fileName ?? t('node.audio')}
      icon={<Music size={11} />}
      // No meta footer: the row already shows elapsed and total time, and at
      // 78px tall a third line of chrome is a quarter of the node.
      flush
      busy={busy}
      progress={job?.progress ?? 0}
      onFileDrop={(file) => void media.accept(file)}
      onClick={handleClick}
      overlay={
        synthOpen ? (
          <AudioTtsPanel
            nodeId={props.id}
            params={params}
            onChange={(patch) => updateAudioParams(props.id, patch)}
            text={data.prompt ?? ''}
            onTextChange={(text) =>
              updateNodeData(
                props.id,
                { prompt: text },
                { coalesceKey: `aprompt:${props.id}`, label: 'Edit voice text' },
              )
            }
            voiceRef={wiredVoice}
            voiceLabel={voiceLabel}
            voiceCount={voices.length}
            hasVoice={hasVoice}
            wiredText={wiredText}
            pickingVoice={pickingVoice}
            onPickVoice={() => void pickVoice()}
            onUnlinkVoice={unlinkVoice}
            job={job}
            online={online}
            percent={percent}
            submitting={submitting}
            onGenerate={() => void generate()}
            onCancel={() => job?.promptId && void cancelGeneration(job.promptId)}
            onClear={() => clearGeneration(props.id)}
            onClose={() => setSynthOpen(false)}
          />
        ) : null
      }
      headerRight={
        <button
          type="button"
          data-action="audio-tts"
          aria-expanded={synthOpen}
          className={`nodrag flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-surface-2 ${
            synthOpen ? 'text-kind-audio' : 'text-ink-2 hover:text-ink-1'
          }`}
          onClick={() => setSynthOpen((open) => !open)}
          title={t('audio.tts')}
          aria-label={t('audio.tts')}
        >
          <Mic size={10} />
        </button>
      }
    >
      {hasAudio ? (
        <div className="flex h-full w-full items-center gap-2 px-2.5">
          <audio
            ref={audioRef}
            src={data.previewUrl}
            preload="metadata"
            onTimeUpdate={(event) => {
              const el = event.currentTarget
              if (el.duration > 0) setProgress(el.currentTime / el.duration)
            }}
            onEnded={() => {
              setPlaying(false)
              setProgress(0)
            }}
          />

          <button
            type="button"
            data-audio-play
            className="nodrag flex h-6 w-6 shrink-0 items-center justify-center rounded-full
              bg-kind-audio/20 text-kind-audio transition-colors hover:bg-kind-audio/30"
            onClick={toggle}
            aria-label={playing ? t('audio.pause') : t('audio.play')}
          >
            {playing ? <Pause size={12} /> : <Play size={12} className="ml-0.5" />}
          </button>

          <div
            data-wave={hasWaveform ? 'real' : 'placeholder'}
            className="nodrag relative h-6 min-w-0 flex-1 cursor-pointer overflow-hidden rounded-sm
              bg-surface-2/40"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              seek((event.clientX - rect.left) / rect.width)
            }}
            role="slider"
            aria-label={t('audio.seek')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') seek(progress + 0.05)
              if (event.key === 'ArrowLeft') seek(progress - 0.05)
            }}
          >
            <svg
              className="absolute inset-0 h-full w-full"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden
            >
              {/* Unplayed: the whole track, dimmed. */}
              <path
                d={wavePath}
                stroke="var(--line-strong)"
                strokeWidth={2}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                fill="none"
              />
              {/* Played: the same path, clipped at the playhead. */}
              <path
                d={wavePath}
                stroke="#C2C4C9"
                strokeWidth={2}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                fill="none"
                style={{ clipPath: `inset(0 ${(1 - progress) * 100}% 0 0)` }}
              />
              {/* The playhead itself, so the position reads without measuring bars. */}
              {progress > 0 && progress < 1 ? (
                <line
                  x1={progress * 100}
                  y1={0}
                  x2={progress * 100}
                  y2={100}
                  stroke="#C2C4C9"
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                  opacity={0.8}
                />
              ) : null}
            </svg>
          </div>

          <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-3">
            {data.duration ? formatDuration(data.duration * progress) : '0s'}
            <span className="opacity-60">
              {' / '}
              {data.duration ? formatDuration(data.duration) : '—'}
            </span>
          </span>
        </div>
      ) : (
        <div
          className="flex h-full w-full cursor-pointer flex-col items-center justify-center
            gap-1.5 rounded-md text-center transition-colors hover:bg-surface-2/40"
        >
          {media.busy ? (
            <Loader2 size={32} className="animate-spin text-kind-audio" />
          ) : (
            <Music size={32} className="text-ink-3" />
          )}
          <EmptyPickButton onClick={() => void media.browse()} />
        </div>
      )}
    </NodeShell>
  )
}

/**
 * The synthesis panel: text, reference voice, language, emotion, pacing and seed.
 *
 * The voice comes from a node on the canvas rather than from a file held by this
 * one. The picker therefore adds (or replaces) that node: a recording is an
 * object in the graph, and the node under the panel only ever holds the take.
 */
function AudioTtsPanel({
  nodeId,
  params,
  onChange,
  text,
  onTextChange,
  voiceRef,
  voiceLabel,
  voiceCount,
  hasVoice,
  wiredText,
  pickingVoice,
  onPickVoice,
  onUnlinkVoice,
  job,
  online,
  percent,
  submitting,
  onGenerate,
  onCancel,
  onClear,
  onClose,
}: {
  nodeId: string
  params: AudioGenerationParams
  onChange: (patch: Partial<AudioGenerationParams>) => void
  text: string
  onTextChange: (text: string) => void
  voiceRef?: NodeReference
  voiceLabel: string
  voiceCount: number
  hasVoice: boolean
  /** Title of a text node feeding this one, when the local line is empty. */
  wiredText: string | null
  pickingVoice: boolean
  onPickVoice: () => void
  onUnlinkVoice: () => void
  job?: GenerationJob
  online: boolean
  percent: number | null
  submitting: boolean
  onGenerate: () => void
  onCancel: () => void
  onClear: () => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const busy = job?.status === 'queued' || job?.status === 'running'
  const [expanded, setExpanded] = useState(false)

  return (
    <FloatingPanel
      title={t('audio.ttsTitle')}
      icon={<Mic size={11} className="text-kind-audio" />}
      testId="audio-tts"
      nodeId={nodeId}
      width={320}
      placement="below"
      footer={
        <>
          {job ? (
            <JobStrip
              job={job}
              online={online}
              percent={percent}
              onCancel={onCancel}
              onClear={onClear}
            />
          ) : null}
          <button
            type="button"
            data-action="audio-generate"
            className={`nodrag flex h-7 w-full items-center justify-center gap-1.5 rounded
              bg-kind-audio/15 text-[11px] font-medium text-kind-audio transition-colors
              hover:bg-kind-audio/25 disabled:opacity-50 ${job ? 'mt-2' : ''}`}
            onClick={onGenerate}
            disabled={busy || submitting}
          >
            {busy || submitting ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Mic size={12} />
            )}
            {busy
              ? percent !== null
                ? `${t('audio.generating')} ${percent}%`
                : t('audio.generating')
              : t('audio.generate')}
          </button>
        </>
      }
      onClose={onClose}
    >
      <div className="mb-1 flex shrink-0 items-center justify-between">
        <span className="text-[9px] uppercase tracking-wider text-ink-3">{t('audio.text')}</span>
        <button
          type="button"
          data-action="audio-prompt-expand"
          aria-expanded={expanded}
          className="nodrag flex h-4 items-center gap-0.5 rounded px-1 text-[9px] text-ink-3
            transition-colors hover:bg-surface-2 hover:text-ink-1"
          onClick={() => setExpanded((open) => !open)}
          title={expanded ? t('video.promptCollapse') : t('video.promptExpand')}
        >
          {expanded ? <ChevronsUpDown size={10} /> : <Maximize2 size={10} />}
          {expanded ? t('video.promptCollapse') : t('video.promptExpand')}
        </button>
      </div>
      <textarea
        data-audio-prompt
        rows={expanded ? 12 : 3}
        className="nodrag nowheel mb-2 w-full resize-none rounded border border-line
          bg-surface-2/40 px-2 py-1 text-[11px] leading-snug text-ink-1 outline-none
          placeholder:text-ink-3 focus:border-kind-audio/70"
        value={text}
        placeholder={t('audio.textPlaceholder')}
        spellCheck={false}
        onChange={(event) => onTextChange(event.target.value)}
        onKeyDown={(event) => event.stopPropagation()}
      />

      {wiredText && !text.trim() ? (
        <p
          data-text-source
          className="mb-2 flex items-center gap-1 rounded bg-surface-2/40 px-1.5 py-1 text-[9px] text-ink-3"
        >
          <FileText size={9} className="shrink-0" />
          <span className="nowrap-ellipsis">{t('audio.textFrom', { name: wiredText })}</span>
        </p>
      ) : null}

      <p className="mb-1 text-[9px] uppercase tracking-wider text-ink-3">
        {t('audio.reference')}
      </p>
      <div
        data-voice-chip
        className={`flex items-center gap-1.5 rounded border px-1.5 py-1 ${
          hasVoice ? 'border-line bg-surface-2/40' : 'border-dashed border-line-strong'
        }`}
      >
        {voiceRef ? (
          <RefThumb reference={voiceRef} size={18} />
        ) : (
          <span className="flex h-[18px] w-[18px] items-center justify-center rounded-sm bg-kind-audio/15 text-kind-audio">
            <Mic size={10} />
          </span>
        )}
        <span className="nowrap-ellipsis flex-1 text-[9.5px] text-ink-2">{voiceLabel}</span>
        {voiceRef ? (
          <button
            type="button"
            data-action="audio-unlink-voice"
            className="nodrag flex h-4 w-4 shrink-0 items-center justify-center rounded text-ink-3 transition-colors hover:text-kind-danger"
            onClick={onUnlinkVoice}
            title={t('audio.unlinkReference')}
            aria-label={t('audio.unlinkReference')}
          >
            <X size={9} />
          </button>
        ) : null}
      </div>
      <div className="mb-2 mt-1 flex items-center gap-1.5">
        <button
          type="button"
          data-action="audio-pick-voice"
          className="nodrag flex h-5 shrink-0 items-center gap-1 rounded border border-line px-1.5
            text-[9.5px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink-1
            disabled:opacity-50"
          onClick={onPickVoice}
          disabled={pickingVoice}
        >
          {pickingVoice ? (
            <Loader2 size={9} className="animate-spin" />
          ) : (
            <Plus size={9} />
          )}
          {voiceRef ? t('audio.replaceReference') : t('audio.pickReference')}
        </button>
        <span className="text-[9px] leading-tight text-ink-3">{t('audio.referenceHint')}</span>
      </div>
      <p className="-mt-1 mb-2 text-[9px] leading-tight text-ink-3">
        {t('audio.consentHint')}
      </p>
      {voiceCount > 1 ? (
        <p className="-mt-1 mb-2 text-[9px] text-ink-3">
          {t('audio.referenceFirst', { count: voiceCount })}
        </p>
      ) : null}

      <p className="mb-1 text-[9px] uppercase tracking-wider text-ink-3">{t('audio.language')}</p>
      <div className="mb-2 flex flex-wrap gap-1">
        {TTS_LANGUAGES.map((language) => (
          <button
            key={language.id}
            type="button"
            data-language={language.id}
            aria-pressed={params.language === language.id}
            className={`h-6 rounded border px-1.5 text-[9.5px] transition-colors ${
              params.language === language.id
                ? 'border-kind-audio/60 bg-kind-audio/15 text-kind-audio'
                : 'border-line text-ink-2 hover:bg-surface-2 hover:text-ink-1'
            }`}
            onClick={() => onChange({ language: language.id })}
          >
            {language.label}
          </button>
        ))}
      </div>

      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[9px] uppercase tracking-wider text-ink-3">{t('audio.emotion')}</span>
        <span data-emotion-value className="text-[9.5px] text-ink-2">
          {params.emotion === 'auto' ? t('audio.emotionAuto') : t(`audio.emotion.${params.emotion}`)}
        </span>
      </div>
      <div className="flex flex-wrap gap-1">
        {(['auto', ...TTS_EMOTIONS.map((entry) => entry.id)] as TtsEmotion[]).map((emotion) => (
          <button
            key={emotion}
            type="button"
            data-emotion={emotion}
            aria-pressed={params.emotion === emotion}
            className={`h-5 rounded border px-1.5 text-[9.5px] transition-colors ${
              params.emotion === emotion
                ? 'border-kind-audio/60 bg-kind-audio/15 text-kind-audio'
                : 'border-line text-ink-2 hover:bg-surface-2 hover:text-ink-1'
            }`}
            onClick={() => onChange({ emotion })}
          >
            {emotion === 'auto' ? t('audio.emotionAuto') : t(`audio.emotion.${emotion}`)}
          </button>
        ))}
      </div>
      {params.emotion !== 'auto' ? (
        <>
          <div className="mb-0.5 mt-1.5 flex items-baseline justify-between">
            <span className="text-[9px] text-ink-3">{t('audio.emotionStrength')}</span>
            <span
              data-emotion-strength
              className="text-[10.5px] tabular-nums text-ink-2"
            >
              {Math.round(params.emotionStrength * 100)}%
            </span>
          </div>
          <input
            data-emotion-strength-slider
            type="range"
            className="h-1 w-full cursor-pointer accent-[#C2C4C9]"
            min={AUDIO_EMOTION_STRENGTH_RANGE.min}
            max={AUDIO_EMOTION_STRENGTH_RANGE.max}
            step={AUDIO_EMOTION_STRENGTH_RANGE.step}
            value={params.emotionStrength}
            onChange={(event) => onChange({ emotionStrength: Number(event.target.value) })}
            aria-label={t('audio.emotionStrength')}
          />
        </>
      ) : null}

      <div className="mb-1 mt-2 flex items-baseline justify-between">
        <span className="text-[9px] uppercase tracking-wider text-ink-3">{t('audio.speed')}</span>
        <span data-duration-factor className="text-[10.5px] tabular-nums text-ink-2">
          ×{audioSpeed(params.durationFactor).toFixed(2)}
        </span>
      </div>
      <input
        data-duration-slider
        data-speed-slider
        type="range"
        className="h-1 w-full cursor-pointer accent-[#C2C4C9]"
        min={AUDIO_SPEED_RANGE.min}
        max={AUDIO_SPEED_RANGE.max}
        step={AUDIO_SPEED_RANGE.step}
        value={audioSpeed(params.durationFactor)}
        onChange={(event) =>
          onChange({ durationFactor: durationFactorForSpeed(Number(event.target.value)) })
        }
        aria-label={t('audio.speed')}
      />

      <div className="mt-2 flex items-center gap-1.5">
        <span className="flex-1 text-[9px] uppercase tracking-wider text-ink-3">
          {t('video.seed')}
        </span>
        <input
          data-seed-input
          type="number"
          min={0}
          step={1}
          value={params.seed ?? ''}
          placeholder={t('video.randomSeed')}
          onChange={(event) => {
            const raw = event.target.value.trim()
            onChange({ seed: raw === '' ? null : Number(raw) })
          }}
          className="h-5 w-[92px] rounded border border-line bg-surface-2/40 px-1 text-right
            text-[10.5px] tabular-nums text-ink-1 outline-none focus:border-kind-audio/70"
          aria-label={t('video.seed')}
        />
        <button
          type="button"
          data-action="roll-seed"
          className="flex h-5 w-5 items-center justify-center rounded border border-line
            text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink-1"
          onClick={() => onChange({ seed: randomSeed() })}
          title={t('video.randomSeed')}
          aria-label={t('video.randomSeed')}
        >
          <RotateCw size={10} />
        </button>
      </div>

      {/* Everything else is what the workflow already does; saying so avoids a
          hunt for controls the backend does not have. */}
      <p
        data-audio-output
        className="mt-2 flex items-center justify-between gap-2 text-[9px] text-ink-3"
      >
        <span className="shrink-0 uppercase tracking-wider">{t('audio.output')}</span>
        <span className="text-right">{t('audio.outputFixed')}</span>
      </p>
    </FloatingPanel>
  )
}
