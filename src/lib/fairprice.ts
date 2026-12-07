// Fair price: where an offered price sits against the trade's usual range (25th to 75th
// percentile of completed jobs, from the API's price_range).
import type { PriceRange } from '../contract'

export type Verdict = 'below' | 'within' | 'above'
type Range = NonNullable<PriceRange>

/** Below, within or above the usual range; a price equal to either end counts as within. */
export function verdict(price: number, range: Range): Verdict {
  return price < range.low ? 'below' : price > range.high ? 'above' : 'within'
}

/** The middle of the range, rounded to the nearest 50 rupees. */
export const fairPrice = (range: Range) => Math.round((range.low + range.high) / 2 / 50) * 50
