import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// The lock only needs a page's storage and events, so a small stand-in is enough.
const store = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
}
class Input {
  type = 'file'
}
let doc: EventTarget & { visibilityState: string }
const show = (v: 'visible' | 'hidden') => {
  doc.visibilityState = v
  doc.dispatchEvent(new Event('visibilitychange'))
}
/** Starts the lock as a freshly loaded page would. */
async function open(newWindow = false) {
  vi.resetModules()
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', doc)
  if (newWindow) vi.stubGlobal('sessionStorage', store())
  const l = await import('./lock')
  l.startLock()
  return l
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: 1e12 })
  vi.stubGlobal('localStorage', store())
  vi.stubGlobal('sessionStorage', store())
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('HTMLInputElement', Input)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const later = (min: number) => vi.advanceTimersByTime(min * 60_000)

test('asks for the PIN in a new window, and never stores it', async () => {
  let l = await open()
  expect(l.lockState().locked).toBe(false)
  await expect(l.turnOn('12a4', 1, 10)).rejects.toThrow('digits')
  await l.turnOn('246813', 1, 10)
  expect(l.lockState().locked).toBe(false)
  expect(localStorage.getItem('mysb-lock')).not.toContain('246813')
  l = await open(true)
  expect(l.lockState().locked).toBe(true)
  expect(await l.unlock('246810')).toBe(false)
  expect(l.lockState().locked).toBe(true)
  expect(await l.unlock('246813')).toBe(true)
  expect(l.lockState().locked).toBe(false)
  // Reloading the same window soon after doesn't ask again; later it does.
  show('hidden')
  expect((await open()).lockState().locked).toBe(false)
  show('hidden')
  later(2)
  expect((await open()).lockState().locked).toBe(true)
})

test('locks after leaving, but not while a photo is being picked', async () => {
  const l = await open()
  await l.turnOn('1234', 1, 10)
  show('hidden')
  later(0.5)
  show('visible')
  expect(l.lockState().locked).toBe(false)
  show('hidden')
  later(1.1)
  show('visible')
  expect(l.lockState().locked).toBe(true)
  await l.unlock('1234')
  l.setAfter(0)
  const click = new Event('click')
  Object.defineProperty(click, 'target', { value: new Input() })
  doc.dispatchEvent(click)
  show('hidden')
  later(2)
  show('visible')
  expect(l.lockState().locked).toBe(false)
  show('hidden')
  expect(l.lockState().locked).toBe(true)
})

test('locks when nobody uses it', async () => {
  const l = await open()
  await l.turnOn('1234', 1, 10)
  later(4)
  expect(l.lockState().locked).toBe(false)
  later(2)
  expect(l.lockState().locked).toBe(true)
})

test('slows down guessing, also after a reload', async () => {
  let l = await open()
  await l.turnOn('1234', 1, 10)
  for (let i = 0; i < 5; i++) expect(await l.checkPin('0000')).toBe(false)
  expect(l.waitLeft()).toBe(30_000)
  expect(await l.checkPin('1234')).toBe(false)
  l = await open(true)
  expect(l.waitLeft()).toBe(30_000)
  later(0.6)
  expect(await l.checkPin('0000')).toBe(false)
  expect(l.waitLeft()).toBe(60_000)
  later(1.1)
  expect(await l.unlock('1234')).toBe(true)
  expect(l.waitLeft()).toBe(0)
})
