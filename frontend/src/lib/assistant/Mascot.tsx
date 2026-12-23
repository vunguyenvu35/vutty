import {useId} from 'react'
import {useT} from '../i18n'
import {IconClose} from '../ui/Icons'
import {useMood, type Mood} from './mood'

/** The characters the assistant can take (Settings → Terminal). The ids are saved, so they never change. */
export const CHARACTERS = ['robot', 'cat', 'ghost', 'slime', 'owl'] as const
export type Character = typeof CHARACTERS[number]

export const characterOf = (id: string): Character => ((CHARACTERS as readonly string[]).includes(id) ? id as Character : 'robot')

/** Where a character's face sits in the 64×76 drawing, and how it is coloured. */
interface FaceSpot { lx: number; rx: number; ey: number; my: number; eye: string; mouth: string }

/** The eyes and mouth: the same for every character, so each mood reads the same way whatever the body. */
function Face({f, mood}: {f: FaceSpot; mood: Mood}) {
  const cx = (f.lx + f.rx) / 2
  const eyes = (draw: (x: number) => JSX.Element) => <g className="mascot-eyes" data-eyes={mood}>{draw(f.lx)}{draw(f.rx)}</g>
  let eyePair: JSX.Element
  switch (mood) {
    case 'happy':
      eyePair = eyes(x => <path key={x} d={`M${x - 3.6} ${f.ey + 1.2} Q${x} ${f.ey - 3.6} ${x + 3.6} ${f.ey + 1.2}`} stroke={f.eye} strokeWidth="2.2" fill="none" strokeLinecap="round" />)
      break
    case 'error':
      eyePair = eyes(x => <path key={x} d={`M${x - 2.8} ${f.ey - 2.8} L${x + 2.8} ${f.ey + 2.8} M${x + 2.8} ${f.ey - 2.8} L${x - 2.8} ${f.ey + 2.8}`} stroke={f.eye} strokeWidth="2.2" strokeLinecap="round" />)
      break
    case 'asking':
      eyePair = eyes(x => <g key={x}><circle cx={x} cy={f.ey} r="4.6" fill={f.eye} /><circle cx={x + 1.4} cy={f.ey - 1.5} r="1.4" fill="#fff" /></g>)
      break
    case 'thinking':
      // looking up and aside, as if working something out
      eyePair = <g className="mascot-eyes mascot-ponder" data-eyes={mood}>
        {[f.lx, f.rx].map(x => <ellipse key={x} cx={x - 1.3} cy={f.ey - 1.6} rx="3" ry="3.6" fill={f.eye} />)}
      </g>
      break
    default:
      eyePair = eyes(x => <ellipse key={x} cx={x} cy={f.ey} rx="3.3" ry="4.2" fill={f.eye} />)
  }
  let mouth: JSX.Element
  switch (mood) {
    case 'talking':
      mouth = <ellipse className="mascot-talk" cx={cx} cy={f.my + 1} rx="3.2" ry="2.4" fill={f.mouth} />
      break
    case 'thinking':
      mouth = <path d={`M${cx - 3} ${f.my + 1.2} q1.5 -1.4 3 0 t3 0`} stroke={f.mouth} strokeWidth="1.8" fill="none" strokeLinecap="round" />
      break
    case 'asking':
      mouth = <circle cx={cx} cy={f.my + 1} r="1.9" fill={f.mouth} />
      break
    case 'happy':
      mouth = <path d={`M${cx - 5} ${f.my} Q${cx} ${f.my + 7} ${cx + 5} ${f.my} Z`} fill={f.mouth} />
      break
    case 'error':
      mouth = <path d={`M${cx - 4} ${f.my + 2.5} Q${cx} ${f.my - 1} ${cx + 4} ${f.my + 2.5}`} stroke={f.mouth} strokeWidth="1.8" fill="none" strokeLinecap="round" />
      break
    default:
      mouth = <path d={`M${cx - 4} ${f.my} Q${cx} ${f.my + 3} ${cx + 4} ${f.my}`} stroke={f.mouth} strokeWidth="1.8" fill="none" strokeLinecap="round" />
  }
  return <g data-mood={mood}>{eyePair}{mouth}</g>
}

/** One character, drawn in a 64×76 box. Original drawings: no character from elsewhere is copied. */
export function MascotFigure({character, mood = 'idle', size = 56}: {character: Character; mood?: Mood; size?: number}) {
  const uid = useId().replace(/:/g, '')
  const g = (n: string) => `mascot-${n}-${uid}`
  const blush = (y: number, l = 14, r = 50) => <><circle cx={l} cy={y} r="2.4" fill="#ff8fb1" opacity=".55" /><circle cx={r} cy={y} r="2.4" fill="#ff8fb1" opacity=".55" /></>
  let body: JSX.Element
  switch (character) {
    case 'cat':
      body = <>
        <path className="mascot-tail" d="M47 62 Q60 60 56 46" stroke="#f0a04b" strokeWidth="4.5" fill="none" strokeLinecap="round" />
        <path d="M12 26 L14 8 L26 18 Z" fill="#f0a04b" /><path d="M52 26 L50 8 L38 18 Z" fill="#f0a04b" />
        <path d="M15.5 22 L16 13 L22 18 Z" fill="#ffc9d6" /><path d="M48.5 22 L48 13 L42 18 Z" fill="#ffc9d6" />
        <ellipse cx="32" cy="32" rx="22" ry="18" fill={`url(#${g('fur')})`} />
        <path d="M24 16 q2 5 0 8 M32 14 v8 M40 16 q-2 5 0 8" stroke="#d9822f" strokeWidth="1.6" fill="none" strokeLinecap="round" opacity=".7" />
        <ellipse cx="32" cy="58" rx="13" ry="10" fill={`url(#${g('fur')})`} />
        <ellipse cx="32" cy="60" rx="7" ry="6" fill="#fff3e2" />
        <path d="M10 33 h-7 M10 36 l-6 2 M54 33 h7 M54 36 l6 2" stroke="#8a5a2b" strokeWidth="1" strokeLinecap="round" opacity=".6" />
        <path d="M30.6 35.6 h2.8 l-1.4 1.6 Z" fill="#e2708a" />
        {blush(39, 15, 49)}
        <Face f={{lx: 24.5, rx: 39.5, ey: 30, my: 38.5, eye: '#2b2140', mouth: '#2b2140'}} mood={mood} />
        <defs><linearGradient id={g('fur')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffc27a" /><stop offset="1" stopColor="#f0a04b" /></linearGradient></defs>
      </>
      break
    case 'ghost':
      body = <>
        <path d="M12 34 Q12 10 32 10 Q52 10 52 34 V62 q-3.3 5 -6.7 0 t-6.6 0 t-6.7 0 t-6.6 0 t-6.7 0 t-6.7 0 Z" fill={`url(#${g('sheet')})`} />
        <path d="M14 44 q-7 2 -8 -4 M50 44 q7 2 8 -4" stroke="#e9ecff" strokeWidth="4" fill="none" strokeLinecap="round" />
        {blush(37, 18, 46)}
        <Face f={{lx: 25, rx: 39, ey: 28, my: 36, eye: '#2b2f4a', mouth: '#2b2f4a'}} mood={mood} />
        <defs><linearGradient id={g('sheet')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffffff" /><stop offset="1" stopColor="#cfd6f7" /></linearGradient></defs>
      </>
      break
    case 'slime':
      body = <>
        <path d="M32 12 C40 22 54 34 54 50 C54 62 44 68 32 68 C20 68 10 62 10 50 C10 34 24 22 32 12 Z" fill={`url(#${g('goo')})`} />
        <ellipse cx="22" cy="38" rx="3.5" ry="6" fill="#fff" opacity=".45" transform="rotate(25 22 38)" />
        <circle cx="26" cy="31" r="1.6" fill="#fff" opacity=".6" />
        {blush(54, 18, 46)}
        <Face f={{lx: 25, rx: 39, ey: 47, my: 54, eye: '#183a2a', mouth: '#183a2a'}} mood={mood} />
        <defs><linearGradient id={g('goo')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#9bf0b7" /><stop offset="1" stopColor="#35c27a" /></linearGradient></defs>
      </>
      break
    case 'owl':
      body = <>
        <path d="M14 22 L18 8 L26 16 Z" fill="#7a5a43" /><path d="M50 22 L46 8 L38 16 Z" fill="#7a5a43" />
        <ellipse cx="32" cy="42" rx="22" ry="26" fill={`url(#${g('feather')})`} />
        <ellipse cx="32" cy="54" rx="12" ry="12" fill="#f4e3c8" />
        <path d="M26 50 q2 2 4 0 M34 50 q2 2 4 0 M28 56 q2 2 4 0 M32 56 q2 2 4 0" stroke="#c9a77f" strokeWidth="1.2" fill="none" />
        <path d="M10 40 q-2 14 8 22 M54 40 q2 14 -8 22" stroke="#5e4332" strokeWidth="4" fill="none" strokeLinecap="round" />
        <circle cx="24" cy="30" r="8.5" fill="#fff6e6" /><circle cx="40" cy="30" r="8.5" fill="#fff6e6" />
        <path d="M30 37 L34 37 L32 41 Z" fill="#f0a04b" />
        <Face f={{lx: 24, rx: 40, ey: 30, my: 42, eye: '#2b2140', mouth: '#7a3d1d'}} mood={mood} />
        <path d="M24 70 v3 M28 70 v3 M36 70 v3 M40 70 v3" stroke="#f0a04b" strokeWidth="2" strokeLinecap="round" />
        <defs><linearGradient id={g('feather')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#a47a5a" /><stop offset="1" stopColor="#7a5a43" /></linearGradient></defs>
      </>
      break
    default: // robot
      body = <>
        <line x1="32" y1="12" x2="32" y2="5" stroke="#c8d4f2" strokeWidth="2.5" strokeLinecap="round" />
        <circle className="mascot-light" cx="32" cy="5" r="3.6" fill={`url(#${g('glow')})`} />
        <rect x="5" y="23" width="6" height="13" rx="3" fill="var(--accent)" />
        <rect x="53" y="23" width="6" height="13" rx="3" fill="var(--accent)" />
        <rect x="9" y="11" width="46" height="36" rx="15" fill={`url(#${g('head')})`} />
        <rect x="15" y="18" width="34" height="20" rx="10" fill="#1b2033" />
        <Face f={{lx: 25.5, rx: 38.5, ey: 27, my: 32.5, eye: '#7ef0ff', mouth: '#7ef0ff'}} mood={mood} />
        {blush(42)}
        <rect x="21" y="49" width="22" height="16" rx="8" fill={`url(#${g('head')})`} />
        <circle className="mascot-light" cx="32" cy="57" r="2.6" fill={`url(#${g('glow')})`} />
        <circle cx="17" cy="56" r="3.6" fill="#c8d4f2" />
        <g className="mascot-hand"><circle cx="47" cy="56" r="3.6" fill="#c8d4f2" /></g>
        <defs>
          <linearGradient id={g('head')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#f6f8ff" /><stop offset="1" stopColor="#c8d4f2" /></linearGradient>
          <radialGradient id={g('glow')}><stop offset="0" stopColor="#7ef0ff" /><stop offset="1" stopColor="#3a82f7" /></radialGradient>
        </defs>
      </>
  }
  return (
    <svg viewBox="0 0 64 76" width={size} height={size * 76 / 64} aria-hidden="true" data-character={character}>
      <ellipse className="mascot-shadow" cx="32" cy="73" rx="15" ry="2.6" />
      <g className="mascot-body">{body}</g>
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
