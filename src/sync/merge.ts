import { diff3Merge } from 'node-diff3'
import type { Entry } from '../lib/types'

/**
 * Combine two edits of one entry that both started from `base`.
 * Returns undefined when they changed the same words, so both must be kept.
 */
export function merge(base: Entry, mine: Entry, theirs: Entry): Entry | undefined {
  const latest = mine.updatedAt >= theirs.updatedAt ? mine : theirs
  const pick = <K extends keyof Entry>(k: K): Entry[K] =>
    mine[k] === theirs[k] || theirs[k] === base[k] ? mine[k] : mine[k] === base[k] ? theirs[k] : latest[k]

  const bothRenamed = mine.title !== theirs.title && mine.title !== base.title && theirs.title !== base.title
  const body = mergeText(base.body, mine.body, theirs.body)
  // A category is only a name and an icon: the latest name wins.
  if ((bothRenamed && base.kind !== 'category') || body === undefined) return
  return {
    ...theirs,
    title: pick('title'),
    date: pick('date'),
    mood: pick('mood'),
    category: pick('category'),
    icon: pick('icon'),
    extra: pick('extra'),
    body,
    photos: mergeList(base.photos, mine.photos, theirs.photos),
    createdAt: Math.min(mine.createdAt, theirs.createdAt),
    updatedAt: Date.now(),
    deletedAt: undefined,
  }
}

export function mergeText(base: string, mine: string, theirs: string): string | undefined {
  if (mine === theirs || theirs === base) return mine
  if (mine === base) return theirs
  const out: string[] = []
  for (const part of diff3Merge(mine.split('\n'), base.split('\n'), theirs.split('\n'), { excludeFalseConflicts: true })) {
    if (part.ok) out.push(...part.ok)
    // Both sides added lines in the same place: keep all of them.
    else if (part.conflict && !part.conflict.o.length) out.push(...part.conflict.b, ...part.conflict.a)
    else {
      const lines = part.conflict && eachLine(part.conflict.a, part.conflict.o, part.conflict.b)
      if (!lines) return
      out.push(...lines)
    }
  }
  return out.join('\n')
}

/** Neighbouring lines changed on different devices look like one clash. Settle them line by line. */
function eachLine(mine: string[], base: string[], theirs: string[]): string[] | undefined {
  if (mine.length !== base.length || theirs.length !== base.length) return
  const out: string[] = []
  for (let i = 0; i < base.length; i++) {
    if (mine[i] === theirs[i] || theirs[i] === base[i]) out.push(mine[i])
    else if (mine[i] === base[i]) out.push(theirs[i])
    else return
  }
  return out
}

function mergeList(base: string[], mine: string[], theirs: string[]): string[] {
  const kept = theirs.filter((x) => mine.includes(x) || !base.includes(x))
  return [...kept, ...mine.filter((x) => !theirs.includes(x) && !base.includes(x))]
}

export const sameContent = (a: Entry, b: Entry) =>
  a.title === b.title && a.body === b.body && a.date === b.date && a.mood === b.mood && a.category === b.category && a.icon === b.icon && a.extra === b.extra && a.photos.join() === b.photos.join()

export const otherVersion = (e: Entry): Entry => ({
  ...e,
  id: crypto.randomUUID(),
  title: `${e.title || 'Untitled'} (other version)`,
  updatedAt: Date.now(),
})
