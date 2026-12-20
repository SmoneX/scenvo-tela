/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * The infinite canvas.
 *
 * React Flow owns gesture handling; this component owns the bridge between its
 * ephemeral node array and the persisted document. The two are kept separate on
 * purpose: dragging must feel immediate, while history should record one entry
 * per drag rather than one per pointer move.
 */

import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  ConnectionLineType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
  useViewport,
  type Connection,
  type Edge,
  type EdgeChange,
  type FinalConnectionState,
  type Node,
  type NodeChange,
  type NodeTypes,
} from '@xyflow/react'
import {
  AlignStartVertical,
  BoxSelect,
  Clapperboard,
  ClipboardCopy,
  Copy,
  CopyPlus,
  Crosshair,
  Film,
  Image as ImageIcon,
  Layers,
  Lock,
  LockOpen,
  Maximize,
  Music,
  Scissors,
  Trash2,
  Type,
  Upload,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import {
  NODE_SPECS,
  kindsCompatible,
  validateConnection,
  type NodeType,
  type ScenvoDocument,
} from '@scenvo/core'

import { AlignmentGuides } from './AlignmentGuides'
import { AudioNode } from './nodes/AudioNode'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { GroupNode } from './nodes/GroupNode'
import { ImageNode } from './nodes/ImageNode'
import { KIND_COLOR } from './nodes/NodeShell'
import { ScriptNode } from './nodes/ScriptNode'
import { TextNode } from './nodes/TextNode'
import { VideoNode } from './nodes/VideoNode'
import { CanvasOverlay } from './CanvasOverlay'
import { GlowEdge, type ScenvoEdgeData } from './edges/GlowEdge'
import { computeAlignment, type Guide } from '@/lib/alignment'
import type { MessageKey } from '@/i18n/messages'
import { hydrateMediaPreviews } from '@/lib/hydrate'
import { placeAssetAsNode } from '@/lib/attach'
import { pickAnyMediaFile } from '@/lib/files'
import { kindOfFile, MediaImportError, importFile } from '@/lib/media'
import { useCanvasStore } from '@/store/canvasStore'
import { useI18n, useUiStore } from '@/store/uiStore'

/** Stable identity: defining this inline would remount every node on render. */
const nodeTypes: NodeTypes = {
  text: TextNode,
  image: ImageNode,
  video: VideoNode,
  audio: AudioNode,
  script: ScriptNode,
  group: GroupNode,
}

// 'default' is React Flow's built-in bezier curve. There is no 'bezier' type
// in v12 — asking for one silently falls back with a console warning.
const defaultEdgeOptions = {
  type: 'scenvo',
  style: { stroke: 'rgb(var(--line-strong))' },
}

const edgeTypes = { scenvo: GlowEdge }

interface CanvasProps {
  /** Called when the user drops an unsupported file, for a toast. */
  onUnsupportedDrop?: (fileName: string) => void
}

export function Canvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  )
}

function CanvasInner({ onUnsupportedDrop }: CanvasProps) {
  const doc = useCanvasStore((s) => s.doc)
  const selection = useCanvasStore((s) => s.selection)
  const moveNodes = useCanvasStore((s) => s.moveNodes)
  const connect = useCanvasStore((s) => s.connect)
  const removeEdges = useCanvasStore((s) => s.removeEdges)
  const setSelection = useCanvasStore((s) => s.setSelection)
  const setViewport = useCanvasStore((s) => s.setViewport)
  const addNode = useCanvasStore((s) => s.addNode)
  const addLinkedNode = useCanvasStore((s) => s.addLinkedNode)
  const applyMedia = useCanvasStore((s) => s.applyMedia)
  const removeNodes = useCanvasStore((s) => s.removeNodes)
  const duplicateNodes = useCanvasStore((s) => s.duplicateNodes)
  const copyNodes = useCanvasStore((s) => s.copyNodes)
  const pasteNodes = useCanvasStore((s) => s.pasteNodes)
  const groupSelection = useCanvasStore((s) => s.groupSelection)
  const ungroup = useCanvasStore((s) => s.ungroup)
  const toggleLock = useCanvasStore((s) => s.toggleLock)
  const bringToFront = useCanvasStore((s) => s.bringToFront)
  const alignNodes = useCanvasStore((s) => s.alignNodes)
  const selectAllNodes = useCanvasStore((s) => s.selectAllNodes)

  const runningNodeId = useCanvasStore((s) => s.runningNodeId)
  const theme = useUiStore((s) => s.theme)
  const pushToast = useUiStore((s) => s.pushToast)
  const setFlowApi = useUiStore((s) => s.setFlowApi)
  const readOnly = useUiStore((s) => s.readOnly)
  const snapEnabled = useUiStore((s) => s.snapEnabled)
  const edgesVisible = useUiStore((s) => s.edgesVisible)
  const { t } = useI18n()

  const { screenToFlowPosition, fitView, zoomIn, zoomOut, zoomTo, setCenter } = useReactFlow()
  const viewport = useViewport()

  /** Guides are kept in a ref as well so the drag handler reads a fresh value. */
  const [guides, setGuides] = useState<Guide[]>([])
  const viewportRef = useRef(viewport)
  viewportRef.current = viewport

  /**
   * A node the user has zoomed into, or null.
   *
   * Focus is a lightweight zoom-to-node rather than a modal: the rest of the
   * canvas dims, so attention lands on one node without losing the sense of
   * where it sits in the graph.
   */
  const [focusedId, setFocusedId] = useState<string | null>(null)

  type MenuState =
    | { kind: 'canvas'; position: { x: number; y: number }; world: { x: number; y: number } }
    | { kind: 'node'; position: { x: number; y: number }; nodeId: string }
    | { kind: 'edge'; position: { x: number; y: number }; edgeId: string }

  const [menu, setMenu] = useState<MenuState | null>(null)

  /**
   * A connection dragged out onto empty canvas.
   *
   * Dropping a wire on nothing is the most natural way to say "and then this",
   * so it opens a short list of the node types that can legally receive what the
   * source produces — an image offers video and image, a video offers video —
   * and picking one creates the node already wired up. The offer is filtered by
   * the same compatibility table the connect validator uses, so the menu can
   * never suggest a node that would then refuse the edge.
   */
  type QuickAddState = {
    sourceId: string
    /** The output the wire left from, so the new edge starts where it looked. */
    sourceHandle?: string
    /** World position of the drop, treated as the new node's centre. */
    world: { x: number; y: number }
    /** Screen position, where the palette appears. */
    screen: { x: number; y: number }
  }

  const [quickAdd, setQuickAdd] = useState<QuickAddState | null>(null)

  // Expose a few camera helpers to chrome rendered outside the provider.
  useEffect(() => {
    setFlowApi({
      screenToFlowPosition,
      fitView: (options) => void fitView(options),
      zoomIn: () => void zoomIn({ duration: 160 }),
      zoomOut: () => void zoomOut({ duration: 160 }),
      zoomTo: (level) =>
        void zoomTo(level, { duration: 220 }),
    })
    return () => setFlowApi(null)
  }, [fitView, screenToFlowPosition, setFlowApi, zoomIn, zoomOut])

  const [nodes, setNodes] = useState<Node[]>([])
  const [edges, setEdges] = useState<Edge[]>([])

  /**
   * While a node is being dragged we let React Flow own the position and skip
   * re-deriving from the document, otherwise every pointer move would fight the
   * store for control of the node.
   */
  const draggingRef = useRef(false)

  // --- document -> React Flow ---------------------------------------------

  useEffect(() => {
    if (draggingRef.current) return
    setNodes(toFlowNodes(doc, selection))
    setEdges(toFlowEdges(doc, runningNodeId))
    // Selection is intentionally excluded: it is mirrored into React Flow by
    // the change handler below, and re-deriving on every click would reset
    // drag state mid-gesture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, runningNodeId])

  // --- React Flow -> document ---------------------------------------------

  const handleNodesChange = useCallback(
    (changes: NodeChange<Node>[]) => {
      const hasDrag = changes.some(
        (change) =>
          change.type === 'position' && (change as { dragging?: boolean }).dragging,
      )
      if (hasDrag) draggingRef.current = true

      // A resize drag ends the same way a move drag does.
      const resizing = changes.some(
        (change) => change.type === 'dimensions' && (change as { resizing?: boolean }).resizing,
      )
      if (resizing) draggingRef.current = true

      setNodes((current) => applyNodeChanges(changes, current))
    },
    [],
  )

  /**
   * Mirrors React Flow's selection into the store after the fact.
   *
   * Doing this inside the `setNodes` updater would update another component
   * during render, which React warns about and which makes state ordering
   * fragile. An effect keeps the write on the outside.
   */
  useEffect(() => {
    const selectedIds = nodes.filter((n) => n.selected).map((n) => n.id)
    const current = useCanvasStore.getState().selection
    if (
      selectedIds.length === current.length &&
      selectedIds.every((id) => current.includes(id))
    ) {
      return
    }
    setSelection(selectedIds)
  }, [nodes, setSelection])

  const handleNodeDragStop = useCallback(
    (_event: unknown, node: Node, dragged: Node[]) => {
      draggingRef.current = false
      setGuides([])

      const updates = dragged
        .filter((n) => !n.parentId)
        .map((n) => ({ id: n.id, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) } }))

      if (updates.length > 0) {
        moveNodes(updates, { label: updates.length > 1 ? 'Move nodes' : 'Move node' })
      } else {
        moveNodes([{ id: node.id, position: { x: Math.round(node.position.x), y: Math.round(node.position.y) } }], {
          label: 'Move node',
        })
      }
    },
    [moveNodes],
  )

  /**
   * Alignment guides while dragging.
   *
   * The snap offset is applied to the node's React Flow position directly. The
   * document is untouched until drag end, so this cannot pollute history.
   */
  const handleNodeDrag = useCallback(
    (_event: unknown, node: Node, dragged: Node[]) => {
      // Snapping off means the user wants free placement, so skip the guides too.
      if (!snapEnabled) {
        if (guides.length > 0) setGuides([])
        return
      }

      const zoom = viewportRef.current.zoom
      const draggingIds = new Set(dragged.map((n) => n.id))
      const draggedDocs = doc.nodes.filter((n) => draggingIds.has(n.id))
      const others = doc.nodes.filter((n) => !draggingIds.has(n.id) && n.type !== 'group')

      if (draggedDocs.length === 0) return

      // Reflect the live React Flow position into the nodes we measure, since
      // the document still holds the pre-drag position.
      const measured = draggedDocs.map((n) => {
        const live = dragged.find((d) => d.id === n.id)
        return live
          ? { ...n, position: { x: live.position.x, y: live.position.y } }
          : n
      })

      const result = computeAlignment(measured, others, zoom, { snap: true })
      setGuides(result.guides)

      // Apply the snap to React Flow's local node array only. Writing it to the
      // document here would commit an undo entry on every pointer move, and the
      // final position is captured by `onNodeDragStop` anyway.
      if (result.snapX !== 0 || result.snapY !== 0) {
        setNodes((current) =>
          current.map((candidate) =>
            candidate.id === node.id
              ? {
                  ...candidate,
                  position: {
                    x: candidate.position.x + result.snapX,
                    y: candidate.position.y + result.snapY,
                  },
                }
              : candidate,
          ),
        )
      }
    },
    [doc.nodes, snapEnabled, guides.length],
  )

  const handleEdgesChange = useCallback(
    (changes: EdgeChange<Edge>[]) => {
      const removed = changes
        .filter((change): change is EdgeChange<Edge> & { type: 'remove' } => change.type === 'remove')
        .map((change) => change.id)

      if (removed.length > 0) {
        removeEdges(removed)
        return
      }
      setEdges((current) => applyEdgeChanges(changes, current))
    },
    [removeEdges],
  )

  const handleConnect = useCallback(
    (connection: Connection) => {
      const result = connect(
        connection.source,
        connection.target,
        connection.sourceHandle ?? undefined,
        connection.targetHandle ?? undefined,
      )
      if (!result.ok) {
        pushToast(result.message, 'error')
      }
    },
    [connect, pushToast],
  )

  /** Rejects invalid targets while the user is still dragging the connection. */
  const isValidConnection = useCallback(
    (connection: Connection | Edge) => {
      const source = 'source' in connection ? connection.source : undefined
      const target = 'target' in connection ? connection.target : undefined
      if (!source || !target) return false
      if (source === target) return false

      const store = useCanvasStore.getState()
      const check = checkConnection(
        store.doc,
        source,
        target,
        connection.sourceHandle ?? undefined,
        connection.targetHandle ?? undefined,
      )
      return check
    },
    [],
  )

  /**
   * Opening the quick-add palette when a wire is released over nothing.
   *
   * Only drags that start from an output are handled: the reverse gesture would
   * mean "create a node that *feeds* this one", which needs a different list and
   * reads as a different idea. Leaving it alone is better than guessing.
   */
  const handleConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      // Landed on a node — React Flow has already accepted or rejected it.
      if (state.isValid || state.toNode) return

      const from = state.fromNode
      if (!from || state.fromHandle?.type !== 'source') return

      const point = 'changedTouches' in event ? event.changedTouches[0] : event
      if (!point) return

      // Nothing to offer (every input would refuse this kind) means nothing
      // should open: an empty menu reads as a bug.
      const options = quickAddOptions(
        useCanvasStore.getState().doc,
        from.id,
        state.fromHandle?.id ?? undefined,
      )
      if (options.length === 0) return

      const world = screenToFlowPosition({ x: point.clientX, y: point.clientY })
      setQuickAdd({
        sourceId: from.id,
        sourceHandle: state.fromHandle?.id ?? undefined,
        world: { x: world.x, y: world.y },
        screen: { x: point.clientX, y: point.clientY },
      })
    },
    [screenToFlowPosition],
  )

  const createFromDrop = useCallback(
    (type: NodeType) => {
      if (!quickAdd) return
      const size = NODE_SPECS[type].size
      // `addLinkedNode` both creates the node and wires it, as one undo step.
      addLinkedNode(
        quickAdd.sourceId,
        type,
        {
          x: Math.round(quickAdd.world.x - size.width / 2),
          y: Math.round(quickAdd.world.y - size.height / 2),
        },
        {},
        { sourceHandle: quickAdd.sourceHandle },
      )
      setQuickAdd(null)
    },
    [addLinkedNode, quickAdd],
  )

  // The scissors lives inside the edge component, which has no store access by
  // design. It announces the gesture and the canvas performs it, keeping the
  // single write path intact.
  useEffect(() => {
    const onCut = (event: Event) => {
      const detail = (event as CustomEvent<{ edgeId: string }>).detail
      if (!detail?.edgeId) return
      removeEdges([detail.edgeId])
    }
    document.addEventListener('scenvo:cut-edge', onCut)
    return () => document.removeEventListener('scenvo:cut-edge', onCut)
  }, [removeEdges])

  const handleMoveEnd = useCallback(
    (_event: unknown, viewport: { x: number; y: number; zoom: number }) => {
      setViewport(viewport)
    },
    [setViewport],
  )

  // --- drop and double click ----------------------------------------------

  const handleDrop = useCallback(
    async (event: React.DragEvent) => {
      event.preventDefault()

      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY })

      /**
       * An asset dragged out of the library.
       *
       * Checked before a plain file drop because both arrive as a drag carrying
       * data: an asset drag has its id under a custom type and no `files` entry.
       */
      const assetId = event.dataTransfer.getData('application/scenvo-asset')
      if (assetId) {
        const placed = await placeAssetAsNode(assetId, position)
        if (!placed) pushToast(t('assets.placeFailed', { name: assetId }), 'error')
        return
      }

      // A node dragged out of the palette.
      const paletteType = event.dataTransfer.getData('application/scenvo-node')
      if (paletteType) {
        const type = paletteType as NodeType
        const size = NODE_SPECS[type].size
        addNode(type, {
          x: Math.round(position.x - size.width / 2),
          y: Math.round(position.y - size.height / 2),
        })
        return
      }

      // A file dragged from the desktop.
      const file = event.dataTransfer.files[0]
      if (!file) return

      const kind = kindOfFile(file)
      if (!kind) {
        onUnsupportedDrop?.(file.name)
        return
      }

      const size = NODE_SPECS[kind].size
      const nodePosition = {
        x: Math.round(position.x - size.width / 2),
        y: Math.round(position.y - size.height / 2),
      }

      const id = addNode(kind, nodePosition)
      if (!id) return

      // Ingest immediately rather than waiting for the node to mount: the file
      // is already in hand and the node simply appears with its media loaded.
      try {
        const media = await importFile(file)
        applyMedia(
          id,
          {
            assetId: media.assetId,
            previewUrl: media.previewUrl,
            fileName: media.name,
            mime: media.mime,
            width: media.width,
            height: media.height,
            duration: media.duration,
            waveform: media.waveform,
          },
          // The node ends up a different size than the spec's default, so the drop
          // point has to be re-applied once that size is known.
          { center: position },
        )
      } catch (error) {
        pushToast(
          error instanceof MediaImportError ? error.message : 'Could not import this file.',
          'error',
        )
      }
    },
    [addNode, applyMedia, onUnsupportedDrop, pushToast, screenToFlowPosition, t],
  )

  /**
   * Creates a node from a picked file, typing the node from the file itself.
   *
   * The alternative — asking which kind of node to make — is a question the file
   * already answers, and it is the one place in the UI where a wrong answer is
   * unrecoverable without deleting the node.
   *
   * The import happens right here rather than being deferred to the node. Waiting
   * for the node to mount and then bouncing the file off it needs a listener on
   * the other end, and for a while there was none: the node appeared, stayed
   * empty, and the file was gone.
   */
  const uploadAt = useCallback(
    async (at: { x: number; y: number }) => {
      const picked = await pickAnyMediaFile()
      if (!picked) return

      const kind = kindOfFile(picked)
      if (!kind) {
        pushToast(t('canvas.unsupported', { name: picked.name }), 'error')
        return
      }

      const size = NODE_SPECS[kind].size
      const id = addNode(kind, {
        x: Math.round(at.x - size.width / 2),
        y: Math.round(at.y - size.height / 2),
      })
      if (!id) return

      try {
        const media = await importFile(picked)
        applyMedia(
          id,
          {
            assetId: media.assetId,
            previewUrl: media.previewUrl,
            fileName: media.name,
            mime: media.mime,
            width: media.width,
            height: media.height,
            duration: media.duration,
            waveform: media.waveform,
          },
          { center: at },
        )
      } catch (error) {
        pushToast(
          error instanceof MediaImportError
            ? error.message
            : t('canvas.unsupported', { name: picked.name }),
          'error',
        )
      }
    },
    [addNode, applyMedia, pushToast, t],
  )

  const handleDoubleClick = useCallback(
    (event: React.MouseEvent) => {
      const nodeElement = (event.target as HTMLElement).closest('.react-flow__node')

      // Double-clicking a node focuses it; the node's own title field stops
      // propagation, so renaming still works.
      if (nodeElement) {
        if (readOnly) return
        const nodeId = nodeElement.getAttribute('data-id')
        if (!nodeId) return

        const target = doc.nodes.find((n) => n.id === nodeId)
        if (!target) return

        setSelection([nodeId])
        setFocusedId(nodeId)

        void setCenter(
          target.position.x + target.size.width / 2,
          target.position.y + target.size.height / 2,
          { zoom: 1.1, duration: 320 },
        )
        return
      }

      if (readOnly) return

      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY })
      addNode('text', { x: position.x, y: position.y })
    },
    [addNode, doc.nodes, readOnly, screenToFlowPosition, setCenter, setSelection],
  )

  /** Leaves focus mode. Also called by Escape. */
  const exitFocus = useCallback(() => {
    if (!focusedId) return
    setFocusedId(null)
    void fitView({ padding: 0.18, duration: 280 })
  }, [fitView, focusedId])

  useEffect(() => {
    if (!focusedId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        exitFocus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [exitFocus, focusedId])

  // --- context menu -------------------------------------------------------

  const handleContextMenu = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault()

      const target = event.target as HTMLElement
      const nodeElement = target.closest('.react-flow__node')
      const edgeElement = target.closest('.react-flow__edge')
      const world = screenToFlowPosition({ x: event.clientX, y: event.clientY })

      if (edgeElement) {
        const edgeId = edgeElement.getAttribute('data-id')
        if (edgeId) {
          setMenu({
            position: { x: event.clientX, y: event.clientY },
            kind: 'edge',
            edgeId,
          })
          return
        }
      }

      if (nodeElement) {
        const nodeId = nodeElement.getAttribute('data-id')
        if (nodeId) {
          // Right-clicking an unselected node should select it first, the same
          // way every file manager behaves.
          if (!selection.includes(nodeId)) setSelection([nodeId])
          setMenu({
            position: { x: event.clientX, y: event.clientY },
            kind: 'node',
            nodeId,
          })
          return
        }
      }

      setMenu({ position: { x: event.clientX, y: event.clientY }, kind: 'canvas', world })
    },
    [screenToFlowPosition, selection, setSelection],
  )

  const closeMenu = useCallback(() => setMenu(null), [])

  const menuItems = useMemo<MenuItem[]>(() => {
    if (!menu) return []

    if (menu.kind === 'edge') {
      return [
        {
          id: 'delete-edge',
          label: t('action.disconnect'),
          icon: <Scissors size={12} />,
          danger: true,
          onSelect: () => removeEdges([menu.edgeId]),
        },
      ]
    }

    if (menu.kind === 'node') {
      const node = doc.nodes.find((n) => n.id === menu.nodeId)
      const ids = selection.includes(menu.nodeId) ? selection : [menu.nodeId]
      const isGroup = node?.type === 'group'

      return [
        {
          id: 'focus',
          label: t('menu.focus'),
          icon: <Crosshair size={12} />,
          onSelect: () => {
            const target = doc.nodes.find((n) => n.id === menu.nodeId)
            if (!target) return
            setFocusedId(menu.nodeId)
            void setCenter(
              target.position.x + target.size.width / 2,
              target.position.y + target.size.height / 2,
              { zoom: 1.1, duration: 320 },
            )
          },
        },
        {
          id: 'copy',
          label: t('action.copy'),
          icon: <ClipboardCopy size={12} />,
          hint: 'Ctrl C',
          onSelect: () => {
            const count = copyNodes(ids)
            if (count > 0) pushToast(t('toast.copied', { count }), 'success')
          },
        },
        {
          id: 'duplicate-below',
          label: t('action.duplicateBelow'),
          icon: <Copy size={12} />,
          hint: 'Ctrl D',
          // Straight down, not diagonally: duplicating a shot is usually the
          // start of a row, and a copy that lands on top has to be dragged out
          // of the way before it can be used.
          onSelect: () => {
            const copies = duplicateNodes(ids, 'below')
            // Each copy gets its own object URL, so replacing the media on one
            // cannot blank the other.
            void hydrateMediaPreviews(copies)
          },
        },
        {
          id: 'duplicate',
          label: t('action.duplicate'),
          icon: <CopyPlus size={12} />,
          onSelect: () => {
            const copies = duplicateNodes(ids, 'offset')
            void hydrateMediaPreviews(copies)
          },
        },
        {
          id: 'front',
          label: t('panel.bringToFront'),
          icon: <Layers size={12} />,
          onSelect: () => bringToFront(ids),
        },
        {
          id: 'group',
          label: isGroup ? t('action.ungroup') : t('action.group'),
          icon: <BoxSelect size={12} />,
          hint: isGroup ? undefined : 'Ctrl G',
          disabled: !isGroup && ids.length < 1,
          onSelect: () => (isGroup && node ? ungroup(node.id) : groupSelection()),
        },
        {
          id: 'lock',
          label: node?.locked ? t('action.unlock') : t('action.lock'),
          icon: node?.locked ? <LockOpen size={12} /> : <Lock size={12} />,
          onSelect: () => toggleLock(menu.nodeId),
        },
        ids.length > 1
          ? {
              id: 'align-left',
              label: t('action.alignLeft'),
              icon: <AlignStartVertical size={12} />,
              separatorBefore: true,
              onSelect: () => alignNodes(ids, 'left'),
            }
          : {
              id: 'align-left-single',
              label: t('action.alignLeft'),
              icon: <AlignStartVertical size={12} />,
              separatorBefore: true,
              disabled: true,
              onSelect: () => undefined,
            },
        {
          id: 'delete',
          label: t('action.delete'),
          icon: <Trash2 size={12} />,
          hint: 'Del',
          danger: true,
          separatorBefore: true,
          onSelect: () => removeNodes(ids),
        },
      ]
    }

    // Canvas menu: create a node where the user clicked. Five entries, bare
    // nouns — 文本/图片/视频/音频/上传. Script nodes live in the top palette
    // instead: they are authored once per project, not dropped mid-canvas.
    const at = menu.world
    return [
      {
        id: 'new-text',
        label: t('menu.newText'),
        icon: <Type size={12} />,
        hint: 'T',
        onSelect: () => addNode('text', { x: at.x, y: at.y }),
      },
      {
        id: 'new-image',
        label: t('menu.newImage'),
        icon: <ImageIcon size={12} />,
        onSelect: () => addNode('image', { x: at.x, y: at.y }),
      },
      {
        id: 'new-video',
        label: t('menu.newVideo'),
        icon: <Film size={12} />,
        onSelect: () => addNode('video', { x: at.x, y: at.y }),
      },
      {
        id: 'new-audio',
        label: t('menu.newAudio'),
        icon: <Music size={12} />,
        onSelect: () => addNode('audio', { x: at.x, y: at.y }),
      },
      {
        id: 'upload',
        label: t('menu.upload'),
        icon: <Upload size={12} />,
        // The node type comes from the file, not from the menu: picking a clip
        // here should not land you with an empty image node.
        onSelect: () => void uploadAt(at),
      },
      {
        id: 'copy',
        label: t('action.copy'),
        icon: <ClipboardCopy size={12} />,
        hint: 'Ctrl C',
        // Copying the selection from empty canvas: the gesture is "I want these
        // again", and the menu is where you look for it.
        disabled: selection.length === 0,
        onSelect: () => {
          const count = copyNodes(selection)
          if (count > 0) pushToast(t('toast.copied', { count }), 'success')
        },
      },
      {
        id: 'paste-here',
        label: t('menu.pasteHere'),
        icon: <ClipboardCopy size={12} />,
        hint: 'Ctrl V',
        // Pasted nodes are centred on the click, so "paste here" means here.
        onSelect: () => {
          const pasted = pasteNodes(at)
          if (pasted.length > 0) void hydrateMediaPreviews(pasted)
        },
      },
      {
        id: 'select-all',
        label: t('menu.selectAll'),
        icon: <BoxSelect size={12} />,
        hint: 'Ctrl A',
        separatorBefore: true,
        onSelect: () => selectAllNodes(),
      },
      {
        id: 'fit',
        label: t('menu.fitView'),
        icon: <Maximize size={12} />,
        hint: 'Shift 1',
        onSelect: () => void fitView({ padding: 0.18, duration: 240 }),
      },
    ]
  }, [
    addNode,
    alignNodes,
    bringToFront,
    uploadAt,
    copyNodes,
    pasteNodes,
    selection,
    doc.nodes,
    duplicateNodes,
    fitView,
    groupSelection,
    menu,
    removeEdges,
    removeNodes,
    selectAllNodes,
    selection,
    setCenter,
    t,
    toggleLock,
    ungroup,
  ])


  /**
   * Node types offered after a wire is dropped on empty canvas.
   *
   * Order matters: video first, because a graph in this tool almost always ends
   * in a shot, and the palette should land on the likeliest answer.
   */
  const quickAddItems = useMemo<MenuItem[]>(() => {
    if (!quickAdd) return []

    return quickAddOptions(doc, quickAdd.sourceId, quickAdd.sourceHandle).map((type) => ({
      id: `quick-${type}`,
      label: t(QUICK_ADD_LABEL[type]),
      icon: QUICK_ADD_ICON[type],
      onSelect: () => createFromDrop(type),
    }))
  }, [createFromDrop, doc, quickAdd, t])

  /**
   * Port proximity.
   *
   * A port is a 20px ring, so the last few pixels before it decide whether a
   * wire starts. Tracking the pointer over the canvas lets every port lean
   * toward it and light up before it is actually reached; the existing hover
   * glow and ping still take over once the pointer arrives. Work is throttled
   * to one frame and measured in screen space, so zoom needs no special case.
   */
  const rootRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return

    const NEAR = 34
    const PULL = 3
    const INTERVAL = 32
    let last = 0
    let x = 0
    let y = 0

    const reset = (handle: HTMLElement) => {
      handle.classList.remove('is-near')
      handle.style.removeProperty('--pull-x')
      handle.style.removeProperty('--pull-y')
    }

    const update = () => {
      for (const handle of root.querySelectorAll<HTMLElement>('.scenvo-port')) {
        const rect = handle.getBoundingClientRect()
        const dx = x - (rect.left + rect.width / 2)
        const dy = y - (rect.top + rect.height / 2)
        const distance = Math.hypot(dx, dy)

        if (distance > NEAR) {
          reset(handle)
          continue
        }

        handle.classList.add('is-near')
        // The lean grows as the pointer approaches, capped so the ring never
        // leaves its port.
        const pull = (1 - distance / NEAR) * PULL
        const divisor = distance || 1
        handle.style.setProperty('--pull-x', `${((dx / divisor) * pull).toFixed(2)}px`)
        handle.style.setProperty('--pull-y', `${((dy / divisor) * pull).toFixed(2)}px`)
      }
    }

    const onMove = (event: PointerEvent) => {
      x = event.clientX
      y = event.clientY

      // Time-based throttle rather than an animation frame: this only nudges a
      // few decorative pixels, and pointer moves can arrive far faster than the
      // effect could be seen.
      const now = performance.now()
      if (now - last < INTERVAL) return
      last = now
      update()
    }

    const onLeave = () => {
      for (const handle of root.querySelectorAll<HTMLElement>('.scenvo-port.is-near')) {
        reset(handle)
      }
    }

    root.addEventListener('pointermove', onMove)
    root.addEventListener('pointerleave', onLeave)
    window.addEventListener('blur', onLeave)
    return () => {
      root.removeEventListener('pointermove', onMove)
      root.removeEventListener('pointerleave', onLeave)
      window.removeEventListener('blur', onLeave)
    }
  }, [])

  // Fit the view once on first mount so an existing project opens framed.
  const fittedRef = useRef(false)
  useEffect(() => {
    if (fittedRef.current) return
    if (doc.nodes.length === 0) {
      fittedRef.current = true
      return
    }
    fittedRef.current = true
    const timer = window.setTimeout(() => {
      void fitView({ padding: 0.18, duration: 240 })
    }, 60)
    return () => window.clearTimeout(timer)
  }, [doc.nodes.length, fitView])

  const minimapNodeColor = useMemo(
    () => (node: Node) => {
      const type = (node.type ?? 'text') as NodeType
      return KIND_COLOR[type] ?? KIND_COLOR.group
    },
    [],
  )

  return (
    <div ref={rootRef} className={`relative h-full w-full ${readOnly ? 'is-readonly' : ''}`}>
      <ReactFlow
        nodes={nodes}
        edges={edgesVisible ? edges : []}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onConnect={handleConnect}
        onConnectEnd={handleConnectEnd}
        onMoveEnd={handleMoveEnd}
        onContextMenu={handleContextMenu}
        onPaneClick={closeMenu}
        onDrop={(event) => void handleDrop(event)}
        onDragOver={(event) => {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }}
        onDoubleClick={handleDoubleClick}
        isValidConnection={isValidConnection}
        connectionMode={ConnectionMode.Strict}
        connectionLineType={ConnectionLineType.Bezier}
        // A generous snap radius: the drop target is a 12px bead on each node,
        // and a wire that lands "close enough" should connect rather than open
        // the create palette.
        connectionRadius={30}
        defaultEdgeOptions={defaultEdgeOptions}
        selectionMode={SelectionMode.Partial}
        selectionOnDrag
        panOnDrag={[1]}
        panActivationKeyCode="Space"
        multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
        deleteKeyCode={null}
        // Read-only is enforced here as well as in the store: React Flow must
        // not start a drag it will be told to discard.
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        elementsSelectable
        minZoom={0.1}
        maxZoom={2.5}
        snapToGrid
        snapGrid={[8, 8]}
        defaultViewport={doc.viewport}
        className="bg-surface-0"
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={22}
          size={1.4}
          color="rgb(var(--canvas-dot))"
        />

        <MiniMap
          pannable
          zoomable
          nodeColor={minimapNodeColor}
          nodeStrokeWidth={0}
          maskColor={theme === 'dark' ? 'rgba(9,9,10,.72)' : 'rgba(245,245,246,.72)'}
          style={{ width: 168, height: 112 }}
          position="bottom-right"
        />
      </ReactFlow>

      {/* Focus mode dims everything except the focused node. The overlay sits
          above the canvas but below the chrome, so the toolbar stays usable. */}
      {focusedId ? (
        <>
          <div
            className="pointer-events-none absolute inset-0 z-[5] bg-surface-0/55"
            aria-hidden
          />
          <div className="pointer-events-auto absolute left-1/2 top-3 z-20 flex -translate-x-1/2
            items-center gap-2 rounded-md border border-line bg-surface-1/95 px-2.5 py-1
            shadow-float backdrop-blur">
            <span className="text-2xs text-ink-2">{t('focus.hint')}</span>
            <button
              type="button"
              className="rounded px-1.5 py-0.5 text-2xs text-accent transition-colors
                hover:bg-accent/12"
              onClick={exitFocus}
            >
              {t('focus.exit')}
            </button>
          </div>
        </>
      ) : null}

      <AlignmentGuides guides={guides} />

      {menu ? (
        <ContextMenu
          position={menu.position}
          items={menuItems}
          onClose={closeMenu}
          title={
            menu.kind === 'node'
              ? t('menu.node')
              : menu.kind === 'edge'
                ? t('menu.edge')
                : t('menu.canvas')
          }
        />
      ) : null}

      {/* Wired-up creation: the palette that opens where a connection was
          released on empty canvas. */}
      {quickAdd && quickAddItems.length > 0 ? (
        <ContextMenu
          position={quickAdd.screen}
          items={quickAddItems}
          onClose={() => setQuickAdd(null)}
          title={t('menu.addNode')}
        />
      ) : null}

      <CanvasOverlay />
    </div>
  )
}

// --- mapping helpers --------------------------------------------------------

function toFlowNodes(doc: ScenvoDocument, selectedIds: string[]): Node[] {
  const selected = new Set(selectedIds)

  return doc.nodes.map((node) => ({
    id: node.id,
    type: node.type,
    position: node.position,
    selected: selected.has(node.id),
    draggable: !node.locked,
    data: {},
    // Groups must paint behind their children, so they get a negative z-index.
    zIndex: node.zIndex ?? (node.type === 'group' ? -1 : 0),
    style: {
      width: node.size.width,
      height: node.size.height,
    },
    // React Flow needs the size for edge routing; mirror what style declares.
    width: node.size.width,
    height: node.size.height,
    measured: { width: node.size.width, height: node.size.height },
    className: node.locked ? 'scenvo-locked' : undefined,
    connectable: node.type !== 'group',
  })) as Node[]
}

function toFlowEdges(doc: ScenvoDocument, runningNodeId: string | null): Edge[] {
  return doc.edges.map((edge) => {
    // Colour a connection by the kind of value it carries. Without this every
    // link looks identical and a graph of any size becomes unreadable.
    const source = doc.nodes.find((n) => n.id === edge.source)
    const kind = source ? NODE_SPECS[source.type].outputs.find(
      (port) => port.id === (edge.sourceHandle ?? 'out'),
    )?.kind : undefined
    const color = kind ? EDGE_COLOR[kind] : 'rgb(var(--line-strong))'

    // A link animates while the node it leaves is producing something, which
    // makes the direction of work readable without opening a panel.
    const running = runningNodeId === edge.source

    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle ?? 'out',
      targetHandle: edge.targetHandle ?? 'in',
      type: 'scenvo',
      data: { kind, color, running } satisfies ScenvoEdgeData,
    }
  }) as Edge[]
}

/** Edge colour per payload kind, matching the node accents. */
const EDGE_COLOR: Record<string, string> = {
  text: KIND_COLOR.text,
  image: KIND_COLOR.image,
  video: KIND_COLOR.video,
  audio: KIND_COLOR.audio,
  any: KIND_COLOR.group,
}

/** Candidate node types for the drop-to-create palette, most likely first. */
const QUICK_ADD_ORDER: NodeType[] = ['video', 'image', 'audio', 'text', 'script']

const QUICK_ADD_LABEL: Record<NodeType, MessageKey> = {
  text: 'menu.newText',
  image: 'menu.newImage',
  video: 'menu.newVideo',
  audio: 'menu.newAudio',
  script: 'menu.newScript',
  group: 'menu.node',
}

const QUICK_ADD_ICON: Record<NodeType, ReactNode> = {
  text: <Type size={12} />,
  image: <ImageIcon size={12} />,
  video: <Film size={12} />,
  audio: <Music size={12} />,
  script: <Clapperboard size={12} />,
  group: <BoxSelect size={12} />,
}

/**
 * Node types that can legally receive what `sourceId` sends out of `sourceHandle`.
 *
 * The dragged handle decides the offer: a script node's keyframe output is an
 * image, so it must suggest image consumers, not prompt editors. Filtering by
 * `kindsCompatible` — the same table `connect` validates against — is what keeps
 * the palette from proposing a node that would then refuse the edge.
 */
function quickAddOptions(
  doc: ScenvoDocument,
  sourceId: string,
  sourceHandle?: string,
): NodeType[] {
  const source = doc.nodes.find((node) => node.id === sourceId)
  if (!source) return []

  const outputs = NODE_SPECS[source.type].outputs
  const outPort =
    (sourceHandle && outputs.find((port) => port.id === sourceHandle)) || outputs[0]
  if (!outPort) return []

  return QUICK_ADD_ORDER.filter((type) =>
    NODE_SPECS[type].inputs.some((port) => kindsCompatible(outPort.kind, port.kind)),
  )
}

/**
 * Live connection feedback. Delegates to the same validator the store uses, so
 * what the cursor shows and what `connect` accepts can never diverge.
 */
function checkConnection(
  doc: ScenvoDocument,
  source: string,
  target: string,
  sourceHandle?: string | null,
  targetHandle?: string | null,
): boolean {
  return validateConnection(
    doc.nodes,
    doc.edges,
    source,
    target,
    sourceHandle ?? 'out',
    targetHandle ?? 'in',
  ).ok
}
