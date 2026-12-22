/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host unit tests (no GPU, no tela binary needed).
 *
 * Run with: node --test apps/host/host.test.mjs
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { defaultConfig, mergeConfig, publicConfig } from './config.mjs'
import { createComfy } from './comfy.mjs'
import { createEngine, parseVramBudgetMb, resolveVramPlan, suggestVramBudget } from './engine.mjs'
import { checkRequest, isJsonMutation, queryTokenPath } from './guard.mjs'
import { CATALOG, CATALOG_PACKS, catalog, removeInstalled } from './models.mjs'
import { requiredModels } from '../../scripts/preflight.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

test('default config points at the standard tela locations', () => {
  const cfg = defaultConfig()
  assert.equal(cfg.host.port, 5610)
  assert.equal(cfg.tela.port, 8765)
  assert.equal(cfg.launch.vramBudget, 'auto')
  assert.match(cfg.engineDir, /tela$/i)
  assert.match(cfg.modelsDir, /\.tela/i)
})

test('VRAM budget auto follows GPU memory and low-VRAM adds host refiner', () => {
  const cfg = defaultConfig()
  assert.equal(suggestVramBudget(4096), '3gb')
  assert.equal(suggestVramBudget(8192), '6gb')
  assert.equal(suggestVramBudget(12288), '10gb')
  assert.equal(suggestVramBudget(16283), '14gb')
  assert.equal(suggestVramBudget(24576), '22gb')
  assert.equal(suggestVramBudget(undefined), 'auto')
  assert.equal(parseVramBudgetMb('14gb'), 14336)
  assert.equal(parseVramBudgetMb('6144mb'), 6144)
  assert.equal(parseVramBudgetMb('auto'), null)

  const gpu8 = { gpu: { name: 'RTX 4060', vram_total_mb: 8192 } }
  const autoPlan = resolveVramPlan(cfg, gpu8, 16 * 1024 ** 3)
  assert.equal(autoPlan.vramBudget, '6gb')
  assert.equal(autoPlan.suggestedVramBudget, '6gb')
  assert.equal(autoPlan.auto, true)
  assert.equal(autoPlan.budgetExceedsGpu, false)
  assert.equal(autoPlan.addRefinerHost, true)
  assert.equal(resolveVramPlan(cfg, gpu8, 8 * 1024 ** 3).addRefinerHost, false)

  const manual = mergeConfig(cfg, { launch: { ...cfg.launch, vramBudget: '14gb' } })
  const manualPlan = resolveVramPlan(manual, gpu8, 32 * 1024 ** 3)
  assert.equal(manualPlan.vramBudget, '14gb')
  assert.equal(manualPlan.auto, false)
  assert.equal(manualPlan.budgetExceedsGpu, true)
  assert.equal(manualPlan.addRefinerHost, true)

  const pinned = mergeConfig(manual, {
    launch: { ...manual.launch, extraArgs: ['--refiner-residency', 'off'] },
  })
  assert.equal(resolveVramPlan(pinned, gpu8, 32 * 1024 ** 3).addRefinerHost, false)

  const fallback = resolveVramPlan(cfg, null, 32 * 1024 ** 3)
  assert.equal(fallback.vramBudget, 'auto')
  assert.equal(fallback.addRefinerHost, false)

  const supervisor = createEngine({ getConfig: () => manual })
  const args = supervisor.buildArgs(manual, manualPlan)
  assert.equal(args[args.indexOf('--vram-budget') + 1], '14gb')
  assert.equal(args[args.indexOf('--refiner-residency') + 1], 'host')
  assert.equal(supervisor.snapshot().vramBudget, '14gb')
})

test('publicConfig hides the tela API key and config has no downloader settings', () => {
  const cfg = defaultConfig()
  assert.equal('hfMirror' in cfg, false)
  assert.equal('hfToken' in cfg, false)
  cfg.tela.apiKey = 'tela_secret_value'
  const pub = publicConfig(cfg)
  assert.equal(pub.tela.apiKey, undefined)
  assert.equal(pub.tela.apiKeySet, true)
  assert.equal(pub.tela.port, 8765)
  const merged = mergeConfig(cfg, { hfMirror: 'https://example.invalid', hfToken: 'secret' })
  assert.equal('hfMirror' in merged, false)
  assert.equal('hfToken' in merged, false)
})

test('request guard allows same-origin loopback requests', () => {
  const cfg = defaultConfig()
  const req = (headers, method = 'GET') => ({ headers, method })
  const allowed = checkRequest(
    req({ host: '127.0.0.1:5610', origin: 'http://127.0.0.1:5610' }),
    new URL('http://127.0.0.1:5610/api/host/status'),
    cfg,
    ['192.168.1.20'],
  )
  assert.equal(allowed, null)
})

test('request guard rejects bad Host, Origin and cross-site protected paths', () => {
  const cfg = defaultConfig()
  const req = (headers, method = 'GET') => ({ headers, method })
  const api = new URL('http://127.0.0.1:5610/api/host/status')
  assert.equal(checkRequest(req({ host: 'evil.example:5610' }), api, cfg, [])?.status, 403)
  assert.equal(
    checkRequest(req({ host: '127.0.0.1:5610', origin: 'http://evil.example' }), api, cfg, [])?.status,
    403,
  )
  assert.equal(
    checkRequest(req({ host: '127.0.0.1:5610', 'sec-fetch-site': 'cross-site' }), api, cfg, [])?.status,
    403,
  )
  assert.equal(
    checkRequest(req({ host: '127.0.0.1:5610', 'sec-fetch-site': 'cross-site' }), new URL('http://127.0.0.1:5610/'), cfg, []),
    null,
  )
  assert.equal(checkRequest(req({ host: '192.168.1.20:5610' }), api, cfg, ['192.168.1.20'])?.status, 403)
  const lan = mergeConfig(cfg, { host: { ...cfg.host, lan: true } })
  assert.equal(checkRequest(req({ host: '192.168.1.20:5610' }), api, lan, ['192.168.1.20']), null)
})

test('query tokens are limited to log streams and API mutations require JSON', () => {
  assert.equal(queryTokenPath('/api/engine/logs/stream'), true)
  assert.equal(queryTokenPath('/api/comfy/logs/stream'), true)
  assert.equal(queryTokenPath('/api/host/status'), false)
  assert.equal(isJsonMutation({ headers: {}, method: 'POST' }, '/api/engine/start'), true)
  assert.equal(
    isJsonMutation({ headers: { 'content-type': 'application/json; charset=utf-8' }, method: 'POST' }, '/api/engine/start'),
    false,
  )
  assert.equal(isJsonMutation({ headers: {}, method: 'GET' }, '/api/host/status'), false)
})

test('engine snapshot redacts the tela API key', () => {
  const base = defaultConfig()
  const supervisor = createEngine({
    getConfig: () => ({
      ...base,
      tela: { ...base.tela, port: 65531, apiKey: 'tela_secret_value' },
    }),
  })
  const snap = supervisor.snapshot()
  assert.ok(snap.args.includes('--api-key'))
  assert.equal(snap.args[snap.args.indexOf('--api-key') + 1], '***')
  assert.equal(snap.args.join(' ').includes('tela_secret_value'), false)
})

test('default config includes the ComfyUI backend', () => {
  const cfg = defaultConfig()
  assert.equal(cfg.comfy.port, 8188)
  assert.match(cfg.comfy.dir, /ComfyUI-MiniMax-H3$/i)
  assert.deepEqual(cfg.comfy.extraArgs, [])
  const pub = publicConfig(cfg)
  assert.equal(pub.comfy.port, 8188)
})

test('ComfyUI supervisor builds args and reports missing install', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scenvo-comfy-'))
  try {
    const base = defaultConfig()
    const supervisor = createComfy({
      getConfig: () => ({
        ...base,
        comfy: { ...base.comfy, dir: root, port: 65530, extraArgs: ['--lowvram'] },
      }),
    })

    const args = supervisor.buildArgs()
    assert.deepEqual(args.slice(0, 8), [
      'main.py',
      '--listen',
      '127.0.0.1',
      '--port',
      '65530',
      '--preview-method',
      'none',
      '--lowvram',
    ])
    assert.equal(args.includes('--enable-cors-header'), false)
    assert.equal(supervisor.snapshot().dirExists, false)

    const failed = await supervisor.start()
    assert.equal(failed.status, 'error')
    assert.match(failed.error, /未找到 ComfyUI/)

    fs.writeFileSync(path.join(root, 'main.py'), '')
    const python = path.join(
      root,
      '.venv',
      ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']),
    )
    fs.mkdirSync(path.dirname(python), { recursive: true })
    fs.writeFileSync(python, '')
    const snap = supervisor.snapshot()
    assert.equal(snap.dirExists, true)
    assert.equal(snap.python, python)
    assert.equal(snap.pythonExists, true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('every pack only references catalog ids and every id is unique', () => {
  const ids = new Set(CATALOG.map((m) => m.id))
  assert.equal(ids.size, CATALOG.length)
  for (const [packId, pack] of Object.entries(CATALOG_PACKS)) {
    for (const id of pack.ids) {
      assert.ok(ids.has(id), `pack ${packId} references unknown model ${id}`)
    }
  }
})

test('catalog entries carry a repo, a file, a target folder and a license', () => {
  const folders = new Set(catalog().folders)
  for (const entry of CATALOG) {
    assert.ok(entry.repo.includes('/'), `${entry.id} repo`)
    assert.ok(entry.file.endsWith('.safetensors'), `${entry.id} file`)
    assert.ok(entry.name.endsWith('.safetensors'), `${entry.id} name`)
    assert.ok(folders.has(entry.target), `${entry.id} target`)
    assert.ok(entry.sizeBytes >= 0, `${entry.id} size`)
    assert.ok(entry.license.length > 0, `${entry.id} license`)
  }
})

test('removeInstalled refuses traversal outside the models directory', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scenvo-models-'))
  try {
    const cfg = { ...defaultConfig(), modelsDir: root }
    await assert.rejects(() => removeInstalled(cfg, '../evil', 'x.safetensors'))
    await assert.rejects(() => removeInstalled(cfg, 'vae', '../outside.safetensors'))
    await assert.rejects(() => removeInstalled(cfg, 'not_a_folder', 'x.safetensors'))

    const target = path.join(root, 'vae', 'demo.safetensors')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, 'x')
    fs.writeFileSync(`${target}.part`, 'y')
    await removeInstalled(cfg, 'vae', 'demo.safetensors')
    assert.equal(fs.existsSync(target), false)
    assert.equal(fs.existsSync(`${target}.part`), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('preflight derives required models from minimal pack, launch overrides and --lora', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scenvo-preflight-'))
  try {
    const base = defaultConfig()
    const cfg = {
      ...base,
      modelsDir: root,
      launch: {
        ...base.launch,
        extraArgs: [
          '--lora',
          'anyflow2_h3_ref2va_33b_4step_bf16.safetensors:1.0:branch',
          '--lora',
          'custom_lora.safetensors:1.0:branch',
        ],
      },
    }
    const state = requiredModels(cfg)
    assert.equal(state.requiredPack.id, 'minimal')
    const ids = state.required.map((item) => item.catalogId).filter(Boolean)
    for (const id of CATALOG_PACKS.minimal.ids) assert.ok(ids.includes(id), `missing required ${id}`)
    assert.ok(ids.includes('lora-anyflow2-ref2va'))
    assert.equal(state.missing.length, 6)
    assert.equal('recommendedCommands' in state, false)
    assert.equal('recommendedPackIds' in state, false)
    for (const item of state.missing) {
      assert.equal(item.userAction.includes('fetch-models'), false)
      assert.match(item.userAction, /自行/)
    }
    const knownMissing = state.missing.find((item) => item.catalogId === 'lora-anyflow2-ref2va')
    assert.ok(knownMissing)
    assert.equal(knownMissing.sourceUrl, 'https://huggingface.co/sfumato-ai/AnyFlow2-H3-safetensors')
    const custom = state.missing.find((item) => item.kind === 'lora' && !item.catalogId)
    assert.ok(custom)
    assert.equal(custom.sourceUrl, null)
    assert.equal(custom.expectedPath, path.join(root, 'loras', 'custom_lora.safetensors'))

    const overridden = requiredModels({
      ...cfg,
      launch: { ...cfg.launch, checkpoint: 'custom-dit.safetensors', extraArgs: [] },
    })
    const overriddenIds = overridden.required.map((item) => item.catalogId).filter(Boolean)
    assert.equal(overriddenIds.includes('dit-ref2va-int4'), false)
    assert.ok(overridden.required.some((item) => item.kind === 'checkpoint' && !item.catalogId))
    for (const item of overridden.missing) {
      assert.equal(item.userAction.includes('fetch-models'), false)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('preflight JSON reports required pack and models without download commands', () => {
  const out = spawnSync(process.execPath, ['scripts/preflight.mjs', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.equal(out.status, 0, out.stderr)
  const report = JSON.parse(out.stdout)
  assert.ok(report.availablePacks.some((pack) => pack.id === 'minimal'))
  assert.ok(report.availablePacks.some((pack) => pack.id === 'standard'))
  assert.ok(report.availablePacks.some((pack) => pack.id === 'nvfp4'))
  assert.equal(report.models.requiredPack.id, 'minimal')
  assert.equal('recommendedPackIds' in report.models, false)
  assert.equal('recommendedCommands' in report.models, false)
  assert.equal(out.stdout.includes('fetch-models'), false)
  assert.ok(report.models.required.length >= 4)
  assert.ok(Array.isArray(report.models.missingModels))
  assert.deepEqual(report.models.missingModels, report.models.missing)
  assert.match(report.compatibilityNote, /不表示本项目拥有/)
})

test('preflight --catalog --json lists the read-only compatibility catalog with sources', () => {
  const out = spawnSync(process.execPath, ['scripts/preflight.mjs', '--catalog', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.equal(out.status, 0, out.stderr)
  const report = JSON.parse(out.stdout)
  assert.match(report.compatibilityNote, /兼容性参考/)
  assert.equal(report.models.length, CATALOG.length)
  assert.equal(report.packs.minimal.id, undefined)
  assert.deepEqual(report.packs.minimal.ids, CATALOG_PACKS.minimal.ids)
  for (const model of report.models) {
    assert.ok(model.repo.includes('/'))
    assert.equal(model.sourceUrl, `https://huggingface.co/${model.repo}`)
    assert.ok(model.file.endsWith('.safetensors'))
    assert.ok(model.license.length > 0)
    assert.ok(model.target.length > 0)
    assert.ok(model.name.endsWith('.safetensors'))
  }
  assert.equal(out.stdout.includes('fetch-models'), false)
})

test('tela supervisor adopts a tela already running outside the Host', async () => {
  const fake = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok' }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve))
  try {
    const port = fake.address().port
    const base = defaultConfig()
    const supervisor = createEngine({
      getConfig: () => ({ ...base, tela: { ...base.tela, port } }),
    })

    const snapshot = await supervisor.start()
    assert.equal(snapshot.status, 'ready')
    assert.equal(snapshot.external, true)
    assert.equal(snapshot.managed, false)
    assert.equal(snapshot.pid, null)

    const stopped = await supervisor.stop()
    assert.equal(stopped.status, 'ready')
    assert.equal(stopped.external, true)
  } finally {
    await new Promise((resolve) => fake.close(resolve))
  }
})
