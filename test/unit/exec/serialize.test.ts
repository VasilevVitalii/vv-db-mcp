import { describe, it, expect } from 'vitest'
import { serializeValue, serializeRow } from '../../../src/exec/serialize.js'

describe('serializeValue', () => {
  it('null/undefined → null', () => {
    expect(serializeValue(null)).toBeNull()
    expect(serializeValue(undefined)).toBeNull()
  })

  it('bigint → строка', () => {
    expect(serializeValue(123n)).toBe('123')
  })

  it('NaN/Infinity → строки', () => {
    expect(serializeValue(NaN)).toBe('NaN')
    expect(serializeValue(Infinity)).toBe('Infinity')
    expect(serializeValue(-Infinity)).toBe('-Infinity')
  })

  it('number/boolean прозрачно', () => {
    expect(serializeValue(42)).toBe(42)
    expect(serializeValue(3.14)).toBe(3.14)
    expect(serializeValue(true)).toBe(true)
  })

  it('строка — как есть (без обрезки)', () => {
    expect(serializeValue('abc')).toBe('abc')
    expect(serializeValue('abcdefghijklmnop')).toBe('abcdefghijklmnop')
  })

  it('валидный Date → ISO', () => {
    const d = new Date('2024-01-01T00:00:00.000Z')
    expect(serializeValue(d)).toBe('2024-01-01T00:00:00.000Z')
  })

  it('невалидный Date → null', () => {
    expect(serializeValue(new Date('nope'))).toBeNull()
  })

  it('Uint8Array → { $base64, bytes } (полный буфер)', () => {
    expect(serializeValue(new Uint8Array([1, 2, 3, 4, 5, 6]))).toEqual({ $base64: 'AQIDBAUG', bytes: 6 })
    expect(serializeValue(new Uint8Array([1, 2, 3]))).toEqual({ $base64: 'AQID', bytes: 3 })
  })

  it('массив — рекурсивно', () => {
    expect(serializeValue([1n, 'x'])).toEqual(['1', 'x'])
  })

  it('объект — рекурсивно', () => {
    expect(serializeValue({ a: 1n, b: null })).toEqual({ a: '1', b: null })
  })

  it('Map → объект', () => {
    expect(serializeValue(new Map<string, unknown>([['a', 1n], ['b', 'x']]))).toEqual({ a: '1', b: 'x' })
  })

  it('Set → массив', () => {
    expect(serializeValue(new Set([1n, 'x']))).toEqual(['1', 'x'])
  })

  it('объект с toJSON — сериализуется через него', () => {
    const v = { toJSON: () => 'decoded' }
    expect(serializeValue(v)).toBe('decoded')
  })

  it('циклическая ссылка → [Circular]', () => {
    const a: Record<string, unknown> = {}
    a.self = a
    const out = serializeValue(a) as Record<string, unknown>
    expect(out.self).toBe('[Circular]')
  })
})

describe('serializeRow', () => {
  it('сериализует каждое значение строки', () => {
    const out = serializeRow({ id: 1n, name: 'abc' })
    expect(out).toEqual({ id: '1', name: 'abc' })
  })
})
