import type { IconName } from '../components/Icon'
import type { CheckReason, JobStatus, Trade, Urgency } from '../contract'

export const TRADES: Record<Trade, { icon: IconName; en: string; ur: string; blurb: string; blurbUr: string }> = {
  electrician: { icon: 'Zap', en: 'Electrician', ur: 'الیکٹریشن', blurb: 'Lights, switches & wiring', blurbUr: 'لائٹ، سوئچ اور وائرنگ' },
  plumber: { icon: 'Droplets', en: 'Plumber', ur: 'پلمبر', blurb: 'Leaks, taps & pipes', blurbUr: 'لیکیج، نل اور پائپ' },
  ac_technician: { icon: 'Snowflake', en: 'AC technician', ur: 'اے سی ٹیکنیشن', blurb: 'Cooling, cleaning & care', blurbUr: 'ٹھنڈک، صفائی اور سروس' },
  carpenter: { icon: 'Hammer', en: 'Carpenter', ur: 'کارپینٹر', blurb: 'Doors, furniture & fittings', blurbUr: 'دروازے، فرنیچر اور فٹنگ' },
  mechanic: { icon: 'Wrench', en: 'Mechanic', ur: 'مکینک', blurb: 'Everyday mechanical repairs', blurbUr: 'گاڑی اور بائیک کی مرمت' },
}
export const TRADE_KEYS = Object.keys(TRADES) as Trade[]

export const URGENCY: Record<Urgency, { en: string; ur: string }> = {
  now: { en: 'Now', ur: 'ابھی' },
  today: { en: 'Today', ur: 'آج' },
  flexible: { en: 'Flexible', ur: 'کبھی بھی' },
}

export const STATUS: Record<JobStatus, { en: string; ur: string; tone: 'warning' | 'success' | 'error' }> = {
  requested: { en: 'Requested', ur: 'درخواست', tone: 'warning' },
  confirmed: { en: 'Confirmed', ur: 'پکا', tone: 'success' },
  in_progress: { en: 'In progress', ur: 'جاری', tone: 'success' },
  completed: { en: 'Completed', ur: 'مکمل', tone: 'success' },
  cancelled: { en: 'Cancelled', ur: 'منسوخ', tone: 'error' },
}

export const TAGS: Record<string, string> = { on_time: 'On time', fair_price: 'Fair price', clean_work: 'Clean work', polite: 'Polite' }
export const TAGS_UR: Record<string, string> = { on_time: 'وقت پر', fair_price: 'مناسب قیمت', clean_work: 'صاف کام', polite: 'خوش اخلاق' }

/** Why an identity check was not accepted: the admin picks one, the worker reads it. */
export const CHECK_REASONS: Record<CheckReason, [en: string, ur: string]> = {
  photo_unclear: ['The photo is not clear', 'تصویر صاف نہیں'],
  number_mismatch: ['The number does not match the card', 'نمبر کارڈ سے نہیں ملتا'],
  not_cnic: ['This is not a CNIC', 'یہ شناختی کارڈ نہیں'],
}

export const rupees = (n: number) => 'Rs ' + n.toLocaleString('en-PK')
/** A multi-day price in words: the daily rate, the days and the total. */
export const perDay = (t: (en: string, ur: string) => string, price: number, days: number) =>
  t(`${rupees(price)} per day × ${days} days = ${rupees(price * days)}`, `${rupees(price)} روزانہ × ${days} دن = ${rupees(price * days)}`)
export const initials = (name: string) => name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase()
export const km = (d: number | null) => (d === null ? null : `${d.toFixed(1)} km`)
export const isActive = (s: JobStatus) => s === 'requested' || s === 'confirmed' || s === 'in_progress'
