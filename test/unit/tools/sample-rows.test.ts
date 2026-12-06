import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { DbConnection, TDbStreamEvent } from 'vv-db-connection'
import type { ConnectionRegistry, Entry } from '../../../src/connections/registry.js'
import type { ToolCtx } from '../../../src/tools/define.js'
import { sampleRowsTool } from '../../../src/tools/meta.js'

// Подменяем buildSampleSql (детерминированный), чтобы перехватывать аргументы,
// и db.meta.describeTable (реальный каталог живёт в vv-db-connection).
const holders = vi.hoisted(() => ({
  desc: null as unknown,
  sampleOpts: null as { schema: string | null; table: string; columns: string[]; limit: number } | null,
}))

vi.mock('../../../src/catalog/sample.js', () => ({
  buildSampleSql: (_kind: string, o: { schema: string | null; table: string; columns: string[]; limit: number }) => {
    holders.sampleOpts = o
    const cols = o.columns.length > 0 ? o.columns.join(', ') : '*'
    return `SELECT ${cols} FROM ${o.table} LIMIT ${o.limit}`
  },
}))

function makeDb(rowCount: number, onSql?: (sql: string) => void): DbConnection {
  return {
    execStream: async (sql: string, _params: unknown[], cb: (ev: TDbStreamEvent) => void) => {
      onSql?.(sql)
      cb({ kind: 'schema', schema: [{ name: 'ID', kind: 'int' }] } as TDbStreamEvent)
      for (let i = 0; i < rowCount; i++) cb({ kind: 'row', row: { ID: i } } as TDbStreamEvent)
      cb({ kind: 'finish' } as TDbStreamEvent)
    },
    meta: {
      describeTable: async () => ({ ok: true, result: holders.desc }),
    },
  } as unknown as DbConnection
}

function makeEntry(db: DbConnection): Entry {
  return { name: 'c', kind: 'pg', db, title: 'T', user: 'u' }
}

function makeCtx(entry: Entry): ToolCtx {
  const registry = {
    get: (name: string) => {
      if (name !== entry.name) throw new Error(`unknown connection: ${name}`)
      return entry
    },
    list: () => [entry],
    secrets: [],
  } as unknown as ConnectionRegistry
  return { registry, log: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} } }
}

function makeDesc(columnNames: string[] = ['ID', 'NAME']): unknown {
  return {
    schema: 'public',
    name: 'T',
    objectType: 'table',
    comment: null,
    columns: columnNames.map((name, i) => ({
      position: i + 1,
      name,
      dataType: 'int',
      typeCategory: 'integer',
      length: null,
      precision: null,
      scale: null,
      nullable: false,
      defaultValue: null,
      isPrimaryKey: i === 0,
      comment: null,
    })),
    primaryKey: columnNames.slice(0, 1),
  }
}

const signal = new AbortController().signal

describe('listSampleRows', () => {
  beforeEach(() => {
    holders.sampleOpts = null
    holders.desc = makeDesc()
  })

  it('columns валидируются регистронезависимо; в SQL уходит каталожное имя', async () => {
    const entry = makeEntry(makeDb(1))
    const res = await sampleRowsTool.handler(
      { connection: 'c', table: 'T', columns: ['id'], limit: 10 },
      makeCtx(entry),
      signal,
    )
    expect(holders.sampleOpts?.columns).toEqual(['ID'])
    expect(res.rows).toHaveLength(1)
  })

  it('несуществующий столбец → invalid_argument с именем столбца', async () => {
    const entry = makeEntry(makeDb(1))
    let caught: unknown
    try {
      await sampleRowsTool.handler(
        { connection: 'c', table: 'T', columns: ['nope'], limit: 10 },
        makeCtx(entry),
        signal,
      )
    } catch (e) {
      caught = e
    }
    expect((caught as { kind?: string }).kind).toBe('invalid_argument')
    expect((caught as Error).message).toContain('nope')
  })

  it('truncated: запрос cap+1 строки, ответ обрезан до cap', async () => {
    const entry = makeEntry(makeDb(3))
    const res = await sampleRowsTool.handler(
      { connection: 'c', table: 'T', limit: 2 },
      makeCtx(entry),
      signal,
    )
    expect(holders.sampleOpts?.limit).toBe(3)
    expect(res.truncated).toBe(true)
    expect(res.rowCount).toBe(2)
    expect(res.rows).toHaveLength(2)
  })

  it('truncated=false, если строк не больше cap', async () => {
    const entry = makeEntry(makeDb(2))
    const res = await sampleRowsTool.handler(
      { connection: 'c', table: 'T', limit: 5 },
      makeCtx(entry),
      signal,
    )
    expect(res.truncated).toBe(false)
    expect(res.rowCount).toBe(2)
  })
})
