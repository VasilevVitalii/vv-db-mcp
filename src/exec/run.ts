import type { DbConnection, TDbError, TDbParam, TDbRes } from 'vv-db-connection'
import type { Column, Param, ResultSet } from '../tools/schemas.js'
import { throwDbError, ServerError } from '../errors/map.js'
import { toDbParams } from './params.js'
import { serializeRow } from './serialize.js'
import { linkSignals } from './abort.js'
import { firstStatementIsWrite, tailHasWrite } from './classify.js'

export interface RunSqlOpts {
  connection?: string
  signal?: AbortSignal
}

export interface SqlResult {
  resultSets: ResultSet[]
  outParams?: Record<string, unknown>
  warnings?: string[]
  elapsedMs: number
}

export interface RunTxOpts {
  connection?: string
  signal?: AbortSignal
}

export interface TxStatement {
  sql: string
  params: Param[]
}

export interface TxStatementResult {
  index: number
  rows: Record<string, unknown>[]
  rowCount: number
  truncated: boolean
  rowsAffected?: number
  outParams?: Record<string, unknown>
  implicitResults?: ResultSet[]
}

export interface TxResult {
  committed: true
  statements: TxStatementResult[]
  warnings?: string[]
  elapsedMs: number
}

function toColumn(c: { name: string; kind: string; len?: number; scale?: number; precision?: number }): Column {
  const col: Column = { name: c.name, type: c.kind }
  if (c.len !== undefined) col.length = c.len
  if (c.precision !== undefined) col.precision = c.precision
  if (c.scale !== undefined) col.scale = c.scale
  return col
}

/** Признаки потери соединения по драйверному коду (раздел 7.3 ТЗ). */
function isTxConnectionLost(code?: string): boolean {
  if (!code) return false
  if (code === 'COMMIT_TIMEOUT' || code === 'FB_CONN_LOST') return true
  if (/^08/.test(code)) return true // pg SQLSTATE class 08 — connection exception
  if (/^57P0[123]$/.test(code)) return true // pg admin_shutdown / crash_shutdown / cannot_connect_now
  if (/^NJS-(500|501|509|521)$/.test(code)) return true // oracledb Net layer: соединение закрыто/потеряно (без bind/config/TLS-кодов)
  if (/^ORA-0311[345]$/.test(code) || code === 'ORA-12170') return true // oracle end-of-file / network timeout
  // tedious сетевые коды (потеря связи), без ELOGIN/EREQUEST (auth/протокол — не обрыв)
  if (/^E(SOCKET|CONNRESET|CONNREFUSED|TIMEOUT|CONNABORTED|NETUNREACH|HOSTUNREACH|NOTFOUND|CONNCLOSED)$/.test(code)) return true
  return false
}

/** outcomeUnknown для транзакции: COMMIT-таймер, aborted, потеря связи при commit. */
function computeTxOutcome(err: TDbError): boolean {
  if (err.code === 'COMMIT_TIMEOUT') return true
  if (err.kind === 'aborted') return true
  if (err.kind === 'tx' && isTxConnectionLost(err.code)) return true
  return false
}

export async function runSql(
  db: DbConnection,
  sql: string,
  params: Param[],
  opts: RunSqlOpts,
): Promise<SqlResult> {
  const start = Date.now()
  const dbParams = toDbParams(params)
  const controller = new AbortController()
  const unlink = opts.signal ? linkSignals(opts.signal, controller) : undefined

  const sets: ResultSet[] = []
  let cur: ResultSet | null = null
  let outParams: Record<string, unknown> | undefined
  let finishError: TDbError | undefined

  const newSet = (): ResultSet => ({ columns: [], rows: [], rowCount: 0, truncated: false })

  try {
    // Таймауты молчания намеренно не задаются (firstDataTimeoutMs/idleTimeoutMs = 0 —
    // «без дедлайна»): запрос выполняется до завершения, ограничения по времени/правам
    // накладываются на стороне СУБД (statement_timeout и т.п.). Отмена — только по сигналу
    // клиента (AbortSignal из MCP-протокола).
    await db.execStream(
      sql,
      dbParams,
      (ev) => {
        switch (ev.kind) {
          case 'schema':
            cur = { columns: ev.schema.map(toColumn), rows: [], rowCount: 0, truncated: false }
            sets.push(cur)
            break
          case 'row':
            if (!cur) {
              cur = newSet()
              sets.push(cur)
            }
            cur.rows.push(serializeRow(ev.row))
            break
          case 'rowsAffected':
            if (!cur) {
              cur = newSet()
              sets.push(cur)
            }
            cur.rowsAffected = ev.count
            break
          case 'outParams':
            outParams = serializeRow(ev.params)
            break
          case 'finish':
            if (ev.error) finishError = ev.error
            break
        }
      },
      { signal: controller.signal, firstDataTimeoutMs: 0, idleTimeoutMs: 0 },
    )
  } finally {
    unlink?.()
  }

  for (const s of sets) s.rowCount = s.rows.length

  if (finishError) {
    const outcomeUnknown =
      (finishError.kind === 'timeout' || finishError.kind === 'aborted') &&
      (firstStatementIsWrite(sql) || tailHasWrite(sql))
    throwDbError(finishError, { connection: opts.connection, outcomeUnknown: outcomeUnknown || undefined })
  }

  return {
    resultSets: sets,
    outParams,
    elapsedMs: Date.now() - start,
  }
}

function toResultSet(res: TDbRes): ResultSet {
  const set: ResultSet = {
    columns: res.schema.map(toColumn),
    rows: res.rows.map((r) => serializeRow(r)),
    rowCount: 0,
    truncated: false,
  }
  set.rowCount = set.rows.length
  if (res.rowsAffected !== undefined) set.rowsAffected = res.rowsAffected
  return set
}

export async function runTx(
  db: DbConnection,
  statements: TxStatement[],
  opts: RunTxOpts,
): Promise<TxResult> {
  const start = Date.now()
  let currentIndex = -1

  // Параметры преобразуем до открытия транзакции: ошибка валидации (дата, base64,
  // bigint) должна вернуться как invalid_argument со своим statementIndex, а не
  // всплыть внутри колбэка драйвера, где она переупаковывается в 'tx' и теряет
  // признак неверного аргумента (BEGIN при этом открывается и откатывается впустую).
  const prepared: Array<{ sql: string; params: TDbParam[] }> = []
  for (let i = 0; i < statements.length; i++) {
    try {
      prepared.push({ sql: statements[i].sql, params: toDbParams(statements[i].params) })
    } catch (e) {
      if (e instanceof ServerError && e.kind === 'invalid_argument') {
        throw new ServerError(e.kind, e.message, { statementIndex: i })
      }
      throw e
    }
  }

  const result = await db.execTxDynamic(
    async (exec, _signal) => {
      const out: TxStatementResult[] = []
      for (let i = 0; i < prepared.length; i++) {
        currentIndex = i
        const stmt = prepared[i]
        // При отмене (клиент) exec() бросает структурированный abortError.
        // computeTxOutcome помечает исход неоднозначным только в реально неоднозначных
        // случаях (aborted, COMMIT_TIMEOUT, потеря связи при commit). Бросать здесь
        // bare Error нельзя — драйвер пометил бы его kind 'tx' и отмена потеряла бы признак.
        const r = await exec(stmt.sql, stmt.params)
        const rows = r.rows.map((row) => serializeRow(row))
        const item: TxStatementResult = {
          index: i,
          rows,
          rowCount: rows.length,
          truncated: false,
        }
        if (r.rowsAffected !== undefined) item.rowsAffected = r.rowsAffected
        if (r.outParams !== undefined) item.outParams = serializeRow(r.outParams)
        if (r.implicitResults && r.implicitResults.length > 0) {
          item.implicitResults = r.implicitResults.map((res) => toResultSet(res))
        }
        out.push(item)
      }
      return { committed: true as const, statements: out }
    },
    { signal: opts.signal },
  )

  if (!result.ok) {
    const err = result.error
    const statementIndex = (err.kind === 'query' || err.kind === 'user') && currentIndex >= 0 ? currentIndex : undefined
    throwDbError(err, {
      connection: opts.connection,
      statementIndex,
      outcomeUnknown: computeTxOutcome(err) || undefined,
    })
  }

  const { committed, statements: resultStatements } = result.result
  return {
    committed,
    statements: resultStatements,
    elapsedMs: Date.now() - start,
  }
}
