/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Scenvo-tela host.
 *
 * One process that turns a static canvas into a local workbench: it serves the
 * built web app, supervises `tela serve`, streams its logs, inspects/removes
 * local model files (never downloads weights in the open-source edition), and
 * exposes one port to the LAN — Scenvo pages plus an OpenAI-compatible `/v1/*`
 * passthrough. tela itself stays on loopback and its API key never leaves this
 * process.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  publicConfig,
  updateConfig,
  loadConfig,
  ensureOutputDirs,
} from './config.mjs'
import { createEngine } from './engine.mjs'
import { createComfy } from './comfy.mjs'
import { checkRequest, isJsonMutation, protectedPath, queryTokenPath } from './guard.mjs'
import { catalog, listInstalled, removeInstalled } from './models.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STATIC_DIR = path.resolve(__dirname, '..', 'web', 'dist')
const HOST_VERSION = '0.1.0'

const getConfig = () => loadConfig()
const engine = createEngine({ getConfig })
const comfy = createComfy({ getConfig })

function isLoopback(req) {
  const address = req.socket.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function tokenMatches(given, token) {
  if (typeof given !== 'string' || given.length !== token.length) return false
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token))
}

function authorized(req, url, cfg, { allowQueryToken = false } = {}) {
  if (isLoopback(req)) return true
  const token = cfg.host.token
  if (!token) return false
  const header = req.headers.authorization ?? ''
  if (header.toLowerCase().startsWith('bearer ') && tokenMatches(header.slice(7).trim(), token)) return true
  if (tokenMatches(req.headers['x-scenvo-token'], token)) return true
  if (allowQueryToken && tokenMatches(url.searchParams.get('token') ?? '', token)) return true
  return false
}

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
}

const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; " +
  "connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function httpError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function readJson(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let failed = false
    req.on('data', (chunk) => {
      if (failed) return
      size += chunk.length
      if (size > limit) {
        failed = true
        chunks.length = 0
        reject(httpError(413, '请求体过大'))
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (failed) return
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(httpError(400, 'JSON 无法解析'))
      }
    })
    req.on('error', (error) => {
      if (!failed) reject(error)
    })
  })
}

function lanAddresses() {
  const out = []
  const interfaces = os.networkInterfaces()
  for (const list of Object.values(interfaces)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) out.push(info.address)
    }
  }
  return out
}

function lanUrls(cfg, port) {
  return lanAddresses().map((ip) => `http://${ip}:${port}`)
}

function pathInfo(input) {
  if (!input) return { path: '', exists: false }
  const resolved = path.resolve(input)
  return { path: resolved, exists: fs.existsSync(resolved) }
}

function newToken() {
  return crypto.randomBytes(18).toString('base64url')
}

function listDirs(input) {
  let target = typeof input === 'string' ? input.trim() : ''
  if (!target) {
    const drives = []
    for (let code = 67; code <= 90; code += 1) {
      const drive = `${String.fromCharCode(code)}:\\`
      try {
        if (fs.existsSync(drive)) drives.push(drive)
      } catch {
        /* skip missing drive letters */
      }
    }
    return { path: '', parent: null, dirs: [], drives }
  }
  target = path.resolve(target)
  let stat = null
  try {
    stat = fs.statSync(target)
  } catch {
    throw new Error(`目录不存在: ${target}`)
  }
  if (!stat.isDirectory()) target = path.dirname(target)
  const dirs = fs
    .readdirSync(target, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, path: path.join(target, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const parent = path.dirname(target)
  return { path: target, parent: parent === target ? null : parent, dirs, drives: [] }
}

async function hostStatus() {
  const cfg = getConfig()
  const snap = engine.snapshot()
  const comfySnap = comfy.snapshot()
  let models = { installed: [], freeBytes: null }
  try {
    models = await listInstalled(cfg)
  } catch {
    /* reported as empty */
  }
  return {
    ok: true,
    version: HOST_VERSION,
    engine: snap,
    comfy: comfySnap,
    config: publicConfig(cfg),
    dirs: {
      engineDir: pathInfo(cfg.engineDir),
      telaExe: pathInfo(snap.exe ?? ''),
      modelsDir: { ...pathInfo(cfg.modelsDir), freeBytes: models.freeBytes ?? null },
      ffmpegDir: pathInfo(cfg.ffmpegDir),
      outputDir: pathInfo(cfg.outputDir),
      ffmpeg: pathInfo(snap.ffmpeg ?? ''),
      ffprobe: pathInfo(snap.ffprobe ?? ''),
      comfyDir: pathInfo(cfg.comfy.dir),
      comfyPython: pathInfo(comfySnap.python ?? ''),
    },
    installed: models.installed,
    lan: {
      enabled: cfg.host.lan,
      token: cfg.host.token,
      urls: cfg.host.lan ? lanUrls(cfg, boundPort) : [],
    },
    ram: { total: os.totalmem(), free: os.freemem() },
    host: { port: boundPort, bind: boundHost },
  }
}

function proxyTo(req, res, { port, targetPath, label, apiKey }) {
  const headers = { ...req.headers }
  delete headers.origin
  delete headers.referer
  delete headers.connection
  headers.host = `127.0.0.1:${port}`
  if (apiKey) headers['x-api-key'] = apiKey

  const upstream = http.request(
    {
      host: '127.0.0.1',
      port,
      method: req.method,
      path: targetPath,
      headers,
    },
    (upstreamRes) => {
      const responseHeaders = { ...upstreamRes.headers, ...SECURITY_HEADERS }
      delete responseHeaders.connection
      res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders)
      upstreamRes.pipe(res)
    },
  )

  upstream.on('error', (error) => {
    if (!res.headersSent) {
      sendJson(res, 502, {
        error: {
          type: 'host_error',
          message: `${label} 服务未运行或无法连接 (127.0.0.1:${port}): ${error.message}`,
        },
      })
    } else {
      res.end()
    }
  })

  req.on('aborted', () => upstream.destroy())
  req.pipe(upstream)
}

function proxyTela(req, res, targetPath) {
  const cfg = getConfig()
  return proxyTo(req, res, {
    port: cfg.tela.port,
    targetPath,
    label: 'tela',
    apiKey: cfg.tela.apiKey,
  })
}

function proxyComfy(req, res, targetPath) {
  const cfg = getConfig()
  return proxyTo(req, res, {
    port: cfg.comfy.port,
    targetPath,
    label: 'ComfyUI',
  })
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405)
    res.end()
    return
  }
  let rel
  try {
    rel = decodeURIComponent(pathname)
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Bad request')
    return
  }
  if (rel === '/') rel = '/index.html'
  const safeRel = path.normalize(rel).replace(/^([/\\])+/, '')
  let file = path.resolve(STATIC_DIR, safeRel)
  const relative = path.relative(STATIC_DIR, file)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    res.writeHead(403)
    res.end()
    return
  }
  try {
    const stat = await fsp.stat(file)
    if (stat.isDirectory()) file = path.join(file, 'index.html')
  } catch {
    if (path.extname(rel)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }
    file = path.join(STATIC_DIR, 'index.html')
  }
  try {
    const data = await fsp.readFile(file)
    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
    const html = path.extname(file).toLowerCase() === '.html'
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      ...(html ? { 'content-security-policy': HTML_CSP } : {}),
      'content-type': type,
      'content-length': data.length,
      'cache-control': path.basename(file) === 'index.html' ? 'no-cache' : 'public, max-age=3600',
    })
    res.end(req.method === 'HEAD' ? undefined : data)
  } catch {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(
      'Scenvo-tela 前端尚未构建。\n请运行: pnpm --filter @scenvo/web build\n' +
        '开发模式请改用 Vite 开发服务器（:5600，已代理 /api、/tela 与 /comfy）。\n',
    )
  }
}

function streamLogs(req, res, url, supervisor) {
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  res.write(': connected\n\n')
  const initial = supervisor.recentLogs(Number(url.searchParams.get('lines') ?? 200))
  for (const entry of initial) res.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`)

  const unsubscribe = supervisor.subscribeLogs(res)
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n')
    } catch {
      /* closed below */
    }
  }, 20000)
  req.on('close', () => {
    clearInterval(heartbeat)
    unsubscribe()
  })
}

let boundPort = 5610
let boundHost = '127.0.0.1'
let server = null

async function handleApi(req, res, url) {
  const method = req.method ?? 'GET'
  const pathname = url.pathname
  const cfg = getConfig()

  if (method === 'GET' && pathname === '/api/host/status') {
    return sendJson(res, 200, await hostStatus())
  }

  if (method === 'GET' && pathname === '/api/host/config') {
    return sendJson(res, 200, { ok: true, config: publicConfig(cfg) })
  }

  if (method === 'PUT' && pathname === '/api/host/config') {
    const patch = await readJson(req)
    const before = cfg.host.lan
    const next = updateConfig(patch)
    ensureOutputDirs(next)
    const status = await hostStatus()
    sendJson(res, 200, { ok: true, status })
    // Rebind after the response has left: changing the LAN toggle closes the
    // listening socket, and doing that mid-response would drop the reply.
    if (next.host.lan !== before) setTimeout(() => void rebind().catch(() => {}), 120)
    return
  }

  if (method === 'GET' && pathname === '/api/host/list-dirs') {
    try {
      return sendJson(res, 200, { ok: true, ...listDirs(url.searchParams.get('path') ?? '') })
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  if (method === 'GET' && pathname === '/api/engine/logs') {
    return sendJson(res, 200, { ok: true, lines: engine.recentLogs(Number(url.searchParams.get('lines') ?? 300)) })
  }

  if (method === 'GET' && pathname === '/api/engine/logs/stream') {
    return streamLogs(req, res, url, engine)
  }

  if (method === 'GET' && pathname === '/api/comfy/logs') {
    return sendJson(res, 200, { ok: true, lines: comfy.recentLogs(Number(url.searchParams.get('lines') ?? 300)) })
  }

  if (method === 'GET' && pathname === '/api/comfy/logs/stream') {
    return streamLogs(req, res, url, comfy)
  }

  if (method === 'POST' && pathname === '/api/comfy/start') {
    return sendJson(res, 200, { ok: true, comfy: await comfy.start() })
  }
  if (method === 'POST' && pathname === '/api/comfy/stop') {
    return sendJson(res, 200, { ok: true, comfy: await comfy.stop() })
  }
  if (method === 'POST' && pathname === '/api/comfy/restart') {
    await comfy.stop()
    return sendJson(res, 200, { ok: true, comfy: await comfy.start() })
  }

  if (method === 'GET' && pathname === '/api/engine/doctor') {
    return sendJson(res, 200, engine.doctor())
  }

  if (method === 'POST' && pathname === '/api/engine/start') {
    return sendJson(res, 200, { ok: true, engine: await engine.start() })
  }
  if (method === 'POST' && pathname === '/api/engine/stop') {
    return sendJson(res, 200, { ok: true, engine: await engine.stop() })
  }
  if (method === 'POST' && pathname === '/api/engine/restart') {
    const stopped = await engine.stop()
    void stopped
    return sendJson(res, 200, { ok: true, engine: await engine.start() })
  }
  if (method === 'POST' && pathname === '/api/engine/free') {
    return sendJson(res, 200, { ok: true, result: await engine.freeVram() })
  }

  if (method === 'GET' && pathname === '/api/models/state') {
    const models = await listInstalled(cfg).catch(() => ({ installed: [], freeBytes: null }))
    return sendJson(res, 200, {
      ok: true,
      ...catalog(),
      installed: models.installed,
      freeBytes: models.freeBytes,
      modelsDir: cfg.modelsDir,
    })
  }
  if (method === 'POST' && pathname === '/api/models/delete') {
    const body = await readJson(req)
    try {
      await removeInstalled(getConfig(), String(body.folder ?? ''), String(body.name ?? ''))
      return sendJson(res, 200, { ok: true })
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  if (method === 'POST' && pathname === '/api/lan') {
    const body = await readJson(req)
    const patch = { host: { ...cfg.host } }
    if (body.regenerate || (body.enabled && !cfg.host.token)) patch.host.token = newToken()
    if (typeof body.enabled === 'boolean') patch.host.lan = body.enabled
    if (body.enabled && !patch.host.token) patch.host.token = newToken()
    const next = updateConfig(patch)
    const status = await hostStatus()
    sendJson(res, 200, { ok: true, status })
    if (next.host.lan !== cfg.host.lan) setTimeout(() => void rebind().catch(() => {}), 120)
    return
  }

  return sendJson(res, 404, { ok: false, error: `未知接口: ${method} ${pathname}` })
}

function rejectUpgrade(socket, status, statusText, message) {
  const body = `${message}\n`
  socket.write(
    `HTTP/1.1 ${status} ${statusText}\r\n` +
      'Content-Type: text/plain; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      'Connection: close\r\n\r\n' +
      body,
  )
  socket.destroy()
}

function handleUpgrade(req, socket, head) {
  let url = null
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    rejectUpgrade(socket, 400, 'Bad Request', 'Bad websocket request')
    return
  }
  const cfg = getConfig()
  const guard = checkRequest(req, url, cfg, lanAddresses())
  if (guard) {
    rejectUpgrade(socket, guard.status, 'Forbidden', guard.message)
    return
  }
  if (url.pathname !== '/comfy/ws') {
    rejectUpgrade(socket, 404, 'Not Found', 'Unknown websocket path')
    return
  }
  if (!authorized(req, url, cfg, { allowQueryToken: true })) {
    rejectUpgrade(socket, 401, 'Unauthorized', '需要访问令牌')
    return
  }

  const targetPath = `${url.pathname.slice('/comfy'.length)}${url.search}`
  let connected = false
  const upstream = net.connect(cfg.comfy.port, '127.0.0.1', () => {
    connected = true
    const headers = { ...req.headers, host: `127.0.0.1:${cfg.comfy.port}` }
    delete headers.origin
    delete headers.referer
    const lines = []
    for (const [key, value] of Object.entries(headers)) {
      if (value === undefined) continue
      lines.push(`${key}: ${Array.isArray(value) ? value.join(', ') : value}`)
    }
    upstream.write(
      `${req.method ?? 'GET'} ${targetPath} HTTP/${req.httpVersion}\r\n${lines.join('\r\n')}\r\n\r\n`,
    )
    if (head?.length) upstream.write(head)
    upstream.pipe(socket)
    socket.pipe(upstream)
  })
  upstream.on('error', () => {
    if (!connected) rejectUpgrade(socket, 502, 'Bad Gateway', 'ComfyUI 未运行')
    else socket.destroy()
  })
  socket.on('error', () => upstream.destroy())
  socket.on('close', () => upstream.destroy())
}

async function handler(req, res) {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const cfg = getConfig()
    const pathname = url.pathname

    const guard = checkRequest(req, url, cfg, lanAddresses())
    if (guard) return sendJson(res, guard.status, { ok: false, error: guard.message })

    if (req.method === 'GET' && pathname === '/healthz') {
      return sendJson(res, 200, { ok: true, name: 'scenvo-tela-host', version: HOST_VERSION })
    }

    if (protectedPath(pathname)) {
      if (!authorized(req, url, cfg, { allowQueryToken: queryTokenPath(pathname) })) {
        return sendJson(res, 401, {
          ok: false,
          error: '需要访问令牌（局域网模式已开启）。请在 Scenvo-tela 引擎面板查看令牌。',
        })
      }
      if (isJsonMutation(req, pathname)) {
        return sendJson(res, 415, { ok: false, error: 'API 写操作需要 Content-Type: application/json' })
      }
    }

    if (pathname.startsWith('/api/')) return await handleApi(req, res, url)

    if (pathname.startsWith('/comfy/') || pathname === '/comfy') {
      const rest = pathname.slice('/comfy'.length) || '/'
      return proxyComfy(req, res, rest + url.search)
    }
    if (pathname.startsWith('/tela/')) {
      const rest = pathname.slice('/tela'.length) + url.search
      return proxyTela(req, res, rest)
    }
    if (pathname === '/v1' || pathname.startsWith('/v1/')) {
      return proxyTela(req, res, pathname + url.search)
    }
    return await serveStatic(req, res, pathname)
  } catch (error) {
    if (!res.headersSent) {
      const status = typeof error?.status === 'number' ? error.status : 500
      sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) })
    } else {
      res.end()
    }
  }
}

function listen() {
  const cfg = getConfig()
  boundHost = cfg.host.lan ? '0.0.0.0' : '127.0.0.1'
  boundPort = cfg.host.port
  return new Promise((resolve, reject) => {
    const next = http.createServer(handler)
    next.on('error', reject)
    next.on('upgrade', handleUpgrade)
    next.listen(boundPort, boundHost, () => {
      server = next
      resolve()
    })
  })
}

async function rebind() {
  const old = server
  server = null
  if (old) {
    old.closeAllConnections?.()
    await new Promise((resolve) => old.close(() => resolve()))
  }
  await listen()
}

async function main() {
  const cfg = loadConfig({ cleanLegacy: true })
  try {
    ensureOutputDirs(cfg)
  } catch {
    /* reported when starting the engine */
  }

  const argPort = process.argv.indexOf('--port')
  if (argPort >= 0 && process.argv[argPort + 1]) {
    updateConfig({ host: { ...getConfig().host, port: Number(process.argv[argPort + 1]) } })
  }

  await listen()
  const active = getConfig()
  console.log(`Scenvo-tela host v${HOST_VERSION}`)
  console.log(`  本机:   http://127.0.0.1:${boundPort}`)
  if (active.host.lan) {
    for (const addr of lanUrls(active, boundPort)) console.log(`  局域网: ${addr}  (需要令牌)`)
  } else {
    console.log('  局域网: 未开启（在页面“引擎”面板中开启后生成令牌）')
  }
  console.log(`  tela 代理: /tela/* -> http://127.0.0.1:${active.tela.port}`)
  console.log(`  ComfyUI 代理: /comfy/* -> http://127.0.0.1:${active.comfy.port}`)
  console.log(`  局域网 API: /v1/*  (OpenAI 兼容，经同一端口转发)`)
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  let closing = false
  const shutdown = async () => {
    if (closing) return
    closing = true
    try {
      await Promise.allSettled([engine.stop(), comfy.stop()])
    } finally {
      process.exit(0)
    }
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
  main().catch((error) => {
    console.error('host 启动失败:', error)
    process.exit(1)
  })
}

export { handler, engine, comfy }
