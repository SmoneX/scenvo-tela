/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Lab smoke test.
 *
 * Drives the test environment: generates every fixture, runs the self-checks and
 * asserts the results. Separate from `smoke.mjs` because the two pages have
 * different contracts — this one checks fixtures and invariants, that one checks
 * user-facing behaviour.
 *
 * Usage:
 *   pnpm dev
 *   node scripts/smoke-lab.mjs
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = Number(process.env.CDP_PORT ?? 9455)
const ENDPOINT = `http://127.0.0.1:${PORT}`
const BASE = process.argv[2] ?? 'http://127.0.0.1:5600'

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean)

let nextId = 1
const pending = new Map()
const consoleErrors = []

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
    }, 30000)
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

function assert(condition, message) {
  if (!condition) {
    console.error(`  FAIL  ${message}`)
    throw new Error(message)
  }
  console.log(`  ok    ${message}`)
}

async function launch() {
  const executable = CANDIDATES.find((path) => existsSync(path))
  if (!executable) throw new Error('No Chromium-based browser found. Set CHROME_PATH.')

  const profile = mkdtempSync(join(tmpdir(), 'scenvo-lab-'))
  const child = spawn(
    executable,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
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
      /* Windows may hold a handle briefly */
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
  throw new Error(`Browser did not expose a debugging port at ${ENDPOINT}`)
}

async function main() {
  let browser
  let ws

  try {
    console.log('\nStarting browser…')
    browser = await launch()

    const targets = await (await fetch(`${ENDPOINT}/json/list`)).json()
    const page = targets.find((target) => target.type === 'page')
    if (!page) throw new Error('No page target created.')

    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      ws.onopen = resolve
      ws.onerror = () => reject(new Error('Could not connect to DevTools'))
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

    console.log(`\nScenvo Lab — ${BASE}/lab.html`)

    console.log('\nLoad')
    await send(ws, 'Page.navigate', { url: `${BASE}/lab.html` })
    await sleep(2800)

    // The header is localised, so look for the canvas plus the controls the lab
    // owns rather than a particular string.
    const mounted = await evaluate(
      ws,
      `(() => {
         const hasCanvas = Boolean(document.querySelector('.react-flow'));
         const hasGenerators = document.querySelectorAll('aside button').length >= 5;
         const text = document.body.innerText || '';
         return hasCanvas && hasGenerators && (text.includes('实验室') || text.includes('Lab'));
       })()`,
    )
    assert(mounted, 'lab page mounted')

    // --- fixtures ---------------------------------------------------------
    console.log('\nFixtures')

    // Fixtures are addressed by a data attribute rather than by their label, so
    // the test does not break when the interface language changes.
    const cases = [
      { label: 'small chain', id: 'small', expectNodes: 5 },
      { label: 'medium project', id: 'medium', minNodes: 40 },
      { label: 'stress project', id: 'stress', minNodes: 190 },
      { label: 'all node types', id: 'gallery', expectNodes: 9 },
    ]

    for (const testCase of cases) {
      const clicked = await evaluate(
        ws,
        `(() => {
           const target = document.querySelector('[data-fixture="${testCase.id}"]');
           if (!target) return false;
           target.click();
           return true;
         })()`,
      )
      assert(clicked, `${testCase.label} generator found`)
      await sleep(testCase.minNodes ? 1600 : 900)

      const count = await evaluate(
        ws,
        `document.querySelectorAll('.react-flow__node').length`,
      )

      // React Flow only renders nodes inside the viewport, so for the large
      // fixtures the DOM count is a lower bound, not an exact figure.
      if (testCase.minNodes) {
        assert(
          count >= testCase.minNodes,
          `${testCase.label} rendered ${count} nodes (expected at least ${testCase.minNodes})`,
        )
      } else {
        assert(count === testCase.expectNodes, `${testCase.label} rendered ${count} nodes`)
      }
    }

    // --- self checks ------------------------------------------------------
    console.log('\nSelf-checks')

    // The button is disabled while the previous fixture is still being written.
    // Clicking it then is a no-op, so wait for it to come back before clicking.
    let checksEnabled = false
    for (let attempt = 0; attempt < 40; attempt += 1) {
      checksEnabled = await evaluate(
        ws,
        `(() => {
           const target = document.querySelector('[data-action="run-checks"]');
           return Boolean(target) && !target.disabled;
         })()`,
      )
      if (checksEnabled) break
      await sleep(200)
    }
    assert(checksEnabled, 'self-check button enabled')

    const clickedChecks = await evaluate(
      ws,
      `(() => {
         const target = document.querySelector('[data-action="run-checks"]');
         if (!target) return false;
         target.click();
         return true;
       })()`,
    )
    assert(clickedChecks, 'self-check button found')

    // Checks run a frame after the click; poll instead of assuming a fixed
    // duration, which is brittle on a slow machine or a cold IndexedDB.
    let summary = null
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(200)
      summary = await evaluate(
        ws,
        `(() => {
           const aside = document.querySelector('aside');
           const text = aside ? aside.innerText : '';
           const match = text.match(/(\\d+)\\s*(?:\\/|of)\\s*(\\d+)/);
           const failures = [...aside.querySelectorAll('li')]
             .filter((li) => li.querySelector('svg'))
             .map((li) => li.innerText.trim())
             .filter((t) => t.length > 0);
           return {
             hasSummary: Boolean(match),
             raw: match ? match[0] : null,
             failures,
             text: text.slice(0, 400),
           };
         })()`,
      )
      if (summary.hasSummary) break
    }

    assert(summary.hasSummary, `self-check produced a summary (${summary.raw})`)

    if (/\d+\s*(?:\/|of)\s*\d+/.test(summary.raw ?? '')) {
      const failing = await evaluate(
        ws,
        `(() => {
           const aside = document.querySelector('aside');
           if (!aside) return [];
           const out = [];
           for (const li of aside.querySelectorAll('li')) {
             const svg = li.querySelector('svg');
             if (!svg) continue;
             const cls = svg.getAttribute('class') || '';
             if (cls.includes('text-kind-danger')) out.push(li.innerText.trim());
           }
           return out;
         })()`,
      )
      if (failing.length > 0) {
        console.error('  failing checks:')
        for (const item of failing) console.error(`    - ${item}`)
      }
    }

    const [passed, total] = (summary.raw ?? '0/0')
      .split(/[^\d]+/)
      .filter(Boolean)
      .map(Number)

    assert(
      passed === total && total > 0,
      `all ${total} checks passed (${passed} passed)`,
    )

    // --- no console noise -------------------------------------------------
    console.log('\nConsole')
    const realErrors = consoleErrors.filter(
      (error) =>
        !error.includes('favicon') &&
        !error.includes('Download the React DevTools') &&
        !error.includes('React Flow Pro'),
    )
    if (realErrors.length > 0) {
      for (const error of realErrors.slice(0, 6)) console.error(`    ${error.slice(0, 200)}`)
    }
    assert(realErrors.length === 0, `no console errors (${realErrors.length})`)

    console.log('\nAll lab checks passed.\n')
  } finally {
    if (ws) ws.close()
    if (browser) browser.cleanup()
  }
}

main().catch((error) => {
  console.error(`\nLab smoke failed: ${error.message}\n`)
  process.exitCode = 1
})
