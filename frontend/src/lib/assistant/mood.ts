import {useSyncExternalStore} from 'react'

/**
 * What the assistant is doing, for its character in the corner of the terminal:
 * idle, thinking (asked, nothing back yet), talking (the answer is coming in), asking (it waits for the user's OK),
 * happy (just answered) and error (the answer failed). happy and error go back to idle by themselves.
 */
export type Mood = 'idle' | 'thinking' | 'talking' | 'asking' | 'happy' | 'error'

let mood: Mood = 'idle'
let timer: ReturnType<typeof setTimeout> | undefined
const subs = new Set<() => void>()

const LINGER: Partial<Record<Mood, number>> = {happy: 2500, error: 4000}

export function setMood(m: Mood) {
  clearTimeout(timer)
  timer = undefined
  const back = LINGER[m]
  if (back) timer = setTimeout(() => setMood('idle'), back)
  if (m === mood) return
  mood = m
  subs.forEach(f => f())
}

export const getMood = () => mood

function watch(f: () => void) {
  subs.add(f)
  return () => { subs.delete(f) }
}

export function useMood(): Mood {
  return useSyncExternalStore(watch, getMood)
}
