/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * The contract each imported workflow has to satisfy.
 *
 * Validation happens twice: when the user imports a file, so a mistake is
 * reported next to the picker, and again before a run, so a graph saved by an
 * older build cannot fail halfway through an upload. Both paths use the same
 * resolver the builders use, so the contract cannot drift from the code.
 */

import { parseApiGraph, type ApiGraph } from './apiGraph'
import { resolveAnchors as resolveVideoAnchors } from './h3Workflow'
import { resolveQwenAnchors } from './qwenWorkflow'
import { resolveTtsAnchors } from './ttsWorkflow'
import type { WorkflowKind } from './workflowStore'

export function validateWorkflow(kind: WorkflowKind, value: unknown): ApiGraph {
  const graph = parseApiGraph(value)

  switch (kind) {
    case 'video':
      resolveVideoAnchors(graph)
      break
    case 'image':
      resolveQwenAnchors(graph)
      break
    case 'audio':
      resolveTtsAnchors(graph)
      break
  }

  return graph
}
