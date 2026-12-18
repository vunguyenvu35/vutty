import {useEffect, useState} from 'react'

export interface CtxMenuAction {
  key: string
  label: string
  danger?: boolean
  onSelect(): void
}

/** A right-click-style menu: fixed to the viewport and clamped inside it, closes on an outside click, Escape, scroll or resize. */
export function CtxMenu({x, y, actions, ariaLabel, onClose}: {x: number; y: number; actions: CtxMenuAction[]; ariaLabel: string; onClose(): void}) {
  useEffect(() => {
    const off = () => onClose()
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('mousedown', off)
    window.addEventListener('resize', off)
    window.addEventListener('scroll', off, true)
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('mousedown', off); window.removeEventListener('resize', off); window.removeEventListener('scroll', off, true); window.removeEventListener('keydown', esc) }
  }, [onClose])
  const left = Math.max(4, Math.min(x, window.innerWidth - 200))
  const top = Math.max(4, Math.min(y, window.innerHeight - actions.length * 34 - 12))
  return (
    <div className="ctx-menu" role="menu" aria-label={ariaLabel} style={{left, top}}
      onMouseDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}>
      {actions.map(a => (
        <button key={a.key} role="menuitem" className={a.danger ? 'danger-item' : undefined} onClick={() => { onClose(); a.onSelect() }}>{a.label}</button>
      ))}
    </div>
  )
}

/**
 * Which card's actions menu is open, and where: a right-click anywhere on the card, or its "more actions" button.
 * Only one is open at a time (opening a second one replaces the first).
 */
export function useCardMenu<Id extends string>() {
  const [open, setOpen] = useState<{id: Id; x: number; y: number} | null>(null)
  return {
    openId: open?.id ?? null,
    x: open?.x ?? 0,
    y: open?.y ?? 0,
    onContextMenu: (id: Id) => (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); setOpen({id, x: e.clientX, y: e.clientY}) },
    onMore: (id: Id) => (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation()
      const r = e.currentTarget.getBoundingClientRect()
      setOpen({id, x: r.left, y: r.bottom + 4})
    },
    close: () => setOpen(null),
  }
}
