/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host request guard.
 *
 * A browser page on any site can reach loopback addresses, so listening on
 * 127.0.0.1 is not an access boundary. This guard rejects requests whose Host
 * is not this machine (DNS rebinding), whose Origin disagrees with Host (CSRF),
 * and cross-site browser requests to the API, tela, ComfyUI or /v1 paths.
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const PROTECTED_PREFIXES = ['/api', '/tela', '/v1', '/comfy']

function hostnameFromHostHeader(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return null
  try {
    return new URL(`http://${hostHeader.trim()}`).hostname.toLowerCase()
  } catch {
    return null
  }
}

export function protectedPath(pathname) {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

export function queryTokenPath(pathname) {
  return (
    pathname === '/api/engine/logs/stream' ||
    pathname === '/api/comfy/logs/stream'
  )
}

export function allowedHostnames(cfg, lanIps) {
  const hosts = new Set(LOOPBACK_HOSTS)
  if (cfg.host?.lan) {
    for (const ip of lanIps ?? []) hosts.add(String(ip).toLowerCase())
  }
  return hosts
}

/**
 * Returns null when the request is allowed, otherwise `{ status, message }`.
 * Applies to HTTP requests and websocket upgrades alike.
 */
export function checkRequest(req, url, cfg, lanIps) {
  const hostHeader = req.headers.host ?? ''
  const hostname = hostnameFromHostHeader(hostHeader)
  if (!hostname || !allowedHostnames(cfg, lanIps).has(hostname)) {
    return { status: 403, message: 'Host 不被允许：请通过本机或已开启的局域网地址访问 Host。' }
  }

  const origin = req.headers.origin
  if (origin !== undefined) {
    let originUrl = null
    try {
      originUrl = new URL(origin)
    } catch {
      originUrl = null
    }
    if (
      !originUrl ||
      (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') ||
      originUrl.host.toLowerCase() !== hostHeader.trim().toLowerCase()
    ) {
      return { status: 403, message: '跨源请求被拒绝：Origin 与 Host 不一致。' }
    }
  }

  if (req.headers['sec-fetch-site'] === 'cross-site' && protectedPath(url.pathname)) {
    return { status: 403, message: '跨站请求被拒绝。' }
  }

  return null
}

export function isJsonMutation(req, pathname) {
  const method = (req.method ?? 'GET').toUpperCase()
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') return false
  if (!pathname.startsWith('/api/')) return false
  const type = String(req.headers['content-type'] ?? '').toLowerCase()
  return !type.startsWith('application/json')
}
