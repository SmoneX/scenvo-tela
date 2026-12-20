/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Verifies the image crop flow:
 *   drop an image → open the crop dialog → pick a ratio → produce a new node,
 *   which arrives already wired to its source.
 *
 * The sample picture is drawn in the page, so the test needs no fixture file at
 * all: a gradient with a diagonal band and a bright corner marker, which makes a
 * wrong crop offset obvious in the screenshot it leaves behind.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Screenshots land next to the repository root, wherever it is checked out. */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHOTS = join(ROOT, '.screenshots')
mkdirSync(SHOTS, { recursive: true })

const PORT = 9651
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const profile = mkdtempSync(join(tmpdir(), 'scenvo-crop-'))
const child = spawn(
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
for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`)
    if (r.ok) break
  } catch {}
  await sleep(250)
}
const t = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const ws = new WebSocket(t.find((x) => x.type === 'page').webSocketDebuggerUrl)
await new Promise((r) => {
  ws.onopen = r
})
let id = 1
const pend = new Map()
const errors = []
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pend.has(m.id)) {
    const p = pend.get(m.id)
    pend.delete(m.id)
    m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result)
    return
  }
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push('EXC ' + (m.params.exceptionDetails.exception?.description ?? '').slice(0, 200))
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    errors.push('ERR ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200))
  }
}
const send = (me, pa = {}) => {
  const i = id++
  ws.send(JSON.stringify({ id: i, method: me, params: pa }))
  return new Promise((rs, rj) => {
    pend.set(i, { resolve: rs, reject: rj })
    setTimeout(() => {
      if (pend.has(i)) {
        pend.delete(i)
        rj(new Error('timeout ' + me))
      }
    }, 25000)
  })
}
const ev = async (x) => {
  const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description)
  return r.result?.value
}
let failed = 0
function assert(condition, message) {
  console.log(`  ${condition ? 'ok  ' : 'FAIL'}  ${message}`)
  if (!condition) failed += 1
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'))
}

await send('Page.enable')
await send('Runtime.enable')
await send('Page.navigate', { url: 'http://127.0.0.1:5600/' })
await sleep(3200)
await ev(`indexedDB.deleteDatabase('scenvo');localStorage.clear();`)
await send('Page.reload', {})
await sleep(3000)

console.log('\nImport')
// Drop onto the canvas rather than the palette: this is the path a user takes
// when they drag a file in, and it is the one that has to create a node.
const dropped = await ev(`(() => {
  const pane = document.querySelector('.react-flow__pane');
  if (!pane) return 'no-pane';

  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 400;
  const context = canvas.getContext('2d');
  const gradient = context.createLinearGradient(0, 0, 640, 400);
  gradient.addColorStop(0, '#1b4d6b');
  gradient.addColorStop(0.5, '#c96a3a');
  gradient.addColorStop(1, '#2e6b4f');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 640, 400);
  context.strokeStyle = '#ffffff';
  context.lineWidth = 18;
  context.beginPath();
  context.moveTo(0, 400);
  context.lineTo(640, 0);
  context.stroke();
  context.fillStyle = '#ffe066';
  context.fillRect(0, 0, 48, 48);

  const transfer = new DataTransfer();
  canvas.toBlob((blob) => {
    transfer.items.add(new File([blob], 'sample.png', { type: 'image/png' }));
    pane.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, 'image/png');
  return 'dropped';
})()`)
assert(dropped === 'dropped', 'sample image dropped onto the canvas')
await sleep(2400)

const loaded = await ev(`(() => {
  const node = document.querySelector('[data-node-type="image"]');
  const img = node?.querySelector('img');
  return { hasImg: Boolean(img), src: img ? img.getAttribute('src')?.slice(0, 12) : null };
})()`)
assert(loaded.hasImg, 'the image renders in the node')

console.log('\nCrop dialog')
const opened = await ev(`(() => {
  const btn = document.querySelector('[data-action="crop-image"]');
  if (!btn) return 'no-button';
  btn.click();
  return 'clicked';
})()`)
assert(opened === 'clicked', 'crop button exists')
await sleep(800)

const dialog = await ev(`(() => {
  const el = document.querySelector('[data-crop-dialog]');
  if (!el) return null;
  return {
    ratios: [...el.querySelectorAll('[data-crop-ratio]')].map((b) => b.dataset.cropRatio),
    hasProduce: Boolean(el.querySelector('[data-crop-produce]')),
    hasApply: Boolean(el.querySelector('[data-crop-apply]')),
  };
})()`)
assert(Boolean(dialog), 'crop dialog opens')
assert(dialog?.ratios.includes('16:9') && dialog?.ratios.includes('9:16'), 'ratio presets offered')
assert(dialog?.hasProduce && dialog?.hasApply, 'apply and produce actions present')

const ratio = await ev(`(() => {
  const btn = document.querySelector('[data-crop-ratio="16:9"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`)
assert(Boolean(ratio), 'ratio 16:9 can be selected')
await sleep(700)
await shot('v3-crop-dialog')

const nodesBefore = await ev(`document.querySelectorAll('.react-flow__node').length`)
const edgesBefore = await ev(`document.querySelectorAll('.react-flow__edge').length`)

console.log('\nProduce')
const produced = await ev(`(() => {
  const btn = document.querySelector('[data-crop-produce]');
  if (!btn) return 'missing';
  btn.click();
  return 'clicked';
})()`)
assert(produced === 'clicked', 'produce can be triggered')
await sleep(2600)

const nodesAfter = await ev(`document.querySelectorAll('.react-flow__node').length`)
const edgesAfter = await ev(`document.querySelectorAll('.react-flow__edge').length`)
assert(nodesAfter === nodesBefore + 1, `a new node is created (${nodesBefore} -> ${nodesAfter})`)
assert(edgesAfter === edgesBefore + 1, `the new node is wired to its source (${edgesBefore} -> ${edgesAfter})`)

const dialogClosed = await ev(`Boolean(document.querySelector('[data-crop-dialog]'))`)
assert(!dialogClosed, 'dialog closes after producing')

const result = await ev(`(() => {
  const nodes = [...document.querySelectorAll('[data-node-type="image"]')];
  const readouts = nodes.map((n) => {
    const img = n.querySelector('img');
    const box = img ? img.getBoundingClientRect() : null;
    return {
      title: n.querySelector('[data-node-title]')?.textContent,
      hasImg: Boolean(img),
      w: box ? Math.round(box.width) : 0,
      h: box ? Math.round(box.height) : 0,
      src: img ? img.getAttribute('src') : null,
    };
  });
  return readouts;
})()`)
console.log('  info  ' + JSON.stringify(result))
const source = result.find((n) => n.title === '图片1')
const cropped = result.find((n) => n.title === '图片2')
assert(Boolean(cropped), 'the produced node is named 图片2')
assert(cropped?.hasImg, 'the produced node has its own image')
// Every preview is a blob URL, so comparing a prefix proves nothing; the full
// URL differs only when a second asset was actually written.
assert(
  Boolean(source?.src) && source?.src !== cropped?.src,
  'the crop got a separate asset, not a reused preview',
)
assert(
  cropped && Math.abs(cropped.w / cropped.h - 16 / 9) < 0.02,
  `the produced node carries the 16:9 crop (${cropped?.w}×${cropped?.h})`,
)

console.log('\nConsole')
if (errors.length) for (const error of errors.slice(0, 6)) console.log('   ' + error)
assert(errors.length === 0, `no console errors (${errors.length})`)

await shot('v3-crop-result')
console.log(failed === 0 ? '\nAll checks passed.\n' : `\n${failed} check(s) failed.\n`)
process.exitCode = failed === 0 ? 0 : 1
ws.close()
child.kill()
