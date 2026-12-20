/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host GUI smoke test.
 *
 * Drives the built workbench served by apps/host over the DevTools protocol:
 * opens the Engine & Files dialog from the toolbar, walks every tab, checks the
 * directory inputs and the engine controls are present, and fails on any
 * console error. Needs the host running (pnpm host) and a Chromium browser.
 *
 * Usage: node scripts/check-host-ui.mjs [http://127.0.0.1:5610]
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = Number(process.env.CDP_PORT ?? 9434)
const ENDPOINT = `http://127.0.0.1:${PORT}`
const TARGET_URL = process.argv[2] ?? 'http://127.0.0.1:5610'

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean)

let nextId = 1
const pending = new Map()
const consoleErrors = []

function send(ws, method, params = {}) {
  const id = nextId++
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id)
        reject(new Error(`Timed out: ${method}`))
      }
    }, 20000)
  })
}

async function evaluate(ws, expression) {
  const result = await send(ws, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })
  if (result.exceptionDetails) {
    throw new Error(
      `Evaluation failed: ${result.exceptionDetails.exception?.description ?? 'unknown'}`,
    )
  }
  return result.result?.value
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function assert(condition, message) {
  if (!condition) {
    console.error(`  FAIL  ${message}`)
    throw new Error(message)
  }
  console.log(`  ok    ${message}`)
}

async function launchBrowser() {
  const executable = CANDIDATES.find((path) => existsSync(path))
  if (!executable) throw new Error('No Chromium-based browser found. Set CHROME_PATH.')
  const profile = mkdtempSync(join(tmpdir(), 'scenvo-host-ui-'))
  const child = spawn(
    executable,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      '--window-size=1680,1050',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  const cleanup = () => {
    try {
      child.kill()
    } catch {
      /* already gone */
    }
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {
      /* windows keeps a handle briefly */
    }
  }
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`${ENDPOINT}/json/version`)
      if (response.ok) return { child, cleanup }
    } catch {
      /* not up yet */
    }
    await sleep(250)
  }
  cleanup()
  throw new Error('Browser did not expose a debugging port')
}

async function main() {
  let browser
  let ws
  try {
    console.log(`\nHost GUI smoke — ${TARGET_URL}`)
    browser = await launchBrowser()
    const targets = await (await fetch(`${ENDPOINT}/json/list`)).json()
    const page = targets.find((t) => t.type === 'page')
    if (!page) throw new Error('No page target')
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      ws.onopen = resolve
      ws.onerror = () => reject(new Error('DevTools socket failed'))
    })
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id)
        pending.delete(message.id)
        if (message.error) reject(new Error(message.error.message))
        else resolve(message.result)
        return
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        consoleErrors.push(
          message.params.args.map((a) => a.value ?? a.description ?? '').join(' ') || 'console.error',
        )
      }
      if (message.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(
          message.params.exceptionDetails.exception?.description ?? 'uncaught exception',
        )
      }
    }

    await send(ws, 'Page.enable')
    await send(ws, 'Runtime.enable')
    await send(ws, 'Page.navigate', { url: TARGET_URL })
    await sleep(2500)
    await evaluate(ws, `indexedDB.deleteDatabase('scenvo'); localStorage.clear();`)
    await send(ws, 'Page.reload', {})
    await sleep(2500)

    const mounted = await evaluate(
      ws,
      `Boolean(document.querySelector('.react-flow')) && Boolean(document.querySelector('[data-action="engine"]'))`,
    )
    assert(mounted, 'canvas and engine button mounted')

    // Open the dialog with a synthetic click: React handles the click itself.
    await evaluate(ws, `document.querySelector('[data-action="engine"]').click()`)
    await sleep(1200)
    const dialogOpen = await evaluate(ws, `Boolean(document.querySelector('[data-dialog="host"]'))`)
    assert(dialogOpen, 'engine dialog opens')

    const title = await evaluate(
      ws,
      `document.querySelector('[data-dialog="host"] header').innerText`,
    )
    assert(title.includes('引擎'), 'dialog header shows the title')

    // Overview: engine toggle and status row.
    const overview = await evaluate(
      ws,
      `(() => {
         const d = document.querySelector('[data-dialog="host"]');
         return {
           tela: Boolean(d.querySelector('[data-engine="tela"]')),
           comfy: Boolean(d.querySelector('[data-engine="comfy"]')),
           text: d.innerText,
         };
       })()`,
    )
    assert(overview.tela && overview.comfy, 'engine switch offers tela and ComfyUI')
    await sleep(1800)
    const statusText = await evaluate(
      ws,
      `document.querySelector('[data-engine-status]')?.getAttribute('data-engine-status') || ''`,
    )
    assert(
      ['stopped', 'starting', 'ready', 'error'].includes(statusText),
      `host status is read (engine=${statusText})`,
    )

    // Directory tab: every directory input is present and populated.
    await evaluate(ws, `document.querySelector('[data-tab="dirs"]').click()`)
    await sleep(500)
    const dirs = await evaluate(
      ws,
      `(() => {
         const keys = ['engineDir', 'modelsDir', 'ffmpegDir', 'outputDir'];
         const out = {};
         for (const k of keys) {
           const el = document.querySelector('[data-dir="' + k + '"]');
           out[k] = el ? el.value : null;
         }
         return out;
       })()`,
    )
    assert(dirs.engineDir && dirs.modelsDir, 'directory inputs are populated')
    assert(dirs.engineDir.toLowerCase().includes('tela'), `engineDir looks right (${dirs.engineDir})`)

    // Folder picker opens on the models directory.
    await evaluate(
      ws,
      `document.querySelectorAll('[data-dialog="host"] button').forEach((b) => { if (b.textContent.includes('浏览')) b.click(); })`,
    )
    await sleep(900)
    const pickerOpen = await evaluate(
      ws,
      `document.querySelector('[data-dialog="host"] [aria-label="选择目录"]') !== null`,
    )
    assert(pickerOpen, 'folder picker opens')
    await send(ws, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await send(ws, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await sleep(500)
    const pickerClosed = await evaluate(
      ws,
      `document.querySelector('[data-dialog="host"] [aria-label="选择目录"]') === null && Boolean(document.querySelector('[data-dialog="host"]'))`,
    )
    assert(pickerClosed, 'Escape closes the picker but keeps the dialog')

    // Models tab: catalog renders read-only with source links and no download commands.
    await evaluate(ws, `document.querySelector('[data-tab="models"]').click()`)
    await sleep(1400)
    const modelsText = await evaluate(
      ws,
      `document.querySelector('[data-dialog="host"]').innerText`,
    )
    assert(modelsText.includes('极简包'), 'models tab lists the minimal pack')
    assert(
      modelsText.includes('DiT Ref2VA') || modelsText.includes('已安装'),
      'models tab lists catalog entries or installed files',
    )
    assert(!modelsText.includes('fetch-models.mjs'), 'models tab has no download commands')
    assert(modelsText.includes('兼容性参考'), 'models tab states the catalog is a compatibility reference')
    const copyPathButtons = await evaluate(
      ws,
      `document.querySelectorAll('[data-dialog="host"] [data-copy-path]').length`,
    )
    assert(copyPathButtons > 0, 'missing models offer copy target path')

    await evaluate(ws, `document.querySelector('[data-source-info]').click()`)
    await sleep(400)
    const sourceDialogText = await evaluate(
      ws,
      `document.querySelector('[data-source-dialog]')?.innerText || ''`,
    )
    assert(
      sourceDialogText.includes('不拥有') && sourceDialogText.includes('不授权') && sourceDialogText.includes('兼容性参考'),
      'source info dialog explains the tool-only boundary',
    )
    const sourceLinks = await evaluate(
      ws,
      `document.querySelectorAll('[data-source-dialog] a[href^="https://huggingface.co/"]').length`,
    )
    assert(sourceLinks > 0, 'source info dialog lists repository sources')
    await send(ws, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await send(ws, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await sleep(400)
    const sourceClosed = await evaluate(
      ws,
      `document.querySelector('[data-source-dialog]') === null && Boolean(document.querySelector('[data-dialog="host"]'))`,
    )
    assert(sourceClosed, 'Escape closes the source info dialog but keeps the host dialog')

    // Logs tab: stream connects and shows host log lines or placeholder.
    await evaluate(ws, `document.querySelector('[data-tab="logs"]').click()`)
    await sleep(1200)
    const logsText = await evaluate(
      ws,
      `document.querySelector('[data-dialog="host"]').innerText`,
    )
    assert(logsText.includes('tela serve') || logsText.includes('日志'), 'logs tab renders')

    // LAN tab.
    await evaluate(ws, `document.querySelector('[data-tab="lan"]').click()`)
    await sleep(500)
    const lanText = await evaluate(ws, `document.querySelector('[data-dialog="host"]').innerText`)
    assert(lanText.includes('局域网'), 'LAN tab renders')

    // Screenshot the dialog for a visual check when HOST_UI_SHOT is set.
    if (process.env.HOST_UI_SHOT) {
      await evaluate(ws, `document.querySelector('[data-tab="overview"]').click()`)
      await sleep(600)
      const shot = await send(ws, 'Page.captureScreenshot', { format: 'png' })
      writeFileSync(process.env.HOST_UI_SHOT, Buffer.from(shot.data, 'base64'))
      console.log(`  shot  ${process.env.HOST_UI_SHOT}`)
    }

    assert(consoleErrors.length === 0, `no console errors (${consoleErrors.join(' | ') || 'none'})`)
    console.log('\nHost GUI smoke passed.')
  } finally {
    try {
      ws?.close()
    } catch {
      /* ignore */
    }
    browser?.cleanup()
  }
}

main().catch((error) => {
  console.error(`\nHost GUI smoke failed: ${error.message}`)
  process.exit(1)
})
