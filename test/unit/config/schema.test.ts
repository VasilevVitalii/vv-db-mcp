import { describe, it, expect } from 'vitest'
import { configSchema } from '../../../src/config/schema.js'

describe('configSchema', () => {
  const pg = { kind: 'pg', name: 'db1', host: 'h', database: 'd', user: 'u', password: 'p' }

  it('валидный pg проходит', () => {
    expect(configSchema.safeParse({ connections: [pg] }).success).toBe(true)
  })

  it('пустой connections → ошибка', () => {
    expect(configSchema.safeParse({ connections: [] }).success).toBe(false)
  })

  it('порт вне диапазона → ошибка', () => {
    const r = configSchema.safeParse({ connections: [{ ...pg, port: 70000 }] })
    expect(r.success).toBe(false)
  })

  it('неизвестный kind → ошибка', () => {
    const r = configSchema.safeParse({ connections: [{ ...pg, kind: 'bogus' }] })
    expect(r.success).toBe(false)
  })

  it('name не по формату → ошибка', () => {
    const r = configSchema.safeParse({ connections: [{ ...pg, name: '1bad name!' }] })
    expect(r.success).toBe(false)
  })

  it('неизвестное поле в подключении → ошибка (strict)', () => {
    const r = configSchema.safeParse({ connections: [{ ...pg, limits: { maxRows: 42 } }] })
    expect(r.success).toBe(false)
  })
})
