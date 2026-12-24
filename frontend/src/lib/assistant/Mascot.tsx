import {useId} from 'react'
import {useT} from '../i18n'
import {IconClose} from '../ui/Icons'
import {useMood, type Mood} from './mood'

/** The characters the assistant can take (Settings → Terminal). The ids are saved, so they never change. */
export const CHARACTERS = ['robot', 'shiba', 'ghost', 'slime', 'panda', 'mecha'] as const
export type Character = typeof CHARACTERS[number]

/** ids that were replaced: a saved cat became the Shiba, a saved owl the panda */
const RENAMED: Record<string, Character> = {cat: 'shiba', owl: 'panda'}

export const characterOf = (id: string): Character =>
  ((CHARACTERS as readonly string[]).includes(id) ? id as Character : RENAMED[id] ?? 'robot')

/** The ink of every outline: one colour and weight for all characters keeps them a set. */
const INK = '#2b2240'
const ink = {stroke: INK, strokeWidth: 2.2, strokeLinejoin: 'round', strokeLinecap: 'round'} as const

/** Where a character's face sits in its drawing (64 wide, the body roughly 6..72 high), and how it is coloured. */
interface FaceSpot {
  lx: number; rx: number; ey: number; my: number
  /** eyes, and the lines of mouth and brows */
  eye: string; line: string
  /** inside of an open mouth; no tongue on a screen face */
  mouthIn: string; tongue?: boolean
  /** a pet's "ω" mouth when idle */
  wMouth?: boolean
  /** eyes drawn as a light disc with a dark pupil (on a dark patch) */
  pupil?: string
  /** while talking, the mouth is a sound wave (a speaker grille) rather than an open mouth */
  waveMouth?: boolean
  /** brows above the eyes, this far above their middle (none on a screen face) */
  brow?: number
  blush?: [number, number][]
  /** where the mood's extras go: above the head on the right, and beside the head for a drop of sweat */
  top: [number, number]; side: [number, number]
}

const sparkle = (x: number, y: number, s: number) =>
  `M${x} ${y - s}Q${x} ${y} ${x + s} ${y}Q${x} ${y} ${x} ${y + s}Q${x} ${y} ${x - s} ${y}Q${x} ${y} ${x} ${y - s}Z`

/** Big glossy eyes, brows, mouth and the mood's extras: the same for every character, so each mood reads the same way. */
function Face({f, mood}: {f: FaceSpot; mood: Mood}) {
  const cx = (f.lx + f.rx) / 2
  const {ey, my} = f
  const shine = (x: number, y: number, k = 1) => <>
    <circle cx={x + 1.3 * k} cy={y - 1.7 * k} r={1.45 * k} fill="#fff" />
    <circle cx={x - 1.2 * k} cy={y + 1.6 * k} r={0.7 * k} fill="#fff" opacity=".9" />
  </>
  const round = (dx: number, dy: number, k: number) => [f.lx, f.rx].map(x => <g key={x}>
    <ellipse cx={x + dx} cy={ey + dy} rx={3.5 * k} ry={4.4 * k} fill={f.eye} />
    {f.pupil && <ellipse cx={x + dx + 0.3} cy={ey + dy + 0.4} rx={2.5 * k} ry={3.2 * k} fill={f.pupil} />}
    {shine(x + dx, ey + dy, k)}
  </g>)
  let eyes: JSX.Element
  switch (mood) {
    case 'happy':
      eyes = <g data-eyes={mood}>{[f.lx, f.rx].map(x => <path key={x} d={`M${x - 3.8} ${ey + 1.4}Q${x} ${ey - 4.4} ${x + 3.8} ${ey + 1.4}`} stroke={f.eye} strokeWidth="2.6" fill="none" strokeLinecap="round" />)}</g>
      break
    case 'error':
      // dizzy spirals
      eyes = <g data-eyes={mood} className="mascot-dizzy">{[f.lx, f.rx].map(x => <path key={x} d={`M${x} ${ey}m-0.6 0a0.9 0.9 0 1 1 1.6 0.6a2 2 0 1 1 -3.2 -2.2a3.2 3.2 0 1 1 1 5.6`} stroke={f.eye} strokeWidth="1.8" fill="none" strokeLinecap="round" />)}</g>
      break
    case 'asking':
      eyes = <g data-eyes={mood}>{round(0, -0.3, 1.2)}</g>
      break
    case 'thinking':
      eyes = <g data-eyes={mood} className="mascot-eyes mascot-ponder">{round(1.1, -1.3, 0.95)}</g>
      break
    default:
      eyes = <g data-eyes={mood} className="mascot-eyes">{round(0, 0, 1)}</g>
  }
  let brows: JSX.Element | null = null
  if (f.brow) {
    const by = ey - f.brow
    const b = (d: string) => <path d={d} stroke={f.line} strokeWidth="2" fill="none" strokeLinecap="round" />
    if (mood === 'thinking') brows = <>{b(`M${f.lx - 3.2} ${by + 0.6}L${f.lx + 3} ${by + 0.2}`)}{b(`M${f.rx - 3.2} ${by - 1}Q${f.rx} ${by - 3.6} ${f.rx + 3.4} ${by - 1.6}`)}</>
    else if (mood === 'asking') brows = <>{b(`M${f.lx - 3.2} ${by - 1}Q${f.lx} ${by - 3.4} ${f.lx + 3.2} ${by - 1.4}`)}{b(`M${f.rx - 3.2} ${by - 1.4}Q${f.rx} ${by - 3.4} ${f.rx + 3.2} ${by - 1}`)}</>
    else if (mood === 'error') brows = <>{b(`M${f.lx - 3.4} ${by + 0.4}L${f.lx + 3} ${by - 1.8}`)}{b(`M${f.rx - 3} ${by - 1.8}L${f.rx + 3.4} ${by + 0.4}`)}</>
  }
  const tongue = (y: number, w: number) => (f.tongue ? <ellipse cx={cx} cy={y} rx={w} ry={w * 0.58} fill="#ff7d9b" /> : null)
  let mouth: JSX.Element
  switch (mood) {
    case 'talking':
      mouth = f.waveMouth
        ? <g className="mascot-talk-bars">{[2, 4, 5.6, 4, 2].map((h, i) => <rect key={i} x={cx - 5.4 + i * 2.4} y={my + 1 - h / 2} width="1.4" height={h} rx=".7" fill={f.line} />)}</g>
        : <g className="mascot-talk">
        <ellipse cx={cx} cy={my + 1.6} rx="3.4" ry="3.1" fill={f.mouthIn} stroke={f.line} strokeWidth="1.6" />
        {tongue(my + 3, 1.9)}
      </g>
      break
    case 'thinking':
      mouth = <path d={`M${cx - 1} ${my + 1.4}q2.2 -1.2 4.6 -0.4`} stroke={f.line} strokeWidth="2" fill="none" strokeLinecap="round" />
      break
    case 'asking':
      mouth = <ellipse cx={cx} cy={my + 1.4} rx="1.9" ry="2.2" fill={f.mouthIn} stroke={f.line} strokeWidth="1.5" />
      break
    case 'happy':
      mouth = <g>
        <path d={`M${cx - 5.2} ${my}Q${cx} ${my + 8.4} ${cx + 5.2} ${my}Z`} fill={f.mouthIn} stroke={f.line} strokeWidth="1.6" strokeLinejoin="round" />
        {tongue(my + 4.3, 2.5)}
      </g>
      break
    case 'error':
      mouth = <path d={`M${cx - 4.4} ${my + 1.8}q1.1 -1.8 2.2 0t2.2 0t2.2 0t2.2 0`} stroke={f.line} strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      break
    default:
      mouth = f.wMouth
        ? <path d={`M${cx - 3.6} ${my - 0.4}q1.8 2.6 3.6 0q1.8 2.6 3.6 0`} stroke={f.line} strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        : <path d={`M${cx - 3.6} ${my}Q${cx} ${my + 3.6} ${cx + 3.6} ${my}`} stroke={f.line} strokeWidth="2" fill="none" strokeLinecap="round" />
  }
  const [tx, ty] = f.top
  const [sx, sy] = f.side
  let extra: JSX.Element | null = null
  if (mood === 'thinking') {
    extra = <g className="mascot-thought">
      <circle cx={tx} cy={ty} r="2" fill="#fff" {...ink} strokeWidth="1.4" />
      <circle cx={tx + 4.4} cy={ty - 5.4} r="3" fill="#fff" {...ink} strokeWidth="1.4" />
      <circle cx={tx + 10.4} cy={ty - 12.4} r="4.4" fill="#fff" {...ink} strokeWidth="1.4" />
    </g>
  } else if (mood === 'asking') {
    extra = <text className="mascot-pop" x={tx + 2} y={ty} fontSize="19" fontWeight="900" fontFamily="system-ui, sans-serif" fill="#ffd34d" stroke={INK} strokeWidth="1.6" paintOrder="stroke" strokeLinejoin="round">?</text>
  } else if (mood === 'happy') {
    extra = <g className="mascot-twinkle" fill="#ffd34d" stroke={INK} strokeWidth="1" strokeLinejoin="round">
      <path d={sparkle(tx + 5, ty - 3, 6.4)} />
      <path d={sparkle(f.lx - 14, ey - 13, 4.6)} />
      <path d={sparkle(f.rx + 16, ey + 11, 3.8)} />
    </g>
  } else if (mood === 'error') {
    extra = <path className="mascot-sweat" d={`M${sx} ${sy}q-4.6 6.2 0 9q4.6 -2.8 0 -9Z`} fill="#8fd3ff" stroke={INK} strokeWidth="1.4" strokeLinejoin="round" />
  }
  return <g data-mood={mood}>
    {f.blush?.map(([x, y]) => <ellipse key={x} cx={x} cy={y} rx="3.4" ry="2.1" fill="#ff8fab" opacity={mood === 'happy' ? 0.85 : 0.6} />)}
    {eyes}{brows}{mouth}{extra}
  </g>
}

/** One character. Original drawings in one cartoon style: a dark outline, a soft light from the top left, big glossy eyes. */
export function MascotFigure({character, mood = 'idle', size = 62}: {character: Character; mood?: Mood; size?: number}) {
  const uid = useId().replace(/:/g, '')
  const id = (n: string) => `mascot-${n}-${uid}`
  const url = (n: string) => `url(#${id(n)})`
  const grad = (n: string, top: string, bottom: string) =>
    <linearGradient id={id(n)} x1="0.2" y1="0" x2="0.5" y2="1"><stop offset="0" stopColor={top} /><stop offset="1" stopColor={bottom} /></linearGradient>
  const gloss = (d: string, w = 2.4, o = 0.85) => <path d={d} stroke="#fff" strokeWidth={w} fill="none" strokeLinecap="round" opacity={o} />
  let body: JSX.Element
  switch (character) {
    case 'shiba':
      body = <>
        <defs>{grad('fur', '#f6bd6f', '#e2873a')}</defs>
        <g className="mascot-tail">
          <path d="M43 63C55 66 61 55 55 48C50 43 44 49 48.5 53" stroke={INK} strokeWidth="8" fill="none" strokeLinecap="round" />
          <path d="M43 63C55 66 61 55 55 48C50 43 44 49 48.5 53" stroke="#eb9a4c" strokeWidth="4.6" fill="none" strokeLinecap="round" />
          <path d="M50.5 61C55.5 59 58 55 57 51" stroke="#fff3e0" strokeWidth="1.8" fill="none" strokeLinecap="round" />
        </g>
        <ellipse cx="32" cy="60" rx="13.5" ry="10.5" fill={url('fur')} {...ink} />
        <path d="M24.5 54Q32 59 39.5 54Q40 64 32 67Q24 64 24.5 54Z" fill="#fff3e0" />
        <ellipse cx="25.5" cy="70" rx="4.4" ry="3" fill="#fff3e0" {...ink} strokeWidth="1.8" />
        <ellipse cx="38.5" cy="70" rx="4.4" ry="3" fill="#fff3e0" {...ink} strokeWidth="1.8" />
        <path d="M10.5 28L14.5 7Q16 4.6 18.5 6.4L29.5 16.5Z" fill="#eb9a4c" {...ink} />
        <path d="M53.5 28L49.5 7Q48 4.6 45.5 6.4L34.5 16.5Z" fill="#eb9a4c" {...ink} />
        <path d="M15 23.5L17.4 11L25 17Z" fill="#fff3e0" />
        <path d="M49 23.5L46.6 11L39 17Z" fill="#fff3e0" />
        <ellipse cx="32" cy="33" rx="24.5" ry="19.5" fill={url('fur')} {...ink} />
        <path d="M10.5 35C11.5 46 21 52.3 32 52.3C43 52.3 52.5 46 53.5 35C48 40 42.5 39.5 38.5 35.5C36.2 33.2 34.2 32.4 32 32.4C29.8 32.4 27.8 33.2 25.5 35.5C21.5 39.5 16 40 10.5 35Z" fill="#fff3e0" />
        <ellipse cx="23" cy="21.6" rx="2.8" ry="1.9" fill="#fff3e0" />
        <ellipse cx="41" cy="21.6" rx="2.8" ry="1.9" fill="#fff3e0" />
        {gloss('M13.5 27Q15 19 22 15.8', 2.4, 0.75)}
        <ellipse cx="32" cy="38.4" rx="2.9" ry="2.1" fill={INK} />
        <circle cx="31" cy="37.7" r=".7" fill="#fff" />
        <Face f={{lx: 23, rx: 41, ey: 30, my: 41.4, eye: INK, line: INK, mouthIn: '#7a2140', tongue: true, wMouth: true,
          blush: [[15, 40], [49, 40]], top: [50, 8], side: [57, 22]}} mood={mood} />
      </>
      break
    case 'ghost':
      body = <>
        <defs>{grad('sheet', '#ffffff', '#ddd8ff')}</defs>
        <ellipse cx="7.5" cy="42" rx="6.4" ry="4.2" transform="rotate(-38 7.5 42)" fill="#f1efff" {...ink} />
        <g className="mascot-hand"><ellipse cx="56.5" cy="42" rx="6.4" ry="4.2" transform="rotate(38 56.5 42)" fill="#f1efff" {...ink} /></g>
        <path d="M10 36Q10 9 32 9Q54 9 54 36V62q-3.67 6 -7.33 0q-3.67 6 -7.33 0q-3.67 6 -7.34 0q-3.67 6 -7.33 0q-3.67 6 -7.33 0q-3.67 6 -7.34 0Z" fill={url('sheet')} {...ink} />
        <path d="M47 20Q53 32 50 56" stroke="#c9c2f5" strokeWidth="3.4" fill="none" strokeLinecap="round" opacity=".75" />
        {gloss('M16 26Q18 16 26 13', 2.6, 1)}
        <Face f={{lx: 24, rx: 40, ey: 29, my: 37.5, eye: INK, line: INK, mouthIn: '#7a2140', tongue: true, brow: 7.6,
          blush: [[16.5, 36.5], [47.5, 36.5]], top: [49, 4], side: [55, 18]}} mood={mood} />
      </>
      break
    case 'slime':
      body = <>
        <defs>{grad('goo', '#b4f7c9', '#35bd76')}</defs>
        <path d="M32 15V8" stroke={INK} strokeWidth="4" strokeLinecap="round" />
        <path d="M32 15V8" stroke="#6fcf7f" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M32 9q-8 -6.4 -12 0.4q7 4 12 -0.4Z" fill="#8fe39a" {...ink} strokeWidth="1.8" />
        <path d="M32 9.4q7.4 -7.4 12 -1.2q-6 4.6 -12 1.2Z" fill="#a8ef9e" {...ink} strokeWidth="1.8" />
        <path d="M32 14C45 14 57 34 57 50C57 63 47 70 32 70C17 70 7 63 7 50C7 34 19 14 32 14Z" fill={url('goo')} {...ink} />
        <path d="M14 58Q22 66 34 66" stroke="#2a9e60" strokeWidth="3" fill="none" strokeLinecap="round" opacity=".45" />
        <ellipse cx="19" cy="37" rx="3.4" ry="7.4" transform="rotate(28 19 37)" fill="#fff" opacity=".6" />
        <circle cx="24.5" cy="26.5" r="1.9" fill="#fff" opacity=".8" />
        <Face f={{lx: 24, rx: 40, ey: 45, my: 53, eye: '#1d2a36', line: '#1d2a36', mouthIn: '#6e1d3a', tongue: true, brow: 7.6,
          blush: [[15.5, 52], [48.5, 52]], top: [50, 14], side: [56, 31]}} mood={mood} />
      </>
      break
    case 'panda':
      body = <>
        <defs>{grad('fur', '#ffffff', '#e4e8f3')}</defs>
        <ellipse cx="25.5" cy="70" rx="4.6" ry="3.2" fill="#3a3346" {...ink} strokeWidth="1.8" />
        <ellipse cx="38.5" cy="70" rx="4.6" ry="3.2" fill="#3a3346" {...ink} strokeWidth="1.8" />
        <ellipse cx="32" cy="60" rx="13.5" ry="10.5" fill={url('fur')} {...ink} />
        <ellipse cx="17.5" cy="58" rx="4.4" ry="6.2" transform="rotate(18 17.5 58)" fill="#3a3346" {...ink} />
        <g className="mascot-hand"><ellipse cx="46.5" cy="58" rx="4.4" ry="6.2" transform="rotate(-18 46.5 58)" fill="#3a3346" {...ink} /></g>
        <circle cx="13.5" cy="15" r="6.8" fill="#3a3346" {...ink} />
        <circle cx="50.5" cy="15" r="6.8" fill="#3a3346" {...ink} />
        <circle cx="13.8" cy="15.6" r="3.2" fill="#5b5168" />
        <circle cx="50.2" cy="15.6" r="3.2" fill="#5b5168" />
        <ellipse cx="32" cy="33" rx="24.5" ry="19.5" fill={url('fur')} {...ink} />
        {gloss('M13.5 27Q15 19 22 15.8', 2.4, 0.9)}
        <ellipse cx="22.5" cy="31" rx="6.4" ry="7.8" transform="rotate(28 22.5 31)" fill="#3a3346" />
        <ellipse cx="41.5" cy="31" rx="6.4" ry="7.8" transform="rotate(-28 41.5 31)" fill="#3a3346" />
        <path d="M29.6 37.4h4.8q.6 0 .2 .6l-2 2.2q-.6 .6 -1.2 0l-2 -2.2q-.4 -.6 .2 -.6Z" fill={INK} />
        <Face f={{lx: 23, rx: 41, ey: 30.5, my: 42, eye: '#ffffff', pupil: INK, line: INK, mouthIn: '#7a2140', tongue: true, wMouth: true, brow: 10.6,
          blush: [[13.5, 41], [50.5, 41]], top: [52, 6], side: [57, 22]}} mood={mood} />
      </>
      break
    case 'mecha': {
      // Vutty's own little mecha: a round helmet with a visor, round antennas, big shoulders and a jet pack
      const err = mood === 'error'
      const glow = err ? '#ff6b7a' : '#5ff5d2'
      body = <>
        <defs>
          {grad('armor', '#8a93a8', '#4c5366')}
          <clipPath id={id('visor')}><rect x="13" y="20" width="38" height="15" rx="7.5" /></clipPath>
        </defs>
        <path className="mascot-flame" d="M20 64Q22.5 75 25 64Z" fill="#ffb547" {...ink} strokeWidth="1.4" />
        <path className="mascot-flame" d="M39 64Q41.5 75 44 64Z" fill="#ffb547" {...ink} strokeWidth="1.4" />
        <rect x="16" y="44" width="32" height="18" rx="6" fill="#3b4152" {...ink} />
        <rect x="19.5" y="60" width="6" height="5" rx="1.6" fill="#2a2f3d" {...ink} strokeWidth="1.6" />
        <rect x="38.5" y="60" width="6" height="5" rx="1.6" fill="#2a2f3d" {...ink} strokeWidth="1.6" />
        <rect x="24" y="64" width="7" height="8" rx="2.6" fill={url('armor')} {...ink} />
        <rect x="33" y="64" width="7" height="8" rx="2.6" fill={url('armor')} {...ink} />
        <rect x="19" y="46" width="26" height="20" rx="8" fill={url('armor')} {...ink} />
        <rect x="23" y="50" width="18" height="11" rx="3.5" fill="#1b2030" stroke={INK} strokeWidth="1.4" />
        <path d="M26.4 53l3 2.5l-3 2.5M31.4 58.4h5.6" stroke={glow} strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <ellipse cx="10" cy="61" rx="3.8" ry="4.6" fill={url('armor')} {...ink} />
        <circle cx="11" cy="50" r="8" fill={url('armor')} {...ink} />
        <circle cx="11" cy="50" r="2.4" fill="#f08a3c" stroke={INK} strokeWidth="1.2" />
        <g className="mascot-hand">
          <ellipse cx="54" cy="61" rx="3.8" ry="4.6" fill={url('armor')} {...ink} />
          <circle cx="53" cy="50" r="8" fill={url('armor')} {...ink} />
          <circle cx="53" cy="50" r="2.4" fill="#f08a3c" stroke={INK} strokeWidth="1.2" />
        </g>
        <path d="M9 25L3.5 18.5M55 25L60.5 18.5" stroke={INK} strokeWidth="4" strokeLinecap="round" />
        <path d="M9 25L3.5 18.5M55 25L60.5 18.5" stroke="#9aa3b8" strokeWidth="1.6" strokeLinecap="round" />
        <circle className="mascot-light" cx="3.5" cy="18" r="3.2" fill={glow} {...ink} strokeWidth="1.6" />
        <circle className="mascot-light" cx="60.5" cy="18" r="3.2" fill={glow} {...ink} strokeWidth="1.6" />
        {err && <g className="mascot-spark" stroke="#ffd34d" strokeWidth="1.6" strokeLinecap="round">
          <path d="M3.5 11.5v-3M-2 14l-2.4 -1.6M9 13.6l2 -2" /><path d="M60.5 11.5v-3M66 14l2.4 -1.6M55 13.6l-2 -2" />
        </g>}
        <rect x="9" y="8" width="46" height="40" rx="18" fill={url('armor')} {...ink} />
        <rect x="28.5" y="4.5" width="7" height="8" rx="3.5" fill="#f08a3c" {...ink} strokeWidth="1.8" />
        {gloss('M15 20Q16.5 13.5 24 11.5', 2.4, 0.7)}
        <rect x="13" y="20" width="38" height="15" rx="7.5" fill={err ? '#3a1220' : '#0d2a33'} stroke={INK} strokeWidth="1.8" />
        {mood === 'thinking' && <g clipPath={url('visor')}><rect className="mascot-scan" x="13" y="20" width="6" height="15" fill={glow} opacity=".3" /></g>}
        <path d="M17 24q2 -2 6 -2" stroke="#fff" strokeWidth="1.4" fill="none" strokeLinecap="round" opacity=".35" />
        <rect x="23.5" y="37" width="17" height="8" rx="4" fill="#1b2030" stroke={INK} strokeWidth="1.4" />
        <Face f={{lx: 25, rx: 39, ey: 27.5, my: 40, eye: glow, line: glow, mouthIn: '#0b1a20', waveMouth: true,
          blush: [[16, 41], [48, 41]], top: [54, 0], side: [59, 30]}} mood={mood} />
      </>
      break
    }
    default: // robot
      body = <>
        <defs>
          {grad('shell', '#ffffff', '#cdd8fb')}
          <linearGradient id={id('screen')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#323a6b" /><stop offset="1" stopColor="#1c2146" /></linearGradient>
        </defs>
        <path className="mascot-flame" d="M27.5 67Q32 82 36.5 67Z" fill="#ffb547" {...ink} strokeWidth="1.6" />
        <path d="M32 13V6.5" stroke={INK} strokeWidth="4.4" strokeLinecap="round" />
        <path d="M32 13V6.5" stroke="#c9d3f5" strokeWidth="1.8" strokeLinecap="round" />
        <circle className="mascot-light" cx="32" cy="5" r="3.6" fill="#ffd34d" {...ink} strokeWidth="1.8" />
        <rect x="3.5" y="24" width="7.5" height="13" rx="3.7" fill="#5b8cff" {...ink} />
        <rect x="53" y="24" width="7.5" height="13" rx="3.7" fill="#5b8cff" {...ink} />
        <ellipse cx="15.5" cy="58.5" rx="3.8" ry="4.6" fill={url('shell')} {...ink} />
        <g className="mascot-hand"><ellipse cx="48.5" cy="58.5" rx="3.8" ry="4.6" fill={url('shell')} {...ink} /></g>
        <rect x="20" y="50" width="24" height="18" rx="9" fill={url('shell')} {...ink} />
        <path d="M32 61.6l-3.2 -3a1.9 1.9 0 0 1 3.2 -2a1.9 1.9 0 0 1 3.2 2Z" fill="#ff6b8b" stroke={INK} strokeWidth="1.2" strokeLinejoin="round" />
        <rect x="8" y="12" width="48" height="38" rx="17" fill={url('shell')} {...ink} />
        {gloss('M14.5 22Q16.5 15.5 25 15', 2.6, 1)}
        <rect x="14" y="20" width="36" height="23.5" rx="11" fill={url('screen')} stroke={INK} strokeWidth="1.8" />
        <path d="M18 25q2 -2.6 6.4 -2.6" stroke="#fff" strokeWidth="1.6" fill="none" strokeLinecap="round" opacity=".3" />
        <Face f={{lx: 25.5, rx: 38.5, ey: 30.5, my: 36.6, eye: '#7ff3ff', line: '#7ff3ff', mouthIn: '#11163a',
          blush: [[16, 46.2], [48, 46.2]], top: [50, 6], side: [57, 20]}} mood={mood} />
      </>
  }
  return (
    <svg viewBox="-8 -12 80 94" width={size} height={size * 94 / 80} aria-hidden="true" data-character={character} overflow="visible">
      <defs>
        {/* a thin light rim, like a sticker, keeps the dark outline from sinking into a dark terminal */}
        <filter id={id('rim')} x="-20%" y="-20%" width="140%" height="140%">
          <feMorphology in="SourceAlpha" operator="dilate" radius="1.4" result="grown" />
          <feFlood floodColor="#ffffff" floodOpacity=".72" />
          <feComposite in2="grown" operator="in" result="rim" />
          <feMerge><feMergeNode in="rim" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>
      <ellipse className="mascot-shadow" cx="32" cy="79" rx="15" ry="2.6" />
      <g filter={url('rim')}><g className="mascot-body">{body}</g></g>
    </svg>
  )
}

interface Props {
  /** which character to draw (Settings → Terminal) */
  character?: string
  /** the character was clicked: open the assistant */
  onOpen(): void
  /** the small × of the character: stop showing it (Settings → Terminal brings it back) */
  onHide?(): void
}

/**
 * The assistant's character: it floats in the bottom-right corner of a terminal, blinks now and then, and opens the AI
 * assistant when clicked. Its face follows what the assistant is doing (see mood.ts): it thinks, talks while the answer
 * comes in, waits for an OK, smiles when it is done, and looks upset when the answer failed. It is see-through while idle,
 * so the text under it stays readable.
 */
export function AssistantMascot(p: Props) {
  const t = useT()
  const mood = useMood()
  const say: Record<Mood, string> = {
    idle: t('Ask the AI assistant'), thinking: t('Thinking…'), talking: t('Answering…'),
    asking: t('Waiting for your OK'), happy: t('Done!'), error: t('Something went wrong'),
  }
  return (
    <div className={'mascot' + (mood !== 'idle' ? ' busy' : '')} data-testid="assistant-mascot" data-mood={mood}>
      <span className="mascot-bubble" aria-hidden={mood === 'idle'} role={mood === 'idle' ? undefined : 'status'}>
        {say[mood]}
      </span>
      <button className="mascot-bot" aria-label={t('Open the AI assistant')} title={t('Open the AI assistant')} onClick={p.onOpen}>
        <MascotFigure character={characterOf(p.character ?? 'robot')} mood={mood} />
      </button>
      {p.onHide && (
        <button className="mascot-hide" aria-label={t('Hide the assistant character')} title={t('Hide the assistant character')} onClick={p.onHide}>
          <IconClose size={10} />
        </button>
      )}
    </div>
  )
}
