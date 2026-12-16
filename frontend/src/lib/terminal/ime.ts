/** Input methods (Vietnamese Telex, pinyin, kana…) in the terminal: composing text and replacement events. */

/**
 * What is typed or pasted goes to the shell composed (NFC). On macOS the input methods of a web view can give a letter in
 * pieces, such as the Vietnamese ệ as e + dot below + circumflex; zsh cannot edit a line with such pieces and shows them
 * as <0087>. Composed text is what every other terminal sends. Control sequences are plain ASCII and are not changed.
 */
export function composedInput(d: string): string {
  return /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff]/.test(d) ? d.normalize('NFC') : d
}

/** The part of a terminal that followReplacements uses (xterm's Terminal has all of it). */
export interface ComposingTerm {
  textarea?: HTMLTextAreaElement
  onData(cb: (d: string) => void): {dispose(): void}
  input(data: string, wasUserInput?: boolean): void
}

/**
 * Some input methods (the Vietnamese ones of macOS in WKWebView, for one) do not compose in xterm's hidden text box:
 * every key replaces the whole word being typed there ("tieng" becomes "tiéng") with an `insertReplacementText` input
 * event. xterm.js ignores those events, so only the first letter of each word and the spaces reached the shell:
 * "gõ tiếng việt" arrived as "g t v". Here the word as the shell has it is tracked, and every replacement sends what
 * differs: backspaces for the letters that changed, then the new letters (what Unikey or OpenKey do too).
 * Returns what undoes it; its `strayDelete(d)` tells the one Delete that xterm sends by itself (see below) so the caller can drop it.
 *
 * xterm also watches that text box after a key the input method took (keyCode 229): when the box got shorter it sends a
 * Delete of its own. When Telex ends a word at the space the box is rewritten, so that Delete reached the shell on top of
 * ours and ate the last letter ("Nguyễn " became "Nguyễ ").
 */
export type ImeFollow = (() => void) & {strayDelete(d: string): boolean}

export function followReplacements(t: ComposingTerm): ImeFollow {
  const ta = t.textarea
  const noop = Object.assign(() => {}, {strayDelete: () => false})
  if (!ta) return noop
  let word = '' // the word typed so far, as the shell has it
  let ours = false // data that we send ourselves is not xterm's
  const recent: Array<{at: number; d: string}> = [] // what xterm sent just now (not ours)
  let imeKeyAt = -Infinity // when the input method last took a key
  const onKey = (e: Event) => { imeKeyAt = (e as KeyboardEvent).keyCode === 229 ? Date.now() : -Infinity }
  ta.addEventListener('keydown', onKey, true)
  const logKey = (e: Event) => { const k = e as KeyboardEvent; imeLog('keydown', {key: k.key, code: k.code, keyCode: k.keyCode, composing: k.isComposing, value: ta.value}) }
  const logInput = (e: Event) => { const i = e as InputEvent; imeLog('input', {type: i.inputType, data: i.data, composing: i.isComposing, value: ta.value}) }
  const logComp = (e: Event) => imeLog(e.type, {data: (e as CompositionEvent).data, value: ta.value})
  ta.addEventListener('keydown', logKey, true)
  ta.addEventListener('input', logInput, true)
  for (const n of ['compositionstart', 'compositionupdate', 'compositionend']) ta.addEventListener(n, logComp, true)
  const sub = t.onData(d => {
    imeLog('xterm-data', {d, ours})
    if (ours) return
    const now = Date.now()
    recent.push({at: now, d})
    while (recent.length && now - recent[0].at > 200) recent.shift()
    // letters extend the word (as the shell has it: composed); a space, Enter, Backspace, a control key or an escape sequence ends it
    word = /^[^\s\u0000-\u001f\u007f]+$/.test(d) ? word + composedInput(d) : ''
  })
  const send = (out: string) => {
    ours = true
    try { t.input(out, true) } finally { ours = false }
  }
  const onInput = (e: Event) => {
    const ev = e as InputEvent
    if (ev.inputType === 'insertText' && ev.data) {
      // Another macOS input method presses Backspace for the letters it changes and then "types" a key whose name is the
      // whole new text ("ễn"). xterm takes a name that long for a key and sends only part of it ("ễ"); the input event
      // has all of it, so what is missing is sent here.
      const now = Date.now()
      let got = ''
      for (let i = recent.length - 1; i >= 0 && now - recent[i].at < 50 && /^[^\u0000-\u001f\u007f]+$/.test(recent[i].d); i--) got = recent[i].d + got
      const want = ev.data.normalize('NFC')
      const have = composedInput(got)
      if (have && want.length > have.length && want.startsWith(have)) {
        const rest = want.slice(have.length)
        imeLog('we-complete', {got, want, rest})
        word += rest
        send(rest)
      }
      return
    }
    if (ev.inputType !== 'insertReplacementText' || !ev.data) return
    const want = Array.from(ev.data.normalize('NFC'))
    const have = Array.from(word)
    let same = 0
    while (same < want.length && same < have.length && want[same] === have[same]) same++
    const out = '\x7f'.repeat(have.length - same) + want.slice(same).join('')
    word = want.join('')
    if (!out) return
    imeLog('we-send', {out, word: have.join('')})
    send(out)
  }
  ta.addEventListener('input', onInput)
  const off = () => { ta.removeEventListener('input', onInput); ta.removeEventListener('keydown', onKey, true)
    ta.removeEventListener('keydown', logKey, true); ta.removeEventListener('input', logInput, true)
    for (const n of ['compositionstart', 'compositionupdate', 'compositionend']) ta.removeEventListener(n, logComp, true)
    sub.dispose()
  }
  return Object.assign(off, {strayDelete: (d: string) => !ours && d === '\x7f' && Date.now() - imeKeyAt < 100})
}

/**
 * Text being composed with an input method (Vietnamese Telex, Chinese pinyin, Japanese…) is shown at the cursor, highlighted,
 * until it is committed, like in other terminals. xterm.js draws it in a small element; the colours (the theme's own, inverted)
 * are handed to the stylesheet through two custom properties.
 */
export function imeColours(el: HTMLElement | null, theme: {foreground?: string; background?: string}) {
  el?.style.setProperty('--ime-bg', theme.foreground || '#ffffff')
  el?.style.setProperty('--ime-fg', theme.background || '#000000')
}

/**
 * A recording of what the input method does, for finding out why a letter is lost. Off until Ctrl+Alt+Shift+L is pressed in
 * a terminal; pressed again it stops and puts the text on the clipboard. It is kept in memory only (it holds what was typed).
 */
let imeLogOn = false
let imeLogLines: string[] = []
let imeLogT0 = 0
export function imeLog(kind: string, detail: unknown) {
  if (!imeLogOn) return
  const now = performance.now()
  if (!imeLogT0) imeLogT0 = now
  imeLogLines.push(`${Math.round(now - imeLogT0)}ms ${kind} ${JSON.stringify(detail)}`)
}
/** Starts or stops the recording; returns the text when it stops, null when it starts. */
export function toggleImeLog(): string | null {
  if (!imeLogOn) { imeLogOn = true; imeLogLines = []; imeLogT0 = 0; return null }
  imeLogOn = false
  return imeLogLines.join('\n')
}
