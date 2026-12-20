/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * One-click launcher behind start.cmd.
 *
 * Starts the Host if it is not already listening, asks it to start the
 * requested engine (tela by default), then opens the canvas. When this script
 * spawned the Host it stays in the foreground so the shell window shows Host
 * logs and closing it stops the Host.
 */

import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadConfig } from '../apps/host/config.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const mode = (process.argv[2] ?? 'tela').toLowerCase()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function healthy(base) {
  try {
    const res = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch {
    return false
  }
}

async function waitHealthy(base, timeoutMs = 30000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await healthy(base)) return true
    await sleep(400)
  }
  return false
}

async function startEngine(base, kind) {
  const route = kind === 'comfy' ? '/api/comfy/start' : '/api/engine/start'
  try {
    const res = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(15000),
    })
    const body = await res.json().catch(() => ({}))
    const snap = kind === 'comfy' ? body.comfy : body.engine
    if (snap?.status === 'error') {
      console.log(`[警告] ${kind === 'comfy' ? 'ComfyUI' : 'tela'} 启动失败：${snap.error ?? '未知错误'}`)
    } else if (snap) {
      console.log(`${kind === 'comfy' ? 'ComfyUI' : 'tela'}：${snap.status}${snap.pid ? ` (pid ${snap.pid})` : ''}`)
    }
  } catch (error) {
    console.log(`[警告] 请求 Host 启动 ${kind} 失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', url], { stdio: 'ignore', detached: true, windowsHide: true }).unref()
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { stdio: 'ignore', detached: true }).unref()
    } else {
      spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref()
    }
  } catch {
    console.log(`请手动在浏览器打开：${url}`)
  }
}

const cfg = loadConfig()
const port = cfg.host.port
const base = `http://127.0.0.1:${port}`
const url = `${base}/`

let hostChild = null
if (!(await healthy(base))) {
  console.log(`启动 Scenvo-tela Host（端口 ${port}）…`)
  hostChild = spawn(process.execPath, [path.join(root, 'apps', 'host', 'server.mjs')], {
    cwd: root,
    stdio: 'inherit',
  })
  hostChild.on('error', (error) => {
    console.error('Host 启动失败:', error.message)
    process.exit(1)
  })
  if (!(await waitHealthy(base))) {
    console.error('Host 未能在 30 秒内就绪，请查看上方日志。')
    process.exit(1)
  }
} else {
  console.log(`Host 已在运行：${base}`)
}

if (mode === 'tela' || mode === 'both' || mode === 'all') await startEngine(base, 'tela')
if (mode === 'comfy' || mode === 'comfyui' || mode === 'both' || mode === 'all') await startEngine(base, 'comfy')

openBrowser(url)
console.log(`画布：${url}`)

if (hostChild) {
  console.log('Host 运行中，按 Ctrl+C 退出。')
  hostChild.on('exit', (code) => process.exit(code ?? 0))
} else {
  await sleep(600)
}
