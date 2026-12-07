import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { shortDate } from '../components/JobsTable'
import { Alert, Skeletons, StatePanel } from '../components/ui'
import type { CheckReason } from '../contract'
import { api } from '../lib/api'
import { errorText } from '../lib/errors'
import { useLang, useT } from '../lib/i18n'
import { useLoad, useRole } from '../lib/session'
import { CHECK_REASONS as REASONS, initials, TRADES } from '../lib/trades'

const when = (iso: string) => `${shortDate(iso)}, ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`

/** The admin's only screen. Each section is a panel with its own heading, one under the other. */
export function AdminHome() {
  const me = useRole('admin')
  if (!me) return null
  return (
    <div className="dash admin-home">
      <IdentityChecks />
      {/* Safety alerts: the second section goes here, as its own <section className="panel"> with an h2. */}
    </div>
  )
}

/** Workers waiting for their CNIC to be checked, oldest first; opening one shows the card and the two decisions. */
function IdentityChecks() {
  const t = useT()
  const list = useLoad(() => api.pendingChecks(), [])
  const [open, setOpen] = useState<number | null>(null)
  const [done, setDone] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const back = (message = '') => {
    setDone(message)
    setOpen(null)
    if (message) list.reload()
  }
  // Back on the list (after a decision or "Back"), focus returns to its heading.
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (open === null) heading.current?.focus()
  }, [open])

  if (open !== null) return <CheckDetail id={open} onBack={back} />
  const s = list.state
  return (
    <section className="panel" aria-labelledby="checks-title">
      <header className="panel-head">
        <h2 id="checks-title" ref={heading} tabIndex={-1}>{t('Identity checks', 'شناخت کی جانچ')}</h2>
        {s.status === 'ready' && <span className="muted digits">{s.data.length}</span>}
      </header>
      {done && <Alert tone="success" title={done} />}
      {s.status === 'loading' ? <Skeletons count={2} />
        : s.status === 'error' ? (
          <>
            <StatePanel kind="error" title={t('Couldn’t load the list', 'فہرست نہیں مل سکی')} text={errorText(s.error, t)} />
            <button className="button outline" type="button" onClick={list.reload}><Icon name="RefreshCw" />{t('Try again', 'دوبارہ کوشش')}</button>
          </>
        ) : s.data.length === 0 ? (
          <p className="muted">{t('No one is waiting. New cards appear here, oldest first.', 'کوئی انتظار میں نہیں۔ نئے کارڈ یہاں آئیں گے، پرانے پہلے۔')}</p>
        ) : (
          <ul className="check-list">
            {s.data.map((c) => (
              <li key={c.worker_id}>
                <button type="button" className="check-row" onClick={() => setOpen(c.worker_id)}>
                  <span className="avatar">{initials(c.name || '?')}</span>
                  <span className="grow">
                    <strong dir="auto">{c.name}</strong>
                    <small className="muted">{[t(TRADES[c.trade].en, TRADES[c.trade].ur), c.area].filter(Boolean).join(' · ')}</small>
                    <time className="caption muted digits" dateTime={c.submitted_at}>{when(c.submitted_at)}</time>
                  </span>
                  <Icon name="ChevronRight" />
                </button>
              </li>
            ))}
          </ul>
        )}
      <button className="button ghost" type="button" onClick={list.reload}><Icon name="RefreshCw" />{t('Refresh', 'تازہ کریں')}</button>
    </section>
  )
}

/** One check: the full CNIC number, the card photo (opens full size), and Mark verified or Not accepted with a reason. */
function CheckDetail({ id, onBack }: { id: number; onBack: (message?: string) => void }) {
  const t = useT()
  const ur = useLang() === 'ur'
  const check = useLoad(() => api.getCheck(id), [id])
  const [photo, setPhoto] = useState<string | null>(null)
  const [photoFailed, setPhotoFailed] = useState(false)
  const [reason, setReason] = useState<CheckReason | null>(null)
  const [state, setState] = useState<'idle' | 'sending' | 'error'>('idle')
  const [why, setWhy] = useState<unknown>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  // The photo needs the sign-in token, so it is fetched and shown from a blob: URL, released on leaving.
  useEffect(() => {
    let live = true
    let url = ''
    api.checkPhoto(id).then((b) => {
      url = URL.createObjectURL(b)
      if (live) setPhoto(url)
      else URL.revokeObjectURL(url)
    }, () => live && setPhotoFailed(true))
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [id])
  const ready = check.state.status === 'ready'
  useEffect(() => { if (ready) heading.current?.focus() }, [ready])

  const s = check.state
  const backButton = (
    <button className="button ghost check-back" type="button" onClick={() => onBack()}>
      <Icon name={ur ? 'ArrowRight' : 'ArrowLeft'} />{t('Back to the list', 'فہرست پر واپس')}
    </button>
  )
  if (s.status === 'loading') return <section className="panel">{backButton}<Skeletons count={2} /></section>
  if (s.status === 'error') return (
    <section className="panel">
      {backButton}
      <StatePanel kind="error" title={t('Couldn’t open this check', 'یہ جانچ نہیں کھل سکی')} text={errorText(s.error, t)} />
    </section>
  )
  const c = s.data
  async function decide(decision: 'verified' | 'rejected') {
    setState('sending')
    try {
      await api.decideCheck(id, decision, decision === 'rejected' ? reason ?? undefined : undefined)
      onBack(decision === 'verified' ? t(`${c.name}: marked verified`, `${c.name}: تصدیق ہو گئی`) : t(`${c.name}: not accepted`, `${c.name}: قبول نہیں ہوا`))
    } catch (e) {
      setWhy(e)
      setState('error')
    }
  }

  return (
    <section className="panel check-detail" aria-labelledby="check-title">
      {backButton}
      <div>
        <h2 id="check-title" ref={heading} tabIndex={-1} dir="auto">{c.name}</h2>
        <p className="muted">{[t(TRADES[c.trade].en, TRADES[c.trade].ur), c.area].filter(Boolean).join(' · ')}</p>
        {c.submitted_at && <p className="caption muted">{t('Sent', 'بھیجا گیا')} <span className="digits">{when(c.submitted_at)}</span></p>}
      </div>
      <div className="cnic-full">
        <span className="caption muted">{t('CNIC number', 'شناختی کارڈ نمبر')}</span>
        <strong className="digits" dir="ltr" lang="en">{c.cnic ?? t('Cannot be read', 'پڑھا نہیں جا سکتا')}</strong>
      </div>
      {photo ? (
        <a className="card-photo" href={photo} target="_blank" rel="noopener">
          <img src={photo} alt={t(`Front of ${c.name}’s CNIC card`, `${c.name} کے شناختی کارڈ کا سامنے کا حصہ`)} />
          <span className="caption">{t('Open full size', 'پوری تصویر کھولیں')}</span>
        </a>
      ) : photoFailed || !c.has_photo ? (
        <p className="muted">{t('No photo to show.', 'کوئی تصویر نہیں۔')}</p>
      ) : <div className="skeleton card-photo-wait" aria-hidden="true" />}

      {c.status !== 'pending' ? (
        <Alert title={c.status === 'verified' ? t('Already verified', 'پہلے ہی تصدیق ہو چکی') : t('Already not accepted', 'پہلے ہی قبول نہیں ہوا')} />
      ) : (
        <>
          {state === 'error' && <Alert tone="error" title={t('Not saved', 'محفوظ نہیں ہوا')} text={errorText(why, t)} />}
          <button className="button full" type="button" disabled={state === 'sending'} onClick={() => decide('verified')}>
            <Icon name={state === 'sending' ? 'LoaderCircle' : 'ShieldCheck'} />{t('Mark verified', 'تصدیق کریں')}
          </button>
          <fieldset className="reason-pick">
            <legend>{t('Or not accepted, because:', 'یا قبول نہیں، کیونکہ:')}</legend>
            {(Object.keys(REASONS) as CheckReason[]).map((r) => (
              <label key={r} className={`reason ${reason === r ? 'selected' : ''}`}>
                <input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} />
                <span>{t(...REASONS[r])}</span>
              </label>
            ))}
          </fieldset>
          <button className="button destructive-outline full" type="button" disabled={state === 'sending' || !reason} onClick={() => decide('rejected')}>
            <Icon name="X" />{t('Not accepted', 'قبول نہیں')}
          </button>
        </>
      )}
    </section>
  )
}
