/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Video node.
 *
 * The stage is the node's default face. The prompt, the reference chips and the
 * generate controls hang below it in a floating panel, the same way the image
 * node's workflow panel does, because a node sitting on the canvas is mostly
 * something to look at and everything below the picture is only needed while
 * composing or launching a render. The node's own size never changes to make
 * room for them.
 *
 * Everything that shapes the render — aspect ratio, resolution, duration, steps,
 * seed — lives behind the 调参 button, because eight ratios and four resolutions
 * permanently on screen is noise for the ninety percent of the time you are not
 * adjusting them.
 *
 * One input, one output. Anything wired in is sorted by its own type and given
 * the next slot of that kind in the workflow, which is also what fixes the
 * `@图片1` numbering in the prompt.
 */

import type { NodeProps } from '@xyflow/react'
import {
  ChevronDown,
  Clapperboard,
  Film,
  Loader2,
  RotateCw,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  Wand2,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'

import {
  DURATION_PRESETS,
  LANDSCAPE_RATIOS,
  MAX_DURATION,
  MIN_DURATION,
  PORTRAIT_RATIOS,
  RESOLUTION_PRESETS,
  STEPS_DEFAULT,
  STEP_RANGE,
  durationToFrames,
  isExtendedDuration,
  normalizeParams,
  randomSeed,
  ratioLabel,
  ratioName,
  ratioParts,
  resolveOutputSize,
  type AspectRatio,
  type VideoGenerationParams,
  type VideoNodeData,
} from '@scenvo/core'

import { NodeShell, useStoreNode } from './NodeShell'
import { EmptyPickButton, FloatingPanel, JobStrip, ReferenceStrip } from './MediaChrome'
import { PromptField } from './PromptField'
import { useMediaImport } from '@/hooks/useMediaImport'
import { collectReferences } from '@/lib/references'
import { formatDuration, formatRenderTime } from '@/lib/media'
import { useComfyStore } from '@/providers/comfy/comfyStore'
import { cancelGeneration, submitGeneration } from '@/providers/comfy/runtime'
import { useTelaStore } from '@/providers/tela/telaStore'
import { useCanvasStore } from '@/store/canvasStore'
import { useI18n, useUiStore } from '@/store/uiStore'

export function VideoNode(props: NodeProps) {
  const node = useStoreNode(props.id, 'video')
  const doc = useCanvasStore((s) => s.doc)
  const updateNodeData = useCanvasStore((s) => s.updateNodeData)
  const updateVideoParams = useCanvasStore((s) => s.updateVideoParams)
  const clearGeneration = useCanvasStore((s) => s.clearGeneration)
  const setSelection = useCanvasStore((s) => s.setSelection)
  // The store, not `props.selected`: React Flow only hands that prop back after
  // its selection change has round-tripped through the canvas.
  const isSelected = useCanvasStore((s) => s.selection.includes(props.id))
  const locale = useUiStore((s) => s.locale)
  const pushToast = useUiStore((s) => s.pushToast)
  const online = useComfyStore((s) => s.online)
  const { t } = useI18n()
  const media = useMediaImport(props.id, 'video')
  /**
   * The prompt and generate controls hang below the card, like the image
   * workflow panel; the card itself is only ever the player. Closed by default,
   * so a new node reads as a drop target first.
   */
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [paramsOpen, setParamsOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [promptExpanded, setPromptExpanded] = useState(false)

  /** Where the pointer went down, so a drag is not mistaken for a click. */
  const pressAt = useRef<{ x: number; y: number } | null>(null)

  /**
   * Recorded on `window` in the capture phase, not on the node.
   *
   * React Flow stops propagation on `pointerdown` to start its own drag, so a
   * handler on the node never runs — the position stayed null, the guard below
   * saw "no movement", and dragging the node folded or unfolded it.
   */
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      pressAt.current = { x: event.clientX, y: event.clientY }
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [])

  /**
   * A click opens the panel; a drag must not.
   *
   * Selecting and dragging both begin with a press on the card, so pointer
   * travel is the only thing separating "open" from "move me". The file picker
   * is the explicit button in the empty state, never the card surface.
   */
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const start = pressAt.current
    pressAt.current = null
    if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
    // The second click of a double click belongs to the title rename.
    if (event.detail > 1) return

    const target = event.target as HTMLElement | null
    if (!target) return

    // Controls, the panel and the settings themselves act on their own; only the
    // card background and the header toggle the panel.
    if (
      target.closest(
        'button, a, input, textarea, select, video, [role="slider"], [contenteditable="true"], [data-media-panel], [data-video-params-panel]',
      )
    ) {
      return
    }

    if (paramsOpen) {
      setParamsOpen(false)
      return
    }

    // Every click that is not a control opens the workbench, empty or not. The
    // file picker is the explicit button in the empty state, so the card has no
    // invisible upload region and no thin border to aim at.
    toggleDetails()
  }

  /**
   * A loaded clip is also a way in.
   *
   * Clicking the picture opens the panel the same way clicking the card does.
   * The native control bar along the bottom edge keeps its clicks — those are
   * playback, not a request for settings — and `preventDefault` keeps the same
   * click from toggling play at the same time.
   */
  const handleVideoClick = (event: MouseEvent<HTMLVideoElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (event.clientY > rect.bottom - 48) return

    const start = pressAt.current
    pressAt.current = null
    if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
    if (event.detail > 1) return

    event.preventDefault()
    event.stopPropagation()
    toggleDetails()
  }

  const data = (node?.data ?? {}) as VideoNodeData
  const hasVideo = Boolean(data.previewUrl)
  const params = useMemo(() => normalizeParams(data.params), [data.params])
  const output = resolveOutputSize(params.aspectRatio, params.megapixels)
  const job = data.job
  const busy = job?.status === 'queued' || job?.status === 'running'

  const references = useMemo(
    () => (node ? collectReferences(doc, props.id, locale) : []),
    [doc, node, props.id, locale],
  )

  // An empty card carries nothing but its icon and the pick button, so the
  // output-size summary waits inside the settings panel, not under the caption.
  const metaParts: string[] = []
  if (hasVideo && data.duration) metaParts.push(formatDuration(data.duration))
  if (hasVideo && data.width && data.height) metaParts.push(`${data.width}×${data.height}`)
  const meta = metaParts.join(' · ')

  /**
   * Percentage of the current job, or null when nothing is running.
   *
   * A render is minutes long and the only question anyone asks in that time is
   * "how far along". The thin bar under the header answers that at a glance but
   * cannot be read precisely; the number can.
   */
  const percent =
    busy && typeof job?.progress === 'number' ? Math.round(job.progress * 100) : null

  /** Grows the prompt box without touching the node's own size. */
  const togglePrompt = () => setPromptExpanded((open) => !open)

  /** Closes the panel under the card, and the settings that hang beside it. */
  const closeDetails = () => {
    setDetailsOpen(false)
    setParamsOpen(false)
  }

  /**
   * Opens or closes the panel under the card.
   *
   * The panel is an overlay, not part of the card: the node keeps the size it
   * was given and the controls hang below it, the same way the image workflow
   * panel does.
   */
  const toggleDetails = () => {
    if (detailsOpen) {
      closeDetails()
      return
    }

    // Opening is also selecting: without it the close-on-deselect rule below
    // would shut the panel in the same gesture.
    if (!isSelected) setSelection([props.id])
    setDetailsOpen(true)
  }

  /**
   * Closes the panel when attention moves elsewhere.
   *
   * Selecting another node, or clicking the canvas, means the prompt and
   * controls are no longer what is being looked at — the same rule the audio
   * node follows with its settings panel. Only the transition matters, and
   * opening selects the node first, so opening is never mistaken for losing
   * selection.
   */
  useEffect(() => {
    if (isSelected || !detailsOpen) return
    closeDetails()
    // Selection is the trigger; everything else is read from the latest render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSelected])

  const generate = async () => {
    setSubmitting(true)
    try {
      const result = await submitGeneration(props.id)
      if (!result.ok) {
        pushToast(result.message, 'error')
        return
      }
      pushToast(t('video.queuedToast'), 'info')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <NodeShell
      rfProps={props}
      nodeType="video"
      title={node?.title ?? data.fileName ?? t('node.video')}
      icon={<Film size={11} />}
      flush
      meta={meta}
      busy={busy}
      progress={job?.progress ?? 0}
      // The whole node accepts a file, so a clip can be dropped on it whether or
      // not it already holds one.
      onFileDrop={(file) => void media.accept(file)}
      onClick={handleClick}
      headerRight={
        <div className="flex items-center gap-0.5">
          {hasVideo ? (
            <button
              type="button"
              className="nodrag flex h-5 w-5 items-center justify-center rounded text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink-1"
              onClick={() => updateNodeData(props.id, { muted: !data.muted })}
              title={data.muted ? t('video.unmute') : t('video.mute')}
              aria-label={data.muted ? t('video.unmute') : t('video.mute')}
            >
              {data.muted ? <VolumeX size={10} /> : <Volume2 size={10} />}
            </button>
          ) : null}
          <button
            type="button"
            data-action="video-details"
            aria-expanded={detailsOpen}
            className={`nodrag flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-surface-2 ${
              detailsOpen ? 'text-kind-video' : 'text-ink-2 hover:text-ink-1'
            }`}
            onClick={toggleDetails}
            title={detailsOpen ? t('video.settingsHide') : t('video.settingsShow')}
            aria-label={detailsOpen ? t('video.settingsHide') : t('video.settingsShow')}
          >
            <ChevronDown
              size={10}
              className={`transition-transform ${detailsOpen ? 'rotate-180' : ''}`}
            />
          </button>
        </div>
      }
      overlay={
        <>
          {detailsOpen ? (
            <FloatingPanel
              title={t('video.panelTitle')}
              icon={<Film size={11} className="text-kind-video" />}
              testId="video-details"
              nodeId={props.id}
              width={312}
              placement="below"
              onClose={closeDetails}
              footer={
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-action="video-params"
                    aria-expanded={paramsOpen}
                    className={`nodrag flex h-7 items-center gap-1 rounded border px-1.5 text-[10px] tabular-nums transition-colors ${
                      paramsOpen
                        ? 'border-kind-video/60 bg-kind-video/15 text-kind-video'
                        : 'border-line text-ink-2 hover:bg-surface-2 hover:text-ink-1'
                    }`}
                    onClick={() => setParamsOpen((open) => !open)}
                    title={t('video.params')}
                  >
                    <SlidersHorizontal size={11} />
                    {ratioLabel(params.aspectRatio)}
                    <span className="text-ink-3">·</span>
                    {params.duration}s
                    <ChevronDown
                      size={10}
                      className={`transition-transform ${paramsOpen ? 'rotate-180' : ''}`}
                    />
                  </button>

                  <button
                    type="button"
                    data-action="video-generate"
                    className="nodrag flex h-7 flex-1 items-center justify-center gap-1.5 rounded
                      bg-kind-video/15 text-[11px] font-medium text-kind-video
                      transition-colors hover:bg-kind-video/25 disabled:opacity-50"
                    onClick={() => void generate()}
                    disabled={busy || submitting}
                  >
                    {busy || submitting ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Wand2 size={12} />
                    )}
                    {/* While a render is in flight the button carries the number
                        too: it is where the eye already is, having just been
                        clicked. */}
                    {busy
                      ? percent !== null
                        ? t('video.runningPercent', { percent })
                        : t('video.running')
                      : t('video.generate')}
                  </button>
                </div>
              }
            >
              <PromptField
                kind="video"
                label={t('video.promptLabel')}
                ariaLabel={t('video.promptLabel')}
                placeholder={
                  references.length > 0 ? t('video.promptWithRefs') : t('video.promptPlaceholder')
                }
                value={data.prompt ?? ''}
                references={references}
                expanded={promptExpanded}
                onToggleExpanded={togglePrompt}
                onChange={(prompt) =>
                  updateNodeData(
                    props.id,
                    { prompt },
                    { coalesceKey: `vprompt:${props.id}`, label: 'Edit prompt' },
                  )
                }
              />

              {references.length > 0 ? (
                <div className="mt-1.5">
                  <ReferenceStrip references={references} />
                </div>
              ) : null}

              {job ? (
                <div className="mt-1.5">
                  <JobStrip
                    job={job}
                    online={online}
                    percent={percent}
                    onCancel={() => job.promptId && void cancelGeneration(job.promptId)}
                    onClear={() => clearGeneration(props.id)}
                  />
                </div>
              ) : null}
            </FloatingPanel>
          ) : null}

          {paramsOpen ? (
            <ParamsPanel
              params={params}
              onChange={(patch) => updateVideoParams(props.id, patch)}
              onClose={() => setParamsOpen(false)}
            />
          ) : null}
        </>
      }
    >
      <div className="flex h-full w-full flex-col">
        {/* --- stage --------------------------------------------------- */}
        {hasVideo ? (
          <div data-video-stage className="relative min-h-0 flex-1 bg-black">
            <video
              src={data.previewUrl}
              className="nodrag h-full w-full object-contain"
              controls
              muted={data.muted ?? true}
              loop={data.loop ?? true}
              playsInline
              preload="metadata"
              onClick={handleVideoClick}
            />
            {typeof data.renderMs === 'number' ? (
              <div
                data-video-elapsed
                className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/65 px-1.5 py-0.5
                  text-[10px] tabular-nums text-white/90"
              >
                {t('video.elapsed', { time: formatRenderTime(data.renderMs, locale) })}
              </div>
            ) : null}
          </div>
        ) : (
          <div
            data-video-stage
            className="flex min-h-0 flex-1 cursor-pointer items-center justify-center px-2 py-2"
            style={{ background: 'rgb(var(--surface-2) / 0.6)' }}
          >
            <div
              className="flex max-h-full items-center justify-center rounded transition-colors"
              style={{
                aspectRatio: `${output.width} / ${output.height}`,
                width: output.width >= output.height ? '100%' : 'auto',
                height: output.width >= output.height ? 'auto' : '100%',
                maxWidth: '100%',
                maxHeight: '100%',
                background: 'rgba(127,127,127,.06)',
              }}
            >
              <div className="flex flex-col items-center gap-2 text-center">
                {busy ? (
                  <Loader2 size={32} className="animate-spin text-kind-video" />
                ) : (
                  <Clapperboard size={32} className="text-ink-3" />
                )}
                <EmptyPickButton onClick={() => void media.browse()} />
              </div>
            </div>
          </div>
        )}
      </div>
    </NodeShell>
  )
}

/**
 * The parameter panel.
 *
 * Floats beside the node rather than inside it, so the controls get room and the
 * preview keeps its own. Opens to the right normally and to the left when the
 * node sits in the right-hand third of the window, which is the case that would
 * otherwise push half the panel off-screen.
 */
function ParamsPanel({
  params,
  onChange,
  onClose,
}: {
  params: VideoGenerationParams
  onChange: (patch: Partial<VideoGenerationParams>) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const telaEngine = useTelaStore((s) => s.engine) === 'tela'
  const telaSteps = useTelaStore((s) => s.scheduleSteps)
  const root = useRef<HTMLDivElement | null>(null)
  // Placement, not the CSS property: opening right means `left: 100%`.
  const [side, setSide] = useState<'left' | 'right'>('right')
  const output = resolveOutputSize(params.aspectRatio, params.megapixels)
  const extended = isExtendedDuration(params.duration)

  useEffect(() => {
    const anchor = root.current?.parentElement?.getBoundingClientRect()
    if (!anchor) return

    // Measured against the canvas pane, not the window: the inspector covers
    // the window's right edge, and a panel placed there would be invisible.
    const pane = root.current?.closest('.react-flow')?.getBoundingClientRect()
    const rightEdge = pane?.right ?? window.innerWidth
    const leftEdge = pane?.left ?? 0
    const rightRoom = rightEdge - anchor.right - 10
    const leftRoom = anchor.left - leftEdge - 10

    setSide(rightRoom >= 268 || rightRoom >= leftRoom ? 'right' : 'left')
  }, [])

  return (
    <div
      ref={root}
      data-video-params-panel
      className="nodrag nowheel absolute z-40 w-[268px] overflow-hidden rounded-lg border
        border-line bg-surface-1 shadow-float"
      style={{
        top: 34,
        ...(side === 'right'
          ? { left: 'calc(100% + 10px)' }
          : { right: 'calc(100% + 10px)' }),
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <header className="flex h-8 items-center gap-1.5 border-b border-line px-2.5">
        <SlidersHorizontal size={11} className="text-kind-video" />
        <span className="flex-1 text-[11px] font-medium text-ink-1">{t('video.params')}</span>
        <button
          type="button"
          className="flex h-5 w-5 items-center justify-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink-1"
          onClick={onClose}
          aria-label={t('action.close')}
        >
          <ChevronDown size={12} className="rotate-180" />
        </button>
      </header>

      <div className="max-h-[440px] overflow-y-auto px-2.5 py-2">
        {/* ratio: landscape and portrait, the workflow's own eight */}
        <p className="mb-1 text-[9px] uppercase tracking-wider text-ink-3">{t('video.ratio')}</p>
        <p className="mb-1 text-[9.5px] text-ink-3">{t('video.landscape')}</p>
        <div className="mb-1 grid grid-cols-4 gap-1">
          {LANDSCAPE_RATIOS.map((ratio) => (
            <RatioChip
              key={ratio}
              ratio={ratio}
              active={params.aspectRatio === ratio}
              onClick={() => onChange({ aspectRatio: ratio })}
            />
          ))}
        </div>
        <p className="mb-1 text-[9.5px] text-ink-3">{t('video.portrait')}</p>
        <div className="mb-2 grid grid-cols-4 gap-1">
          {PORTRAIT_RATIOS.map((ratio) => (
            <RatioChip
              key={ratio}
              ratio={ratio}
              active={params.aspectRatio === ratio}
              onClick={() => onChange({ aspectRatio: ratio })}
            />
          ))}
        </div>

        {/* resolution: megapixels, the workflow's real control */}
        <p className="mb-1 text-[9px] uppercase tracking-wider text-ink-3">
          {t('video.resolution')}
        </p>
        <div className="mb-2 grid grid-cols-4 gap-1">
          {RESOLUTION_PRESETS.map((preset) => (
            <button
              key={preset.megapixels}
              type="button"
              data-resolution={preset.label}
              aria-pressed={params.megapixels === preset.megapixels}
              className={`flex h-9 flex-col items-center justify-center rounded border text-[9.5px] tabular-nums transition-colors ${
                params.megapixels === preset.megapixels
                  ? 'border-kind-video/60 bg-kind-video/15 text-kind-video'
                  : 'border-line text-ink-2 hover:bg-surface-2 hover:text-ink-1'
              }`}
              onClick={() => onChange({ megapixels: preset.megapixels })}
            >
              <span className="font-medium">{preset.label}</span>
              <span className="text-[8.5px] opacity-70">{preset.megapixels}MP</span>
            </button>
          ))}
        </div>

        {/* duration */}
        <div className="mb-1 flex items-baseline justify-between">
          <span className="text-[9px] uppercase tracking-wider text-ink-3">
            {t('video.duration')}
          </span>
          <span
            data-duration-value
            className={`text-[10.5px] tabular-nums ${extended ? 'text-kind-danger' : 'text-ink-2'}`}
          >
            {params.duration}s · {durationToFrames(params.duration)}f
          </span>
        </div>
        <div className="mb-1 flex flex-wrap gap-1">
          {DURATION_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              data-duration={preset}
              aria-pressed={params.duration === preset}
              className={`h-5 rounded border px-1.5 text-[9.5px] tabular-nums transition-colors ${
                params.duration === preset
                  ? 'border-kind-video/60 bg-kind-video/15 text-kind-video'
                  : 'border-line text-ink-2 hover:bg-surface-2 hover:text-ink-1'
              }`}
              onClick={() => onChange({ duration: preset })}
            >
              {preset}s
            </button>
          ))}
        </div>
        <input
          data-duration-slider
          type="range"
          className="h-1 w-full cursor-pointer accent-[#C2C4C9]"
          min={MIN_DURATION}
          max={MAX_DURATION}
          step={1}
          value={params.duration}
          onChange={(event) => onChange({ duration: Number(event.target.value) })}
          aria-label={t('video.freeDuration')}
        />
        {extended ? (
          <p className="mt-1 text-[9px] leading-tight text-kind-danger">
            {t('video.extendedWarning')}
          </p>
        ) : null}

        {/* steps */}
        <div className="mt-2 flex items-center gap-2">
          <span className="flex-1 text-[9px] uppercase tracking-wider text-ink-3">
            {t('video.steps')}
          </span>
          {telaEngine ? (
            <>
              <input
                data-steps-input
                type="number"
                value={telaSteps ?? ''}
                placeholder="—"
                readOnly
                disabled
                className="h-5 w-14 rounded border border-line bg-surface-2/40 px-1 text-right
                  text-[10.5px] tabular-nums text-ink-1 opacity-70 outline-none"
                aria-label={t('video.steps')}
                title={t('video.stepsEngine')}
              />
              <span className="text-[9.5px] text-ink-3">{t('video.stepsEngine')}</span>
            </>
          ) : (
            <>
              <input
                data-steps-input
                type="number"
                min={STEP_RANGE.min}
                max={STEP_RANGE.max}
                step={1}
                value={params.steps}
                onChange={(event) => onChange({ steps: Number(event.target.value) })}
                className="h-5 w-14 rounded border border-line bg-surface-2/40 px-1 text-right
                  text-[10.5px] tabular-nums text-ink-1 outline-none focus:border-kind-video/70"
                aria-label={t('video.steps')}
              />
              <span className="text-[9.5px] text-ink-3">
                {params.steps === STEPS_DEFAULT ? t('video.default') : t('video.custom')}
              </span>
            </>
          )}
        </div>

        {/* seed */}
        <div className="mt-1.5 flex items-center gap-1.5">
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
              text-[10.5px] tabular-nums text-ink-1 outline-none focus:border-kind-video/70"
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

        <div className="mt-2 rounded border border-line bg-surface-2/50 px-1.5 py-1 text-[9.5px] tabular-nums text-ink-3">
          {ratioName(params.aspectRatio)} · {output.width}×{output.height} · {durationToFrames(params.duration)}f
          @24fps
        </div>
      </div>
    </div>
  )
}

function RatioChip({
  ratio,
  active,
  onClick,
}: {
  ratio: AspectRatio
  active: boolean
  onClick: () => void
}) {
  // `ratio` is the full label — "16:9 (Widescreen)" — so the numbers have to be
  // parsed out of it, not split on the colon.
  const [w, h] = ratioParts(ratio)
  const wide = w >= h
  return (
    <button
      type="button"
      data-ratio={ratioLabel(ratio)}
      aria-pressed={active}
      title={ratio}
      className={`flex h-9 flex-col items-center justify-center gap-0.5 rounded border text-[9.5px] tabular-nums transition-colors ${
        active
          ? 'border-kind-video/60 bg-kind-video/15 text-kind-video'
          : 'border-line text-ink-2 hover:bg-surface-2 hover:text-ink-1'
      }`}
      onClick={onClick}
    >
      {/* A shape says the ratio faster than the numbers do. */}
      <span
        className="block rounded-[1px] border border-current opacity-70"
        style={{
          width: wide ? 15 : Math.max(5, (15 * w) / h),
          height: wide ? Math.max(5, (15 * h) / w) : 15,
        }}
      />
      {ratioLabel(ratio)}
    </button>
  )
}
