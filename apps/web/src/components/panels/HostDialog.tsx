/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Engine & files dialog.
 *
 * The GUI half of Scenvo-tela's host: pick the engine (tela / ComfyUI), edit
 * the directories the host actually uses, start and stop `tela serve`, read
 * its live log, inspect or delete local model files (the open-source edition
 * has no downloader; source metadata is informational), and open the workbench
 * to the LAN. Every control talks to `/api/*` on the host; nothing here spawns
 * processes itself.
 */

import {
  Check,
  Copy,
  FolderOpen,
  Info,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { hostGet, hostPost, hostPut, hostSseUrl } from '@/providers/host/client'
import { useComfyStore } from '@/providers/comfy/comfyStore'
import { useTelaStore } from '@/providers/tela/telaStore'
import { useI18n, useUiStore } from '@/store/uiStore'

interface LogEntry {
  t: number
  stream: string
  line: string
}

interface DirInfo {
  path: string
  exists: boolean
}

interface PublicConfig {
  engineDir: string
  telaExe: string
  modelsDir: string
  ffmpegDir: string
  outputDir: string
  host: { port: number; lan: boolean; token: string }
  tela: { port: number; apiKeySet?: boolean }
  comfy: { dir: string; python: string; port: number; extraArgs: string[] }
  launch: {
    checkpoint: string
    textEncoder: string
    quant: string
    vramBudget: string
    extraArgs: string[]
  }
}

interface InstalledModel {
  folder: string
  name: string
  size: number
  modelId: string | null
  label: string
  license?: string | null
}

interface HostStatus {
  ok: boolean
  version: string
  engine: {
    status: 'stopped' | 'starting' | 'ready' | 'error' | string
    pid: number | null
    version: string | null
    error: string | null
    health: Record<string, unknown> | null
    external?: boolean
    managed?: boolean
    exe: string | null
    ffmpeg: string | null
    ffprobe: string | null
    args: string[]
    vramBudget?: string
    vramBudgetConfigured?: string
    vramSuggested?: string | null
    gpuName?: string | null
    gpuVramTotalMb?: number | null
    budgetExceedsGpu?: boolean
    refinerHostAuto?: boolean
  }
  comfy: {
    status: 'stopped' | 'starting' | 'ready' | 'error' | string
    pid: number | null
    startedAt: number | null
    error: string | null
    version: string | null
    health: Record<string, unknown> | null
    ready: boolean
    external: boolean
    managed: boolean
    dir: string
    dirExists: boolean
    python: string | null
    pythonExists: boolean
    port: number
    args: string[]
  }
  config: PublicConfig
  dirs: {
    engineDir: DirInfo
    telaExe: DirInfo
    modelsDir: DirInfo & { freeBytes: number | null }
    ffmpegDir: DirInfo
    outputDir: DirInfo
    ffmpeg: DirInfo
    ffprobe: DirInfo
    comfyDir: DirInfo
    comfyPython: DirInfo
  }
  installed: InstalledModel[]
  lan: { enabled: boolean; token: string; urls: string[] }
  host: { port: number; bind: string }
  ram?: { total: number; free: number }
}

interface ModelsState {
  packs: Record<string, { label: string; summary: string; ids: string[]; requiresArch?: string[] }>
  models: {
    id: string
    label: string
    target: string
    name: string
    repo: string
    sizeBytes: number
    license: string
  }[]
  installed: InstalledModel[]
  freeBytes: number | null
  modelsDir: string
}

interface DirPickerState {
  target: keyof DirForm
  path: string
  parent: string | null
  dirs: { name: string; path: string }[]
  drives: string[]
}

interface DirForm {
  engineDir: string
  telaExe: string
  modelsDir: string
  ffmpegDir: string
  outputDir: string
  checkpoint: string
  textEncoder: string
  quant: string
  vramBudget: string
  extraArgs: string
  comfyDir: string
  comfyPython: string
  comfyPort: string
  comfyExtra: string
}

type TabKey = 'overview' | 'dirs' | 'models' | 'logs' | 'lan'

const TABS: { key: TabKey; label: string }[] = [
  { key: 'overview', label: '引擎' },
  { key: 'dirs', label: '目录与启动' },
  { key: 'models', label: '模型' },
  { key: 'logs', label: '日志' },
  { key: 'lan', label: '局域网' },
]

function formatGb(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—'
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function budgetMb(value: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(gb|gib|mb|mib)?\s*$/i.exec(value)
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return null
  return (match[2] ?? 'gb').toLowerCase().startsWith('g') ? amount * 1024 : amount
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const STATUS_LABEL: Record<string, string> = {
  stopped: '已停止',
  starting: '启动中（加载权重）…',
  ready: '运行中',
  error: '出错',
}

const INPUT =
  'w-full rounded-md border border-line bg-surface-0 px-2 py-1 text-[10.5px] text-ink-1 ' +
  'outline-none placeholder:text-ink-3 focus:border-accent'

export function HostDialog() {
  const { t } = useI18n()
  const open = useUiStore((s) => s.hostOpen)
  const setOpen = useUiStore((s) => s.setHostOpen)
  const pushToast = useUiStore((s) => s.pushToast)
  const engineKind = useTelaStore((s) => s.engine)
  const setEngineKind = useTelaStore((s) => s.setEngine)
  const hostTokenValue = useTelaStore((s) => s.hostToken)
  const setHostToken = useTelaStore((s) => s.setHostToken)

  const [tab, setTab] = useState<TabKey>('overview')
  const [status, setStatus] = useState<HostStatus | null>(null)
  const [hostError, setHostError] = useState<string | null>(null)
  const [needToken, setNeedToken] = useState(false)
  const [tokenDraft, setTokenDraft] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [doctor, setDoctor] = useState<Record<string, unknown> | null>(null)
  const [suggestedVram, setSuggestedVram] = useState<string | null>(null)
  const [modelsState, setModelsState] = useState<ModelsState | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [logSource, setLogSource] = useState<'tela' | 'comfy'>('tela')
  const [form, setForm] = useState<DirForm>({
    engineDir: '',
    telaExe: '',
    modelsDir: '',
    ffmpegDir: '',
    outputDir: '',
    checkpoint: '',
    textEncoder: '',
    quant: '',
    vramBudget: '',
    extraArgs: '',
    comfyDir: '',
    comfyPython: '',
    comfyPort: '8188',
    comfyExtra: '',
  })
  const [formReady, setFormReady] = useState(false)
  const [picker, setPicker] = useState<DirPickerState | null>(null)
  const [sourceOpen, setSourceOpen] = useState(false)
  const logRef = useRef<HTMLDivElement | null>(null)
  const autoScrollRef = useRef(true)

  useEffect(() => {
    if (!open) {
      setFormReady(false)
      setNotice(null)
      setSourceOpen(false)
      return
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (sourceOpen) setSourceOpen(false)
        else if (picker) setPicker(null)
        else setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, picker, sourceOpen, setOpen])

  const refresh = useCallback(async () => {
    try {
      const next = await hostGet<HostStatus>('/api/host/status')
      setStatus(next)
      setHostError(null)
      setNeedToken(false)
      return next
    } catch (error) {
      const msg = message(error)
      setHostError(msg)
      if (msg.includes('401') || msg.includes('令牌')) setNeedToken(true)
      return null
    }
  }, [])

  const loadModels = useCallback(async () => {
    try {
      setModelsState(await hostGet<ModelsState>('/api/models/state'))
    } catch {
      /* status polling reports host errors */
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let stopped = false
    const tick = async () => {
      if (stopped) return
      await refresh()
    }
    void tick()
    const timer = setInterval(tick, 1500)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [open, refresh, hostTokenValue])

  useEffect(() => {
    if (!open || tab !== 'models') return
    void loadModels()
    const timer = setInterval(() => void loadModels(), 1500)
    return () => clearInterval(timer)
  }, [open, tab, loadModels])

  // Seed the editable form once per open, after the first status arrives.
  useEffect(() => {
    if (!open || !status || formReady) return
    const c = status.config
    setForm({
      engineDir: c.engineDir ?? '',
      telaExe: c.telaExe ?? '',
      modelsDir: c.modelsDir ?? '',
      ffmpegDir: c.ffmpegDir ?? '',
      outputDir: c.outputDir ?? '',
      checkpoint: c.launch?.checkpoint ?? '',
      textEncoder: c.launch?.textEncoder ?? '',
      quant: c.launch?.quant ?? '',
      vramBudget: c.launch?.vramBudget ?? '',
      extraArgs: (c.launch?.extraArgs ?? []).join(' '),
      comfyDir: c.comfy?.dir ?? '',
      comfyPython: c.comfy?.python ?? '',
      comfyPort: String(c.comfy?.port ?? 8188),
      comfyExtra: (c.comfy?.extraArgs ?? []).join(' '),
    })
    setFormReady(true)
  }, [open, status, formReady])

  useEffect(() => {
    if (!open || tab !== 'logs') return
    setLogs([])
    const source = new EventSource(
      hostSseUrl(
        logSource === 'comfy' ? '/api/comfy/logs/stream?lines=300' : '/api/engine/logs/stream?lines=300',
      ),
    )
    source.addEventListener('log', (event) => {
      try {
        const entry = JSON.parse((event as MessageEvent).data) as LogEntry
        setLogs((prev) => [...prev.slice(-700), entry])
      } catch {
        /* ignore malformed line */
      }
    })
    return () => source.close()
  }, [open, tab, logSource, hostTokenValue])

  useEffect(() => {
    if (tab !== 'logs' || !autoScrollRef.current || !logRef.current) return
    logRef.current.scrollTop = logRef.current.scrollHeight
  }, [logs, tab])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 3200)
    return () => clearTimeout(timer)
  }, [notice])

  if (!open) return null

  const engineStatus = status?.engine.status ?? 'stopped'
  const engineError = status?.engine.error ?? null
  const engineExternal = Boolean(status?.engine.external)
  const comfyStatus = status?.comfy.status ?? 'stopped'
  const comfyError = status?.comfy.error ?? null
  const comfyExternal = Boolean(status?.comfy.external)
  const installedKeys = new Set((status?.installed ?? []).map((m) => `${m.folder}/${m.name}`))
  const modelsDir = modelsState?.modelsDir ?? status?.config.modelsDir ?? ''
  const sourceRepos = [
    ...new Map(
      (modelsState?.models ?? []).map((m) => [`${m.repo}|${m.license}`, m]),
    ).values(),
  ]
  const modelTargetPath = (entry: { target: string; name: string }) => {
    const base = modelsDir.replace(/[\\/]+$/, '')
    const sep = base.includes('\\') ? '\\' : '/'
    const rel = `${entry.target}${sep}${entry.name}`
    return base ? `${base}${sep}${rel}` : rel
  }

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key)
    try {
      await action()
    } catch (error) {
      pushToast(message(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const startEngine = () =>
    run('start', async () => {
      const res = await hostPost<{ engine: HostStatus['engine'] }>('/api/engine/start')
      if (res.engine?.status === 'error' && res.engine.error) pushToast(res.engine.error, 'error')
      await refresh()
    })

  const stopEngine = () =>
    run('stop', async () => {
      await hostPost('/api/engine/stop')
      await refresh()
    })

  const restartEngine = () =>
    run('restart', async () => {
      await hostPost('/api/engine/restart')
      await refresh()
    })

  const freeVram = () =>
    run('free', async () => {
      await hostPost('/api/engine/free')
      setNotice('已释放显存（/free）')
      await refresh()
    })

  const startComfy = () =>
    run('comfy-start', async () => {
      const res = await hostPost<{ comfy: HostStatus['comfy'] }>('/api/comfy/start')
      if (res.comfy?.status === 'error' && res.comfy.error) pushToast(res.comfy.error, 'error')
      await refresh()
    })

  const stopComfy = () =>
    run('comfy-stop', async () => {
      await hostPost('/api/comfy/stop')
      await refresh()
    })

  const restartComfy = () =>
    run('comfy-restart', async () => {
      await hostPost('/api/comfy/restart')
      await refresh()
    })

  const fetchDoctor = async () => {
    const res = await hostGet<{
      ok: boolean
      report?: Record<string, unknown>
      suggestedVramBudget?: string
      error?: string
    }>('/api/engine/doctor')
    if (!res.ok) throw new Error(res.error ?? 'doctor 失败')
    setDoctor(res.report ?? null)
    setSuggestedVram(res.suggestedVramBudget ?? null)
    return res
  }

  const runDoctor = () =>
    run('doctor', async () => {
      await fetchDoctor()
    })

  const applySuggestedVram = () =>
    run('vram-suggest', async () => {
      const res = await fetchDoctor()
      const suggestion = res.suggestedVramBudget
      if (!suggestion || suggestion === 'auto') throw new Error('未能读取本机显存，保留 auto 即可')
      setForm((prev) => ({ ...prev, vramBudget: suggestion }))
      setNotice(`已按本机显存填入 ${suggestion}，保存后生效`)
    })

  const saveDirs = () =>
    run('save', async () => {
      const comfyPort = Number(form.comfyPort)
      const nextPort = Number.isInteger(comfyPort) && comfyPort >= 1 && comfyPort <= 65535 ? comfyPort : 8188
      const res = await hostPut<{ status: HostStatus }>('/api/host/config', {
        engineDir: form.engineDir,
        telaExe: form.telaExe,
        modelsDir: form.modelsDir,
        ffmpegDir: form.ffmpegDir,
        outputDir: form.outputDir,
        launch: {
          checkpoint: form.checkpoint,
          textEncoder: form.textEncoder,
          quant: form.quant,
          vramBudget: form.vramBudget,
          extraArgs: form.extraArgs.split(/\s+/).filter(Boolean),
        },
        comfy: {
          dir: form.comfyDir,
          python: form.comfyPython,
          port: nextPort,
          extraArgs: form.comfyExtra.split(/\s+/).filter(Boolean),
        },
      })
      setStatus(res.status)
      const comfyStore = useComfyStore.getState()
      if (
        status?.config.comfy.port !== nextPort &&
        /^https?:\/\/127\.0\.0\.1:\d+\/?$/.test(comfyStore.url)
      ) {
        comfyStore.setUrl(`http://127.0.0.1:${nextPort}`)
      }
      setNotice('已保存目录与启动配置')
    })

  const openPicker = (target: keyof DirForm) =>
    run(`pick-${target}`, async () => {
      try {
        const res = await hostGet<Omit<DirPickerState, 'target'>>(
          `/api/host/list-dirs?path=${encodeURIComponent(form[target])}`,
        )
        setPicker({ target, ...res })
      } catch {
        const res = await hostGet<Omit<DirPickerState, 'target'>>('/api/host/list-dirs')
        setPicker({ target, ...res })
      }
    })

  const navPicker = (path: string) =>
    run('pick-nav', async () => {
      const res = await hostGet<Omit<DirPickerState, 'target'>>(
        `/api/host/list-dirs?path=${encodeURIComponent(path)}`,
      )
      setPicker((prev) => (prev ? { ...prev, ...res } : null))
    })

  const choosePicker = () => {
    if (!picker?.path) return
    setForm((prev) => ({ ...prev, [picker.target]: picker.path }))
    setPicker(null)
  }

  const deleteModel = (folder: string, name: string) =>
    run(`del-${name}`, async () => {
      if (!window.confirm(`删除模型 ${name}？文件会从模型目录移除。`)) return
      await hostPost('/api/models/delete', { folder, name })
      await Promise.all([refresh(), loadModels()])
    })

  const toggleLan = (enabled: boolean) =>
    run('lan', async () => {
      const res = await hostPost<{ status: HostStatus }>('/api/lan', { enabled })
      setStatus(res.status)
    })

  const regenerateToken = () =>
    run('lan-token', async () => {
      if (!window.confirm('重新生成令牌后，已连接的局域网客户端需要用新令牌访问。')) return
      const res = await hostPost<{ status: HostStatus }>('/api/lan', { regenerate: true })
      setStatus(res.status)
    })

  const copyText = async (text: string) => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text)
      } else {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(area)
        if (!ok) throw new Error('copy failed')
      }
      setNotice('已复制到剪贴板')
    } catch {
      setNotice('复制失败，请手动选择')
    }
  }

  const report = doctor as
    | {
        gpu?: { name?: string; cc?: number; support?: string; vram_free_mb?: number; vram_total_mb?: number }
        host?: { ram_avail_mb?: number; ram_total_mb?: number }
        media?: { ffmpeg?: boolean; ffprobe?: boolean }
        models?: { dir?: string; checkpoints?: string[] }
        build?: { cuda_architectures?: string; cuda_toolkit?: string }
      }
    | null
  const gpuTotalMb = Number(report?.gpu?.vram_total_mb) || 0
  const gpuTotalLabel = gpuTotalMb > 0 ? Math.round(gpuTotalMb / 1024) : null
  const vramSuggestion = suggestedVram ?? status?.engine.vramSuggested ?? null
  const vramIsAuto = !form.vramBudget.trim() || form.vramBudget.trim().toLowerCase() === 'auto'
  const formBudgetMb = budgetMb(form.vramBudget)
  const vramExceedsGpu = gpuTotalMb > 0 && formBudgetMb !== null && formBudgetMb > gpuTotalMb

  return (
    <div
      className="absolute inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[1px]"
      onClick={() => setOpen(false)}
      role="presentation"
    >
      <div
        data-dialog="host"
        className="animate-fade-in flex h-[640px] max-h-[90vh] w-[940px] max-w-[94vw] flex-col overflow-hidden rounded-md border border-line bg-surface-1 shadow-panel"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('host.title')}
      >
        <header className="flex items-center gap-2 border-b border-line px-3 py-2">
          <span className="text-[12px] font-medium text-ink-1">{t('host.title')}</span>
          <span className="min-w-0 flex-1 truncate text-[10px] text-ink-3">{t('host.subtitle')}</span>
          {status ? (
            <span className="text-[9.5px] tabular-nums text-ink-3">
              host v{status.version} · :{status.host.port}
            </span>
          ) : null}
          <button
            type="button"
            className="rounded p-1 text-ink-3 hover:bg-surface-2 hover:text-ink-1"
            onClick={() => setOpen(false)}
            aria-label="关闭"
          >
            <X size={14} />
          </button>
        </header>

        {needToken ? (
          <div className="flex items-center gap-2 border-b border-line bg-surface-2/40 px-3 py-2">
            <span className="text-[10px] text-ink-2">此页面通过局域网访问，需要访问令牌：</span>
            <input
              className={INPUT + ' max-w-[260px]'}
              value={tokenDraft}
              onChange={(event) => setTokenDraft(event.target.value)}
              placeholder="在主机“引擎与目录 → 局域网”中查看"
            />
            <button
              type="button"
              className="btn h-6 px-2 text-[10px]"
              onClick={() => {
                setHostToken(tokenDraft)
                setTokenDraft('')
              }}
            >
              保存令牌
            </button>
          </div>
        ) : null}

        <nav className="flex items-center gap-1 border-b border-line px-2 py-1.5">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              data-tab={item.key}
              className={`rounded-md px-2.5 py-1 text-[10.5px] transition-colors ${
                tab === item.key
                  ? 'bg-accent/15 text-accent'
                  : 'text-ink-2 hover:bg-surface-2 hover:text-ink-1'
              }`}
              onClick={() => setTab(item.key)}
            >
              {item.label}
            </button>
          ))}
          <span className="min-w-0 flex-1" />
          {notice ? <span className="text-[10px] text-success">{notice}</span> : null}
          {hostError ? <span className="truncate text-[10px] text-kind-danger">{hostError}</span> : null}
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
          {tab === 'overview' ? (
            <div className="space-y-3">
              <section className="rounded-md border border-line bg-surface-2/30 p-2.5">
                <div className="mb-1.5 text-[10px] text-ink-3">推理引擎</div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    data-engine="tela"
                    className={`rounded-md border px-2.5 py-1 text-[10.5px] ${
                      engineKind === 'tela'
                        ? 'border-accent bg-accent/15 text-accent'
                        : 'border-line text-ink-2 hover:bg-surface-2'
                    }`}
                    onClick={() => {
                      setEngineKind('tela')
                      setNotice('已切换到 tela 引擎')
                    }}
                  >
                    Tela（推荐）
                  </button>
                  <button
                    type="button"
                    data-engine="comfy"
                    className={`rounded-md border px-2.5 py-1 text-[10.5px] ${
                      engineKind === 'comfy'
                        ? 'border-accent bg-accent/15 text-accent'
                        : 'border-line text-ink-2 hover:bg-surface-2'
                    }`}
                    onClick={() => {
                      setEngineKind('comfy')
                      setNotice('已切换到 ComfyUI 引擎')
                    }}
                  >
                    ComfyUI（兼容）
                  </button>
                  <span className="self-center pl-2 text-[9.5px] text-ink-3">
                    {engineKind === 'tela'
                      ? '视频 / 图片走 tela serve；音频节点暂不支持'
                      : '沿用上游 Scenvo 的 ComfyUI 适配器'}
                  </span>
                </div>
              </section>

              <section className="rounded-md border border-line bg-surface-2/30 p-2.5">
                <div className="mb-2 flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      engineStatus === 'ready'
                        ? 'bg-success'
                        : engineStatus === 'starting'
                          ? 'bg-accent'
                          : engineStatus === 'error'
                            ? 'bg-kind-danger'
                            : 'bg-ink-3'
                    }`}
                  />
                  <span className="text-[11px] text-ink-1">tela serve</span>
                  <span data-engine-status={engineStatus} className="text-[10px] text-ink-2">
                    {STATUS_LABEL[engineStatus] ?? engineStatus}
                    {engineExternal ? '（外部）' : ''}
                  </span>
                  {status?.engine.pid ? (
                    <span className="text-[9.5px] tabular-nums text-ink-3">pid {status.engine.pid}</span>
                  ) : null}
                  {status?.engine.version ? (
                    <span className="text-[9.5px] text-ink-3">{status.engine.version}</span>
                  ) : null}
                  <span className="min-w-0 flex-1" />
                  {engineStatus === 'ready' || engineStatus === 'starting' ? (
                    engineExternal ? (
                      <span className="text-[9.5px] text-ink-3">由其他进程启动，不受 Host 控制</span>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn h-6 gap-1 px-2 text-[10px]"
                          disabled={busy !== null}
                          onClick={() => void stopEngine()}
                        >
                          <Square size={10} /> 停止
                        </button>
                        <button
                          type="button"
                          className="btn h-6 gap-1 px-2 text-[10px]"
                          disabled={busy !== null}
                          onClick={() => void restartEngine()}
                        >
                          <RotateCcw size={10} /> 重启
                        </button>
                      </>
                    )
                  ) : (
                    <button
                      type="button"
                      className="btn h-6 gap-1 px-2 text-[10px]"
                      disabled={busy !== null}
                      onClick={() => void startEngine()}
                    >
                      <Play size={10} /> 启动
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn h-6 gap-1 px-2 text-[10px]"
                    disabled={busy !== null || engineStatus !== 'ready'}
                    onClick={() => void freeVram()}
                  >
                    释放显存
                  </button>
                </div>

                {engineError ? (
                  <div className="mb-2 rounded border border-kind-danger/40 bg-kind-danger/10 px-2 py-1.5 text-[10px] leading-relaxed text-kind-danger">
                    {engineError}
                  </div>
                ) : null}

                {status?.engine.exe ? (
                  <div className="mb-1.5 truncate text-[9.5px] text-ink-3" title={status.engine.args.join(' ')}>
                    启动命令：{status.engine.exe} {status.engine.args.join(' ')}
                  </div>
                ) : (
                  <div className="mb-1.5 text-[10px] text-kind-danger">
                    未找到 tela.exe —— 请到“目录与启动”设置引擎目录。
                  </div>
                )}

                <div className="mb-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[9.5px] text-ink-3">
                  <span>
                    vram-budget：
                    <b className={status?.engine.budgetExceedsGpu ? 'text-kind-danger' : 'text-ink-2'}>
                      {status?.engine.vramBudget ?? status?.config.launch.vramBudget ?? 'auto'}
                    </b>
                    {status?.engine.vramBudgetConfigured?.toLowerCase() === 'auto' &&
                    status.engine.vramBudget &&
                    status.engine.vramBudget.toLowerCase() !== 'auto'
                      ? '（auto 自动选择）'
                      : ''}
                  </span>
                  {status?.engine.gpuVramTotalMb ? (
                    <span>
                      检测到显存：{status.engine.gpuName ? `${status.engine.gpuName} · ` : ''}
                      {Math.round(status.engine.gpuVramTotalMb / 1024)} GB
                    </span>
                  ) : null}
                  {status?.engine.refinerHostAuto ? <span>低显存模式：refiner 已放主机内存</span> : null}
                </div>
                {status?.engine.budgetExceedsGpu && status?.engine.vramSuggested ? (
                  <div className="mb-1.5 text-[9.5px] text-kind-danger">
                    当前显存预算 {status.engine.vramBudgetConfigured} 超过本机显存，建议改为 {status.engine.vramSuggested}
                    （可在“目录与启动”中修改）。
                  </div>
                ) : null}

                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[9.5px] text-ink-3">
                  <span>
                    ffmpeg：
                    <b className={status?.dirs.ffmpeg.exists ? 'text-success' : 'text-kind-danger'}>
                      {status?.dirs.ffmpeg.exists ? '已就绪' : '缺失'}
                    </b>
                  </span>
                  <span>
                    ffprobe：
                    <b className={status?.dirs.ffprobe.exists ? 'text-success' : 'text-kind-danger'}>
                      {status?.dirs.ffprobe.exists ? '已就绪' : '缺失'}
                    </b>
                  </span>
                  <span>
                    模型目录：
                    <b className={status?.dirs.modelsDir.exists ? 'text-success' : 'text-kind-danger'}>
                      {status?.dirs.modelsDir.exists ? '存在' : '不存在'}
                    </b>
                  </span>
                  <span>磁盘剩余：{formatGb(status?.dirs.modelsDir.freeBytes)}</span>
                </div>
              </section>

              <section className="rounded-md border border-line bg-surface-2/30 p-2.5">
                <div className="mb-2 flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      comfyStatus === 'ready'
                        ? 'bg-success'
                        : comfyStatus === 'starting'
                          ? 'bg-accent'
                          : comfyStatus === 'error'
                            ? 'bg-kind-danger'
                            : 'bg-ink-3'
                    }`}
                  />
                  <span className="text-[11px] text-ink-1">ComfyUI</span>
                  <span data-comfy-status={comfyStatus} className="text-[10px] text-ink-2">
                    {STATUS_LABEL[comfyStatus] ?? comfyStatus}
                    {comfyExternal ? '（外部）' : ''}
                  </span>
                  {status?.comfy.pid ? (
                    <span className="text-[9.5px] tabular-nums text-ink-3">pid {status.comfy.pid}</span>
                  ) : null}
                  {status?.comfy.version ? (
                    <span className="text-[9.5px] text-ink-3">v{status.comfy.version}</span>
                  ) : null}
                  <span className="min-w-0 flex-1" />
                  {comfyStatus === 'ready' || comfyStatus === 'starting' ? (
                    comfyExternal ? (
                      <span className="text-[9.5px] text-ink-3">由其他进程启动，不受 Host 控制</span>
                    ) : (
                      <>
                        <button
                          type="button"
                          data-action="comfy-stop"
                          className="btn h-6 gap-1 px-2 text-[10px]"
                          disabled={busy !== null}
                          onClick={() => void stopComfy()}
                        >
                          <Square size={10} /> 停止
                        </button>
                        <button
                          type="button"
                          data-action="comfy-restart"
                          className="btn h-6 gap-1 px-2 text-[10px]"
                          disabled={busy !== null}
                          onClick={() => void restartComfy()}
                        >
                          <RotateCcw size={10} /> 重启
                        </button>
                      </>
                    )
                  ) : (
                    <button
                      type="button"
                      data-action="comfy-start"
                      className="btn h-6 gap-1 px-2 text-[10px]"
                      disabled={busy !== null}
                      onClick={() => void startComfy()}
                    >
                      <Play size={10} /> 启动
                    </button>
                  )}
                </div>

                {comfyError ? (
                  <div className="mb-2 rounded border border-kind-danger/40 bg-kind-danger/10 px-2 py-1.5 text-[10px] leading-relaxed text-kind-danger">
                    {comfyError}
                  </div>
                ) : null}

                {status?.comfy ? (
                  status.comfy.dirExists ? (
                    status.comfy.pythonExists ? (
                      <div
                        className="mb-1.5 truncate text-[9.5px] text-ink-3"
                        title={status.comfy.args.join(' ')}
                      >
                        启动命令：{status.comfy.python} {status.comfy.args.join(' ')}
                      </div>
                    ) : (
                      <div className="mb-1.5 text-[10px] text-kind-danger">
                        未找到 ComfyUI 的 Python —— 请到“目录与启动”填写 python.exe 或确认 .venv 存在。
                      </div>
                    )
                  ) : (
                    <div className="mb-1.5 text-[10px] text-kind-danger">
                      未找到 ComfyUI（{status.comfy.dir || '未设置目录'}）—— 请到“目录与启动”设置目录。
                    </div>
                  )
                ) : null}

                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[9.5px] text-ink-3">
                  <span>端口：{status?.comfy.port ?? status?.config.comfy.port ?? 8188}</span>
                  <span>目录：{status?.comfy.dir || '—'}</span>
                  <span>与 tela 共用显存，16GB 显卡建议一次只运行一个引擎。</span>
                </div>
              </section>

              <section className="rounded-md border border-line bg-surface-2/30 p-2.5">
                <div className="mb-1.5 flex items-center gap-2">
                  <span className="text-[10px] text-ink-3">环境诊断（tela doctor --json）</span>
                  <button
                    type="button"
                    className="btn h-6 gap-1 px-2 text-[10px]"
                    disabled={busy !== null}
                    onClick={() => void runDoctor()}
                  >
                    <RefreshCw size={10} /> 运行诊断
                  </button>
                </div>
                {report ? (
                  <div className="space-y-1 text-[10px] text-ink-2">
                    <div className="grid grid-cols-2 gap-x-4 gap-y-0.5">
                      <span>GPU：{report.gpu?.name ?? '—'}（cc {report.gpu?.cc ?? '?'} · {report.gpu?.support ?? '?'}）</span>
                      <span>
                        显存：{Math.round((report.gpu?.vram_free_mb ?? 0) / 1024)} /{' '}
                        {Math.round((report.gpu?.vram_total_mb ?? 0) / 1024)} GB 可用
                      </span>
                      {vramSuggestion ? <span>推荐 vram-budget：{vramSuggestion}</span> : null}
                      <span>
                        内存：{Math.round((report.host?.ram_avail_mb ?? 0) / 1024)} /{' '}
                        {Math.round((report.host?.ram_total_mb ?? 0) / 1024)} GB 可用
                      </span>
                      <span>
                        CUDA：{report.build?.cuda_toolkit ?? '—'}（arch {report.build?.cuda_architectures ?? '—'}）
                      </span>
                      <span>
                        ffmpeg {report.media?.ffmpeg ? '✓' : '✗'} · ffprobe {report.media?.ffprobe ? '✓' : '✗'}
                      </span>
                      <span>已识别 checkpoint：{report.models?.checkpoints?.length ?? 0}</span>
                    </div>
                    <details className="pt-1">
                      <summary className="cursor-pointer text-[9.5px] text-ink-3">完整报告</summary>
                      <pre className="mt-1 max-h-48 overflow-auto rounded bg-surface-0 p-2 text-[9px] leading-relaxed text-ink-3">
                        {JSON.stringify(doctor, null, 2)}
                      </pre>
                    </details>
                  </div>
                ) : (
                  <p className="text-[9.5px] text-ink-3">点击“运行诊断”检查 GPU、CUDA、ffmpeg 与模型目录。</p>
                )}
              </section>
            </div>
          ) : null}

          {tab === 'dirs' ? (
            <div className="space-y-3">
              <p className="text-[9.5px] leading-relaxed text-ink-3">
                这里设置的是 Host 实际使用的文件目录。tela 通过 <code>TELA_MODELS</code> 读取模型目录；
                ffmpeg/ffprobe 会先在“ffmpeg 目录”查找，再在 tela.exe 同目录查找。
              </p>
              {(
                [
                  ['engineDir', '引擎目录（包含 bin/tela.exe）', status?.dirs.engineDir],
                  ['telaExe', 'tela.exe（可选，留空自动探测）', status?.dirs.telaExe],
                  ['modelsDir', '模型目录（TELA_MODELS）', status?.dirs.modelsDir],
                  ['ffmpegDir', 'ffmpeg 目录（可选，留空随 tela.exe 同目录）', status?.dirs.ffmpegDir],
                  ['outputDir', '输出与日志目录', status?.dirs.outputDir],
                ] as [keyof DirForm, string, DirInfo | undefined][]
              ).map(([key, label, info]) => (
                <div key={key}>
                  <div className="mb-1 flex items-center gap-1.5">
                    <label className="text-[10px] text-ink-2" htmlFor={`dir-${key}`}>
                      {label}
                    </label>
                    {info ? (
                      <span
                        className={`text-[9px] ${info.exists || (key === 'telaExe' && !form.telaExe) || (key === 'ffmpegDir' && !form.ffmpegDir) ? 'text-success' : 'text-kind-danger'}`}
                      >
                        {key === 'telaExe' && !form.telaExe
                          ? '自动探测'
                          : key === 'ffmpegDir' && !form.ffmpegDir
                            ? '自动探测'
                            : info.exists
                              ? '✓ 存在'
                              : '✗ 不存在'}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      id={`dir-${key}`}
                      data-dir={key}
                      className={INPUT}
                      value={form[key]}
                      onChange={(event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))}
                      placeholder={key === 'telaExe' || key === 'ffmpegDir' ? '自动' : ''}
                    />
                    <button
                      type="button"
                      className="btn h-7 shrink-0 gap-1 px-2 text-[10px]"
                      onClick={() => void openPicker(key)}
                    >
                      <FolderOpen size={11} /> 浏览
                    </button>
                  </div>
                </div>
              ))}

              <div className="border-t border-line pt-2.5">
                <div className="mb-1.5 text-[10px] text-ink-3">tela serve 启动参数</div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[10px] text-ink-2" htmlFor="launch-checkpoint">
                      checkpoint（diffusion_models 下文件）
                    </label>
                    <input
                      id="launch-checkpoint"
                      className={INPUT}
                      list="installed-checkpoints"
                      value={form.checkpoint}
                      onChange={(event) => setForm((prev) => ({ ...prev, checkpoint: event.target.value }))}
                    />
                    <datalist id="installed-checkpoints">
                      {status?.installed
                        .filter((m) => m.folder === 'diffusion_models')
                        .map((m) => (
                          <option key={m.name} value={m.name} />
                        ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] text-ink-2" htmlFor="launch-encoder">
                      text encoder（text_encoders 下文件）
                    </label>
                    <input
                      id="launch-encoder"
                      className={INPUT}
                      list="installed-encoders"
                      value={form.textEncoder}
                      onChange={(event) => setForm((prev) => ({ ...prev, textEncoder: event.target.value }))}
                    />
                    <datalist id="installed-encoders">
                      {status?.installed
                        .filter((m) => m.folder === 'text_encoders')
                        .map((m) => (
                          <option key={m.name} value={m.name} />
                        ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] text-ink-2" htmlFor="launch-quant">
                      quant（逗号分隔，如 dit=w4a8,text=w4a8）
                    </label>
                    <input
                      id="launch-quant"
                      className={INPUT}
                      value={form.quant}
                      onChange={(event) => setForm((prev) => ({ ...prev, quant: event.target.value }))}
                    />
                  </div>
                  <div>
                    <div className="mb-1 flex items-center gap-1.5">
                      <label className="block text-[10px] text-ink-2" htmlFor="launch-vram">
                        vram-budget（auto 自动按显存，或 14gb / 6gb 等）
                      </label>
                      <button
                        type="button"
                        className="btn h-5 gap-1 px-1.5 text-[9px]"
                        disabled={busy !== null}
                        onClick={() => void applySuggestedVram()}
                      >
                        按本机显存推荐
                      </button>
                    </div>
                    <input
                      id="launch-vram"
                      className={INPUT}
                      value={form.vramBudget}
                      onChange={(event) => setForm((prev) => ({ ...prev, vramBudget: event.target.value }))}
                    />
                    {vramExceedsGpu && gpuTotalLabel !== null ? (
                      <p className="mt-1 text-[9px] leading-relaxed text-kind-danger">
                        当前填写 {form.vramBudget} 超过本机显存 {gpuTotalLabel} GB
                        {vramSuggestion ? `，建议改为 ${vramSuggestion}` : '，建议改为 auto'}。
                      </p>
                    ) : vramIsAuto && vramSuggestion ? (
                      <p className="mt-1 text-[9px] leading-relaxed text-ink-3">
                        启动时会按本机显存自动选择（当前推荐 {vramSuggestion}）。
                      </p>
                    ) : (
                      <p className="mt-1 text-[9px] leading-relaxed text-ink-3">
                        auto：启动 tela 前检测显卡显存并选择安全预算；显存 ≤8GB 且内存 ≥16GB 时自动把 refiner 放到主机内存。
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-2">
                  <label className="mb-1 block text-[10px] text-ink-2" htmlFor="launch-extra">
                    额外参数（空格分隔，追加到 tela serve 命令末尾）
                  </label>
                  <input
                    id="launch-extra"
                    className={INPUT}
                    value={form.extraArgs}
                    onChange={(event) => setForm((prev) => ({ ...prev, extraArgs: event.target.value }))}
                    placeholder="例如 --spark on --video-codec h264_nvenc"
                  />
                </div>
              </div>

              <div className="border-t border-line pt-2.5">
                <div className="mb-1.5 text-[10px] text-ink-3">ComfyUI 后端</div>
                <div>
                  <div className="mb-1 flex items-center gap-1.5">
                    <label className="text-[10px] text-ink-2" htmlFor="dir-comfyDir">
                      ComfyUI 目录（包含 main.py）
                    </label>
                    {status?.dirs.comfyDir ? (
                      <span className={`text-[9px] ${status.dirs.comfyDir.exists ? 'text-success' : 'text-kind-danger'}`}>
                        {status.dirs.comfyDir.exists ? '✓ 存在' : '✗ 不存在'}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      id="dir-comfyDir"
                      data-dir="comfyDir"
                      className={INPUT}
                      value={form.comfyDir}
                      onChange={(event) => setForm((prev) => ({ ...prev, comfyDir: event.target.value }))}
                    />
                    <button
                      type="button"
                      className="btn h-7 shrink-0 gap-1 px-2 text-[10px]"
                      onClick={() => void openPicker('comfyDir')}
                    >
                      <FolderOpen size={11} /> 浏览
                    </button>
                  </div>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[10px] text-ink-2" htmlFor="comfy-python">
                      Python（可选，留空自动用 .venv）
                    </label>
                    <input
                      id="comfy-python"
                      data-comfy-input="python"
                      className={INPUT}
                      value={form.comfyPython}
                      onChange={(event) => setForm((prev) => ({ ...prev, comfyPython: event.target.value }))}
                      placeholder="自动探测 .venv/Scripts/python.exe"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] text-ink-2" htmlFor="comfy-port">
                      端口（默认 8188，仅监听 127.0.0.1，由 Host 的 /comfy 同源代理访问）
                    </label>
                    <input
                      id="comfy-port"
                      data-comfy-input="port"
                      className={INPUT}
                      value={form.comfyPort}
                      onChange={(event) => setForm((prev) => ({ ...prev, comfyPort: event.target.value }))}
                    />
                  </div>
                </div>
                <div className="mt-2">
                  <label className="mb-1 block text-[10px] text-ink-2" htmlFor="comfy-extra">
                    额外参数（空格分隔，追加到 ComfyUI 启动命令末尾）
                  </label>
                  <input
                    id="comfy-extra"
                    data-comfy-input="extra"
                    className={INPUT}
                    value={form.comfyExtra}
                    onChange={(event) => setForm((prev) => ({ ...prev, comfyExtra: event.target.value }))}
                    placeholder="例如 --lowvram"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-action="save-config"
                  className="btn h-7 gap-1 px-2.5 text-[10.5px]"
                  disabled={busy !== null}
                  onClick={() => void saveDirs()}
                >
                  <Save size={11} /> 保存配置
                </button>
                <span className="text-[9.5px] text-ink-3">
                  修改目录后需要重启引擎才会生效。
                </span>
              </div>
            </div>
          ) : null}

          {tab === 'models' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[9.5px] text-ink-3">
                <span>
                  模型目录：<code className="text-ink-2">{modelsDir || '—'}</code>
                </span>
                <button
                  type="button"
                  className="btn h-5 px-1.5 text-[9px]"
                  onClick={() => void copyText(modelsDir)}
                >
                  复制目录
                </button>
                <span>磁盘剩余：{formatGb(modelsState?.freeBytes ?? status?.dirs.modelsDir.freeBytes)}</span>
                <span>已安装：{status?.installed.length ?? 0} 个文件</span>
              </div>

              <div className="rounded border border-line bg-surface-2/30 px-2 py-1.5 text-[9px] leading-relaxed text-ink-3">
                <div className="flex items-start gap-2">
                  <p className="min-w-0 flex-1">
                    本项目只是本地画布与推理调度工具，不拥有、不授权、不分发模型权重；下方清单仅记录已验证可协同工作的外部模型（兼容性参考），许可归各自权利人。
                    缺失模型请自行从模型权利人/官方仓库获取并确认许可后，将文件放入对应目标路径。
                  </p>
                  <button
                    type="button"
                    data-source-info
                    className="btn h-5 shrink-0 gap-1 px-1.5 text-[9px]"
                    onClick={() => setSourceOpen(true)}
                  >
                    <Info size={9} /> 查看来源说明
                  </button>
                </div>
              </div>

              <section>
                <div className="mb-1.5 text-[10px] text-ink-3">已安装</div>
                {(status?.installed.length ?? 0) === 0 ? (
                  <p className="text-[9.5px] text-ink-3">模型目录里还没有 .safetensors 文件。</p>
                ) : (
                  <ul className="space-y-1">
                    {status?.installed.map((m) => (
                      <li
                        key={`${m.folder}/${m.name}`}
                        className="flex items-center gap-2 rounded border border-line bg-surface-2/40 px-2 py-1"
                      >
                        <span className="w-28 shrink-0 text-[9px] text-ink-3">{m.folder}</span>
                        <span
                          className="min-w-0 flex-1 truncate text-[10px] text-ink-1"
                          title={`${m.name} · 许可：${m.license ?? '见模型仓库'}`}
                        >
                          {m.name}
                        </span>
                        <span className="shrink-0 text-[9.5px] tabular-nums text-ink-3">{formatSize(m.size)}</span>
                        <button
                          type="button"
                          className="shrink-0 rounded p-1 text-ink-3 hover:bg-kind-danger/10 hover:text-kind-danger"
                          title="删除"
                          onClick={() => void deleteModel(m.folder, m.name)}
                        >
                          <Trash2 size={11} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="space-y-2">
                {Object.entries(modelsState?.packs ?? {}).map(([packId, pack]) => {
                  const allInstalled = pack.ids.every((id) => {
                    const entry = modelsState?.models.find((m) => m.id === id)
                    return entry ? installedKeys.has(`${entry.target}/${entry.name}`) : false
                  })
                  return (
                    <div key={packId} className="rounded-md border border-line bg-surface-2/30 p-2">
                      <div className="mb-1 flex items-center gap-2">
                        <span className="text-[10.5px] text-ink-1">{pack.label}</span>
                        <span className="min-w-0 flex-1 truncate text-[9px] text-ink-3">{pack.summary}</span>
                        {allInstalled ? (
                          <span className="flex shrink-0 items-center gap-0.5 text-[9.5px] text-success">
                            <Check size={10} /> 已完整
                          </span>
                        ) : (
                          <span className="shrink-0 text-[9px] text-ink-3">兼容性参考</span>
                        )}
                      </div>
                      <ul className="space-y-1">
                        {pack.ids.map((id) => {
                          const entry = modelsState?.models.find((m) => m.id === id)
                          if (!entry) return null
                          const installed = installedKeys.has(`${entry.target}/${entry.name}`)
                          const sourceUrl = `https://huggingface.co/${entry.repo}`
                          const targetPath = modelTargetPath(entry)
                          return (
                            <li key={id} className="rounded border border-line bg-surface-0/50 px-2 py-1">
                              <div className="flex items-center gap-2">
                                <span className="w-24 shrink-0 text-[9px] text-ink-3">{entry.target}</span>
                                <span
                                  className="min-w-0 flex-1 truncate text-[10px] text-ink-1"
                                  title={`${entry.name} · 许可：${entry.license}`}
                                >
                                  {entry.label}
                                </span>
                                {installed ? (
                                  <span className="flex shrink-0 items-center gap-0.5 text-[9.5px] text-success">
                                    <Check size={10} /> 已安装
                                  </span>
                                ) : (
                                  <>
                                    <span className="shrink-0 text-[9px] tabular-nums text-ink-3">
                                      {formatSize(entry.sizeBytes)}
                                    </span>
                                    <button
                                      type="button"
                                      data-copy-path={id}
                                      className="btn h-5 shrink-0 gap-1 px-1.5 text-[9px]"
                                      title={`复制目标路径：${targetPath}`}
                                      onClick={() => void copyText(targetPath)}
                                    >
                                      <Copy size={9} /> 复制路径
                                    </button>
                                  </>
                                )}
                              </div>
                              <div
                                className="mt-0.5 truncate pl-[6.5rem] text-[8.5px] text-ink-3"
                                title={`许可：${entry.license} · 仓库：${entry.repo}`}
                              >
                                许可：{entry.license} · 仓库：
                                <a
                                  className="text-accent hover:underline"
                                  href={sourceUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  {entry.repo}
                                </a>
                              </div>
                              {!installed ? (
                                <div
                                  className="mt-0.5 truncate pl-[6.5rem] text-[8.5px] text-ink-3"
                                  title={`目标路径：${targetPath}`}
                                >
                                  目标路径：<code className="text-ink-2">{targetPath}</code>
                                </div>
                              ) : null}
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  )
                })}
              </section>
            </div>
          ) : null}

          {tab === 'logs' ? (
            <div className="flex h-full min-h-0 flex-col">
              <div className="mb-1.5 flex items-center gap-2">
                <div className="flex gap-1">
                  {(['tela', 'comfy'] as const).map((source) => (
                    <button
                      key={source}
                      type="button"
                      data-log-source={source}
                      className={`rounded px-2 py-0.5 text-[10px] ${
                        logSource === source
                          ? 'bg-accent/15 text-accent'
                          : 'text-ink-3 hover:bg-surface-2 hover:text-ink-1'
                      }`}
                      onClick={() => setLogSource(source)}
                    >
                      {source === 'tela' ? 'tela serve' : 'ComfyUI'}
                    </button>
                  ))}
                </div>
                <span className="text-[10px] text-ink-3">实时输出（SSE）</span>
                <span className="min-w-0 flex-1" />
                <button
                  type="button"
                  className="btn h-6 px-2 text-[10px]"
                  onClick={() => {
                    autoScrollRef.current = true
                    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
                  }}
                >
                  滚到底部
                </button>
                <button type="button" className="btn h-6 px-2 text-[10px]" onClick={() => setLogs([])}>
                  清屏
                </button>
              </div>
              <div
                ref={logRef}
                onScroll={(event) => {
                  const el = event.currentTarget
                  autoScrollRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
                }}
                className="min-h-0 flex-1 overflow-auto rounded-md border border-line bg-surface-0 p-2 font-mono text-[9.5px] leading-relaxed"
              >
                {logs.length === 0 ? (
                  <span className="text-ink-3">
                    暂无日志。启动 {logSource === 'comfy' ? 'ComfyUI' : 'tela'} 后这里会实时滚动输出。
                  </span>
                ) : (
                  logs.map((entry, index) => (
                    <div
                      key={`${entry.t}-${index}`}
                      className={entry.stream === 'stderr' ? 'text-kind-danger/90' : entry.stream === 'host' ? 'text-accent' : 'text-ink-2'}
                    >
                      <span className="mr-1.5 select-none text-ink-3">
                        {new Date(entry.t).toLocaleTimeString('zh-CN', { hour12: false })}
                      </span>
                      {entry.line}
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : null}

          {tab === 'lan' ? (
            <div className="space-y-3">
              <section className="rounded-md border border-line bg-surface-2/30 p-2.5">
                <div className="mb-1.5 flex items-center gap-2">
                  <span className="text-[11px] text-ink-1">局域网访问</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[9px] ${
                      status?.lan.enabled ? 'bg-success/15 text-success' : 'bg-surface-2 text-ink-3'
                    }`}
                  >
                    {status?.lan.enabled ? '已开启' : '未开启'}
                  </span>
                  <span className="min-w-0 flex-1" />
                  <button
                    type="button"
                    className="btn h-6 px-2 text-[10px]"
                    disabled={busy !== null}
                    onClick={() => void toggleLan(!status?.lan.enabled)}
                  >
                    {status?.lan.enabled ? '关闭' : '开启'}
                  </button>
                  <button
                    type="button"
                    className="btn h-6 px-2 text-[10px]"
                    disabled={busy !== null}
                    onClick={() => void regenerateToken()}
                  >
                    重新生成令牌
                  </button>
                </div>
                <p className="text-[9.5px] leading-relaxed text-ink-3">
                  开启后 Host 监听 0.0.0.0：静态页面可加载，但 API、<code>/tela/*</code>、<code>/comfy/*</code> 与{' '}
                  <code>/v1/*</code> 都需要访问令牌。tela 与 ComfyUI 仍只监听 127.0.0.1，由 Host 同源代理。
                  关闭时只监听 127.0.0.1。
                </p>
              </section>

              {status?.lan.enabled ? (
                <>
                  <section className="rounded-md border border-line bg-surface-2/30 p-2.5">
                    <div className="mb-1 text-[10px] text-ink-2">访问令牌</div>
                    <div className="flex gap-1.5">
                      <input className={INPUT} readOnly value={status.lan.token} />
                      <button
                        type="button"
                        className="btn h-7 shrink-0 gap-1 px-2 text-[10px]"
                        onClick={() => void copyText(status.lan.token)}
                      >
                        <Copy size={10} /> 复制
                      </button>
                    </div>
                    <p className="mt-1 text-[9px] text-ink-3">
                      首次在局域网电脑打开页面时，在“引擎与目录”弹窗顶部填入该令牌即可（浏览器会记住）。
                    </p>
                  </section>

                  <section className="rounded-md border border-line bg-surface-2/30 p-2.5">
                    <div className="mb-1 text-[10px] text-ink-2">访问地址</div>
                    {status.lan.urls.length === 0 ? (
                      <p className="text-[9.5px] text-ink-3">未检测到局域网 IPv4 地址。</p>
                    ) : (
                      <ul className="space-y-1">
                        {status.lan.urls.map((url) => (
                          <li key={url} className="flex items-center gap-2">
                            <code className="flex-1 rounded bg-surface-0 px-1.5 py-0.5 text-[10px] text-ink-1">
                              {url}
                            </code>
                            <button
                              type="button"
                              className="btn h-6 gap-1 px-2 text-[10px]"
                              onClick={() => void copyText(url)}
                            >
                              <Copy size={10} /> 复制
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <section className="rounded-md border border-line bg-surface-2/30 p-2.5">
                    <div className="mb-1 flex items-center gap-2">
                      <span className="text-[10px] text-ink-2">OpenAI 兼容子集 API（供局域网脚本调用）</span>
                      <button
                        type="button"
                        className="btn h-6 gap-1 px-2 text-[10px]"
                        onClick={() =>
                          void copyText(
                            `http://${status.lan.urls[0]?.replace(/^http:\/\//, '') ?? '<主机IP>:' + status.host.port}/v1`,
                          )
                        }
                      >
                        <Copy size={10} /> 复制 Base URL
                      </button>
                    </div>
                    <pre className="overflow-auto rounded bg-surface-0 p-2 text-[9px] leading-relaxed text-ink-3">
{`BASE=http://${status.lan.urls[0]?.replace(/^http:\/\//, '') ?? '<主机IP>:' + status.host.port}/v1
TOKEN=${status.lan.token}

curl $BASE/models -H "Authorization: Bearer $TOKEN"
curl -X POST $BASE/videos -H "Authorization: Bearer $TOKEN" \\
  -F "prompt=..." -F "image=@ref.png" -F "frames=73"`}
                    </pre>
                    <p className="mt-1 text-[9px] leading-relaxed text-ink-3">
                      令牌通过 <code>Authorization: Bearer &lt;token&gt;</code> 或 <code>x-scenvo-token</code> 传递
                      （日志 SSE 与 <code>/comfy/ws</code> 使用 <code>?token=</code>）。{' '}
                      <code>/v1/*</code> 仅实现 <code>/models</code>、<code>/videos</code>、<code>/images/*</code>{' '}
                      子集，不是完整 OpenAI API。tela 的 API Key 只保存在 Host 配置中，由 Host 代理注入，
                      不会出现在页面状态或启动日志中。局域网为明文 HTTP，请只在可信网络中使用。
                    </p>
                  </section>
                </>
              ) : (
                <p className="text-[9.5px] text-ink-3">未开启时，其他机器无法访问本机的画布与 /v1 接口。</p>
              )}
            </div>
          ) : null}
        </div>

        {sourceOpen ? (
          <div
            className="absolute inset-0 z-20 flex items-center justify-center bg-black/40"
            onClick={() => setSourceOpen(false)}
            role="presentation"
          >
            <div
              data-source-dialog
              className="flex max-h-[82vh] w-[680px] max-w-[92vw] flex-col overflow-hidden rounded-md border border-line bg-surface-1 shadow-panel"
              onClick={(event) => event.stopPropagation()}
              role="dialog"
              aria-label="模型来源说明"
            >
              <header className="flex items-center gap-2 border-b border-line px-3 py-2">
                <Info size={13} className="text-accent" />
                <span className="text-[11px] text-ink-1">模型来源说明</span>
                <span className="min-w-0 flex-1" />
                <button
                  type="button"
                  className="rounded p-1 text-ink-3 hover:bg-surface-2 hover:text-ink-1"
                  onClick={() => setSourceOpen(false)}
                  aria-label="关闭来源说明"
                >
                  <X size={13} />
                </button>
              </header>
              <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-2.5 text-[10px] leading-relaxed text-ink-2">
                <p>
                  Scenvo-tela 只是本地画布与推理调度工具：本项目不拥有、不授权、不分发、不托管任何模型权重，模型权重及其许可条件归各自权利人所有。
                </p>
                <p>
                  下方清单仅记录本项目在特定本地环境（如 tela 0.5.25、ComfyUI 0.49.0、Windows + NVIDIA CUDA，2026-12）验证过可协同工作的外部模型文件，属于兼容性参考，不代表推荐、背书、持续可用保证或对任何用途的授权；仓库名称与文件名仅作为兼容性标识。
                </p>
                <p>
                  开源版不提供模型下载能力，也不提供许可确认或绕过方式。请自行从模型权利人/官方仓库获取权重，并自行确认其许可是否允许你的用途；许可标签为尽力整理，仅供参考，不构成法律意见。
                </p>
                <div className="border-t border-line pt-2">
                  <div className="mb-1 text-[10px] text-ink-1">兼容性清单中的来源（仅供查找）</div>
                  {sourceRepos.length === 0 ? (
                    <p className="text-[9.5px] text-ink-3">模型清单加载中或为空。</p>
                  ) : (
                    <ul className="space-y-1">
                      {sourceRepos.map((m) => (
                        <li key={`${m.repo}|${m.license}`} className="flex items-center gap-2">
                          <a
                            className="min-w-0 flex-1 truncate text-[10px] text-accent hover:underline"
                            href={`https://huggingface.co/${m.repo}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {m.repo}
                          </a>
                          <span className="shrink-0 text-[9px] text-ink-3">许可：{m.license}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
              <footer className="flex items-center justify-end border-t border-line px-3 py-2">
                <button
                  type="button"
                  className="btn h-7 px-2.5 text-[10.5px]"
                  onClick={() => setSourceOpen(false)}
                >
                  关闭
                </button>
              </footer>
            </div>
          </div>
        ) : null}

        {picker ? (
          <div
            className="absolute inset-0 z-10 flex items-center justify-center bg-black/40"
            onClick={() => setPicker(null)}
            role="presentation"
          >
            <div
              className="flex h-[420px] w-[520px] flex-col overflow-hidden rounded-md border border-line bg-surface-1 shadow-panel"
              onClick={(event) => event.stopPropagation()}
              role="dialog"
              aria-label="选择目录"
            >
              <header className="flex items-center gap-2 border-b border-line px-3 py-2">
                <FolderOpen size={13} className="text-accent" />
                <span className="text-[11px] text-ink-1">选择目录</span>
                <span className="min-w-0 flex-1" />
                <button
                  type="button"
                  className="rounded p-1 text-ink-3 hover:bg-surface-2 hover:text-ink-1"
                  onClick={() => setPicker(null)}
                >
                  <X size={13} />
                </button>
              </header>
              <div className="flex items-center gap-1.5 border-b border-line px-3 py-1.5 text-[9.5px] text-ink-3">
                <code className="min-w-0 flex-1 truncate text-ink-2">{picker.path || '（选择磁盘）'}</code>
                {picker.parent ? (
                  <button
                    type="button"
                    className="btn h-6 px-2 text-[10px]"
                    onClick={() => void navPicker(picker.parent!)}
                  >
                    上一级
                  </button>
                ) : null}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
                {picker.drives.length > 0 ? (
                  <div className="mb-1.5 flex flex-wrap gap-1">
                    {picker.drives.map((drive) => (
                      <button
                        key={drive}
                        type="button"
                        className="btn h-6 px-2 text-[10px]"
                        onClick={() => void navPicker(drive)}
                      >
                        {drive}
                      </button>
                    ))}
                  </div>
                ) : null}
                <ul className="space-y-0.5">
                  {picker.dirs.map((dir) => (
                    <li key={dir.path}>
                      <button
                        type="button"
                        className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[10.5px] text-ink-2 hover:bg-surface-2 hover:text-ink-1"
                        onClick={() => void navPicker(dir.path)}
                      >
                        <FolderOpen size={12} className="shrink-0 text-ink-3" />
                        <span className="truncate">{dir.name}</span>
                      </button>
                    </li>
                  ))}
                  {picker.dirs.length === 0 && picker.drives.length === 0 ? (
                    <li className="px-2 py-2 text-[10px] text-ink-3">此目录没有子文件夹</li>
                  ) : null}
                </ul>
              </div>
              <footer className="flex items-center gap-2 border-t border-line px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-[9.5px] text-ink-3">
                  将写入：{picker.target}
                </span>
                <button type="button" className="btn h-7 px-2.5 text-[10.5px]" onClick={() => setPicker(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn h-7 px-2.5 text-[10.5px]"
                  disabled={!picker.path}
                  onClick={choosePicker}
                >
                  选择当前目录
                </button>
              </footer>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
