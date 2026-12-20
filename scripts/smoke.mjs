/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Browser smoke test.
 *
 * Drives a headless Chromium over the DevTools protocol and exercises the
 * canvas the way a person would: create nodes, edit text, undo, reload and
 * check that the work survived. It exists because the interaction bugs that
 * matter — a link that will not attach, a node that vanishes after reload — do
 * not show up in unit tests.
 *
 * The script launches its own browser so no manual setup is needed.
 *
 * Usage:
 *   pnpm dev                        # in one terminal
 *   node scripts/smoke.mjs          # in another
 *
 * Exits non-zero on the first failed assertion.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PORT = Number(process.env.CDP_PORT ?? 9433)
const ENDPOINT = `http://127.0.0.1:${PORT}`
const TARGET_URL = process.argv[2] ?? 'http://127.0.0.1:5600'

/** The example project, used to prove that import works end to end. */
const DEMO_PATH = fileURLToPath(new URL('../examples/demo.scv', import.meta.url))
const demoText = readFileSync(DEMO_PATH, 'utf8')

/** Common Chromium locations. Override with CHROME_PATH. */
const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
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

/** Starts a headless browser and waits for its debugging endpoint. */
async function launchBrowser() {
  const executable = CANDIDATES.find((path) => existsSync(path))
  if (!executable) {
    throw new Error(
      'No Chromium-based browser found. Set CHROME_PATH to a Chrome or Edge executable.',
    )
  }

  const profile = mkdtempSync(join(tmpdir(), 'scenvo-smoke-'))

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
      // Already gone.
    }
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {
      // Windows keeps a handle for a moment; not worth failing the run over.
    }
  }

  // Poll until the endpoint answers, up to ~15s.
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`${ENDPOINT}/json/version`)
      if (response.ok) return { child, cleanup }
    } catch {
      // Not up yet.
    }
    await sleep(250)
  }

  cleanup()
  throw new Error(`Browser did not expose a debugging port at ${ENDPOINT}`)
}

async function main() {
  let browser
  let ws

  try {
    console.log('\nStarting browser…')
    browser = await launchBrowser()

    const targets = await (await fetch(`${ENDPOINT}/json/list`)).json()
    const page = targets.find((t) => t.type === 'page')
    if (!page) throw new Error('No page target was created.')

    ws = new WebSocket(page.webSocketDebuggerUrl)

    await new Promise((resolve, reject) => {
      ws.onopen = resolve
      ws.onerror = () => reject(new Error('Could not connect to the DevTools socket'))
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
          message.params.args.map((a) => a.value ?? a.description ?? '').join(' ') ||
            'console.error',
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
    await send(ws, 'Log.enable')

    console.log(`\nScenvo smoke test — ${TARGET_URL}`)

    console.log('\nLoad')
    await send(ws, 'Page.navigate', { url: TARGET_URL })
    await sleep(2500)

    // Start from a clean slate so counts are deterministic.
    await evaluate(ws, `indexedDB.deleteDatabase('scenvo'); localStorage.clear();`)
    await send(ws, 'Page.reload', {})
    await sleep(2500)

    const mounted = await evaluate(
      ws,
      `Boolean(document.querySelector('.react-flow')) && Boolean(document.querySelector('header'))`,
    )
    assert(mounted, 'canvas and toolbar mounted')

    const emptyState = await evaluate(
      ws,
      `(document.body.innerText || '').includes('空白画布') || (document.body.innerText || '').includes('Empty canvas')`,
    )
    assert(emptyState, 'empty state shown on a fresh project')

    // --- create nodes -----------------------------------------------------
    console.log('\nNode creation')
    const clickByLabel = (label) => `
      (() => {
        const btn = document.querySelector('[aria-label="' + ${JSON.stringify(label)} + '"]')
          || [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim() === ${JSON.stringify(label)});
        if (!btn) return false;
        btn.click();
        return true;
      })()
    `

    const madeText =
      (await evaluate(ws, clickByLabel('文本'))) || (await evaluate(ws, clickByLabel('Text')))
    assert(madeText, 'text node button works')
    await sleep(400)

    let count = await evaluate(ws, `document.querySelectorAll('.react-flow__node').length`)
    assert(count === 1, `one node on canvas (got ${count})`)

    const madeImage =
      (await evaluate(ws, clickByLabel('图片'))) || (await evaluate(ws, clickByLabel('Image')))
    assert(madeImage, 'image node button works')
    await sleep(400)

    count = await evaluate(ws, `document.querySelectorAll('.react-flow__node').length`)
    assert(count === 2, `two nodes on canvas (got ${count})`)

    // --- undo / redo ------------------------------------------------------
    console.log('\nHistory')
    await evaluate(
      ws,
      `document.querySelector('[aria-label="撤销"], [aria-label="Undo"]').click()`,
    )
    await sleep(350)
    count = await evaluate(ws, `document.querySelectorAll('.react-flow__node').length`)
    assert(count === 1, `undo removed the image node (got ${count})`)

    await evaluate(
      ws,
      `document.querySelector('[aria-label="重做"], [aria-label="Redo"]').click()`,
    )
    await sleep(350)
    count = await evaluate(ws, `document.querySelectorAll('.react-flow__node').length`)
    assert(count === 2, `redo restored the image node (got ${count})`)

    // --- ports and connections -------------------------------------------
    console.log('\nPorts')

    // Two nodes created from the palette land on top of each other, which would
    // hide the very ports being tested. Separate them the way a user would.
    const imageHeader = await evaluate(
      ws,
      `(() => {
         const node = [...document.querySelectorAll('.react-flow__node')].find((n) =>
           n.querySelector('[data-node-type="image"]'),
         );
         if (!node) return null;
         const r = node.getBoundingClientRect();
         return { x: Math.round(r.left + 40), y: Math.round(r.top + 14) };
       })()`,
    )
    assert(Boolean(imageHeader), 'image node is available for the drag test')

    await send(ws, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: imageHeader.x,
      y: imageHeader.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    })
    for (let step = 1; step <= 8; step += 1) {
      await send(ws, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: imageHeader.x + Math.round((440 * step) / 8),
        y: imageHeader.y,
        button: 'left',
        buttons: 1,
      })
      await sleep(40)
    }
    await send(ws, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: imageHeader.x + 440,
      y: imageHeader.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    })
    await sleep(600)

    const portState = await evaluate(
      ws,
      `(() => {
         const ports = [...document.querySelectorAll('.react-flow__handle')];
         const blocked = ports.filter((handle) => {
           const r = handle.getBoundingClientRect();
           const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
           return !(hit === handle || handle.contains(hit));
         });
         return { total: ports.length, blocked: blocked.length };
       })()`,
    )
    // Text contributes one output, the image node one input and one output.
    // Media nodes expose a single reference input by design, so this is the
    // whole set rather than "at least".
    assert(portState.total === 3, `ports are rendered (${portState.total})`)
    // A port that cannot be hit is the same as a port that does not exist. This
    // guards a real regression: the node wrapper's `overflow: hidden` clipped
    // the dots down to a sliver, so pressing one always landed on the node body
    // and no connection line ever started.
    assert(portState.blocked === 0, `every port is grabbable (${portState.blocked} blocked)`)

    const wiring = await evaluate(
      ws,
      `(() => {
         const out = document.querySelector('.react-flow__handle.source');
         const from = out ? out.closest('.react-flow__node')?.getAttribute('data-id') : null;
         const target = [...document.querySelectorAll('.react-flow__handle.target')].find(
           (handle) => handle.closest('.react-flow__node')?.getAttribute('data-id') !== from,
         );
         if (!out || !target) return null;
         const a = out.getBoundingClientRect();
         const b = target.getBoundingClientRect();
         return {
           ax: Math.round(a.left + a.width / 2),
           ay: Math.round(a.top + a.height / 2),
           bx: Math.round(b.left + b.width / 2),
           by: Math.round(b.top + b.height / 2),
         };
       })()`,
    )
    assert(Boolean(wiring), 'a source and a target port are both present')

    const edgesBeforeDrag = await evaluate(ws, `document.querySelectorAll('.react-flow__edge').length`)
    await send(ws, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: wiring.ax,
      y: wiring.ay,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    })
    await sleep(120)
    // React Flow only mounts the preview path after the pointer has moved, so
    // nudge it a few pixels before looking for the line.
    await send(ws, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: wiring.ax + 6,
      y: wiring.ay + 6,
      button: 'left',
      buttons: 1,
    })
    await sleep(150)
    const liveLine = await evaluate(
      ws,
      `Boolean(document.querySelector('.react-flow__connection-path, .react-flow__connection'))`,
    )
    assert(liveLine, 'pressing a port starts a connection line')

    for (let step = 1; step <= 10; step += 1) {
      await send(ws, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(wiring.ax + ((wiring.bx - wiring.ax) * step) / 10),
        y: Math.round(wiring.ay + ((wiring.by - wiring.ay) * step) / 10),
        button: 'left',
        buttons: 1,
      })
      await sleep(30)
    }
    await send(ws, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: wiring.bx,
      y: wiring.by,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    })
    await sleep(600)
    const edgesAfterDrag = await evaluate(ws, `document.querySelectorAll('.react-flow__edge').length`)
    assert(
      edgesAfterDrag === edgesBeforeDrag + 1,
      `dragging port to port creates a connection (${edgesBeforeDrag} -> ${edgesAfterDrag})`,
    )

    // --- text editing -----------------------------------------------------
    console.log('\nText editing')
    const typed = await evaluate(
      ws,
      `(() => {
         const area = document.querySelector('.react-flow__node textarea');
         if (!area) return false;
         const setter = Object.getOwnPropertyDescriptor(
           window.HTMLTextAreaElement.prototype, 'value').set;
         setter.call(area, 'smoke test prompt');
         area.dispatchEvent(new Event('input', { bubbles: true }));
         return true;
       })()`,
    )
    assert(typed, 'text node is editable')
    await sleep(600)

    // --- persistence ------------------------------------------------------
    console.log('\nPersistence')
    await sleep(1900) // let autosave settle
    await send(ws, 'Page.reload', {})
    await sleep(2800)

    count = await evaluate(ws, `document.querySelectorAll('.react-flow__node').length`)
    assert(count === 2, `nodes survive a reload (got ${count})`)

    const survived = await evaluate(
      ws,
      `(document.querySelector('.react-flow__node textarea') || {}).value || ''`,
    )
    assert(survived === 'smoke test prompt', `typed text survives a reload (got "${survived}")`)

    // --- selection and inspector -----------------------------------------
    console.log('\nInspector')
    // A fresh profile starts with the inspector collapsed.
    const inspectorVisible = await evaluate(ws, `Boolean(document.querySelector('aside'))`)
    if (!inspectorVisible) {
      await evaluate(
        ws,
        `document.querySelector('[data-action="toggle-inspector"]')?.click()`,
      )
      await sleep(400)
    }
    // React Flow listens on pointer events, so a synthetic `click` is not
    // enough; dispatch a real press and release at the node's centre.
    const box = await evaluate(
      ws,
      `(() => {
         const node = document.querySelector('.react-flow__node');
         if (!node) return null;
         const r = node.getBoundingClientRect();
         return { x: r.left + r.width / 2, y: r.top + 18 };
       })()`,
    )
    assert(box, 'node has a measurable box')

    await send(ws, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: box.x,
      y: box.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    })
    await send(ws, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: box.x,
      y: box.y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    })
    await sleep(600)

    // The panel is localised, so accept either language. Section labels are
    // uppercased by CSS, hence the case-insensitive comparison.
    const inspectorText = await evaluate(
      ws,
      `(() => {
         const pane = document.querySelector('aside');
         return pane ? (pane.innerText || '') : '(no inspector)';
       })()`,
    )
    const upper = (inspectorText || '').toUpperCase()
    const inspectorHasContent = upper.includes('GEOMETRY') || (inspectorText || '').includes('尺寸与位置')
    if (!inspectorHasContent) {
      console.error(`  inspector contents: ${JSON.stringify(inspectorText.slice(0, 160))}`)
    }
    assert(inspectorHasContent, 'inspector shows node properties')

    // --- importing a project file -----------------------------------------
    console.log('\nImport')
    await send(ws, 'DOM.enable')

    // Reload first. The picker is driven programmatically below, and a page
    // that has just received synthetic pointer events behaves inconsistently
    // for file inputs in headless Chromium. A reload gives a clean event state
    // without changing what is being tested.
    await send(ws, 'Page.reload', {})
    await sleep(2800)

    const beforeImport = await evaluate(
      ws,
      `document.querySelectorAll('.react-flow__node').length`,
    )

    const clickedImport = await evaluate(
      ws,
      `(() => {
         const btn = document.querySelector('[aria-label="导入 .scv"], [aria-label="Import .scv"]');
         if (!btn) return false;
         btn.click();
         return true;
       })()`,
    )
    assert(clickedImport, 'import button found')
    await sleep(700)

    // Hand the file to the app's own picker rather than injecting through the
    // protocol: assigning `input.files` and firing `change` exercises exactly
    // the path a real file selection takes.
    const dispatchResult = await evaluate(
      ws,
      `(() => {
         const input = document.querySelector('input[type="file"]');
         if (!input) return { status: 'no-input' };
         try {
           const transfer = new DataTransfer();
           transfer.items.add(new File([${JSON.stringify(demoText)}], 'demo.scv', {
             type: 'application/json',
           }));
           const dtLength = transfer.files.length;
           input.files = transfer.files;
           const assigned = input.files.length;
           input.dispatchEvent(new Event('change', { bubbles: true }));
           return { status: 'dispatched', dtLength, assigned };
         } catch (error) {
           return { status: 'threw', message: String(error) };
         }
       })()`,
    )
    assert(dispatchResult.status === 'dispatched', `file handed to the picker (${dispatchResult.status})`)
    if (dispatchResult.assigned === 0) {
      console.error(
        `  DataTransfer had ${dispatchResult.dtLength} item(s) but the input accepted ${dispatchResult.assigned}`,
      )
    }
    await sleep(2200)

    const imported = await evaluate(
      ws,
      `document.querySelectorAll('.react-flow__node').length`,
    )
    if (imported !== 5) {
      const projectName = await evaluate(
        ws,
        `(document.querySelector('header input[aria-label]') || {}).value || '(no name field)'`,
      )
      const inputState = await evaluate(
        ws,
        `(() => {
           const input = document.querySelector('input[type="file"]');
           if (!input) return '(gone)';
           return {
             id: input.id,
             hasHandler: typeof input.onchange,
             fileCount: input.files ? input.files.length : -1,
             accept: input.accept,
           };
         })()`,
      )
      console.error(`  had ${beforeImport} nodes; project name is now ${JSON.stringify(projectName)}`)
      console.error(`  input state: ${JSON.stringify(inputState)}`)
      console.error(`  console log: ${JSON.stringify(consoleErrors.slice(-4))}`)
    }
    assert(imported === 5, `example project imported with 5 nodes (got ${imported})`)

    const hasScript = await evaluate(
      ws,
      `(document.body.innerText || '').includes('Shot list')
        || (document.body.innerText || '').includes('镜头表')`,
    )
    assert(hasScript, 'imported project rendered its script node')

    // --- search -----------------------------------------------------------
    console.log('\nSearch')
    await evaluate(
      ws,
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true }))`,
    )
    await sleep(500)

    const searchOpen = await evaluate(
      ws,
      `Boolean(document.querySelector('input[aria-label="搜索节点"], input[aria-label="Search nodes"]'))`,
    )
    assert(searchOpen, 'search palette opens with Ctrl+F')

    await evaluate(
      ws,
      `(() => {
         const input = document.querySelector('input[aria-label="搜索节点"], input[aria-label="Search nodes"]');
         const setter = Object.getOwnPropertyDescriptor(
           window.HTMLInputElement.prototype, 'value').set;
         setter.call(input, 'raincoat');
         input.dispatchEvent(new Event('input', { bubbles: true }));
         return true;
       })()`,
    )
    await sleep(500)

    const searchResults = await evaluate(
      ws,
      `(() => {
         const dialog = document.querySelector('[role="dialog"]');
         if (!dialog) return -1;
         return [...dialog.querySelectorAll('button')].filter((b) =>
           /raincoat/i.test(b.innerText || ''),
         ).length;
       })()`,
    )
    assert(searchResults > 0, `search found the prompt node (${searchResults} result(s))`)

    await evaluate(ws, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    await sleep(400)

    // --- context menu -----------------------------------------------------
    console.log('\nContext menu')

    // Right-click empty canvas, away from any node.
    await send(ws, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: 700,
      y: 820,
      button: 'right',
      buttons: 2,
      clickCount: 1,
    })
    await send(ws, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: 700,
      y: 820,
      button: 'right',
      buttons: 0,
      clickCount: 1,
    })
    await sleep(500)

    const menuOpen = await evaluate(ws, `Boolean(document.querySelector('[role="menu"]'))`)
    assert(menuOpen, 'right click on canvas opens a menu')

    const nodesBeforeMenu = await evaluate(
      ws,
      `document.querySelectorAll('.react-flow__node').length`,
    )
    await evaluate(
      ws,
      `(() => {
         const items = [...document.querySelectorAll('[role="menuitem"]')];
         const target = items.find((i) => /文本|text/i.test(i.innerText || ''));
         if (!target) return false;
         target.click();
         return true;
       })()`,
    )
    await sleep(600)

    const nodesAfterMenu = await evaluate(
      ws,
      `document.querySelectorAll('.react-flow__node').length`,
    )
    assert(
      nodesAfterMenu === nodesBeforeMenu + 1,
      `menu item created a node (${nodesBeforeMenu} -> ${nodesAfterMenu})`,
    )

    // --- nudge ------------------------------------------------------------
    console.log('\nNudge')

    // The node created above is selected; arrow keys should move it.
    const boxBeforeNudge = await evaluate(
      ws,
      `(() => {
         const el = [...document.querySelectorAll('.react-flow__node')].pop();
         const r = el.getBoundingClientRect();
         return { left: Math.round(r.left), top: Math.round(r.top) };
       })()`,
    )

    await evaluate(
      ws,
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true }))`,
    )
    await sleep(400)

    const boxAfterNudge = await evaluate(
      ws,
      `(() => {
         const el = [...document.querySelectorAll('.react-flow__node')].pop();
         const r = el.getBoundingClientRect();
         return { left: Math.round(r.left), top: Math.round(r.top) };
       })()`,
    )
    assert(
      boxAfterNudge.left > boxBeforeNudge.left,
      `Shift+Right nudged the node (${boxBeforeNudge.left} -> ${boxAfterNudge.left})`,
    )

    // --- arrange ----------------------------------------------------------
    console.log('\nArrange')

    // There is one node selected; select everything so the arrange bar appears.
    await evaluate(
      ws,
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }))`,
    )
    await sleep(500)

    const arrangeVisible = await evaluate(
      ws,
      `Boolean(document.querySelector('[role="toolbar"]'))`,
    )
    assert(arrangeVisible, 'arrange bar appears with a multi-selection')

    const positionsBefore = await evaluate(
      ws,
      `[...document.querySelectorAll('.react-flow__node')]
         .map((el) => {
           const r = el.getBoundingClientRect();
           return Math.round(r.left) + ',' + Math.round(r.top);
         }).join('|')`,
    )

    await evaluate(
      ws,
      `(() => {
         const bar = document.querySelector('[role="toolbar"]');
         const button = bar?.querySelector('[data-action="arrange-stack"]');
         if (!button) return false;
         button.click();
         return true;
       })()`,
    )
    await sleep(600)

    const positionsAfter = await evaluate(
      ws,
      `[...document.querySelectorAll('.react-flow__node')]
         .map((el) => {
           const r = el.getBoundingClientRect();
           return Math.round(r.left) + ',' + Math.round(r.top);
         }).join('|')`,
    )

    assert(
      positionsAfter !== positionsBefore,
      'stack rearranges the selected nodes',
    )

    await evaluate(ws, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    await sleep(300)

    // --- node navigator ---------------------------------------------------
    console.log('\nNavigator')

    const counterBefore = await evaluate(
      ws,
      `document.querySelector('[data-nav-counter]')?.innerText ?? ''`,
    )
    assert(/\d+\s*\/\s*\d+|\—\s*\/\s*\d+/.test(counterBefore), `navigator shows a counter (${counterBefore})`)

    await evaluate(
      ws,
      `(() => {
         const btn = document.querySelector('[aria-label="下一个"], [aria-label="Next"]');
         if (!btn) return false;
         btn.click();
         return true;
       })()`,
    )
    await sleep(700)

    const counterAfter = await evaluate(
      ws,
      `document.querySelector('[data-nav-counter]')?.innerText ?? ''`,
    )
    assert(counterAfter !== counterBefore, `navigator steps (${counterBefore} -> ${counterAfter})`)

    // --- tidy layout ------------------------------------------------------
    console.log('\nTidy layout')

    // Compare world coordinates, not screen rects: tidy ends with a fitView, so
    // the camera moves and screen positions would differ even after an undo
    // restored the document exactly.
    const worldPositions = `
      [...document.querySelectorAll('.react-flow__node')]
        .map((n) => (n.style.transform || '').replace(/[^0-9.,-]/g, ''))
        .join('|')
    `

    const layoutBefore = await evaluate(ws, worldPositions)

    await evaluate(ws, `document.querySelector('[data-action="tidy"]').click()`)
    await sleep(1400)

    const layoutAfter = await evaluate(ws, worldPositions)
    assert(layoutAfter !== layoutBefore, 'tidy repositions the graph')

    // Undo must restore the previous arrangement.
    await evaluate(
      ws,
      `document.querySelector('[aria-label="撤销"], [aria-label="Undo"]').click()`,
    )
    await sleep(900)
    const layoutRestored = await evaluate(ws, worldPositions)
    assert(layoutRestored === layoutBefore, 'tidy is undoable')

    // --- view toggles -----------------------------------------------------
    console.log('\nView toggles')

    const edgesOn = await evaluate(ws, `document.querySelectorAll('.react-flow__edge').length`)
    await evaluate(ws, `document.querySelector('[data-action="toggle-edges"]').click()`)
    await sleep(500)
    const edgesOff = await evaluate(ws, `document.querySelectorAll('.react-flow__edge').length`)
    assert(edgesOn > 0 && edgesOff === 0, `connections can be hidden (${edgesOn} -> ${edgesOff})`)
    await evaluate(ws, `document.querySelector('[data-action="toggle-edges"]').click()`)
    await sleep(400)

    const snapOn = await evaluate(
      ws,
      `document.querySelector('[data-action="toggle-snap"]').getAttribute('aria-pressed')`,
    )
    await evaluate(ws, `document.querySelector('[data-action="toggle-snap"]').click()`)
    await sleep(300)
    const snapOff = await evaluate(
      ws,
      `document.querySelector('[data-action="toggle-snap"]').getAttribute('aria-pressed')`,
    )
    assert(snapOn !== snapOff, `snapping toggles (${snapOn} -> ${snapOff})`)
    await evaluate(ws, `document.querySelector('[data-action="toggle-snap"]').click()`)
    await sleep(300)

    // --- read only --------------------------------------------------------
    console.log('\nRead only')

    await evaluate(ws, `document.querySelector('[data-action="toggle-readonly"]').click()`)
    await sleep(500)
    const readOnlyApplied = await evaluate(
      ws,
      `Boolean(document.querySelector('.is-readonly'))`,
    )
    assert(readOnlyApplied, 'read-only mode is visible on the canvas')

    const handlesHidden = await evaluate(
      ws,
      `document.querySelectorAll('.react-flow__handle').length`,
    )
    assert(handlesHidden === 0, `ports are not rendered while read only (${handlesHidden})`)

    await evaluate(ws, `document.querySelector('[data-action="toggle-readonly"]').click()`)
    await sleep(500)
    const handlesBack = await evaluate(
      ws,
      `document.querySelectorAll('.react-flow__handle').length`,
    )
    assert(handlesBack > 0, 'ports return when read-only ends')

    // --- zoom presets -----------------------------------------------------
    console.log('\nZoom presets')

    await evaluate(ws, `document.querySelector('[data-status="zoom"]').click()`)
    await sleep(400)
    const presetCount = await evaluate(
      ws,
      `document.querySelectorAll('[data-zoom-preset]').length`,
    )
    assert(presetCount === 3, `three zoom presets offered (${presetCount})`)

    await evaluate(ws, `document.querySelector('[data-zoom-preset="2"]').click()`)
    await sleep(800)
    const zoomAfter = await evaluate(
      ws,
      `document.querySelector('[data-status="zoom"]').innerText`,
    )
    assert(zoomAfter.includes('200'), `zoom jumps to 200% (${zoomAfter})`)

    // --- inline rename ----------------------------------------------------
    console.log('\nInline rename')

    // The zoom test left the camera at 200%, which pushes the first node off
    // screen. Frame everything again before driving the pointer at coordinates.
    await evaluate(ws, `document.querySelector('[data-status="fit"]').click()`)
    await sleep(900)

    // Double-clicking the node header turns it into a text field. This is the
    // most-used micro-interaction in the whole app, so it gets a test.
    const headerBox = await evaluate(
      ws,
      `(() => {
         const title = document.querySelector('[data-node-title]');
         if (!title) return null;
         const r = title.getBoundingClientRect();
         return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
       })()`,
    )
    assert(headerBox, 'node header is present')

    const clickHeader = async (clickCount) => {
      await send(ws, 'Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: headerBox.x,
        y: headerBox.y,
        button: 'left',
        buttons: 1,
        clickCount,
      })
      await send(ws, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: headerBox.x,
        y: headerBox.y,
        button: 'left',
        buttons: 0,
        clickCount,
      })
    }

    await clickHeader(1)
    await sleep(80)
    await clickHeader(2)
    await sleep(700)

    const renameOpen = await evaluate(ws, `Boolean(document.querySelector('[data-title-input]'))`)
    assert(renameOpen, 'double click opens the inline title editor')

    await evaluate(
      ws,
      `(() => {
         const input = document.querySelector('[data-title-input]');
         if (!input) return false;
         const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
         setter.call(input, 'Renamed by test');
         input.dispatchEvent(new Event('input', { bubbles: true }));
         return true;
       })()`,
    )
    // Let React commit the new draft before pressing Enter: a real user types
    // and then presses the key in separate ticks.
    await sleep(350)

    await evaluate(
      ws,
      `(() => {
         const input = document.querySelector('[data-title-input]');
         if (!input) return false;
         input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
         return true;
       })()`,
    )
    await sleep(700)

    const titles = await evaluate(
      ws,
      `[...document.querySelectorAll('[data-node-title]')].map((e) => e.textContent)`,
    )
    const renamed = Array.isArray(titles) && titles.includes('Renamed by test')
    if (!renamed) console.error(`  titles: ${JSON.stringify(titles)}`)
    assert(renamed, 'inline rename is applied to the node')

    // --- preferences ------------------------------------------------------
    console.log('\nPreferences')
    const themeBefore = await evaluate(ws, `document.documentElement.dataset.theme`)
    await evaluate(
      ws,
      `document.querySelector('[aria-label="切换主题"], [aria-label="Toggle theme"]').click()`,
    )
    await sleep(300)
    const themeAfter = await evaluate(ws, `document.documentElement.dataset.theme`)
    assert(themeBefore !== themeAfter, `theme toggles (${themeBefore} -> ${themeAfter})`)

    await evaluate(
      ws,
      `document.querySelector('[aria-label="切换语言"], [aria-label="Switch language"]').click()`,
    )
    await sleep(400)
    const langSwitched = await evaluate(
      ws,
      `(document.body.innerText || '').toUpperCase().includes('NODES')
        || (document.body.innerText || '').includes('节点')`,
    )
    assert(langSwitched, 'language switch keeps the UI readable')

    // --- console hygiene --------------------------------------------------
    console.log('\nConsole')
    const realErrors = consoleErrors.filter(
      (e) => !e.includes('favicon') && !e.includes('Download the React DevTools'),
    )
    if (realErrors.length > 0) {
      console.error('  console errors:')
      for (const error of realErrors.slice(0, 8)) console.error(`    ${error.slice(0, 200)}`)
    }
    assert(realErrors.length === 0, `no console errors (${realErrors.length})`)

    console.log('\nAll checks passed.\n')
  } finally {
    if (ws) ws.close()
    if (browser) browser.cleanup()
  }
}

main().catch((error) => {
  console.error(`\nSmoke test failed: ${error.message}\n`)
  process.exitCode = 1
})

