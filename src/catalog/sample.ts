import type { TDbKind } from 'vv-db-connection'

/** Экранирование идентификатора по диалекту (раздел 6.16 ТЗ). */
export function quoteIdentifier(kind: TDbKind, name: string): string {
  if (kind === 'mssql') return `[${name.replace(/]/g, ']]')}]`
  return `"${name.replace(/"/g, '""')}"`
}

export interface SampleSqlOpts {
  schema: string | null
  table: string
  columns: string[]
  limit: number
}

/**
 * Строит SELECT первых N строк на диалекте СУБД (раздел 6.16 ТЗ):
 * MSSQL TOP, PostgreSQL LIMIT, Oracle FETCH FIRST, Firebird FIRST.
 * Имена столбцов и объекта экранируются; `columns: []` означает `*`.
 */
export function buildSampleSql(kind: TDbKind, o: SampleSqlOpts): string {
  const cols = o.columns.length > 0 ? o.columns.map((c) => quoteIdentifier(kind, c)).join(', ') : '*'
  const qual = o.schema
    ? `${quoteIdentifier(kind, o.schema)}.${quoteIdentifier(kind, o.table)}`
    : quoteIdentifier(kind, o.table)
  switch (kind) {
    case 'mssql':
      return `SELECT TOP (${o.limit}) ${cols} FROM ${qual}`
    case 'pg':
      return `SELECT ${cols} FROM ${qual} LIMIT ${o.limit}`
    case 'ora':
      return `SELECT ${cols} FROM ${qual} FETCH FIRST ${o.limit} ROWS ONLY`
    case 'fb':
      return `SELECT FIRST ${o.limit} ${cols} FROM ${qual}`
  }
}
