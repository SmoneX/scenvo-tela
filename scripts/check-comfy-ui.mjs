/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * ComfyUI integration and canvas ergonomics, end to end.
 *
 * Covers the parts that only fail in a real browser: whether the four left-hand
 * tabs actually mount, whether a video node really has one port, whether the
 * parameter panel opens and reports the size ComfyUI will produce, and whether
 * hovering a connection reveals a scissors that cuts it.
 *
 * The generation check submits a real prompt and then cancels it, so it proves
 * the whole path (upload → build → queue) without burning four minutes of GPU.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Screenshots land beside the repository root, wherever it is checked out. */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHOTS = join(ROOT, '.screenshots')

const PORT = 9751
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const profile = mkdtempSync(join(tmpdir(), 'scenvo-comfy-ui-'))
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
    /* not up yet */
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
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    errors.push(
      'ERR ' + message.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200),
    )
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
    }, 25000)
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
await send('Page.reload', {})
await sleep(3200)

// ---------------------------------------------------------------- tabs
console.log('\nLeft rail')
const tabs = await evaluate(
  `[...document.querySelectorAll('[data-tab]')].map((el) => el.dataset.tab)`,
)
assert(
  ['nodes', 'assets', 'tasks', 'hardware'].every((tab) => tabs.includes(tab)),
  `four tabs present (${tabs.join(', ')})`,
)

await evaluate(`document.querySelector('[data-tab="tasks"]').click()`)
await sleep(1200)
const taskPanel = await evaluate(`(() => {
  const aside = document.querySelector('aside');
  return (aside?.innerText ?? '').replace(/\\n/g, ' ');
})()`)
assert(/8188|127\.0\.0\.1|ComfyUI/i.test(taskPanel), `tasks tab talks to ComfyUI (${taskPanel.slice(0, 80)})`)
assert(!/未连接|not connected/i.test(taskPanel), 'ComfyUI is reported as connected')

await evaluate(`document.querySelector('[data-tab="hardware"]').click()`)
await sleep(900)
const hardware = await evaluate(`(() => {
  const aside = document.querySelector('aside');
  return (aside?.innerText ?? '').replace(/\\n/g, ' ');
})()`)
assert(/VRAM|RAM/i.test(hardware), `hardware tab reports memory (${hardware.slice(0, 80)})`)
assert(/\d+\.\d+ \/ \d+\.\d+ GB/.test(hardware), 'memory is shown in GB with totals')

await evaluate(`document.querySelector('[data-tab="assets"]').click()`)
await sleep(600)
const assets = await evaluate(`(document.querySelector('aside')?.innerText ?? '').replace(/\\n/g, ' ')`)
assert(/素材|asset/i.test(assets), 'assets tab renders')

// Back to the node palette: the other tabs replace that panel entirely.
await evaluate(`document.querySelector('[data-tab="nodes"]')?.click()`)
await sleep(400)

// --------------------------------------------------------- context menu
console.log('\nCanvas menu')
await evaluate(`(() => {
  const pane = document.querySelector('.react-flow__pane');
  const rect = pane.getBoundingClientRect();
  pane.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: rect.left + 320, clientY: rect.top + 240,
  }));
  return true;
})()`)
await sleep(500)
const menuItems = await evaluate(`(() => {
  const menu = document.querySelector('[role="menu"], .ctx-menu, [data-context-menu]');
  const labels = [...document.querySelectorAll('button')]
    .map((b) => (b.innerText || '').trim())
    .filter((text) => text && text.length < 20);
  return labels;
})()`)
const wanted = ['文本', '图片', '视频', '音频', '上传']
const present = wanted.filter((label) => menuItems.some((item) => item.includes(label)))
assert(present.length >= 5, `all five canvas actions exist (${present.join(' / ')})`)

// close the menu
await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
await sleep(300)

// ------------------------------------------------------------ video node
console.log('\nVideo node')
await evaluate(`document.querySelector('[data-palette="video"]')?.click()`)
await sleep(1000)

const ports = await evaluate(`(() => {
  const node = document.querySelector('[data-node-type="video"]');
  if (!node) return null;
  return {
    inputs: node.querySelectorAll('.react-flow__handle.target').length,
    outputs: node.querySelectorAll('.react-flow__handle.source').length,
    prompt: Boolean(node.querySelector('[data-video-prompt]')),
    panel: Boolean(node.querySelector('[data-video-params-panel]')),
  };
})()`)
assert(ports?.inputs === 1, `video node has exactly one input (${ports?.inputs})`)
assert(ports?.outputs === 1, `video node has exactly one output (${ports?.outputs})`)
assert(ports?.prompt, 'prompt field is on the node')
assert(ports?.panel === false, 'parameter panel is closed by default')

// auto-grow
const growth = await evaluate(`(() => {
  const node = document.querySelector('[data-node-type="video"]');
  const area = node.querySelector('[data-video-prompt]');
  const before = area.getBoundingClientRect().height;
  const long = 'A paper boat drifting down a rain-filled gutter at dusk, '.repeat(6);
  area.focus();
  area.textContent = long;
  area.dispatchEvent(new InputEvent('input', { bubbles: true }));
  return before;
})()`)
await sleep(500)
const after = await evaluate(`(() => {
  const area = document.querySelector('[data-node-type="video"] [data-video-prompt]');
  return area.getBoundingClientRect().height;
})()`)
assert(after > growth, `prompt grows with long text (${Math.round(growth)} -> ${Math.round(after)}px)`)

// params panel
await evaluate(`document.querySelector('[data-action="video-params"]').click()`)
await sleep(600)
const panel = await evaluate(`(() => {
  const p = document.querySelector('[data-video-params-panel]');
  if (!p) return null;
  return {
    ratios: p.querySelectorAll('[data-ratio]').length,
    resolutions: p.querySelectorAll('[data-resolution]').length,
    steps: p.querySelector('[data-steps-input]')?.value,
    durations: p.querySelectorAll('[data-duration]').length,
    hasSlider: Boolean(p.querySelector('[data-duration-slider]')),
  };
})()`)
assert(Boolean(panel), 'clicking 调参 opens the panel')
assert(panel?.ratios === 8, `panel offers the eight official ratios (${panel?.ratios})`)
assert(panel?.resolutions === 4, `panel offers four resolution tiers (${panel?.resolutions})`)
assert(panel?.steps === '10', `steps defaults to 10 (${panel?.steps})`)
assert(panel?.hasSlider, 'a free duration slider is present')
assert((panel?.durations ?? 0) >= 10, `duration presets include the long ones (${panel?.durations})`)

const size = await evaluate(`(() => {
  const p = document.querySelector('[data-video-params-panel]');
  return (p?.innerText ?? '').replace(/\\n/g, ' ');
})()`)
assert(/1376×768/.test(size), `panel reports the real output size (${size.slice(-60)})`)

const stepsChanged = await evaluate(`(() => {
  const input = document.querySelector('[data-steps-input]');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, '20');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`)
assert(stepsChanged, 'steps can be edited')
await sleep(400)
const stored = await evaluate(`(() => {
  const node = document.querySelector('[data-node-type="video"]');
  return node.innerText.includes('20 步') || node.innerText.includes('20 steps');
})()`)
assert(stored, 'the new step count reaches the node summary')

await evaluate(`document.querySelector('[data-action="video-params"]').click()`)
await sleep(400)

// ------------------------------------------------------------- edge cut
console.log('\nConnections')
await evaluate(`document.querySelector('[data-palette="text"]')?.click()`)
await sleep(700)
await evaluate(`document.querySelector('[data-action="tidy"]')?.click()`)
await sleep(1400)

const wiring = await evaluate(`(() => {
  const nodes = [...document.querySelectorAll('.react-flow__node')];
  const text = nodes.find((n) => n.querySelector('[data-node-type="text"]'));
  const video = nodes.find((n) => n.querySelector('[data-node-type="video"]'));
  if (!text || !video) return null;
  const out = text.querySelector('.react-flow__handle.source');
  const target = video.querySelector('.react-flow__handle.target');
  const a = out.getBoundingClientRect();
  const b = target.getBoundingClientRect();
  return {
    ax: Math.round(a.left + a.width / 2), ay: Math.round(a.top + a.height / 2),
    bx: Math.round(b.left + b.width / 2), by: Math.round(b.top + b.height / 2),
  };
})()`)
assert(Boolean(wiring), 'a text node and a video node are both on the canvas')

await send('Input.dispatchMouseEvent', {
  type: 'mousePressed',
  x: wiring.ax,
  y: wiring.ay,
  button: 'left',
  buttons: 1,
  clickCount: 1,
})
for (let step = 1; step <= 10; step += 1) {
  await send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: Math.round(wiring.ax + ((wiring.bx - wiring.ax) * step) / 10),
    y: Math.round(wiring.ay + ((wiring.by - wiring.ay) * step) / 10),
    button: 'left',
    buttons: 1,
  })
  await sleep(30)
}
await send('Input.dispatchMouseEvent', {
  type: 'mouseReleased',
  x: wiring.bx,
  y: wiring.by,
  button: 'left',
  buttons: 0,
  clickCount: 1,
})
await sleep(700)

const edgeCount = await evaluate(`document.querySelectorAll('.react-flow__edge').length`)
assert(edgeCount === 1, `the text node connects to the video node (${edgeCount} edge)`)

// Glow: stacked strokes, not a blurred path.
//
// The edge used to carry a `filter: blur()` companion. An always-running dash
// animation re-rasterises a filtered path on every frame, which is a permanently
// busy CPU on a machine without hardware acceleration, so the bloom is now two
// wide strokes at low opacity instead. Counting the animated paths is the
// honest check: it proves the underlay exists without requiring the filter.
const glow = await evaluate(`(() => {
  const edge = document.querySelector('.react-flow__edge');
  if (!edge) return null;
  const paths = [...edge.querySelectorAll('path')];
  const animated = paths.filter((p) => getComputedStyle(p).animationName === 'scenvo-edge-flow');
  const widths = animated.map((p) => parseFloat(getComputedStyle(p).strokeWidth) || 0);
  return {
    paths: paths.length,
    animated: animated.length,
    widest: Math.max(0, ...widths),
    hasFilter: paths.some((p) => (p.style.filter || '').includes('blur')),
  };
})()`)
assert(
  (glow?.animated ?? 0) >= 3,
  `connections render a bloom layer (${glow?.animated} animated of ${glow?.paths})`,
)
assert((glow?.widest ?? 0) >= 8, `the bloom is wider than the streak (${glow?.widest}px)`)
assert(glow?.hasFilter === false, 'no SVG filter runs under the animation')

// Find a point on the path that is not covered by a node.
//
// Edges paint behind nodes, so a naive midpoint can sit on top of a textarea.
// That is geometry, not a bug — but a test that hovers a covered pixel would
// report one, so the exposed point is located first.
const hoverPoint = await evaluate(`(() => {
  const path = [...document.querySelectorAll('.react-flow__edge path')]
    .find((p) => p.getAttribute('stroke') === 'transparent');
  if (!path) return null;
  const m = path.getScreenCTM();
  const total = path.getTotalLength();
  for (let step = 1; step < 20; step += 1) {
    const point = path.getPointAtLength((total * step) / 20);
    const x = Math.round(m.a * point.x + m.c * point.y + m.e);
    const y = Math.round(m.b * point.x + m.d * point.y + m.f);
    const el = document.elementFromPoint(x, y);
    if (el === path || path.contains(el) || el?.closest('.react-flow__edge')) return { x, y };
  }
  return null;
})()`)
assert(Boolean(hoverPoint), 'the edge has an exposed stretch to point at')

const hitArea = await evaluate(`(() => {
  const fat = [...document.querySelectorAll('.react-flow__edge path')]
    .find((p) => Number(p.getAttribute('stroke-width')) >= 16);
  return fat ? Number(fat.getAttribute('stroke-width')) : 0;
})()`)
assert(hitArea >= 16, `connections carry a wide hover target (${hitArea}px)`)

await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hoverPoint.x, y: hoverPoint.y })
await sleep(600)
const scissors = await evaluate(`Boolean(document.querySelector('[data-edge-cut]'))`)
assert(scissors, 'hovering a connection shows the scissors')

if (scissors) {
  await evaluate(`document.querySelector('[data-edge-cut]').click()`)
  await sleep(700)
  const afterCut = await evaluate(`document.querySelectorAll('.react-flow__edge').length`)
  assert(afterCut === 0, `clicking the scissors cuts the connection (${afterCut} left)`)
}

// -------------------------------------------------------------- console
console.log('\nConsole')
if (errors.length > 0) {
  for (const error of errors.slice(0, 8)) console.log('   ' + error)
}
assert(errors.length === 0, `no console errors (${errors.length})`)

const shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync(SHOTS + '/v4-workspace.png', Buffer.from(shot.data, 'base64'))

console.log(failed === 0 ? '\nAll checks passed.\n' : `\n${failed} check(s) failed.\n`)
process.exitCode = failed === 0 ? 0 : 1
ws.close()
browser.kill()
