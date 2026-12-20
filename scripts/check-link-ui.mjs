/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Link UI check.
 *
 * Guards the three things about wiring that are easy to break and impossible to
 * see in a unit test:
 *
 *   1. the canvas menu offers exactly five bare nouns — 文本/图片/视频/音频/上传;
 *   2. a port reacts to the pointer (grows, pings) and a wire carries a moving
 *      light rather than a static stroke;
 *   3. dragging a wire onto empty canvas opens a create palette filtered by what
 *      the source can actually feed, and the chosen node arrives already wired.
 *
 * Usage:
 *   node node_modules/vite/bin/vite.js --port 5600 --host   # one terminal
 *   node scripts/check-link-ui.mjs                          # another
 */

import { spawn } from 'node:child_process'
import { spawn as spawnChild } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CDP_PORT = Number(process.env.CDP_PORT ?? 9613)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const profile = mkdtempSync(join(tmpdir(), 'scenvo-link-'))

const BROWSERS = [
  process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].filter(Boolean)

const { existsSync } = await import('node:fs')
const executable = BROWSERS.find((path) => existsSync(path))
if (!executable) throw new Error('No Chromium-based browser found. Set CHROME_PATH.')

const child = spawn(
  executable,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--window-size=1680,1050',
    'about:blank',
  ],
  { stdio: 'ignore' },
)

for (let i = 0; i < 60; i++) {
  try {
    const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)
    if (response.ok) break
  } catch {
    // not up yet
  }
  await sleep(250)
}

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
const ws = new WebSocket(targets.find((x) => x.type === 'page').webSocketDebuggerUrl)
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
      'EXC ' + (message.params.exceptionDetails.exception?.description ?? '').slice(0, 200),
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
        reject(new Error('timeout ' + method))
      }
    }, 20000)
  })
}

const ev = async (expression) => {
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

const drag = async (from, to, steps = 12) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: from.x,
    y: from.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  })
  await sleep(120)
  for (let step = 1; step <= steps; step += 1) {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(from.x + ((to.x - from.x) * step) / steps),
      y: Math.round(from.y + ((to.y - from.y) * step) / steps),
      button: 'left',
      buttons: 1,
    })
    await sleep(35)
  }
  await sleep(150)
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: to.x,
    y: to.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  })
  await sleep(450)
}

// --- boot ------------------------------------------------------------------

await send('Page.enable')
await send('Runtime.enable')
await send('Page.navigate', { url: process.argv[2] ?? 'http://127.0.0.1:5600/' })
await sleep(2600)
await ev(`indexedDB.deleteDatabase('scenvo'); localStorage.clear();`)
await send('Page.reload', {})
await sleep(2600)

const mounted = await ev(`Boolean(document.querySelector('.react-flow'))`)
assert(mounted, 'canvas mounted')

// --- 1. canvas menu --------------------------------------------------------

console.log('\nCanvas menu')
await click(760, 520, 'right')
await sleep(350)

let menuLabels = await ev(`(() => {
  const menu = document.querySelector('[role="menu"]');
  if (!menu) return null;
  return [...menu.querySelectorAll('[role="menuitem"]')].map((b) =>
    (b.textContent || '').trim(),
  );
})()`)

if (!menuLabels) {
  // CDP right-click can be swallowed by the headless compositor; the event is
  // the same one the browser would send.
  await ev(`(() => {
    const pane = document.querySelector('.react-flow__pane');
    pane.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: 760, clientY: 520, button: 2,
    }));
    return true;
  })()`)
  await sleep(300)
  menuLabels = await ev(`(() => {
    const menu = document.querySelector('[role="menu"]');
    if (!menu) return null;
    return [...menu.querySelectorAll('[role="menuitem"]')].map((b) => (b.textContent || '').trim());
  })()`)
}

assert(Boolean(menuLabels), 'right click opens the canvas menu')
console.log(`  info  items: ${JSON.stringify(menuLabels)}`)

const expected = ['文本', '图片', '视频', '音频', '上传']
assert(
  menuLabels && expected.every((label, index) => menuLabels[index]?.startsWith(label)),
  'the first five items are 文本/图片/视频/音频/上传',
)
assert(
  Boolean(menuLabels) && menuLabels.length === 9,
  'no extra create entries (5 + copy + paste + select all + fit)',
)

await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
await sleep(200)

// --- create an image node --------------------------------------------------

console.log('\nPorts')
await ev(
  `(() => { const b = document.querySelector('[aria-label="图片"]'); b.click(); return true })()`,
)
await sleep(600)

const port = await ev(`(() => {
  const h = document.querySelector('.react-flow__handle.source');
  if (!h) return null;
  const r = h.getBoundingClientRect();
  return {
    x: Math.round(r.left + r.width / 2),
    y: Math.round(r.top + r.height / 2),
    w: Math.round(r.width),
    nodeId: h.closest('.react-flow__node')?.getAttribute('data-id'),
  };
})()`)
assert(Boolean(port), 'image node exposes an output port')
console.log(`  info  bead ${port.w}px`)

// The bead must still be the thing under the cursor: the halo and grab ring are
// pseudo-elements, and a stray overlay would make the port unreachable again.
const reachable = await ev(`(() => {
  const h = document.querySelector('.react-flow__handle.source');
  const r = h.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return hit === h || h.contains(hit);
})()`)
assert(reachable, 'the bead is the top element at its own centre')

// Hover: the bead grows and its halo starts pinging.
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: port.x, y: port.y })
await sleep(320)

const hover = await ev(`(() => {
  const h = document.querySelector('.react-flow__handle.source');
  const bead = getComputedStyle(h);
  const halo = getComputedStyle(h, '::before');
  return {
    transform: bead.transform,
    cursor: bead.cursor,
    haloAnimation: halo.animationName,
    haloDuration: halo.animationDuration,
    haloInset: halo.inset,
  };
})()`)
console.log(`  info  hover transform ${hover.transform} · halo ${hover.haloAnimation}`)
assert(hover.transform !== 'none', 'hovering scales the bead')
assert(hover.haloAnimation === 'scenvo-port-ping', 'hovering starts the halo ping')

// The ping fades out over each cycle, so a single sample can land in the gap.
// Sampling the peak is the honest way to ask "is the halo ever visible".
const haloPeak = await ev(`(async () => {
  const h = document.querySelector('.react-flow__handle.source');
  let peak = 0;
  for (let i = 0; i < 16; i += 1) {
    peak = Math.max(peak, Number(getComputedStyle(h, '::before').opacity));
    await new Promise((r) => setTimeout(r, 70));
  }
  return peak;
})()`)
console.log(`  info  halo peak opacity ${haloPeak}`)
assert(haloPeak > 0.2, 'the halo pings visibly while hovered')

// --- 3. wire dropped on empty canvas --------------------------------------

console.log('\nDrop-to-create')
await drag({ x: port.x, y: port.y }, { x: 1420, y: 820 })

const quickAdd = await ev(`(() => {
  const menu = document.querySelector('[role="menu"]');
  if (!menu) return null;
  return {
    title: (menu.querySelector('div')?.textContent || '').trim(),
    items: [...menu.querySelectorAll('[role="menuitem"]')].map((b) =>
      (b.textContent || '').trim(),
    ),
  };
})()`)
assert(Boolean(quickAdd), 'dropping a wire on empty canvas opens the create palette')
console.log(`  info  palette: ${JSON.stringify(quickAdd)}`)

assert(
  Boolean(quickAdd) && quickAdd.items.some((label) => label.startsWith('视频')),
  'an image output offers a video node',
)
assert(
  Boolean(quickAdd) && quickAdd.items.some((label) => label.startsWith('图片')),
  'an image output offers another image node',
)
assert(
  Boolean(quickAdd) && !quickAdd.items.some((label) => label.startsWith('上传')),
  'the palette only lists node types, not upload',
)

const beforeNodes = await ev(`document.querySelectorAll('.react-flow__node').length`)
const beforeEdges = await ev(`document.querySelectorAll('.react-flow__edge').length`)

await ev(`(() => {
  const menu = document.querySelector('[role="menu"]');
  const button = [...menu.querySelectorAll('[role="menuitem"]')]
    .find((b) => (b.textContent || '').trim().startsWith('视频'));
  button.click();
  return true;
})()`)
await sleep(700)

const afterNodes = await ev(`document.querySelectorAll('.react-flow__node').length`)
const afterEdges = await ev(`document.querySelectorAll('.react-flow__edge').length`)
assert(afterNodes === beforeNodes + 1, `picking 视频 adds a node (${beforeNodes} -> ${afterNodes})`)
assert(afterEdges === beforeEdges + 1, `the new node arrives wired (${beforeEdges} -> ${afterEdges})`)

// --- 2. the wire carries a moving light ------------------------------------

console.log('\nFlow light')
const flow = await ev(`(() => {
  const paths = [...document.querySelectorAll('.react-flow__edge path')];
  const animated = paths.filter((p) => getComputedStyle(p).animationName === 'scenvo-edge-flow');
  if (animated.length === 0) return { animated: 0 };
  const styles = animated.map((p) => getComputedStyle(p));
  return {
    animated: animated.length,
    total: paths.length,
    dash: styles[0].strokeDasharray,
    duration: styles[0].animationDuration,
    peakOpacity: Math.max(...styles.map((s) => Number(s.opacity))),
    widths: styles.map((s) => s.strokeWidth),
  };
})()`)
console.log(`  info  ${JSON.stringify(flow)}`)
assert(flow.animated >= 2, 'each wire renders a bloom and a streak')

// "18px, 222px" is how the browser reports the pair; the numbers are what the
// keyframe offset has to match for a seamless loop.
const dash = (flow.dash ?? '').split(',').map((part) => Number.parseFloat(part))
assert(dash[0] === 18 && dash[0] + dash[1] === 240, `the streak dash matches the keyframe period (${flow.dash})`)
assert(flow.peakOpacity > 0.5, 'the streak is visible at rest')

// The streak must actually move, not sit still on a static offset.
const offsetA = await ev(`(() => {
  const path = [...document.querySelectorAll('.react-flow__edge path')]
    .find((p) => getComputedStyle(p).animationName === 'scenvo-edge-flow');
  return path ? getComputedStyle(path).strokeDashoffset : null;
})()`)
await sleep(420)
const offsetB = await ev(`(() => {
  const path = [...document.querySelectorAll('.react-flow__edge path')]
    .find((p) => getComputedStyle(p).animationName === 'scenvo-edge-flow');
  return path ? getComputedStyle(path).strokeDashoffset : null;
})()`)
console.log(`  info  dashoffset ${offsetA} -> ${offsetB}`)
assert(offsetA !== offsetB, 'the light travels along the wire')

assert(errors.length === 0, `no runtime errors (${errors.length})`)
if (errors.length) console.log(errors.slice(0, 4).join('\n'))

ws.close()
child.kill()
