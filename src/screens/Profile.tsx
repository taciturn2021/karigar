import { useEffect, useState, type FormEvent } from 'react'
import { Icon } from '../components/Icon'
import { Task } from '../components/Task'
import { Alert, AudioMessage, Badge, RatingBars, ReviewItem, Skeletons, StatePanel, StatTiles, TeamBadge, TeamStepper, TradeGrid, VerifiedBadge } from '../components/ui'
import type { Trade } from '../contract'
import { api, isWorkerBusy } from '../lib/api'
import { play, toast } from '../lib/audio'
import { problemDraft } from '../lib/draft'
import { useT } from '../lib/i18n'
import { Link, navigate } from '../lib/router'
import { errorText } from '../lib/errors'
import { rememberContact } from '../lib/sos'
import { setMe, useLoad, useMe, useRole } from '../lib/session'
import { CHECK_REASONS, initials, km, rupees, TAGS, TAGS_UR, TRADES } from '../lib/trades'

export function WorkerProfile({ id }: { id: number }) {
  const me = useRole('customer')
  const t = useT()
  const worker = useLoad(() => api.getWorker(id), [id])
  const [state, setState] = useState<'idle' | 'sending' | 'busy' | 'error'>('idle')
  const draft = problemDraft.get()
  const s = worker.state

  if (!me) return null
  if (s.status === 'loading') return <Task screen="14-worker-profile"><Skeletons count={3} /></Task>
  if (s.status === 'error') return (
    <Task screen="14-worker-profile">
      <StatePanel kind="error" title={t('Couldn’t load this profile', 'پروفائل نہیں مل سکا')} text={t('Check your connection and try again.', 'انٹرنیٹ چیک کریں اور دوبارہ کوشش کریں۔')} />
      <button className="button full" type="button" onClick={worker.reload}><Icon name="RefreshCw" />{t('Try again', 'دوبارہ کوشش')}</button>
    </Task>
  )
  const w = s.data
  const tr = TRADES[w.trade]
  const first = w.name
  const canRequest = draft.lat !== null && draft.lng !== null

  async function request() {
    if (draft.lat === null || draft.lng === null) return
    setState('sending')
    try {
      const job = await api.createJob({ worker_id: w.id, trade: w.trade, description: draft.description || t(`${tr.en} needed`, `${tr.ur} کا کام چاہیے`), urgency: draft.urgency, lat: draft.lat, lng: draft.lng, days: draft.days, photo_url: draft.photo_url ?? undefined })
      navigate(`/app/jobs/${job.id}`)
    } catch (e) {
      setState(isWorkerBusy(e) ? 'busy' : 'error')
    }
  }

  return (
    <Task screen="14-worker-profile">
      <div className="profile-header">
        <span className="avatar large">{initials(w.name)}</span>
        <div className="tags">
          {w.available && w.is_online ? <Badge tone="success">{t('Available now', 'ابھی دستیاب')}</Badge> : <Badge>{t('Not available', 'دستیاب نہیں')}</Badge>}
          <VerifiedBadge verified={w.verified} />
          <TeamBadge size={w.team_size} />
        </div>
        <h1>{w.name}</h1>
        <p className="muted">{[t(tr.en, `${tr.ur} کا کام`), w.area].filter(Boolean).join(' · ')}</p>
        <p className="caption muted">{[
          w.distance_km !== null && t(`${km(w.distance_km)} away`, `${w.distance_km.toFixed(1)} کلومیٹر دور`),
          w.years_exp !== null && t(`${w.years_exp} years of experience`, `${w.years_exp} سال کا تجربہ`),
        ].filter(Boolean).join(' · ')}</p>
      </div>
      {w.intro_audio_url && (
        <button type="button" className="button outline full" onClick={() => play(w.intro_audio_url!).catch(() => toast(t('Audio is not available yet.', 'آڈیو ابھی دستیاب نہیں۔')))}>
          <Icon name="Play" />{t(`Listen to ${first}’s introduction`, `${first} کا تعارف سنیں`)}
        </button>
      )}
      <div className="stat-grid">
        <div className="stat"><strong>{w.rating_avg?.toFixed(1) ?? t('New', 'نیا')}</strong><small className="muted">{t('Rating', 'ریٹنگ')}</small></div>
        <div className="stat"><strong>{w.jobs_done}</strong><small className="muted">{t('Jobs done', 'مکمل کام')}</small></div>
        <div className="stat"><strong>{w.years_exp ?? '—'}</strong><small className="muted">{t('Years', 'سال')}</small></div>
      </div>
      {w.rating_parts && <RatingBars parts={w.rating_parts} />}
      {w.trust_summary && (
        <div className="trust-summary">
          <div className="row"><Icon name="MessageCircle" /><h3>{t('What customers say', 'گاہک کیا کہتے ہیں')}</h3></div>
          <p className="caption" style={{ marginTop: 12 }}>{w.trust_summary}</p>
        </div>
      )}
      {w.tags.length > 0 && <div className="tags">{w.tags.map((tag) => <Badge key={tag} tone="success">{t(TAGS[tag] ?? tag, TAGS_UR[tag] ?? tag)}</Badge>)}</div>}
      <section>
        <h2>{t('Reviews from completed jobs', 'مکمل کاموں کے ریویو')}</h2>
        {w.reviews.length === 0 && <p className="muted" style={{ marginTop: 12 }}>{t('No reviews yet. Reviews appear only after completed jobs.', 'ابھی کوئی ریویو نہیں۔ ریویو صرف کام مکمل ہونے کے بعد آتے ہیں۔')}</p>}
        {w.reviews.map((r) => <ReviewItem key={r.job_id} r={r} />)}
      </section>
      {w.price_range && (
        <section className="card card-soft">
          <p className="caption muted">{t(`Typical completed ${tr.en} jobs`, `${tr.ur} کے مکمل کاموں کی عام قیمت`)}</p>
          <p className="price">{rupees(w.price_range.low)}–{w.price_range.high.toLocaleString('en-PK')}</p>
        </section>
      )}
      {state === 'busy' && <Alert title={t(`${first} is no longer available`, `${first} اب دستیاب نہیں`)} text={t('No request was created. Choose another worker nearby.', 'کوئی درخواست نہیں بھیجی گئی۔ قریب سے کوئی اور کاریگر چنیں۔')} />}
      {state === 'error' && <Alert tone="error" title={t('Request not sent', 'درخواست نہیں بھیجی جا سکی')} text={t('Nothing was booked. Try again.', 'کوئی بکنگ نہیں ہوئی۔ دوبارہ کوشش کریں۔')} />}
      {!canRequest ? (
        <Link className="button full profile-request" href="/app/find/location"><Icon name="LocateFixed" />{t('Share your location to request', 'درخواست کے لیے لوکیشن بتائیں')}</Link>
      ) : state === 'busy' ? (
        <Link className="button full profile-request" href="/app/workers"><Icon name="Search" />{t('Find another worker', 'کوئی اور کاریگر ڈھونڈیں')}</Link>
      ) : (
        <button className="button full profile-request" type="button" onClick={request} disabled={state === 'sending' || !w.available}>
          <Icon name={state === 'sending' ? 'LoaderCircle' : 'ArrowRight'} />{t('Request this worker', 'اس کاریگر کو درخواست بھیجیں')}
        </button>
      )}
    </Task>
  )
}

/** The signed-in worker's own profile, as customers see it. */
export function OwnProfile() {
  const me = useRole('worker')
  const t = useT()
  const id = me?.worker?.id ?? 0
  const worker = useLoad(() => (id ? api.getWorker(id) : new Promise<never>(() => undefined)), [id]) // no worker: the role check redirects
  if (!me) return null
  const s = worker.state
  if (s.status === 'loading') return <Task screen="worker-profile" worker wide><Skeletons count={2} /></Task>
  if (s.status === 'error') return (
    <Task screen="worker-profile" worker wide>
      <StatePanel kind="error" title={t('Couldn’t load your profile', 'پروفائل نہیں مل سکا')} />
      <button className="button full" type="button" onClick={worker.reload}><Icon name="RefreshCw" />{t('Try again', 'دوبارہ کوشش')}</button>
    </Task>
  )
  const w = s.data
  const tr = TRADES[w.trade]
  return (
    <Task screen="worker-profile" worker prompt="profile" wide>
      <div className="profile-strip">
        <span className="avatar large">{initials(w.name)}</span>
        <div className="grow">
          <h2 lang="en" dir="ltr">{w.name}</h2>
          <p className="icon-detail"><Icon name={tr.icon} /><span>{t(tr.en, `${tr.ur} کا کام`)}</span></p>
          {w.area && <p className="icon-detail"><Icon name="MapPin" /><span className="digits">{w.area}</span></p>}
          {(w.verified || w.team_size > 1) && <div className="tags"><VerifiedBadge verified={w.verified} /><TeamBadge size={w.team_size} /></div>}
        </div>
        {w.intro_audio_url && <AudioMessage url={w.intro_audio_url} ur />}
      </div>
      <Link className="button outline full" href="/app/profile/edit"><Icon name="Pencil" />{t('Edit profile', 'پروفائل بدلیں')}</Link>
      <IdentityCheck onChange={worker.reload} />
      <StatTiles tiles={[
        { label: t('Rating', 'ریٹنگ'), value: w.rating_avg?.toFixed(1) ?? '—', icon: 'Star', accent: true },
        { label: t('Jobs done', 'مکمل کام'), value: String(w.jobs_done), icon: 'CircleCheck' },
        { label: t('Years', 'سال'), value: w.years_exp !== null ? String(w.years_exp) : '—', icon: 'Calendar' },
      ]} />
      {w.rating_parts && <RatingBars parts={w.rating_parts} />}
      <div className="dash-grid">
        <section className="panel span-2">
          <header className="panel-head"><h2>{t('Reviews from completed jobs', 'مکمل کاموں کے ریویو')}</h2><span className="muted digits">{w.reviews.length}</span></header>
          {w.reviews.length === 0 ? <p className="muted">{t('No reviews yet.', 'ابھی کوئی ریویو نہیں۔')}</p> : w.reviews.map((r) => <ReviewItem key={r.job_id} r={r} />)}
        </section>
        <section className="panel">
          <header className="panel-head"><h2>{t('What customers see', 'گاہک کو کیا نظر آتا ہے')}</h2></header>
          {w.trust_summary && <p>{w.trust_summary}</p>}
          {w.tags.length > 0 && <div className="tags">{w.tags.map((tag) => <Badge key={tag} tone="success">{t(TAGS[tag] ?? tag, TAGS_UR[tag] ?? tag)}</Badge>)}</div>}
          {w.price_range && <p className="muted">{t(`Typical ${tr.en} job:`, `${tr.ur} کے کام کی عام قیمت:`)} <span className="digits">{rupees(w.price_range.low)}–{w.price_range.high.toLocaleString('en-PK')}</span></p>}
        </section>
      </div>
    </Task>
  )
}

/** Digits as typed, Urdu digits included, at most 13: the CNIC number without dashes. */
const cnicDigits = (s: string) => s.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).replace(/\D/g, '').slice(0, 13)
/** 12345-1234567-1, filled in as the digits come. */
const cnicShown = (d: string) => [d.slice(0, 5), d.slice(5, 12), d.slice(12)].filter(Boolean).join('-')
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_PHOTO = 8 << 20

/**
 * The worker asks to have their identity checked: the CNIC number and one photo of the card's front.
 * Shows where the check stands: not sent, waiting, verified, or not accepted (with the reason, and the form again).
 */
function IdentityCheck({ onChange }: { onChange: () => void }) {
  const t = useT()
  const check = useLoad(() => api.myCheck(), [])
  const [digits, setDigits] = useState('')
  const [touched, setTouched] = useState(false)
  const [photo, setPhoto] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [photoError, setPhotoError] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'error'>('idle')
  const [why, setWhy] = useState<unknown>(null)
  // The chosen photo is shown so the worker can see it is readable; its URL is released when it changes.
  useEffect(() => {
    if (!photo) return setPreview(null)
    const url = URL.createObjectURL(photo)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [photo])

  const s = check.state
  const title = <h2 id="id-check-title">{t('Identity check', 'شناخت کی تصدیق')}</h2>
  if (s.status === 'loading') return <section className="panel id-check" aria-labelledby="id-check-title">{title}<Skeletons count={1} /></section>
  if (s.status === 'error') return (
    <section className="panel id-check" aria-labelledby="id-check-title">
      {title}
      <Alert tone="error" title={t('Couldn’t load this', 'یہ نہیں کھل سکا')} />
      <button className="button outline full" type="button" onClick={check.reload}><Icon name="RefreshCw" />{t('Try again', 'دوبارہ کوشش')}</button>
    </section>
  )
  const c = s.data
  const masked = c.cnic_masked && <p className="icon-detail"><Icon name="LockKeyhole" /><span className="digits" dir="ltr" lang="en">{c.cnic_masked}</span></p>
  if (c.status === 'verified' || c.status === 'pending') return (
    <section className="panel id-check" aria-labelledby="id-check-title">
      {title}
      <div className={`id-status ${c.status}`} role="status">
        <Icon name={c.status === 'verified' ? 'ShieldCheck' : 'Clock'} />
        <div>
          <strong>{c.status === 'verified' ? t('ID verified', 'شناخت تصدیق شدہ') : t('Waiting for check', 'جانچ کا انتظار ہے')}</strong>
          <p>{c.status === 'verified'
            ? t('Customers see the “ID verified” mark on your profile.', 'گاہکوں کو آپ کے پروفائل پر ’شناخت تصدیق شدہ‘ نظر آتا ہے۔')
            : t('Our team will look at your card soon. You do not need to do anything.', 'ہماری ٹیم جلد آپ کا کارڈ دیکھے گی۔ آپ کو کچھ نہیں کرنا۔')}</p>
        </div>
      </div>
      {masked}
    </section>
  )

  const ok = digits.length === 13
  function pick(f: File | undefined) {
    setPhotoError('')
    if (!f) return
    if (!PHOTO_TYPES.includes(f.type)) return setPhotoError(t('This is not a photo. Take a photo of your card.', 'یہ تصویر نہیں ہے۔ اپنے کارڈ کی تصویر لیں۔'))
    if (f.size > MAX_PHOTO) return setPhotoError(t('This photo is too big. Take it again, a little closer.', 'یہ تصویر بہت بڑی ہے۔ دوبارہ تھوڑا قریب سے لیں۔'))
    setPhoto(f)
  }
  async function send(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (!ok || !photo) return
    setState('sending')
    try {
      await api.submitCheck(digits, photo)
      setState('idle')
      check.reload()
      onChange()
    } catch (err) {
      setWhy(err)
      setState('error')
    }
  }

  return (
    <section className="panel id-check" aria-labelledby="id-check-title">
      {title}
      {c.status === 'rejected' && (
        <Alert tone="error" title={t('Not accepted', 'قبول نہیں ہوا')}
          text={`${c.reason ? t(...CHECK_REASONS[c.reason]) + '. ' : ''}${t('Please send it again.', 'دوبارہ بھیجیں۔')}`} />
      )}
      {!c.available ? (
        <Alert title={t('Identity checks are not available right now', 'شناخت کی جانچ ابھی دستیاب نہیں')} text={t('Please try again later.', 'بعد میں دوبارہ کوشش کریں۔')} />
      ) : (
        <form className="stack" onSubmit={send} noValidate>
          <p>{t('Customers trust workers whose ID is checked. Type your CNIC number and take a photo of the front of your card.', 'گاہک ان کاریگروں پر بھروسہ کرتے ہیں جن کی شناخت جانچی گئی ہو۔ اپنا شناختی کارڈ نمبر لکھیں اور کارڈ کے سامنے والے حصے کی تصویر لیں۔')}</p>
          <p className="icon-detail"><Icon name="LockKeyhole" /><span>{t('Only the team that checks identities will see your card.', 'آپ کا کارڈ صرف شناخت جانچنے والی ٹیم دیکھے گی۔')}</span></p>
          {state === 'error' && <Alert tone="error" title={t('Not sent', 'نہیں بھیجا جا سکا')} text={errorText(why, t)} />}
          <label className="field" htmlFor="cnic">{t('CNIC number', 'شناختی کارڈ نمبر')}
            <input id="cnic" className="digits cnic-input" dir="ltr" lang="en" type="text" inputMode="numeric" autoComplete="off" placeholder="12345-1234567-1"
              maxLength={15} value={cnicShown(digits)} aria-invalid={touched && !ok} aria-describedby={touched && !ok ? 'cnic-error' : undefined}
              onChange={(e) => setDigits(cnicDigits(e.target.value))} onBlur={() => digits && setTouched(true)} />
            {touched && !ok && <span className="field-error" id="cnic-error" role="alert">{t('The CNIC number has 13 digits.', 'شناختی کارڈ نمبر 13 ہندسوں کا ہوتا ہے۔')}</span>}
          </label>
          <div className="stack-sm">
            <label className="button outline full photo-pick">
              <Icon name="Camera" />{photo ? t('Take the photo again', 'تصویر دوبارہ لیں') : t('Take a photo of the card front', 'کارڈ کے سامنے کی تصویر لیں')}
              <input type="file" accept="image/*" capture="environment" aria-describedby={photoError ? 'photo-error' : undefined}
                onChange={(e) => pick(e.target.files?.[0])} />
            </label>
            {photoError && <span className="field-error" id="photo-error" role="alert">{photoError}</span>}
            {touched && !photo && !photoError && <span className="field-error" role="alert">{t('Add a photo of your card.', 'اپنے کارڈ کی تصویر لگائیں۔')}</span>}
            {preview && <img className="card-preview" src={preview} alt={t('Your card photo', 'آپ کے کارڈ کی تصویر')} />}
          </div>
          <button className="button full" type="submit" disabled={state === 'sending'}>
            <Icon name={state === 'sending' ? 'LoaderCircle' : 'ShieldCheck'} />{t('Send for checking', 'جانچ کے لیے بھیجیں')}
          </button>
        </form>
      )}
    </section>
  )
}

/**
 * The worker corrects what the voice sign-up got wrong: name, trade, area and years.
 * The phone number and email the account was made with are shown but cannot be changed.
 */
export function EditProfile() {
  const t = useT()
  const me = useRole('worker')
  const had = me?.worker
  const [name, setName] = useState(had?.name ?? '')
  const [trade, setTrade] = useState<Trade | null>(had?.trade ?? null)
  const [area, setArea] = useState(had?.area ?? '')
  const [years, setYears] = useState(had?.years_exp != null ? String(had.years_exp) : '')
  const [team, setTeam] = useState<number | null>(null) // null: not touched, the stored size stays
  const [state, setState] = useState<'idle' | 'saving' | 'error'>('idle')
  const [why, setWhy] = useState<unknown>(null)
  if (!me || !had) return null

  const nameOk = name.trim().length > 0 && name.trim().length <= 80
  const yearsOk = years === '' || (/^\d{1,2}$/.test(years) && Number(years) <= 70)
  async function save(e: FormEvent) {
    e.preventDefault()
    if (!nameOk || !yearsOk || !trade) return
    setState('saving')
    try {
      // Location, skills and the spoken introduction are not edited here: the API keeps the stored ones.
      const worker = await api.saveWorker({
        name: name.trim(), trade, skills: [], years_exp: years === '' ? null : Number(years), area: area.trim() || null,
        lat: null, lng: null, intro_audio_url: null, team_size: team,
      })
      setMe({ ...me!, worker })
      toast(t('Profile updated', 'پروفائل بدل گیا'))
      navigate('/app/profile')
    } catch (err) {
      setWhy(err)
      setState('error')
    }
  }

  return (
    <Task screen="worker-profile-edit" worker wide>
      <form className="stack" onSubmit={save} noValidate>
        {state === 'error' && <Alert tone="error" title={t('Not saved', 'محفوظ نہیں ہوا')} text={errorText(why, t)} />}
        <label className="field" htmlFor="pf-name">{t('Name', 'نام')}
          <input id="pf-name" dir="auto" autoComplete="name" maxLength={80} value={name} aria-invalid={!nameOk}
            aria-describedby={nameOk ? undefined : 'pf-name-error'} onChange={(e) => setName(e.target.value)} />
          {!nameOk && <span className="field-error" id="pf-name-error">{t('Write your name (up to 80 letters).', 'اپنا نام لکھیں (زیادہ سے زیادہ 80 حروف)۔')}</span>}
        </label>
        <div className="stack-sm">
          <span className="field">{t('Your work', 'آپ کا کام')}</span>
          <TradeGrid selected={trade} onPick={setTrade} />
        </div>
        <label className="field" htmlFor="pf-area">{t('Area you work in', 'کس علاقے میں کام کرتے ہیں')}
          <input id="pf-area" dir="auto" maxLength={80} placeholder="G-10" value={area} onChange={(e) => setArea(e.target.value)} />
        </label>
        <label className="field" htmlFor="pf-years">{t('Years of experience', 'کتنے سال کا تجربہ')}
          <input id="pf-years" className="digits" dir="ltr" type="text" inputMode="numeric" maxLength={2} value={years} aria-invalid={!yearsOk}
            aria-describedby={yearsOk ? undefined : 'pf-years-error'} onChange={(e) => setYears(e.target.value.replace(/\D/g, ''))} />
          {!yearsOk && <span className="field-error" id="pf-years-error">{t('Write a number from 0 to 70.', '0 سے 70 تک کوئی نمبر لکھیں۔')}</span>}
        </label>
        <TeamStepper value={team ?? had.team_size} onChange={setTeam} />
        <section className="card card-soft">
          <p className="row"><Icon name="LockKeyhole" /><strong>{t('Cannot be changed', 'یہ نہیں بدل سکتے')}</strong></p>
          {me.user.phone && <p className="icon-detail"><Icon name="User" /><span>{t('Phone', 'فون')}</span><span className="digits" dir="ltr">{me.user.phone}</span></p>}
          {me.user.email && <p className="icon-detail"><Icon name="Mail" /><span>{t('Email', 'ای میل')}</span><span dir="ltr">{me.user.email}</span></p>}
          <p className="note">{t('Your account was made with these, so they stay the same.', 'آپ کا اکاؤنٹ انہی سے بنا ہے، اس لیے یہ وہی رہتے ہیں۔')}</p>
        </section>
        <button className="button full" type="submit" disabled={state === 'saving' || !nameOk || !yearsOk || !trade}>
          <Icon name={state === 'saving' ? 'LoaderCircle' : 'Check'} />{t('Save changes', 'محفوظ کریں')}
        </button>
        <Link className="button outline full" href="/worker/onboard"><Icon name="Mic" />{t('Answer the questions again by voice', 'سوالوں کے جواب دوبارہ بول کر دیں')}</Link>
      </form>
      <EmergencyContactForm />
    </Task>
  )
}

/** The customer's own profile: the account and the emergency contact. */
export function CustomerProfile() {
  const me = useRole('customer')
  if (!me) return null
  const u = me.user
  return (
    <Task screen="customer-profile" wide>
      <div className="profile-strip">
        <span className="avatar large">{initials(u.name || u.email || '?')}</span>
        <div className="grow">
          {u.name && <h2 dir="auto">{u.name}</h2>}
          {u.phone && <p className="icon-detail"><Icon name="Phone" /><span className="digits" dir="ltr">{u.phone}</span></p>}
          {u.email && <p className="icon-detail"><Icon name="Mail" /><span dir="ltr">{u.email}</span></p>}
        </div>
      </div>
      <EmergencyContactForm />
    </Task>
  )
}

/** The profile page: workers see their public profile, customers their account. */
export function ProfilePage() {
  return useMe()?.user.role === 'customer' ? <CustomerProfile /> : <OwnProfile />
}

/**
 * One emergency contact (a name and a Pakistani phone number) to message from the SOS panel during a
 * job. Only the user sees it here; our team sees it only if the user raises an SOS.
 */
function EmergencyContactForm() {
  const t = useT()
  const uid = useMe()?.user.id ?? 0
  const saved = useLoad(() => api.myContact(), [])
  const [name, setName] = useState<string | null>(null) // null: not edited, the saved value shows
  const [phone, setPhone] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'saving' | 'error'>('idle')
  const [why, setWhy] = useState<unknown>(null)
  const title = <h2 id="emergency-contact">{t('Emergency contact', 'ہنگامی رابطہ')}</h2>
  const intro = <p>{t('Someone you trust. If you press SOS during a job, you can send them a message with your location in one tap.', 'کوئی جس پر آپ بھروسہ کرتے ہوں۔ کام کے دوران ایس او ایس دبانے پر آپ ایک بٹن سے انہیں اپنی جگہ کے ساتھ میسج بھیج سکتے ہیں۔')}</p>
  const s = saved.state
  if (s.status === 'loading') return <section className="panel emergency" aria-labelledby="emergency-contact">{title}{intro}<Skeletons count={1} /></section>
  if (s.status === 'error') return (
    <section className="panel emergency" aria-labelledby="emergency-contact">
      {title}{intro}
      <Alert tone="error" title={t('Couldn’t load this', 'یہ نہیں کھل سکا')} />
      <button className="button outline full" type="button" onClick={saved.reload}><Icon name="RefreshCw" />{t('Try again', 'دوبارہ کوشش')}</button>
    </section>
  )
  const c = s.data
  const shownName = name ?? c?.name ?? ''
  const shownPhone = phone ?? c?.phone ?? ''
  const done = (next: typeof c, message: string) => {
    rememberContact(uid, next)
    setName(null)
    setPhone(null)
    setState('idle')
    toast(message)
    saved.reload()
  }
  async function save(e: FormEvent) {
    e.preventDefault()
    if (!shownName.trim() || !shownPhone.trim()) return
    setState('saving')
    try {
      done(await api.saveContact({ name: shownName.trim(), phone: shownPhone.trim() }), t('Emergency contact saved', 'ہنگامی رابطہ محفوظ ہو گیا'))
    } catch (err) {
      setWhy(err)
      setState('error')
    }
  }
  async function remove() {
    setState('saving')
    try {
      await api.removeContact()
      done(null, t('Emergency contact removed', 'ہنگامی رابطہ ہٹا دیا'))
    } catch (err) {
      setWhy(err)
      setState('error')
    }
  }
  return (
    <section className="panel emergency" aria-labelledby="emergency-contact">
      {title}{intro}
      <form className="stack" onSubmit={save} noValidate>
        {state === 'error' && <Alert tone="error" title={t('Not saved', 'محفوظ نہیں ہوا')} text={errorText(why, t)} />}
        <label className="field" htmlFor="ec-name">{t('Name', 'نام')}
          <input id="ec-name" dir="auto" autoComplete="off" maxLength={60} value={shownName} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field" htmlFor="ec-phone">{t('Phone number', 'فون نمبر')}
          <input id="ec-phone" className="digits" dir="ltr" type="tel" inputMode="tel" autoComplete="off" placeholder="0300 1234567" maxLength={20}
            value={shownPhone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <button className="button full" type="submit" disabled={state === 'saving' || !shownName.trim() || !shownPhone.trim()}>
          <Icon name={state === 'saving' ? 'LoaderCircle' : 'Check'} />{t('Save emergency contact', 'ہنگامی رابطہ محفوظ کریں')}
        </button>
        {c && <button className="button ghost" type="button" disabled={state === 'saving'} onClick={remove}><Icon name="X" />{t('Remove', 'ہٹائیں')}</button>}
      </form>
    </section>
  )
}
