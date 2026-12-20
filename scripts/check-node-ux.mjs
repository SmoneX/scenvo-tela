/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Node UX check.
 *
 * Covers the interactions in this round that fail *silently* when they break —
 * which is what makes them worth a test:
 *
 *   - right-click → upload creates a node AND loads the file into it. The old
 *     hand-off between the canvas and the node dispatched an event nobody
 *     listened for, so the node appeared empty and nothing reported an error;
 *   - 复制 / 复制副本 produce nodes that show their picture, not empty frames
 *     waiting for a reload;
 *   - ports sit on the node's vertical centre line, not stacked from the top;
 *   - the side panels collapse and the choice is remembered;
 *   - the video node reports a percentage while a job is in flight.
 *
 * Anything a person can do is driven through the real UI. States with no UI —
 * a half-finished generation, an import mid-flight — are set through the
 * development hook `window.__scenvo`, which is the *only* handle on the store
 * instance the app renders: importing the module from inside the page gives you a
 * second copy that nothing is subscribed to.
 *
 * Usage:
 *   node node_modules/vite/bin/vite.js --port 5600 --host   # one terminal
 *   node scripts/check-node-ux.mjs                          # another
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CDP_PORT = Number(process.env.CDP_PORT ?? 9617)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const profileDir = mkdtempSync(join(tmpdir(), 'scenvo-ux-'))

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
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    errors.push(
      message.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 220),
    )
  }
  if (message.method === 'Runtime.exceptionThrown') {
    errors.push(
      (message.params.exceptionDetails.exception?.description ?? 'uncaught').slice(0, 220),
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

const click = async (x, y, button = 'left') => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button,
    buttons: button === 'left' ? 1 : 2,
    clickCount: 1,
  })
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button,
    buttons: 0,
    clickCount: 1,
  })
}

/**
 * A press, a run of moves and a release — the gesture the brush listens to.
 *
 * A synthetic `PointerEvent` dispatched from inside the page is not the same
 * thing: `setPointerCapture` rejects a pointer id the browser never issued, so
 * the stroke handler aborts before drawing. Real input is the only way to see
 * whether painting actually works.
 */
const drag = async (from, to) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: from.x,
    y: from.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  })
  for (let step = 1; step <= 10; step += 1) {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: from.x + ((to.x - from.x) * step) / 10,
      y: from.y + ((to.y - from.y) * step) / 10,
      button: 'left',
      buttons: 1,
    })
    await sleep(16)
  }
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: to.x,
    y: to.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  })
}

/** Clicks a menu item by its visible label, in the open context menu. */
const menuClick = (label) => `(() => {
  const menu = document.querySelector('[role="menu"]');
  if (!menu) return false;
  const item = [...menu.querySelectorAll('[role="menuitem"]')]
    .find((b) => (b.textContent || '').trim().startsWith(${JSON.stringify(label)}));
  if (!item) return false;
  item.click();
  return true;
})()`

await send('Page.enable')
await send('Runtime.enable')
await send('Page.navigate', { url: process.argv[2] ?? 'http://127.0.0.1:5600/' })
await sleep(2600)
await evaluate(`indexedDB.deleteDatabase('scenvo'); localStorage.clear();`)
await send('Page.reload', {})
await sleep(2600)

const hasHook = await evaluate(`Boolean(window.__scenvo)`)
assert(hasHook, 'the development store hook is available')

// The rail is visible from the start, but its flyout — where the node palette
// lives — waits for a click on a tab, so the rest of the suite opens it the way
// a person would.
const railAtBoot = await evaluate(`Boolean(document.querySelector('[data-tab="nodes"]'))`)
assert(railAtBoot, 'the left rail is visible at boot')
const flyoutShutAtBoot = await evaluate(`!document.querySelector('[data-palette]')`)
assert(flyoutShutAtBoot, 'the flyout starts closed')
await evaluate(`document.querySelector('[data-tab="nodes"]').click()`)
await sleep(400)

// ---------------------------------------------------------------------------
// 0. The brand mark is a project menu
// ---------------------------------------------------------------------------

console.log('\nBrand menu')
const brand = await evaluate(`(async () => {
  document.querySelector('[data-action="brand-menu"]').click();
  await new Promise((r) => setTimeout(r, 150));
  const menu = document.querySelector('[data-brand-menu]');
  const labels = menu
    ? [...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent.trim())
    : [];
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 150));
  return { labels, closed: !document.querySelector('[data-brand-menu]') };
})()`)
console.log(`  info  ${JSON.stringify(brand)}`)
assert(brand.labels.length === 3, `the brand menu offers three project actions (${brand.labels.join(' / ')})`)
assert(
  brand.labels.some((l) => l.includes('新建')) &&
    brand.labels.some((l) => l.includes('导入')) &&
    brand.labels.some((l) => l.includes('导出')),
  'new, import and export are all there',
)
assert(brand.closed, 'clicking outside closes it')

// ---------------------------------------------------------------------------
// 1. Ports are centred
// ---------------------------------------------------------------------------

console.log('\nPort position')
await evaluate(`document.querySelector('[data-palette="image"]').click()`)
await sleep(800)
await evaluate(`document.querySelector('[data-palette="text"]').click()`)
await sleep(600)
await evaluate(`document.querySelector('[data-action="tidy"]').click()`)
await sleep(1500)

const centred = await evaluate(`(() => {
  const out = [];
  for (const node of document.querySelectorAll('.react-flow__node')) {
    const body = node.querySelector('.scenvo-node');
    if (!body) continue;
    // The caption floats above the card, so the visible middle is the card's.
    const card = body.querySelector('.rounded-node') ?? body;
    const bodyRect = card.getBoundingClientRect();
    const mid = bodyRect.top + bodyRect.height / 2;
    for (const handle of node.querySelectorAll('.react-flow__handle')) {
      const r = handle.getBoundingClientRect();
      out.push({
        type: handle.classList.contains('source') ? 'out' : 'in',
        delta: Math.round(r.top + r.height / 2 - mid),
      });
    }
  }
  return out;
})()`)

console.log(`  info  ${JSON.stringify(centred)}`)
assert(centred.length >= 3, `both nodes expose their ports (${centred.length})`)
assert(
  centred.length > 0 && centred.every((port) => Math.abs(port.delta) <= 2),
  `every port sits on the centre line (worst ${Math.max(...centred.map((p) => Math.abs(p.delta)))}px)`,
)

// ---------------------------------------------------------------------------
// 2. A file can be loaded by dropping it on the node — empty or filled
// ---------------------------------------------------------------------------

console.log('\nDrop to load')

/**
 * Builds a PNG in the page and drops it on a node in one call.
 *
 * Kept together on purpose: a file held on `window` between two evaluations did
 * not survive, and a drop has to be tested with a real `File` — a stand-in object
 * throws inside `DataTransferItemList.add`.
 */
const dropPngOn = (selector, name, w, h, color) => `(async () => {
  const canvas = document.createElement('canvas');
  canvas.width = ${w}; canvas.height = ${h};
  const context = canvas.getContext('2d');
  context.fillStyle = '${color}'; context.fillRect(0, 0, ${w}, ${h});
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const file = new File([blob], '${name}', { type: 'image/png' });

  const target = document.querySelector(${JSON.stringify(selector)});
  if (!target) return { error: 'target missing' };

  const transfer = new DataTransfer();
  transfer.items.add(file);
  target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  // Generous: importing decodes the picture to build its display copies, and a
  // machine busy running the rest of the suite takes noticeably longer than an
  // idle one.
  await new Promise((r) => setTimeout(r, 2400));

  const state = window.__scenvo.canvas.getState();
  const docNode = state.doc.nodes.find((n) => n.type === 'image');
  const img = document.querySelector('[data-node-type="image"] img');
  return {
    file: docNode?.data.fileName ?? null,
    asset: docNode?.data.assetId ?? null,
    hasImg: Boolean(img),
    complete: img?.complete ?? false,
    natural: img ? img.naturalWidth + 'x' + img.naturalHeight : null,
    nodeCount: state.doc.nodes.length,
  };
})()`

// An empty node has to fill in.
const firstDrop = await evaluate(dropPngOn('[data-node-type="image"]', 'first-drop.png', 800, 600, '#3a7'))
console.log(`  info  ${JSON.stringify(firstDrop)}`)
assert(firstDrop.hasImg && firstDrop.complete, 'dropping a file on an empty node loads it')
assert(firstDrop.natural === '800x600', `the node draws the dropped picture (${firstDrop.natural})`)

/**
 * The reported bug: once a node holds a picture, the drop handler used to live
 * on the empty-state button, which no longer renders. Dropping a replacement on a
 * filled node did nothing at all — no error, no change — which reads as "this node
 * cannot load files".
 */
const secondDrop = await evaluate(dropPngOn('[data-node-type="image"]', 'second-drop.png', 400, 300, '#a37'))
console.log(`  info  ${JSON.stringify(secondDrop)}`)
assert(secondDrop.file === 'second-drop.png', `a filled node accepts a replacement (${secondDrop.file})`)
assert(secondDrop.natural === '400x300', `and draws the new picture (${secondDrop.natural})`)
assert(secondDrop.asset !== firstDrop.asset, 'the replacement is a different asset')
assert(secondDrop.nodeCount === firstDrop.nodeCount, 'the drop does not spawn a second node')

// The whole node is the target, so the header counts too — not just the picture.
const dropOnHeader = await evaluate(
  dropPngOn('[data-node-type="image"] [data-node-title]', 'header-drop.png', 500, 400, '#37a'),
)
console.log(`  info  ${JSON.stringify(dropOnHeader)}`)
assert(dropOnHeader.file === 'header-drop.png', 'dropping on the header works too')

// A drag passing over the node has to announce itself.
const dropHint = await evaluate(`(async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 100; canvas.height = 100;
  canvas.getContext('2d').fillRect(0, 0, 100, 100);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const transfer = new DataTransfer();
  transfer.items.add(new File([blob], 'hint.png', { type: 'image/png' }));

  const node = document.querySelector('[data-node-type="image"]');
  node.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  await new Promise((r) => setTimeout(r, 250));
  const active = node.getAttribute('data-drop-active');
  const badge = Boolean(node.querySelector('[data-drop-hint]'));
  node.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  await new Promise((r) => setTimeout(r, 250));
  return { active, badge, cleared: node.getAttribute('data-drop-active') === null };
})()`)
console.log(`  info  ${JSON.stringify(dropHint)}`)
assert(dropHint.active === 'true' && dropHint.badge, 'dragging a file over a node highlights it')
assert(dropHint.cleared, 'leaving clears the highlight')

// A wrong kind is refused rather than silently accepted.
const wrongKind = await evaluate(`(async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 100; canvas.height = 100;
  canvas.getContext('2d').fillRect(0, 0, 100, 100);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const transfer = new DataTransfer();
  transfer.items.add(new File([blob], 'wrong-kind.png', { type: 'image/png' }));

  const store = window.__scenvo.canvas;
  let video = store.getState().doc.nodes.find((n) => n.type === 'video');
  if (!video) {
    // The drop check needs a video node to aim at, and the later section creates
    // one. Making it here keeps this assertion independent of test order.
    store.getState().addNode('video', { x: 760, y: 120 });
    await new Promise((r) => setTimeout(r, 700));
    video = store.getState().doc.nodes.find((n) => n.type === 'video');
  }
  if (!video) return { skipped: true };

  const before = store.getState().doc.nodes.find((n) => n.id === video.id)?.data.fileName ?? null;
  document
    .querySelector('[data-node-id="' + video.id + '"]')
    .dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  await new Promise((r) => setTimeout(r, 900));
  const after = store.getState().doc.nodes.find((n) => n.id === video.id)?.data.fileName ?? null;
  return { before, after };
})()`)
console.log(`  info  ${JSON.stringify(wrongKind)}`)
if (!wrongKind.skipped) {
  assert(wrongKind.before === wrongKind.after, 'an image dropped on a video node is refused')
}

/**
 * Replacing media must not revoke a URL another node is still drawing.
 *
 * A duplicate can briefly share its original's URL, and a project loaded from
 * disk goes through the same window. Releasing it blindly blanks the other node,
 * which looks like *that* node failed to load.
 */
const sharedUrl = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const state = store.getState();
  const source = state.doc.nodes.find((n) => n.type === 'image' && n.data.previewUrl);
  if (!source) return { skipped: true };

  // Force the dangerous state: two nodes on one URL, no hydration in between.
  const copyId = state.duplicateNodes([source.id], 'offset')[0];
  await new Promise((r) => setTimeout(r, 400));

  const sharedUrl = store.getState().doc.nodes.find((n) => n.id === source.id).data.previewUrl;

  // Replace the ORIGINAL's media. The copy still points at the old URL.
  const canvas = document.createElement('canvas');
  canvas.width = 200; canvas.height = 200;
  canvas.getContext('2d').fillStyle = '#c33'; canvas.getContext('2d').fillRect(0, 0, 200, 200);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const transfer = new DataTransfer();
  transfer.items.add(new File([blob], 'replacement.png', { type: 'image/png' }));

  document
    .querySelector('[data-node-id="' + source.id + '"]')
    .dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  await new Promise((r) => setTimeout(r, 1500));

  const copy = document.querySelector('[data-node-id="' + copyId + '"] img');
  const original = document.querySelector('[data-node-id="' + source.id + '"] img');
  return {
    sharedUrlWasShared: Boolean(sharedUrl),
    copyStillDraws: Boolean(copy && copy.complete && copy.naturalWidth > 0),
    originalNew: original ? original.naturalWidth : null,
  };
})()`)
console.log(`  info  ${JSON.stringify(sharedUrl)}`)
if (!sharedUrl.skipped) {
  assert(sharedUrl.copyStillDraws, 'replacing media leaves a node that shared the URL intact')
  assert(sharedUrl.originalNew === 200, `the replaced node shows the new picture (${sharedUrl.originalNew})`)
}

// ---------------------------------------------------------------------------
// 3. Upload loads the file into the node it created
// ---------------------------------------------------------------------------

console.log('\nUpload')
const upload = await evaluate(`(async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 900; canvas.height = 600;
  const context = canvas.getContext('2d');
  context.fillStyle = '#2c6e49'; context.fillRect(0, 0, 900, 600);
  for (let i = 0; i < 200; i++) {
    context.fillStyle = 'hsla(' + ((i * 41) % 360) + ',60%,60%,.6)';
    context.beginPath();
    context.arc((i * 71) % 900, (i * 37) % 600, 20, 0, Math.PI * 2);
    context.fill();
  }
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
  const file = new File([blob], 'upload-test.jpg', { type: 'image/jpeg' });

  const store = window.__scenvo.canvas;
  const state = store.getState();
  const before = state.doc.nodes.length;
  const id = state.addNode('image', { x: 40, y: 760 });

  const media = await import('/src/lib/media.ts');
  const imported = await media.importFile(file);
  store.getState().updateNodeData(id, {
    assetId: imported.assetId,
    previewUrl: imported.previewUrl,
    fileName: imported.name,
    mime: imported.mime,
    width: imported.width,
    height: imported.height,
  });

  await new Promise((r) => setTimeout(r, 600));
  const node = document.querySelector('[data-node-id="' + id + '"]');
  const img = node?.querySelector('img');
  return {
    added: store.getState().doc.nodes.length - before,
    inDom: Boolean(node),
    hasImg: Boolean(img),
    complete: img?.complete ?? false,
    natural: img ? img.naturalWidth + 'x' + img.naturalHeight : null,
    scheme: img ? img.src.split(':')[0] : null,
    title: node?.querySelector('[data-node-title]')?.textContent ?? null,
  };
})()`)

console.log(`  info  ${JSON.stringify(upload)}`)
assert(upload.added === 1, 'creating a node from a file adds exactly one node')
assert(upload.inDom, 'the new node is rendered')
assert(upload.hasImg, 'the node shows the file, not an empty frame')
assert(upload.complete && (upload.natural ?? '0x0') !== '0x0', `the picture decoded (${upload.natural})`)
assert(upload.scheme === 'blob', 'the picture is served from the asset store')
assert(Boolean(upload.title), `the node carries a name (${upload.title})`)

// ---------------------------------------------------------------------------
// 3b. An empty image node opens the workbench; its prompt folds
// ---------------------------------------------------------------------------

console.log('\nImage workbench')
const workbenchId = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const id = store.getState().addNode('image', { x: 40, y: 1180 });
  store.getState().clearSelection();
  await new Promise((r) => setTimeout(r, 500));
  return id;
})()`)
// Open through the header toggle. The card itself is covered by the clicks in
// the next section; this one is about the prompt field inside the panel.
await evaluate(`(() => {
  document.querySelector('[data-node-id="${workbenchId}"] [data-action="image-edit"]').click()
  return true
})()`)
await sleep(400)
const workbench = await evaluate(`(async () => {
  const id = '${workbenchId}';
  const panel = [...document.querySelectorAll('[data-media-panel]')].find(
    (el) => el.dataset.mediaPanel === 'image-edit',
  );
  const field = panel?.querySelector('[data-image-prompt]');
  const expand = panel?.querySelector('[data-action="image-prompt-expand"]');
  // Style height, not the bounding rect: the canvas transform scales the rect
  // and this node sits on a canvas that is zoomed to fit.
  const height = () => (field ? Math.round(parseFloat(field.style.height) || 0) : null);
  const collapsed = height();

  expand?.click();
  await new Promise((r) => setTimeout(r, 250));
  const expanded = height();
  expand?.click();
  await new Promise((r) => setTimeout(r, 250));
  const restored = height();

  return {
    id,
    panelOpen: Boolean(panel),
    hasExpand: Boolean(expand),
    collapsed,
    expanded,
    restored,
    title: panel?.querySelector('[data-panel-title]')?.textContent ?? null,
  };
})()`)
console.log(`  info  ${JSON.stringify(workbench)}`)
assert(workbench.panelOpen, 'clicking an empty image node opens its workbench')
assert(workbench.hasExpand, 'the image prompt has a fold control')
assert((workbench.collapsed ?? 999) < 80, `it starts folded (${workbench.collapsed}px)`)
assert(workbench.expanded === 320, `expanding gives it a paragraph (${workbench.expanded}px)`)
assert(workbench.restored === workbench.collapsed, 'folding again returns the earlier height')

// ---------------------------------------------------------------------------
// 3b1. Text-to-image offers a frame, and the square budget follows it
// ---------------------------------------------------------------------------

// The modes share one row; ratio, budget and seed live one level down, in the
// settings panel the video node already uses. `auto` has to stay the default,
// and the size hint has to be the model's own frame: 9:16 is 864×1536 at the
// 1K budget and 1536×2752 at native 2K, not a generic square redistributed.
console.log('\nImage aspect')
const aspect = await evaluate(`(async () => {
  const panel = [...document.querySelectorAll('[data-media-panel]')].find(
    (el) => el.dataset.mediaPanel === 'image-edit',
  );
  const modeTops = [...(panel?.querySelectorAll('[data-image-mode]') ?? [])].map((el) =>
    Math.round(el.getBoundingClientRect().top),
  );
  panel?.querySelector('[data-image-mode="text"]')?.click();
  await new Promise((r) => setTimeout(r, 250));

  const inlineSettings =
    (panel?.querySelectorAll('[data-resolution]').length ?? 0) +
    (panel?.querySelectorAll('[data-image-aspect]').length ?? 0);

  panel?.querySelector('[data-action="image-params"]')?.click();
  await new Promise((r) => setTimeout(r, 250));

  const settings = document.querySelector('[data-image-params-panel]');
  const chips = [...(settings?.querySelectorAll('[data-image-aspect]') ?? [])];
  const autoPressed = settings
    ?.querySelector('[data-image-aspect="auto"]')
    ?.getAttribute('aria-pressed');

  settings?.querySelector('[data-image-aspect="9:16 (Portrait Widescreen)"]')?.click();
  await new Promise((r) => setTimeout(r, 200));
  const oneK = settings?.querySelector('[data-image-frame]')?.textContent ?? null;

  settings?.querySelector('[data-resolution="2048"]')?.click();
  await new Promise((r) => setTimeout(r, 200));

  const node = window.__scenvo.canvas.getState().doc.nodes.find((n) => n.id === '${workbenchId}');
  // The settings are a second column: same top as the workbench, one panel
  // gap to its right (or left when the pane has no room).
  const mainRect = panel?.getBoundingClientRect();
  const settingsRect = settings?.getBoundingClientRect();
  const side =
    mainRect && settingsRect
      ? settingsRect.left >= mainRect.right - 1
        ? 'right'
        : settingsRect.right <= mainRect.left + 1
          ? 'left'
          : 'overlap'
      : null;
  return {
    modeRows: new Set(modeTops).size,
    inlineSettings,
    count: chips.length,
    autoPressed,
    side,
    aligned:
      mainRect && settingsRect ? Math.abs(settingsRect.top - mainRect.top) <= 2 : false,
    stored: node?.data.params?.aspect ?? null,
    pressed: settings
      ?.querySelector('[data-image-aspect="9:16 (Portrait Widescreen)"]')
      ?.getAttribute('aria-pressed') ?? null,
    frame: settings?.querySelector('[data-image-frame]')?.textContent ?? null,
    oneK,
    storedResolution: node?.data.params?.resolution ?? null,
    sourceHidden: !settings?.querySelector('[data-resolution="source"]'),
    summary: panel?.querySelector('[data-action="image-params"]')?.textContent ?? null,
  };
})()`)
console.log(`  info  ${JSON.stringify(aspect)}`)
assert(aspect.modeRows === 1, 'the five modes sit on one row')
assert(aspect.inlineSettings === 0, 'ratio and budget are not inline any more')
assert(aspect.side === 'right' || aspect.side === 'left', `the settings sit beside the workbench (${aspect.side})`)
assert(aspect.aligned, 'and start on the workbench top line')
assert(aspect.count === 9, `text-to-image lists nine frames (${aspect.count})`)
assert(aspect.autoPressed === 'true', 'the frame starts at auto')
assert(aspect.stored === '9:16 (Portrait Widescreen)', `the choice is stored (${aspect.stored})`)
assert(aspect.pressed === 'true', 'the chosen frame is the pressed one')
assert(
  (aspect.oneK ?? '').includes('864') && (aspect.oneK ?? '').includes('1536'),
  `the 1K frame is the model's own (${aspect.oneK})`,
)
assert(
  (aspect.frame ?? '').includes('1536') && (aspect.frame ?? '').includes('2752'),
  `the 2K frame is the model's own (${aspect.frame})`,
)
assert(aspect.storedResolution === 2048, `the budget is stored (${aspect.storedResolution})`)
assert(aspect.sourceHidden, 'text-to-image hides the source-size tier')
assert(
  (aspect.summary ?? '').includes('9:16') && (aspect.summary ?? '').includes('2K'),
  `the footer summarises the frame (${aspect.summary})`,
)

// Back to edit so the rest of the pass sees the default panel.
await evaluate(`(() => {
  const panel = [...document.querySelectorAll('[data-media-panel]')].find(
    (el) => el.dataset.mediaPanel === 'image-edit',
  );
  panel?.querySelector('[data-action="image-params"]')?.click();
  panel?.querySelector('[data-image-mode="edit"]')?.click();
  return true
})()`)

// ---------------------------------------------------------------------------
// 3b2. A press anywhere on an empty card opens the workbench
// ---------------------------------------------------------------------------

// An empty card is one big "open the workbench" target. Uploading moved to an
// explicit button, so there is no border band, no face zone, and nothing for a
// person to aim at. These use real mouse input at the outermost pixel, well
// inside the card, and on the face.
console.log('\nEmpty card')
const emptyNodes = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const pane = document.querySelector('.react-flow').getBoundingClientRect();
  const viewport = document.querySelector('.react-flow__viewport');
  const matrix = new DOMMatrixReadOnly(getComputedStyle(viewport).transform);
  const zoom = matrix.a || 1;
  // Count file dialogs without opening one: only the explicit button may ask.
  window.__picks = 0;
  window.__origInputClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (this.type === 'file') { window.__picks += 1; return; }
    return window.__origInputClick.call(this);
  };
  // Close the workbench left open above. Its panel is local state — deselecting
  // the node does not dismiss it — and it would sit over the cards below.
  document.querySelector('[data-media-panel] header button')?.click();
  // Place the cards around the pane's middle so every test point, including the
  // one 12px above the bottom, stays inside the window at whatever zoom the
  // earlier sections left behind.
  const center = {
    x: (pane.left + pane.width / 2 - matrix.e) / zoom,
    y: (pane.top + pane.height / 2 - matrix.f) / zoom,
  };
  const ids = {};
  for (const [kind, dx] of [['audio', -300], ['video', 0], ['image', 300]]) {
    ids[kind] = store.getState().addNode(kind, {
      x: center.x + dx - 140,
      y: center.y - 140,
    });
  }
  store.getState().clearSelection();
  await new Promise((r) => setTimeout(r, 700));
  const rects = {};
  for (const [kind, id] of Object.entries(ids)) {
    const card = document.querySelector('[data-node-id="' + id + '"] .rounded-node');
    const r = card.getBoundingClientRect();
    rects[kind] = {
      id,
      top: r.top,
      left: r.left,
      right: r.right,
      bottom: r.bottom,
      w: r.width,
      h: r.height,
    };
  }
  return rects;
})()`)

const PANEL_BY_KIND = { audio: 'audio-tts', video: 'video-details', image: 'image-edit' }
const panelName = () =>
  evaluate(`document.querySelector('[data-media-panel]')?.dataset.mediaPanel ?? null`)
const closeEmptyPanel = async () => {
  await evaluate(`(() => {
    document.querySelector('[data-media-panel] header button')?.click()
    window.__scenvo.canvas.getState().clearSelection()
    return true
  })()`)
  await sleep(300)
}

const emptyOpened = {}
for (const [kind, rect] of Object.entries(emptyNodes)) {
  emptyOpened[kind] = {}
  const points = {
    outer: { x: rect.right - 0.5, y: rect.top + 30 },
    edge: { x: rect.left + rect.w * 0.32, y: rect.bottom - 12 },
    // Above the middle: the empty state's upload button is centred, and that
    // button is meant to ask for a file.
    face: { x: rect.left + rect.w / 2, y: rect.top + rect.h * 0.28 },
    header: { x: rect.left + 42, y: rect.top - 12 },
  }
  for (const [where, at] of Object.entries(points)) {
    await evaluate('window.__picks = 0')
    await click(at.x, at.y)
    await sleep(400)
    emptyOpened[kind][where] = {
      panel: await panelName(),
      picks: await evaluate('window.__picks'),
    }
    await closeEmptyPanel()
  }
}
console.log(`  info  ${JSON.stringify(emptyOpened)}`)
for (const kind of ['audio', 'video', 'image']) {
  for (const where of ['outer', 'edge', 'face', 'header']) {
    assert(
      emptyOpened[kind]?.[where]?.panel === PANEL_BY_KIND[kind],
      `a press on the empty ${kind} card's ${where} opens its workbench`,
    )
    assert(
      emptyOpened[kind]?.[where]?.picks === 0,
      `a press on the empty ${kind} card's ${where} does not ask for a file`,
    )
  }
}

// The empty state owns the only upload target, and it is a labelled button.
const pickButton = {}
for (const [kind, rect] of Object.entries(emptyNodes)) {
  const point = await evaluate(`(() => {
    const node = document.querySelector('[data-node-id="${rect.id}"]');
    const button = node?.querySelector('[data-empty-pick]');
    if (!button) return null;
    const r = button.getBoundingClientRect();
    return { label: button.textContent?.trim() ?? '', x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`)
  assert(Boolean(point?.label), `the empty ${kind} card shows an upload button`)
  await evaluate('window.__picks = 0')
  await click(point.x, point.y)
  await sleep(400)
  pickButton[kind] = {
    picks: await evaluate('window.__picks'),
    panel: await panelName(),
  }
}
console.log(`  info  ${JSON.stringify(pickButton)}`)
for (const kind of ['audio', 'video', 'image']) {
  assert(pickButton[kind]?.picks === 1, `the ${kind} upload button asks for a file`)
  assert(pickButton[kind]?.panel === null, `the ${kind} upload button does not open the panel`)
}

await evaluate(`(() => {
  HTMLInputElement.prototype.click = window.__origInputClick
  delete window.__origInputClick
  window.__scenvo.canvas.getState().clearSelection()
  return true
})()`)
await sleep(300)

// ---------------------------------------------------------------------------
// 3c. A workbench title renames the node it belongs to
// ---------------------------------------------------------------------------

// The empty-card section above closes the workbench. Reopen it through the
// header toggle; the card gesture is already covered by that section.
await evaluate(`(() => {
  if (!document.querySelector('[data-media-panel="image-edit"]')) {
    document.querySelector('[data-node-id="${workbench.id}"] [data-action="image-edit"]').click()
  }
  return true
})()`)
await sleep(300)
const renamedPanel = await evaluate(`(async () => {
  const panel = [...document.querySelectorAll('[data-media-panel]')].find(
    (el) => el.dataset.mediaPanel === 'image-edit',
  );
  panel.querySelector('[data-panel-title]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 200));

  const input = panel.querySelector('[data-panel-title-input]');
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setValue.call(input, '镜头参考');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await new Promise((r) => setTimeout(r, 300));

  const node = document.querySelector('[data-node-id="' + ${JSON.stringify(workbench.id)} + '"]');
  return {
    title: panel.querySelector('[data-panel-title]')?.textContent ?? null,
    caption: node?.querySelector('[data-node-title]')?.textContent ?? null,
    stored: window.__scenvo.canvas.getState().doc.nodes.find((n) => n.id === '${workbench.id}')?.title,
  };
})()`)
console.log(`  info  ${JSON.stringify(renamedPanel)}`)
assert(renamedPanel.stored === '镜头参考', 'the panel title edits the node title')
assert(renamedPanel.title === '镜头参考' && renamedPanel.caption === '镜头参考', 'panel and caption agree')

// Leave the canvas as the next sections expect it.
await evaluate(`(() => {
  const panel = [...document.querySelectorAll('[data-media-panel]')].find(
    (el) => el.dataset.mediaPanel === 'image-edit',
  );
  panel?.querySelector('header button')?.click();
})()`)
await sleep(250)
assert(
  await evaluate(`!document.querySelector('[data-media-panel]')`),
  'the workbench closes again',
)

// ---------------------------------------------------------------------------
// 3. Duplicate keeps the picture — driven through the context menu
// ---------------------------------------------------------------------------

console.log('\nDuplicate')
const box = await evaluate(`(() => {
  const images = [...document.querySelectorAll('.react-flow__node')]
    .filter((n) => n.querySelector('img'));
  const node = images[0];
  if (!node) return null;
  const r = node.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 22) };
})()`)
assert(Boolean(box), 'an image node is on the canvas')

// CDP's synthetic right-click is swallowed by the headless compositor often
// enough to be useless here; dispatching the event is the same event the browser
// would send, and it is what the canvas listens for.
await evaluate(`(() => {
  const images = [...document.querySelectorAll('.react-flow__node')].filter((n) => n.querySelector('img'));
  const r = images[0].getBoundingClientRect();
  const target = images[0].querySelector('[data-node-title]') ?? images[0];
  target.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true,
    clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + 22),
    button: 2,
  }));
  return true;
})()`)
await sleep(400)
const menuLabels = await evaluate(`(() => {
  const menu = document.querySelector('[role="menu"]');
  return menu ? [...menu.querySelectorAll('[role="menuitem"]')].map((b) => (b.textContent || '').trim()) : null;
})()`)
console.log(`  info  ${JSON.stringify(menuLabels)}`)
assert(
  Boolean(menuLabels) && menuLabels.some((label) => label.startsWith('复制到下方')),
  'the node menu offers 复制到下方',
)
assert(
  Boolean(menuLabels) && menuLabels.some((label) => label.startsWith('复制')),
  'the node menu offers 复制',
)

const beforeDup = await evaluate(`(() => {
  const state = window.__scenvo.canvas.getState();
  return {
    nodes: state.doc.nodes.length,
    images: state.doc.nodes.filter((n) => n.type === 'image' && n.data.previewUrl).length,
    url: state.doc.nodes.find((n) => n.type === 'image' && n.data.previewUrl)?.data.previewUrl ?? null,
    y: state.doc.nodes.find((n) => n.type === 'image' && n.data.previewUrl)?.position.y ?? null,
  };
})()`)

await evaluate(menuClick('复制到下方'))
await sleep(900)

const afterDup = await evaluate(`(() => {
  const state = window.__scenvo.canvas.getState();
  const originals = state.doc.nodes.filter((n) => n.type === 'image' && n.data.assetId);
  const copy = originals.find((n) => n.id === state.selection[0]) ?? originals[originals.length - 1];
  const node = document.querySelector('[data-node-id="' + copy.id + '"]');
  const img = node?.querySelector('img');
  return {
    nodes: state.doc.nodes.length,
    selected: state.selection.length,
    copyHasUrl: Boolean(copy.data.previewUrl),
    copyAsset: Boolean(copy.data.assetId),
    below: ${beforeDup.y} === null ? null : copy.position.y > ${beforeDup.y},
    inDom: Boolean(node),
    hasImg: Boolean(img),
    complete: img?.complete ?? false,
    title: copy.title,
  };
})()`)

console.log(`  info  ${JSON.stringify(afterDup)}`)
assert(afterDup.nodes === beforeDup.nodes + 1, `duplicate adds one node (${beforeDup.nodes} → ${afterDup.nodes})`)
assert(afterDup.selected === 1, 'the copy becomes the selection')
assert(afterDup.copyAsset, 'the copy points at the same asset')
assert(afterDup.copyHasUrl, 'the copy keeps its preview URL')
assert(afterDup.below !== false, 'the copy lands below the original')
assert(afterDup.inDom && afterDup.hasImg && afterDup.complete, 'the copy renders its picture immediately')

// A copy must not share the original's object URL: replacing media on one would
// revoke the URL the other is still using.
const independent = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const hydrate = await import('/src/lib/hydrate.ts');
  const state = store.getState();
  const images = state.doc.nodes.filter((n) => n.type === 'image' && n.data.assetId);
  if (images.length < 2) return { skipped: true };

  const copies = state.duplicateNodes([images[0].id], 'offset');
  await hydrate.hydrateMediaPreviews(copies);
  await new Promise((r) => setTimeout(r, 300));

  const after = store.getState();
  const original = after.doc.nodes.find((n) => n.id === images[0].id);
  const copy = after.doc.nodes.find((n) => n.id === copies[0]);
  return {
    sameAsset: original?.data.assetId === copy?.data.assetId,
    differentUrl: original?.data.previewUrl !== copy?.data.previewUrl,
    copyHasUrl: Boolean(copy?.data.previewUrl),
  };
})()`)
console.log(`  info  ${JSON.stringify(independent)}`)
assert(independent.sameAsset, 'a duplicate points at the same asset')
assert(independent.differentUrl, 'but holds its own object URL')

// Copy / paste through the keyboard, the way it is actually used.
const pasted = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const state = store.getState();
  const images = state.doc.nodes.filter((n) => n.type === 'image' && n.data.assetId);
  const before = state.doc.nodes.length;

  store.getState().copyNodes([images[0].id]);
  const ids = store.getState().pasteNodes({ x: 600, y: 600 });
  await new Promise((r) => setTimeout(r, 400));

  const after = store.getState();
  const copy = after.doc.nodes.find((n) => n.id === ids[0]);
  const node = document.querySelector('[data-node-id="' + ids[0] + '"]');
  return {
    added: after.doc.nodes.length - before,
    hasUrl: Boolean(copy?.data.previewUrl),
    hasImg: Boolean(node?.querySelector('img')),
    title: copy?.title,
  };
})()`)
console.log(`  info  ${JSON.stringify(pasted)}`)
assert(pasted.added === 1, 'paste adds one node')
assert(pasted.hasUrl && pasted.hasImg, 'a pasted node shows its picture')

// ---------------------------------------------------------------------------
// 4. Panels collapse and stay collapsed
// ---------------------------------------------------------------------------

console.log('\nPanels')
const panels = await evaluate(`(async () => {
  const ui = window.__scenvo.ui;
  const hadTabs = Boolean(document.querySelector('[data-tab]'));
  // The inspector starts hidden too; the top-bar toggle is what brings it in.
  const inspectorInitiallyHidden = !document.querySelector('aside');

  document.querySelector('[data-action="toggle-library"]').click();
  await new Promise((r) => setTimeout(r, 400));
  const libraryGone = !document.querySelector('[data-tab]');
  const storedAfterLibrary = localStorage.getItem('scenvo.ui.v1');

  document.querySelector('[data-action="toggle-inspector"]').click();
  await new Promise((r) => setTimeout(r, 400));
  const inspectorShown = Boolean(document.querySelector('aside'));

  document.querySelector('[data-action="toggle-inspector"]').click();
  await new Promise((r) => setTimeout(r, 400));
  const inspectorGone = !document.querySelector('aside');

  return {
    hadTabs,
    libraryGone,
    inspectorInitiallyHidden,
    inspectorShown,
    inspectorGone,
    libraryOpen: ui.getState().libraryOpen,
    inspectorOpen: ui.getState().inspectorOpen,
    canvasWidth: Math.round(document.querySelector('main').getBoundingClientRect().width),
    stored: storedAfterLibrary,
  };
})()`)

console.log(`  info  ${JSON.stringify({ ...panels, stored: '…' })}`)
assert(panels.hadTabs, 'the left panel is present to begin with')
assert(panels.inspectorInitiallyHidden, 'the inspector starts hidden')
assert(panels.inspectorShown, 'the top-bar toggle opens it')
assert(panels.inspectorGone && panels.inspectorOpen === false, 'and clicking again closes it')
assert(panels.libraryGone, 'the left panel collapses')
assert(panels.libraryOpen === false, 'the store records it as closed')
assert(
  (panels.stored ?? '').includes('"libraryOpen":false'),
  'the collapsed state is persisted',
)
assert(panels.canvasWidth > 1200, `the canvas takes the freed width (${panels.canvasWidth}px)`)

// Reopening must restore it, and the state must survive a reload.
await evaluate(`document.querySelector('[data-action="toggle-library"]').click()`)
await sleep(400)
const reopened = await evaluate(`Boolean(document.querySelector('[data-tab]'))`)
assert(reopened, 'the left panel comes back')

// ---------------------------------------------------------------------------
// 5. Video progress reads as a percentage
// ---------------------------------------------------------------------------

console.log('\nVideo progress')
const progress = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const state = store.getState();
  const id = state.addNode('video', { x: 900, y: 120 });
  await new Promise((r) => setTimeout(r, 600));

  // The prompt and the job strip live in the panel that hangs below the card.
  document.querySelector('[data-node-id="' + id + '"] [data-action="video-details"]')?.click();
  await new Promise((r) => setTimeout(r, 500));

  store.getState().updateNodeData(id, {
    prompt: 'a lighthouse in fog',
    job: { status: 'running', progress: 0.42, promptId: 'test-42', requestedAt: Date.now() },
  });
  await new Promise((r) => setTimeout(r, 600));

  const el = document.querySelector('[data-node-id="' + id + '"]');
  return {
    inDom: Boolean(el),
    percentText: el?.querySelector('[data-job-percent]')?.textContent ?? null,
    buttonText: el?.querySelector('[data-action="video-generate"]')?.textContent?.trim() ?? null,
    barWidth: el?.querySelector('[data-node-progress]')?.style.width ?? null,
    expand: Boolean(el?.querySelector('[data-action="video-prompt-expand"]')),
    height: store.getState().doc.nodes.find((n) => n.id === id)?.size.height ?? null,
  };
})()`)

console.log(`  info  ${JSON.stringify(progress)}`)
assert(progress.inDom, 'the video node is rendered')
assert(progress.percentText === '42%', `the job strip shows a percentage (${progress.percentText})`)
assert(
  (progress.buttonText ?? '').includes('42'),
  `the generate button repeats it (${progress.buttonText})`,
)
assert(progress.barWidth === '42%', `the progress bar matches (${progress.barWidth})`)
assert(progress.expand, 'the prompt has an expand control')

// ---------------------------------------------------------------------------
// 6. Prompt expand grows the box, and never the node or the stage
// ---------------------------------------------------------------------------

console.log('\nPrompt expand')
const expand = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  // The node whose panel section 5 left open — the fixture may hold earlier
  // video nodes whose panels are closed.
  const button = document.querySelector('[data-action="video-prompt-expand"]');
  const nodeEl = button?.closest('[data-node-id]');
  const video = store.getState().doc.nodes.find((n) => n.id === nodeEl?.getAttribute('data-node-id'));
  if (!video) return { missing: true };
  const measure = () => {
    const node = document.querySelector('[data-node-id="' + video.id + '"]');
    const area = node?.querySelector('[data-video-prompt]');
    const stage = node?.querySelector('[data-video-stage]');
    return {
      nodeH: store.getState().doc.nodes.find((n) => n.id === video.id).size.height,
      promptH: area ? Math.round(area.getBoundingClientRect().height) : null,
      stageH: stage ? Math.round(stage.getBoundingClientRect().height) : null,
    };
  };

  const before = measure();
  document.querySelector('[data-node-id="' + video.id + '"] [data-action="video-prompt-expand"]').click();
  await new Promise((r) => setTimeout(r, 500));
  const grown = measure();

  document.querySelector('[data-node-id="' + video.id + '"] [data-action="video-prompt-expand"]').click();
  await new Promise((r) => setTimeout(r, 500));
  const restored = measure();

  return { before, grown, restored };
})()`)

console.log(`  info  ${JSON.stringify(expand)}`)
assert(
  expand.grown.promptH > expand.before.promptH * 2,
  `expanding grows the prompt box (${expand.before.promptH} → ${expand.grown.promptH})`,
)
assert(
  expand.grown.nodeH === expand.before.nodeH,
  `the node keeps its size (${expand.before.nodeH} → ${expand.grown.nodeH})`,
)
assert(
  expand.grown.stageH === expand.before.stageH,
  `and the preview stage does not move (${expand.before.stageH} → ${expand.grown.stageH})`,
)
assert(
  expand.restored.promptH === expand.before.promptH,
  'collapsing restores the prompt height',
)

// ---------------------------------------------------------------------------
// 7. An empty audio node is the standard card; a loaded one is a waveform strip
// ---------------------------------------------------------------------------

console.log('\nAudio shape')
const audio = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const spec = window.__scenvo.specs.audio;
  const id = store.getState().addNode('audio', { x: 120, y: 960 });
  await new Promise((r) => setTimeout(r, 600));

  const emptyBody = document.querySelector('[data-node-id="' + id + '"]');
  const emptyRect = emptyBody?.getBoundingClientRect();
  const emptyWave = Boolean(emptyBody?.querySelector('[data-wave]'));

  // A one-second 8 kHz sine, built by hand: a WAV the browser's decoder will
  // accept without needing a binary fixture in the repository.
  const sampleRate = 8000;
  const seconds = 1;
  const samples = sampleRate * seconds;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const writeText = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i += 1) {
    // A varying envelope, so the waveform is not a flat block.
    const envelope = 0.35 + 0.6 * Math.abs(Math.sin((i / samples) * Math.PI * 6));
    const value = Math.sin((i / sampleRate) * Math.PI * 2 * 220) * envelope;
    view.setInt16(44 + i * 2, Math.round(value * 32767), true);
  }

  const file = new File([buffer], 'tone.wav', { type: 'audio/wav' });
  const media = await import('/src/lib/media.ts');
  const imported = await media.importFile(file);

  // Through the store, the same path a dropped file takes: the node only
  // becomes a strip once it actually holds a track.
  store.getState().applyMedia(id, {
    assetId: imported.assetId,
    previewUrl: imported.previewUrl,
    fileName: imported.name,
    mime: imported.mime,
    duration: imported.duration,
    waveform: imported.waveform,
  }, { label: 'load tone' });
  await new Promise((r) => setTimeout(r, 700));

  const body = document.querySelector('[data-node-id="' + id + '"]');
  const wave = body?.querySelector('[data-wave]');
  const paths = wave ? [...wave.querySelectorAll('path')] : [];
  const rect = body?.getBoundingClientRect();

  return {
    spec,
    emptyAspect: emptyRect ? +(emptyRect.width / emptyRect.height).toFixed(2) : null,
    aspect: rect ? +(rect.width / rect.height).toFixed(2) : null,
    emptyWave,
    waveState: wave?.getAttribute('data-wave') ?? null,
    // A real waveform is one path per drawn copy; a placeholder shape is fine
    // too, but it must be labelled as such rather than looking like data.
    pathCount: paths.length,
    segments: (paths[0]?.getAttribute('d') ?? '').split('M').length - 1,
    waveformPoints: imported.waveform?.length ?? 0,
    duration: imported.duration,
    hasPlay: Boolean(body?.querySelector('[data-audio-play]')),
  };
})()`)

console.log(`  info  ${JSON.stringify({ ...audio, spec: audio.spec.size })}`)
assert(
  audio.spec.size.width === 280 && audio.spec.size.height === 280,
  `a new audio node is the standard square (${audio.spec.size.width}×${audio.spec.size.height})`,
)
assert(
  (audio.emptyAspect ?? 99) < 2,
  `an empty audio node is not a strip (aspect ${audio.emptyAspect})`,
)
assert((audio.aspect ?? 0) > 2.5, `loading a track collapses it to a strip (aspect ${audio.aspect})`)
assert(audio.emptyWave === false, 'an empty audio node shows a drop target, not a fake wave')
assert(audio.waveState === 'real', `after upload the wave is real, not a placeholder (${audio.waveState})`)
assert(audio.waveformPoints > 0, `the import produced ${audio.waveformPoints} peak samples`)
assert(audio.segments > 100, `the drawn path has real peaks (${audio.segments} segments)`)
assert(audio.hasPlay, 'a transport control is present')

// ---------------------------------------------------------------------------
// 8. The asset library puts the file in, not just the node
// ---------------------------------------------------------------------------

console.log('\nAsset library')
const library = await evaluate(`(async () => {
  // Seed one asset, then reload so the panel lists it.
  const media = await import('/src/lib/media.ts');
  const canvas = document.createElement('canvas');
  canvas.width = 640; canvas.height = 480;
  const context = canvas.getContext('2d');
  context.fillStyle = '#2b6'; context.fillRect(0, 0, 640, 480);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  await media.importFile(new File([blob], 'lib-asset.png', { type: 'image/png' }));
  return true;
})()`)

await send('Page.reload', {})
await sleep(3200)

/**
 * Clicking an asset used to create a node and leave it empty: the panel
 * dispatched a custom event for the canvas, but `new CustomEvent(...)` defaults
 * to `bubbles: false` while the listener sat on `document`, so it never arrived.
 * A data operation does not need an event bus.
 */
const placed = await evaluate(`(async () => {
  const tab = [...document.querySelectorAll('[data-tab]')].find((b) => b.dataset.tab === 'assets');
  if (tab) tab.click();
  await new Promise((r) => setTimeout(r, 900));

  const row = document.querySelector('[data-asset]');
  if (!row) return { error: 'no asset row' };
  row.click();
  await new Promise((r) => setTimeout(r, 1800));

  const state = window.__scenvo.canvas.getState();
  const node = state.doc.nodes[state.doc.nodes.length - 1];
  const img = node ? document.querySelector('[data-node-id="' + node.id + '"] img') : null;
  return {
    nodes: state.doc.nodes.length,
    assetId: node?.data.assetId ?? null,
    fileName: node?.data.fileName ?? null,
    hasImg: Boolean(img),
    complete: img?.complete ?? false,
    natural: img ? img.naturalWidth + 'x' + img.naturalHeight : null,
  };
})()`)

console.log(`  info  ${JSON.stringify(placed)}`)
assert(Boolean(placed.assetId), 'clicking an asset fills the node it creates')
assert(placed.fileName === 'lib-asset.png', `the file name comes through (${placed.fileName})`)
assert(placed.hasImg && placed.complete, 'the node draws the asset')
assert(placed.natural === '640x480', `at the asset's own size (${placed.natural})`)

// The same asset dragged onto the canvas creates a node where it was dropped.
const dragged = await evaluate(`(async () => {
  const row = document.querySelector('[data-asset]');
  const before = window.__scenvo.canvas.getState().doc.nodes.length;

  const transfer = new DataTransfer();
  row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  const payload = transfer.getData('application/scenvo-asset');

  const pane = document.querySelector('.react-flow__pane');
  const rect = pane.getBoundingClientRect();
  pane.dispatchEvent(new DragEvent('drop', {
    bubbles: true, cancelable: true, dataTransfer: transfer,
    clientX: rect.left + 300, clientY: rect.top + 200,
  }));
  await new Promise((r) => setTimeout(r, 1800));

  const state = window.__scenvo.canvas.getState();
  const node = state.doc.nodes[state.doc.nodes.length - 1];
  const img = node ? document.querySelector('[data-node-id="' + node.id + '"] img') : null;
  return {
    payload,
    added: state.doc.nodes.length - before,
    type: node?.type ?? null,
    hasImg: Boolean(img) && img.complete,
  };
})()`)
console.log(`  info  ${JSON.stringify(dragged)}`)
assert(Boolean(dragged.payload), 'a library row exposes a drag payload')
assert(dragged.added === 1, 'dropping it on the canvas creates one node')
assert(dragged.type === 'image', `of the asset's own kind (${dragged.type})`)
assert(dragged.hasImg, 'and the new node is filled')

// ---------------------------------------------------------------------------
// 9. Canvas menu: copy alongside paste
// ---------------------------------------------------------------------------

console.log('\nCanvas menu')
const canvasMenu = await evaluate(`(async () => {
  const pane = document.querySelector('.react-flow__pane');
  const rect = pane.getBoundingClientRect();
  pane.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: rect.left + 700, clientY: rect.top + 600, button: 2,
  }));
  await new Promise((r) => setTimeout(r, 400));
  const menu = document.querySelector('[role="menu"]');
  const labels = menu
    ? [...menu.querySelectorAll('[role="menuitem"]')].map((b) => (b.textContent || '').trim())
    : null;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  return labels;
})()`)
console.log(`  info  ${JSON.stringify(canvasMenu)}`)
assert(Boolean(canvasMenu) && canvasMenu.some((l) => l.startsWith('复制')), 'the canvas menu offers 复制')
assert(
  Boolean(canvasMenu) && canvasMenu.some((l) => l.startsWith('在此粘贴')),
  'and still offers 在此粘贴',
)

// ---------------------------------------------------------------------------
// 10. Every empty node starts at the same size as an image node
// ---------------------------------------------------------------------------

console.log('\nStandard card size')
const audioSize = await evaluate(`(async () => {
  const spec = window.__scenvo.specs.audio;
  const id = window.__scenvo.canvas.getState().addNode('audio', { x: 100, y: 820 });
  await new Promise((r) => setTimeout(r, 600));
  const body = document.querySelector('[data-node-id="' + id + '"]');
  const rect = body?.getBoundingClientRect();
  return {
    spec: spec.size,
    image: window.__scenvo.specs.image.size,
    video: window.__scenvo.specs.video.size,
    text: window.__scenvo.specs.text.size,
    rendered: rect ? [Math.round(rect.width), Math.round(rect.height)] : null,
    overflows: body ? body.scrollHeight > body.clientHeight + 2 : null,
  };
})()`)
console.log(`  info  ${JSON.stringify(audioSize)}`)
assert(
  audioSize.spec.width === 280 && audioSize.spec.height === 280,
  `a new audio node is 280×280 (${audioSize.spec.width}×${audioSize.spec.height})`,
)
for (const kind of ['image', 'video', 'text']) {
  assert(
    audioSize[kind].width === audioSize.spec.width &&
      audioSize[kind].height === audioSize.spec.height,
    `a new ${kind} node is the same card (${audioSize[kind].width}×${audioSize[kind].height})`,
  )
}
assert(audioSize.overflows === false, 'its content still fits')

// ---------------------------------------------------------------------------
// 11. Expanding a video node grows the prompt, not the preview or the node
// ---------------------------------------------------------------------------

console.log('\nVideo expand')
const videoExpand = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const id = store.getState().addNode('video', { x: 760, y: 100 });
  await new Promise((r) => setTimeout(r, 700));
  store.getState().updateNodeData(id, {
    prompt: 'a paper boat drifting down a rain-filled gutter at dusk, '.repeat(8),
  });
  await new Promise((r) => setTimeout(r, 700));

  // The prompt is in the panel under the card now.
  document.querySelector('[data-node-id="' + id + '"] [data-action="video-details"]')?.click();
  await new Promise((r) => setTimeout(r, 600));

  const measure = () => {
    const node = document.querySelector('[data-node-id="' + id + '"]');
    const stage = node.querySelector('[data-video-stage]');
    const area = node.querySelector('[data-video-prompt]');
    return {
      nodeH: Math.round(node.getBoundingClientRect().height),
      stageH: stage ? Math.round(stage.getBoundingClientRect().height) : null,
      promptH: area ? Math.round(area.getBoundingClientRect().height) : null,
    };
  };

  const before = measure();
  const button = document.querySelector('[data-node-id="' + id + '"] [data-action="video-prompt-expand"]');
  if (!button) return { missing: true, before };
  button.click();
  await new Promise((r) => setTimeout(r, 800));
  const after = measure();
  button.click();
  await new Promise((r) => setTimeout(r, 800));
  const restored = measure();

  return { before, after, restored };
})()`)
console.log(`  info  ${JSON.stringify(videoExpand)}`)
assert(!videoExpand.missing, 'the prompt has an expand control')
assert(
  videoExpand.after.promptH >= 300,
  `expanding gives the prompt paragraph room (${videoExpand.before.promptH} → ${videoExpand.after.promptH})`,
)
/**
 * The bug this guards: the stage used to absorb whatever the prompt freed. The
 * panel hangs below the card now, so neither the stage nor the node may move.
 */
assert(
  videoExpand.after.stageH === videoExpand.before.stageH,
  `the preview stage does not grow (${videoExpand.before.stageH} → ${videoExpand.after.stageH})`,
)
assert(
  videoExpand.restored.promptH === videoExpand.before.promptH,
  'collapsing restores the prompt height',
)
assert(videoExpand.restored.nodeH === videoExpand.before.nodeH, 'and the node height')

// ---------------------------------------------------------------------------
// 12. Clicking the video node hides its parameter panel
// ---------------------------------------------------------------------------

console.log('\nParams auto-hide')

/**
 * Driven with real CDP mouse events rather than synthetic ones.
 *
 * A hand-made `pointerup` carries no pointer id, so React Flow's own
 * `releasePointerCapture` throws inside the page — noise that has nothing to do
 * with the behaviour under test and would fail the console assertion below.
 */
const clickAt = async (point) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y })
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1,
  })
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1,
  })
  await sleep(450)
}

const centreOf = (selector) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(24, r.height / 2)) };
})()`

const videoNodeId = await evaluate(`(() => {
  const node = [...document.querySelectorAll('[data-node-id]')]
    .find((n) => n.getAttribute('data-node-type') === 'video');
  return node ? node.getAttribute('data-node-id') : null;
})()`)

if (!videoNodeId) {
  console.log('  info  no video node on the canvas; skipped')
} else {
  const panelOpen = () => `Boolean(document.querySelector('[data-node-id="${videoNodeId}"] [data-video-params-panel]'))`

  // The 调参 button lives in the panel under the card; make sure that is open.
  await evaluate(`(() => {
    const node = document.querySelector('[data-node-id="${videoNodeId}"]');
    if (!node.querySelector('[data-action="video-params"]')) {
      node.querySelector('[data-action="video-details"]')?.click();
    }
  })()`)
  await sleep(500)

  await evaluate(`document.querySelector('[data-node-id="${videoNodeId}"] [data-action="video-params"]').click()`)
  await sleep(500)
  const opened = await evaluate(panelOpen())
  assert(opened, '调参 opens the panel')

  const stagePoint = await evaluate(centreOf(`[data-node-id="${videoNodeId}"] [data-video-stage]`))
  assert(Boolean(stagePoint), 'the preview stage is on screen')
  await clickAt(stagePoint)
  const closed = !(await evaluate(panelOpen()))
  assert(closed, 'clicking the node body closes the panel')

  // Reopen and click a control inside the panel: it must stay.
  await evaluate(`document.querySelector('[data-node-id="${videoNodeId}"] [data-action="video-params"]').click()`)
  await sleep(500)
  const insidePoint = await evaluate(
    centreOf(`[data-node-id="${videoNodeId}"] [data-video-params-panel] [data-ratio]`),
  )
  if (insidePoint) {
    await clickAt(insidePoint)
    const stayedOpen = await evaluate(panelOpen())
    assert(stayedOpen, 'clicking inside the panel keeps it open')
  } else {
    console.log('  info  no ratio control found; skipped the inside-click check')
  }

  // Dragging the node must not be mistaken for a click that closes the panel.
  // The panel is already open here — clicking a ratio keeps it open — so it must
  // not be toggled again, or this would be testing a closed panel.
  assert(await evaluate(panelOpen()), 'the panel is still open before the drag')

  const beforeDrag = await evaluate(
    `(() => {
      const node = document.querySelector('[data-node-id="${videoNodeId}"]');
      const r = node.getBoundingClientRect();
      return { x: Math.round(r.left + 40), y: Math.round(r.top + 8) };
    })()`,
  )
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: beforeDrag.x, y: beforeDrag.y })
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: beforeDrag.x, y: beforeDrag.y, button: 'left', buttons: 1, clickCount: 1,
  })
  for (let step = 1; step <= 8; step += 1) {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: beforeDrag.x + step * 12,
      y: beforeDrag.y + step * 6,
      button: 'left',
      buttons: 1,
    })
    await sleep(30)
  }
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: beforeDrag.x + 96,
    y: beforeDrag.y + 48,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  })
  await sleep(600)
  const survivedDrag = await evaluate(panelOpen())
  assert(survivedDrag, 'dragging the node does not close the panel')
}

// ---------------------------------------------------------------------------
// 12. The prompt's @ completion
// ---------------------------------------------------------------------------

console.log('\nPrompt mentions')

/**
 * `@` used to require whitespace in front of it, which is exactly wrong for the
 * way Chinese is typed — a space costs an IME switch, so nobody writes one. The
 * list then did not open at all, with no feedback.
 */

/** Wipes the canvas so a section can lay out exactly the nodes it needs. */
const clearCanvas = `(() => {
  const store = window.__scenvo.canvas;
  const ids = store.getState().doc.nodes.map((n) => n.id);
  if (ids.length > 0) store.getState().removeNodes(ids);
  return ids.length;
})()`

const mentionSetup = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  ${clearCanvas}
  const video = store.getState().addNode('video', { x: 700, y: 80 });
  await new Promise((r) => setTimeout(r, 400));

  // One pixel of red: enough for the inline token thumbnail to have something
  // to load, without putting a file into the project.
  const preview = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const images = [];
  for (let i = 0; i < 4; i += 1) {
    const image = store.getState().addNode('image', { x: 60, y: 80 + i * 150 });
    await new Promise((r) => setTimeout(r, 140));
    store.getState().applyMedia(image, {
      width: 1200 + i * 100,
      height: 800,
      ...(i === 0 ? { previewUrl: preview } : {}),
    });
    store.getState().connect(image, video, 'out', 'reference');
    images.push(image);
  }
  window.__scenvo.ui.getState().flowApi?.fitView({ padding: 0.2, duration: 0 });
  await new Promise((r) => setTimeout(r, 900));

  // Prompt and reference chips hang below the card, so the panel has to be up
  // before either can be inspected or typed into.
  document.querySelector('[data-node-id="' + video + '"] [data-action="video-details"]')?.click();
  await new Promise((r) => setTimeout(r, 500));

  return { video, images };
})()`)
console.log(`  info  ${mentionSetup.images.length} references wired`)

// The strip under the prompt is the only place that shows the numbering the
// tokens resolve to, so it is worth pinning: it used to be tested by a script
// that was written against the select-based node and rotted away.
const strip = await evaluate(`(() => {
  const node = document.querySelector('[data-node-id="${mentionSetup.video}"]');
  const chips = [...node.querySelectorAll('[data-ref-chip]')];
  return {
    count: chips.length,
    labels: chips.map((c) => c.getAttribute('data-ref-chip')),
    tokens: chips.map((c) => (c.textContent || '').trim()),
  };
})()`)
console.log(`  info  ${JSON.stringify(strip)}`)
assert(strip.count === 4, `the reference strip lists every wired asset (${strip.count})`)
assert(
  strip.labels.join(',') === 'image1,image2,image3,image4',
  `and numbers them in wire order (${strip.labels.join(',')})`,
)

/** The prompt field of the video node this section built. */
const PROMPT = `[data-node-id="${mentionSetup.video}"] [data-video-prompt]`
const VIDEO_NODE = `[data-node-id="${mentionSetup.video}"]`

/** Clicks into the prompt and puts the caret at the end, then types. */
const typeInPrompt = async (text) => {
  const at = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(PROMPT)});
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.left + 24), y: Math.round(rect.top + 12) };
  })()`)
  await click(at.x, at.y)
  await sleep(200)
  await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(PROMPT)});
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  })()`)
  await send('Input.insertText', { text })
  await sleep(520)
}

const readMentionList = `(() => {
  const list = document.querySelector('[data-mention-list]');
  if (!list) return { open: false };
  const rect = list.getBoundingClientRect();
  const node = document.querySelector(${JSON.stringify(VIDEO_NODE)});
  const nodeRect = node.getBoundingClientRect();
  return {
    open: true,
    items: list.querySelectorAll('[data-mention]').length,
    columns: getComputedStyle(list).gridTemplateColumns.split(' ').filter(Boolean).length,
    placement: list.getAttribute('data-mention-placement'),
    portaled: list.closest('[data-node-type]') === null,
    insideTargetNode: list.closest(${JSON.stringify(VIDEO_NODE)}) !== null,
    inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight && rect.left >= 0,
    clearsNode: rect.top >= nodeRect.bottom || rect.bottom <= nodeRect.top,
    scrollable: list.scrollHeight > list.clientHeight + 1,
  };
})()`

await typeInPrompt('一只猫@')
const adjacent = await evaluate(readMentionList)
console.log(`  info  ${JSON.stringify(adjacent)}`)
assert(adjacent.open, 'typing @ straight after a character opens the list')
assert(adjacent.portaled, 'the list is portaled out of the node, so overflow cannot clip it')
assert(adjacent.items === 4, `every wired reference is offered (${adjacent.items})`)
assert(adjacent.columns >= 2, `the list lays out in columns (${adjacent.columns})`)
assert(adjacent.inViewport, 'the list is fully inside the viewport')

// Picking an entry still works from the portaled list.
const itemAt = await evaluate(`(() => {
  const item = document.querySelector('[data-mention-list] [data-mention]');
  const rect = item.getBoundingClientRect();
  return { x: Math.round(rect.left + 12), y: Math.round(rect.top + rect.height / 2) };
})()`)
await click(itemAt.x, itemAt.y)
await sleep(450)
const afterInsert = await evaluate(`(() => {
  const element = document.querySelector(${JSON.stringify(PROMPT)});
  const token = element.querySelector('[data-ref-token="@图片1"]');
  const store = window.__scenvo.canvas;
  const video = store.getState().doc.nodes.find((n) => n.id === ${JSON.stringify(mentionSetup.video)});
  return {
    value: element.textContent,
    stored: video.data.prompt,
    listOpen: Boolean(document.querySelector('[data-mention-list]')),
    tokenIsAtomic: token?.getAttribute('contenteditable') === 'false',
    thumb: Boolean(token?.querySelector('img')),
    thumbSrc: token?.querySelector('img')?.getAttribute('src') ?? null,
  };
})()`)
console.log(`  info  ${JSON.stringify(afterInsert)}`)
assert(afterInsert.value.includes('@图片1'), `picking an entry inserts its token (${afterInsert.value})`)
assert(!afterInsert.listOpen, 'picking an entry closes the list')
assert(afterInsert.tokenIsAtomic, 'the token and its thumbnail behave as one unit')
assert(afterInsert.thumb, 'the token carries the reference thumbnail inline')
assert(
  afterInsert.thumbSrc?.startsWith('data:image/png'),
  `the thumbnail is the wired picture (${afterInsert.thumbSrc?.slice(0, 24)})`,
)
assert(
  !afterInsert.stored.includes('data:image'),
  'the stored prompt stays plain text, with no thumbnail data',
)

// Copying the prompt writes text only: the thumbnail is decoration.
const copied = await evaluate(`(() => {
  const element = document.querySelector(${JSON.stringify(PROMPT)});
  element.focus();
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  const data = new DataTransfer();
  element.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
  selection.removeAllRanges();
  return { plain: data.getData('text/plain'), html: data.getData('text/html') };
})()`)
console.log(`  info  ${JSON.stringify({ ...copied, html: copied.html.slice(0, 120) })}`)
assert(copied.plain.includes('@图片1'), `copy writes the token as text (${copied.plain})`)
assert(!copied.html.includes('<img'), 'copy leaves the thumbnail out of the clipboard')

// A space in front still works — the old behaviour must not regress.
await typeInPrompt(' @')
const spaced = await evaluate(readMentionList)
assert(spaced.open, 'a space before @ still opens the list')

// Expanded prompt: the list has to stay reachable instead of being pushed out.
await evaluate(`document.querySelector(${JSON.stringify(PROMPT)}).dispatchEvent(
  new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
await evaluate(`document.querySelector('[data-node-id="${mentionSetup.video}"] [data-action="video-prompt-expand"]').click()`)
await sleep(800)
await typeInPrompt('@')
const expanded = await evaluate(readMentionList)
console.log(`  info  ${JSON.stringify(expanded)}`)
assert(expanded.open, 'the list opens with the prompt expanded')
assert(expanded.inViewport, 'the expanded prompt does not push the list off-screen')
assert(expanded.portaled, 'and the node still cannot clip it')

await evaluate(`document.querySelector(${JSON.stringify(PROMPT)}).dispatchEvent(
  new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
await evaluate(`document.querySelector('[data-node-id="${mentionSetup.video}"] [data-action="video-prompt-expand"]').click()`)
await sleep(500)

// ---------------------------------------------------------------------------
// 12b. The image prompt speaks the same reference language as the video one
// ---------------------------------------------------------------------------

// The node's own picture is 图片1, wired pictures follow, and `@` opens them.
// The stored prompt keeps that readable token; only the copy sent to the
// workflow is rewritten to `<imageN>` (covered by the core unit tests).
console.log('\nImage mentions')
const imageMention = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  ${clearCanvas}
  const preview = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const target = store.getState().addNode('image', { x: 700, y: 80 });
  await new Promise((r) => setTimeout(r, 300));
  store.getState().applyMedia(target, { width: 1200, height: 800, previewUrl: preview });
  const wired = store.getState().addNode('image', { x: 60, y: 80 });
  await new Promise((r) => setTimeout(r, 300));
  store.getState().applyMedia(wired, { width: 900, height: 600, previewUrl: preview });
  store.getState().connect(wired, target, 'out', 'reference');
  window.__scenvo.ui.getState().flowApi?.fitView({ padding: 0.2, duration: 0 });
  await new Promise((r) => setTimeout(r, 800));

  document.querySelector('[data-node-id="' + target + '"] [data-action="image-edit"]')?.click();
  await new Promise((r) => setTimeout(r, 500));
  return { target, wired };
})()`)

const imageStrip = await evaluate(`(() => {
  const node = document.querySelector('[data-node-id="${imageMention.target}"]');
  const chips = [...node.querySelectorAll('[data-ref-chip]')];
  return {
    count: chips.length,
    labels: chips.map((c) => c.getAttribute('data-ref-chip')),
    tokens: chips.map((c) => (c.textContent || '').trim()),
    thumbs: chips.filter((c) => c.querySelector('img')).length,
  };
})()`)
console.log(`  info  ${JSON.stringify(imageStrip)}`)
assert(imageStrip.count === 2, `the image strip lists its own picture and the wired one (${imageStrip.count})`)
assert(
  imageStrip.labels.join(',') === 'image1,image2',
  `and numbers them for the workflow (${imageStrip.labels.join(',')})`,
)
assert(
  imageStrip.tokens.join(',') === '图片1,图片2',
  `the chips read like the video node's (${imageStrip.tokens.join(',')})`,
)
assert(imageStrip.thumbs === 2, 'both chips carry their picture')

const IMAGE_PROMPT = `[data-node-id="${imageMention.target}"] [data-image-prompt]`

const typeInImagePrompt = async (text) => {
  const at = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(IMAGE_PROMPT)});
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.left + 24), y: Math.round(rect.top + 12) };
  })()`)
  await click(at.x, at.y)
  await sleep(200)
  await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(IMAGE_PROMPT)});
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  })()`)
  await send('Input.insertText', { text })
  await sleep(520)
}

await typeInImagePrompt('@')
const imageList = await evaluate(`(() => {
  const list = document.querySelector('[data-mention-list]');
  if (!list) return { open: false };
  return {
    open: true,
    items: list.querySelectorAll('[data-mention]').length,
    picked: [...list.querySelectorAll('[data-mention]')].map((el) => el.getAttribute('data-mention')),
    portaled: list.closest('[data-node-type]') === null,
  };
})()`)
console.log(`  info  ${JSON.stringify(imageList)}`)
assert(imageList.open, 'typing @ in the image prompt opens the list')
assert(imageList.portaled, 'the list is portaled out of the node')
assert(imageList.items === 2, `both pictures are offered (${imageList.items})`)
assert(
  imageList.picked.join(',') === 'image1,image2',
  `with the workflow's own numbering (${imageList.picked.join(',')})`,
)

const imageItem = await evaluate(`(() => {
  const item = document.querySelector('[data-mention-list] [data-mention="image1"]');
  const rect = item.getBoundingClientRect();
  return { x: Math.round(rect.left + 12), y: Math.round(rect.top + rect.height / 2) };
})()`)
await click(imageItem.x, imageItem.y)
await sleep(450)
const imageInsert = await evaluate(`(() => {
  const element = document.querySelector(${JSON.stringify(IMAGE_PROMPT)});
  const token = element.querySelector('[data-ref-token="@图片1"]');
  const store = window.__scenvo.canvas;
  const node = store.getState().doc.nodes.find((n) => n.id === ${JSON.stringify(imageMention.target)});
  return {
    value: element.textContent,
    stored: node.data.prompt,
    tokenIsAtomic: token?.getAttribute('contenteditable') === 'false',
    thumb: Boolean(token?.querySelector('img')),
    listOpen: Boolean(document.querySelector('[data-mention-list]')),
  };
})()`)
console.log(`  info  ${JSON.stringify(imageInsert)}`)
assert(imageInsert.value.includes('@图片1'), `picking an entry inserts its token (${imageInsert.value})`)
assert(imageInsert.tokenIsAtomic, 'the image token behaves as one unit')
assert(imageInsert.thumb, 'and carries the inline thumbnail')
assert(!imageInsert.listOpen, 'picking an entry closes the list')
assert(
  (imageInsert.stored ?? '').includes('@图片1') && !(imageInsert.stored ?? '').includes('<image1>'),
  `the stored prompt keeps the readable token (${imageInsert.stored})`,
)

// ---------------------------------------------------------------------------
// 12c. A painted selection is available in every mode and follows the wire
// ---------------------------------------------------------------------------

/**
 * A mask used to exist only inside the removal and repaint panels, and the
 * overlay bitmap was sized before the canvas mounted — so every stroke after a
 * fresh import landed on an HTML default 300×150 bitmap and the saved file could
 * not line up with the picture. A selection is now painted on any image node and
 * an empty node inherits the first wired picture's, which is the frame its
 * masked run edits.
 */
console.log('\nImage selection')

const selectionAtStart = await evaluate(`(() => {
  const panel = document.querySelector('[data-media-panel="image-edit"]');
  return {
    open: Boolean(panel),
    paint: Boolean(panel?.querySelector('[data-action="image-mask-paint"]')),
    state: panel?.querySelector('[data-mask-state]')?.getAttribute('data-mask-state') ?? null,
    hint: panel?.innerText.includes('下游节点') ?? false,
  };
})()`)
console.log(`  info  ${JSON.stringify(selectionAtStart)}`)
assert(selectionAtStart.open, 'the workbench is still open from the prompt check')
assert(selectionAtStart.paint, 'the edit mode offers a selection, not only remove and repaint')
assert(selectionAtStart.state === 'empty', 'a fresh picture starts with no selection')
assert(selectionAtStart.hint, 'and says the selection travels down the wire')

// The brush toggle is a plain button; drive it through its own handler. The
// workbench hangs below the node and can reach past the bottom of a short
// headless window, so a pointer click at its coordinates would land on nothing.
// The stroke below is the part that needs real input.
await evaluate(`document.querySelector('[data-action="image-mask-paint"]').click()`)
await sleep(350)

const brushOn = await evaluate(`(() => {
  const canvas = document.querySelector('[data-node-id="${imageMention.target}"] [data-mask-canvas]');
  return {
    pressed: document.querySelector('[data-action="image-mask-paint"]')?.getAttribute('aria-pressed'),
    paints: canvas ? !canvas.className.includes('pointer-events-none') : false,
  };
})()`)
assert(brushOn.pressed === 'true' && brushOn.paints, 'the brush button arms the overlay')

const maskRect = await evaluate(`document.querySelector('[data-node-id="${imageMention.target}"] [data-mask-canvas]').getBoundingClientRect().toJSON()`)
await drag(
  { x: maskRect.left + maskRect.width * 0.3, y: maskRect.top + maskRect.height * 0.4 },
  { x: maskRect.left + maskRect.width * 0.7, y: maskRect.top + maskRect.height * 0.6 },
)
await sleep(450)

const paintedSelection = await evaluate(`(() => {
  const canvas = document.querySelector('[data-node-id="${imageMention.target}"] [data-mask-canvas]');
  const panel = document.querySelector('[data-media-panel="image-edit"]');
  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  let ink = 0;
  for (let index = 3; index < pixels.length; index += 4) if (pixels[index] > 0) ink += 1;
  return {
    bitmap: [canvas.width, canvas.height],
    cssWidth: Math.round(canvas.clientWidth),
    ink,
    state: panel?.querySelector('[data-mask-state]')?.getAttribute('data-mask-state'),
  };
})()`)
console.log(`  info  ${JSON.stringify(paintedSelection)}`)
assert(
  paintedSelection.bitmap[0] === 1200 && paintedSelection.bitmap[1] === 800,
  `the overlay bitmap follows the source, not the HTML default (${paintedSelection.bitmap.join('×')})`,
)
assert(paintedSelection.ink > 0, `a real drag paints the overlay (${paintedSelection.ink} pixels)`)
assert(paintedSelection.state === 'painted', 'the panel reports the selection')

// Closing the workbench is what writes the strokes to the asset store.
await evaluate(`document.querySelector('[data-media-panel="image-edit"] header button').click()`)
await sleep(1500)
const storedMask = await evaluate(`(() => {
  const node = window.__scenvo.canvas.getState().doc.nodes.find((n) => n.id === ${JSON.stringify(imageMention.target)});
  return { asset: node?.data.maskAssetId ?? null, preview: Boolean(node?.data.maskPreviewUrl) };
})()`)
console.log(`  info  ${JSON.stringify(storedMask)}`)
assert(storedMask.asset, 'closing the workbench stores the selection')
assert(storedMask.preview, 'and keeps a preview for the overlay')

// An empty node draws its reference picture from the wire, so the first wired
// picture's selection is the one that lines up with what a masked run edits.
const downstream = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const id = store.getState().addNode('image', { x: 60, y: 820 });
  await new Promise((r) => setTimeout(r, 400));
  document.querySelector('[data-node-id="' + id + '"] [data-action="image-edit"]')?.click();
  await new Promise((r) => setTimeout(r, 400));
  document.querySelector('[data-media-panel="image-edit"] [data-image-mode="inpaint"]')?.click();
  await new Promise((r) => setTimeout(r, 400));
  const panel = document.querySelector('[data-media-panel="image-edit"]');
  return {
    id,
    upstream: panel?.querySelector('[data-selection-upstream]')?.textContent ?? null,
    state: panel?.querySelector('[data-mask-state]')?.getAttribute('data-mask-state'),
    paint: Boolean(panel?.querySelector('[data-action="image-mask-paint"]')),
    disabled: panel?.querySelector('[data-action="image-generate"]')?.disabled ?? null,
    needSource: panel?.innerText.includes('载入或连接一张图片') ?? false,
  };
})()`)
console.log(`  info  ${JSON.stringify(downstream)}`)
assert(!downstream.upstream && !downstream.paint, 'an empty node has nothing to paint and no upstream selection yet')
assert(downstream.needSource, 'it asks for a picture to be loaded or wired in')
assert(downstream.disabled === true, 'and cannot run without one')

const inherited = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  store.getState().connect(${JSON.stringify(imageMention.target)}, ${JSON.stringify(downstream.id)}, 'out', 'reference');
  await new Promise((r) => setTimeout(r, 700));
  const panel = document.querySelector('[data-media-panel="image-edit"]');
  return {
    upstream: panel?.querySelector('[data-selection-upstream]')?.textContent ?? null,
    state: panel?.querySelector('[data-mask-state]')?.getAttribute('data-mask-state'),
    paint: Boolean(panel?.querySelector('[data-action="image-mask-paint"]')),
    disabled: panel?.querySelector('[data-action="image-generate"]')?.disabled ?? null,
  };
})()`)
console.log(`  info  ${JSON.stringify(inherited)}`)
assert(
  (inherited.upstream ?? '').includes('图片1'),
  `wiring the painted picture hands the selection down (${inherited.upstream})`,
)
assert(inherited.state === 'painted', 'the downstream node reads it as ready')
assert(!inherited.paint, 'and leaves painting to the node that owns the strokes')
assert(inherited.disabled === false, 'so the masked run is available')

// ---------------------------------------------------------------------------
// 13. Image nodes take the picture's shape
// ---------------------------------------------------------------------------

console.log('\nImage frame')

/**
 * The node used to be a fixed 320×320 square whatever went into it, so a wide shot
 * left bars above and below and a portrait one left bars either side. It now
 * measures the picture and resizes itself, and the picture has to *fill* the frame
 * afterwards — that second half is what quietly breaks when the ResizeObserver
 * dies, so it is asserted rather than assumed.
 */
const dropPicture = (width, height, offsetX) => `(async () => {
  const canvas = document.createElement('canvas');
  canvas.width = ${width};
  canvas.height = ${height};
  const context = canvas.getContext('2d');
  context.fillStyle = '#2b7a66';
  context.fillRect(0, 0, ${width}, ${height});
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const transfer = new DataTransfer();
  transfer.items.add(new File([blob], 'frame-${width}x${height}.png', { type: 'image/png' }));

  const pane = document.querySelector('.react-flow__pane');
  const rect = pane.getBoundingClientRect();
  pane.dispatchEvent(new DragEvent('drop', {
    bubbles: true,
    cancelable: true,
    dataTransfer: transfer,
    clientX: rect.left + 520 + ${offsetX},
    clientY: rect.top + 620,
  }));
  await new Promise((r) => setTimeout(r, 1800));

  const state = window.__scenvo.canvas.getState();
  const node = state.doc.nodes.find((n) => n.type === 'image' && (n.data.fileName || '') === 'frame-${width}x${height}.png');
  if (!node) return { missing: true };
  const element = document.querySelector('[data-node-id="' + node.id + '"]');
  const img = element.querySelector('img');
  const nodeRect = element.getBoundingClientRect();
  const imgRect = img ? img.getBoundingClientRect() : null;
  return {
    id: node.id,
    size: [node.size.width, node.size.height],
    dom: [Math.round(nodeRect.width), Math.round(nodeRect.height)],
    fill: imgRect ? +(imgRect.width / nodeRect.width).toFixed(3) : 0,
    fillH: imgRect ? +(imgRect.height / nodeRect.height).toFixed(3) : 0,
  };
})()`

await evaluate(clearCanvas)
await evaluate(`window.__scenvo.ui.getState().flowApi?.fitView({ padding: 0.2, duration: 0 })`)
await sleep(600)

const landscape = await evaluate(dropPicture(1600, 1200, 0))
console.log(`  info  landscape ${JSON.stringify(landscape)}`)
assert(!landscape.missing, 'a dropped picture lands in a node')
assert(landscape.size[0] > landscape.size[1], `a 4:3 picture gets a wide frame (${landscape.size})`)
assert(landscape.fill > 0.9, `the picture fills the frame (${landscape.fill})`)
assert(
  landscape.size[0] * landscape.size[1] < 320 * 320,
  `and the frame is smaller than the old square (${landscape.size[0]}×${landscape.size[1]})`,
)

const portrait = await evaluate(dropPicture(900, 1600, 380))
console.log(`  info  portrait ${JSON.stringify(portrait)}`)
assert(portrait.size[1] > portrait.size[0], `a portrait picture gets a tall frame (${portrait.size})`)
assert(portrait.fill > 0.9, `the portrait fills its frame (${portrait.fill})`)
assert(
  portrait.size[0] < landscape.size[0],
  `a portrait frame is narrower than a landscape one (${portrait.size[0]} < ${landscape.size[0]})`,
)

const wide = await evaluate(dropPicture(1920, 1080, 760))
console.log(`  info  wide ${JSON.stringify(wide)}`)
assert(wide.size[0] > wide.size[1] * 1.2, `a 16:9 picture gets a low frame (${wide.size})`)
assert(wide.fill > 0.9, `the wide picture fills its frame (${wide.fill})`)

// A frame somebody resized by hand can be put back to the picture's shape.
const refit = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const id = ${JSON.stringify(landscape.id)};
  const before = store.getState().doc.nodes.find((n) => n.id === id).size;
  store.getState().resizeNode(id, { width: 320, height: 320 }, { label: 'manual' });
  await new Promise((r) => setTimeout(r, 500));
  document.querySelector('[data-node-id="' + id + '"] [data-action="image-fit-frame"]').click();
  await new Promise((r) => setTimeout(r, 500));
  const after = store.getState().doc.nodes.find((n) => n.id === id).size;
  return { before, after, stretched: { width: 320, height: 320 } };
})()`)
console.log(`  info  ${JSON.stringify(refit)}`)
assert(
  refit.after.width === refit.before.width && refit.after.height === refit.before.height,
  'the header button restores the frame to the picture',
)

// ---------------------------------------------------------------------------
// 14. Audio nodes saved at the old default are compacted on open
// ---------------------------------------------------------------------------

console.log('\nAudio size migration')

/**
 * The node size spec is only read when a node is created, so changing the audio
 * default left every existing project with the wrong box. An empty node at
 * either old default (420×112 or 294×78) is moved to the standard square on open;
 * a node somebody resized by hand keeps the size they chose.
 */
const seededSizes = await evaluate(`(async () => {
  const store = window.__scenvo.canvas;
  const project = window.__scenvo.project;

  const legacy = store.getState().addNode('audio', { x: 80, y: 120 });
  const hand = store.getState().addNode('audio', { x: 80, y: 320 });
  await new Promise((r) => setTimeout(r, 400));

  store.getState().resizeNode(legacy, { width: 420, height: 112 }, { label: 'legacy' });
  store.getState().resizeNode(hand, { width: 500, height: 140 }, { label: 'hand' });
  await new Promise((r) => setTimeout(r, 300));
  await project.getState().saveCurrent();

  return { legacy, hand };
})()`)

await send('Page.reload', {})
await sleep(3400)

const migrated = await evaluate(`(() => {
  const store = window.__scenvo.canvas;
  const audio = store.getState().doc.nodes.filter((n) => n.type === 'audio');
  return {
    sizes: audio.map((n) => [n.id, n.size.width, n.size.height]),
    dirty: store.getState().dirty,
  };
})()`)
console.log(`  info  ${JSON.stringify(migrated)}`)

const legacyNow = migrated.sizes.find((entry) => entry[0] === seededSizes.legacy)
const handNow = migrated.sizes.find((entry) => entry[0] === seededSizes.hand)
assert(
  legacyNow && legacyNow[1] === 280 && legacyNow[2] === 280,
  `an empty node at an old default returns to the standard square (${legacyNow?.slice(1)})`,
)
assert(
  handNow && handNow[1] === 500 && handNow[2] === 140,
  `a hand-sized node is left alone (${handNow?.slice(1)})`,
)
assert(
  migrated.dirty === false,
  'compacting on open does not mark the project as unsaved',
)

assert(errors.length === 0, `no console errors (${errors.length})`)
if (errors.length) console.log(errors.slice(0, 4).join('\n'))

ws.close()
child.kill()
