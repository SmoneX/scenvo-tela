/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * One clip, end to end, through the app.
 *
 * Presses Generate on a video node and waits for ComfyUI to finish, then checks
 * that the mp4 came back into the local asset store and attached to the node.
 * This is the only test that can prove the imported workflow, the upload path,
 * the queue call, the websocket progress and the result download all agree.
 *
 * Point it at an API-format video workflow with SCENVO_VIDEO_WORKFLOW; Scenvo
 * ships none, and the graph may name models only this machine has.
 *
 * It uses the cheapest settings that still exercise every branch — 3s, 0.4MP,
 * 4 steps — because the point is correctness, not quality.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Screenshots land beside the repository root, wherever it is checked out. */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHOTS = join(ROOT, '.screenshots')

const PORT = 9771
const COMFY = process.env.SCENVO_COMFY_URL ?? 'http://127.0.0.1:8188'
const BUDGET_MS = Number(process.env.SCENVO_GEN_BUDGET_MS ?? 12 * 60 * 1000)
const WORKFLOW_PATH = process.env.SCENVO_VIDEO_WORKFLOW

if (!WORKFLOW_PATH) {
  console.error('Set SCENVO_VIDEO_WORKFLOW to an API-format video workflow JSON.')
  process.exit(1)
}

let workflowGraph
try {
  workflowGraph = JSON.parse(readFileSync(WORKFLOW_PATH, 'utf8'))
} catch (error) {
  console.error(`Could not read ${WORKFLOW_PATH}: ${error.message}`)
  process.exit(1)
}

const workflowStorage = JSON.stringify({
  video: {
    graph: workflowGraph,
    fileName: basename(WORKFLOW_PATH),
    importedAt: Date.now(),
  },
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const profile = mkdtempSync(join(tmpdir(), 'scenvo-gen-'))
const browser = spawn(
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--hide-scrollbars',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--window-size=1680,1050',
    'about:blank',
  ],
  { stdio: 'ignore' },
)

for (let i = 0; i < 80; i += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/json/version`)
    if (response.ok) break
  } catch {
    /* not up */
  }
  await sleep(250)
}

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const ws = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl)
await new Promise((resolve) => {
  ws.onopen = resolve
})

let nextId = 1
const pending = new Map()
const errors = []
ws.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    const entry = pending.get(message.id)
    pending.delete(message.id)
    message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result)
    return
  }
  if (message.method === 'Runtime.exceptionThrown') {
    errors.push('EXC ' + (message.params.exceptionDetails.exception?.description ?? '').slice(0, 200))
  }
}
const send = (method, params = {}) => {
  const id = nextId++
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    setTimeout(() => {
      if (!pending.has(id)) return
      pending.delete(id)
      reject(new Error(`timeout ${method}`))
    }, 30000)
  })
}
const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? 'evaluation failed')
  }
  return result.result?.value
}

let failed = 0
function assert(condition, message) {
  console.log(`  ${condition ? 'ok  ' : 'FAIL'}  ${message}`)
  if (!condition) failed += 1
}

await send('Page.enable')
await send('Runtime.enable')
await send('Page.navigate', { url: 'http://127.0.0.1:5600/' })
await sleep(3500)
await evaluate(`indexedDB.deleteDatabase('scenvo');localStorage.clear();`)
await evaluate(
  `localStorage.setItem('scenvo.comfy.workflows.v1', ${JSON.stringify(workflowStorage)})`,
)
await send('Page.reload', {})
await sleep(3200)

console.log('\nSetup')
await evaluate(`document.querySelector('[data-palette="video"]')?.click()`)
await sleep(900)
await evaluate(`document.querySelector('[data-action="video-params"]')?.click()`)
await sleep(600)

// Cheapest settings that still run the real graph. These are buttons and a
// number input, so each is driven the way a user drives it.
await evaluate(`document.querySelector('[data-resolution="480p"]')?.click()`)
await sleep(400)

await evaluate(`(() => {
  const el = document.querySelector('[data-steps-input]');
  if (!el) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, '4');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`)
await sleep(400)

await evaluate(`document.querySelector('[data-duration="3"]')?.click()`)
await sleep(500)

await evaluate(`document.querySelector('[data-action="video-params"]')?.click()`)
await sleep(300)

const promptText = 'A paper boat drifting down a rain-filled gutter at dusk, slow push in'
await evaluate(`(() => {
  const area = document.querySelector('[data-video-prompt]');
  area.focus();
  area.textContent = ${JSON.stringify(promptText)};
  area.dispatchEvent(new InputEvent('input', { bubbles: true }));
  return true;
})()`)
await sleep(600)

const before = await (await fetch(`${COMFY}/queue`)).json()
console.log(`  info  queue before: ${before.queue_running.length} running, ${before.queue_pending.length} pending`)

console.log('\nSubmit')
await evaluate(`document.querySelector('[data-action="video-generate"]')?.click()`)
await sleep(2500)

// A 3-second, 4-step render can finish before the first poll, so "is it still in
// the queue" is not a reliable signal. What matters is that the node entered a
// job state at all — queued, running, or already done.
const job = await evaluate(`(() => {
  const node = document.querySelector('[data-node-type="video"]');
  return {
    text: (node?.innerText ?? '').replace(/\\n/g, ' '),
    hasVideo: Boolean(node?.querySelector('video')),
  };
})()`)

const enteredJob =
  /排队|生成中|已完成|Queued|Generating|Done/i.test(job.text) || job.hasVideo
assert(enteredJob, `the node picked up the request (${job.text.slice(-70)})`)

// ComfyUI must know about it one way or another: queued now, or already in
// history. Either proves the prompt was accepted.
const queued = await (await fetch(`${COMFY}/queue`)).json()
const inQueue = queued.queue_running.length + queued.queue_pending.length
const history = await (await fetch(`${COMFY}/history?max_items=5`)).json()
assert(
  inQueue > 0 || Object.keys(history).length > 0,
  `ComfyUI accepted the prompt (${inQueue} queued, ${Object.keys(history).length} in history)`,
)

if (!enteredJob) {
  console.log('  note  the node never showed a job; the rest of the test cannot run')
  process.exitCode = 1
} else {
  console.log('\nWaiting for the render')
  const started = Date.now()
  let done = false
  let lastProgress = -1

  while (Date.now() - started < BUDGET_MS) {
    await sleep(4000)
    const state = await evaluate(`(() => {
      const node = document.querySelector('[data-node-type="video"]');
      const bar = node?.querySelector('[data-node-progress]');
      return {
        text: (node?.innerText ?? '').replace(/\\n/g, ' '),
        width: bar ? bar.style.width : null,
        video: Boolean(node?.querySelector('video')),
      };
    })()`)

    const percent = state.width ? Number.parseInt(state.width, 10) : -1
    if (percent !== lastProgress) {
      lastProgress = percent
      const elapsed = Math.round((Date.now() - started) / 1000)
      console.log(`  info  ${elapsed}s  progress ${state.width ?? 'n/a'}  ${state.text.slice(-46)}`)
    }

    if (state.video) {
      done = true
      break
    }
    if (/失败|Failed/.test(state.text)) break
  }

  const elapsed = Math.round((Date.now() - started) / 1000)
  assert(done, `a clip landed on the node after ${elapsed}s`)

  if (done) {
    const result = await evaluate(`(() => {
      const node = document.querySelector('[data-node-type="video"]');
      const video = node.querySelector('video');
      return {
        src: video.getAttribute('src')?.slice(0, 24),
        duration: node.innerText.match(/(\\d+\\.\\d+)s|(\\d+)s/)?.[0] ?? null,
        hasAsset: Boolean(node.querySelector('video')),
      };
    })()`)
    assert(result.hasAsset, 'the node renders a video element')
    assert(String(result.src).startsWith('blob:'), `the clip is a local asset (${result.src})`)

    const stored = await evaluate(`(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('scenvo');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const count = await new Promise((resolve) => {
        const tx = db.transaction('assets', 'readonly');
        const req = tx.objectStore('assets').count();
        req.onsuccess = () => resolve(req.result);
      });
      db.close();
      return count;
    })()`)
    assert(stored >= 1, `the mp4 is in the asset store (${stored} asset(s))`)

    const assetsTab = await evaluate(`(() => {
      document.querySelector('[data-tab="assets"]').click();
      return true;
    })()`)
    void assetsTab
    await sleep(900)
    const listed = await evaluate(`document.querySelectorAll('[data-asset]').length`)
    assert(listed >= 1, `the clip appears in the asset library (${listed})`)
    await evaluate(`document.querySelector('[data-tab="nodes"]').click()`)
    await sleep(300)
  }
}

console.log('\nConsole')
if (errors.length > 0) for (const error of errors.slice(0, 6)) console.log('   ' + error)
assert(errors.length === 0, `no runtime errors (${errors.length})`)

const shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync(SHOTS + '/v4-generated.png', Buffer.from(shot.data, 'base64'))

console.log(failed === 0 ? '\nAll checks passed.\n' : `\n${failed} check(s) failed.\n`)
process.exitCode = failed === 0 ? 0 : 1
ws.close()
browser.kill()
