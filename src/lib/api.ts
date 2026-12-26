// REST client for the contract in docs/2-TRD.md. Every call goes to /api on the same site.
import type { AdminCheck, CheckReason, EmergencyContact, Job, JobStatus, Message, OnboardAnswer, OnboardField, OwnCheck, PendingCheck, Place, PriceRange, Problem, RatingParts, Review, SosAck, SosAlert, SosAlerts, Trade, Urgency, User, WorkerCard, WorkerDetail } from '../contract'
import { idToken } from './firebase'

export type Me = { user: User; worker: WorkerCard | null }
export type WorkerProfileInput = {
  name: string; trade: Trade; skills: string[]; years_exp: number | null; area: string | null
  lat: number | null; lng: number | null; intro_audio_url: string | null
  team_size?: number | null // left out or null: the stored size stays
}
export type NewJob = { worker_id: number; trade: Trade; description: string; urgency: Urgency; lat: number; lng: number; photo_url?: string; days?: number }

export class ApiError extends Error {
  status: number
  /** The API's error code, e.g. `worker_busy`, `no_session`, `rate_limited`. */
  code?: string
  constructor(status: number, message: string, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}
export const isWorkerBusy = (e: unknown) => e instanceof ApiError && (e.code ?? e.message) === 'worker_busy'

/** Sends the request with the sign-in token; an error answer throws ApiError. `quiet` skips the announcements (the SOS report, which has its own status line and retries). */
async function send(method: string, path: string, body?: unknown, quiet = false): Promise<Response> {
  const isForm = body instanceof FormData
  const token = await idToken()
  // A failed action (not a background refresh) is announced so the person is told why; see lib/errors.ts.
  const announce = (e: unknown) => { if (method !== 'GET' && !quiet) window.dispatchEvent(new CustomEvent('karigar:error', { detail: e })) }
  const res = await fetch('/api' + path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  }).catch((e: unknown) => { announce(e); throw e })
  if (!res.ok) {
    // The API answers errors as {"error": code, "message": text}.
    const e = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    // Signed out or expired: session.ts clears the stored user, which sends the visitor to sign-in.
    if (res.status === 401 && !quiet) window.dispatchEvent(new Event('karigar:signed-out'))
    const err = new ApiError(res.status, e.message ?? res.statusText, e.error)
    if (res.status !== 401) announce(err) // a 401 already sends the visitor to sign-in
    throw err
  }
  return res
}

const http = async <T>(method: string, path: string, body?: unknown, quiet = false): Promise<T> => {
  const res = await send(method, path, body, quiet)
  return (res.status === 204 ? null : res.json()) as Promise<T>
}

const form = (fields: Record<string, string | Blob | undefined>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.append(k, v)
  return f
}

export const api = {
  session: (role: Exclude<User['role'], 'admin'>) => http<Me>('POST', '/auth/session', { role }),
  me: () => http<Me>('GET', '/me'),
  onboard: (audio: Blob, field: OnboardField) => http<OnboardAnswer>('POST', '/workers/onboard', form({ audio, field })),
  saveWorker: (p: WorkerProfileInput) => http<WorkerCard>('PUT', '/workers/me', p),
  setOnline: (is_online: boolean) => http<WorkerCard>('PUT', '/workers/me/online', { is_online }),
  listWorkers: (q: { trade: Trade; lat: number; lng: number; radius_km: number; teams?: boolean }) =>
    http<WorkerCard[]>('GET', `/workers?trade=${q.trade}&lat=${q.lat}&lng=${q.lng}&radius_km=${q.radius_km}${q.teams ? '&team=1' : ''}`),
  getWorker: (id: number) => http<WorkerDetail>('GET', `/workers/${id}`),
  analyzeProblem: (p: { text?: string; audio?: Blob; photo?: Blob }) => http<Problem>('POST', '/problems', form(p)),
  createJob: (j: NewJob) => http<Job>('POST', '/jobs', j),
  listJobs: () => http<Job[]>('GET', '/jobs'),
  getJob: (id: number) => http<{ job: Job; messages: Message[]; price_range: PriceRange }>('GET', `/jobs/${id}`),
  sendText: (jobId: number, body: string) => http<Message>('POST', `/jobs/${jobId}/messages`, { kind: 'text', body }),
  sendOffer: (jobId: number, offer_price: number) => http<Message>('POST', `/jobs/${jobId}/messages`, { kind: 'offer', offer_price }),
  sendVoice: (jobId: number, audio: Blob) => http<Message>('POST', `/jobs/${jobId}/messages`, form({ audio })),
  acceptOffer: (jobId: number, messageId: number) => http<Job>('POST', `/jobs/${jobId}/offers/${messageId}/accept`),
  rejectOffer: (jobId: number, messageId: number) => http<Message>('POST', `/jobs/${jobId}/offers/${messageId}/reject`),
  setStatus: (jobId: number, status: Exclude<JobStatus, 'requested' | 'confirmed' | 'in_progress'>) => http<Job>('POST', `/jobs/${jobId}/status`, { status }),
  /** The worker starts the job with the 4-digit code the customer tells them. */
  startJob: (jobId: number, code: string) => http<Job>('POST', `/jobs/${jobId}/status`, { status: 'in_progress', code }),
  review: (jobId: number, r: RatingParts & { body?: string; audio?: Blob }) =>
    http<Review>('POST', `/jobs/${jobId}/review`, form({
      quality: String(r.quality), punctuality: String(r.punctuality), price: String(r.price), body: r.body, audio: r.audio,
    })),
  myCheck: () => http<OwnCheck>('GET', '/workers/me/verification'),
  /** cnic: the 13 digits; photo: one picture of the card front (JPEG, PNG or WebP, up to 8 MB). */
  submitCheck: (cnic: string, photo: Blob) => http<OwnCheck>('POST', '/workers/me/verification', form({ cnic, photo })),
  pendingChecks: () => http<PendingCheck[]>('GET', '/admin/identity-checks'),
  getCheck: (workerId: number) => http<AdminCheck>('GET', `/admin/identity-checks/${workerId}`),
  /** The card photo needs the sign-in token, so it is fetched here and shown from a blob: URL. */
  checkPhoto: async (workerId: number) => (await send('GET', `/admin/identity-checks/${workerId}/photo`)).blob(),
  decideCheck: (workerId: number, decision: 'verified' | 'rejected', reason?: CheckReason) =>
    http<AdminCheck>('POST', `/admin/identity-checks/${workerId}/decision`, { decision, reason }),
  /** The usual price for a trade picked by hand (a classified problem brings its own). */
  priceRange: (trade: Trade) => http<PriceRange>('GET', `/price-range?trade=${trade}`),
  myContact: () => http<EmergencyContact | null>('GET', '/me/emergency-contact'),
  saveContact: (c: EmergencyContact) => http<EmergencyContact>('PUT', '/me/emergency-contact', c),
  removeContact: () => http<null>('DELETE', '/me/emergency-contact'),
  raiseSos: (jobId: number, at: Place | null) => http<SosAck>('POST', `/jobs/${jobId}/sos`, at ?? {}, true),
  sosAlerts: () => http<SosAlerts>('GET', '/admin/sos'),
  handleSos: (id: number, note: string) => http<SosAlert>('POST', `/admin/sos/${id}/handle`, { note }),
}
