import {useT} from '../i18n'
import {IconClose} from '../ui/Icons'

interface Props {
  /** the robot was clicked: open the assistant */
  onOpen(): void
  /** the small × of the robot: stop showing it (Settings → Terminal brings it back) */
  onHide?(): void
}

/**
 * The assistant's robot: it floats in the bottom-right corner of a terminal, blinks now and then, waves when the pointer
 * comes near, and opens the AI assistant when clicked. It is see-through until hovered, so the text under it stays readable.
 */
export function AssistantMascot(p: Props) {
  const t = useT()
  return (
    <div className="mascot" data-testid="assistant-mascot">
      <span className="mascot-bubble" aria-hidden="true">{t('Ask the AI assistant')}</span>
      <button className="mascot-bot" aria-label={t('Open the AI assistant')} title={t('Open the AI assistant')} onClick={p.onOpen}>
        <svg viewBox="0 0 64 76" width="56" height="66" aria-hidden="true">
          <defs>
            <linearGradient id="mascot-head" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#f6f8ff" />
              <stop offset="1" stopColor="#c8d4f2" />
            </linearGradient>
            <radialGradient id="mascot-glow">
              <stop offset="0" stopColor="#7ef0ff" />
              <stop offset="1" stopColor="#3a82f7" />
            </radialGradient>
          </defs>
          <ellipse className="mascot-shadow" cx="32" cy="72" rx="15" ry="3" />
          <g className="mascot-body">
            <line x1="32" y1="12" x2="32" y2="5" stroke="#c8d4f2" strokeWidth="2.5" strokeLinecap="round" />
            <circle className="mascot-light" cx="32" cy="5" r="3.6" fill="url(#mascot-glow)" />
            <rect x="5" y="23" width="6" height="13" rx="3" fill="var(--accent)" />
            <rect x="53" y="23" width="6" height="13" rx="3" fill="var(--accent)" />
            <rect x="9" y="11" width="46" height="36" rx="15" fill="url(#mascot-head)" />
            <rect x="15" y="18" width="34" height="20" rx="10" fill="#1b2033" />
            <g className="mascot-eyes">
              <ellipse cx="25.5" cy="27" rx="3.3" ry="4.2" fill="#7ef0ff" />
              <ellipse cx="38.5" cy="27" rx="3.3" ry="4.2" fill="#7ef0ff" />
            </g>
            <path d="M28 33 Q32 36 36 33" stroke="#7ef0ff" strokeWidth="1.8" fill="none" strokeLinecap="round" />
            <circle cx="14" cy="38" r="2.4" fill="#ff8fb1" opacity=".55" />
            <circle cx="50" cy="38" r="2.4" fill="#ff8fb1" opacity=".55" />
            <rect x="21" y="49" width="22" height="16" rx="8" fill="url(#mascot-head)" />
            <circle className="mascot-light" cx="32" cy="57" r="2.6" fill="url(#mascot-glow)" />
            <circle cx="17" cy="56" r="3.6" fill="#c8d4f2" />
            <g className="mascot-hand"><circle cx="47" cy="56" r="3.6" fill="#c8d4f2" /></g>
          </g>
        </svg>
      </button>
      {p.onHide && (
        <button className="mascot-hide" aria-label={t('Hide the assistant character')} title={t('Hide the assistant character')} onClick={p.onHide}>
          <IconClose size={10} />
        </button>
      )}
    </div>
  )
}
