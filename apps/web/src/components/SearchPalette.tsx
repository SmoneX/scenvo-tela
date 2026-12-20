/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Node search.
 *
 * Searches titles, text content, prompts and shot lists. Selecting a result
 * centres the canvas on the node and selects it, which is the whole point: on a
 * large graph, finding a node by eye is the slowest thing you do.
 */

import { Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import type { NodeData, ScenvoNode } from '@scenvo/core'

import { KIND_COLOR } from './nodes/NodeShell'
import { useCanvasStore } from '@/store/canvasStore'
import { useI18n, useUiStore } from '@/store/uiStore'

interface SearchResult {
  node: ScenvoNode
  /** Text that matched, shown as context. */
  snippet: string
}

/** Every searchable string a node carries, flattened. */
function searchableText(node: ScenvoNode): string {
  const parts: string[] = []
  if (node.title) parts.push(node.title)

  const data = node.data as NodeData & Record<string, unknown>

  if (typeof data.text === 'string') parts.push(data.text)
  if (typeof data.prompt === 'string') parts.push(data.prompt)
  if (typeof data.alt === 'string') parts.push(data.alt)
  if (typeof data.note === 'string') parts.push(data.note)
  if (typeof data.fileName === 'string') parts.push(data.fileName)
  if (typeof (data as { synopsis?: string }).synopsis === 'string') {
    parts.push((data as { synopsis: string }).synopsis)
  }
  if (Array.isArray((data as { shots?: unknown[] }).shots)) {
    for (const shot of (data as { shots: Record<string, unknown>[] }).shots) {
      for (const value of Object.values(shot)) {
        if (typeof value === 'string') parts.push(value)
      }
    }
  }

  return parts.join(' \n ')
}

export function SearchPalette() {
  const { t } = useI18n()
  const open = useUiStore((s) => s.searchOpen)
  const setOpen = useUiStore((s) => s.setSearchOpen)
  const setSelection = useCanvasStore((s) => s.setSelection)
  const nodes = useCanvasStore((s) => s.doc.nodes)
  const flowApi = useUiStore((s) => s.flowApi)

  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) {
      setQuery('')
      setActiveIndex(0)
      return
    }
    // Focus after the element exists.
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20)
    return () => window.clearTimeout(timer)
  }, [open])

  const results = useMemo<SearchResult[]>(() => {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) return []

    const out: SearchResult[] = []
    for (const node of nodes) {
      if (node.type === 'group') continue
      const haystack = searchableText(node)
      const index = haystack.toLowerCase().indexOf(trimmed)
      if (index === -1) continue

      const start = Math.max(0, index - 24)
      const snippet = haystack.slice(start, start + 72).replace(/\s+/g, ' ').trim()
      out.push({ node, snippet })
      if (out.length >= 40) break
    }
    return out
  }, [nodes, query])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  const jumpTo = (node: ScenvoNode) => {
    setSelection([node.id])
    setOpen(false)

    // Centre the node without changing zoom: the user wants to see it in the
    // context of its neighbours, not isolated.
    const api = flowApi
    if (api) {
      api.fitView({ padding: 0.45, duration: 260 })
    }
  }

  useEffect(() => {
    if (!open) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        return
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((i) => Math.min(i + 1, Math.max(0, results.length - 1)))
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((i) => Math.max(0, i - 1))
      }
      if (event.key === 'Enter') {
        const result = results[activeIndex]
        if (result) {
          event.preventDefault()
          jumpTo(result.node)
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, results, activeIndex, setOpen])

  if (!open) return null

  return (
    <div
      className="absolute inset-0 z-50 flex items-start justify-center bg-black/35 pt-[12vh] backdrop-blur-[1px]"
      onClick={() => setOpen(false)}
      role="presentation"
    >
      <div
        className="animate-fade-in w-[520px] overflow-hidden rounded-xl border border-line bg-surface-1 shadow-panel"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('action.search')}
      >
        <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
          <Search size={14} className="shrink-0 text-ink-3" />
          <input
            ref={inputRef}
            className="flex-1 bg-transparent text-[13px] text-ink-1 placeholder:text-ink-3"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('search.placeholder')}
            aria-label={t('action.search')}
          />
          {query ? (
            <span className="shrink-0 text-2xs text-ink-3">
              {t('search.resultCount', { count: results.length })}
            </span>
          ) : null}
          <button
            type="button"
            className="shrink-0 rounded p-1 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink-1"
            onClick={() => setOpen(false)}
            aria-label={t('help.close')}
          >
            <X size={12} />
          </button>
        </div>

        <div className="max-h-[46vh] overflow-y-auto scrollbar-thin">
          {query.trim() === '' ? (
            <p className="px-3 py-4 text-center text-[11.5px] text-ink-3">{t('search.hint')}</p>
          ) : results.length === 0 ? (
            <p className="px-3 py-4 text-center text-[11.5px] text-ink-3">{t('search.empty')}</p>
          ) : (
            results.map((result, index) => {
              const accent = KIND_COLOR[result.node.type]
              return (
                <button
                  key={result.node.id}
                  type="button"
                  className={`flex w-full items-start gap-2 px-3 py-2 text-left transition-colors ${
                    index === activeIndex ? 'bg-surface-2' : 'hover:bg-surface-2/60'
                  }`}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => jumpTo(result.node)}
                >
                  <span
                    className="mt-1 h-2 w-2 shrink-0 rounded-full"
                    style={{ background: accent }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] text-ink-1">
                      {result.node.title ?? t(`node.${result.node.type}` as never)}
                    </span>
                    <span className="mt-0.5 block truncate text-2xs text-ink-3">
                      {result.snippet}
                    </span>
                  </span>
                </button>
              )
            })
          )}
        </div>

        <div className="border-t border-line px-3 py-1.5">
          <p className="text-2xs text-ink-3">{t('search.hint')}</p>
        </div>
      </div>
    </div>
  )
}
