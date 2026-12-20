/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Runtime self-checks.
 *
 * These are assertions about document invariants, evaluated in the browser
 * against real fixture data. They overlap with the Vitest suite on purpose: the
 * unit tests prove the algorithms, these prove the algorithms still hold for the
 * documents the app can actually produce.
 */

import {
  DOCUMENT_VERSION,
  descendants,
  fromScv,
  hashWithInputs,
  toScv,
  topologicalOrder,
  validateConnection,
  type ScenvoDocument,
} from '@scenvo/core'

import {
  generateGalleryProject,
  generateMediumProject,
  generateSmallProject,
  generateStressProject,
} from './fixtures'

export interface CheckResult {
  id: string
  label: string
  passed: boolean
  detail?: string
}

type Check = (doc: ScenvoDocument) => { passed: boolean; detail?: string }

interface CheckSpec {
  id: string
  label: string
  run: Check
}

/** First divergence between two strings, with surrounding context. */
function firstDifference(
  a: string,
  b: string,
): { index: number; context: string } {
  const limit = Math.min(a.length, b.length)

  for (let index = 0; index < limit; index += 1) {
    if (a[index] !== b[index]) {
      return {
        index,
        context: `A:"${a.slice(Math.max(0, index - 40), index + 40)}" B:"${b.slice(
          Math.max(0, index - 40),
          index + 40,
        )}"`,
      }
    }
  }

  return {
    index: limit,
    context:
      a.length === b.length
        ? '内容相同'
        : `长度不同 A=${a.length} B=${b.length}，尾部A:"${a.slice(limit, limit + 60)}" B:"${b.slice(limit, limit + 60)}"`,
  }
}

const CHECKS: CheckSpec[] = [
  {
    id: 'format',
    label: '文档格式标记与版本合法',
    run: (doc) => ({
      passed: doc.format === 'scenvo' && doc.version === DOCUMENT_VERSION,
      detail: `format=${doc.format} version=${doc.version}`,
    }),
  },
  {
    id: 'unique-ids',
    label: '节点 id 唯一',
    run: (doc) => {
      const ids = doc.nodes.map((n) => n.id)
      const unique = new Set(ids)
      return {
        passed: unique.size === ids.length,
        detail: `${ids.length} 个节点，${unique.size} 个唯一 id`,
      }
    },
  },
  {
    id: 'edges-resolve',
    label: '所有连线端点存在',
    run: (doc) => {
      const ids = new Set(doc.nodes.map((n) => n.id))
      const dangling = doc.edges.filter((e) => !ids.has(e.source) || !ids.has(e.target))
      return { passed: dangling.length === 0, detail: `${dangling.length} 条悬空连线` }
    },
  },
  {
    id: 'ports-declared',
    label: '所有连线指向已声明的端口',
    run: (doc) => {
      const invalid = doc.edges.filter((edge) => {
        const source = doc.nodes.find((n) => n.id === edge.source)
        const target = doc.nodes.find((n) => n.id === edge.target)
        if (!source || !target) return true
        const check = validateConnection(
          doc.nodes,
          doc.edges.filter((e) => e.id !== edge.id),
          edge.source,
          edge.target,
          edge.sourceHandle,
          edge.targetHandle,
        )
        return !check.ok
      })
      return { passed: invalid.length === 0, detail: `${invalid.length} 条非法连线` }
    },
  },
  {
    id: 'acyclic',
    label: '图无环且可拓扑排序',
    run: (doc) => {
      const ordered = topologicalOrder(doc.nodes, doc.edges)
      return {
        passed: ordered !== null,
        detail: ordered ? `排序含 ${ordered.length} 个可执行节点` : '检测到环',
      }
    },
  },
  {
    id: 'no-self-loop',
    label: '无自连接',
    run: (doc) => {
      const loops = doc.edges.filter((e) => e.source === e.target)
      return { passed: loops.length === 0, detail: `${loops.length} 条自连接` }
    },
  },
  {
    id: 'sizes-valid',
    label: '所有节点尺寸为正',
    run: (doc) => {
      const bad = doc.nodes.filter((n) => n.size.width < 1 || n.size.height < 1)
      return { passed: bad.length === 0, detail: `${bad.length} 个非法尺寸` }
    },
  },
  {
    id: 'positions-finite',
    label: '所有坐标有限',
    run: (doc) => {
      const bad = doc.nodes.filter(
        (n) => !Number.isFinite(n.position.x) || !Number.isFinite(n.position.y),
      )
      return { passed: bad.length === 0, detail: `${bad.length} 个非法坐标` }
    },
  },
  {
    id: 'roundtrip',
    label: '序列化往返不丢数据',
    run: (doc) => {
      const first = toScv(doc)
      const parsed = fromScv(first)
      if (!parsed.ok) return { passed: false, detail: parsed.error }

      const second = toScv(parsed.document)

      if (first === second) {
        return {
          passed: true,
          detail: `${parsed.document.nodes.length} 节点 / ${parsed.document.edges.length} 连线`,
        }
      }

      // Byte differences are useless without a location, so report the first
      // place the two strings diverge with a little context.
      const diff = firstDifference(first, second)
      return {
        passed: false,
        detail: `差异在 ${diff.index}: ${JSON.stringify(diff.context)}`,
      }
    },
  },
  {
    id: 'stable-bytes',
    label: '同一文档两次序列化字节相同',
    run: (doc) => ({
      passed: toScv(doc) === toScv(doc),
      detail: '纯函数保证',
    }),
  },
  {
    id: 'no-ephemeral',
    label: '序列化后不含临时 object URL',
    run: (doc) => {
      const text = toScv(doc)
      return {
        passed: !text.includes('blob:'),
        detail: text.includes('blob:') ? '发现 blob: 引用' : '干净',
      }
    },
  },
  {
    id: 'hash-stable',
    label: '内容哈希稳定且对输入敏感',
    run: () => {
      const a = hashWithInputs({ prompt: 'x' }, ['aa', 'bb'])
      const b = hashWithInputs({ prompt: 'x' }, ['bb', 'aa'])
      const c = hashWithInputs({ prompt: 'y' }, ['aa', 'bb'])
      return {
        passed: a === b && a !== c,
        detail: '上游顺序无关，参数变化敏感',
      }
    },
  },
  {
    id: 'reachability',
    label: '下游可达性计算正确',
    run: (doc) => {
      // For every node, its descendants must not include itself in an acyclic
      // graph — a self-inclusion would mean the traversal walked back around.
      const broken = doc.nodes.filter((node) => descendants(node.id, doc.edges).has(node.id))
      return { passed: broken.length === 0, detail: `${broken.length} 个节点可达自身` }
    },
  },
  {
    id: 'groups-behind',
    label: '分组节点层级在子节点之后',
    run: (doc) => {
      const groups = doc.nodes.filter((n) => n.type === 'group')
      const others = doc.nodes.filter((n) => n.type !== 'group')
      if (groups.length === 0 || others.length === 0) return { passed: true, detail: '无分组' }
      const maxGroupZ = Math.max(...groups.map((g) => g.zIndex ?? 0))
      const minOtherZ = Math.min(...others.map((n) => n.zIndex ?? 0))
      return {
        passed: maxGroupZ <= minOtherZ,
        detail: `分组 z=${maxGroupZ}，其他 z≥${minOtherZ}`,
      }
    },
  },
]

/** Fixtures the checks run against, so a failure names the document. */const SUBJECTS: { label: string; build: () => ScenvoDocument }[] = [
  { label: '小项目', build: () => generateSmallProject('check-small') },
  { label: '中项目', build: () => generateMediumProject('check-medium') },
  { label: '压力项目', build: () => generateStressProject(60, 'check-stress') },
  { label: '样板间', build: () => generateGalleryProject('check-gallery') },
]

export interface CheckRun {
  fixture: string
  results: CheckResult[]
}

/** Runs every check against every fixture. */
export function runChecks(): CheckRun[] {
  return SUBJECTS.map(({ label, build }) => {
    const doc = build()
    const results = CHECKS.map((spec) => {
      let outcome: { passed: boolean; detail?: string }
      try {
        outcome = spec.run(doc)
      } catch (error) {
        outcome = { passed: false, detail: (error as Error).message }
      }
      return { id: spec.id, label: spec.label, ...outcome }
    })
    return { fixture: label, results }
  })
}

export const CHECK_COUNT = CHECKS.length * SUBJECTS.length
