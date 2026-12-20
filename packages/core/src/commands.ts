/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Undo and redo.
 *
 * Scenvo uses a command stack rather than snapshots. A 200-node canvas with
 * embedded thumbnails is far too heavy to clone on every keystroke, so each
 * action registers a pair of functions that move state in and out.
 */

export interface Command {
  /** Human-readable label, surfaced in the UI and in tests. */
  label: string
  undo: () => void
  redo: () => void
  /**
   * Commands sharing a key within the coalesce window merge into one history
   * entry. Used so a burst of typing is a single undo step.
   */
  coalesceKey?: string
  timestamp: number
}

export interface HistoryState {
  canUndo: boolean
  canRedo: boolean
  undoLabel: string | null
  redoLabel: string | null
  depth: number
}

export interface HistoryOptions {
  /** Maximum number of retained commands. */
  limit?: number
  /** Window in milliseconds within which same-key commands merge. */
  coalesceWindow?: number
}

export class History {
  private undoStack: Command[] = []
  private redoStack: Command[] = []
  private readonly limit: number
  private readonly coalesceWindow: number
  private listeners = new Set<(state: HistoryState) => void>()
  /**
   * Set while undoing or redoing. Mutations triggered by replaying a command
   * must not be recorded as new commands, or undo would recurse forever.
   */
  private replaying = false

  constructor(options: HistoryOptions = {}) {
    this.limit = options.limit ?? 200
    this.coalesceWindow = options.coalesceWindow ?? 600
  }

  get isReplaying(): boolean {
    return this.replaying
  }

  /** Registers a command. No-op while a replay is in progress. */
  push(command: Omit<Command, 'timestamp'> & { timestamp?: number }): void {
    if (this.replaying) return

    const entry: Command = { ...command, timestamp: command.timestamp ?? Date.now() }
    const top = this.undoStack[this.undoStack.length - 1]

    if (
      top &&
      entry.coalesceKey !== undefined &&
      top.coalesceKey === entry.coalesceKey &&
      entry.timestamp - top.timestamp <= this.coalesceWindow
    ) {
      // Keep the original `undo` so the merge rewinds to before the burst,
      // and take the newer `redo` so redo lands on the latest state.
      this.undoStack[this.undoStack.length - 1] = {
        ...entry,
        undo: top.undo,
      }
      this.redoStack = []
      this.emit()
      return
    }

    this.undoStack.push(entry)
    if (this.undoStack.length > this.limit) this.undoStack.shift()
    this.redoStack = []
    this.emit()
  }

  undo(): boolean {
    const command = this.undoStack.pop()
    if (!command) return false

    this.replaying = true
    try {
      command.undo()
    } finally {
      this.replaying = false
    }

    this.redoStack.push(command)
    this.emit()
    return true
  }

  redo(): boolean {
    const command = this.redoStack.pop()
    if (!command) return false

    this.replaying = true
    try {
      command.redo()
    } finally {
      this.replaying = false
    }

    this.undoStack.push(command)
    this.emit()
    return true
  }

  clear(): void {
    this.undoStack = []
    this.redoStack = []
    this.emit()
  }

  getState(): HistoryState {
    const undoTop = this.undoStack[this.undoStack.length - 1]
    const redoTop = this.redoStack[this.redoStack.length - 1]
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: undoTop?.label ?? null,
      redoLabel: redoTop?.label ?? null,
      depth: this.undoStack.length,
    }
  }

  subscribe(listener: (state: HistoryState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    const state = this.getState()
    for (const listener of this.listeners) listener(state)
  }
}
