import { useEffect, useRef } from 'react'
import { useLang, useT } from '../lib/i18n'
import { Link } from '../lib/router'
import { useMe } from '../lib/session'
import { closeSos, refreshContact, rememberJob, smsHref, smsText, sosOpen, startSos, useSos, type SosJob } from '../lib/sos'
import { Icon } from './Icon'

/**
 * The SOS control on the job screens while the job is booked: a red button that stays at the top of
 * the screen while it scrolls, away from the main action at the bottom. It asks "Are you in danger?"
 * first; Yes opens the help panel (SosPanel, in the app shell).
 */
export function SosButton({ job }: { job: SosJob }) {
  const t = useT()
  const me = useMe()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const uid = me?.user.id
  // Kept on the phone now, so the panel has them later even if the server cannot be reached.
  useEffect(() => { rememberJob(job) }, [job])
  useEffect(() => { if (uid) refreshContact(uid).catch(() => undefined) }, [uid])
  if (!me) return null
  const name = me.worker?.name ?? me.user.name ?? ''
  const yes = () => {
    dialog.current?.close()
    startSos(job, name, me.user.id)
  }
  return (
    <div className="sos-bar">
      <button ref={trigger} className="sos-button" type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        <Icon name="Siren" /><span lang="en" dir="ltr">SOS</span>{' '}<span>{t('Get help', 'مدد')}</span>
      </button>
      {/* A modal <dialog>: the page behind is inert, focus moves in, Escape (and Android back) closes it. */}
      <dialog ref={dialog} className="sos-dialog" aria-labelledby="sos-ask" aria-describedby="sos-ask-text"
        onClose={() => { if (!sosOpen()) trigger.current?.focus() }}>
        <h2 id="sos-ask">{t('Are you in danger?', 'کیا آپ خطرے میں ہیں؟')}</h2>
        <p id="sos-ask-text">{t('You will see buttons to call the police and message your emergency contact. Our team will be told.', 'آپ کو پولیس کو کال کرنے اور اپنے ہنگامی رابطے کو میسج کرنے کے بٹن نظر آئیں گے۔ ہماری ٹیم کو بتا دیا جائے گا۔')}</p>
        <button className="button sos-red" type="button" onClick={yes}><Icon name="Siren" />{t('Yes, get help', 'ہاں، مدد چاہیے')}</button>
        <button className="button outline" type="button" onClick={() => dialog.current?.close()}>{t('Cancel', 'واپس')}</button>
      </dialog>
    </div>
  )
}

/** The help panel: call 15, message the emergency contact, and whether the team was told. Mounted once in the app shell. */
export function SosPanel() {
  const s = useSos()
  const t = useT()
  const ur = useLang() === 'ur'
  const me = useMe()
  const ref = useRef<HTMLDialogElement>(null)
  const open = s !== null
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  const profile = me?.user.role === 'worker' ? '/app/profile/edit#emergency-contact' : '/app/profile#emergency-contact'
  const afterClose = () => {
    closeSos()
    document.querySelector<HTMLButtonElement>('.sos-button')?.focus()
  }
  return (
    <dialog ref={ref} className="sos-dialog sos-panel" aria-labelledby="sos-help" onClose={afterClose}>
      {s && (
        <>
          <h2 id="sos-help"><Icon name="Siren" />{t('Get help now', 'ابھی مدد لیں')}</h2>
          <a className="button sos-red sos-call" href="tel:15"><Icon name="Phone" />{t('Call 15 (Police)', '15 پر کال کریں (پولیس)')}</a>
          {s.contact ? (
            <a className="button sos-sms" href={smsHref(s.contact.phone, smsText(ur, s))}>
              <Icon name="MessageCircle" /><span>{t('Message', 'میسج کریں:')} <bdi>{s.contact.name}</bdi></span>
            </a>
          ) : (
            <div className="sos-no-contact">
              <p>{s.contact === null
                ? t('You have not saved an emergency contact.', 'آپ نے کوئی ہنگامی رابطہ محفوظ نہیں کیا۔')
                : t('Your emergency contact could not be loaded.', 'آپ کا ہنگامی رابطہ نہیں مل سکا۔')}</p>
              <Link href={profile} onClick={closeSos}>{t('Add an emergency contact', 'ہنگامی رابطہ شامل کریں')}</Link>
            </div>
          )}
          <p className="sos-where"><Icon name="MapPin" />{s.source === 'finding'
            ? t('Finding your location…', 'آپ کی جگہ معلوم کی جا رہی ہے…')
            : s.source === 'device'
              ? t('The message and the alert use your current location.', 'میسج اور الرٹ میں آپ کی موجودہ جگہ ہے۔')
              : t('The message and the alert use the job address.', 'میسج اور الرٹ میں کام کی جگہ ہے۔')}</p>
          <p className={`sos-report ${s.report}`} role="status">
            <Icon name={s.report === 'sent' ? 'CircleCheck' : s.report === 'sending' ? 'LoaderCircle' : 'CircleAlert'} />
            <span>{{
              sending: t('Telling our team…', 'ہماری ٹیم کو بتایا جا رہا ہے…'),
              sent: t('Our team has been told.', 'ہماری ٹیم کو بتا دیا گیا ہے۔'),
              retrying: t('Our team could not be told yet. Trying again… The buttons above still work.', 'ابھی ٹیم کو نہیں بتایا جا سکا۔ دوبارہ کوشش ہو رہی ہے… اوپر والے بٹن پھر بھی کام کرتے ہیں۔'),
              failed: t('Our team could not be told. Call 15 or message your contact.', 'ٹیم کو نہیں بتایا جا سکا۔ 15 پر کال کریں یا اپنے رابطے کو میسج کریں۔'),
            }[s.report]}</span>
          </p>
          <button className="button outline" type="button" onClick={() => ref.current?.close()}>{t('Close', 'بند کریں')}</button>
        </>
      )}
    </dialog>
  )
}
