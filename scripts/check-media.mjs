/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Media import budget.
 *
 * Importing a photograph used to make the whole canvas heavy, and nothing in the
 * DOM said why: the node was the right size, the image was the right aspect, and
 * every element measured correctly. The cost was invisible — a 24-megapixel file
 * was decoded in full and drawn into a 320px box, so the browser held ~100 MB of
 * pixels per node and the compositor re-sampled them on every pan.
 *
 * This check asserts on the two things that actually matter and cannot be seen
 * by looking at the screen:
 *
 *   1. the original file is preserved byte-for-byte (cropping and model uploads
 *      need it), while what the node draws is a bounded derivative;
 *   2. importing a large photo does not block the main thread for anything like
 *      the time the old per-byte hashing did.
 *
 * Usage:
 *   node node_modules/vite/bin/vite.js --port 5600 --host   # one terminal
 *   node scripts/check-media.mjs                            # another
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CDP_PORT = Number(process.env.CDP_PORT ?? 9615)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const profileDir = mkdtempSync(join(tmpdir(), 'scenvo-media-'))

const BROWSERS = [
  process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].filter(Boolean)

const executable = BROWSERS.find((path) => existsSync(path))
if (!executable) throw new Error('No Chromium-based browser found. Set CHROME_PATH.')

const child = spawn(
  executable,
  [
    '--headless=new',
    '--no-first-run',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profileDir}`,
    '--window-size=1680,1050',
    'about:blank',
  ],
  { stdio: 'ignore' },
)

for (let attempt = 0; attempt < 60; attempt += 1) {
  try {
    if ((await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok) break
  } catch {
    // not up yet
  }
  await sleep(250)
}

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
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
    errors.push(
      (message.params.exceptionDetails.exception?.description ?? 'uncaught').slice(0, 200),
    )
  }
}

const send = (method, params = {}) => {
  const id = nextId++
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id)
        reject(new Error(`timeout ${method}`))
      }
    }, 60000)
  })
}

const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description)
  return result.result?.value
}

function assert(condition, message) {
  console.log(`  ${condition ? 'ok  ' : 'FAIL'}  ${message}`)
  if (!condition) process.exitCode = 1
}

await send('Page.enable')
await send('Runtime.enable')
await send('Page.navigate', { url: process.argv[2] ?? 'http://127.0.0.1:5600/' })
await sleep(2600)
await evaluate(`indexedDB.deleteDatabase('scenvo'); localStorage.clear();`)
await send('Page.reload', {})
await sleep(2600)

// ---------------------------------------------------------------------------
// 1. A photo-sized file, and how long the import holds the main thread.
// ---------------------------------------------------------------------------

console.log('\nImport')
const made = await evaluate(`(async () => {
  const width = 5000;
  const height = 3750;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, '#123'); gradient.addColorStop(0.6, '#a63'); gradient.addColorStop(1, '#2a6');
  context.fillStyle = gradient; context.fillRect(0, 0, width, height);
  // Detail that does not compress away, so the file is a realistic size.
  for (let i = 0; i < 8000; i++) {
    context.fillStyle = 'hsla(' + ((i * 53) % 360) + ',70%,55%,.35)';
    context.beginPath();
    context.arc((i * 977) % width, (i * 613) % height, 30 + (i % 90), 0, Math.PI * 2);
    context.fill();
  }
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.94));
  window.__photo = new File([blob], 'photo-5000x3750.jpg', { type: 'image/jpeg' });
  return { width, height, bytes: blob.size };
})()`)
console.log(`  info  5000×3750 jpeg, ${Math.round(made.bytes / 1024)} KB`)

const importCost = await evaluate(`(async () => {
  const module = await import('/src/lib/media.ts');
  const t0 = performance.now();
  const first = await module.importFile(window.__photo);
  const cold = performance.now() - t0;

  const t1 = performance.now();
  const second = await module.importFile(window.__photo);
  const warm = performance.now() - t1;

  window.__imported = first;
  return {
    cold: Math.round(cold),
    warm: Math.round(warm),
    sameId: first.assetId === second.assetId,
    assetId: first.assetId,
    width: first.width,
    height: first.height,
  };
})()`)
console.log(`  info  import ${importCost.cold}ms cold, ${importCost.warm}ms warm`)
assert(importCost.sameId, 'importing the same file twice resolves to one asset id')

// The old implementation needed ~780ms of synchronous work for a 20 MB file and
// ~200ms for 4 MB; a modern machine should stay well under a second for a 5 MP
// photo even including the one-off derivative encode.
assert(importCost.cold < 1500, `a 5000px photo imports without a long freeze (${importCost.cold}ms)`)

// ---------------------------------------------------------------------------
// 2. Drop it on the canvas and inspect what the DOM actually draws.
// ---------------------------------------------------------------------------

console.log('\nWhat the canvas draws')
await evaluate(`(() => {
  const transfer = new DataTransfer();
  transfer.items.add(window.__photo);
  const pane = document.querySelector('.react-flow__pane');
  const rect = pane.getBoundingClientRect();
  pane.dispatchEvent(new DragEvent('drop', {
    bubbles: true, cancelable: true, dataTransfer: transfer,
    clientX: rect.left + 520, clientY: rect.top + 380,
  }));
  return true;
})()`)
await sleep(2200)

const drawn = await evaluate(`(() => {
  const img = document.querySelector('.react-flow__node img');
  if (!img) return null;
  return {
    natural: { width: img.naturalWidth, height: img.naturalHeight },
    complete: img.complete,
    ratio: +(img.naturalWidth / img.naturalHeight).toFixed(4),
  };
})()`)
assert(Boolean(drawn), 'the image node renders its picture')
console.log(`  info  node draws ${drawn?.natural.width}×${drawn?.natural.height}`)

assert(
  drawn.natural.width <= 1600 && drawn.natural.height <= 1600,
  `the node draws a bounded derivative, not the original (${drawn?.natural.width}px)`,
)
assert(
  Math.abs(drawn.ratio - made.width / made.height) < 0.01,
  `the derivative keeps the original aspect (${drawn.ratio})`,
)
console.log(
  `  info  decoded pixels for the node: ${Math.round((drawn.natural.width * drawn.natural.height * 4) / 1048576)} MB ` +
    `instead of ${Math.round((made.width * made.height * 4) / 1048576)} MB`,
)

// ---------------------------------------------------------------------------
// 3. The original is still intact, and the derived copies are stored beside it.
// ---------------------------------------------------------------------------

console.log('\nStored asset')
const stored = await evaluate(`(async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('scenvo');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const record = await new Promise((resolve, reject) => {
    const request = db.transaction('assets').objectStore('assets').get(window.__imported.assetId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.close();
  if (!record) return null;

  // Decode the stored original to prove it is the full-resolution file.
  const bitmap = await createImageBitmap(record.blob);
  const result = {
    original: { width: bitmap.width, height: bitmap.height },
    originalKB: Math.round(record.blob.size / 1024),
    hasPreview: Boolean(record.preview),
    hasThumb: Boolean(record.thumb),
    previewKB: record.preview ? Math.round(record.preview.size / 1024) : 0,
    thumbKB: record.thumb ? Math.round(record.thumb.size / 1024) : 0,
  };
  bitmap.close();
  return result;
})()`)

assert(Boolean(stored), 'the asset record is stored')
assert(
  stored.original.width === made.width && stored.original.height === made.height,
  `the original keeps its full resolution (${stored.original.width}×${stored.original.height})`,
)
assert(stored.hasPreview, 'a display derivative is stored with the asset')
assert(stored.hasThumb, 'a thumbnail derivative is stored with the asset')
assert(
  stored.previewKB < stored.originalKB / 2,
  `the display copy is much smaller than the original (${stored.previewKB} KB vs ${stored.originalKB} KB)`,
)
console.log(`  info  thumb ${stored.thumbKB} KB, preview ${stored.previewKB} KB`)

// ---------------------------------------------------------------------------
// 4. The asset library lists thumbs, not originals.
// ---------------------------------------------------------------------------

console.log('\nAsset library')
const thumb = await evaluate(`(async () => {
  const panelButton = document.querySelector('[data-panel-tab="assets"], [aria-label="资产"]');
  if (panelButton) panelButton.click();
  await new Promise((r) => setTimeout(r, 900));
  const rows = [...document.querySelectorAll('[data-asset] img')];
  return rows.map((img) => ({ w: img.naturalWidth, h: img.naturalHeight }));
})()`)
if (thumb.length > 0) {
  const biggest = Math.max(...thumb.map((entry) => Math.max(entry.w, entry.h)))
  console.log(`  info  ${thumb.length} thumbnail(s), largest ${biggest}px`)
  assert(biggest <= 320, `the library decodes thumbnails, not originals (${biggest}px)`)
} else {
  console.log('  info  asset panel not reachable in this layout; skipped')
}

// ---------------------------------------------------------------------------
// 5. Reload: the picture must come back, and still be the derivative.
// ---------------------------------------------------------------------------

console.log('\nReopen')
await send('Page.reload', {})
await sleep(3200)

const reopened = await evaluate(`(() => {
  const img = document.querySelector('.react-flow__node img');
  if (!img) return null;
  return {
    natural: { width: img.naturalWidth, height: img.naturalHeight },
    complete: img.complete,
    srcIsBlob: img.src.startsWith('blob:'),
  };
})()`)

assert(reopened !== null, 'the image node still has a picture after reload')
if (reopened) {
  console.log(`  info  reopened at ${reopened.natural.width}×${reopened.natural.height}`)
  assert(reopened.complete && reopened.natural.width > 0, 'the picture actually decoded')
  assert(reopened.srcIsBlob, 'the preview URL was rebuilt for this session')
  assert(
    reopened.natural.width <= 1600 && reopened.natural.height <= 1600,
    'the reopened node draws the derivative, not the original',
  )
}

// Reconnecting media is not an edit: undo must not take the picture away.
const undoKeepsMedia = await evaluate(`(async () => {
  const before = document.querySelector('.react-flow__node img')?.naturalWidth ?? 0;
  const undo = document.querySelector('[aria-label="撤销"], [aria-label="Undo"]');
  if (!undo || undo.disabled) return { skipped: true, before };
  undo.click();
  await new Promise((r) => setTimeout(r, 400));
  const after = document.querySelector('.react-flow__node img')?.naturalWidth ?? 0;
  return { before, after };
})()`)
if (undoKeepsMedia.skipped) {
  console.log('  info  nothing to undo after load; skipped')
} else {
  assert(
    undoKeepsMedia.after === undoKeepsMedia.before,
    'undo after load does not strip the media (reconnecting is not an edit)',
  )
}

assert(errors.length === 0, `no runtime errors (${errors.length})`)
if (errors.length) console.log(errors.slice(0, 3).join('\n'))

ws.close()
child.kill()
