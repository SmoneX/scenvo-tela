/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Converts a ComfyUI *user interface* workflow into the *API* format.
 *
 * The difference matters: the UI file describes a canvas (nodes, positions,
 * links, bypass flags, Set/Get virtual nodes), while `/prompt` wants a flat map
 * of node id → class type + inputs, with every virtual node already resolved.
 *
 * Rather than reimplementing that conversion — bypass propagation, Set/Get
 * resolution, Reroute collapsing, primitive promotion — this drives a running
 * ComfyUI and calls the very function its own Queue button uses. Whatever the
 * user has wired and tuned in ComfyUI is therefore exactly what gets submitted,
 * and re-running this script after they edit the workflow keeps Scenvo in sync.
 *
 * Usage:
 *   node scripts/extract-comfy-api.mjs <workflow.json> [output.api.json]
 *
 * The output defaults to `workflow.api.json` in the current directory. Import
 * that file in Scenvo's tasks tab: Scenvo ships no workflow, and the graph is
 * yours to keep private. Do not commit it — it may name models or paths that
 * belong to one machine.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const COMFY = process.env.COMFY_URL ?? 'http://127.0.0.1:8188'
const SOURCE = process.argv[2]
const OUTPUT = process.argv[3] ?? 'workflow.api.json'

if (!SOURCE) {
  console.error('Usage: node scripts/extract-comfy-api.mjs <workflow.json> [output.api.json]')
  console.error('')
  console.error('  workflow.json  a UI-format workflow saved from ComfyUI')
  console.error('  output.api.json  defaults to ./workflow.api.json; import it in Tasks → Workflows')
  process.exit(1)
}

const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function findBrowser() {
  const found = EDGE_CANDIDATES.find((path) => existsSync(path))
  if (!found) throw new Error('No Chromium-based browser found to drive ComfyUI.')
  return found
}

async function connect(port) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) break
    } catch {
      /* not up yet */
    }
    await sleep(250)
  }

  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const page = targets.find((target) => target.type === 'page')
  if (!page) throw new Error('Browser started without a page target.')

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(new Error('Could not attach to the DevTools socket.'))
  })

  let nextId = 1
  const pending = new Map()

  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (!message.id || !pending.has(message.id)) return
    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) reject(new Error(message.error.message))
    else resolve(message.result)
  }

  const send = (method, params = {}) => {
    const id = nextId++
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      setTimeout(() => {
        if (!pending.has(id)) return
        pending.delete(id)
        reject(new Error(`Timed out: ${method}`))
      }, 60000)
    })
  }

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text ??
          'Evaluation failed',
      )
    }
    return result.result?.value
  }

  return { ws, send, evaluate }
}

async function main() {
  if (!existsSync(SOURCE)) throw new Error(`Workflow not found: ${SOURCE}`)

  const workflow = readFileSync(SOURCE, 'utf8')
  const port = 9700 + Math.floor(Math.random() * 200)
  const profile = mkdtempSync(join(tmpdir(), 'scenvo-comfy-'))

  console.log(`ComfyUI:  ${COMFY}`)
  console.log(`Workflow: ${SOURCE}`)

  const browser = spawn(
    findBrowser(),
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  let ws
  try {
    const client = await connect(port)
    ws = client.ws
    const { send, evaluate } = client

    await send('Page.enable')
    await send('Runtime.enable')
    await send('Page.navigate', { url: COMFY })

    // The frontend mounts asynchronously and `window.app` only appears once the
    // Vue shell has finished wiring the LiteGraph canvas, which takes several
    // seconds on a cold load. Poll for it rather than guessing a delay.
    let ready = false
    for (let attempt = 0; attempt < 40; attempt += 1) {
      ready = await evaluate(`Boolean(window.app && window.app.graph && window.app.graphToPrompt)`)
      if (ready) break
      await sleep(500)
    }
    if (!ready) throw new Error('ComfyUI frontend did not expose `app.graphToPrompt`.')

    const version = await evaluate(`window.app?.extensionManager?.app?.comfyVersion ?? 'unknown'`)
    console.log(`Frontend ready (comfyui ${version})`)

    // A single argument is required. The later positional flags (`clean`,
    // `restore_view`) reach ComfyUI-Manager's wrapper, which then trips over a
    // boolean it expects to be an object — so the documented signature is not
    // usable here and the minimal call is the correct one.
    const converted = await evaluate(`(async () => {
      const workflow = ${JSON.stringify(workflow)};
      await window.app.loadGraphData(JSON.parse(workflow));
      await new Promise((r) => setTimeout(r, 800));
      const prompt = await window.app.graphToPrompt();
      return JSON.stringify({
        nodeCount: Object.keys(prompt.output ?? {}).length,
        output: prompt.output,
      });
    })()`)

    const parsed = JSON.parse(converted)
    if (!parsed.nodeCount) throw new Error('Conversion produced an empty prompt graph.')

    writeFileSync(OUTPUT, `${JSON.stringify(parsed.output, null, 2)}\n`, 'utf8')
    console.log(`\nWrote ${parsed.nodeCount} nodes to ${OUTPUT}`)

    const classes = new Map()
    for (const node of Object.values(parsed.output)) {
      classes.set(node.class_type, (classes.get(node.class_type) ?? 0) + 1)
    }
    console.log('\nNodes kept in the API graph:')
    for (const [name, count] of [...classes.entries()].sort()) {
      console.log(`  ${String(count).padStart(2)} × ${name}`)
    }
  } finally {
    ws?.close()
    browser.kill()
  }
}

main().catch((error) => {
  console.error(`\nFailed: ${error.message}\n`)
  process.exitCode = 1
})
