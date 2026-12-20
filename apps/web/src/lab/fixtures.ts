/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Test fixtures.
 *
 * Deterministic project generators used by the lab and by tests. Every value is
 * invented — no real media, no real names — so a generated project is always
 * safe to share.
 *
 * Generation is seeded: the same seed produces the same project, which makes a
 * bug reproducible from a screenshot.
 */

import {
  createDocument,
  createEdge,
  createEmptyShot,
  createNode,
  DOCUMENT_VERSION,
  type ScenvoDocument,
  type ScenvoEdge,
  type ScenvoNode,
  type Shot,
} from '@scenvo/core'

/** Small deterministic PRNG (mulberry32). */
function makeRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(random: () => number, items: readonly T[]): T {
  const index = Math.floor(random() * items.length)
  return items[index] as T
}

const SUBJECTS = [
  'a courier cycling through rain',
  'an empty theatre before the show',
  'a lighthouse in fog',
  'a rooftop garden at dawn',
  'a train platform at midnight',
  'a desk covered in paper birds',
  'a staircase spiralling upward',
  'a lake with a single boat',
]

const MOODS = [
  'cool palette, one warm accent',
  'high contrast, deep shadows',
  'overcast, soft light',
  'amber lamplight, wet surfaces',
  'hazy morning, low saturation',
  'neon reflections, shallow focus',
]

const SHOT_SIZES = ['Wide', 'Medium', 'Close-up', 'Extreme wide', 'Insert', 'Over the shoulder']
const MOVES = ['Locked off', 'Slow push in', 'Handheld drift', 'Pan left', 'Crane up', 'Rack focus']
const SCENES = ['Riverside, dusk', 'Interior, night', 'Street, morning', 'Studio, white cyc', 'Rooftop, dawn']

/**
 * A four-node chain: prompt → image → video, plus audio fed by the same prompt.
 * The smallest project that exercises every port kind.
 */
export function generateSmallProject(name = 'Fixture — small chain'): ScenvoDocument {
  const doc = createDocument(name)
  doc.version = DOCUMENT_VERSION

  const prompt = createNode('text', {
    position: { x: 80, y: 120 },
    title: 'Look and feel',
    data: {
      text: `${SUBJECTS[0]}. ${MOODS[1]}. 35mm, static camera, shallow depth of field.`,
    },
  })

  const image = createNode('image', {
    position: { x: 460, y: 120 },
    title: 'Keyframe',
    data: { fit: 'cover', alt: 'Generated keyframe' },
  })

  const video = createNode('video', {
    position: { x: 840, y: 120 },
    title: 'Shot 01',
    data: { muted: true, loop: true, prompt: 'Slow push in, rain on the lens' },
  })

  const audio = createNode('audio', {
    position: { x: 840, y: 470 },
    size: { width: 320, height: 170 },
    title: 'Narration',
    data: { volume: 1, prompt: 'Quiet narration, close mic' },
  })

  const script = createNode('script', {
    position: { x: 80, y: 380 },
    title: 'Shot list',
  })
  script.data = {
    synopsis: 'A courier waits out the rain before the last delivery.',
    shots: [
      makeShot(1, 'Riverside, dusk', 'Wide, rain over the river', 'Wide', 'Locked off', '', 5),
      makeShot(2, 'Street, morning', 'Medium, she checks the address', 'Medium', 'Push in', 'Not this one.', 4),
      makeShot(3, 'Interior, night', 'Close on wet gloves', 'Close-up', 'Handheld', '', 3),
    ],
  }

  doc.nodes = [script, prompt, image, video, audio]

  doc.edges = [
    edge(prompt, image, 'out', 'reference'),
    edge(image, video, 'out', 'reference'),
    edge(prompt, video, 'out', 'reference'),
    edge(script, audio, 'out', 'prompt'),
  ]

  doc.viewport = { x: 40, y: 40, zoom: 0.85 }
  return doc
}

/**
 * Three parallel branches of roughly equal length, grouped, with a shared
 * prompt fanning out. Exercises grouping, multi-fan-out and deeper graphs.
 *
 * Node count is stable at 50: sixteen per branch (group, prompt, script, eight
 * frames, four shots, narration) plus two project-level notes.
 */
export function generateMediumProject(name = 'Fixture — 50 nodes'): ScenvoDocument {
  const doc = createDocument(name)
  const random = makeRandom(20261019)

  const nodes: ScenvoNode[] = []
  const edges: ScenvoEdge[] = []

  const branchCount = 3
  const columnGap = 1180
  const rowGap = 900

  for (let branch = 0; branch < branchCount; branch += 1) {
    const originX = branch * columnGap
    const originY = branch * rowGap

    const group = createNode('group', {
      position: { x: originX - 30, y: originY - 60 },
      size: { width: 1100, height: 820 },
      data: { label: `Branch ${branch + 1}` },
    })
    group.zIndex = -1
    nodes.push(group)

    const prompt = createNode('text', {
      position: { x: originX, y: originY },
      title: `Prompt ${branch + 1}`,
      data: { text: `${pick(random, SUBJECTS)}. ${pick(random, MOODS)}.` },
    })
    nodes.push(prompt)

    const script = createNode('script', {
      position: { x: originX, y: originY + 250 },
      size: { width: 300, height: 250 },
      title: `Plan ${branch + 1}`,
      data: {
        synopsis: `Branch ${branch + 1} of the sequence.`,
        shots: Array.from({ length: 4 }, (_, index) =>
          makeShot(
            index + 1,
            pick(random, SCENES),
            pick(random, ['Establishing', 'Reaction', 'Detail', 'Transition']),
            pick(random, SHOT_SIZES),
            pick(random, MOVES),
            '',
            3 + Math.round(random() * 3),
          ),
        ),
      },
    })
    nodes.push(script)

    // Eight frames in a 4×2 grid, each fed by the prompt.
    for (let index = 0; index < 8; index += 1) {
      const column = index % 4
      const row = Math.floor(index / 4)

      const image = createNode('image', {
        position: { x: originX + 360 + column * 180, y: originY + row * 190 },
        size: { width: 160, height: 170 },
        title: `Frame ${branch + 1}.${index + 1}`,
        data: { fit: 'contain' },
      })
      nodes.push(image)
      edges.push(edge(prompt, image, 'out', 'reference'))

      // Every other frame also spawns a shot, keeping the fan-out irregular.
      if (index % 2 === 0) {
        const video = createNode('video', {
          position: { x: originX + 360 + column * 180, y: originY + 420 + row * 190 },
          size: { width: 160, height: 170 },
          title: `Shot ${branch + 1}.${index + 1}`,
          data: { muted: true, loop: true },
        })
        nodes.push(video)
        edges.push(edge(image, video, 'out', 'reference'))
      }
    }

    const audio = createNode('audio', {
      position: { x: originX, y: originY + 530 },
      size: { width: 300, height: 150 },
      title: `Voice ${branch + 1}`,
      data: { volume: 1 },
    })
    nodes.push(audio)
    edges.push(edge(script, audio, 'out', 'prompt'))
  }

  // Two project-level notes so the total lands on exactly fifty.
  const brief = createNode('text', {
    position: { x: -520, y: 0 },
    size: { width: 300, height: 220 },
    title: 'Project brief',
    data: { text: 'Three branches exploring the same subject from different angles.' },
  })

  const checklist = createNode('text', {
    position: { x: -520, y: 280 },
    size: { width: 300, height: 220 },
    title: 'Review checklist',
    data: {
      text: 'Colour continuity across branches.\nAudio levels matched.\nShot 3 of each branch reads as a transition.',
    },
  })

  nodes.push(brief, checklist)

  doc.nodes = nodes
  doc.edges = edges
  doc.viewport = { x: 600, y: 60, zoom: 0.28 }
  return doc
}

/**
 * A wide grid of nodes with a long chain through the middle.
 *
 * Intended for performance work: the point is node count, not meaningful content.
 */
export function generateStressProject(
  count = 200,
  name = 'Fixture — stress 200',
): ScenvoDocument {
  const doc = createDocument(name)
  const random = makeRandom(424242)

  const columns = Math.ceil(Math.sqrt(count))
  const nodes: ScenvoNode[] = []
  const edges: ScenvoEdge[] = []

  const cellW = 300
  const cellH = 240
  const types = ['text', 'image', 'video', 'audio', 'script'] as const

  for (let index = 0; index < count; index += 1) {
    const column = index % columns
    const row = Math.floor(index / columns)
    const type = types[index % types.length] ?? 'text'

    const node = createNode(type, {
      position: { x: column * cellW, y: row * cellH },
      title: `${type} ${index + 1}`,
    })

    if (type === 'text') {
      node.data = { text: `${pick(random, SUBJECTS)} — ${pick(random, MOODS)}` } as never
    }
    if (type === 'script') {
      node.data = {
        synopsis: 'Stress fixture.',
        shots: [makeShot(1, 'Scene', 'Frame', 'Wide', 'Static', '', 3)],
      } as never
    }

    nodes.push(node)

    // Chain horizontally so the graph is connected but never cyclic.
    if (column > 0) {
      const previous = nodes[index - 1]
      if (previous && canConnect(previous.type, type)) {
        edges.push(edge(previous, node, 'out', inputPortOf(type)))
      }
    }
  }

  doc.nodes = nodes
  doc.edges = edges
  doc.viewport = { x: 0, y: 0, zoom: 0.2 }
  return doc
}

/**
 * Two of every node type: one empty to show the placeholder, one populated to
 * show the finished state. The gallery for reviewing a UI change.
 */
export function generateGalleryProject(name = 'Fixture — all node types'): ScenvoDocument {
  const doc = createDocument(name)

  const nodes: ScenvoNode[] = []
  const edges: ScenvoEdge[] = []

  const rowY = 80
  const gap = 380

  // Text: empty and filled.
  const emptyText = createNode('text', {
    position: { x: 80, y: rowY },
    title: 'Text — empty',
  })
  const filledText = createNode('text', {
    position: { x: 80, y: rowY + 260 },
    title: 'Text — filled',
    data: { text: 'Filled text node. Used to check typography, wrapping and scroll behaviour at the smallest allowed height.' },
  })

  // Image: empty and with a generated placeholder gradient.
  const emptyImage = createNode('image', {
    position: { x: 80 + gap, y: rowY },
    title: 'Image — empty',
  })
  const filledImage = createNode('image', {
    position: { x: 80 + gap, y: rowY + 260 },
    title: 'Image — filled',
    data: {
      fit: 'cover',
      alt: 'Placeholder gradient',
      fileName: 'placeholder.png',
      mime: 'image/png',
      width: 512,
      height: 512,
      // A data URL keeps the fixture self-contained: no binary in the repo.
      previewUrl: PLACEHOLDER_PNG,
    },
  })

  const emptyVideo = createNode('video', {
    position: { x: 80 + gap * 2, y: rowY },
    title: 'Video — empty',
  })

  const emptyAudio = createNode('audio', {
    position: { x: 80 + gap * 2, y: rowY + 260 },
    title: 'Audio — empty',
  })

  const filledScript = createNode('script', {
    position: { x: 80 + gap * 3, y: rowY },
    size: { width: 480, height: 420 },
    title: 'Script — filled',
    data: {
      synopsis: 'Gallery fixture with a populated shot list so table layout and row actions are visible.',
      shots: [
        makeShot(1, 'Riverside, dusk', 'Wide establishing, mist', 'Wide', 'Locked off', '', 5),
        makeShot(2, 'Street, morning', 'Medium, subject turns', 'Medium', 'Push in', 'Ready?', 4),
        makeShot(3, 'Interior, night', 'Insert, hands on a dial', 'Insert', 'Static', '', 2),
        makeShot(4, 'Studio, white cyc', 'Close-up, eyes', 'Close-up', 'Rack focus', '(whisper) Now.', 3),
      ],
    },
  })

  const emptyScript = createNode('script', {
    position: { x: 80 + gap * 3, y: rowY + 460 },
    size: { width: 480, height: 260 },
    title: 'Script — empty',
  })

  const group = createNode('group', {
    position: { x: 40, y: rowY - 70 },
    size: { width: gap * 4 + 40, height: 880 },
    data: { label: 'All node types' },
  })
  group.zIndex = -1

  nodes.push(
    group,
    emptyText,
    filledText,
    emptyImage,
    filledImage,
    emptyVideo,
    emptyAudio,
    filledScript,
    emptyScript,
  )

  edges.push(
    // Text feeds the image's prompt port.
    edge(filledText, filledImage, 'out', 'reference'),
    // The script's `keyframes` output feeds the image's `reference` input.
    // Direction matters: `keyframes` is declared on the script node, not on the
    // image node, so reversing it produces an edge React Flow cannot route.
    edge(filledScript, filledImage, 'keyframes', 'reference'),
  )

  doc.nodes = nodes
  doc.edges = edges
  doc.viewport = { x: 0, y: 0, zoom: 0.55 }
  return doc
}

// --- helpers ----------------------------------------------------------------

let shotCounter = 0

function makeShot(
  index: number,
  scene: string,
  description: string,
  shotSize: string,
  cameraMove: string,
  dialogue: string,
  duration: number,
): Shot {
  shotCounter += 1
  const base = createEmptyShot(index)
  return {
    ...base,
    id: `shot_fx${shotCounter}`,
    number: String(index).padStart(2, '0'),
    scene,
    description,
    shotSize,
    cameraMove,
    dialogue,
    duration,
  }
}

function edge(source: ScenvoNode, target: ScenvoNode, sourceHandle: string, targetHandle: string) {
  const result = createEdge(source.id, target.id, sourceHandle, targetHandle)
  return result
}

/** Whether a naive chain between two types would be a valid connection. */
function canConnect(from: string, to: string): boolean {
  const acceptsText = ['image', 'video', 'audio', 'script'].includes(to)
  const emitsText = from === 'text' || from === 'script'
  return emitsText && acceptsText
}

/**
 * The id of the port a text value should enter, per node type.
 *
 * Media nodes take a single `reference` port; audio and script still have a
 * dedicated `prompt`. Fixtures have to name the port explicitly, and naming the
 * wrong one is exactly the kind of drift the Lab's port invariant exists to
 * catch — so the mapping lives in one place instead of inline strings.
 */
function inputPortOf(type: ScenvoNode['type']): string {
  return type === 'image' || type === 'video' ? 'reference' : 'prompt'
}

/**
 * 1×1 transparent PNG. Used so the gallery can show a populated image node
 * without committing a binary asset to the repository.
 */
const PLACEHOLDER_PNG =
  'data:image/svg+xml;base64,' +
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#5B9DF9"/><stop offset="1" stop-color="#4ECBB0"/>
      </linearGradient></defs>
      <rect width="512" height="512" fill="url(#g)"/>
      <text x="256" y="268" font-family="sans-serif" font-size="28" fill="#ffffff"
        text-anchor="middle" opacity="0.85">placeholder</text>
    </svg>`,
  )

export interface FixtureSpec {
  id: string
  labelKey:
    | 'lab.genSmall'
    | 'lab.genMedium'
    | 'lab.genStress'
    | 'lab.genAllTypes'
  hintKey:
    | 'lab.genSmallHint'
    | 'lab.genMediumHint'
    | 'lab.genStressHint'
    | 'lab.genAllTypesHint'
  build: () => ScenvoDocument
}

export const FIXTURES: FixtureSpec[] = [
  {
    id: 'small',
    labelKey: 'lab.genSmall',
    hintKey: 'lab.genSmallHint',
    build: () => generateSmallProject(),
  },
  {
    id: 'medium',
    labelKey: 'lab.genMedium',
    hintKey: 'lab.genMediumHint',
    build: () => generateMediumProject(),
  },
  {
    id: 'stress',
    labelKey: 'lab.genStress',
    hintKey: 'lab.genStressHint',
    build: () => generateStressProject(200),
  },
  {
    id: 'gallery',
    labelKey: 'lab.genAllTypes',
    hintKey: 'lab.genAllTypesHint',
    build: () => generateGalleryProject(),
  },
]
