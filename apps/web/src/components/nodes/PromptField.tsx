/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Prompt box shared by the generating nodes.
 *
 * A fixed two-line box forces a scrollbar on the very prompts these models
 * reward — a shot, a camera move, a sound clause, then references. Growing up to
 * a cap keeps a long prompt readable without letting one panel swallow the
 * screen; the expand control raises that cap, for the times a prompt is a
 * paragraph and not a line.
 *
 * `@` opens the references wired into the node, and a token carries a thumbnail
 * of what it points at. That thumbnail is display only: copy writes plain text,
 * cut and paste only move text, and the value handed to generation is the
 * editor's `textContent`, so a picture can never leak into the prompt.
 */

import { ChevronsUpDown, Maximize2 } from 'lucide-react'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'

import type { NodeReference } from '@/lib/references'
import { useI18n } from '@/store/uiStore'

import { RefThumb } from './MediaChrome'

/** Which node's colour the editor and its list wear. */
export type PromptKind = 'video' | 'image'

const TONE: Record<PromptKind, { token: string; focus: string; active: string }> = {
  video: {
    token: 'bg-kind-video/10 text-kind-video',
    focus: 'focus:border-kind-video/70',
    active: 'bg-kind-video/15',
  },
  image: {
    token: 'bg-kind-image/10 text-kind-image',
    focus: 'focus:border-kind-image/70',
    active: 'bg-kind-image/15',
  },
}

/**
 * The `@` query the caret is inside, if any.
 *
 * Only the character immediately before the `@` is consulted, and it is not
 * consulted at all: the query opens after a space, after a comma, and directly
 * after a Chinese character. Requiring whitespace made `一只猫@` — the way people
 * actually type in Chinese, where a space costs a mode switch — silently do
 * nothing.
 */
function mentionAtCaret(before: string): { start: number; query: string } | null {
  const at = before.lastIndexOf('@')
  if (at < 0) return null

  const query = before.slice(at + 1)
  // A second `@`, a space or a newline ends the query: one token is being typed.
  if (/[\s@]/.test(query)) return null

  return { start: at, query }
}

/** Tokens present in the prompt, longest first so `@图片10` is not cut short. */
function tokenPattern(references: NodeReference[]): RegExp | null {
  const tokens = [...new Set(references.map((ref) => ref.token))]
  if (tokens.length === 0) return null

  const escaped = tokens
    .sort((a, b) => b.length - a.length)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`(${escaped.join('|')})`, 'g')
}

/**
 * A token and its thumbnail as one atomic piece of the prompt.
 *
 * `contentEditable = false` makes the pair behave like a single character for
 * the caret and for Backspace. The thumbnail is an `<img>`, which contributes
 * nothing to `textContent`, so the editor still serializes to exactly the text
 * the prompt carries — the picture is decoration, never input.
 */
function tokenSpan(reference: NodeReference, kind: PromptKind): HTMLSpanElement {
  const span = document.createElement('span')
  span.contentEditable = 'false'
  span.dataset.refToken = reference.token
  span.className = `inline-flex items-center gap-1 rounded px-0.5 ${TONE[kind].token}`
  span.append(reference.token)

  if (reference.kind === 'image' && reference.previewUrl) {
    const image = document.createElement('img')
    image.src = reference.previewUrl
    image.alt = ''
    image.draggable = false
    image.className = 'h-[13px] w-[13px] rounded-[2px] object-cover'
    span.appendChild(image)
  }

  return span
}

/** Rewrites the editor's contents from plain text, token spans included. */
function renderPrompt(
  editor: HTMLElement,
  value: string,
  references: NodeReference[],
  kind: PromptKind,
): void {
  const byToken = new Map(references.map((ref) => [ref.token, ref]))
  const pattern = tokenPattern(references)
  const parts = pattern ? value.split(pattern) : [value]

  editor.replaceChildren()
  for (const part of parts) {
    if (!part) continue
    const reference = byToken.get(part)
    if (reference) editor.appendChild(tokenSpan(reference, kind))
    else editor.append(part)
  }
}

/** Plain-text offset of the caret inside `editor`, or null when it is outside. */
function caretOffset(editor: HTMLElement): number | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null

  const range = selection.getRangeAt(0)
  if (!editor.contains(range.startContainer)) return null

  const before = range.cloneRange()
  before.selectNodeContents(editor)
  before.setEnd(range.startContainer, range.startOffset)
  return before.toString().length
}

function placeCaret(editor: HTMLElement, offset: number): void {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
  let remaining = offset
  let target: Text | null = null
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (remaining <= node.data.length) {
      target = node
      break
    }
    remaining -= node.data.length
  }

  const range = document.createRange()
  if (target) range.setStart(target, Math.min(remaining, target.data.length))
  else {
    range.selectNodeContents(editor)
    range.collapse(false)
  }
  range.collapse(true)

  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

/** Text of the current selection, or null when it is not inside `editor`. */
function selectionText(editor: HTMLElement | null): string | null {
  if (!editor) return null
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null

  const range = selection.getRangeAt(0)
  if (!editor.contains(range.commonAncestorContainer)) return null
  return range.toString()
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function PromptField({
  kind,
  label,
  ariaLabel,
  placeholder,
  value,
  references,
  expanded,
  onToggleExpanded,
  onChange,
}: {
  kind: PromptKind
  label: ReactNode
  ariaLabel: string
  placeholder: string
  value: string
  references: NodeReference[]
  expanded: boolean
  onToggleExpanded: () => void
  onChange: (value: string) => void
}) {
  const { t } = useI18n()
  const area = useRef<HTMLDivElement | null>(null)
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null)
  const [active, setActive] = useState(0)
  const [anchor, setAnchor] = useState<MentionAnchor | null>(null)
  const tone = TONE[kind]

  // The last text this editor emitted, and the reference set it rendered with.
  // `references` is rebuilt on every store change, so its identity says nothing
  // about the thumbnails; a signature does.
  const emitted = useRef<string | null>(null)
  const renderedRefs = useRef<string | null>(null)
  const refsKey = useMemo(
    () => references.map((ref) => `${ref.token}|${ref.kind}|${ref.previewUrl ?? ''}`).join(','),
    [references],
  )

  useEffect(() => {
    const element = area.current
    if (!element) return
    // Typing already changed the DOM; rebuilding here would send the caret back
    // to the start. Only external edits and reference changes re-render.
    if (value === emitted.current && refsKey === renderedRefs.current) return

    renderPrompt(element, value, references, kind)
    emitted.current = value
    renderedRefs.current = refsKey
  }, [value, references, kind, refsKey])

  // Collapsed the box follows its content up to 168px (about nine lines) and
  // then scrolls. Expanded it takes a fixed paragraph height, whether or not the
  // text already fills it — that is the room the button is asking for.
  useEffect(() => {
    const element = area.current
    if (!element) return

    if (expanded) {
      element.style.height = '320px'
      return
    }

    element.style.height = 'auto'
    element.style.height = `${Math.min(168, Math.max(46, element.scrollHeight))}px`
  }, [value, expanded])

  /**
   * Places the suggestion list in viewport coordinates.
   *
   * The list is rendered through a portal, so it is not clipped by the node's
   * `overflow-hidden` box and not scaled by the canvas transform. That clipping
   * was the whole bug: the prompt sits at the bottom of a video node, so a list
   * anchored under it fell outside the node and its lower half simply vanished —
   * and expanding the prompt pushed it further out of reach instead of giving it
   * more room.
   *
   * Placement flips above the field when there is no usable space below, and the
   * height is capped to whatever room exists so the list can always be scrolled
   * to its end rather than being cut off.
   */
  useEffect(() => {
    if (!mention) {
      setAnchor(null)
      return
    }

    const measure = () => {
      const element = area.current
      if (!element) return
      const rect = element.getBoundingClientRect()
      const width = Math.min(Math.max(rect.width, 236), window.innerWidth - 16)
      const left = Math.min(Math.max(rect.left, 8), window.innerWidth - width - 8)
      const below = window.innerHeight - rect.bottom - GAP - 8
      const above = rect.top - GAP - 8
      // Below the field by default — that is where the eye already is — unless
      // there is not enough room for even a couple of rows.
      const placement: 'below' | 'above' = below >= MIN_LIST_ROOM || below >= above ? 'below' : 'above'
      const space = placement === 'below' ? below : above

      setAnchor({
        left,
        width,
        placement,
        maxHeight: Math.max(MIN_LIST_ROOM, Math.min(MAX_LIST_HEIGHT, space)),
        top: placement === 'below' ? rect.bottom + GAP : undefined,
        bottom: placement === 'above' ? window.innerHeight - rect.top + GAP : undefined,
      })
    }

    measure()
    window.addEventListener('resize', measure)
    // Capture phase: the canvas scrolls its own pane, and a bubbling listener
    // would never hear about it. `wheel` is there for zooming: the list is
    // positioned in viewport coordinates, so a zoom that is not followed by a
    // re-measure leaves it floating away from the field it belongs to.
    window.addEventListener('scroll', measure, true)
    window.addEventListener('wheel', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
      window.removeEventListener('wheel', measure, true)
    }
  }, [mention])

  const matches = useMemo(() => {
    if (!mention) return []
    const query = mention.query.toLowerCase()
    if (!query) return references
    return references.filter(
      (ref) => ref.token.toLowerCase().includes(query) || ref.label.toLowerCase().includes(query),
    )
  }, [mention, references])

  /**
   * The plain text the editor holds. `textContent` ignores token thumbnails by
   * construction, which is what keeps the value copy- and generation-safe.
   */
  const handleInput = () => {
    const element = area.current
    if (!element) return

    const next = element.textContent ?? ''
    emitted.current = next
    onChange(next)

    const offset = caretOffset(element)
    setActive(0)
    setMention(offset === null ? null : mentionAtCaret(next.slice(0, offset)))
  }

  /** Inserts plain text at the caret without letting the browser add markup. */
  const insertPlainText = (text: string) => {
    const element = area.current
    if (!element) return

    element.focus()
    const selection = window.getSelection()
    const range =
      selection && selection.rangeCount > 0 && element.contains(selection.getRangeAt(0).startContainer)
        ? selection.getRangeAt(0)
        : null

    if (range && selection) {
      range.deleteContents()
      const node = document.createTextNode(text)
      range.insertNode(node)
      range.setStartAfter(node)
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
    } else {
      element.append(text)
      placeCaret(element, (element.textContent ?? '').length)
    }

    handleInput()
  }

  const insert = (ref: NodeReference) => {
    const element = area.current
    const end = mention ? mention.start + 1 + mention.query.length : value.length
    const start = mention?.start ?? end
    const next = `${value.slice(0, start)}${ref.token} ${value.slice(end)}`

    setMention(null)
    if (!element) {
      onChange(next)
      return
    }

    // Rebuilt rather than patched: the typed `@query` has to disappear together
    // with the token taking its place, and one render keeps both consistent.
    renderPrompt(element, next, references, kind)
    emitted.current = next
    renderedRefs.current = refsKey

    const caret = start + ref.token.length + 1
    requestAnimationFrame(() => {
      element.focus()
      placeCaret(element, caret)
    })
    onChange(next)
  }

  return (
    <div className="relative">
      <div className="mb-1 flex shrink-0 items-center justify-between">
        <span className="text-[9px] uppercase tracking-wider text-ink-3">{label}</span>
        <button
          type="button"
          data-action={`${kind}-prompt-expand`}
          aria-expanded={expanded}
          className="nodrag flex h-4 items-center gap-0.5 rounded px-1 text-[9px] text-ink-3
            transition-colors hover:bg-surface-2 hover:text-ink-1"
          onClick={onToggleExpanded}
          title={expanded ? t('video.promptCollapse') : t('video.promptExpand')}
        >
          {expanded ? <ChevronsUpDown size={10} /> : <Maximize2 size={10} />}
          {expanded ? t('video.promptCollapse') : t('video.promptExpand')}
        </button>
      </div>
      <div className="relative">
        <div
          ref={area}
          {...(kind === 'image' ? { 'data-image-prompt': true } : { 'data-video-prompt': true })}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          spellCheck={false}
          className={`nodrag nowheel min-h-[46px] w-full overflow-y-auto whitespace-pre-wrap
            break-words rounded border border-line bg-surface-2/40 px-2 py-1 text-[11px]
            leading-snug text-ink-1 outline-none ${tone.focus}`}
          onInput={handleInput}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Escape') {
              if (mention) {
                event.preventDefault()
                setMention(null)
              }
              return
            }
            if (mention && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault()
              if (matches.length === 0) return
              const delta = event.key === 'ArrowDown' ? 1 : -1
              setActive((current) => (current + delta + matches.length) % matches.length)
              return
            }
            if (event.key === 'Tab' && mention) {
              const target = matches[active]
              if (target) {
                event.preventDefault()
                insert(target)
              }
              return
            }
            if (event.key === 'Enter') {
              const target = mention ? matches[active] : undefined
              if (target) {
                event.preventDefault()
                insert(target)
                return
              }
              // A plain newline: the browser's own Enter would wrap the line in
              // a <div>, which `textContent` then loses.
              event.preventDefault()
              if (mention) setMention(null)
              insertPlainText('\n')
            }
          }}
          onCopy={(event) => {
            const text = selectionText(area.current)
            if (text === null) return
            event.clipboardData.setData('text/plain', text)
            event.clipboardData.setData('text/html', escapeHtml(text).replace(/\n/g, '<br>'))
            event.preventDefault()
          }}
          onCut={(event) => {
            const text = selectionText(area.current)
            if (text === null) return
            event.clipboardData.setData('text/plain', text)
            event.clipboardData.setData('text/html', escapeHtml(text).replace(/\n/g, '<br>'))
            event.preventDefault()
            window.getSelection()?.deleteFromDocument()
            handleInput()
          }}
          onPaste={(event) => {
            event.preventDefault()
            const text = event.clipboardData.getData('text/plain')
            if (text) insertPlainText(text.replace(/\r\n/g, '\n'))
          }}
          // A file dropped here belongs to the node, not to the prompt: let the
          // event bubble to the drop target but keep the browser from pasting
          // an image into the text.
          onDrop={(event) => event.preventDefault()}
        />
        {value ? null : (
          <span className="pointer-events-none absolute left-2 top-1 text-[11px] leading-snug text-ink-3">
            {placeholder}
          </span>
        )}
      </div>

      {mention && matches.length > 0 && anchor
        ? createPortal(
            <ul
              data-mention-list
              data-mention-placement={anchor.placement}
              className="fixed z-[80] grid gap-0.5 overflow-y-auto overscroll-contain rounded
                border border-line bg-surface-1 p-1 shadow-float"
              style={{
                left: anchor.left,
                width: anchor.width,
                top: anchor.top,
                bottom: anchor.bottom,
                maxHeight: anchor.maxHeight,
                // Several chips per row. A single column of full-width rows made
                // a four-item list taller than the space it had, which is what
                // turned a short menu into a scroll box.
                gridTemplateColumns: 'repeat(auto-fill, minmax(104px, 1fr))',
                alignContent: 'start',
              }}
            >
              {matches.map((ref, index) => (
                <li key={`${ref.nodeId}-${ref.token}`} className="min-w-0">
                  <button
                    type="button"
                    data-mention={`${ref.kind}${ref.index}`}
                    title={`${ref.token} · ${ref.title}`}
                    className={`flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left
                      transition-colors ${index === active ? tone.active : 'hover:bg-surface-2'}`}
                    // Pointer down, not click: blurring the textarea first would
                    // close the list before the click ever lands.
                    onPointerDown={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      insert(ref)
                    }}
                  >
                    <RefThumb reference={ref} size={18} />
                    <span className="min-w-0 flex-1 truncate text-[10.5px] text-ink-1">
                      {ref.token}
                    </span>
                  </button>
                </li>
              ))}
            </ul>,
            document.body,
          )
        : null}
    </div>
  )
}

/** Space between the prompt field and its suggestion list. */
const GAP = 4

/** Enough of the list to show two rows; below this it flips above the field. */
const MIN_LIST_ROOM = 96

/** Past this the list scrolls: a reference menu is not a document. */
const MAX_LIST_HEIGHT = 248

interface MentionAnchor {
  left: number
  width: number
  placement: 'below' | 'above'
  maxHeight: number
  top?: number
  bottom?: number
}
