import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { DbConnection } from 'vv-db-connection'
import { runSql } from '../../src/exec/run.js'
import { ToolFailure, toToolError, formatErrorText } from '../../src/errors/map.js'
import { buildHarness, connectAvailable, hasKind, type Harness } from './helpers.js'

describe.skipIf(!connectAvailable())('интеграционные: безопасность и отказоустойчивость', () => {
  let h: Harness
  const pg = () => h.entries.pg

  beforeAll(async () => {
    h = await buildHarness()
  })

  afterAll(async () => {
    await h.registry.closeAll()
  })

  it.skipIf(!hasKind('pg'))('недоступное подключение даёт ошибку без утечки пароля', async () => {
    const bad = new DbConnection({
      kind: 'pg',
      host: '127.0.0.1',
      port: 1,
      database: 'test',
      user: 'x',
      password: 'secretpw',
    })
    try {
      await expect(runSql(bad, 'SELECT 1', [], {})).rejects.toBeInstanceOf(ToolFailure)
      // живое подключение при этом доступно
      const ok = await runSql(pg()!.db, 'SELECT 1 AS n', [], { connection: 'pg' })
      expect(Number(ok.resultSets[0].rows[0].n)).toBe(1)
    } finally {
      await bad.close()
    }
  }, 15000)

  it.skipIf(!hasKind('pg'))('пароли не попадают в текст ошибки и list_connections', async () => {
    const passwords = h.passwords
    expect(passwords.length).toBeGreaterThan(0)

    // ошибка запроса на живом подключении
    let thrown: unknown
    try {
      await runSql(pg()!.db, 'SELECT * FROM vvdbmcp_definitely_missing', [], { connection: 'pg' })
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(ToolFailure)
    const text = formatErrorText(toToolError(thrown, passwords))
    for (const p of passwords) expect(text).not.toContain(p)

    // list_connections (данные, которые отдаёт инструмент) не содержит паролей
    const view = h.registry.list().map((e) => ({
      name: e.name, kind: e.kind, title: e.title, user: e.user, description: e.description,
    }))
    const json = JSON.stringify(view)
    for (const p of passwords) expect(json).not.toContain(p)
  })

  it.skipIf(!hasKind('pg'))('долгий запрос не обрывается таймаутом молчания', async () => {
    // Сервер не накладывает таймаута молчания: pg_sleep(2) отрабатывает до конца и возвращает строку.
    const r = await runSql(pg()!.db, 'SELECT pg_sleep(2) AS slept', [], { connection: 'pg' })
    expect(r.resultSets[0].rows).toHaveLength(1)
  }, 10000)

  it.skipIf(!hasKind('pg'))('aborted на pg', async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 200)
    try {
      await expect(
        runSql(pg()!.db, 'SELECT pg_sleep(5)', [], { connection: 'pg', signal: controller.signal }),
      ).rejects.toSatisfy((e: unknown) => (e as ToolFailure).toolError.error.kind === 'aborted')
    } finally {
      clearTimeout(timer)
    }
  })
})
