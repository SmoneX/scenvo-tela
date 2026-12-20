/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * tela supervisor.
 *
 * Owns the `tela serve` child process: builds its command line from the config
 * whitelist, keeps a ring buffer of its output for the log panel, streams new
 * lines to SSE subscribers, and watches /readyz + /health so the GUI can tell
 * "loading weights" from "ready" without guessing from stdout.
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { logsDir } from './config.mjs'

const MAX_LOGS = 1500
const LOG_FILE_MAX = 20 * 1024 * 1024

export function createEngine({ getConfig }) {
  const state = {
    status: 'stopped',
    pid: null,
    startedAt: null,
    error: null,
    version: null,
    health: null,
    ready: false,
    external: false,
  }

  let child = null
  let stopRequested = false
  let healthTimer = null
  let watchTimer = null
  let externalProbe = null
  let versionChecked = false

  const logs = []
  const logClients = new Set()

  function resolveTelaExe(cfg = getConfig()) {
    const candidates = []
    if (cfg.telaExe) candidates.push(cfg.telaExe)
    candidates.push(path.join(cfg.engineDir, 'bin', 'tela.exe'))
    candidates.push(path.join(cfg.engineDir, 'tela.exe'))
    for (const candidate of candidates) {
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {
        /* keep looking */
      }
    }
    return null
  }

  function resolveTool(name, cfg = getConfig()) {
    const exe = process.platform === 'win32' ? `${name}.exe` : name
    const candidates = []
    if (cfg.ffmpegDir) candidates.push(path.join(cfg.ffmpegDir, exe))
    const telaExe = resolveTelaExe(cfg)
    if (telaExe) candidates.push(path.join(path.dirname(telaExe), exe))
    for (const candidate of candidates) {
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {
        /* keep looking */
      }
    }
    return null
  }

  function buildEnv(cfg = getConfig()) {
    const env = { ...process.env }
    env.TELA_MODELS = cfg.modelsDir
    if (cfg.ffmpegDir) {
      env.PATH = `${cfg.ffmpegDir}${path.delimiter}${env.PATH ?? env.Path ?? ''}`
      if (process.platform === 'win32' && env.Path) env.Path = env.PATH
    }
    return env
  }

  function redactArgs(args) {
    const out = []
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i]
      if (arg === '--api-key') {
        out.push(arg, '***')
        if (i + 1 < args.length) i += 1
      } else if (arg.startsWith('--api-key=')) {
        out.push('--api-key=***')
      } else {
        out.push(arg)
      }
    }
    return out
  }

  function buildArgs(cfg = getConfig()) {
    const args = [
      'serve',
      '--models',
      cfg.modelsDir,
      '--listen',
      `127.0.0.1:${cfg.tela.port}`,
    ]
    if (cfg.launch.checkpoint) args.push('--checkpoint', cfg.launch.checkpoint)
    if (cfg.launch.textEncoder) args.push('--text-encoder', cfg.launch.textEncoder)
    const quants = String(cfg.launch.quant ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    for (const quant of quants) args.push('--quant', quant)
    if (cfg.launch.vramBudget) args.push('--vram-budget', cfg.launch.vramBudget)
    if (cfg.tela.apiKey) args.push('--api-key', cfg.tela.apiKey)
    for (const extra of cfg.launch.extraArgs ?? []) {
      if (typeof extra === 'string' && extra.length > 0) args.push(extra)
    }
    return args
  }

  function missingModels(cfg = getConfig()) {
    const missing = []
    const checkpoint = cfg.launch.checkpoint
    if (checkpoint && !path.isAbsolute(checkpoint)) {
      const file = path.join(cfg.modelsDir, 'diffusion_models', checkpoint)
      if (!fs.existsSync(file)) missing.push({ kind: 'checkpoint', file })
    }
    const encoder = cfg.launch.textEncoder
    if (encoder && !path.isAbsolute(encoder)) {
      const file = path.join(cfg.modelsDir, 'text_encoders', encoder)
      if (!fs.existsSync(file)) missing.push({ kind: 'textEncoder', file })
    }
    return missing
  }

  function pushLog(stream, line) {
    if (!line) return
    const entry = { t: Date.now(), stream, line }
    logs.push(entry)
    if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS)

    try {
      const cfg = getConfig()
      const dir = logsDir(cfg)
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, 'tela.log')
      try {
        if (fs.statSync(file).size > LOG_FILE_MAX) fs.renameSync(file, path.join(dir, 'tela.log.1'))
      } catch {
        /* first write */
      }
      fs.appendFile(file, `${new Date(entry.t).toISOString()} [${stream}] ${line}\n`, { mode: 0o600 }, () => {})
    } catch {
      /* logging never takes the supervisor down */
    }

    const payload = `event: log\ndata: ${JSON.stringify(entry)}\n\n`
    for (const client of logClients) {
      try {
        client.write(payload)
      } catch {
        logClients.delete(client)
      }
    }
  }

  function wireStream(stream, name) {
    let buffer = ''
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => {
      buffer += chunk
      const parts = buffer.split(/\r?\n|\r/)
      buffer = parts.pop() ?? ''
      for (const part of parts) pushLog(name, part.replace(/\s+$/, ''))
    })
    stream.on('end', () => {
      if (buffer.trim()) pushLog(name, buffer.trim())
      buffer = ''
    })
  }

  function checkVersion() {
    if (versionChecked) return
    const exe = resolveTelaExe()
    if (!exe) return
    versionChecked = true
    try {
      const out = spawnSync(exe, ['--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true })
      const text = `${out.stdout ?? ''}${out.stderr ?? ''}`.trim()
      state.version = text.split(/\r?\n/)[0] || null
    } catch {
      state.version = null
    }
  }

  function telaBase(cfg = getConfig()) {
    return `http://127.0.0.1:${cfg.tela.port}`
  }

  function authHeaders(cfg = getConfig()) {
    return cfg.tela.apiKey ? { 'x-api-key': cfg.tela.apiKey } : {}
  }

  async function fetchHealth(cfg = getConfig(), timeoutMs = 1500) {
    const abort = AbortSignal.timeout(timeoutMs)
    try {
      const res = await fetch(`${telaBase(cfg)}/health`, { signal: abort })
      if (!res.ok) return null
      return await res.json()
    } catch {
      return null
    }
  }

  async function fetchReady(cfg = getConfig(), timeoutMs = 1500) {
    try {
      const res = await fetch(`${telaBase(cfg)}/readyz`, { signal: AbortSignal.timeout(timeoutMs) })
      return res.status === 200
    } catch {
      return false
    }
  }

  /**
   * Detects a tela started outside the Host.
   *
   * A running tela on the configured port is usable even when this Host did
   * not spawn it; without this check clicking "start" would spawn a second
   * process that immediately fails on the busy port.
   */
  async function probeExternal(cfg = getConfig()) {
    if (child) return false
    if (externalProbe) return externalProbe
    externalProbe = (async () => {
      const health = await fetchHealth(cfg)
      if (child) return false
      if (health) {
        if (!state.external) pushLog('host', '检测到已在运行的 tela 服务，沿用现有进程')
        state.external = true
        state.status = 'ready'
        state.ready = true
        state.health = health
        state.error = null
        return true
      }
      if (state.external) {
        state.external = false
        state.status = 'stopped'
        state.ready = false
        state.health = null
        state.version = null
      }
      return false
    })().finally(() => {
      externalProbe = null
    })
    return externalProbe
  }

  function startWatch() {
    if (watchTimer) return
    void probeExternal()
    watchTimer = setInterval(() => void probeExternal(), 2500)
    watchTimer.unref?.()
  }

  function scheduleHealth() {
    clearInterval(healthTimer)
    healthTimer = setInterval(async () => {
      if (!child) return
      const cfg = getConfig()
      const health = await fetchHealth(cfg)
      if (health) state.health = health
      if (!state.ready) {
        const ready = await fetchReady(cfg)
        if (ready) {
          state.ready = true
          if (state.status === 'starting') state.status = 'ready'
          pushLog('host', 'tela 已就绪（/readyz 200）')
        }
      }
    }, 1500)
    healthTimer.unref?.()
  }

  async function start() {
    if (child && (state.status === 'starting' || state.status === 'ready')) return snapshot()

    const cfg = getConfig()
    if (await probeExternal(cfg)) return snapshot()
    const exe = resolveTelaExe(cfg)
    if (!exe) {
      state.status = 'error'
      state.error = `未找到 tela 可执行文件（${path.join(cfg.engineDir, 'bin', 'tela.exe')}）。请检查“引擎目录”设置或安装 tela。`
      return snapshot(true)
    }
    const missing = missingModels(cfg)
    if (missing.length > 0) {
      state.status = 'error'
      state.error = `缺少模型文件：${missing.map((m) => m.file).join('；')}。请自行从模型权利人/官方仓库获取并确认许可后，将权重放入模型目录对应子目录（详见“模型”页说明）。`
      return snapshot(true)
    }

    checkVersion()
    try {
      fs.mkdirSync(cfg.outputDir, { recursive: true })
    } catch {
      /* the spawn below reports an unwritable cwd more clearly */
    }

    const args = buildArgs(cfg)
    const shownArgs = redactArgs(args)
    pushLog('host', `启动 tela: ${exe} ${shownArgs.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`)
    stopRequested = false
    state.external = false
    state.ready = false
    state.health = null
    state.error = null
    state.startedAt = Date.now()
    state.status = 'starting'

    try {
      child = spawn(exe, args, {
        cwd: fs.existsSync(cfg.outputDir) ? cfg.outputDir : undefined,
        env: buildEnv(cfg),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      child = null
      state.status = 'error'
      state.error = error instanceof Error ? error.message : String(error)
      return snapshot(true)
    }

    state.pid = child.pid ?? null
    wireStream(child.stdout, 'stdout')
    wireStream(child.stderr, 'stderr')
    scheduleHealth()

    child.on('error', (error) => {
      state.error = error instanceof Error ? error.message : String(error)
      pushLog('host', `进程错误: ${state.error}`)
    })

    child.on('exit', (code, signal) => {
      clearInterval(healthTimer)
      const expected = stopRequested
      pushLog('host', `tela 进程退出 code=${code ?? 'null'} signal=${signal ?? 'null'}`)
      child = null
      state.pid = null
      state.external = false
      state.ready = false
      state.health = null
      if (expected) {
        state.status = 'stopped'
        state.error = null
      } else if (state.status !== 'error') {
        state.status = 'error'
        state.error = `tela 退出（code ${code ?? '?'}）`
      }
    })

    return snapshot()
  }

  function waitExit(timeoutMs = 8000) {
    return new Promise((resolve) => {
      if (!child) return resolve(true)
      const timer = setTimeout(() => resolve(false), timeoutMs)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
  }

  async function stop() {
    if (!child) {
      if (!state.external) {
        state.status = 'stopped'
        state.pid = null
      }
      return snapshot()
    }
    stopRequested = true
    const pid = child.pid
    pushLog('host', `停止 tela（pid ${pid}）`)
    try {
      if (process.platform === 'win32' && pid) {
        spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
      } else {
        child.kill('SIGTERM')
      }
    } catch (error) {
      pushLog('host', `停止失败: ${error instanceof Error ? error.message : String(error)}`)
    }
    const exited = await waitExit()
    if (!exited && child) {
      try {
        child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
      await waitExit(2000)
    }
    return snapshot()
  }

  async function restart() {
    await stop()
    return start()
  }

  async function freeVram() {
    const cfg = getConfig()
    try {
      const res = await fetch(`${telaBase(cfg)}/free`, {
        method: 'POST',
        headers: authHeaders(cfg),
        signal: AbortSignal.timeout(30000),
      })
      const body = await res.json().catch(() => ({}))
      pushLog('host', `释放显存 -> HTTP ${res.status}`)
      return { ok: res.ok, status: res.status, body }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  function doctor() {
    const cfg = getConfig()
    const exe = resolveTelaExe(cfg)
    if (!exe) return { ok: false, error: '未找到 tela 可执行文件' }
    const out = spawnSync(exe, ['doctor', '--json'], {
      env: buildEnv(cfg),
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    })
    const text = out.stdout ?? ''
    const start = text.indexOf('{')
    if (start < 0) {
      return { ok: false, error: (out.stderr || text || 'doctor 没有输出').trim().slice(0, 2000) }
    }
    try {
      return { ok: true, report: JSON.parse(text.slice(start)) }
    } catch (error) {
      return { ok: false, error: `doctor 输出无法解析: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  function recentLogs(count = 300) {
    return logs.slice(-count)
  }

  function subscribeLogs(res) {
    logClients.add(res)
    return () => logClients.delete(res)
  }

  function snapshot(withError = false) {
    const cfg = getConfig()
    return {
      ...state,
      managed: Boolean(child),
      exe: resolveTelaExe(cfg),
      ffmpeg: resolveTool('ffmpeg', cfg),
      ffprobe: resolveTool('ffprobe', cfg),
      args: redactArgs(buildArgs(cfg)),
      hostError: withError ? state.error : undefined,
    }
  }

  startWatch()

  return {
    snapshot,
    start,
    stop,
    restart,
    freeVram,
    doctor,
    recentLogs,
    subscribeLogs,
    resolveTelaExe,
    resolveTool,
    buildArgs,
    pushLog,
    telaBase,
    authHeaders,
    fetchHealth,
  }
}
