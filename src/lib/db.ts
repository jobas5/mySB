import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Entry, Photo } from './types'

/** What a synced file looked like the last time this device and GitHub agreed. */
export interface Base {
  id: string
  path: string
  /** Path the entry asked for, so a file moved by hand isn't moved back. */
  want: string
  /** Git's name for the file's content on GitHub. */
  sha: string
  /** The same for this device's version of the content. */
  hash: string
}

/** The repository this device syncs with. */
export interface Link {
  repo: string
  /** GitHub's number for the repository, which stays the same when it's renamed. */
  repoId?: number
  branch: string
  head?: string
  syncedAt?: number
}

interface Schema extends DBSchema {
  entries: { key: string; value: Entry }
  photos: { key: string; value: Photo }
  base: { key: string; value: Base }
  meta: { key: string; value: Link }
}

let handle: Promise<IDBPDatabase<Schema>> | undefined
let opened: IDBPDatabase<Schema> | undefined

/** The database if it is already open, so a write can start while the window closes. */
export const dbNow = () => opened

export function db() {
  handle ??= openDB<Schema>('mysb', 2, {
    upgrade(d, old) {
      if (old < 1) {
        d.createObjectStore('entries', { keyPath: 'id' })
        d.createObjectStore('photos', { keyPath: 'name' })
      }
      if (old < 2) {
        d.createObjectStore('base', { keyPath: 'id' })
        d.createObjectStore('meta')
      }
    },
    // Let a newer version of the app in another tab upgrade the database.
    blocking: (_a, _b, e) => {
      ;(e.target as IDBDatabase).close()
      handle = opened = undefined
    },
    terminated: () => {
      handle = opened = undefined
    },
  }).then(
    (d) => (opened = d),
    (err) => {
      handle = undefined
      throw err
    },
  )
  return handle
}

/** Erase the journal on this device. */
export async function eraseAll() {
  const d = await db()
  const tx = d.transaction(['entries', 'photos', 'base', 'meta'], 'readwrite')
  for (const s of ['entries', 'photos', 'base', 'meta'] as const) void tx.objectStore(s).clear()
  await tx.done
}
