import { useLayoutEffect, useRef, type ComponentProps } from 'react'

const growsByItself = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')

/** A title is one line of text, but it wraps so a long one can be read on a phone. */
export function Title({ value, onText, ...more }: { value: string; onText: (v: string) => void } & Omit<ComponentProps<'textarea'>, 'value' | 'onChange'>) {
  const box = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (growsByItself) return
    const fit = () => {
      const el = box.current!
      el.style.height = 'auto'
      el.style.height = el.scrollHeight + 'px'
    }
    fit()
    addEventListener('resize', fit)
    return () => removeEventListener('resize', fit)
  }, [value])
  return <textarea {...more} ref={box} className="title" rows={1} value={value} onChange={(ev) => onText(ev.target.value.replace(/\s*\n\s*/g, ' '))} />
}
