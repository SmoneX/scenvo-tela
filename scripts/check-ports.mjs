/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Verifies that every port on every node type can actually be grabbed.
 *
 * The bug this guards against was invisible in the DOM: the ports existed, had
 * the right size in `getBoundingClientRect`, and were styled correctly — but the
 * node's `overflow: hidden` clipped them down to a sliver, so a pointer landing
 * on the dot hit the node body instead. Checking `elementFromPoint` is the only
 * way to catch it.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 9611
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const profile = mkdtempSync(join(tmpdir(), 'scenvo-port-'))
const child = spawn(
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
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
    }, 20000)
  })
}
const ev = async (x) => {
  const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description)
  return r.result?.value
}

function assert(condition, message) {
  console.log(`  ${condition ? 'ok  ' : 'FAIL'}  ${message}`)
  if (!condition) process.exitCode = 1
}

await send('Page.enable')
await send('Runtime.enable')
await send('Page.navigate', { url: 'http://127.0.0.1:5600/' })
await sleep(3000)
await ev(`indexedDB.deleteDatabase('scenvo');localStorage.clear();`)
await send('Page.reload', {})
await sleep(3000)

// One of every connectable node type.
for (const label of ['文本', '图片', '视频', '音频', '脚本']) {
  const clicked = await ev(
    `(() => { const b = document.querySelector('[aria-label="${label}"]'); if (!b) return false; b.click(); return true })()`,
  )
  assert(clicked, `palette has "${label}"`)
  await sleep(350)
}

// Spread the nodes out so nothing overlaps.
await ev(`(() => {
  const store = window.__scenvoStore;
  return true;
})()`)
await ev(`document.querySelector('[data-action="tidy"]').click()`)
await sleep(1200)

const portReport = await ev(`(() => {
  const out = [];
  for (const h of document.querySelectorAll('.react-flow__handle')) {
    const r = h.getBoundingClientRect();
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(cx, cy);
    const node = h.closest('.react-flow__node');
    out.push({
      port: h.dataset.handleid || h.getAttribute('data-handleid'),
      type: h.classList.contains('source') ? 'out' : 'in',
      node: node ? node.getAttribute('data-id') : null,
      w: Math.round(r.width),
      onSelf: hit === h || h.contains(hit),
      hitCls: hit ? String(hit.className).slice(0, 50) : 'null',
    });
  }
  return out;
})()`)

console.log(`\nPorts found: ${portReport.length}`)
const unreachable = portReport.filter((p) => !p.onSelf)
assert(portReport.length >= 9, 'every node type exposes its ports')
assert(unreachable.length === 0, `all ports are grabbable (${unreachable.length} blocked)`)
if (unreachable.length > 0) {
  for (const p of unreachable.slice(0, 8)) {
    console.log(`     ${p.node} ${p.type}:${p.port} hit ${p.hitCls}`)
  }
}

// Now actually make a connection with the pointer.
const pair = await ev(`(() => {
  const out = document.querySelector('.react-flow__handle.source');
  const node = out?.closest('.react-flow__node');
  const nodeId = node?.getAttribute('data-id');
  const targets = [...document.querySelectorAll('.react-flow__handle.target')].filter((h) => {
    const n = h.closest('.react-flow__node');
    return n && n.getAttribute('data-id') !== nodeId;
  });
  if (!out || targets.length === 0) return null;
  const a = out.getBoundingClientRect();
  const b = targets[0].getBoundingClientRect();
  return {
    ax: Math.round(a.left + a.width / 2), ay: Math.round(a.top + a.height / 2),
    bx: Math.round(b.left + b.width / 2), by: Math.round(b.top + b.height / 2),
    from: nodeId, to: targets[0].closest('.react-flow__node').getAttribute('data-id'),
  };
})()`)
assert(Boolean(pair), 'found a source port and a target port')

const before = await ev(`document.querySelectorAll('.react-flow__edge').length`)
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pair.ax, y: pair.ay })
await send('Input.dispatchMouseEvent', {
  type: 'mousePressed',
  x: pair.ax,
  y: pair.ay,
  button: 'left',
  buttons: 1,
  clickCount: 1,
})
await sleep(150)
// React Flow only mounts the preview path once the pointer has moved a pixel,
// so nudge it before looking.
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pair.ax + 6, y: pair.ay + 6, button: 'left', buttons: 1 })
await sleep(120)
const lineAppeared = await ev(
  `Boolean(document.querySelector('.react-flow__connection-path, .react-flow__connection'))`,
)
assert(lineAppeared, 'pressing on a port starts a connection line')

for (let s = 1; s <= 10; s++) {
  await send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: Math.round(pair.ax + ((pair.bx - pair.ax) * s) / 10),
    y: Math.round(pair.ay + ((pair.by - pair.ay) * s) / 10),
    button: 'left',
    buttons: 1,
  })
  await sleep(35)
}
await sleep(200)
await send('Input.dispatchMouseEvent', {
  type: 'mouseReleased',
  x: pair.bx,
  y: pair.by,
  button: 'left',
  buttons: 0,
  clickCount: 1,
})
await sleep(700)

const after = await ev(`document.querySelectorAll('.react-flow__edge').length`)
assert(after === before + 1, `drag from port to port creates an edge (${before} -> ${after})`)

// Hovering a port should reveal its name.
const label = await ev(`(() => {
  const h = document.querySelector('.react-flow__handle');
  const span = h?.querySelector('span');
  if (!span) return 'no-span';
  return getComputedStyle(span).display;
})()`)
console.log(`  info  port label display while idle: ${label}`)

assert(errors.length === 0, `no runtime errors (${errors.length})`)
if (errors.length) console.log(errors.slice(0, 4).join('\n'))

ws.close()
child.kill()
