/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Read-only environment and model preflight for people and deployment agents.
 *
 * It never writes files, downloads anything, installs software or starts
 * processes. Required models are derived from the minimal pack plus the current
 * launch checkpoint/text encoder and any --lora files in launch.extraArgs.
 * Missing engines/models, port conflicts and stale builds are reported as user
 * actions. Run with `--json` for machine-readable output, or `--catalog --json`
 * for the read-only compatibility catalog (repo/source/license/target only).
 */

import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { CONFIG_FILE, loadConfig } from '../apps/host/config.mjs'
import {
  CATALOG,
  CATALOG_BY_ID,
  CATALOG_PACKS,
  modelPath,
} from '../apps/host/models.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const JSON_OUTPUT = process.argv.includes('--json')
const CATALOG_ONLY = process.argv.includes('--catalog')
const REQUIRED_PACK_ID = 'minimal'

const COMPATIBILITY_NOTE =
  '本清单仅记录本项目在本地特定环境中验证过可协同工作的外部模型文件（兼容性参考），' +
  '不表示本项目拥有、授权、分发、推荐或背书这些模型；模型权利与使用条件归各自权利人，' +
  '请自行从官方仓库获取并确认许可。'

function sourceUrl(repo) {
  return repo ? `https://huggingface.co/${repo}` : null
}

function catalogReport() {
  return {
    compatibilityNote: COMPATIBILITY_NOTE,
    packs: Object.fromEntries(
      Object.entries(CATALOG_PACKS).map(([id, pack]) => [
        id,
        {
          label: pack.label,
          summary: pack.summary,
          requiresArch: pack.requiresArch ?? null,
          ids: pack.ids,
        },
      ]),
    ),
    models: CATALOG.map((entry) => ({
      id: entry.id,
      role: entry.role,
      label: entry.label,
      target: entry.target,
      name: entry.name,
      file: entry.file,
      repo: entry.repo,
      sourceUrl: sourceUrl(entry.repo),
      license: entry.license,
      sizeBytes: entry.sizeBytes,
    })),
  }
}

function firstFile(candidates) {
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
      /* keep looking */
    }
  }
  return null
}

function resolveTela(cfg) {
  return firstFile([
    cfg.telaExe,
    path.join(cfg.engineDir, 'bin', 'tela.exe'),
    path.join(cfg.engineDir, 'tela.exe'),
  ])
}

function resolveTool(cfg, telaExe, name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name
  return firstFile([
    cfg.ffmpegDir ? path.join(cfg.ffmpegDir, exe) : null,
    telaExe ? path.join(path.dirname(telaExe), exe) : null,
  ])
}

function resolveComfyPython(cfg) {
  const candidates = [cfg.comfy.python]
  if (cfg.comfy.dir) {
    if (process.platform === 'win32') {
      candidates.push(
        path.join(cfg.comfy.dir, '.venv', 'Scripts', 'python.exe'),
        path.join(cfg.comfy.dir, 'venv', 'Scripts', 'python.exe'),
        path.join(cfg.comfy.dir, 'python_embeded', 'python.exe'),
      )
    } else {
      candidates.push(
        path.join(cfg.comfy.dir, '.venv', 'bin', 'python'),
        path.join(cfg.comfy.dir, 'venv', 'bin', 'python'),
      )
    }
  }
  return firstFile(candidates.filter(Boolean))
}

function safetensorsComplete(file) {
  let fd = null
  try {
    fd = fs.openSync(file, 'r')
    const stat = fs.fstatSync(fd)
    if (stat.size < 10) return false
    const prefix = Buffer.alloc(8)
    if (fs.readSync(fd, prefix, 0, 8, 0) < 8) return false
    const headerLength = Number(prefix.readBigUInt64LE(0))
    if (
      !Number.isSafeInteger(headerLength) ||
      headerLength <= 0 ||
      headerLength > 16 * 1024 * 1024 ||
      8 + headerLength > stat.size
    ) {
      return false
    }
    const headerBytes = Buffer.alloc(headerLength)
    if (fs.readSync(fd, headerBytes, 0, headerLength, 8) < headerLength) return false
    const header = JSON.parse(headerBytes.toString('utf8'))
    let end = 0
    for (const [key, value] of Object.entries(header ?? {})) {
      if (key === '__metadata__') continue
      const offsets = value?.data_offsets
      if (!Array.isArray(offsets) || offsets.length !== 2) return false
      const stop = Number(offsets[1])
      if (!Number.isFinite(stop) || stop < 0) return false
      if (stop > end) end = stop
    }
    return 8 + headerLength + end === stat.size
  } catch {
    return false
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        /* ignore */
      }
    }
  }
}

function newestMtime(target) {
  let stat = null
  try {
    stat = fs.statSync(target)
  } catch {
    return 0
  }
  if (stat.isFile()) return stat.mtimeMs
  let newest = 0
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    newest = Math.max(newest, newestMtime(path.join(target, entry.name)))
  }
  return newest
}

function portOpen(port, timeoutMs = 350) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const done = (value) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

async function httpOk(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1000) })
    return res.ok
  } catch {
    return false
  }
}

function kindForEntry(entry) {
  if (entry.target === 'diffusion_models') return 'checkpoint'
  if (entry.target === 'text_encoders') return 'textEncoder'
  if (entry.target === 'loras') return 'lora'
  if (entry.id === 'vae-video-int8-convrot') return 'videoVae'
  if (entry.id === 'vae-audio-fp32') return 'audioVae'
  return entry.role
}

function makeDescriptor({ kind, expectedPath, known }) {
  const present = fs.existsSync(expectedPath)
  const valid = present && safetensorsComplete(expectedPath)
  return {
    kind,
    catalogId: known?.id ?? null,
    label: known?.label ?? path.basename(expectedPath),
    license: known?.license ?? null,
    repo: known?.repo ?? null,
    sourceUrl: sourceUrl(known?.repo),
    file: known?.file ?? null,
    expectedPath,
    sizeBytes: known?.sizeBytes ?? null,
    present,
    valid,
  }
}

function catalogDescriptor(kind, entry, cfg) {
  return makeDescriptor({ kind, expectedPath: modelPath(cfg, entry), known: entry })
}

function launchDescriptor(kind, file, target, cfg) {
  const known = CATALOG.find((entry) => entry.target === target && entry.name === path.basename(file))
  const expectedPath = path.isAbsolute(file) ? file : path.join(cfg.modelsDir, target, file)
  return makeDescriptor({ kind, expectedPath, known })
}

function loraTokens(extraArgs) {
  const out = []
  const args = Array.isArray(extraArgs) ? extraArgs : []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    let raw = null
    if (arg === '--lora') {
      raw = args[i + 1] ?? null
      i += 1
    } else if (typeof arg === 'string' && arg.startsWith('--lora=')) {
      raw = arg.slice('--lora='.length)
    }
    if (!raw || typeof raw !== 'string') continue
    const value = raw.trim()
    if (!value) continue
    const match = /^(.*?\.safetensors)(?::.*)?$/i.exec(value)
    out.push(match ? match[1] : value.split(':')[0])
  }
  return out
}

export function requiredModels(cfg) {
  const minimal = CATALOG_PACKS[REQUIRED_PACK_ID]
  const required = []
  const seen = new Set()
  const add = (descriptor) => {
    const key = descriptor.catalogId ? `id:${descriptor.catalogId}` : `path:${descriptor.expectedPath}`
    if (seen.has(key)) return
    seen.add(key)
    required.push(descriptor)
  }

  const replace = new Set()
  let checkpoint = null
  let textEncoder = null
  if (cfg.launch.checkpoint) {
    checkpoint = launchDescriptor('checkpoint', cfg.launch.checkpoint, 'diffusion_models', cfg)
    if (checkpoint.catalogId !== 'dit-ref2va-int4') replace.add('dit-ref2va-int4')
  }
  if (cfg.launch.textEncoder) {
    textEncoder = launchDescriptor('textEncoder', cfg.launch.textEncoder, 'text_encoders', cfg)
    if (textEncoder.catalogId !== 'text-qwen3vl-32b-int4') replace.add('text-qwen3vl-32b-int4')
  }

  for (const id of minimal.ids) {
    if (replace.has(id)) continue
    const entry = CATALOG_BY_ID.get(id)
    if (entry) add(catalogDescriptor(kindForEntry(entry), entry, cfg))
  }
  if (checkpoint) add(checkpoint)
  if (textEncoder) add(textEncoder)

  for (const file of loraTokens(cfg.launch.extraArgs)) {
    const known = CATALOG.find((entry) => entry.target === 'loras' && entry.name === path.basename(file))
    const expectedPath = path.isAbsolute(file) ? file : path.join(cfg.modelsDir, 'loras', file)
    add(makeDescriptor({ kind: 'lora', expectedPath, known }))
  }

  const missing = required
    .filter((item) => !item.present || !item.valid)
    .map((item) => {
      const invalid = item.present && !item.valid
      const issue = invalid ? 'invalid' : 'missing'
      const source = item.sourceUrl ? `（来源参考: ${item.sourceUrl}）` : ''
      const userAction = item.catalogId
        ? invalid
          ? `现有文件不完整或不是有效 safetensors；请自行从模型权利人/官方仓库重新获取并替换 ${item.expectedPath}${source}`
          : `请自行从模型权利人/官方仓库获取并确认许可后，将文件放入 ${item.expectedPath}${source}`
        : invalid
          ? `现有文件不完整或不是有效 safetensors；请自行重新获取并替换 ${item.expectedPath}`
          : `请自行获取模型文件并确认许可后放入 ${item.expectedPath}`
      return { ...item, issue, userAction }
    })

  return {
    requiredPack: {
      id: REQUIRED_PACK_ID,
      label: minimal.label,
      summary: minimal.summary,
      ids: minimal.ids,
    },
    required,
    missing,
  }
}

async function main() {
  if (CATALOG_ONLY) {
    const catalogData = catalogReport()
    if (JSON_OUTPUT) {
      console.log(JSON.stringify(catalogData, null, 2))
      return
    }
    console.log(`模型兼容性参考清单（${catalogData.compatibilityNote}）`)
    console.log('\n模型包:')
    for (const [id, pack] of Object.entries(catalogData.packs)) {
      console.log(`  ${id}: ${pack.label} — ${pack.summary}`)
      console.log(`    模型: ${pack.ids.join(', ')}`)
    }
    console.log('\n模型:')
    for (const model of catalogData.models) {
      console.log(`  ${model.id}  ${model.label}`)
      console.log(
        `    仓库: ${model.repo}${model.sourceUrl ? ` (${model.sourceUrl})` : ''} · 许可: ${model.license}`,
      )
      console.log(`    文件: ${model.file} -> ${model.target}/${model.name}`)
    }
    return
  }
  const cfg = loadConfig()
  const nodeMajor = Number(process.versions.node.split('.')[0])
  const dist = path.join(ROOT, 'apps', 'web', 'dist', 'index.html')
  const distExists = fs.existsSync(dist)
  const newestSource = Math.max(
    newestMtime(path.join(ROOT, 'apps', 'web', 'src')),
    newestMtime(path.join(ROOT, 'apps', 'web', 'index.html')),
    newestMtime(path.join(ROOT, 'apps', 'web', 'lab.html')),
    newestMtime(path.join(ROOT, 'apps', 'web', 'vite.config.ts')),
    newestMtime(path.join(ROOT, 'packages', 'core', 'src')),
  )
  const distStale = distExists && fs.statSync(dist).mtimeMs < newestSource

  const telaExe = resolveTela(cfg)
  const ffmpeg = resolveTool(cfg, telaExe, 'ffmpeg')
  const ffprobe = resolveTool(cfg, telaExe, 'ffprobe')

  const comfyMain = cfg.comfy.dir ? path.join(cfg.comfy.dir, 'main.py') : ''
  const comfyDirExists = Boolean(comfyMain) && fs.existsSync(comfyMain)
  const comfyPython = resolveComfyPython(cfg)

  const modelState = requiredModels(cfg)
  const missing = modelState.missing

  const [hostHealthyNow, hostPortOpen, telaPortOpen, comfyPortOpen] = await Promise.all([
    httpOk(`http://127.0.0.1:${cfg.host.port}/healthz`),
    portOpen(cfg.host.port),
    portOpen(cfg.tela.port),
    portOpen(cfg.comfy.port),
  ])
  const [telaHealthOk, comfyHealthy] = await Promise.all([
    telaPortOpen ? httpOk(`http://127.0.0.1:${cfg.tela.port}/health`) : Promise.resolve(false),
    comfyPortOpen ? httpOk(`http://127.0.0.1:${cfg.comfy.port}/system_stats`) : Promise.resolve(false),
  ])

  const blockers = []
  const warnings = []
  if (nodeMajor < 20) {
    blockers.push({
      id: 'node',
      message: `需要 Node.js 20+，当前为 ${process.version}`,
      userAction: '请用户安装 Node.js 20 或更新版本',
    })
  }
  if (!distExists) {
    blockers.push({
      id: 'web-build',
      message: '前端尚未构建（缺少 apps/web/dist/index.html）',
      userAction: '在仓库根目录运行: pnpm install && pnpm build',
    })
  } else if (distStale) {
    blockers.push({
      id: 'web-build-stale',
      message: '前端构建早于当前源码（可能来自另一分支或旧提交）',
      userAction: '在仓库根目录重新运行: pnpm build',
    })
  }
  if (!hostHealthyNow && hostPortOpen) {
    blockers.push({
      id: 'host-port',
      message: `Host 端口 ${cfg.host.port} 已被其他程序占用，且 /healthz 不可用`,
      userAction: `请用户关闭占用 ${cfg.host.port} 端口的程序，或修改配置中的 host.port`,
    })
  }
  if (!telaExe) {
    blockers.push({
      id: 'tela',
      message: `未找到 tela 可执行文件（检查 ${path.join(cfg.engineDir, 'bin', 'tela.exe')} 或配置 telaExe/engineDir）`,
      userAction: 'tela 是独立的 BSL 1.1 程序，请用户自行安装并确认许可；智能体不要自动下载或替换引擎',
    })
  }
  if (telaPortOpen && !telaHealthOk) {
    blockers.push({
      id: 'tela-port',
      message: `tela 端口 ${cfg.tela.port} 已被占用，但 /health 不是可用的 tela 服务`,
      userAction: `请用户关闭占用 ${cfg.tela.port} 端口的程序，或修改配置中的 tela.port`,
    })
  }
  if (!ffmpeg || !ffprobe) {
    blockers.push({
      id: 'ffmpeg',
      message: '未找到 ffmpeg / ffprobe',
      userAction: '请用户安装 ffmpeg 与 ffprobe，或把所在目录填入配置 ffmpegDir',
    })
  }
  for (const item of missing) {
    blockers.push({
      id: `model-${item.catalogId ?? item.file ?? path.basename(item.expectedPath)}`,
      message:
        item.issue === 'invalid'
          ? `模型文件无效或不完整: ${item.expectedPath}`
          : `缺少模型文件: ${item.expectedPath}`,
      userAction: item.userAction,
    })
  }
  if (comfyPortOpen && !comfyHealthy) {
    warnings.push({
      id: 'comfy-port',
      message: `ComfyUI 端口 ${cfg.comfy.port} 已被占用，但 /system_stats 无响应（ComfyUI 为可选后端）`,
      userAction: '如果不需要 ComfyUI 可忽略；否则请检查占用该端口的程序或配置 comfy.port',
    })
  }

  const availablePacks = Object.entries(CATALOG_PACKS).map(([id, pack]) => ({
    id,
    label: pack.label,
    summary: pack.summary,
    requiresArch: pack.requiresArch ?? null,
    ids: pack.ids,
  }))

  const report = {
    ok: blockers.length === 0,
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    node: { version: process.version, ok: nodeMajor >= 20 },
    paths: {
      root: ROOT,
      configFile: CONFIG_FILE,
      modelsDir: cfg.modelsDir,
      outputDir: cfg.outputDir,
      webDist: dist,
    },
    host: {
      port: cfg.host.port,
      healthy: hostHealthyNow,
      portOpen: hostPortOpen,
      lanEnabled: cfg.host.lan,
    },
    tela: {
      exe: telaExe,
      exeExists: Boolean(telaExe),
      ffmpeg,
      ffprobe,
      port: cfg.tela.port,
      portOpen: telaPortOpen,
      healthy: telaHealthOk,
    },
    comfy: {
      optional: true,
      dir: cfg.comfy.dir,
      dirExists: comfyDirExists,
      python: comfyPython,
      pythonExists: Boolean(comfyPython),
      port: cfg.comfy.port,
      portOpen: comfyPortOpen,
      healthy: comfyHealthy,
    },
    web: {
      distExists,
      stale: distStale,
      newestSourceMtime: newestSource ? new Date(newestSource).toISOString() : null,
      buildRequired: !distExists || distStale,
    },
    models: {
      present: missing.length === 0,
      requiredPack: modelState.requiredPack,
      required: modelState.required,
      missing,
      missingModels: missing,
    },
    availablePacks,
    blockers,
    warnings,
    compatibilityNote: COMPATIBILITY_NOTE,
    notes: [
      '本预检只读：不写文件、不联网下载、不安装软件、不启动进程；开源版不包含模型下载能力。',
      '所需模型 = minimal 包 + 当前 launch.checkpoint/textEncoder 覆盖 + launch.extraArgs 中的 --lora 文件。',
      'tela 是独立的 BSL 1.1 程序；ComfyUI 是独立的 GPL-3.0 程序；模型权重遵循各自许可。',
      'Host 默认只监听 127.0.0.1，不启动 ComfyUI 的 wildcard CORS，也不要自动开启局域网模式。',
      '缺少模型时，请把 userAction 与 sources 展示给用户，由用户自行从模型权利人/官方仓库获取并确认许可后放入目标路径；不要替用户下载或猜测第三方地址。',
      '可用 `node scripts/preflight.mjs --catalog --json` 只读获取完整兼容性目录（仓库、来源地址、许可、目标路径）。',
      '切换分支或修改源码后必须重新 pnpm build；预检会把过期构建列为阻塞项。',
    ],
  }

  if (JSON_OUTPUT) {
    console.log(JSON.stringify(report, null, 2))
    return
  }

  console.log(`预检结果: ${report.ok ? '就绪' : '存在阻塞项'}`)
  console.log(`  Node: ${report.node.version}${report.node.ok ? '' : '（需要 20+）'}`)
  console.log(`  前端构建: ${distExists ? (distStale ? '已过期，需要重新构建' : '已构建') : '未构建'}`)
  console.log(
    `  Host :${cfg.host.port} ${hostHealthyNow ? '运行中' : hostPortOpen ? '端口被占用' : '未运行'}（局域网 ${cfg.host.lan ? '已开启' : '未开启'}）`,
  )
  console.log(
    `  tela: ${telaExe ?? '未找到'}（端口 ${cfg.tela.port} ${telaHealthOk ? '运行中' : telaPortOpen ? '被其他程序占用' : '未监听'}）`,
  )
  console.log(
    `  ComfyUI（可选）: ${comfyDirExists ? '已安装' : '未找到'}（端口 ${cfg.comfy.port} ${comfyHealthy ? '运行中' : comfyPortOpen ? '被占用/无响应' : '未监听'}）`,
  )
  console.log(`  模型目录: ${cfg.modelsDir}`)
  console.log(`  所需模型（minimal + launch 参数，共 ${modelState.required.length} 个）:`)
  for (const item of modelState.required) {
    const status = item.present && item.valid ? '就绪' : item.present ? '无效' : '缺失'
    console.log(`    [${status}] ${item.kind} ${item.catalogId ?? item.label} -> ${item.expectedPath}`)
  }
  console.log(
    `\n可选模型包:\n${availablePacks
      .map((pack) => `  ${pack.id}: ${pack.label} — ${pack.summary}（${pack.ids.join(', ')}）`)
      .join('\n')}`,
  )
  console.log(`\n说明: ${COMPATIBILITY_NOTE}`)
  console.log('完整来源目录: node scripts/preflight.mjs --catalog --json')
  if (blockers.length > 0) {
    console.log('\n需要用户处理:')
    for (const blocker of blockers) console.log(`  - [${blocker.id}] ${blocker.message}\n    ${blocker.userAction}`)
  }
  if (warnings.length > 0) {
    console.log('\n提醒:')
    for (const warning of warnings) console.log(`  - [${warning.id}] ${warning.message}`)
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  main().catch((error) => {
    console.error(`预检失败: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
