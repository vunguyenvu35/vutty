import {useState} from 'react'
import {SidePanel, Section} from '../ui/Modal'
import {useBackend} from '../backend'
import {errMsg} from '../util'
import type {Snippet} from '../types'
import {useT} from '../i18n'
import {DraftNotice, useDraft, useKeepDraft, useRemount} from '../ui/formDraft'

type Props = {snippet?: Snippet; onClose(): void; onSaved(s: Snippet): void}
type SnippetDraft = {label: string; description: string; script: string}

export function SnippetForm(props: Props) {
  const [gen, restart] = useRemount()
  return <SnippetFormInner key={gen} {...props} onDiscardDraft={restart} />
}

function SnippetFormInner({snippet, onClose, onSaved, onDiscardDraft}: Props & {onDiscardDraft(): void}) {
  const be = useBackend()
  const t = useT()
  const draft = useDraft<SnippetDraft>(snippet ? 'snippet:edit:' + snippet.id : 'snippet:new')
  const d = draft.saved
  const [label, setLabel] = useState(d?.label ?? snippet?.label ?? '')
  const [description, setDescription] = useState(d?.description ?? snippet?.description ?? '')
  const [script, setScript] = useState(d?.script ?? snippet?.script ?? '')
  const dirty = useKeepDraft<SnippetDraft>(draft, {label, description, script})
  const [err, setErr] = useState('')

  const save = async () => {
    setErr('')
    if (!label.trim()) return setErr(t('Label is required'))
    if (!script.trim()) return setErr(t('Script is required'))
    try {
      const s = await be.snippets.save({...(snippet ?? {}), label: label.trim(), description: description.trim(), script})
      draft.finish()
      onSaved(s)
    } catch (e) {
      setErr(errMsg(e))
    }
  }

  return (
    <SidePanel dirty={dirty} title={snippet ? t('Edit snippet') : t('New snippet')} onClose={onClose}
      footer={<><button onClick={onClose}>{t('Cancel')}</button><button className="primary" onClick={save}>{t('Save')}</button></>}>
      {d && <DraftNotice at={draft.at} onDiscard={() => { draft.finish(); onDiscardDraft() }} />}
      <Section title={t('General')}>
        <input aria-label={t('Snippet label')} value={label} onChange={e => setLabel(e.target.value)} placeholder={t('Label (for example: Docker full clean)')} autoFocus />
        <input aria-label={t('Snippet description')} value={description} onChange={e => setDescription(e.target.value)} placeholder={t('Description (optional)')} />
      </Section>
      <Section title={t('Script')}>
        <textarea aria-label={t('Script')} className="script-area" rows={10} spellCheck={false} value={script}
          onChange={e => setScript(e.target.value)} placeholder={'docker stop $(docker ps -aq) 2>/dev/null\ndocker system prune -af'} />
        <div className="muted">{t('Each line is typed into the terminal. Run presses Enter after the last line; Paste leaves it on the prompt.')}</div>
      </Section>
      {err && <div className="error" role="alert">{err}</div>}
    </SidePanel>
  )
}
