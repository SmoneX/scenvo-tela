/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * ComfyUI supervisor.
 *
 * Owns the optional ComfyUI child process the same way engine.mjs owns tela:
 * builds the command line, keeps a log ring buffer for the dialog, and watches
 * /system_stats so the GUI can tell "loading" from "ready". A ComfyUI started
 * outside the Host is still detected and reported as external.
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { logsDir } from './config.mjs'

const MAX_LOGS = 1500
const LOG_FILE_MAX = 20 * 1024 * 1024

export function createComfy({ getConfig }) {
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
  let probing = false
  let watchTimer = null

  const logs = []
  const logClients = new Set()

  function resolvePython(cfg = getConfig()) {
    const candidates = []
    if (cfg.comfy.python) candidates.push(cfg.comfy.python)
    if (cfg.comfy.dir) {
      if (process.platform === 'win32') {
        candidates.push(path.join(cfg.comfy.dir, '.venv', 'Scripts', 'python.exe'))
        candidates.push(path.join(cfg.comfy.dir, 'venv', 'Scripts', 'python.exe'))
        candidates.push(path.join(cfg.comfy.dir, 'python_embeded', 'python.exe'))
      } else {
        candidates.push(path.join(cfg.comfy.dir, '.venv', 'bin', 'python'))
        candidates.push(path.join(cfg.comfy.dir, 'venv', 'bin', 'python'))
      }
    }
    for (const candidate of candidates) {
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {
        /* keep looking */
      }
    }
    return null
  }

  function buildArgs(cfg = getConfig()) {
    const args = [
      'main.py',
      '--listen',
      '127.0.0.1',
      '--port',
      String(cfg.comfy.port),
      '--preview-method',
      'none',
    ]
    for (const extra of cfg.comfy.extraArgs ?? []) {
      if (typeof extra === 'string' && extra.length > 0) args.push(extra)
    }
    return args
  }

  function buildEnv(cfg = getConfig()) {
    const env = { ...process.env }
    env.HF_HUB_OFFLINE = '1'
    env.TRANSFORMERS_OFFLINE = '1'
    env.PYTHONUNBUFFERED = '1'
    if (cfg.comfy.dir) {
      env.PATH = `${cfg.comfy.dir}${path.delimiter}${env.PATH ?? env.Path ?? ''}`
      if (process.platform === 'win32' && env.Path) env.Path = env.PATH
    }
    return env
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
      const file = path.join(dir, 'comfyui.log')
      try {
        if (fs.statSync(file).size > LOG_FILE_MAX) fs.renameSync(file, path.join(dir, 'comfyui.log.1'))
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

  function baseUrl(cfg = getConfig()) {
    return `http://127.0.0.1:${cfg.comfy.port}`
  }

  async function fetchStats(cfg = getConfig(), timeoutMs = 1200) {
    try {
      const res = await fetch(`${baseUrl(cfg)}/system_stats`, {
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) return null
      return await res.json()
    } catch {
      return null
    }
  }

  function applyStats(stats) {
    state.version = stats.system?.comfyui_version ?? state.version
    state.health = {
      ramFree: stats.system?.ram_free ?? null,
      ramTotal: stats.system?.ram_total ?? null,
      devices: (stats.devices ?? []).map((entry) => ({
        name: entry.name ?? '',
        type: entry.type ?? '',
        vramTotal: entry.vram_total ?? null,
        vramFree: entry.vram_free ?? null,
      })),
    }
  }

  async function probeOnce(cfg = getConfig()) {
    const stats = await fetchStats(cfg)
    if (stats) {
      applyStats(stats)
      if (!child) {
        state.external = true
        state.status = 'ready'
        state.ready = true
        state.error = null
      } else if (state.status === 'starting' && !state.ready) {
        state.ready = true
        state.status = 'ready'
        pushLog('host', 'ComfyUI 已就绪（/system_stats 200）')
      }
      return true
    }
    if (!child && state.external) {
      state.external = false
      state.status = 'stopped'
      state.ready = false
      state.health = null
      state.version = null
    }
    return false
  }

  async function probe() {
    if (probing) return
    probing = true
    try {
      await probeOnce()
    } finally {
      probing = false
    }
  }

  function startWatch() {
    if (watchTimer) return
    void probe()
    watchTimer = setInterval(() => void probe(), 1500)
    watchTimer.unref?.()
  }

  async function start() {
    if (child && (state.status === 'starting' || state.status === 'ready')) return snapshot()

    const cfg = getConfig()
    if (!cfg.comfy.dir) {
      state.status = 'error'
      state.error = '未设置 ComfyUI 目录。请在“目录与启动”中填写。'
      return snapshot(true)
    }
    const mainFile = path.join(cfg.comfy.dir, 'main.py')
    if (!fs.existsSync(mainFile)) {
      state.status = 'error'
      state.error = `未找到 ComfyUI（${mainFile}）。请检查“目录与启动”中的 ComfyUI 目录。`
      return snapshot(true)
    }
    const python = resolvePython(cfg)
    if (!python) {
      state.status = 'error'
      state.error = '未找到 ComfyUI 的 Python。请在“目录与启动”中填写 python.exe，或确认 .venv 存在。'
      return snapshot(true)
    }
    if (!child && (await probeOnce(cfg))) {
      pushLog('host', 'ComfyUI 已在外部运行，沿用现有进程')
      return snapshot()
    }

    const args = buildArgs(cfg)
    pushLog('host', `启动 ComfyUI: ${python} ${args.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`)
    stopRequested = false
    state.status = 'starting'
    state.ready = false
    state.external = false
    state.health = null
    state.error = null
    state.startedAt = Date.now()

    try {
      child = spawn(python, args, {
        cwd: cfg.comfy.dir,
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

    child.on('error', (error) => {
      state.error = error instanceof Error ? error.message : String(error)
      state.status = 'error'
      pushLog('host', `ComfyUI 进程错误: ${state.error}`)
    })

    child.on('exit', (code, signal) => {
      const expected = stopRequested
      pushLog('host', `ComfyUI 进程退出 code=${code ?? 'null'} signal=${signal ?? 'null'}`)
      child = null
      state.pid = null
      state.ready = false
      state.health = null
      state.external = false
      if (expected) {
        state.status = 'stopped'
        state.error = null
      } else if (state.status !== 'error') {
        state.status = 'error'
        state.error = `ComfyUI 退出（code ${code ?? '?'}）`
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
    pushLog('host', `停止 ComfyUI（pid ${pid}）`)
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

  function recentLogs(count = 300) {
    return logs.slice(-count)
  }

  function subscribeLogs(res) {
    logClients.add(res)
    return () => logClients.delete(res)
  }

  function snapshot(withError = false) {
    const cfg = getConfig()
    const dir = cfg.comfy.dir
    const python = resolvePython(cfg)
    return {
      ...state,
      managed: Boolean(child),
      dir,
      dirExists: Boolean(dir) && fs.existsSync(path.join(dir, 'main.py')),
      python,
      pythonExists: Boolean(python) && fs.existsSync(python),
      port: cfg.comfy.port,
      args: buildArgs(cfg),
      hostError: withError ? state.error : undefined,
    }
  }

  startWatch()

  return {
    snapshot,
    start,
    stop,
    restart,
    recentLogs,
    subscribeLogs,
    resolvePython,
    buildArgs,
    pushLog,
    baseUrl,
    fetchStats,
  }
}
