export const MOODS = ['great', 'good', 'okay', 'low', 'rough'] as const
export type Mood = (typeof MOODS)[number]
export const isMood = (v: unknown): v is Mood => MOODS.includes(v as Mood)

export interface Entry {
  id: string
  /** A dated journal entry, or a page that [[links]] point to. */
  kind: 'journal' | 'page'
  title: string
  /** Local wall-clock time, YYYY-MM-DDTHH:mm. Empty for pages. */
  date: string
  mood?: Mood
  body: string
  /** Photo file names, e.g. 3f2a….webp */
  photos: string[]
  createdAt: number
  updatedAt: number
  /** Set when moved to Recently Deleted. */
  deletedAt?: number
  /** Frontmatter written by other apps, kept as is. */
  extra?: string
}

export interface Photo {
  name: string
  blob: Blob
  width: number
  height: number
}

const two = (n: number) => String(n).padStart(2, '0')

export function localStamp(d = new Date()): string {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`
}

export function blankEntry(id: string): Entry {
  const now = Date.now()
  return { id, kind: 'journal', title: '', date: localStamp(), body: '', photos: [], createdAt: now, updatedAt: now }
}
