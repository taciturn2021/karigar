// SOS during a booked job. The help panel's state lives here, outside React, so that a re-render, a
// job that changes state or a change of page never closes the panel or stops the report to the team.
// The call and message links need nothing from the server: the emergency contact and the job's
// details are kept on the phone before SOS is ever pressed.
import { useSyncExternalStore } from 'react'
import type { EmergencyContact, Job, JobStatus, Place, Trade } from '../contract'
import { api } from './api'
import { TRADES } from './trades'

/** What the panel needs about the job: kept per tab, so it still works if the job page cannot load. */
export type SosJob = { id: number; trade: Trade; other: string; place: Place | null }
/** sending → sent; a failure → retrying (with backoff) → failed after the last try, or at once when the server refuses (job not active). */
export type Report = 'sending' | 'sent' | 'retrying' | 'failed'
export type Sos = {
  job: SosJob
  name: string // the person in danger, for the message
  contact: EmergencyContact | null | undefined // undefined: never loaded on this phone
  place: Place | null // used in the message: the phone's position, or the job address
  source: 'finding' | 'device' | 'job'
  report: Report
}

/** SOS is offered while the job is booked and not finished. */
export const sosStatus = (s: JobStatus) => s === 'confirmed' || s === 'in_progress'

export function sosJob(job: Job, viewerId: number): SosJob {
  const other = (viewerId === job.customer.id ? job.worker.name : job.customer.name) ?? ''
  return { id: job.id, trade: job.trade, other, place: job.location }
}

// The phone's own copies. Storage can be missing (private mode): then memory only.
const read = <T>(store: () => Storage, key: string): T | undefined => {
  try { const raw = store().getItem(key); return raw === null ? undefined : (JSON.parse(raw) as T) } catch { return undefined }
}
const write = (store: () => Storage, key: string, v: unknown) => { try { store().setItem(key, JSON.stringify(v)) } catch { /* memory only */ } }
const contactKey = (uid: number) => `karigar:contact:${uid}`
const jobKey = (id: number) => `karigar:sos-job:${id}`

export const rememberedContact = (uid: number) => read<EmergencyContact | null>(() => localStorage, contactKey(uid))
export const rememberContact = (uid: number, c: EmergencyContact | null) => write(() => localStorage, contactKey(uid), c)
/** Fetches the contact into the phone's copy; a failure keeps the copy it had. */
export const refreshContact = (uid: number) => api.myContact().then((c) => { rememberContact(uid, c); return c })
export const rememberedJob = (id: number) => read<SosJob>(() => sessionStorage, jobKey(id))
export const rememberJob = (j: SosJob) => write(() => sessionStorage, jobKey(j.id), j)

// --- The message ---

// Four decimals: about 10 m, and two characters fewer.
const maps = (p: Place) => `https://maps.google.com/?q=${p.lat.toFixed(4)},${p.lng.toFixed(4)}`
// Names are cut short (no ellipsis: one character outside the basic SMS alphabet halves an English SMS).
const short = (s: string, n: number) => s.trim().slice(0, n).trim()

/**
 * The text for the emergency contact, in the screen's language, short enough for one SMS in English
 * and two in Urdu (Urdu SMS hold 70 characters each, 67 when joined).
 */
export function smsText(ur: boolean, s: Pick<Sos, 'job' | 'name' | 'place' | 'source'>) {
  const n = ur ? 16 : 24
  const name = short(s.name, n), other = short(s.job.other, n), tr = TRADES[s.job.trade]
  const link = s.place ? maps(s.place) : ''
  if (ur) {
    // Urdu is tight: the panel, not the message, says whether the place is the phone's or the job's.
    return [`مدد چاہیے!`, name && `میں ${name} ہوں۔`, `${tr.ur} کا کام${other ? `، ${other} کے ساتھ` : ''}۔`,
      link && `جگہ: ${link}`].filter(Boolean).join(' ')
  }
  const trade = s.job.trade === 'ac_technician' ? 'an AC technician' : `a ${tr.en.toLowerCase()}`
  const job = `On ${trade} job${other ? ` with ${other}` : ''}.`
  return ['I need help.', name && `I am ${name}.`, job, link && `${s.source === 'device' ? 'My location' : 'Job address'}: ${link}`].filter(Boolean).join(' ')
}

/** An sms: link with the text filled in. Android and iOS both read the `?&body=` form. */
export const smsHref = (phone: string, text: string) => `sms:${phone}?&body=${encodeURIComponent(text)}`

// --- The panel's state ---

let current: Sos | null = null
const listeners = new Set<() => void>()
const set = (next: Sos | null) => { current = next; listeners.forEach((l) => l()) }
const patch = (p: Partial<Sos>) => { if (current) set({ ...current, ...p }) }
export const useSos = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => current, () => null)
export const sosOpen = () => current !== null

const RETRIES = [2000, 4000, 8000, 16000, 30000]
let run = 0 // each SOS (and each close) takes a new number; anything left over from an older one stops
let latest = 0 // the newest report; an older report's retries stop when a newer one starts

/**
 * Opens the help panel at once, then looks for the phone's position (5 s at most; the job address
 * otherwise) and tells the server, retrying with backoff while the panel is open.
 */
export function startSos(job: SosJob, name: string, uid: number) {
  const mine = ++run
  const live = () => run === mine
  set({ job, name, contact: rememberedContact(uid), place: job.place, source: 'finding', report: 'sending' })
  if (current?.contact === undefined) refreshContact(uid).then((contact) => { if (live()) patch({ contact }) }, () => undefined)

  const report = (at: Place | null, attempt = 0) => {
    const me = attempt === 0 ? ++latest : latest
    api.raiseSos(job.id, at).then(
      () => { if (live() && me === latest) patch({ report: 'sent' }) },
      (e: { status?: number }) => {
        if (!live() || me !== latest) return
        // Refused (job no longer active, not found): trying again cannot help.
        const refused = e.status === 403 || e.status === 404 || e.status === 409
        if (refused || attempt >= RETRIES.length) return patch({ report: 'failed' })
        patch({ report: 'retrying' })
        setTimeout(() => { if (live() && me === latest) report(at, attempt + 1) }, RETRIES[attempt])
      },
    )
  }
  const fallback = () => {
    if (!live() || current?.source !== 'finding') return
    patch({ place: job.place, source: 'job' })
    report(null)
  }
  // The browser's own timeout does not count the time a permission question waits, so there is a timer of our own.
  const timer = setTimeout(fallback, 5000)
  if (!navigator.geolocation) return fallback()
  navigator.geolocation.getCurrentPosition((p) => {
    if (!live()) return
    clearTimeout(timer)
    const at = { lat: p.coords.latitude, lng: p.coords.longitude }
    // Even after the job-address fallback: the message and the alert move to the real position.
    patch({ place: at, source: 'device', report: 'sending' })
    report(at)
  }, () => { clearTimeout(timer); fallback() }, { enableHighAccuracy: true, timeout: 5000, maximumAge: 30000 })
}

export function closeSos() {
  run++
  set(null)
}
