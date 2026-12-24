import type { Mood } from '../lib/types'

const paths = {
  journal: 'M5 4.5h11a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3zM5 16.5a3 3 0 0 1 3-3h11M9 8.5h6',
  pages: 'M6 7.5a2.5 2.5 0 1 0 0-.01M18 5a2 2 0 1 0 0-.01M17 18a2.5 2.5 0 1 0 0-.01M8.2 8.8l6.9 7.4M8.5 7l7.5-1.7',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.3 15.3 20 20',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM9 19.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z',
  plus: 'M12 5v14M5 12h14',
  back: 'M14.5 5.5 8 12l6.5 6.5',
  trash: 'M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.2 10.5v5.5M13.8 10.5v5.5',
  photo: 'M4.5 5.5h15v13h-15zM4.5 15.5l4.5-4 4 3.5 2.5-2 4 3M15 9.5h.01',
  link: 'M9 5H6v14h3M15 5h3v14h-3M10 12h4',
  tag: 'M9.5 4.5 7.5 19.5M16.5 4.5l-2 15M5 9.5h15M4 14.5h15',
  bold: 'M8 5h5a3.4 3.4 0 0 1 0 6.8H8zM8 11.8h6a3.6 3.6 0 0 1 0 7.2H8z',
  heading: 'M6.5 5v14M17.5 5v14M6.5 12h11',
  list: 'M9 7h11M9 12h11M9 17h11M4.8 7h.01M4.8 12h.01M4.8 17h.01',
  check: 'M5.5 12.5l4.2 4.2L18.5 8',
  edit: 'M5 19l.8-3.8L16 5l3 3L8.8 18.2zM14 7l3 3',
  lock: 'M6.5 11h11v8.5h-11zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
}
export type IconName = keyof typeof paths

export const Icon = ({ name }: { name: IconName }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
)

const mouths: Record<Mood, string> = {
  great: 'M7 13.2c1.2 4.4 8.8 4.4 10 0z',
  good: 'M8 14c1.6 2.4 6.4 2.4 8 0',
  okay: 'M8.5 15h7',
  low: 'M8.5 16c1.4-1.6 5.6-1.6 7 0',
  rough: 'M8 16.6c1-3 7-3 8 0',
}

export const MoodFace = ({ mood }: { mood: Mood }) => (
  <svg className={`mood mood-${mood}`} viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="11" />
    <path className={mood === 'great' ? 'filled' : ''} d={mouths[mood]} />
    <path d={mood === 'rough' ? 'M7.4 8.4l2.4 1.3M16.6 8.4l-2.4 1.3' : 'M8.6 9.2v.6M15.4 9.2v.6'} />
  </svg>
)

export const moodName: Record<Mood, string> = { great: 'Great', good: 'Good', okay: 'Okay', low: 'Low', rough: 'Rough' }
