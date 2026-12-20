/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Canvas state.
 *
 * Every mutation goes through `commit`, which produces the next document with
 * immer and pushes a command onto the history stack. Structural sharing means a
 * history entry costs only the nodes that actually changed, so a deep undo stack
 * stays cheap even on a large canvas.
 */

import { produce, type Draft } from 'immer'
import { create } from 'zustand'

import { useUiStore } from './uiStore'

import {
  History,
  NODE_SPECS,
  boundsOf,
  cloneNode,
  computeLayout,
  createDocument,
  createEdge,
  createEmptyShot,
  createNode,
  descendants,
  fitImageNodeSize,
  fitImageNodeSizeForCrop,
  kindsCompatible,
  nextNodeName,
  normalizeAudioParams,
  normalizeImageParams,
  normalizeParams,
  pruneEdges,
  resolvePortId,
  validateConnection,
  type AudioGenerationParams,
  type AudioNodeData,
  type CropRect,
  type GenerationJob,
  type ImageEditParams,
  type ImageNodeData,
  type VideoGenerationParams,
  type NodeType,
  type Point,
  type ScenvoDocument,
  type ScenvoEdge,
  type ScenvoNode,
  type ScriptNodeData,
  type Shot,
  type Size,
  type VideoNodeData,
  type Viewport,
} from '@scenvo/core'

export interface CommitOptions {
  /** Merges with the previous command when the key matches, e.g. typing. */
  coalesceKey?: string
  /** Label shown in the undo tooltip. */
  label?: string
}

/** Alignment targets for the arrange tools. */
export type AlignMode = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom'

/**
 * Ways to lay out a multi-node selection.
 *
 * `smart` runs the layered graph layout over just the selected nodes, so a
 * branch stays readable while the rest of the canvas is left alone. The others
 * are geometric: a row, a column, a near-square grid, or a cascading stack.
 */
export type ArrangeMode = 'stack' | 'grid' | 'smart' | 'row' | 'column'

interface CanvasStore {
  doc: ScenvoDocument
  /** Ids of selected nodes. Edges have their own selection in the UI layer. */
  selection: string[]
  history: History
  dirty: boolean
  /** Project id currently open in IndexedDB, or null for an unsaved draft. */
  activeProjectId: string | null
  lastSavedAt: number | null
  runningNodeId: string | null

  // --- document lifecycle -------------------------------------------------
  loadDocument: (doc: ScenvoDocument, projectId: string | null) => void
  newDocument: (name?: string) => void
  renameDocument: (name: string) => void
  markSaved: (projectId?: string) => void

  // --- nodes --------------------------------------------------------------
  addNode: (type: NodeType, position: Point, options?: { title?: string }) => string | null
  /**
   * Creates a node beside `sourceId`, fills it with `data`, and wires it to the
   * source — all as a single undo step.
   *
   * Used by tools that produce a new node from an existing one (a crop, a
   * retouch); three separate commits would make one gesture need three undos.
   */
  addLinkedNode: (
    sourceId: string,
    type: NodeType,
    position: Point,
    data: Record<string, unknown>,
    options?: {
      /** Which output the link uses; defaults to the node's primary one. */
      sourceHandle?: string
      /** Which input the link lands on; defaults to the first compatible one. */
      targetHandle?: string
      /**
       * Which way the edge points. `after` makes the new node the consumer of
       * `sourceId` (a retouch result); `before` feeds `sourceId` (a reference
       * clip picked from inside a node's panel).
       */
      direction?: 'after' | 'before'
      /** Whether the new node becomes the selection. On by default. */
      select?: boolean
    },
  ) => string | null
  updateNodeData: (
    id: string,
    patch: Record<string, unknown>,
    options?: CommitOptions,
  ) => void
  /**
   * Writes media metadata into a node, reshaping an image node to its picture.
   *
   * The single entry point for "a file landed in this node", because the frame
   * and the data have to change together (see the implementation).
   */
  applyMedia: (
    id: string,
    patch: Record<string, unknown>,
    options?: CommitOptions & {
      /**
       * World point the node should be centred on once it has been reshaped.
       *
       * A drop lands where the cursor is, and the node's final size is only known
       * after the picture has been read — centring on the spec's default size and
       * then growing to a fitted one would leave the file a little below and to
       * the right of where it was dropped.
       */
      center?: Point
    },
  ) => void
  moveNodes: (updates: { id: string; position: Point }[], options?: CommitOptions) => void
  /** Changes one or more generation settings, clamped to the chosen model. */
  updateVideoParams: (id: string, patch: Partial<VideoGenerationParams>) => void
  /** Changes the image-edit settings (resolution, seed). */
  updateImageParams: (id: string, patch: Partial<ImageEditParams>) => void
  /** Changes the voice-synthesis settings (language, pacing, seed). */
  updateAudioParams: (id: string, patch: Partial<AudioGenerationParams>) => void
  /**
   * Queues a video generation request. The prompt is taken from the node, or
   * from a connected text node when the node's own field is empty.
   */
  requestGeneration: (id: string) =>
    | { ok: true; params: VideoGenerationParams }
    | { ok: false; reason: 'empty-prompt' | 'not-video' }
  /** Removes a finished or abandoned job from a node. */
  clearGeneration: (id: string) => void
  /**
   * Updates job status without touching the undo stack.
   *
   * Progress arrives several times a second; routing it through `commit` would
   * fill history with hundreds of entries nobody asked for. The document still
   * changes, so autosave picks it up — it is just not an undoable action.
   */
  patchJob: (
    id: string,
    patch: Partial<GenerationJob>,
    options?: {
      /**
       * Reflects a job change that another tab already owns. The document is
       * updated for display but not marked dirty, so this tab does not race the
       * owner to autosave the same progress.
       */
      quiet?: boolean
    },
  ) => void
  setRunningNode: (id: string | null) => void
  resizeNode: (id: string, size: Size, options?: CommitOptions) => void
  setNodeTitle: (id: string, title: string) => void
  setNodeNote: (id: string, note: string, options?: CommitOptions) => void
  toggleLock: (id: string) => void
  toggleCollapse: (id: string) => void
  /**
   * Reconnects media nodes to their stored assets after a project loads.
   *
   * Deliberately not a `commit`: this is not an edit, so it must not enter the
   * undo stack and must not mark the document dirty. `expected` is the value the
   * node held when hydration started — if it changed in the meantime the user has
   * already replaced the media, and that wins.
   */
  applyMediaPreviews: (
    updates: { id: string; expected?: string; data: Record<string, unknown> }[],
  ) => void
  removeNodes: (ids: string[]) => void
  /**
   * Copies the selection so it can be pasted later.
   *
   * Kept in memory rather than in the system clipboard: these are documents with
   * media references, not text, and a `.scv` fragment on the OS clipboard would
   * be pasted into other apps as garbage.
   */
  copyNodes: (ids: string[]) => number
  /** Pastes the copied nodes, optionally centred on a world position. */
  pasteNodes: (at?: Point) => string[]
  /**
   * Duplicates in place.
   *
   * `below` drops the copies under the originals, which is what "duplicate" means
   * when you are building a row of shots; `offset` nudges them diagonally, which
   * is what you want when you are about to drag one away.
   */
  duplicateNodes: (ids: string[], placement?: 'offset' | 'below') => string[]
  groupSelection: () => string | null
  ungroup: (groupId: string) => void
  bringToFront: (ids: string[]) => void

  // --- edges --------------------------------------------------------------
  connect: (source: string, target: string, sourceHandle?: string, targetHandle?: string) =>
    | { ok: true; id: string }
    | { ok: false; reason: string; message: string }
  removeEdges: (ids: string[]) => void

  // --- script node --------------------------------------------------------
  addShot: (nodeId: string) => void
  updateShot: (nodeId: string, shotId: string, patch: Partial<Shot>, options?: CommitOptions) => void
  removeShot: (nodeId: string, shotId: string) => void
  moveShot: (nodeId: string, shotId: string, delta: number) => void
  /** Moves a shot from one index to another, for drag reordering. */
  reorderShot: (nodeId: string, from: number, to: number) => void

  // --- selection & viewport ----------------------------------------------
  setSelection: (ids: string[]) => void
  addToSelection: (ids: string[]) => void
  selectAllNodes: () => void
  clearSelection: () => void
  setViewport: (viewport: Viewport) => void

  // --- arrangement --------------------------------------------------------
  /** Aligns the given nodes to one edge or centre line of their bounding box. */
  alignNodes: (ids: string[], align: AlignMode) => void
  /** Spaces the given nodes evenly between the two outermost ones. */
  distributeNodes: (ids: string[], axis: 'horizontal' | 'vertical') => void
  /** Moves the selection by a fixed offset, used by arrow keys. */
  nudgeNodes: (ids: string[], dx: number, dy: number) => void
  /** Re-runs the layered layout over the whole document. Undoable. */
  tidyLayout: () => number
  /** Lays out only the selected nodes, leaving everything else where it is. */
  arrangeSelection: (ids: string[], mode: ArrangeMode) => number

  // --- history ------------------------------------------------------------
  undo: () => void
  redo: () => void
}

const history = new History({ limit: 200 })

/**
 * Nodes waiting to be pasted, plus the edges between them.
 *
 * In memory rather than on the system clipboard: a node is a document fragment
 * with media references, and putting that on the OS clipboard means it pastes
 * into other applications as garbage.
 */
let clipboard: { nodes: ScenvoNode[]; edges: ScenvoEdge[] } | null = null

/** Ensures selection never references a node that no longer exists. */
function pruneSelection(selection: string[], doc: ScenvoDocument): string[] {
  const ids = new Set(doc.nodes.map((n) => n.id))
  const kept = selection.filter((id) => ids.has(id))
  return kept.length === selection.length ? selection : kept
}

/**
 * How far a duplicate moves.
 *
 * `below` clears the whole selection by its own height, so a copy of ten nodes
 * lands under the ten originals instead of overlapping the last row; `offset`
 * nudges a single copy so it is visibly a second object.
 */
function duplicateDelta(
  originals: ScenvoNode[],
  placement: 'offset' | 'below',
): { x: number; y: number } {
  if (placement === 'offset') return { x: 32, y: 32 }

  const bounds = boundsOf(originals)
  if (!bounds) return { x: 0, y: 56 }
  return { x: 0, y: Math.round(bounds.height + 28) }
}

/**
 * Builds copies of `originals` and wires up the edges that live between them.
 *
 * Shared by duplicate and paste so both agree on naming, id remapping and — most
 * importantly — media. `cloneNode` strips `previewUrl` because it is a
 * session-scoped object URL that must never be written to a file; inside one
 * session the URL is still perfectly valid, so it is put back here. Without that,
 * duplicating an image node produced an empty frame that only filled in after a
 * reload, which is indistinguishable from the copy having failed.
 */
function cloneForCopy(
  originals: ScenvoNode[],
  doc: ScenvoDocument,
  edges: readonly ScenvoEdge[],
): { nodes: ScenvoNode[]; edges: ScenvoEdge[]; idMap: Map<string, string> } {
  const idMap = new Map<string, string>()
  const locale = useUiStore.getState().locale

  // Names are reassigned against the whole document, so copying twice cannot
  // produce two nodes called 图片1 and make `@图片1` ambiguous.
  const taken = doc.nodes.map((node) => ({ type: node.type, title: node.title }))

  const nodes = originals.map((original) => {
    const copy = cloneNode(original, 0)
    idMap.set(original.id, copy.id)

    copy.title = nextNodeName(taken, original.type, locale)
    taken.push({ type: original.type, title: copy.title })

    const previewUrl = (original.data as { previewUrl?: string }).previewUrl
    if (previewUrl) (copy.data as { previewUrl?: string }).previewUrl = previewUrl

    return copy
  })

  const internal = edges
    .filter((edge) => idMap.has(edge.source) && idMap.has(edge.target))
    .map((edge) => ({
      ...edge,
      id: `e_${Math.random().toString(36).slice(2, 12)}`,
      source: idMap.get(edge.source) as string,
      target: idMap.get(edge.target) as string,
    }))

  return { nodes, edges: internal, idMap }
}

/**
 * Resolves the prompt for a node from a text node wired into its prompt port.
 *
 * Returns an empty string when nothing is connected or the upstream text is
 * blank; the caller decides whether that is an error.
 */
function textFromInputs(doc: ScenvoDocument, nodeId: string): string {
  for (const edge of doc.edges) {
    if (edge.target !== nodeId) continue
    const source = doc.nodes.find((n) => n.id === edge.source)
    if (source?.type !== 'text') continue
    const text = (source.data as { text?: string }).text?.trim()
    if (text) return text
  }
  return ''
}

/**
 * Narrows a draft node to its video data. Same reason as `scriptDraft`: immer's
 * draft type cannot follow a discriminated union through a `type` check.
 */
function videoDraft(
  draft: Draft<ScenvoDocument>,
  nodeId: string,
): { data: Draft<VideoNodeData> } | null {
  const node = draft.nodes.find((n) => n.id === nodeId)
  if (!node || node.type !== 'video') return null
  return node as unknown as { data: Draft<VideoNodeData> }
}

/** Same narrowing as `videoDraft`, for the other two media kinds. */
function imageDraft(
  draft: Draft<ScenvoDocument>,
  nodeId: string,
): { data: Draft<ImageNodeData> } | null {
  const node = draft.nodes.find((n) => n.id === nodeId)
  if (!node || node.type !== 'image') return null
  return node as unknown as { data: Draft<ImageNodeData> }
}

function audioDraft(
  draft: Draft<ScenvoDocument>,
  nodeId: string,
): { data: Draft<AudioNodeData> } | null {
  const node = draft.nodes.find((n) => n.id === nodeId)
  if (!node || node.type !== 'audio') return null
  return node as unknown as { data: Draft<AudioNodeData> }
}

/**
 * Narrows a draft node to its script data.
 *
 * `ScenvoNode` uses a distributive conditional for `data`, which immer's draft
 * type cannot follow through a `type` check. Doing the narrowing here keeps the
 * recipes themselves free of casts.
 */
function scriptDraft(
  draft: Draft<ScenvoDocument>,
  nodeId: string,
): { data: Draft<ScriptNodeData> } | null {
  const node = draft.nodes.find((n) => n.id === nodeId)
  if (!node || node.type !== 'script') return null
  return node as unknown as { data: Draft<ScriptNodeData> }
}

/**
 * Rewrites edge handles onto the ports that exist today.
 *
 * Documents are restored straight from IndexedDB or an imported file, so a port
 * that was collapsed since the project was saved would leave its edge attached
 * to a handle that no longer renders. Resolving the stored id through the
 * current port table keeps those connections visible.
 */
function reconcileEdgeHandles(doc: ScenvoDocument): ScenvoDocument {
  const byId = new Map(doc.nodes.map((node) => [node.id, node]))
  let changed = false

  const edges = doc.edges.map((edge) => {
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    if (!source || !target) return edge

    const sourceHandle = resolvePortId(source.type, 'out', edge.sourceHandle)
    const targetHandle = resolvePortId(target.type, 'in', edge.targetHandle)
    if (!sourceHandle || !targetHandle) return edge
    if (sourceHandle === edge.sourceHandle && targetHandle === edge.targetHandle) return edge

    changed = true
    return { ...edge, sourceHandle, targetHandle }
  })

  return changed ? { ...doc, edges } : doc
}

export const useCanvasStore = create<CanvasStore>((set, get) => {
  /**
   * Applies an immer recipe, records history and marks the document dirty.
   * Returns the ids of nodes touched, which callers use to sync selection.
   */
  function commit(
    label: string,
    recipe: (draft: Draft<ScenvoDocument>) => void,
    options: CommitOptions = {},
  ): ScenvoDocument {
    const previous = get().doc
    const next = produce(previous, recipe)

    if (next === previous) return next

    // A replaying history entry must not create a new entry of its own.
    if (!history.isReplaying) {
      history.push({
        label: options.label ?? label,
        undo: () => {
          set({ doc: previous, dirty: true, selection: pruneSelection(get().selection, previous) })
        },
        redo: () => {
          set({ doc: next, dirty: true, selection: pruneSelection(get().selection, next) })
        },
        coalesceKey: options.coalesceKey,
      })
    }

    set({
      doc: next,
      dirty: true,
      selection: pruneSelection(get().selection, next),
    })
    return next
  }

  return {
    doc: createDocument(),
    selection: [],
    history,
    dirty: false,
    activeProjectId: null,
    lastSavedAt: null,
    runningNodeId: null,

    // --- document lifecycle -----------------------------------------------

    loadDocument: (doc, projectId) => {
      history.clear()
      set({
        doc: reconcileEdgeHandles(doc),
        selection: [],
        dirty: false,
        activeProjectId: projectId,
        lastSavedAt: projectId ? Date.now() : null,
      })
    },

    newDocument: (name) => {
      history.clear()
      set({
        doc: createDocument(name),
        selection: [],
        dirty: false,
        activeProjectId: null,
        lastSavedAt: null,
      })
    },

    renameDocument: (name) => {
      const trimmed = name.trim()
      if (!trimmed || trimmed === get().doc.meta.name) return
      commit('Rename project', (draft) => {
        draft.meta.name = trimmed
      })
    },

    markSaved: (projectId) => {
      set({
        dirty: false,
        lastSavedAt: Date.now(),
        activeProjectId: projectId ?? get().activeProjectId,
      })
    },

    // --- nodes ------------------------------------------------------------

    addNode: (type, position, options) => {
      // Every node is named on creation, so a canvas is readable before anyone
      // renames anything and a prompt can point at "图片2" by name.
      const title = options?.title ?? nextNodeName(get().doc.nodes, type, useUiStore.getState().locale)
      const node = createNode(type, { position, title })
      commit(`Add ${type} node`, (draft) => {
        draft.nodes.push(node as never)
      })
      set({ selection: [node.id] })
      return node.id
    },

    addLinkedNode: (sourceId, type, position, data, options) => {
      const doc = get().doc
      const source = doc.nodes.find((n) => n.id === sourceId)
      if (!source) return null

      const sourceSpec = NODE_SPECS[source.type]
      const targetSpec = NODE_SPECS[type]
      const title = nextNodeName(doc.nodes, type, useUiStore.getState().locale)
      const node = createNode(type, { position, title, data })

      let edge: ScenvoEdge | null = null
      if (options?.direction === 'before') {
        // The new node is the producer: its output feeds one of the source's
        // inputs.
        const outPort =
          (options.sourceHandle &&
            targetSpec.outputs.find((port) => port.id === options.sourceHandle)) ||
          targetSpec.outputs[0]
        const inPort =
          (options?.targetHandle &&
            sourceSpec.inputs.find((port) => port.id === options.targetHandle)) ||
          sourceSpec.inputs.find((port) => outPort && kindsCompatible(outPort.kind, port.kind))
        edge = outPort && inPort ? createEdge(node.id, sourceId, outPort.id, inPort.id) : null
      } else {
        // Honour the port the user actually dragged from; a script node has two
        // outputs and wiring the wrong one would produce a graph that reads
        // differently from the gesture.
        const requested = options?.sourceHandle
        const outPort =
          (requested && sourceSpec.outputs.find((port) => port.id === requested)) ||
          sourceSpec.outputs[0]

        // Pick the first input that can legally receive this kind. Falling back
        // to the primary port would quietly wire a video into a text input.
        const inPort = outPort
          ? (options?.targetHandle &&
              targetSpec.inputs.find((port) => port.id === options.targetHandle)) ||
            targetSpec.inputs.find((port) => kindsCompatible(outPort.kind, port.kind))
          : undefined

        edge = outPort && inPort ? createEdge(sourceId, node.id, outPort.id, inPort.id) : null
      }

      // A node created already holding a picture — the crop output does this —
      // should arrive at the picture's shape instead of the default frame.
      if (type === 'image') {
        const width = Number((data as { width?: number }).width ?? 0)
        const height = Number((data as { height?: number }).height ?? 0)
        if (width > 0 && height > 0) node.size = fitImageNodeSize(width, height)
      }

      commit(`Add ${type} node`, (draft) => {
        draft.nodes.push(node as never)
        if (edge) draft.edges.push(edge as never)
      })

      if (options?.select !== false) set({ selection: [node.id] })
      return node.id
    },

    updateNodeData: (id, patch, options) => {      commit(
        options?.label ?? 'Update node',
        (draft) => {
          const node = draft.nodes.find((n) => n.id === id)
          if (!node) return
          Object.assign(node.data, patch)
        },
        options,
      )
    },

    /**
     * Writes media metadata, and reshapes an image node to the picture.
     *
     * One transaction on purpose: the data and the new frame are two halves of
     * the same change, and splitting them would make one Ctrl+Z leave a node the
     * size of the previous picture holding the new one.
     *
     * The size is derived from whatever dimensions the node ends up with, so
     * calling this with an empty patch re-fits an existing picture — which is how
     * the "fit frame" button in the header works, and how nodes from older
     * projects can be reshaped without touching their media.
     */
    applyMedia: (id, patch, options) => {
      const center = options?.center

      commit(
        options?.label ?? 'Load media',
        (draft) => {
          const node = draft.nodes.find((n) => n.id === id)
          if (!node) return

          // A painted mask belongs to the picture it was drawn on. Replacing the
          // picture would leave the strokes pointing at parts of a different
          // image, so they go with it.
          if (node.type === 'image') {
            const incoming = (patch as { assetId?: string }).assetId
            const image = node.data as { assetId?: string; maskAssetId?: string; maskPreviewUrl?: string }
            if (incoming && incoming !== image.assetId) {
              delete image.maskAssetId
              delete image.maskPreviewUrl
            }
          }

          Object.assign(node.data, patch)

          if (node.type === 'image') {
            const data = node.data as { width?: number; height?: number; crop?: CropRect }
            const width = Number(data.width ?? 0)
            const height = Number(data.height ?? 0)

            // A crop is normalised, so the node should follow the visible slice,
            // not the whole photo it was cut from.
            if (width > 0 && height > 0) {
              node.size = fitImageNodeSizeForCrop(width, height, data.crop)
            }
          }

          // An audio node starts as the standard card and only becomes a strip
          // once it actually holds a track: sizing it down on creation left an
          // empty node too small to read, and the waveform is the one case where
          // the flat shape is right.
          if (node.type === 'audio') {
            const audio = node.data as { assetId?: string }
            if (audio.assetId) node.size = { width: 294, height: 78 }
          }

          // Centring happens in the same commit, after the resize, so the drop
          // point lands at the middle of the node that actually exists — and one
          // Ctrl+Z takes the file and the frame away together.
          if (center) {
            node.position = {
              x: Math.round(center.x - node.size.width / 2),
              y: Math.round(center.y - node.size.height / 2),
            }
          }
        },
        options,
      )
    },

    /**
     * Applies a generation-setting change.
     *
     * Everything goes through `normalizeParams`, so switching to a model that
     * cannot do 10s clips silently drops the duration back to a supported value
     * instead of leaving the node in an impossible state.
     */
    updateVideoParams: (id, patch) => {
      commit(
        'Change video settings',
        (draft) => {
          const node = videoDraft(draft, id)
          if (!node) return
          node.data.params = normalizeParams({ ...node.data.params, ...patch })
        },
        // Dragging the motion slider is one intent, not forty.
        { coalesceKey: `vparams:${id}` },
      )
    },

    updateImageParams: (id, patch) => {
      commit(
        'Change image settings',
        (draft) => {
          const node = imageDraft(draft, id)
          if (!node) return
          node.data.params = normalizeImageParams({ ...node.data.params, ...patch })
        },
        { coalesceKey: `iparams:${id}` },
      )
    },

    updateAudioParams: (id, patch) => {
      commit(
        'Change voice settings',
        (draft) => {
          const node = audioDraft(draft, id)
          if (!node) return
          node.data.params = normalizeAudioParams({ ...node.data.params, ...patch })
        },
        { coalesceKey: `aparams:${id}` },
      )
    },

    /**
     * Records that a generation was requested, without talking to ComfyUI.
     *
     * The provider runtime owns submission; this exists for callers that want the
     * document updated in one step (a batch queue, a test) and for the case where
     * the server is not configured yet.
     */
    requestGeneration: (id) => {
      const node = get().doc.nodes.find((entry) => entry.id === id)
      if (!node || node.type !== 'video') return { ok: false, reason: 'not-video' }

      const video = node as ScenvoNode<'video'>
      const params = normalizeParams(video.data.params)
      const own = video.data.prompt?.trim() ?? ''
      const prompt = own || textFromInputs(get().doc, id)
      if (!prompt) return { ok: false, reason: 'empty-prompt' }

      commit('Queue generation', (draft) => {
        const target = videoDraft(draft, id)
        if (!target) return
        target.data.params = params
        if (!target.data.prompt?.trim()) target.data.prompt = prompt
        target.data.job = { status: 'queued', requestedAt: Date.now() }
      })

      return { ok: true, params }
    },

    clearGeneration: (id) => {
      commit('Clear generation', (draft) => {
        const node = draft.nodes.find((n) => n.id === id)
        if (!node) return
        // Only media nodes carry a job; the cast is safe because `delete` on a
        // missing key is a no-op and no other node type declares one.
        delete (node.data as { job?: GenerationJob }).job
      })
    },

    patchJob: (id, patch, options) => {
      const doc = get().doc
      const index = doc.nodes.findIndex((node) => node.id === id)
      if (index < 0) return

      const node = doc.nodes[index]
      if (!node) return
      const data = node.data as { job?: GenerationJob }
      if (node.type !== 'image' && node.type !== 'video' && node.type !== 'audio') return

      const nextJob: GenerationJob = {
        ...(data.job ?? { requestedAt: Date.now(), status: 'queued' }),
        ...patch,
      }
      const nextNodes = doc.nodes.slice()
      nextNodes[index] = { ...node, data: { ...data, job: nextJob } }

      set({ doc: { ...doc, nodes: nextNodes }, dirty: options?.quiet ? get().dirty : true })
    },

    setRunningNode: (runningNodeId) => set({ runningNodeId }),

    moveNodes: (updates, options) => {
      if (updates.length === 0) return
      const next = commit(
        'Move nodes',
        (draft) => {
          for (const update of updates) {
            const node = draft.nodes.find((n) => n.id === update.id)
            if (!node || node.locked) continue
            node.position = { ...update.position }
          }
        },
        options,
      )
      // Positions changed but the document identity did; nothing else to do.
      void next
    },

    resizeNode: (id, size, options) => {
      commit(
        options?.label ?? 'Resize node',
        (draft) => {
          const node = draft.nodes.find((n) => n.id === id)
          if (!node) return
          node.size = { width: Math.round(size.width), height: Math.round(size.height) }
        },
        options,
      )
    },

    setNodeTitle: (id, title) => {
      commit(
        'Rename node',
        (draft) => {
          const node = draft.nodes.find((n) => n.id === id)
          if (!node) return
          node.title = title.trim() || undefined
        },
        { coalesceKey: `title:${id}` },
      )
    },

    setNodeNote: (id, note, options) => {
      commit(
        'Edit note',
        (draft) => {
          const node = draft.nodes.find((n) => n.id === id)
          if (!node) return
          node.data.note = note
        },
        { coalesceKey: options?.coalesceKey ?? `note:${id}`, ...options },
      )
    },

    applyMediaPreviews: (updates) => {
      if (updates.length === 0) return

      const doc = get().doc
      const applicable = updates.filter((update) => {
        const node = doc.nodes.find((n) => n.id === update.id)
        if (!node) return false
        // Only fill in a URL that is still the stale one. If the user dropped new
        // media while this was running, their choice is already in place.
        return (node.data as { previewUrl?: string }).previewUrl === update.expected
      })
      if (applicable.length === 0) return

      // A plain `set` with `produce`, not `commit`: reconnecting media must not
      // appear in the undo stack or mark the project dirty.
      const next = produce(doc, (draft) => {
        for (const update of applicable) {
          const node = draft.nodes.find((n) => n.id === update.id)
          if (node) Object.assign(node.data, update.data)
        }
      })

      set({ doc: next })
    },

    toggleLock: (id) => {
      commit('Toggle lock', (draft) => {
        const node = draft.nodes.find((n) => n.id === id)
        if (node) node.locked = !node.locked
      })
    },

    toggleCollapse: (id) => {
      commit('Toggle collapse', (draft) => {
        const node = draft.nodes.find((n) => n.id === id)
        if (node) node.collapsed = !node.collapsed
      })
    },

    removeNodes: (ids) => {
      if (ids.length === 0) return
      const doomed = new Set(ids)

      commit('Delete nodes', (draft) => {
        draft.nodes = draft.nodes.filter((n) => !doomed.has(n.id)) as never
        draft.edges = draft.edges.filter(
          (e) => !doomed.has(e.source) && !doomed.has(e.target),
        )
      })

      // Remove the group frames that were emptied by this deletion.
      const doc = get().doc
      const emptyGroups = doc.nodes.filter(
        (n) =>
          n.type === 'group' &&
          !doomed.has(n.id) &&
          !doc.nodes.some(
            (child) =>
              child.type !== 'group' &&
              !doomed.has(child.id) &&
              isInside(child, n),
          ),
      )
      if (emptyGroups.length > 0) {
        const groupIds = new Set(emptyGroups.map((g) => g.id))
        const stillUsed = doc.nodes.some(
          (n) => !groupIds.has(n.id) && !doomed.has(n.id) && n.type !== 'group',
        )
        if (!stillUsed) {
          commit('Remove empty group', (draft) => {
            draft.nodes = draft.nodes.filter((n) => !groupIds.has(n.id)) as never
          })
        }
      }

      set({ selection: [] })
    },

    duplicateNodes: (ids, placement = 'offset') => {
      if (ids.length === 0) return []
      const doc = get().doc
      const originals = doc.nodes.filter((n) => ids.includes(n.id))
      if (originals.length === 0) return []

      const { nodes, edges } = cloneForCopy(originals, doc, doc.edges)
      const delta = duplicateDelta(originals, placement)

      for (const node of nodes) {
        node.position = {
          x: Math.round(node.position.x + delta.x),
          y: Math.round(node.position.y + delta.y),
        }
      }

      commit('Duplicate nodes', (draft) => {
        draft.nodes.push(...(nodes as never[]))
        draft.edges.push(...(edges as never[]))
      })

      const newIds = nodes.map((node) => node.id)
      set({ selection: newIds })
      return newIds
    },

    copyNodes: (ids) => {
      const doc = get().doc
      const originals = doc.nodes.filter((node) => ids.includes(node.id))
      if (originals.length === 0) return 0

      clipboard = {
        nodes: originals.map((node) => structuredClone(node)),
        // Only edges wholly inside the selection: a half-edge would paste a wire
        // to a node that is not in the clipboard.
        edges: doc.edges
          .filter((edge) => ids.includes(edge.source) && ids.includes(edge.target))
          .map((edge) => structuredClone(edge)),
      }

      return originals.length
    },

    pasteNodes: (at) => {
      if (!clipboard || clipboard.nodes.length === 0) return []

      const doc = get().doc
      const { nodes, edges } = cloneForCopy(clipboard.nodes, doc, clipboard.edges)

      // Centred on the drop point when one is given, so a paste lands where the
      // cursor is rather than at some scattered offset.
      let delta = { x: 28, y: 28 }
      if (at) {
        const bounds = boundsOf(nodes)
        if (bounds) {
          delta = {
            x: Math.round(at.x - (bounds.x + bounds.width / 2)),
            y: Math.round(at.y - (bounds.y + bounds.height / 2)),
          }
        }
      }

      for (const node of nodes) {
        node.position = {
          x: Math.round(node.position.x + delta.x),
          y: Math.round(node.position.y + delta.y),
        }
      }

      commit('Paste nodes', (draft) => {
        draft.nodes.push(...(nodes as never[]))
        draft.edges.push(...(edges as never[]))
      })

      const newIds = nodes.map((node) => node.id)
      set({ selection: newIds })
      return newIds
    },

    groupSelection: () => {
      const { doc, selection } = get()
      const selected = doc.nodes.filter((n) => selection.includes(n.id) && n.type !== 'group')
      if (selected.length < 1) return null

      const bounds = boundsOf(selected)
      if (!bounds) return null

      const padding = 24
      const header = 34
      const group = createNode('group', {
        position: { x: bounds.x - padding, y: bounds.y - padding - header },
        size: { width: bounds.width + padding * 2, height: bounds.height + padding * 2 + header },
        data: { label: `Group ${doc.nodes.filter((n) => n.type === 'group').length + 1}` },
      })

      commit('Group nodes', (draft) => {
        // Groups always render behind their children.
        const minZ = Math.min(...draft.nodes.map((n) => n.zIndex ?? 0))
        ;(group as { zIndex?: number }).zIndex = minZ - 1
        draft.nodes.unshift(group as never)
        for (const node of draft.nodes) {
          if (selected.some((s) => s.id === node.id)) {
            node.zIndex = (node.zIndex ?? 0) + 1
          }
        }
      })

      set({ selection: [group.id] })
      return group.id
    },

    ungroup: (groupId) => {
      commit('Ungroup', (draft) => {
        draft.nodes = draft.nodes.filter((n) => n.id !== groupId) as never
      })
    },

    bringToFront: (ids) => {
      if (ids.length === 0) return
      commit('Bring to front', (draft) => {
        const maxZ = Math.max(...draft.nodes.map((n) => n.zIndex ?? 0))
        let offset = 1
        for (const node of draft.nodes) {
          if (ids.includes(node.id)) {
            node.zIndex = maxZ + offset
            offset += 1
          }
        }
      })
    },

    // --- edges ------------------------------------------------------------

    connect: (source, target, sourceHandle, targetHandle) => {
      const { doc } = get()
      const check = validateConnection(doc.nodes, doc.edges, source, target, sourceHandle, targetHandle)
      if (!check.ok) return { ok: false, reason: check.reason, message: check.message }

      // Store the resolved port ids, not the generic handles React Flow may
      // have supplied, so the edge persists correctly.
      const edge = createEdge(source, target, check.sourceHandle, check.targetHandle)
      commit('Connect nodes', (draft) => {
        draft.edges.push(edge as never)
      })
      return { ok: true, id: edge.id }
    },

    removeEdges: (ids) => {
      if (ids.length === 0) return
      const doomed = new Set(ids)
      commit('Delete connections', (draft) => {
        draft.edges = draft.edges.filter((e) => !doomed.has(e.id))
      })
    },

    // --- script node ------------------------------------------------------

    addShot: (nodeId) => {
      commit('Add shot', (draft) => {
        const script = scriptDraft(draft, nodeId)
        if (!script) return
        script.data.shots.push(createEmptyShot(script.data.shots.length + 1) as never)
      })
    },

    updateShot: (nodeId, shotId, patch, options) => {
      commit(
        'Edit shot',
        (draft) => {
          const script = scriptDraft(draft, nodeId)
          if (!script) return
          const shot = script.data.shots.find((s) => s.id === shotId)
          if (!shot) return
          Object.assign(shot, patch)
        },
        { coalesceKey: options?.coalesceKey ?? `shot:${shotId}`, ...options },
      )
    },

    removeShot: (nodeId, shotId) => {
      commit('Remove shot', (draft) => {
        const script = scriptDraft(draft, nodeId)
        if (!script) return
        script.data.shots = script.data.shots.filter((s) => s.id !== shotId) as never
      })
    },

    moveShot: (nodeId, shotId, delta) => {
      commit('Reorder shot', (draft) => {
        const script = scriptDraft(draft, nodeId)
        if (!script) return
        const shots = script.data.shots as Shot[]
        const index = shots.findIndex((s) => s.id === shotId)
        const next = index + delta
        if (index < 0 || next < 0 || next >= shots.length) return
        const [moved] = shots.splice(index, 1)
        if (moved) shots.splice(next, 0, moved)
      })
    },

    reorderShot: (nodeId, from, to) => {
      commit('Reorder shots', (draft) => {
        const script = scriptDraft(draft, nodeId)
        if (!script) return

        const shots = script.data.shots as Shot[]
        if (from < 0 || from >= shots.length || to < 0 || to >= shots.length) return
        if (from === to) return

        const [moved] = shots.splice(from, 1)
        if (moved) shots.splice(to, 0, moved)
        // Folio numbers follow the visual order after a drag, otherwise the list
        // reads 03, 01, 02 and looks broken.
        shots.forEach((shot, index) => {
          shot.number = String(index + 1).padStart(2, '0')
        })
      })
    },

    // --- selection & viewport ---------------------------------------------

    setSelection: (ids) => set({ selection: ids }),
    addToSelection: (ids) => set({ selection: [...new Set([...get().selection, ...ids])] }),
    selectAllNodes: () =>
      set({ selection: get().doc.nodes.map((n) => n.id) }),
    clearSelection: () => set({ selection: [] }),

    setViewport: (viewport) => {
      // Viewport changes are not undoable: they are navigation, not content.
      set({ doc: { ...get().doc, viewport } })
    },

    // --- arrangement ------------------------------------------------------

    alignNodes: (ids, align) => {
      const doc = get().doc
      const targets = doc.nodes.filter((n) => ids.includes(n.id) && !n.locked)
      if (targets.length < 2) return

      const bounds = boundsOf(targets)
      if (!bounds) return

      commit(`Align ${align}`, (draft) => {
        for (const node of draft.nodes) {
          if (!ids.includes(node.id) || node.locked) continue

          switch (align) {
            case 'left':
              node.position.x = bounds.x
              break
            case 'centerX':
              node.position.x = bounds.x + (bounds.width - node.size.width) / 2
              break
            case 'right':
              node.position.x = bounds.x + bounds.width - node.size.width
              break
            case 'top':
              node.position.y = bounds.y
              break
            case 'centerY':
              node.position.y = bounds.y + (bounds.height - node.size.height) / 2
              break
            case 'bottom':
              node.position.y = bounds.y + bounds.height - node.size.height
              break
          }

          node.position.x = Math.round(node.position.x)
          node.position.y = Math.round(node.position.y)
        }
      })
    },

    distributeNodes: (ids, axis) => {
      const doc = get().doc
      const targets = doc.nodes.filter((n) => ids.includes(n.id) && !n.locked)
      if (targets.length < 3) return

      const horizontal = axis === 'horizontal'
      const sorted = [...targets].sort((a, b) =>
        horizontal ? a.position.x - b.position.x : a.position.y - b.position.y,
      )

      const first = sorted[0]
      const last = sorted[sorted.length - 1]
      if (!first || !last) return

      // Total span minus the space the nodes themselves occupy, divided by the
      // number of gaps. Negative gaps are legitimate (overlapping nodes).
      const startEdge = horizontal ? first.position.x : first.position.y
      const endEdge = horizontal
        ? last.position.x + last.size.width
        : last.position.y + last.size.height

      const occupied = sorted.reduce(
        (sum, n) => sum + (horizontal ? n.size.width : n.size.height),
        0,
      )
      const gap = (endEdge - startEdge - occupied) / (sorted.length - 1)

      const nextPositions = new Map<string, number>()
      let cursor = startEdge
      for (const node of sorted) {
        nextPositions.set(node.id, Math.round(cursor))
        cursor += (horizontal ? node.size.width : node.size.height) + gap
      }

      commit(`Distribute ${axis}`, (draft) => {
        for (const node of draft.nodes) {
          const next = nextPositions.get(node.id)
          if (next === undefined) continue
          if (horizontal) node.position.x = next
          else node.position.y = next
        }
      })
    },

    nudgeNodes: (ids, dx, dy) => {
      if (ids.length === 0) return
      commit(
        'Nudge nodes',
        (draft) => {
          for (const node of draft.nodes) {
            if (!ids.includes(node.id) || node.locked) continue
            node.position.x = Math.round(node.position.x + dx)
            node.position.y = Math.round(node.position.y + dy)
          }
        },
        // A held arrow key arrives as a stream of events; one undo step should
        // rewind the whole run rather than each repeat.
        { coalesceKey: 'nudge' },
      )
    },

    tidyLayout: () => {
      const doc = get().doc
      if (doc.nodes.length === 0) return 0

      const { positions, groupSizes } = computeLayout(doc)
      if (positions.size === 0) return 0

      // Count only nodes that actually move, so the UI can report "already
      // tidy" instead of claiming work it did not do.
      let moved = 0

      commit('Tidy layout', (draft) => {
        for (const node of draft.nodes) {
          const next = positions.get(node.id)
          if (!next) continue
          if (
            Math.round(node.position.x) !== next.x ||
            Math.round(node.position.y) !== next.y
          ) {
            moved += 1
          }
          node.position = { ...next }

          const size = groupSizes.get(node.id)
          if (size) node.size = { ...size }
        }
      })

      return moved
    },

    arrangeSelection: (ids, mode) => {
      const { doc } = get()
      const targets = doc.nodes.filter(
        (n) => ids.includes(n.id) && !n.locked && n.type !== 'group',
      )
      if (targets.length < 2) return 0

      const bounds = boundsOf(targets)
      if (!bounds) return 0

      const gap = 40
      const positions = new Map<string, { x: number; y: number }>()

      if (mode === 'row') {
        let cursor = bounds.x
        for (const node of [...targets].sort((a, b) => a.position.x - b.position.x)) {
          positions.set(node.id, { x: Math.round(cursor), y: Math.round(bounds.y) })
          cursor += node.size.width + gap
        }
      } else if (mode === 'column') {
        let cursor = bounds.y
        for (const node of [...targets].sort((a, b) => a.position.y - b.position.y)) {
          positions.set(node.id, { x: Math.round(bounds.x), y: Math.round(cursor) })
          cursor += node.size.height + gap
        }
      } else if (mode === 'grid') {
        // Reading order, then into a near-square grid whose rows are as tall as
        // their tallest node, so uneven sizes never overlap the row below.
        const order = [...targets].sort(
          (a, b) => a.position.y - b.position.y || a.position.x - b.position.x,
        )
        const columns = Math.ceil(Math.sqrt(order.length))
        let cursorY = bounds.y
        for (let start = 0; start < order.length; start += columns) {
          const row = order.slice(start, start + columns)
          let cursorX = bounds.x
          let rowHeight = 0
          for (const node of row) {
            positions.set(node.id, { x: Math.round(cursorX), y: Math.round(cursorY) })
            cursorX += node.size.width + gap
            rowHeight = Math.max(rowHeight, node.size.height)
          }
          cursorY += rowHeight + gap
        }
      } else if (mode === 'stack') {
        // A deck: each node offset just enough to show its edge, so the pile
        // reads as one object without hiding everything underneath.
        const offset = 18
        targets.forEach((node, index) => {
          positions.set(node.id, {
            x: Math.round(bounds.x + index * offset),
            y: Math.round(bounds.y + index * offset),
          })
        })
      } else {
        // Smart: the layered graph layout, applied to the selection only, then
        // anchored where the selection already sat so the rest of the canvas
        // does not jump around it.
        const subset: ScenvoDocument = {
          ...doc,
          nodes: targets,
          edges: doc.edges.filter(
            (edge) => ids.includes(edge.source) && ids.includes(edge.target),
          ),
        }
        const { positions: laid } = computeLayout(subset, { layerGap: 84, nodeGap: 36 })
        for (const [id, point] of laid) {
          positions.set(id, {
            x: Math.round(bounds.x + point.x),
            y: Math.round(bounds.y + point.y),
          })
        }
      }

      if (positions.size === 0) return 0

      let moved = 0
      commit(`Arrange ${mode}`, (draft) => {
        for (const node of draft.nodes) {
          const next = positions.get(node.id)
          if (!next) continue
          if (
            Math.round(node.position.x) !== next.x ||
            Math.round(node.position.y) !== next.y
          ) {
            moved += 1
          }
          node.position = { ...next }
        }
      })

      return moved
    },

    // --- history ----------------------------------------------------------

    undo: () => {
      if (!history.undo()) return
      set({ dirty: true })
    },

    redo: () => {
      if (!history.redo()) return
      set({ dirty: true })
    },
  }
})

/** Whether `child` sits inside the bounds of `group`. */
export function isInside(child: ScenvoNode, group: ScenvoNode): boolean {
  return (
    child.position.x >= group.position.x &&
    child.position.y >= group.position.y &&
    child.position.x + child.size.width <= group.position.x + group.size.width &&
    child.position.y + child.size.height <= group.position.y + group.size.height
  )
}

/** Nodes that would need to re-run when `nodeId` changes. Exposed for the UI. */
export function affectedNodes(nodeId: string, edges: ScenvoEdge[]): Set<string> {
  return descendants(nodeId, edges)
}

/** Re-exported for components that only import from the store. */
export { pruneEdges }
