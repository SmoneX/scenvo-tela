/**
 * Copyright 2026 The Scenvo Authors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Local persistence.
 *
 * Scenvo is local-first: with no server configured, projects and media live in
 * IndexedDB on the machine that opened them. Nothing leaves the browser unless
 * the user explicitly exports a file.
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'

import type { ScenvoDocument } from '@scenvo/core'

export interface ProjectRecord {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  /** Serialised Scenvo document. Stored as an object; IndexedDB clones it. */
  doc: ScenvoDocument
  /** Data URL of a rendered canvas preview, if one has been captured. */
  thumbnail?: string
}

export interface AssetRecord {
  /** Content hash, so identical files are stored once. */
  id: string
  name: string
  mime: string
  size: number
  /** The file as it arrived. Cropping and model uploads read this one. */
  blob: Blob
  /**
   * Display copy, longest edge ≤ 1600px.
   *
   * Optional because records written before derivatives existed do not have one
   * and because non-image kinds do not need one. Everything that *draws* an
   * asset should prefer it: decoding a 24-megapixel original to fill a 320px box
   * is what makes a canvas of photographs feel heavy.
   */
  preview?: Blob
  /** 160px copy for the asset library, so a sidebar list never decodes originals. */
  thumb?: Blob
  width?: number
  height?: number
  duration?: number
  /** Peak-amplitude samples for the audio node's waveform preview. */
  waveform?: number[]
  createdAt: number
}

interface ScenvoDB extends DBSchema {
  projects: {
    key: string
    value: ProjectRecord
    indexes: { 'by-updated': number }
  }
  assets: {
    key: string
    value: AssetRecord
  }
}

const DB_NAME = 'scenvo'
const DB_VERSION = 1

let dbPromise: Promise<IDBPDatabase<ScenvoDB>> | null = null

function getDb(): Promise<IDBPDatabase<ScenvoDB>> {
  dbPromise ??= openDB<ScenvoDB>(DB_NAME, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('projects')) {
        const store = db.createObjectStore('projects', { keyPath: 'id' })
        store.createIndex('by-updated', 'updatedAt')
      }
      if (!db.objectStoreNames.contains('assets')) {
        db.createObjectStore('assets', { keyPath: 'id' })
      }
    },
  })
  return dbPromise
}

/** Whether IndexedDB is usable at all. Private windows may refuse it. */
export function isPersistenceAvailable(): boolean {
  return typeof indexedDB !== 'undefined'
}

// --- projects --------------------------------------------------------------

export async function listProjects(): Promise<ProjectRecord[]> {
  const db = await getDb()
  const all = await db.getAllFromIndex('projects', 'by-updated')
  return all.reverse()
}

export async function getProject(id: string): Promise<ProjectRecord | undefined> {
  const db = await getDb()
  return db.get('projects', id)
}

export async function putProject(record: ProjectRecord): Promise<void> {
  const db = await getDb()
  await db.put('projects', record)
}

export async function deleteProject(id: string): Promise<void> {
  const db = await getDb()
  await db.delete('projects', id)
}

// --- assets ----------------------------------------------------------------

export async function putAsset(asset: AssetRecord): Promise<void> {
  const db = await getDb()
  await db.put('assets', asset)
}

export async function getAsset(id: string): Promise<AssetRecord | undefined> {
  const db = await getDb()
  return db.get('assets', id)
}

export async function getAssets(ids: string[]): Promise<Map<string, AssetRecord>> {
  const db = await getDb()
  const out = new Map<string, AssetRecord>()
  await Promise.all(
    ids.map(async (id) => {
      const record = await db.get('assets', id)
      if (record) out.set(id, record)
    }),
  )
  return out
}

/** Every stored asset, newest first. Used by the asset library panel. */
export async function listAssets(): Promise<AssetRecord[]> {
  const db = await getDb()
  const all = await db.getAll('assets')
  return all.sort((a, b) => b.createdAt - a.createdAt)
}

export async function deleteAsset(id: string): Promise<void> {
  const db = await getDb()
  await db.delete('assets', id)
}

/**
 * Deletes assets that no project references. Called after a project is removed
 * so a long-lived install does not accumulate orphaned media.
 */
export async function collectGarbage(): Promise<number> {
  const db = await getDb()
  const projects = await db.getAll('projects')

  const referenced = new Set<string>()
  for (const project of projects) {
    for (const node of project.doc.nodes) {
      const assetId = (node.data as { assetId?: string }).assetId
      if (assetId) referenced.add(assetId)
    }
  }

  const assetKeys = await db.getAllKeys('assets')
  const orphans = assetKeys.filter((key) => !referenced.has(key))
  await Promise.all(orphans.map((key) => db.delete('assets', key)))
  return orphans.length
}

/** Approximate storage footprint, for the status bar. */
export async function estimateUsage(): Promise<{ usage: number; quota: number } | null> {
  if (!navigator.storage?.estimate) return null
  const { usage = 0, quota = 0 } = await navigator.storage.estimate()
  return { usage, quota }
}

/** Whether the browser has promised not to evict this origin's data. */
export async function isStoragePersisted(): Promise<boolean> {
  if (!navigator.storage?.persisted) return false
  try {
    return await navigator.storage.persisted()
  } catch {
    return false
  }
}

/**
 * Asks the browser to keep this origin's storage out of eviction.
 *
 * Chrome grants this quietly once the site has engagement; Firefox shows a
 * prompt. A refusal is not fatal — the status bar says so, because a project
 * that can be evicted should not look like one that cannot.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  if (!navigator.storage?.persist) return false
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist())
  } catch {
    return false
  }
}
