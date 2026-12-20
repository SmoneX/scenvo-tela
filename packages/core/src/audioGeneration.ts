/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Speech parameters for the IndexTTS 2.5 workflow.
 *
 * IndexTTS clones a voice from a short reference recording, so a request is
 * always "this text, in that voice". Pacing and emotion are the two expressive
 * controls the node exposes: pacing is its `duration_factor`, emotion is an
 * eight-dimension vector in a fixed order that the node scales with `emo_alpha`.
 * Everything else (sampling temperature, beam count, subtitle output) stays at
 * the workflow's tuned defaults.
 */

export type TtsLanguage = 'zh' | 'en' | 'ja' | 'es' | 'ar'

export interface TtsLanguageOption {
  id: TtsLanguage
  label: string
}

/** The five languages the node declares, in its own order. */
export const TTS_LANGUAGES: readonly TtsLanguageOption[] = [
  { id: 'zh', label: '中文' },
  { id: 'en', label: 'English' },
  { id: 'ja', label: '日本語' },
  { id: 'es', label: 'Español' },
  { id: 'ar', label: 'العربية' },
]

/** One emotion from the node's fixed vector order. */
export type TtsEmotionId =
  | 'happy'
  | 'angry'
  | 'sad'
  | 'afraid'
  | 'disgusted'
  | 'melancholic'
  | 'surprised'
  | 'calm'

/** `auto` leaves the emotion to the reference recording. */
export type TtsEmotion = 'auto' | TtsEmotionId

export interface TtsEmotionOption {
  id: TtsEmotionId
  label: string
}

/**
 * The node's own order — 高兴 愤怒 悲伤 恐惧 反感 低落 惊讶 自然 — because a
 * vector is positional: moving one entry would silently change every emotion.
 */
export const TTS_EMOTIONS: readonly TtsEmotionOption[] = [
  { id: 'happy', label: '高兴' },
  { id: 'angry', label: '愤怒' },
  { id: 'sad', label: '悲伤' },
  { id: 'afraid', label: '恐惧' },
  { id: 'disgusted', label: '反感' },
  { id: 'melancholic', label: '低落' },
  { id: 'surprised', label: '惊讶' },
  { id: 'calm', label: '自然' },
]

/** The comma-separated vector the node parses (`parse_emo_vector`). */
export function ttsEmotionVector(emotion: TtsEmotionId): string {
  return TTS_EMOTIONS.map((entry) => (entry.id === emotion ? '1' : '0')).join(',')
}

export interface AudioGenerationParams {
  language: TtsLanguage
  /**
   * The node's own `duration_factor`: below 1 is faster, above 1 slower.
   *
   * The UI presents its inverse as a speed multiplier, because "1.2× faster"
   * is what people mean when they reach for that control.
   */
  durationFactor: number
  /** `auto` uses the emotion already present in the reference recording. */
  emotion: TtsEmotion
  /** The node's `emo_alpha`, 0–1. Ignored when emotion is `auto`. */
  emotionStrength: number
  /** `null` means "pick a fresh seed for every run". */
  seed: number | null
}

export const AUDIO_DURATION_FACTOR_RANGE = { min: 0.5, max: 2, step: 0.05 }

/** Speed is the inverse of the duration factor, so it covers the same span. */
export const AUDIO_SPEED_RANGE = { min: 0.5, max: 2, step: 0.05 }

export const AUDIO_EMOTION_STRENGTH_RANGE = { min: 0, max: 1, step: 0.05 }

/** The node's own seed range is 0..2³²−1. */
export const AUDIO_SEED_MAX = 0xffffffff

export const DEFAULT_AUDIO_PARAMS: AudioGenerationParams = {
  language: 'zh',
  durationFactor: 1,
  emotion: 'auto',
  emotionStrength: 1,
  seed: null,
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** Snaps to the slider step and rounds away float noise. */
function snap(value: number, step: number): number {
  return Math.round(Math.round(value / step) * step * 100) / 100
}

function isTtsLanguage(value: unknown): value is TtsLanguage {
  return TTS_LANGUAGES.some((entry) => entry.id === value)
}

function isTtsEmotion(value: unknown): value is TtsEmotion {
  return value === 'auto' || TTS_EMOTIONS.some((entry) => entry.id === value)
}

/** Speed as the user reads it: 1.2 means "20% faster". */
export function audioSpeed(durationFactor: number): number {
  const factor = clamp(
    durationFactor,
    AUDIO_DURATION_FACTOR_RANGE.min,
    AUDIO_DURATION_FACTOR_RANGE.max,
  )
  return Math.round((1 / factor) * 100) / 100
}

/** The `duration_factor` that produces the requested speed. */
export function durationFactorForSpeed(speed: number): number {
  const requested = clamp(
    snap(speed, AUDIO_SPEED_RANGE.step),
    AUDIO_SPEED_RANGE.min,
    AUDIO_SPEED_RANGE.max,
  )
  return snap(
    clamp(1 / requested, AUDIO_DURATION_FACTOR_RANGE.min, AUDIO_DURATION_FACTOR_RANGE.max),
    AUDIO_DURATION_FACTOR_RANGE.step,
  )
}

/** Clamps hand-edited values into what the node accepts. */
export function normalizeAudioParams(
  params: Partial<AudioGenerationParams> | undefined,
): AudioGenerationParams {
  const input = params ?? {}

  const language = isTtsLanguage(input.language)
    ? input.language
    : DEFAULT_AUDIO_PARAMS.language

  // Snapped to the slider's own 0.05 step, then rounded to two decimals so
  // 0.05 × 20 does not serialise as 1.0000000000000002.
  const durationFactor =
    typeof input.durationFactor === 'number' && Number.isFinite(input.durationFactor)
      ? snap(
          clamp(
            input.durationFactor,
            AUDIO_DURATION_FACTOR_RANGE.min,
            AUDIO_DURATION_FACTOR_RANGE.max,
          ),
          AUDIO_DURATION_FACTOR_RANGE.step,
        )
      : DEFAULT_AUDIO_PARAMS.durationFactor

  const emotion = isTtsEmotion(input.emotion) ? input.emotion : DEFAULT_AUDIO_PARAMS.emotion

  const emotionStrength =
    typeof input.emotionStrength === 'number' && Number.isFinite(input.emotionStrength)
      ? snap(
          clamp(
            input.emotionStrength,
            AUDIO_EMOTION_STRENGTH_RANGE.min,
            AUDIO_EMOTION_STRENGTH_RANGE.max,
          ),
          AUDIO_EMOTION_STRENGTH_RANGE.step,
        )
      : DEFAULT_AUDIO_PARAMS.emotionStrength

  const seed =
    input.seed === null || input.seed === undefined
      ? null
      : clamp(Math.round(input.seed), 0, AUDIO_SEED_MAX)

  return { language, durationFactor, emotion, emotionStrength, seed }
}

/** One-line summary for the node header. */
export function describeAudioParams(params: AudioGenerationParams): string {
  const mood = params.emotion === 'auto' ? '' : ` · ${params.emotion}`
  return `${params.language} · ×${audioSpeed(params.durationFactor).toFixed(2)}${mood}`
}
