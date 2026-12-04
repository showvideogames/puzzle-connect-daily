import {useEffect, useId, useRef, useState, type FormEvent} from 'react'
import {
  DEFAULT_MEGA_GUEST, MEGA_INSECTS, MEGA_NAME_LIMIT, validateMegaGuest,
  type MegaGuestIdentity, type MegaInsectId, type MegaRoomIdentity,
} from './megaIdentityModel'
import { MegaAvatar } from './MegaAvatar'
import './MegaIdentity.css'

type MegaIdentityProps = {
  identity?: MegaRoomIdentity
  occupiedAvatars?: ReadonlySet<MegaInsectId>
  onSaveGuest: (next: MegaGuestIdentity) => void | Promise<void>
}

export function MegaIdentity({identity, occupiedAvatars, onSaveGuest}: MegaIdentityProps) {
  const current: MegaRoomIdentity = identity ?? {kind: 'guest', ...DEFAULT_MEGA_GUEST}
  const id = useId()
  const [editing, setEditing] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [draftAvatar, setDraftAvatar] = useState<MegaInsectId>(DEFAULT_MEGA_GUEST.avatar)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const editButton = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const pending = useRef(false)
  const restoreFocus = useRef(false)

  useEffect(() => {
    if (editing && !saving && document.activeElement === editButton.current) nameInput.current?.focus()
    else if (restoreFocus.current && !saving) {
      restoreFocus.current = false
      editButton.current?.focus()
    }
  }, [editing, saving])

  function start() {
    if (current.kind !== 'guest') return
    setDraftName(current.name)
    setDraftAvatar(current.avatar)
    setError('')
    setEditing(true)
  }

  function close() {
    restoreFocus.current = true
    setEditing(false)
    setError('')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current || current.kind !== 'guest') return
    const value = validateMegaGuest(draftName, draftAvatar)
    if (!value) {
      setError(`Enter a name from 1 to ${MEGA_NAME_LIMIT} characters.`)
      nameInput.current?.focus()
      return
    }
    pending.current = true
    setSaving(true)
    setError('')
    try {
      await onSaveGuest(value)
      close()
    } catch (e) {
      setError(e instanceof Error && e.message === 'avatar-taken'
        ? 'That avatar is in use. Pick another.' : 'Couldn’t save. Try again.')
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  return (
    <section className="mega-identity" aria-label="Your room identity">
      <div className="mega-identity__row">
        <MegaAvatar identity={current} />
        <strong className="mega-identity__name" dir="auto">{current.name || 'Guest'}</strong>
        {current.kind === 'guest' && <button type="button" ref={editButton}
          aria-expanded={editing} aria-controls={editing ? id : undefined}
          onClick={() => editing ? close() : start()} disabled={saving}>Change Appearance</button>}
      </div>
      {current.kind === 'guest' && editing &&
        <form id={id} onSubmit={save} onKeyDown={(event) => {
          if (event.key === 'Escape' && !pending.current) { event.stopPropagation(); close() }
        }}>
          <label htmlFor={id + '-name'}>Name</label>
          <input id={id + '-name'} ref={nameInput} autoComplete="off" dir="auto"
            value={draftName} maxLength={MEGA_NAME_LIMIT * 2} required disabled={saving}
            aria-describedby={error ? id + '-error' : undefined}
            onChange={(event) => { setDraftName(event.target.value); setError('') }} />
          <fieldset disabled={saving}>
            <legend>Avatar</legend>
            <div className="mega-identity__options">
              {MEGA_INSECTS.map(([value, label]) =>
                <label key={value} title={occupiedAvatars?.has(value) ? label + " (in use)" : label}>
                  <input type="radio" name={id + '-avatar'} value={value}
                    checked={value === draftAvatar} disabled={occupiedAvatars?.has(value)} onChange={() => setDraftAvatar(value)} />
                  <MegaAvatar identity={{kind: 'guest', name: label, avatar: value}} /><span className="mega-identity__sr">{label}{occupiedAvatars?.has(value) ? " (in use)" : ""}</span>
                </label>
              )}
            </div>
          </fieldset>
          {error && <p id={id + '-error'} role="alert">{error}</p>}
          <div className="mega-identity__actions">
            <button type="button" onClick={close} disabled={saving}>Cancel</button>
            <button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>}
    </section>
  )
}

