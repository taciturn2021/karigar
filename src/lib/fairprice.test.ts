import { describe, expect, it } from 'vitest'
import { fairPrice, verdict } from './fairprice'

describe('fair price', () => {
  const range = { low: 1200, high: 2000, sample: 9 }

  it('verdict: the ends of the range count as within', () => {
    expect(verdict(1199, range)).toBe('below')
    expect(verdict(1200, range)).toBe('within')
    expect(verdict(1600, range)).toBe('within')
    expect(verdict(2000, range)).toBe('within')
    expect(verdict(2001, range)).toBe('above')
    expect(verdict(1500, { low: 1500, high: 1500, sample: 3 })).toBe('within')
  })

  it('fairPrice: the middle, rounded to the nearest 50', () => {
    expect(fairPrice(range)).toBe(1600)
    expect(fairPrice({ low: 1200, high: 1850, sample: 3 })).toBe(1550) // 1525 rounds up
    expect(fairPrice({ low: 700, high: 800, sample: 3 })).toBe(750)
    expect(fairPrice({ low: 1000, high: 1150, sample: 3 })).toBe(1100) // 1075 rounds up
  })
})
