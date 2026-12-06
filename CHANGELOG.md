# Changelog

Формат базируется на [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/), версии — [SemVer](https://semver.org/lang/ru/).

## [3.0.0] — 2026-12-06

### Changed (breaking)

- **Каталог переехал на `db.meta.*`** из `vv-db-connection` (`^2.8.5`). Локальные адаптеры
  `src/catalog/{index,types,mssql,pg,ora,fb}.ts` удалены; catalog-инструменты делегируют
  `entry.db.meta.*`. `buildSampleSql` остался локально (`src/catalog/sample.ts`) — в `db.meta`
  его нет.
- **Все инструменты переименованы в camelCase** (имена совпадают с методами `db.meta`):

  | Было | Стало |
  | --- | --- |
  | `list_schemas` | `listSchemas` |
  | `list_tables` | `listTables` |
  | `list_views` | `listViews` |
  | `describe_table` | `describeTable` |
  | `list_foreign_keys` | `listForeignKeys` |
  | `list_indexes` | `listIndexes` |
  | `list_constraints` | `listConstraints` |
  | `list_routines` | `listRoutines` |
  | `list_triggers` | `listTriggers` |
  | `list_sequences` | `listSequences` |
  | `get_definition` | `getDdl` |
  | `sample_rows` | `listSampleRows` |
  | `execute_sql` | `execSql` |
  | `execute_transaction` | `execSqlInTran` |
  | `list_connections` | `listConnections` |

- **Контракт ошибок каталога** теперь из `db.meta`: `kind: 'query'` + `code` (`NO_SUCH_TABLE`,
  `AMBIGUOUS_OBJECT`) вместо прежних `not_found` / `ambiguous`. `getDdl` для несуществующего
  объекта возвращает `ok: true` с пустым массивом (не ошибку).
- **Параметры `out`/`inout`** в `execSql`/`execSqlInTran` теперь требуют поле `type`
  (discriminated union `TDbParam` в vv-db-connection 2.8.4+). Без `type` возвращается
  `invalid_argument`.

### Migration

Переименовать вызовы инструментов по таблице выше; при обработке ошибок каталога вместо
`kind === 'not_found'` / `kind === 'ambiguous'` различать по `code === 'NO_SUCH_TABLE'` /
`code === 'AMBIGUOUS_OBJECT'` (либо обрабатывать любой `ok: false` одинаково).

### Dependency

- `vv-db-connection`: `^2.0.0` → `^2.8.5`.
