/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Scenvo Lab — the test environment.
 *
 * A separate entry point that reuses the real canvas but starts from generated
 * fixtures instead of the user's projects. It exists so that a UI change can be
 * reviewed against every node type and two hundred nodes without touching real
 * work, and so that the document invariants can be asserted in the browser the
 * app actually runs in.
 */

import {
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  FlaskConical,
  Languages,
  Loader2,
  Moon,
  Play,
  Sun,
  XCircle,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import type { ScenvoDocument } from '@scenvo/core'

import { Canvas } from '@/components/Canvas'
import { StatusBar } from '@/components/StatusBar'
import { Toasts } from '@/components/Toasts'
import { FIXTURES } from './fixtures'
import { runChecks, type CheckRun } from './checks'
import { useCanvasStore } from '@/store/canvasStore'
import { applyTheme, useI18n, useUiStore } from '@/store/uiStore'

export function Lab() {
  const { t, locale, setLocale } = useI18n()
  const theme = useUiStore((s) => s.theme)
  const toggleTheme = useUiStore((s) => s.toggleTheme)
  const pushToast = useUiStore((s) => s.pushToast)

  const [busy, setBusy] = useState<string | null>(null)
  const [runs, setRuns] = useState<CheckRun[] | null>(null)
  const [elapsed, setElapsed] = useState<number | null>(null)

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  // The lab starts on its own fixture rather than the user's last project, and
  // keeps it in memory: opening the lab neither changes what the workbench will
  // restore nor writes a fixture into the project library.
  useEffect(() => {
    const doc = FIXTURES[FIXTURES.length - 1]?.build()
    if (doc) useCanvasStore.getState().loadDocument(doc, null)
  }, [])

  const generate = useCallback(
    async (fixtureId: string) => {
      const fixture = FIXTURES.find((f) => f.id === fixtureId)
      if (!fixture) return

      setBusy(fixtureId)
      try {
        // Give the spinner a frame to paint before the synchronous build blocks
        // the main thread, which it will for the 200-node fixture.
        await new Promise((resolve) => setTimeout(resolve, 30))

        const started = performance.now()
        const doc: ScenvoDocument = fixture.build()
        const buildMs = Math.round(performance.now() - started)

        useCanvasStore.getState().loadDocument(doc, null)

        // Frame the whole fixture. Without this a large project opens at its
        // saved zoom and most nodes stay outside the viewport, which is
        // confusing when the point is to review them all.
        window.setTimeout(() => {
          void useUiStore.getState().flowApi?.fitView({ padding: 0.12, duration: 260 })
        }, 120)

        pushToast(
          `${doc.meta.name} · ${doc.nodes.length} 节点 / ${doc.edges.length} 连线 · 构建 ${buildMs}ms`,
          'success',
        )
      } catch (error) {
        pushToast(`生成失败：${(error as Error).message}`, 'error')
      } finally {
        setBusy(null)
      }
    },
    [pushToast],
  )

  const checks = useCallback(() => {
    setBusy('checks')
    setTimeout(() => {
      const started = performance.now()
      const result = runChecks()
      setRuns(result)
      setElapsed(Math.round(performance.now() - started))
      setBusy(null)
    }, 30)
  }, [])

  const totals = runs
    ? runs.reduce(
        (acc, run) => {
          for (const result of run.results) {
            acc.total += 1
            if (result.passed) acc.passed += 1
          }
          return acc
        },
        { passed: 0, total: 0 },
      )
    : null

  return (
    <div className="flex h-full flex-col overflow-hidden bg-surface-0">
      {/* Header ---------------------------------------------------------- */}
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface-1 px-2.5">
        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-kind-script/15">
          <FlaskConical size={13} className="text-kind-script" />
        </div>

        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <span className="text-[13px] font-medium text-ink-1">{t('lab.title')}</span>
            <span className="hidden text-2xs text-ink-3 sm:inline">{t('lab.subtitle')}</span>
          </div>
        </div>

        <div className="flex-1" />

        <a
          href="./index.html"
          className="btn h-7 gap-1 text-2xs"
          title={t('lab.backToApp')}
        >
          <ArrowLeft size={13} />
          {t('lab.backToApp')}
        </a>

        <div className="divider-x" />

        <button
          type="button"
          className="btn h-7 w-7 justify-center px-0"
          onClick={toggleTheme}
          title={t('action.theme')}
          aria-label={t('action.theme')}
        >
          {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
        </button>
        <button
          type="button"
          className="btn h-7 gap-1 px-1.5 text-2xs"
          onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
          title={t('action.language')}
          aria-label={t('action.language')}
        >
          <Languages size={13} />
          {locale === 'zh' ? '中' : 'EN'}
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Controls ----------------------------------------------------- */}
        <aside className="flex w-[268px] shrink-0 flex-col border-r border-line bg-surface-1">
          <div className="nowheel min-h-0 flex-1 overflow-y-auto scrollbar-thin p-2.5">
            {/* Fixtures ------------------------------------------------- */}
            <SectionLabel>{t('lab.generators')}</SectionLabel>

            <div className="mt-1.5 space-y-1.5">
              {FIXTURES.map((fixture) => (
                <button
                  key={fixture.id}
                  type="button"
                  data-fixture={fixture.id}
                  className="group w-full rounded-lg border border-line bg-surface-2/40 px-2.5 py-2
                    text-left transition-colors hover:border-line-strong hover:bg-surface-2
                    disabled:opacity-50"
                  disabled={busy !== null}
                  onClick={() => void generate(fixture.id)}
                >
                  <span className="flex items-center gap-1.5">
                    {busy === fixture.id ? (
                      <Loader2 size={12} className="animate-spin text-accent" />
                    ) : (
                      <Play size={12} className="text-ink-3 group-hover:text-accent" />
                    )}
                    <span className="flex-1 text-[11.5px] font-medium text-ink-1">
                      {t(fixture.labelKey)}
                    </span>
                  </span>
                  <span className="mt-1 block text-2xs leading-relaxed text-ink-3">
                    {t(fixture.hintKey)}
                  </span>
                </button>
              ))}
            </div>

            {/* Self-check ----------------------------------------------- */}
            <div className="mt-3 border-t border-line pt-3">
              <SectionLabel>{t('lab.checks')}</SectionLabel>

              <button
                type="button"
                data-action="run-checks"
                className="mt-1.5 flex h-7 w-full items-center justify-center gap-1.5 rounded-md
                  border border-line text-[11.5px] text-ink-2 transition-colors
                  hover:border-accent/60 hover:bg-accent/10 hover:text-accent
                  disabled:opacity-50"
                disabled={busy !== null}
                onClick={checks}
              >
                {busy === 'checks' ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <BarChart3 size={12} />
                )}
                {t('lab.runChecks')}
              </button>

              {totals ? (
                <div className="mt-2 rounded-md bg-surface-2 px-2 py-1.5">
                  <div className="flex items-baseline justify-between">
                    <span className="text-2xs text-ink-3">{elapsed}ms</span>
                    <span
                      className={`text-[11.5px] font-medium ${
                        totals.passed === totals.total ? 'text-kind-script' : 'text-kind-danger'
                      }`}
                    >
                      {t('lab.checksPassed', {
                        passed: totals.passed,
                        total: totals.total,
                      })}
                    </span>
                  </div>
                </div>
              ) : null}

              {runs ? (
                <div className="mt-2 space-y-2">
                  {runs.map((run) => (
                    <div key={run.fixture}>
                      <div className="flex items-center justify-between">
                        <span className="text-2xs font-medium text-ink-2">{run.fixture}</span>
                        <span className="text-2xs text-ink-3">
                          {run.results.filter((r) => r.passed).length}/{run.results.length}
                        </span>
                      </div>
                      <ul className="mt-1 space-y-0.5">
                        {run.results.map((result) => (
                          <li
                            key={result.id}
                            className="flex items-start gap-1.5"
                            title={result.detail}
                          >
                            {result.passed ? (
                              <CheckCircle2 size={10} className="mt-0.5 shrink-0 text-kind-script" />
                            ) : (
                              <XCircle size={10} className="mt-0.5 shrink-0 text-kind-danger" />
                            )}
                            <span
                              className={`text-2xs leading-relaxed ${
                                result.passed ? 'text-ink-3' : 'text-kind-danger'
                              }`}
                            >
                              {result.label}
                              {!result.passed && result.detail ? `: ${result.detail}` : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            <p className="mt-3 border-t border-line pt-2 text-2xs leading-relaxed text-ink-3">
              {t('lab.note')}
            </p>
          </div>
        </aside>

        {/* Canvas ------------------------------------------------------- */}
        <main className="relative min-w-0 flex-1">
          <Canvas
            onUnsupportedDrop={(fileName) =>
              pushToast(`Unsupported file type: ${fileName}`, 'error')
            }
          />
          <Toasts />
        </main>
      </div>

      <StatusBar />
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-2xs font-medium uppercase tracking-wider text-ink-3">{children}</span>
  )
}
