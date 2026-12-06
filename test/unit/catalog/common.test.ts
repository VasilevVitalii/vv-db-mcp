import { describe, it, expect } from 'vitest'
import { matchesFilter, applyLimit } from '../../../src/catalog/common.js'

describe('matchesFilter', () => {
  it('регистронезависимая подстрока', () => {
    expect(matchesFilter('FooBar', 'foob')).toBe(true)
    expect(matchesFilter('FooBar', 'zzz')).toBe(false)
    expect(matchesFilter('FooBar')).toBe(true)
  })
})

describe('applyLimit', () => {
  it('обрезает и отмечает truncation', () => {
    expect(applyLimit([1, 2, 3], 2)).toEqual({ items: [1, 2], truncated: true })
    expect(applyLimit([1], 2)).toEqual({ items: [1], truncated: false })
  })
})
