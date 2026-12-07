import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { shortDate } from '../components/JobsTable'
import { Alert, Skeletons, StatePanel } from '../components/ui'
import type { CheckReason, SosAlert, SosParty } from '../contract'
import { api } from '../lib/api'
import { errorText } from '../lib/errors'
import { useLang, useT } from '../lib/i18n'
import { useLoad, useRole } from '../lib/session'
import { CHECK_REASONS as REASONS, initials, STATUS, TRADES } from '../lib/trades'

const when = (iso: string) => `${shortDate(iso)}, ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`

/** The admin's only screen. Each section is a panel with its own heading, one under the other. */
export function AdminHome() {
  const me = useRole('admin')
  if (!me) return null
  return (
    <div className="dash admin-home">
      <SafetyAlerts />
      <IdentityChecks />
    </div>
  )
}

const maps = (l: { lat: number; lng: number }) => `https://maps.google.com/?q=${l.lat},${l.lng}`

/** SOS alerts from workers and customers during booked jobs: open ones newest first (refreshed every 5 s), then the last 20 handled. */
function SafetyAlerts() {
  const t = useT()
  const list = useLoad(() => api.sosAlerts(), [], 5000)
  const [done, setDone] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const s = list.state
  const open = s.status === 'ready' ? s.data.open.length : null
  return (
    <section className="panel safety" aria-labelledby="safety-title">
      <header className="panel-head">
        {/* The open count is part of the heading, so it is read with it. */}
        <h2 id="safety-title" ref={heading} tabIndex={-1}>{t('Safety alerts', 'حفاظتی الرٹ')}{open !== null && <span className={`digits ${open ? 'sos-count' : 'muted'}`}>{open}</span>}</h2>
      </header>
      {done && <Alert tone="success" title={done} />}
      {s.status === 'loading' ? <Skeletons count={1} />
        : s.status === 'error' ? (
          <>
            <StatePanel kind="error" title={t('Couldn’t load the alerts', 'الرٹ نہیں مل سکے')} text={errorText(s.error, t)} />
            <button className="button outline" type="button" onClick={list.reload}><Icon name="RefreshCw" />{t('Try again', 'دوبارہ کوشش')}</button>
          </>
        ) : (
          <>
            {s.data.open.length === 0
              ? <p className="muted">{t('No open alerts. An SOS from a job appears here at once.', 'کوئی کھلا الرٹ نہیں۔ کسی کام سے ایس او ایس فوراً یہاں نظر آئے گا۔')}</p>
              : <ul className="sos-list">{s.data.open.map((a) => <li key={a.id}><SosCard a={a} onHandled={(m) => { setDone(m); list.reload(); heading.current?.focus() }} /></li>)}</ul>}
            {s.data.handled.length > 0 && (
              <details className="sos-handled">
                <summary>{t(`Handled (last ${s.data.handled.length})`, `دیکھے جا چکے (آخری ${s.data.handled.length})`)}</summary>
                <ul className="sos-list">{s.data.handled.map((a) => <li key={a.id}><SosCard a={a} /></li>)}</ul>
              </details>
            )}
          </>
        )}
    </section>
  )
}

function PartyLine({ label, p }: { label: string; p: SosParty }) {
  const t = useT()
  return (
    <p className="sos-party">
      <span className="caption muted">{label}</span>
      <span><strong dir="auto">{p.name || t('No name', 'نام نہیں')}</strong> · {p.role === 'worker' ? t('Worker', 'کاریگر') : t('Customer', 'گاہک')} · {p.phone
        ? <a href={`tel:${p.phone}`} className="digits" dir="ltr">{p.phone}</a>
        : <span className="muted">{t('No phone', 'فون نہیں')}</span>}</span>
    </p>
  )
}

/** One alert. Open alerts carry "Mark handled" with an optional note; handled ones say who handled them and when. */
function SosCard({ a, onHandled }: { a: SosAlert; onHandled?: (message: string) => void }) {
  const t = useT()
  const [note, setNote] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'error'>('idle')
  const [why, setWhy] = useState<unknown>(null)
  const tr = TRADES[a.job.trade]
  const st = STATUS[a.job.status]
  const who = a.raised_by.name || t('Someone', 'کوئی')
  async function handle() {
    setState('sending')
    try {
      await api.handleSos(a.id, note.trim())
      onHandled?.(t(`Alert from ${who}: marked handled`, `${who} کا الرٹ: دیکھ لیا گیا`))
    } catch (e) {
      setWhy(e)
      setState('error')
    }
  }
  return (
    <article className={`sos-card ${a.handled_at ? 'handled' : ''}`} aria-labelledby={`sos-${a.id}`}>
      <h3 id={`sos-${a.id}`}><Icon name="Siren" /><span>{t(`SOS from ${who}`, `${who} کی طرف سے ایس او ایس`)}</span></h3>
      <time className="caption muted digits" dateTime={a.raised_at}>{when(a.raised_at)}</time>
      <PartyLine label={t('Raised by', 'بھیجنے والا')} p={a.raised_by} />
      <PartyLine label={t('Other person on the job', 'کام پر دوسرا شخص')} p={a.other} />
      <p className="sos-party">
        <span className="caption muted">{t('Job', 'کام')}</span>
        <span>{t(tr.en, tr.ur)} · {t(st.en, st.ur)} · <span className="digits">{t(`Job #${a.job.id}`, `کام نمبر ${a.job.id}`)}</span></span>
      </p>
      <p className="sos-party">
        <span className="caption muted">{t('Location', 'جگہ')}</span>
        <span><a href={maps(a.location)} target="_blank" rel="noopener">{t('Open in Google Maps', 'گوگل میپس میں کھولیں')}</a> · {a.location.source === 'position'
          ? t('the person’s position', 'اس شخص کی اپنی جگہ')
          : t('the job address (no position was sent)', 'کام کی جگہ (اپنی جگہ نہیں بھیجی گئی)')}</span>
      </p>
      <p className="sos-party">
        <span className="caption muted">{t('Their emergency contact', 'ان کا ہنگامی رابطہ')}</span>
        {a.emergency_contact
          ? <span><strong dir="auto">{a.emergency_contact.name}</strong> · <a href={`tel:${a.emergency_contact.phone}`} className="digits" dir="ltr">{a.emergency_contact.phone}</a></span>
          : <span className="muted">{t('None saved', 'محفوظ نہیں')}</span>}
      </p>
      {a.handled_at ? (
        <p className="caption muted">
          {t('Handled by', 'دیکھنے والا')} <strong dir="auto">{a.handled_by?.name || t('an admin', 'ایڈمن')}</strong>, <span className="digits">{when(a.handled_at)}</span>
          {a.note && <><br /><span dir="auto">{a.note}</span></>}
        </p>
      ) : (
        <div className="stack-sm">
          {state === 'error' && <Alert tone="error" title={t('Not saved', 'محفوظ نہیں ہوا')} text={errorText(why, t)} />}
          <label className="field" htmlFor={`sos-note-${a.id}`}>{t('Note (optional)', 'نوٹ (اختیاری)')}
            <input id={`sos-note-${a.id}`} dir="auto" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button className="button full" type="button" disabled={state === 'sending'} onClick={handle}>
            <Icon name={state === 'sending' ? 'LoaderCircle' : 'Check'} />{t('Mark handled', 'دیکھ لیا')}
          </button>
        </div>
      )}
    </article>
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
