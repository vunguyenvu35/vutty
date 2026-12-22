import {useEffect, useRef, useState} from 'react'
import type {ReactNode} from 'react'

export interface CtxMenuAction {
  key: string
  label: string
  /** Rendered at a fixed size before the label, so every item's text lines up. */
  icon?: ReactNode
  danger?: boolean
  /** Draws a thin rule above this item, to set it apart from the ones before it (e.g. before Delete). */
  separator?: boolean
  onSelect(): void
}

const ITEM_HEIGHT = 32

/** A right-click-style menu: fixed to the viewport and clamped inside it, closes on an outside click, Escape, scroll or resize. */
export function CtxMenu({x, y, actions, ariaLabel, onClose}: {x: number; y: number; actions: CtxMenuAction[]; ariaLabel: string; onClose(): void}) {
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  useEffect(() => {
    const off = () => onClose()
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('mousedown', off)
    window.addEventListener('resize', off)
    window.addEventListener('scroll', off, true)
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('mousedown', off); window.removeEventListener('resize', off); window.removeEventListener('scroll', off, true); window.removeEventListener('keydown', esc) }
  }, [onClose])
  useEffect(() => { itemRefs.current[0]?.focus() }, [])
  const move = (from: number, dir: 1 | -1) => {
    const n = actions.length
    const next = (from + dir + n) % n
    itemRefs.current[next]?.focus()
  }
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(i, 1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(i, -1) }
    else if (e.key === 'Home') { e.preventDefault(); itemRefs.current[0]?.focus() }
    else if (e.key === 'End') { e.preventDefault(); itemRefs.current[actions.length - 1]?.focus() }
  }
  const left = Math.max(4, Math.min(x, window.innerWidth - 220))
  const top = Math.max(4, Math.min(y, window.innerHeight - actions.length * ITEM_HEIGHT - 28))
  return (
    <div className="ctx-menu" role="menu" aria-label={ariaLabel} style={{left, top}}
      onMouseDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}>
      {actions.map((a, i) => (
        <div key={a.key}>
          {a.separator && <div className="ctx-menu-sep" role="separator" />}
          <button ref={el => { itemRefs.current[i] = el }} role="menuitem" className={a.danger ? 'danger-item' : undefined}
            onClick={() => { onClose(); a.onSelect() }} onKeyDown={e => onKeyDown(e, i)}>
            {a.icon && <span className="ctx-menu-icon">{a.icon}</span>}
            <span className="ctx-menu-label">{a.label}</span>
          </button>
        </div>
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
