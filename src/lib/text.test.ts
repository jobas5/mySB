import { expect, test } from 'vitest'
import { cleanTitle, excerpt, findLinks, findTags, matches, pieces, plain, rankTitles, renameLinks } from './text'

test('finds links with labels and headings, not embeds or code', () => {
  const t = 'Saw [[Bali trip]] and [[ayu|Ayu]] at [[Cafe#menu]] ![[pic.webp]] `[[code]]`\n```\n[[fenced]]\n```\n[[after]]'
  expect(findLinks(t).map((l) => [l.target, l.label])).toEqual([
    ['Bali trip', 'Bali trip'],
    ['ayu', 'Ayu'],
    ['Cafe', 'Cafe'],
    ['after', 'after'],
  ])
  expect(findLinks('[[]] [[ ]] [[open')).toEqual([])
})

test('an unclosed code fence hides the rest', () => {
  expect(findLinks('[[a]]\n```\n[[b]]\n[[c]]').map((l) => l.target)).toEqual(['a'])
})

test('finds tags, not headings, numbers or link headings', () => {
  expect(findTags('# Title\n#work and (#Side/project) #2026 a#b #Work [[X#y]] #café')).toEqual(['work', 'Side/project', 'café'])
})

test('renames links and nothing else', () => {
  expect(renameLinks('[[Bali trip]], [[bali  trip|there]], [[Bali trip#day 1]], [[Bali]], `[[Bali trip]]`', 'Bali trip', 'Bali 2026')).toBe(
    '[[Bali 2026]], [[Bali 2026|there]], [[Bali 2026#day 1]], [[Bali]], `[[Bali trip]]`',
  )
  expect(renameLinks('[[a]]', 'a', '$& $1')).toBe('[[$& $1]]')
})

test('titles lose characters that break links', () => {
  expect(cleanTitle('  a [b] | c#d\n')).toBe('a b c d')
})

test('search needs every word, ignores accents and case', () => {
  const e = { title: 'Morning', body: 'Kopi at the Café #work/deep' }
  expect(matches(e, 'cafe MORNING')).toBe(true)
  expect(matches(e, 'cafe evening')).toBe(false)
  expect(matches(e, '#work')).toBe(true)
  expect(matches(e, '#kopi')).toBe(false)
  expect(matches(e, '  ')).toBe(false)
})

test('previews drop markers and keep links', () => {
  expect(plain('# Hi\n**bold** and *it* with snake_case_name\n- [x] done\n> quote [site](http://x.y)')).toBe(
    'Hi\nbold and it with snake_case_name\n• done\nquote site',
  )
  expect(pieces('a [[B|b]] #c')).toEqual([
    { kind: 'text', text: 'a ' },
    { kind: 'link', text: 'b', target: 'B' },
    { kind: 'text', text: ' ' },
    { kind: 'tag', text: 'c' },
  ])
})

test('excerpts never cut a link in half', () => {
  const body = 'word '.repeat(10) + '[[A very long page title here]] ' + 'word '.repeat(50)
  for (let max = 40; max < 90; max++) expect(excerpt(body, max)).not.toMatch(/\[\[[^\]]*$/)
  expect(excerpt('x '.repeat(400) + 'needle ' + 'y '.repeat(400), 100, 'needle')).toContain('needle')
})

test('link suggestions put the closest titles first', () => {
  expect(rankTitles(['Malang', 'Kak Ayu', 'Ayu', 'Bogor', 'Áyana'], 'ay')).toEqual(['Áyana', 'Ayu', 'Kak Ayu'])
  expect(rankTitles(['B', 'A'], '')).toEqual(['A', 'B'])
})
