import { autocompletion, completionKeymap, startCompletion, type Completion, type CompletionContext } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { Annotation, EditorSelection, EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, keymap, placeholder, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { getSnapshot } from '../lib/store'
import { findLinks, maskCode, rankTitles, titleKey } from '../lib/text'
import { go } from './hooks'
import type { IconName } from './icons'

const look = HighlightStyle.define([
  { tag: t.heading1, class: 'md-h1' },
  { tag: t.heading2, class: 'md-h2' },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], class: 'md-h3' },
  { tag: t.strong, class: 'md-strong' },
  { tag: t.emphasis, class: 'md-em' },
  { tag: t.strikethrough, class: 'md-strike' },
  { tag: t.monospace, class: 'md-code' },
  { tag: t.quote, class: 'md-quote' },
  { tag: t.url, class: 'md-url' },
  { tag: t.processingInstruction, class: 'md-mark' },
])

const hide = Decoration.replace({})
const HIDDEN = new Set(['HeaderMark', 'EmphasisMark', 'StrikethroughMark', 'CodeMark'])
const TAG = /(^|[\s(])(#[\p{L}\p{N}_/-]*[\p{L}_][\p{L}\p{N}_/-]*)/gu

/** Shows formatting in place, and the raw Markdown only where the cursor is. */
function decorate(view: EditorView): DecorationSet {
  const { state } = view
  const { doc } = state
  const out: Range<Decoration>[] = []
  const touches = (from: number, to: number) => view.hasFocus && state.selection.ranges.some((r) => r.from <= to && r.to >= from)

  const text = doc.toString()
  const links = findLinks(text)
  for (const l of links) {
    const open = touches(l.from, l.to)
    const known = getSnapshot().pages.has(titleKey(l.target))
    out.push(
      Decoration.mark({
        class: `md-link${open ? ' md-open' : ''}${known ? '' : ' md-new'}`,
        attributes: open ? {} : { 'data-go': '/page/' + encodeURIComponent(l.target), title: `Open ${l.target}` },
      }).range(l.from, l.to),
    )
    if (open) continue
    const inner = text.slice(l.from, l.to)
    const bar = inner.indexOf('|')
    const labelled = bar >= 0 && inner.slice(bar + 1, -2).trim()
    out.push(hide.range(l.from, l.from + (labelled ? bar + 1 : 2)), hide.range(l.to - 2, l.to))
  }
  for (const m of maskCode(text).matchAll(TAG)) {
    const from = m.index + m[1].length
    const to = from + m[2].length
    if (links.some((l) => l.from < to && l.to > from)) continue
    const open = touches(from, to)
    out.push(
      Decoration.mark({
        class: 'md-tag',
        attributes: open ? {} : { 'data-go': '/tag/' + encodeURIComponent(m[2].slice(1)), title: `Show ${m[2]}` },
      }).range(from, to),
    )
  }
  for (const { from, to } of view.visibleRanges)
    syntaxTree(state).iterate({
      from,
      to,
      enter(n) {
        if (n.name === 'FencedCode') return false
        if (!HIDDEN.has(n.name)) return
        if (links.some((l) => l.from <= n.from && l.to >= n.to)) return
        const line = doc.lineAt(n.from)
        if (touches(line.from, line.to)) return
        let end = n.to
        if (n.name === 'HeaderMark') {
          if (n.from !== line.from || end >= line.to) return
          while (doc.sliceString(end, end + 1) === ' ') end++
        }
        out.push(hide.range(n.from, end))
      },
    })
  return Decoration.set(out, true)
}

const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = decorate(view)
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state))
        this.decorations = decorate(u.view)
    }
  },
  {
    decorations: (p) => p.decorations,
    eventHandlers: {
      mousedown(ev) {
        const el = (ev.target as Element).closest?.('[data-go]')
        if (!el || ev.button !== 0) return false
        ev.preventDefault()
        go(el.getAttribute('data-go')!)
        return true
      },
    },
  },
)

function completeLink(ctx: CompletionContext) {
  const m = ctx.matchBefore(/\[\[[^[\]\n|#]*/)
  if (!m) return null
  const { pages, mentions } = getSnapshot()
  const titles = new Map<string, string>()
  for (const [k, p] of pages) titles.set(k, p.title)
  for (const [k, p] of mentions) if (!titles.has(k)) titles.set(k, p.title)
  const apply = (view: EditorView, c: Completion, from: number, to: number) => {
    const closed = view.state.sliceDoc(to, to + 2) === ']]'
    view.dispatch({
      changes: { from, to, insert: c.label + (closed ? '' : ']]') },
      selection: { anchor: from + c.label.length + 2 },
      userEvent: 'input.complete',
    })
  }
  const typed = m.text.slice(2).trim()
  const options: Completion[] = rankTitles([...titles.values()], typed).map((label) => {
    const n = mentions.get(titleKey(label))?.entries.length ?? 0
    return { label, detail: n ? `${n} ${n === 1 ? 'mention' : 'mentions'}` : undefined, apply }
  })
  // Last, so Enter prefers a page that already exists.
  if (typed && !titles.has(titleKey(typed))) options.push({ label: typed, detail: 'New page', apply })
  return { from: m.from + 2, options, filter: false }
}

function completeTag(ctx: CompletionContext) {
  const m = ctx.matchBefore(/(?:^|[\s(])#[\p{L}\p{N}_/-]+/u)
  if (!m) return null
  const from = m.from + m.text.indexOf('#') + 1
  const typed = m.text.slice(m.text.indexOf('#') + 1).toLowerCase()
  const options = [...getSnapshot().tags.values()].filter((x) => x.tag.toLowerCase() !== typed).map((x) => ({ label: x.tag }))
  return options.length ? { from, options } : null
}

const wrap = (mark: string) => (view: EditorView) => {
  const n = mark.length
  view.dispatch(
    view.state.changeByRange((r) => {
      const { state } = view
      const wrapped = state.sliceDoc(r.from - n, r.from) === mark && state.sliceDoc(r.to, r.to + n) === mark
      if (wrapped)
        return {
          changes: [
            { from: r.from - n, to: r.from },
            { from: r.to, to: r.to + n },
          ],
          range: EditorSelection.range(r.from - n, r.to - n),
        }
      return {
        changes: [
          { from: r.from, insert: mark },
          { from: r.to, insert: mark },
        ],
        range: EditorSelection.range(r.from + n, r.to + n),
      }
    }),
    { userEvent: 'input' },
  )
  return true
}

const prefix = (mark: string, any: RegExp) => (view: EditorView) => {
  const { state } = view
  const { from, to } = state.selection.main
  const lines = []
  for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) lines.push(state.doc.line(n))
  const off = lines.every((l) => l.text.startsWith(mark))
  view.dispatch({
    changes: lines.map((l) => {
      const old = any.exec(l.text)?.[0].length ?? 0
      return { from: l.from, to: l.from + old, insert: off ? '' : mark }
    }),
    userEvent: 'input',
  })
  return true
}

function insertLink(view: EditorView) {
  const { from, to } = view.state.selection.main
  if (from !== to) {
    const text = view.state.sliceDoc(from, to)
    if (/[[\]|#\n]/.test(text)) return true
    view.dispatch({ changes: { from, to, insert: `[[${text}]]` }, selection: { anchor: to + 4 }, userEvent: 'input' })
  } else {
    view.dispatch({ changes: { from, insert: '[[]]' }, selection: { anchor: from + 2 }, userEvent: 'input' })
    startCompletion(view)
  }
  return true
}

function insertTag(view: EditorView) {
  const { from, to } = view.state.selection.main
  const before = view.state.sliceDoc(from - 1, from)
  const insert = before && !/\s/.test(before) ? ' #' : '#'
  view.dispatch({ changes: { from, to: from, insert }, selection: { anchor: to + insert.length }, userEvent: 'input' })
  return true
}

export const tools: { icon: IconName; label: string; run: (v: EditorView) => boolean }[] = [
  { icon: 'link', label: 'Link to a page', run: insertLink },
  { icon: 'tag', label: 'Add a tag', run: insertTag },
  { icon: 'heading', label: 'Heading', run: prefix('## ', /^#{1,6} +/) },
  { icon: 'bold', label: 'Bold', run: wrap('**') },
  { icon: 'list', label: 'List', run: prefix('- ', /^[-*+] +/) },
]

const fromOutside = Annotation.define<boolean>()

export interface EditorHandle {
  run(tool: (typeof tools)[number]): void
  focus(): void
}

interface Props {
  value: string
  onChange: (v: string) => void
  onFiles?: (files: File[]) => void
  label: string
  hint: string
  autoFocus?: boolean
  ref?: Ref<EditorHandle>
}

export function Editor({ value, onChange, onFiles, label, hint, autoFocus, ref }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(undefined)
  const cb = useRef({ onChange, onFiles })
  cb.current = { onChange, onFiles }

  useEffect(() => {
    const takeFiles = (ev: Event, data: DataTransfer | null) => {
      const files = [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'))
      if (!files.length || !cb.current.onFiles) return false
      ev.preventDefault()
      cb.current.onFiles(files)
      return true
    }
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          autocompletion({ override: [completeLink, completeTag], icons: false }),
          keymap.of([
            { key: 'Mod-b', run: wrap('**') },
            { key: 'Mod-i', run: wrap('*') },
            ...completionKeymap,
            ...historyKeymap,
            ...defaultKeymap,
          ]),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(look),
          livePreview,
          placeholder(hint),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'true', autocapitalize: 'sentences', autocorrect: 'on' }),
          EditorView.domEventHandlers({
            paste: (ev) => takeFiles(ev, ev.clipboardData),
            drop: (ev) => takeFiles(ev, ev.dataTransfer),
          }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !u.transactions.some((tr) => tr.annotation(fromOutside))) cb.current.onChange(u.state.doc.toString())
          }),
        ],
      }),
    })
    view.current = v
    if (autoFocus) v.focus()
    return () => v.destroy()
    // The editor is created once. Later values arrive in the effect below.
  }, [])

  useEffect(() => {
    const v = view.current!
    const doc = v.state.doc.toString()
    if (doc === value) return
    // Replace only the part that differs, so the cursor stays where it was.
    let from = 0
    const most = Math.min(doc.length, value.length)
    while (from < most && doc[from] === value[from]) from++
    let end = 0
    while (end < most - from && doc[doc.length - 1 - end] === value[value.length - 1 - end]) end++
    v.dispatch({ changes: { from, to: doc.length - end, insert: value.slice(from, value.length - end) }, annotations: fromOutside.of(true) })
  }, [value])

  useImperativeHandle(ref, () => ({
    run(tool) {
      tool.run(view.current!)
      view.current!.focus()
    },
    focus: () => view.current!.focus(),
  }))

  return <div className="editor" ref={host} />
}
