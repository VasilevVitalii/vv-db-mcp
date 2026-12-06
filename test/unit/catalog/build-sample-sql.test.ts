import { describe, it, expect } from 'vitest'
import { buildSampleSql, quoteIdentifier } from '../../../src/catalog/sample.js'

describe('quoteIdentifier', () => {
  it('mssql — квадратные скобки с экранированием ]', () => {
    expect(quoteIdentifier('mssql', 'abc')).toBe('[abc]')
    expect(quoteIdentifier('mssql', 'a]b')).toBe('[a]]b]')
  })

  it('остальные — двойные кавычки с экранированием "', () => {
    for (const kind of ['pg', 'ora', 'fb'] as const) {
      expect(quoteIdentifier(kind, 'abc')).toBe('"abc"')
      expect(quoteIdentifier(kind, 'a"b')).toBe('"a""b"')
    }
  })
})

describe('buildSampleSql', () => {
  it('mssql — TOP (N), []-квотирование, schema', () => {
    expect(buildSampleSql('mssql', { schema: 'dbo', table: 'T', columns: [], limit: 10 })).toBe(
      'SELECT TOP (10) * FROM [dbo].[T]',
    )
    expect(buildSampleSql('mssql', { schema: null, table: 'T', columns: ['a', 'b'], limit: 5 })).toBe(
      'SELECT TOP (5) [a], [b] FROM [T]',
    )
  })

  it('pg — LIMIT, "-квотирование', () => {
    expect(buildSampleSql('pg', { schema: 'public', table: 'T', columns: [], limit: 10 })).toBe(
      'SELECT * FROM "public"."T" LIMIT 10',
    )
    expect(buildSampleSql('pg', { schema: null, table: 'T', columns: ['a'], limit: 3 })).toBe(
      'SELECT "a" FROM "T" LIMIT 3',
    )
  })

  it('ora — FETCH FIRST', () => {
    expect(buildSampleSql('ora', { schema: 'SC', table: 'T', columns: [], limit: 10 })).toBe(
      'SELECT * FROM "SC"."T" FETCH FIRST 10 ROWS ONLY',
    )
  })

  it('fb — FIRST, schema игнорируется', () => {
    expect(buildSampleSql('fb', { schema: null, table: 'T', columns: [], limit: 10 })).toBe(
      'SELECT FIRST 10 * FROM "T"',
    )
    expect(buildSampleSql('fb', { schema: null, table: 'T', columns: ['a'], limit: 5 })).toBe(
      'SELECT FIRST 5 "a" FROM "T"',
    )
  })
})
