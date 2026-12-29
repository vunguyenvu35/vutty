import {useId} from 'react'
import {useT} from '../i18n'
import {IconClose} from '../ui/Icons'
import {useMood, type Mood} from './mood'

/** The characters the assistant can take (Settings → Terminal). The ids are saved, so they never change. */
export const CHARACTERS = ['robot', 'screenbot', 'tin', 'rocket', 'crane', 'digger', 'shiba', 'ghost', 'slime', 'mecha'] as const
export type Character = typeof CHARACTERS[number]

/** ids that were replaced: a saved cat became the Shiba; the owl and the panda were dropped, so they become the robot */
const RENAMED: Record<string, Character> = {cat: 'shiba', owl: 'robot', panda: 'robot'}

export const characterOf = (id: string): Character =>
  ((CHARACTERS as readonly string[]).includes(id) ? id as Character : RENAMED[id] ?? 'robot')

/** The ink of every outline: one colour and weight for all characters keeps them a set. */
const INK = '#2b2240'
const ink = {stroke: INK, strokeWidth: 2.2, strokeLinejoin: 'round', strokeLinecap: 'round'} as const
/** mirrors an absolute-coordinate path across the figure's centre line, x = 32 */
function mirrorX(d: string) {
  return d.replace(/([MLHVQCZ])([^MLHVQCZ]*)/g, (_, c: string, args: string) => {
    const n = args.trim() ? args.trim().split(/[\s,]+/).map(Number) : []
    if (c === 'H') return 'H' + n.map(x => +(64 - x).toFixed(2)).join(' ')
    if (c === 'V' || c === 'Z') return c + args.trim()
    return c + n.map((v, k) => k % 2 ? v : +(64 - v).toFixed(2)).join(' ')
  })
}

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
    case 'mecha': {
      // Vutty's own mecha, drawn like a product illustration: few clean, symmetric forms, each cel-shaded (a lit face
      // and a shadow face, light from the top left), a heavy outer line and fine panel lines, in three tones: white
      // armour, graphite trim and cyan lights. Its marks are the terminal-cursor crest and the >_ plate on the chest.
      const err = mood === 'error'
      const light = err ? '#ff6b7a' : '#4de8ff'
      const PEARL: [string, string] = ['#ffffff', '#c3cbda']
      const VIOLET: [string, string] = ['#56607a', '#2f3647']
      const DARK = err ? '#3a1222' : '#0f1724'
      const panel = {stroke: '#8a94aa', strokeWidth: 1.1, fill: 'none', strokeLinecap: 'round', opacity: 0.8} as const
      let n = 0
      /** one cel-shaded form: the shadow tone, the lit tone shifted toward the light and clipped to the form, the outline */
      const part = (d: string, [lit, shade]: [string, string], dx = -2.2, dy = -2.6) => {
        const k = id('m' + n++)
        return <g key={k}>
          <clipPath id={k}><path d={d} /></clipPath>
          <path d={d} fill={shade} />
          <g clipPath={`url(#${k})`}><path d={d} fill={lit} transform={`translate(${dx} ${dy})`} /></g>
          <path d={d} fill="none" {...ink} />
        </g>
      }
      const mirror = (d: string) => d.replace(/([MLHQTCSAZVmlhqtcsazv])([^MLHQTCSAZVmlhqtcsazv]*)/g, (_, c: string, args: string) => {
        const nums = args.trim().split(/[\s,]+/).filter(Boolean).map(Number)
        if (c === 'H') return 'H' + nums.map(x => 64 - x).join(' ')
        if (c === 'V' || c === 'Z' || c === 'z') return c + args
        return c + nums.map((v, i) => (i % 2 === 0 ? 64 - v : v)).join(' ')
      })
      const fin = 'M17.5 48L5 36.5L4 39.5L6.2 50.4L12 52Z'
      const boot = 'M21 64H31V69.6L32.4 73.6H19.6L21 69.6Z'
      const toe = 'M20.6 70.6H31.4L32.4 73.6H19.6Z'
      const pad = 'M5.5 40.5H20.5V51.5H8.4L5.5 48.4Z'
      const stripe = 'M5.5 44H20.5V46.8H5.5Z'
      const fore = 'M9.4 51.5H17.6V58.6H9.4Z'
      const fist = 'M9.2 58.4H17.8V63.4Q17.8 65.4 15.8 65.4H11.2Q9.2 65.4 9.2 63.4Z'
      const cheek = 'M12.4 31.5L18.4 33.6V45L14.2 42.4Z'
      const ear = 'M12 23L2.4 19.6L1.4 21.4L4 27.6H12Z'
      const helmet = 'M12 31L13.6 15Q14.4 9 20.4 8.6H43.6Q49.6 9 50.4 15L52 31L50.2 42.2L44.4 47.4H19.6L13.8 42.2Z'
      const visor = 'M18 21.4H46L49.2 27.8L45.6 35.6H18.4L14.8 27.8Z'
      const shield = 'M-3 47.6L5.6 43.6L14.2 47.6V62.6L5.6 68.4L-3 62.6Z'
      body = <>
        <defs><clipPath id={id('visor')}><path d={visor} /></clipPath></defs>
        {part(fin, VIOLET)}{part(mirror(fin), VIOLET)}
        <rect x="24" y="60" width="16" height="6" rx="1.6" fill="#262c3a" {...ink} strokeWidth="1.6" />
        {part(boot, PEARL)}{part(mirror(boot), PEARL)}
        {part(toe, VIOLET, -1.4, -1.4)}{part(mirror(toe), VIOLET, -1.4, -1.4)}
        {part('M19.4 47H44.6L46.4 52.2L42.4 60.6H21.6L17.6 52.2Z', PEARL)}
        <path d="M21.6 52.2H42.4M32 47v3.4" {...panel} />
        {part('M21.6 60.2H42.4L40.8 64.2H23.2Z', VIOLET, -1.4, -1.4)}
        <rect x="26.4" y="51.6" width="11.2" height="7" rx="1.8" fill={DARK} stroke={INK} strokeWidth="1.4" />
        <path d="M28.8 53.4l2 1.7l-2 1.7M32.2 57h3.4" stroke={light} strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="22.6" cy="50" r="1" fill="#9aa4bb" /><circle cx="41.4" cy="50" r="1" fill="#9aa4bb" />
        {part(fore, PEARL, -1.4, -1.6)}
        {part(fist, ['#7d879c', '#4d566b'], -1.2, -1.4)}
        {part(pad, PEARL)}{part(stripe, VIOLET, -1, -1)}
        {part(shield, VIOLET)}
        <path d="M-0.6 49.2L5.6 46.4L11.8 49.2V61.4L5.6 65.6L-0.6 61.4Z" fill="none" stroke="#9aa4bb" strokeWidth="1.1" opacity=".8" />
        <path d="M2.4 52.6l3 2.4l-3 2.4M6.6 60h4" stroke={light} strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <g className="mascot-hand">
          {part(mirror(fore), PEARL, -1.4, -1.6)}
          {part(mirror(fist), ['#7d879c', '#4d566b'], -1.2, -1.4)}
          {part(mirror(pad), PEARL)}{part(mirror(stripe), VIOLET, -1, -1)}
        </g>
        {part(ear, VIOLET, -1.4, -1.6)}{part(mirror(ear), VIOLET, -1.4, -1.6)}
        {err && <g className="mascot-spark" stroke="#ffd34d" strokeWidth="1.6" strokeLinecap="round">
          <path d="M0 15.8l-2 -2.4M-1.8 21.6h-3" /><path d="M64 15.8l2 -2.4M65.8 21.6h3" /><path d="M32 -7v-3M27.4 -5l-2 -2M36.6 -5l2 -2" />
        </g>}
        <rect className="mascot-cursor" x="29" y="-2.4" width="6" height="11.4" rx="1.2" fill={light} {...ink} strokeWidth="1.8" />
        {part(helmet, PEARL, -2.8, -3)}
        {part(cheek, VIOLET, -1.2, -1.4)}{part(mirror(cheek), VIOLET, -1.2, -1.4)}
        {part('M16.4 17.6H47.6L46.6 20.8H17.4Z', VIOLET, -1, -1)}
        <path d="M32 9.6V17.2M20 44.4H44M14.4 31.4L18.2 33" {...panel} />
        <circle cx="16.4" cy="26" r="1.1" fill="#9aa4bb" /><circle cx="47.6" cy="26" r="1.1" fill="#9aa4bb" />
        <path d={visor} fill={DARK} stroke={INK} strokeWidth="1.8" strokeLinejoin="round" />
        {mood === 'thinking' && <g clipPath={url('visor')}><rect className="mascot-scan" x="13" y="20" width="6" height="16" fill={light} opacity=".28" /></g>}
        <path d="M19.4 24.6l1.8 -1.8h5" stroke="#fff" strokeWidth="1.3" fill="none" strokeLinecap="round" strokeLinejoin="round" opacity=".32" />
        <path d="M25.4 38H38.6L37.4 44H26.6Z" fill={DARK} stroke={INK} strokeWidth="1.4" strokeLinejoin="round" />
        <Face f={{lx: 25.5, rx: 38.5, ey: 28.4, my: 40.2, eye: light, line: light, mouthIn: '#081018', waveMouth: true,
          top: [51, -3], side: [57, 30]}} mood={mood} />
      </>
      break
    }
    case 'screenbot': {
      // a friendly bot with a monitor for a head that floats on a little thruster: white shell, warm coral trim, a mint
      // face, one antenna and the Vutty mark as a badge on its chest; it greets with one arm up. Every shell piece is
      // cel-shaded: a cool shadow tone with the lit face laid over it, shifted toward the light at the top left.
      const MINT = mood === 'error' ? '#ff7a8a' : '#6ff7d0'
      const CORAL = '#ff8a6b'
      const SHELL: [string, string] = ['#ffffff', '#cbd3e6']
      const TRIM: [string, string] = [CORAL, '#e0664a']
      const cel = (n: string, d: string, [lit, shade]: [string, string], dx = -1.8, dy = -2.2, w = 2.2) => <>
        <clipPath id={id(n)}><path d={d} /></clipPath>
        <path d={d} fill={shade} />
        <g clipPath={url(n)}><path d={d} fill={lit} transform={`translate(${dx} ${dy})`} /></g>
        <path d={d} fill="none" {...ink} strokeWidth={w} />
      </>
      const head = 'M20 11H44Q55 11 55 22V34Q55 45 44 45H20Q9 45 9 34V22Q9 11 20 11Z'
      const torso = 'M20 51Q20 46.4 25 46.4H39Q44 46.4 44 51L42.4 60.6Q41.4 65.6 36 65.6H28Q22.6 65.6 21.6 60.6Z'
      // hands: small ovals floating beside the body, as on the robot
      const hand = (cx: number, cy: number) => `M${cx} ${cy - 4.6}A3.8 4.6 0 1 1 ${cx} ${cy + 4.6}A3.8 4.6 0 1 1 ${cx} ${cy - 4.6}Z`
      const earL = 'M7.6 21H10.6V35H7.6Q4.6 35 4.6 32V24Q4.6 21 7.6 21Z'
      body = <>
        <defs>
          <clipPath id={id('screen')}><rect x="14" y="16" width="36" height="24" rx="6.5" /></clipPath>
        </defs>
        <path className="mascot-flame" d="M28.4 66Q32 78 35.6 66Z" fill={CORAL} {...ink} strokeWidth="1.6" />
        {cel('nozzle', 'M27.4 64H36.6L35.4 67.6H28.6Z', ['#7d879c', '#4d566b'], -0.8, -1, 1.6)}
        {cel('torso', torso, SHELL)}
        {gloss('M23.6 52Q24.2 49.2 27 49', 1.6, 0.9)}
        {cel('arml', hand(15.4, 56.4), SHELL, -1.2, -1.4, 2)}
        <g className="mascot-hand">{cel('armr', hand(48.6, 56.4), SHELL, -1.2, -1.4, 2)}</g>
        {/* the Vutty mark: two chevrons and a cursor on a navy tile */}
        <rect x="26.4" y="50.2" width="11.2" height="11.2" rx="2.8" fill="#0f1730" stroke={INK} strokeWidth="1.6" />
        <g transform="translate(26.9 50.7) scale(0.0100)" fill="none" strokeWidth="110" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="262,332 442,512 262,692" stroke="#5B8CFF" />
          <polyline points="452,332 632,512 452,692" stroke="#22D3EE" />
          <rect x="666" y="646" width="150" height="92" rx="20" fill="#F2F5FF" stroke="none" />
        </g>
        <path d="M40 12L43.6 4.4" stroke={INK} strokeWidth="4.2" strokeLinecap="round" />
        <path d="M40 12L43.6 4.4" stroke="#c9d1e4" strokeWidth="1.6" strokeLinecap="round" />
        <circle className="mascot-light" cx="44.2" cy="3.4" r="3.2" fill={CORAL} {...ink} strokeWidth="1.8" />
        {cel('earl', earL, TRIM, -1, -1.4, 2)}
        {cel('earr', mirrorX(earL), TRIM, -1, -1.4, 2)}
        <circle className="mascot-light" cx="6.4" cy="25" r=".9" fill={MINT} />
        <circle className="mascot-light" cx="57.6" cy="25" r=".9" fill={MINT} />
        {cel('head', head, SHELL, -2.2, -2.6)}
        {gloss('M13.4 20Q14 14.6 20 14', 2, 0.95)}
        <rect x="13.2" y="15.2" width="37.6" height="25.6" rx="7.2" fill="#e3e8f2" />
        <rect x="14" y="16" width="36" height="24" rx="6.5" fill="#16202e" stroke={INK} strokeWidth="1.8" />
        <g clipPath={url('screen')} opacity=".12" stroke="#fff" strokeLinecap="round">
          <path d="M36 14L27 42" strokeWidth="3.4" /><path d="M42 14L33 42" strokeWidth="1.4" />
        </g>
        <Face f={{lx: 25.5, rx: 38.5, ey: 26.6, my: 33.4, eye: MINT, line: MINT, mouthIn: '#0d1622',
          blush: [[19.6, 32.4], [44.4, 32.4]], top: [50, 6], side: [58, 22]}} mood={mood} />
      </>
      break
    }
    case 'tin': {
      // a boxy wind-up toy: a silver head with a screen and a speaker grille, a red body with a dial and two lamps, and
      // sturdy arms ending in chunky claws
      const err = mood === 'error'
      const LAMP = err ? '#ff6b7a' : '#ffd34d'
      const g = {stroke: INK, strokeWidth: 2.2, strokeLinejoin: 'round', strokeLinecap: 'round'} as const
      const arm = 'M9.4 43.6H15.6Q17 43.6 17 45V55H8V45Q8 43.6 9.4 43.6Z'
      const claw = 'M7 55H18V58.6L16.4 63.4H13.8L15 59.4H10L11.2 63.4H8.6L7 58.6Z'
      const ear = 'M11.6 17H8.8Q7.4 17 7.4 18.4V25.6Q7.4 27 8.8 27H11.6Z'
      const head = 'M19 7H45Q52 7 52 14V31Q52 38 45 38H19Q12 38 12 31V14Q12 7 19 7Z'
      const limb = (k: string) => <>
        <path d={k === 'l' ? arm : mirrorX(arm)} fill="#c9d1e4" />
        <path d={k === 'l' ? 'M8 51H17V55H8Z' : mirrorX('M8 51H17V55H8Z')} fill="#9aa4bb" stroke="none" />
        <path d={k === 'l' ? arm : mirrorX(arm)} fill="none" />
        <path d={k === 'l' ? claw : mirrorX(claw)} fill="#646e84" />
        <path d={k === 'l' ? 'M8.6 56.8H16.4' : mirrorX('M8.6 56.8H16.4')} stroke="#9aa4bb" strokeWidth="1.2" />
      </>
      body = <>
        <g {...g}>
          <rect x="20" y="66" width="10" height="9" rx="2.4" fill="#9aa4bb" /><rect x="34" y="66" width="10" height="9" rx="2.4" fill="#9aa4bb" />
          {limb('l')}
          <g className="mascot-hand">{limb('r')}</g>
          <rect x="16" y="40" width="32" height="27" rx="5" fill="#e2483d" />
          <path d="M48 52v10a5 5 0 0 1 -5 5h-22a5 5 0 0 1 -5 -5v-1h27a5 5 0 0 0 5 -5Z" fill="#b9332c" stroke="none" />
          <rect x="16" y="40" width="32" height="27" rx="5" fill="none" />
          <circle cx="25" cy="50" r="5" fill="#f5f0e1" /><path d="M25 50l2.6 -2.4" strokeWidth="1.4" />
          <rect className="mascot-light" x="33" y="45.6" width="10" height="3" rx="1.2" fill={LAMP} strokeWidth="1.4" />
          <rect x="33" y="51" width="10" height="3" rx="1.2" fill="#6ff7d0" strokeWidth="1.4" />
          <path d="M20.6 60.4h22.8" strokeWidth="1.2" strokeDasharray="1.6 2.4" />
          <path d="M32 7v-5" strokeWidth="2.4" /><circle className="mascot-light" cx="32" cy="0" r="2.6" fill="#e2483d" />
          <path d={ear} fill="#e2483d" /><path d={mirrorX(ear)} fill="#e2483d" />
          <path d={head} fill="#c9d1e4" />
          <path d="M52 21v10q0 7 -7 7h-26q-7 0 -7 -7v-1q0 4 6 4h27q7 0 7 -7Z" fill="#9aa4bb" stroke="none" />
          <path d={head} fill="none" />
          <rect x="16" y="11" width="32" height="19" rx="4.4" fill="#16202e" />
          <rect x="24" y="32.4" width="4" height="2" rx="1" fill="#646e84" strokeWidth="1" />
          <rect x="30" y="32.4" width="4" height="2" rx="1" fill="#646e84" strokeWidth="1" />
          <rect x="36" y="32.4" width="4" height="2" rx="1" fill="#646e84" strokeWidth="1" />
        </g>
        {gloss('M15.4 14Q16 10.4 19.4 10.2', 1.8, 0.85)}
        <Face f={{lx: 24.6, rx: 39.4, ey: 18.6, my: 25, eye: LAMP, line: LAMP, mouthIn: '#0d1622',
          top: [52, 2], side: [57, 14]}} mood={mood} />
      </>
      break
    }
    case 'rocket': {
      // a little rocket: cream hull, orange nose and fins, its face in a round porthole, a flame below
      const EYE = mood === 'error' ? '#ff7a8a' : '#7cf0ff'
      const g = {stroke: INK, strokeWidth: 2.2, strokeLinejoin: 'round', strokeLinecap: 'round'} as const
      const hull = 'M32 -2Q48 10 47 40Q46 56 41 64H23Q18 56 17 40Q16 10 32 -2Z'
      body = <>
        <g {...g}>
          <g className="mascot-flame"><path d="M26 64q6 16 12 0Z" fill="#ffb547" /><path d="M28.6 64q3.4 8 6.8 0Z" fill="#fff2b8" stroke="none" /></g>
          <path d="M19 46l-8 12q-1.4 3 1.6 3.2L20 60Z" fill="#ff7a59" />
          <g className="mascot-hand"><path d="M45 46l8 12q1.4 3 -1.6 3.2L44 60Z" fill="#ff7a59" /></g>
          <path d={hull} fill="#fff3e2" />
          <path d="M38 6Q47 18 47 40Q46 56 41 64H33Q42 56 43 40Q43.6 20 38 6Z" fill="#f0dcc0" stroke="none" />
          <path d={hull} fill="none" />
          <path d="M32 -2Q40.4 4.4 43.4 13H20.6Q23.6 4.4 32 -2Z" fill="#ff7a59" />
          <circle cx="32" cy="31" r="14.2" fill="#c9d1e4" />
          <circle cx="32" cy="31" r="11.6" fill="#16202e" />
          <circle cx="19.2" cy="31" r=".9" fill={INK} stroke="none" /><circle cx="44.8" cy="31" r=".9" fill={INK} stroke="none" />
          <circle cx="32" cy="18.2" r=".9" fill={INK} stroke="none" /><circle cx="32" cy="43.8" r=".9" fill={INK} stroke="none" />
          <path d="M22 51h20" strokeWidth="1.4" />
          <path d="M26 55.6h4M34 55.6h4" stroke="#ff7a59" strokeWidth="2" />
        </g>
        {gloss('M19.8 22Q21 15 25.4 10.6', 2.2, 0.9)}
        <Face f={{lx: 26.8, rx: 37.2, ey: 29.4, my: 35.6, eye: EYE, line: EYE, mouthIn: '#0d1622',
          top: [48, -2], side: [50, 20]}} mood={mood} />
      </>
      break
    }
    case 'crane':
    case 'digger': {
      // construction bots: a cab on treads whose windshield is the face. The crane has a lattice boom over its head with
      // a hook that swings when it waves; the digger has a jointed arm whose bucket lifts when it waves.
      const crane = character === 'crane'
      const EYE = mood === 'error' ? '#ff7a8a' : crane ? '#7cf0ff' : '#ffd34d'
      const [CAB, CAB_SHADE] = crane ? ['#ffc94a', '#e8a52a'] : ['#ff8a3d', '#e2672a']
      const g = {stroke: INK, strokeWidth: 2.2, strokeLinejoin: 'round', strokeLinecap: 'round'} as const
      const treads = <>
        <rect x="2" y="62" width="52" height="13" rx="6.5" fill="#3a4152" />
        {[9, 20, 36, 47].map(x => <circle key={x} cx={x} cy="68.5" r="3.4" fill="#9aa4bb" />)}
      </>
      body = <g transform="translate(3.4 2.6) scale(0.9)">
        <g {...g}>
          {crane ? <>
            <path d="M22 34L58 -6" strokeWidth="7.4" fill="none" /><path d="M22 34L58 -6" stroke="#ffc94a" strokeWidth="4.6" fill="none" />
            <path d="M27 28.4l4 -0.2M31.4 23.6l4 -0.2M35.8 18.6l4 -0.2M40.2 13.8l4 -0.2M44.6 8.8l4 -0.2M49 3.8l4 -0.2" strokeWidth="1.2" />
            <g className="mascot-hand" style={{transformOrigin: '58px -6px'}}>
              <path d="M58 -6V26" strokeWidth="1.4" />
              <path d="M58 26q0 4 -3 4q-3 0 -3 -3" fill="none" strokeWidth="2.6" />
              <rect x="54.6" y="20" width="6.8" height="5" rx="1.4" fill="#646e84" />
            </g>
            <circle cx="58" cy="-6" r="2.6" fill="#646e84" />
            {treads}
            <rect x="6" y="28" width="44" height="35" rx="8" fill={CAB} />
            <path d="M50 44v11a8 8 0 0 1 -8 8h-28a8 8 0 0 1 -8 -8v-2h36a8 8 0 0 0 8 -8Z" fill={CAB_SHADE} stroke="none" />
            <rect x="6" y="28" width="44" height="35" rx="8" fill="none" />
            <path d="M6 54h44" strokeWidth="1.4" />
            <path d="M10 57.4l4 3.4M17 57.4l4 3.4M24 57.4l4 3.4M31 57.4l4 3.4M38 57.4l4 3.4M45 57.4l2.6 2.2" strokeWidth="1.8" />
            <rect x="11" y="32" width="34" height="18" rx="5" fill="#16202e" />
            <rect className="mascot-light" x="11" y="23" width="7" height="5" rx="1.6" fill="#ff8a6b" />
          </> : <>
            {treads}
            <path d="M44 40L58 14" strokeWidth="8.4" fill="none" /><path d="M44 40L58 14" stroke="#ff8a3d" strokeWidth="5.6" fill="none" />
            <path d="M49 33l7.4 -14" stroke="#c9d1e4" strokeWidth="1.6" />
            <g className="mascot-hand" style={{transformOrigin: '58px 14px'}}>
              <path d="M58 14L66 34" strokeWidth="7.4" fill="none" /><path d="M58 14L66 34" stroke="#ff8a3d" strokeWidth="4.6" fill="none" />
              <path d="M60 32h12l-1.4 7.6q-0.6 3 -3.6 3h-4.4q-2.6 0 -2.6 -3Z" fill="#646e84" />
              <path d="M62.4 42.6v2.6M66 42.6v2.6M69.6 42.6v2.6" strokeWidth="1.8" />
              <circle cx="66" cy="34" r="2.2" fill="#9aa4bb" />
            </g>
            <circle cx="58" cy="14" r="3.2" fill="#646e84" />
            <rect x="6" y="26" width="42" height="37" rx="8" fill={CAB} />
            <path d="M48 44v11a8 8 0 0 1 -8 8h-26a8 8 0 0 1 -8 -8v-2h34a8 8 0 0 0 8 -8Z" fill={CAB_SHADE} stroke="none" />
            <rect x="6" y="26" width="42" height="37" rx="8" fill="none" />
            <rect x="11" y="31" width="32" height="19" rx="5" fill="#16202e" />
            <rect x="13" y="54" width="28" height="4" rx="2" fill="#3a4152" strokeWidth="1.6" />
            <path d="M17 54v4M21 54v4M25 54v4M29 54v4M33 54v4M37 54v4" stroke="#9aa4bb" strokeWidth="1" />
            <rect x="12" y="17" width="5" height="10" rx="1.6" fill="#646e84" />
            <circle className="mascot-light" cx="14.6" cy="13" r="2.2" fill="#c9d1e4" strokeWidth="1.4" />
          </>}
        </g>
        {gloss(crane ? 'M14 34.6Q14.6 33 16.6 33' : 'M14 33.6Q14.6 32 16.6 32', 1.6, 0.6)}
        <Face f={crane
          ? {lx: 21, rx: 35, ey: 39.6, my: 45.2, eye: EYE, line: EYE, mouthIn: '#0d1622', top: [14, 14], side: [52, 34]}
          : {lx: 21, rx: 33, ey: 39.2, my: 45, eye: EYE, line: EYE, mouthIn: '#0d1622', top: [36, 14], side: [50, 30]}} mood={mood} />
      </g>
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
  /** the character was clicked: open (or close) the chat beside it */
  onOpen(): void
  /** the chat beside it is open: the character then talks in it, so its own little bubble stays hidden */
  open?: boolean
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
    <div className={'mascot' + (mood !== 'idle' ? ' busy' : '') + (p.open ? ' open' : '')} data-testid="assistant-mascot" data-mood={mood}>
      <span className="mascot-bubble" aria-hidden={mood === 'idle'} role={mood === 'idle' ? undefined : 'status'}>
        {say[mood]}
      </span>
      <button className="mascot-bot" aria-label={p.open ? t('Close the AI assistant') : t('Open the AI assistant')} title={p.open ? t('Close the AI assistant') : t('Open the AI assistant')}
        aria-expanded={!!p.open} onClick={p.onOpen}>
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
