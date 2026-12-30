import {act, render, screen} from '@testing-library/react'
import {AssistantMascot, CHARACTERS, characterOf, MascotFigure} from './Mascot'
import {getMood, setMood} from './mood'

afterEach(() => { act(() => setMood('idle')); vi.useRealTimers() })

describe('AssistantMascot', () => {
  it('its face and bubble follow what the assistant is doing', () => {
    const {getByTestId} = render(<AssistantMascot onOpen={vi.fn()} />)
    const m = getByTestId('assistant-mascot')
    expect(m.dataset.mood).toBe('idle')
    expect(screen.queryByRole('status')).toBeNull()
    for (const [mood, text] of [['thinking', 'Thinking…'], ['talking', 'Answering…'], ['asking', 'Waiting for your OK'], ['error', 'Something went wrong']] as const) {
      act(() => setMood(mood))
      expect(m.dataset.mood).toBe(mood)
      expect(m.querySelector('svg [data-mood]')!.getAttribute('data-mood')).toBe(mood)
      expect(screen.getByRole('status')).toHaveTextContent(text)
    }
  })

  it('goes back to idle by itself after it answered or failed', () => {
    vi.useFakeTimers()
    act(() => setMood('happy'))
    act(() => { vi.advanceTimersByTime(2600) })
    expect(getMood()).toBe('idle')
    act(() => setMood('error'))
    act(() => setMood('thinking')) // a new question: no timer may send it back to idle
    act(() => { vi.advanceTimersByTime(5000) })
    expect(getMood()).toBe('thinking')
  })

  it('draws every character, and an unknown one as the robot', () => {
    for (const c of CHARACTERS) {
      const {container, unmount} = render(<MascotFigure character={c} mood="talking" />)
      expect(container.querySelector(`svg[data-character=${c}] :is(.mascot-talk, .mascot-talk-bars)`)).not.toBeNull()
      unmount()
    }
    expect(characterOf('dragon')).toBe('robot')
    expect(characterOf('cat')).toBe('shiba')
    expect(characterOf('owl')).toBe('robot')
    expect(characterOf('panda')).toBe('robot')
    render(<AssistantMascot character="mecha" onOpen={vi.fn()} />)
    expect(document.querySelector('svg[data-character=mecha]')).not.toBeNull()
  })
})
