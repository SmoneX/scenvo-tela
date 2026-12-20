/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shot list export.
 *
 * A shot list is the one artefact from Scenvo that has to leave the tool: it
 * goes into a call sheet, a spreadsheet or a client deck. CSV and Markdown cover
 * those two destinations without adding a dependency.
 */

import type { ScriptNodeData, Shot } from '@scenvo/core'

const COLUMNS: { key: keyof Shot; label: string }[] = [
  { key: 'number', label: 'Shot' },
  { key: 'scene', label: 'Scene' },
  { key: 'shotSize', label: 'Size' },
  { key: 'cameraMove', label: 'Move' },
  { key: 'description', label: 'Frame' },
  { key: 'dialogue', label: 'Dialogue' },
  { key: 'duration', label: 'Seconds' },
]

/**
 * Escapes a field for CSV.
 *
 * A leading `=`, `+`, `-` or `@` is prefixed with a single quote. Spreadsheets
 * treat those as formulas, so a shot description beginning with `=` would
 * execute on open — a real hazard when a document is shared.
 */
function csvField(value: string | number): string {
  const text = String(value ?? '')
  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text

  if (/[",\n\r]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`
  }
  return guarded
}

export function shotsToCsv(data: ScriptNodeData): string {
  const header = COLUMNS.map((column) => csvField(column.label)).join(',')
  const rows = data.shots.map((shot) =>
    COLUMNS.map((column) => csvField(shot[column.key] ?? '')).join(','),
  )

  // A BOM keeps Excel on Windows from misreading UTF-8 as the local codepage,
  // which mangles Chinese dialogue.
  return `\ufeff${[header, ...rows].join('\r\n')}\r\n`
}

export function shotsToMarkdown(data: ScriptNodeData, title = 'Shot list'): string {
  const lines: string[] = [`# ${title}`, '']

  if (data.synopsis.trim()) {
    lines.push(`> ${data.synopsis.trim()}`, '')
  }

  const total = data.shots.reduce((sum, shot) => sum + (shot.duration || 0), 0)
  lines.push(`${data.shots.length} shots · ${total.toFixed(1)}s total`, '')

  lines.push('| Shot | Scene | Size | Move | Frame | Dialogue | Sec |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- |')

  for (const shot of data.shots) {
    lines.push(
      `| ${[
        shot.number,
        shot.scene,
        shot.shotSize,
        shot.cameraMove,
        shot.description,
        shot.dialogue,
        String(shot.duration),
      ]
        .map((cell) => escapePipes(String(cell ?? '')))
        .join(' | ')} |`,
    )
  }

  lines.push('')
  return lines.join('\n')
}

/** A literal pipe would break the table structure. */
function escapePipes(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ')
}
