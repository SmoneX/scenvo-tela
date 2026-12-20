/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Right rail: properties of the current selection, or project information when
 * nothing is selected.
 */

import {
  Copy,
  FileSpreadsheet,
  FileText,
  FlipHorizontal,
  FlipVertical,
  Layers,
  Lock,
  LockOpen,
  RotateCcw,
  Dices,
  RotateCw,
  Trash2,
  Undo2,
} from 'lucide-react'

import {
  AUDIO_EMOTION_STRENGTH_RANGE,
  AUDIO_SPEED_RANGE,
  DURATION_PRESETS,
  IMAGE_MODES,
  IMAGE_ASPECTS,
  IMAGE_RESOLUTION_PRESETS,
  IMAGE_SOURCE_RESOLUTION,
  LANDSCAPE_RATIOS,
  MAX_DURATION,
  MIN_DURATION,
  PORTRAIT_RATIOS,
  RESOLUTION_PRESETS,
  STEP_RANGE,
  TTS_EMOTIONS,
  TTS_LANGUAGES,
  audioSpeed,
  durationFactorForSpeed,
  durationToFrames,
  isExtendedDuration,
  normalizeAudioParams,
  normalizeImageParams,
  normalizeParams,
  randomSeed,
  ratioLabel,
  resolveOutputSize,
  textImageSize,
} from '@scenvo/core'
import type {
  AudioNodeData,
  GroupNodeData,
  ImageNodeData,
  ScriptNodeData,
  TextNodeData,
  VideoNodeData,
} from '@scenvo/core'

import { KIND_COLOR } from './nodes/NodeShell'
import { downloadText } from '@/lib/files'
import { formatDuration, formatRenderTime } from '@/lib/media'
import { shotsToCsv, shotsToMarkdown } from '@/lib/scriptExport'
import { useCanvasStore } from '@/store/canvasStore'
import { useTelaStore } from '@/providers/tela/telaStore'
import { useI18n, useUiStore } from '@/store/uiStore'

export function Inspector() {
  const { t } = useI18n()
  const doc = useCanvasStore((s) => s.doc)
  const selection = useCanvasStore((s) => s.selection)
  const removeNodes = useCanvasStore((s) => s.removeNodes)
  const duplicateNodes = useCanvasStore((s) => s.duplicateNodes)
  const groupSelection = useCanvasStore((s) => s.groupSelection)
  const pushToast = useUiStore((s) => s.pushToast)

  const selected = doc.nodes.filter((n) => selection.includes(n.id))

  return (
    <aside className="flex w-[232px] shrink-0 flex-col border-l border-line bg-surface-1">
      <div className="flex h-9 shrink-0 items-center border-b border-line px-3">
        <span className="text-2xs font-medium uppercase tracking-wider text-ink-3">
          {t('panel.inspector')}
        </span>
      </div>

      <div className="nowheel min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        {selected.length === 0 ? (
          <div className="p-3">
            <p className="text-[11.5px] text-ink-2">{t('panel.noSelection')}</p>
            <p className="mt-1 text-2xs leading-relaxed text-ink-3">
              {t('panel.noSelectionHint')}
            </p>

            <div className="mt-4 space-y-2 border-t border-line pt-3">
              <Row label={t('panel.statNodes')} value={String(doc.nodes.length)} />
              <Row label={t('panel.statConnections')} value={String(doc.edges.length)} />
              <Row label={t('panel.statFormat')} value=".scv v1" />
            </div>
          </div>
        ) : selected.length > 1 ? (
          <div className="p-3">
            <p className="text-[11.5px] text-ink-1">
              {t('panel.multiSelection', { count: selected.length })}
            </p>
            <p className="mt-1 text-2xs text-ink-3">{t('panel.multiSelectionHint')}</p>

            <div className="mt-3 flex flex-col gap-1">
              <ActionRow
                icon={<Copy size={12} />}
                label={t('action.duplicate')}
                onClick={() => duplicateNodes(selection)}
              />
              <ActionRow
                icon={<Layers size={12} />}
                label={t('action.group')}
                onClick={() => groupSelection()}
              />
              <ActionRow
                icon={<Trash2 size={12} />}
                label={t('action.delete')}
                danger
                onClick={() => {
                  removeNodes(selection)
                  pushToast(t('toast.deleted', { count: selection.length }), 'info')
                }}
              />
            </div>
          </div>
        ) : (
          <SingleNodeInspector nodeId={selected[0]?.id ?? ''} />
        )}
      </div>
    </aside>
  )
}

function SingleNodeInspector({ nodeId }: { nodeId: string }) {
  const { t } = useI18n()
  const node = useCanvasStore((s) => s.doc.nodes.find((n) => n.id === nodeId))
  const setNodeTitle = useCanvasStore((s) => s.setNodeTitle)
  const setNodeNote = useCanvasStore((s) => s.setNodeNote)
  const toggleLock = useCanvasStore((s) => s.toggleLock)
  const removeNodes = useCanvasStore((s) => s.removeNodes)
  const duplicateNodes = useCanvasStore((s) => s.duplicateNodes)
  const bringToFront = useCanvasStore((s) => s.bringToFront)

  if (!node) return null

  const accent = KIND_COLOR[node.type]
  const title = node.title ?? t(`node.${node.type}` as never)

  return (
    <div className="p-3">
      <div className="flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full" style={{ background: accent }} />
        <span className="text-2xs uppercase tracking-wider" style={{ color: accent }}>
          {t(`node.${node.type}` as never)}
        </span>
      </div>

      <input
        className="field mt-2"
        value={title}
        onChange={(event) => setNodeTitle(node.id, event.target.value)}
        placeholder={t('app.rename')}
        aria-label={t('app.rename')}
      />

      <div className="mt-3 space-y-1.5">
        {node.type === 'text' ? <TextDetails data={node.data as TextNodeData} /> : null}
        {node.type === 'image' ? (
          <>
            <ImageDetails data={node.data as ImageNodeData} />
            <ImageTransform nodeId={node.id} data={node.data as ImageNodeData} />
            <ImageParamsPanel nodeId={node.id} data={node.data as ImageNodeData} />
          </>
        ) : null}
        {node.type === 'video' ? (
          <>
            <VideoDetails data={node.data as VideoNodeData} />
            <VideoParamsPanel nodeId={node.id} data={node.data as VideoNodeData} />
          </>
        ) : null}
        {node.type === 'audio' ? (
          <>
            <AudioDetails data={node.data as AudioNodeData} />
            <AudioParamsPanel nodeId={node.id} data={node.data as AudioNodeData} />
          </>
        ) : null}
        {node.type === 'script' ? (
          <>
            <ScriptDetails data={node.data as ScriptNodeData} />
            <ScriptExport nodeId={node.id} data={node.data as ScriptNodeData} />
          </>
        ) : null}
        {node.type === 'group' ? <GroupDetails data={node.data as GroupNodeData} /> : null}
      </div>

      <div className="mt-3 border-t border-line pt-3">
        <SectionTitle>{t('panel.geometry')}</SectionTitle>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          <Stat label="W" value={`${Math.round(node.size.width)}`} />
          <Stat label="H" value={`${Math.round(node.size.height)}`} />
        </div>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          <Stat label="X" value={`${Math.round(node.position.x)}`} />
          <Stat label="Y" value={`${Math.round(node.position.y)}`} />
        </div>
      </div>

      <div className="mt-3 border-t border-line pt-3">
        <SectionTitle>{t('panel.note')}</SectionTitle>
        <textarea
          className="field mt-1.5 h-16 resize-none leading-relaxed"
          value={node.data.note ?? ''}
          onChange={(event) => setNodeNote(node.id, event.target.value)}
          placeholder={t('panel.notePlaceholder')}
        />
      </div>

      <div className="mt-3 flex flex-col gap-1 border-t border-line pt-3">
        <ActionRow
          icon={node.locked ? <LockOpen size={12} /> : <Lock size={12} />}
          label={node.locked ? t('action.unlock') : t('action.lock')}
          onClick={() => toggleLock(node.id)}
        />
        <ActionRow
          icon={<Copy size={12} />}
          label={t('action.duplicate')}
          onClick={() => duplicateNodes([node.id])}
        />
        <ActionRow
          icon={<Layers size={12} />}
          label={t('panel.bringToFront')}
          onClick={() => bringToFront([node.id])}
        />
        <ActionRow
          icon={<Trash2 size={12} />}
          label={t('action.delete')}
          danger
          onClick={() => removeNodes([node.id])}
        />
      </div>
    </div>
  )
}

// --- per-type detail blocks -------------------------------------------------

function TextDetails({ data }: { data: TextNodeData }) {
  const { t } = useI18n()
  return <Row label={t('panel.characters')} value={String(data.text.length)} />
}

function ImageDetails({ data }: { data: ImageNodeData }) {
  const { t } = useI18n()
  return (
    <>
      <Row label={t('panel.file')} value={data.fileName ?? '—'} truncate />
      <Row
        label={t('panel.size')}
        value={data.width && data.height ? `${data.width} × ${data.height}` : '—'}
      />
      <Row
        label={t('panel.fit')}
        value={data.fit === 'cover' ? t('panel.fitCover') : t('panel.fitContain')}
      />
    </>
  )
}

function VideoDetails({ data }: { data: VideoNodeData }) {
  const { t } = useI18n()
  const locale = useUiStore((s) => s.locale)
  return (
    <>
      <Row label={t('panel.file')} value={data.fileName ?? '—'} truncate />
      <Row label={t('panel.duration')} value={formatDuration(data.duration)} />
      <Row
        label={t('panel.size')}
        value={data.width && data.height ? `${data.width} × ${data.height}` : '—'}
      />
      {typeof data.renderMs === 'number' ? (
        <Row label={t('panel.renderTime')} value={formatRenderTime(data.renderMs, locale)} />
      ) : null}
    </>
  )
}

/**
 * Generation settings for a video node.
 *
 * The node has the same controls in its popover; this panel exists for people
 * who work from the right-hand rail and for when a value needs to be read while
 * the node is zoomed out too far to read.
 */
function VideoParamsPanel({ nodeId, data }: { nodeId: string; data: VideoNodeData }) {
  const { t } = useI18n()
  const telaEngine = useTelaStore((s) => s.engine) === 'tela'
  const telaSteps = useTelaStore((s) => s.scheduleSteps)
  const updateVideoParams = useCanvasStore((s) => s.updateVideoParams)

  const params = normalizeParams(data.params)
  const output = resolveOutputSize(params.aspectRatio, params.megapixels)

  return (
    <div className="mt-2 border-t border-line pt-2">
      <SectionTitle>{t('video.params')}</SectionTitle>

      <Field label={t('video.ratio')}>
        <p className="mb-1 text-[9.5px] text-ink-3">{t('video.landscape')}</p>
        <div className="grid grid-cols-4 gap-1">
          {LANDSCAPE_RATIOS.map((ratio) => (
            <Chip
              key={ratio}
              active={params.aspectRatio === ratio}
              onClick={() => updateVideoParams(nodeId, { aspectRatio: ratio })}
              label={ratioLabel(ratio)}
            />
          ))}
        </div>
        <p className="mb-1 mt-1.5 text-[9.5px] text-ink-3">{t('video.portrait')}</p>
        <div className="grid grid-cols-4 gap-1">
          {PORTRAIT_RATIOS.map((ratio) => (
            <Chip
              key={ratio}
              active={params.aspectRatio === ratio}
              onClick={() => updateVideoParams(nodeId, { aspectRatio: ratio })}
              label={ratioLabel(ratio)}
            />
          ))}
        </div>
      </Field>

      <Field label={t('video.resolution')}>
        <div className="grid grid-cols-4 gap-1">
          {RESOLUTION_PRESETS.map((preset) => (
            <Chip
              key={preset.megapixels}
              active={params.megapixels === preset.megapixels}
              onClick={() => updateVideoParams(nodeId, { megapixels: preset.megapixels })}
              label={preset.label}
            />
          ))}
        </div>
      </Field>

      <Field label={t('video.duration')}>
        <div className="flex flex-wrap gap-1">
          {DURATION_PRESETS.map((preset) => (
            <Chip
              key={preset}
              active={params.duration === preset}
              onClick={() => updateVideoParams(nodeId, { duration: preset })}
              label={`${preset}s`}
            />
          ))}
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <input
            data-inspector-duration
            className="h-1 min-w-0 flex-1 cursor-pointer accent-[#C2C4C9]"
            type="range"
            min={MIN_DURATION}
            max={MAX_DURATION}
            step={1}
            value={params.duration}
            onChange={(event) =>
              updateVideoParams(nodeId, { duration: Number(event.target.value) })
            }
            aria-label={t('video.freeDuration')}
          />
          <span
            className={`w-10 shrink-0 text-right text-[10.5px] tabular-nums ${
              isExtendedDuration(params.duration) ? 'text-kind-danger' : 'text-ink-2'
            }`}
          >
            {params.duration}s
          </span>
        </div>
        {isExtendedDuration(params.duration) ? (
          <p className="mt-1 text-[9.5px] leading-tight text-kind-danger">
            {t('video.extendedWarning')}
          </p>
        ) : null}
      </Field>

      <Field label={t('video.steps')}>
        {telaEngine ? (
          <>
            <input
              className="field opacity-70"
              type="number"
              value={telaSteps ?? ''}
              placeholder="—"
              readOnly
              disabled
              aria-label={t('video.steps')}
              title={t('video.stepsEngine')}
            />
            <p className="mt-1 text-[10px] leading-tight text-ink-3">{t('video.stepsEngine')}</p>
          </>
        ) : (
          <input
            className="field"
            type="number"
            min={STEP_RANGE.min}
            max={STEP_RANGE.max}
            step={1}
            value={params.steps}
            onChange={(event) => updateVideoParams(nodeId, { steps: Number(event.target.value) })}
            aria-label={t('video.steps')}
          />
        )}
      </Field>

      <Field label={t('video.seed')}>
        <div className="flex gap-1">
          <input
            className="field"
            type="number"
            min={0}
            step={1}
            value={params.seed ?? ''}
            placeholder={t('video.randomSeed')}
            aria-label={t('video.seed')}
            onChange={(event) => {
              const raw = event.target.value.trim()
              updateVideoParams(nodeId, { seed: raw === '' ? null : Number(raw) })
            }}
          />
          <button
            type="button"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-line
              text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink-1"
            onClick={() => updateVideoParams(nodeId, { seed: randomSeed() })}
            title={t('video.randomSeed')}
            aria-label={t('video.randomSeed')}
          >
            <Dices size={12} />
          </button>
        </div>
      </Field>

      <div className="mt-1.5 rounded-md border border-line bg-surface-2/50 px-2 py-1.5 text-[10.5px] tabular-nums text-ink-3">
        {output.width} × {output.height} · {durationToFrames(params.duration)} frames
      </div>
    </div>
  )
}

/**
 * Image-edit settings, mirroring the node's own panel.
 *
 * The aspect ratio is absent on purpose: the Qwen workflow's latent takes the
 * first reference's shape, so the source picture already decides the frame.
 * The four workflows differ only in that branch, so the mode switch is the one
 * setting besides size and seed that every run shares.
 */
function ImageParamsPanel({ nodeId, data }: { nodeId: string; data: ImageNodeData }) {
  const { t } = useI18n()
  const updateImageParams = useCanvasStore((s) => s.updateImageParams)
  const params = normalizeImageParams(data.params)
  const frame = params.mode === 'text' ? textImageSize(params.resolution, params.aspect) : null

  return (
    <div className="mt-2 border-t border-line pt-2">
      <SectionTitle>{t('image.editTitle')}</SectionTitle>

      <Field label={t('image.mode')}>
        <div className="grid grid-cols-3 gap-1">
          {IMAGE_MODES.map((mode) => (
            <Chip
              key={mode}
              label={t(`image.mode.${mode}`)}
              active={params.mode === mode}
              onClick={() => updateImageParams(nodeId, { mode })}
              tone="image"
            />
          ))}
        </div>
      </Field>

      {params.mode === 'text' ? (
        <Field label={t('image.aspect')}>
          <div className="grid grid-cols-3 gap-1">
            {IMAGE_ASPECTS.map((aspect) => (
              <Chip
                key={aspect}
                label={aspect === 'auto' ? t('image.aspectAuto') : ratioLabel(aspect)}
                active={params.aspect === aspect}
                onClick={() => updateImageParams(nodeId, { aspect })}
                tone="image"
              />
            ))}
          </div>
          {frame ? (
            <p data-image-frame className="mt-1 text-right text-[10px] tabular-nums text-ink-3">
              {frame.width} × {frame.height}
            </p>
          ) : null}
        </Field>
      ) : null}

      <Field label={t('image.resolution')}>
        <div className={`grid gap-1 ${params.mode === 'text' ? 'grid-cols-2' : 'grid-cols-3'}`}>
          {params.mode === 'text' ? null : (
            <Chip
              label={t('image.sourceSize')}
              active={params.resolution === IMAGE_SOURCE_RESOLUTION}
              onClick={() => updateImageParams(nodeId, { resolution: IMAGE_SOURCE_RESOLUTION })}
              tone="image"
            />
          )}
          {IMAGE_RESOLUTION_PRESETS.map((preset) => (
            <Chip
              key={preset.value}
              label={preset.label}
              active={params.resolution === preset.value}
              onClick={() => updateImageParams(nodeId, { resolution: preset.value })}
              tone="image"
            />
          ))}
        </div>
      </Field>

      <SeedField
        value={params.seed}
        onChange={(seed) => updateImageParams(nodeId, { seed })}
        tone="image"
      />
    </div>
  )
}

/** Voice, pacing and seed for the IndexTTS workflow. */
function AudioParamsPanel({ nodeId, data }: { nodeId: string; data: AudioNodeData }) {
  const { t } = useI18n()
  const updateAudioParams = useCanvasStore((s) => s.updateAudioParams)
  const params = normalizeAudioParams(data.params)

  return (
    <div className="mt-2 border-t border-line pt-2">
      <SectionTitle>{t('audio.ttsTitle')}</SectionTitle>

      <Field label={t('audio.language')}>
        <div className="flex flex-wrap gap-1">
          {TTS_LANGUAGES.map((language) => (
            <Chip
              key={language.id}
              label={language.label}
              active={params.language === language.id}
              onClick={() => updateAudioParams(nodeId, { language: language.id })}
              tone="audio"
            />
          ))}
        </div>
      </Field>

      <Field label={t('audio.emotion')}>
        <div className="grid grid-cols-3 gap-1">
          <Chip
            label={t('audio.emotionAuto')}
            active={params.emotion === 'auto'}
            onClick={() => updateAudioParams(nodeId, { emotion: 'auto' })}
            tone="audio"
          />
          {TTS_EMOTIONS.map((emotion) => (
            <Chip
              key={emotion.id}
              label={t(`audio.emotion.${emotion.id}`)}
              active={params.emotion === emotion.id}
              onClick={() => updateAudioParams(nodeId, { emotion: emotion.id })}
              tone="audio"
            />
          ))}
        </div>
      </Field>

      {params.emotion !== 'auto' ? (
        <Field label={t('audio.emotionStrength')}>
          <div className="flex items-center gap-2">
            <input
              data-inspector-emotion-strength
              className="h-1 min-w-0 flex-1 cursor-pointer accent-[#C2C4C9]"
              type="range"
              min={AUDIO_EMOTION_STRENGTH_RANGE.min}
              max={AUDIO_EMOTION_STRENGTH_RANGE.max}
              step={AUDIO_EMOTION_STRENGTH_RANGE.step}
              value={params.emotionStrength}
              onChange={(event) =>
                updateAudioParams(nodeId, { emotionStrength: Number(event.target.value) })
              }
              aria-label={t('audio.emotionStrength')}
            />
            <span className="w-10 shrink-0 text-right text-[10.5px] tabular-nums text-ink-2">
              {Math.round(params.emotionStrength * 100)}%
            </span>
          </div>
        </Field>
      ) : null}

      <Field label={t('audio.speed')}>
        <div className="flex items-center gap-2">
          <input
            data-inspector-duration-factor
            className="h-1 min-w-0 flex-1 cursor-pointer accent-[#C2C4C9]"
            type="range"
            min={AUDIO_SPEED_RANGE.min}
            max={AUDIO_SPEED_RANGE.max}
            step={AUDIO_SPEED_RANGE.step}
            value={audioSpeed(params.durationFactor)}
            onChange={(event) =>
              updateAudioParams(nodeId, {
                durationFactor: durationFactorForSpeed(Number(event.target.value)),
              })
            }
            aria-label={t('audio.speed')}
          />
          <span className="w-10 shrink-0 text-right text-[10.5px] tabular-nums text-ink-2">
            ×{audioSpeed(params.durationFactor).toFixed(2)}
          </span>
        </div>
      </Field>

      <SeedField
        value={params.seed}
        onChange={(seed) => updateAudioParams(nodeId, { seed })}
        tone="audio"
      />
    </div>
  )
}

/** Seed input plus a roll button, shared by the image and audio panels. */
function SeedField({
  value,
  onChange,
  tone,
}: {
  value: number | null
  onChange: (seed: number | null) => void
  tone: 'image' | 'audio'
}) {
  const { t } = useI18n()

  return (
    <Field label={t('video.seed')}>
      <div className="flex gap-1">
        <input
          className="field"
          type="number"
          min={0}
          step={1}
          value={value ?? ''}
          placeholder={t('video.randomSeed')}
          aria-label={t('video.seed')}
          onChange={(event) => {
            const raw = event.target.value.trim()
            onChange(raw === '' ? null : Number(raw))
          }}
        />
        <button
          type="button"
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded border border-line
            transition-colors hover:bg-surface-2 ${TONE_TEXT[tone]}`}
          onClick={() => onChange(randomSeed())}
          title={t('video.randomSeed')}
          aria-label={t('video.randomSeed')}
        >
          <Dices size={12} />
        </button>
      </div>
    </Field>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mt-1.5">
      {label ? (
        <span className="mb-0.5 block text-[9.5px] uppercase tracking-wide text-ink-3">{label}</span>
      ) : null}
      {children}
    </div>
  )
}

type ParamTone = 'video' | 'image' | 'audio'

const TONE_ACTIVE: Record<ParamTone, string> = {
  video: 'border-kind-video/60 bg-kind-video/15 text-kind-video',
  image: 'border-kind-image/60 bg-kind-image/15 text-kind-image',
  audio: 'border-kind-audio/60 bg-kind-audio/15 text-kind-audio',
}

const TONE_TEXT: Record<ParamTone, string> = {
  video: 'text-ink-2 hover:text-ink-1',
  image: 'text-kind-image',
  audio: 'text-kind-audio',
}

function Chip({
  label,
  active,
  onClick,
  tone = 'video',
}: {
  label: string
  active: boolean
  onClick: () => void
  tone?: ParamTone
}) {
  return (
    <button
      type="button"
      className={`h-6 flex-1 rounded border text-[10.5px] tabular-nums transition-colors ${
        active ? TONE_ACTIVE[tone] : 'border-line text-ink-2 hover:bg-surface-2 hover:text-ink-1'
      }`}
      onClick={onClick}
      aria-pressed={active}
    >
      {label}
    </button>
  )
}

function AudioDetails({ data }: { data: AudioNodeData }) {
  const { t } = useI18n()
  return (
    <>
      <Row label={t('panel.file')} value={data.fileName ?? '—'} truncate />
      <Row label={t('panel.duration')} value={formatDuration(data.duration)} />
      <Row
        label={t('panel.waveform')}
        value={
          data.waveform?.length
            ? t('panel.waveformSamples', { count: data.waveform.length })
            : '—'
        }
      />
    </>
  )
}

function ScriptDetails({ data }: { data: ScriptNodeData }) {
  const { t } = useI18n()
  const total = data.shots.reduce((sum, shot) => sum + (shot.duration || 0), 0)
  return (
    <>
      <Row label={t('panel.shots')} value={String(data.shots.length)} />
      <Row label={t('panel.total')} value={formatDuration(total)} />
      <Row label={t('panel.synopsis')} value={`${data.synopsis.length}`} />
    </>
  )
}

function GroupDetails({ data }: { data: GroupNodeData }) {
  const { t } = useI18n()
  return <Row label={t('panel.label')} value={data.label} truncate />
}

/**
 * Non-destructive orientation controls.
 *
 * These change how the image is *displayed*, never the stored asset, so a
 * rotation can always be undone by rotating back.
 */
function ImageTransform({ nodeId, data }: { nodeId: string; data: ImageNodeData }) {
  const { t } = useI18n()
  const updateNodeData = useCanvasStore((s) => s.updateNodeData)

  if (!data.previewUrl) return null

  const rotate = (delta: 90 | -90) => {
    const current = data.rotation ?? 0
    const next = (((current + delta) % 360) + 360) % 360
    updateNodeData(nodeId, { rotation: next as 0 | 90 | 180 | 270 })
  }

  return (
    <div className="mt-2 border-t border-line pt-2">
      <SectionTitle>{t('panel.fit')}</SectionTitle>
      <div className="mt-1.5 flex gap-1">
        <TransformButton
          label={t('image.rotateLeft')}
          onClick={() => rotate(-90)}
          icon={<RotateCcw size={12} />}
        />
        <TransformButton
          label={t('image.rotateRight')}
          onClick={() => rotate(90)}
          icon={<RotateCw size={12} />}
        />
        <TransformButton
          label={t('image.flipH')}
          onClick={() => updateNodeData(nodeId, { flipX: !data.flipX })}
          icon={<FlipHorizontal size={12} />}
          active={data.flipX}
        />
        <TransformButton
          label={t('image.flipV')}
          onClick={() => updateNodeData(nodeId, { flipY: !data.flipY })}
          icon={<FlipVertical size={12} />}
          active={data.flipY}
        />
        {data.rotation || data.flipX || data.flipY ? (
          <TransformButton
            label={t('image.resetTransform')}
            onClick={() =>
              updateNodeData(nodeId, { rotation: 0, flipX: false, flipY: false })
            }
            icon={<Undo2 size={12} />}
          />
        ) : null}
      </div>
    </div>
  )
}

function TransformButton({
  label,
  onClick,
  icon,
  active,
}: {
  label: string
  onClick: () => void
  icon: React.ReactNode
  active?: boolean
}) {
  return (
    <button
      type="button"
      className={`flex h-6 flex-1 items-center justify-center rounded border transition-colors ${
        active
          ? 'border-accent/60 bg-accent/15 text-accent'
          : 'border-line text-ink-2 hover:bg-surface-2 hover:text-ink-1'
      }`}
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
    >
      {icon}
    </button>
  )
}

/** Exports the shot list as a spreadsheet or a markdown table. */
function ScriptExport({ nodeId, data }: { nodeId: string; data: ScriptNodeData }) {
  const { t } = useI18n()
  const docName = useCanvasStore((s) => s.doc.meta.name)
  const pushToast = useUiStore((s) => s.pushToast)
  const node = useCanvasStore((s) => s.doc.nodes.find((n) => n.id === nodeId))

  if (data.shots.length === 0) return null

  const base = (node?.title ?? docName).replace(/[\\/:*?"<>|]/g, '').trim() || 'shotlist'

  return (
    <div className="mt-2 border-t border-line pt-2">
      <SectionTitle>{t('panel.shots')}</SectionTitle>
      <div className="mt-1.5 flex flex-col gap-1">
        <button
          type="button"
          className="flex h-7 items-center gap-1.5 rounded-md border border-line px-2
            text-[11.5px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink-1"
          onClick={() => {
            const name = `${base}.csv`
            downloadText(shotsToCsv(data), name, 'text/csv')
            pushToast(t('script.exported', { name }), 'success')
          }}
        >
          <FileSpreadsheet size={12} />
          {t('script.exportCsv')}
        </button>
        <button
          type="button"
          className="flex h-7 items-center gap-1.5 rounded-md border border-line px-2
            text-[11.5px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink-1"
          onClick={() => {
            const name = `${base}.md`
            downloadText(shotsToMarkdown(data, base), name, 'text/markdown')
            pushToast(t('script.exported', { name }), 'success')
          }}
        >
          <FileText size={12} />
          {t('script.exportMarkdown')}
        </button>
      </div>
    </div>
  )
}

// --- primitives -------------------------------------------------------------

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-2xs font-medium uppercase tracking-wider text-ink-3">{children}</span>
  )
}

function Row({ label, value, truncate }: { label: string; value: string; truncate?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="shrink-0 text-2xs text-ink-3">{label}</span>
      <span
        className={`text-right text-2xs text-ink-2 ${truncate ? 'nowrap-ellipsis max-w-[130px]' : ''}`}
        title={truncate ? value : undefined}
      >
        {value}
      </span>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-surface-2 px-2 py-1.5">
      <div className="text-2xs text-ink-3">{label}</div>
      <div className="mt-0.5 text-[11.5px] font-medium text-ink-1">{value}</div>
    </div>
  )
}

function ActionRow({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ReactNode
  label: string
  onClick: () => void
  danger?: boolean
}) {
  return (
    <button
      type="button"
      className={`flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-[11.5px]
        transition-colors ${
          danger
            ? 'text-ink-2 hover:bg-kind-danger/12 hover:text-kind-danger'
            : 'text-ink-2 hover:bg-surface-2 hover:text-ink-1'
        }`}
      onClick={onClick}
    >
      {icon}
      {label}
    </button>
  )
}
