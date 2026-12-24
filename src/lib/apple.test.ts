import { expect, test } from 'vitest'
import { readAppleEntry } from './apple'

const page = (body: string, title = 'A day', css = '') => `<html><head><title>x</title><style>${css} p.p1 {margin: 0.0px} </style></head><body>
<p class="p1"><span class="s1"><div class='pageContainer'>    <div class="pageHeader">Tuesday, 3 March 2026</div>    <div class="assetGrid"></div><div class='title'>${title}</div><div class='bodyText'></span></p>
${body}
<p class="p1"><span class="s1"></div></div></span></p>
</body></html>`
const read = (body: string, title?: string, css?: string) => readAppleEntry(page(body, title, css), '2026-03-03_x.html')!
const p = (t: string) => `<p class="p2"><span class="s2">${t}</span></p>\n`
const gap = '<p class="p3"><span class="s2"></span><br></p>\n'

test('paragraphs, blank lines and characters', () => {
  const e = read(p('Tom &amp; I’m 😌<span class="Apple-converted-space">\u00a0</span>') + p('next') + gap + p('\u200b') + gap + p('a &lt;b&gt;<br>c'))
  expect(e).toMatchObject({ day: '2026-03-03', title: 'A day', body: 'Tom & I’m 😌\nnext\n\na <b>\nc', images: [], other: 0, secret: false })
})

test('a title that is only the date is dropped', () => {
  for (const t of ['3 Mar 2026', '03 March 2026', 'Mar 3, 2026', '3 Maret 2026']) expect(read(p('x'), t).title, t).toBe('')
  for (const t of ['4 Mar 2026', '3 Mar 2026 party', '3 Apr 2026']) expect(read(p('x'), t).title).toBe(t)
})

test('lists and styles', () => {
  const css = 'span.s4 {font-weight: bold; font-size: 17px} span.s5 {font: italic 17px x} span.s6 {text-decoration: line-through}'
  const e = read(
    '<ul class="ul1"><li class="li2"><span class="s2">one</span></li><ul class="ul1"><li class="li2">two</li></ul></ul><ol class="ol1"><li>a</li><li>b</li></ol>' +
      '<p class="p2"><span class="s2">x </span><span class="s4">bold </span><span class="s5">it</span> <span class="s6">no</span> <a href="https://a.b/c">c</a> <a href="https://a.b">https://a.b</a></p>',
    'T',
    css,
  )
  expect(e.body).toBe('- one\n    - two\n1. a\n2. b\nx **bold** *it* ~~no~~ [c](https://a.b/c) https://a.b')
})

test('attachments', () => {
  const pic = (n: string) => `<p class="p1"><span class="s1"><div class="anchoredAttachment center"><div id="1" class="gridItem assetType_photo " ><img src="../Resources/${n}" class="asset_image"/></div></div></span><span class="s2">\u200b</span></p>`
  const video = '<p class="p1"><span><div class="anchoredAttachment"><div class="gridItem assetType_video "><video controls><source src="../Resources/v.mp4">Not supported.<no loc></video><div class="durationText">0:05</div></div></div></span></p>'
  const e = read(p('before') + pic('A.jpeg') + pic('B%20c.heic') + video + p('after'))
  expect(e).toMatchObject({ images: ['A.jpeg', 'B c.heic'], other: 1, body: 'before\n\nafter' })
})

test('spots text that should not be uploaded without asking', () => {
  for (const t of ['my Password: x', 'kata sandi baru', 'PIN 1234', '4111 1111 1111 1111']) expect(read(p(t)).secret, t).toBe(true)
  for (const t of ['a compass and passing time', 'spinning', 'call 081234567']) expect(read(p(t)).secret, t).toBe(false)
  expect(read(p('x'), 'Apple account').secret).toBe(true)
})
