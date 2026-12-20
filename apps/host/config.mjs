/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host configuration.
 *
 * The host is the only part of Scenvo-tela that knows where files live on the
 * machine. Everything it can touch — engine binary, model weights, ffmpeg,
 * render output — is a named directory in one JSON file, so the GUI can show
 * and edit the same paths the supervisor actually uses.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DATA_DIR = path.join(os.homedir(), '.scenvo-tela')
export const CONFIG_FILE = path.join(DATA_DIR, 'config.json')

function localAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
}

export function defaultConfig() {
  return {
    engineDir: path.join(localAppData(), 'tela'),
    telaExe: '',
    modelsDir: path.join(os.homedir(), '.tela', 'models'),
    ffmpegDir: '',
    outputDir: path.join(localAppData(), 'scenvo-tela', 'output'),
    host: { port: 5610, lan: false, token: '' },
    tela: { port: 8765, apiKey: '' },
    comfy: {
      dir: path.join(os.homedir(), 'Videos', 'ComfyUI-MiniMax-H3'),
      python: '',
      port: 8188,
      extraArgs: [],
    },
    launch: {
      checkpoint: 'minimax-h3-ref2va-int4.safetensors',
      textEncoder: 'qwen3vl_32b_minimax_h3_int4.safetensors',
      quant: 'dit=w4a8,text=w4a8',
      vramBudget: '14gb',
      extraArgs: [],
    },
  }
}

function clampPort(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback
}

export function mergeConfig(base, raw) {
  if (!raw || typeof raw !== 'object') return base
  const out = {
    ...base,
    host: { ...base.host },
    tela: { ...base.tela },
    comfy: { ...base.comfy, extraArgs: [...base.comfy.extraArgs] },
    launch: { ...base.launch, extraArgs: [...base.launch.extraArgs] },
  }

  const str = (key) => {
    if (typeof raw[key] === 'string') out[key] = raw[key].trim()
  }
  for (const key of ['engineDir', 'telaExe', 'modelsDir', 'ffmpegDir', 'outputDir']) str(key)

  if (raw.host && typeof raw.host === 'object') {
    if (raw.host.port !== undefined) out.host.port = clampPort(raw.host.port, base.host.port)
    if (typeof raw.host.lan === 'boolean') out.host.lan = raw.host.lan
    if (typeof raw.host.token === 'string') out.host.token = raw.host.token.trim()
  }
  if (raw.tela && typeof raw.tela === 'object') {
    if (raw.tela.port !== undefined) out.tela.port = clampPort(raw.tela.port, base.tela.port)
    if (typeof raw.tela.apiKey === 'string') out.tela.apiKey = raw.tela.apiKey.trim()
  }
  if (raw.comfy && typeof raw.comfy === 'object') {
    for (const key of ['dir', 'python']) {
      if (typeof raw.comfy[key] === 'string') out.comfy[key] = raw.comfy[key].trim()
    }
    if (raw.comfy.port !== undefined) out.comfy.port = clampPort(raw.comfy.port, base.comfy.port)
    if (Array.isArray(raw.comfy.extraArgs)) {
      out.comfy.extraArgs = raw.comfy.extraArgs.filter((a) => typeof a === 'string' && a.length > 0)
    }
  }
  if (raw.launch && typeof raw.launch === 'object') {
    for (const key of ['checkpoint', 'textEncoder', 'quant', 'vramBudget']) {
      if (typeof raw.launch[key] === 'string') out.launch[key] = raw.launch[key].trim()
    }
    if (Array.isArray(raw.launch.extraArgs)) {
      out.launch.extraArgs = raw.launch.extraArgs.filter((a) => typeof a === 'string' && a.length > 0)
    }
  }
  return out
}

export function loadConfig({ cleanLegacy = false } = {}) {
  const base = defaultConfig()
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
    const merged = mergeConfig(base, raw)
    // Self-use configs may still carry downloader fields; drop them on disk
    // when the Host starts (read-only tools keep default cleanLegacy=false).
    if (cleanLegacy && raw && typeof raw === 'object' && ('hfMirror' in raw || 'hfToken' in raw)) {
      try {
        saveConfig(merged)
      } catch {
        /* best effort; the fields are already ignored in memory */
      }
    }
    return merged
  } catch {
    return base
  }
}

export function saveConfig(next) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  try {
    fs.chmodSync(CONFIG_FILE, 0o600)
  } catch {
    /* Windows has no POSIX mode bits */
  }
}

export function updateConfig(patch) {
  const merged = mergeConfig(loadConfig(), patch)
  saveConfig(merged)
  return merged
}

/** What the browser may see: the tela key is reported only as presence. */
export function publicConfig(cfg) {
  const { tela, ...rest } = cfg
  const { apiKey, ...telaPublic } = tela
  return {
    ...rest,
    tela: { ...telaPublic, apiKeySet: Boolean(apiKey) },
  }
}

export function ensureOutputDirs(cfg) {
  fs.mkdirSync(path.join(cfg.outputDir, 'logs'), { recursive: true, mode: 0o700 })
  fs.mkdirSync(cfg.modelsDir, { recursive: true })
}

export function logsDir(cfg) {
  return path.join(cfg.outputDir, 'logs')
}
