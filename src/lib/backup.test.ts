import 'fake-indexeddb/auto'
import { strToU8, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { importZip, isHeic, readImport, saveApple } from './backup'
import { getSnapshot, load } from './store'

const page = (title: string, text: string, more = '') =>
  strToU8(`<html><body><p><div class='pageContainer'><div class='title'>${title}</div><div class='bodyText'></p><p>${text}</p>${more}</div></div></body></html>`)
const zip = (files: Record<string, Uint8Array>) => new Blob([zipSync(files) as Uint8Array<ArrayBuffer>])
const lostPhoto = '<p><div class="gridItem"><img src="../Resources/gone.jpeg"/></div></p>'

test('an Apple Journal export is read, saved once, and keeps its order', async () => {
  await load()
  const file = zip({
    'X/index.html': strToU8('<body><a href="Entries/2026-03-03_B%20b.html">b</a><a href="Entries/2026-03-03_A.html">a</a></body>'),
    'X/Entries/2026-03-03_A.html': page('Morning', 'first', lostPhoto),
    'X/Entries/2026-03-03_B b.html': page('3 Mar 2026', 'second'),
    'X/Entries/2026-03-04_C.html': page('Bank', 'my password is x'),
    '__MACOSX/X/Entries/._2026-03-03_A.html': strToU8('junk'),
  })
  const read = async () => {
    const r = await readImport(file)
    if (!('apple' in r)) throw new Error('not recognized')
    return r.apple
  }
  const a = await read()
  const by = (body: string) => a.entries.find((e) => e.entry.body === body)!
  expect(a.entries).toHaveLength(3)
  expect(by('first').entry.date).toBe('2026-03-03T12:00')
  expect(by('second').entry).toMatchObject({ date: '2026-03-03T12:01', title: '3 Mar 2026' })
  expect(a.entries.filter((e) => e.secret).map((e) => e.entry.title)).toEqual(['Bank'])

  const ids = new Set(a.entries.filter((e) => !e.secret).map((e) => e.entry.id))
  expect(await saveApple(a, ids)).toEqual({ added: 2, lost: ['2026-03-03T12:00'] })
  expect([...getSnapshot().all.keys()].sort()).toEqual([...ids].sort())
  const again = await read()
  expect([again.known, again.entries.map((e) => e.entry.title)]).toEqual([2, ['Bank']])
})

test('other zips are not mistaken for Apple Journal', async () => {
  const r = await readImport(zip({ 'a.txt': strToU8('x') }))
  expect('backup' in r).toBe(true)
  await expect(importZip(zip({ 'a.txt': strToU8('x') }))).rejects.toThrow('isn’t a mySB backup')
})

test('HEIC is recognized by its contents, not its name', () => {
  expect(isHeic(strToU8('\0\0\0\x24ftypheic\0\0'))).toBe(true)
  expect(isHeic(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]))).toBe(false)
  expect(isHeic(new Uint8Array())).toBe(false)
})

test('emoji in file names survive zip tools that garble them', async () => {
  const name = '2026-01-01_Happy_🙈.html'
  const raw = String.fromCharCode(...new TextEncoder().encode(name))
  const one = async (n: string) => {
    const r = await readImport(zip({ [`X/Entries/${n}`]: page('Happy', 'x') }))
    return 'apple' in r ? r.apple : undefined
  }
  const good = await one(name)
  const bad = await one(raw)
  expect(bad!.entries[0].entry.id).toBe(good!.entries[0].entry.id)
  await saveApple(good!, new Set([good!.entries[0].entry.id]))
  expect((await one(raw))!.known).toBe(1)
})
