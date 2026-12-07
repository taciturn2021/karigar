import { describe, expect, it } from 'vitest'
import { smsHref, smsText, type SosJob } from './sos'

describe('SOS message', () => {
  const job: SosJob = { id: 7, trade: 'plumber', other: 'Test Plumber', place: { lat: 33.6762, lng: 73.014 } }
  const at = { lat: 33.700012, lng: 73.050049 }

  it('names the person, the job and the place, with a maps link', () => {
    expect(smsText(false, { job, name: 'Sara Khan', place: at, source: 'device' })).toBe(
      'I need help. I am Sara Khan. On a plumber job with Test Plumber. My location: https://maps.google.com/?q=33.7000,73.0500')
    expect(smsText(false, { job, name: '', place: job.place, source: 'job' })).toBe(
      'I need help. On a plumber job with Test Plumber. Job address: https://maps.google.com/?q=33.6762,73.0140')
    expect(smsText(true, { job, name: 'سارہ', place: at, source: 'device' })).toContain('جگہ: https://maps.google.com/?q=33.7000,73.0500')
  })

  it('fits one SMS in English and two in Urdu, even with long names', () => {
    const long = 'Muhammad Abdul Rahman Siddiqui Qureshi'
    expect(smsText(false, { job: { ...job, trade: 'ac_technician', other: long }, name: long, place: at, source: 'device' }).length).toBeLessThanOrEqual(160)
    expect(smsText(true, { job: { ...job, trade: 'ac_technician', other: long }, name: long, place: at, source: 'job' }).length).toBeLessThanOrEqual(134)
  })

  it('builds an sms: link both Android and iOS open, with the text encoded', () => {
    const href = smsHref('+923001234567', 'Help & come: https://maps.google.com/?q=1,2')
    expect(href).toBe('sms:+923001234567?&body=Help%20%26%20come%3A%20https%3A%2F%2Fmaps.google.com%2F%3Fq%3D1%2C2')
    expect(decodeURIComponent(href.split('body=')[1])).toBe('Help & come: https://maps.google.com/?q=1,2')
  })
})
