import { z } from 'zod'
import type { TDbKind, TResult, TDbError } from 'vv-db-connection'
import { defineTool, getEntry, READ_ANNOTATIONS } from './define.js'
import { connSchema, schemaParamSchema, filterParamSchema, limitSchema, warningsSchema, columnSchema } from './schemas.js'
import { buildSampleSql } from '../catalog/sample.js'
import { matchesFilter, applyLimit } from '../catalog/common.js'
import { ServerError, throwDbError } from '../errors/map.js'
import { runSql } from '../exec/run.js'

// --- zod-схемы результатов каталога (раздел 6 ТЗ) ---
// Контракт повторяет типы db.meta из vv-db-connection (additive-расширение):
// поля, отсутствующие у конкретной СУБД, опциональны и в ответ не попадают.

const tableRefSchema = z.object({
  schema: z.string().nullable(),
  name: z.string(),
  comment: z.string().nullable(),
})

const typeCategorySchema = z.enum([
  'integer',
  'decimal',
  'float',
  'string',
  'binary',
  'boolean',
  'date',
  'time',
  'timestamp',
  'other',
] as const)

const columnInfoSchema = z.object({
  position: z.number().int(),
  name: z.string(),
  dataType: z.string(),
  typeCategory: typeCategorySchema,
  length: z.number().int().nullable(),
  charUsed: z.enum(['B', 'C'] as const).optional(),
  precision: z.number().int().nullable(),
  scale: z.number().int().nullable(),
  nullable: z.boolean(),
  defaultValue: z.string().nullable(),
  isPrimaryKey: z.boolean(),
  comment: z.string().nullable(),
})

const referentialActionSchema = z.enum(['NO ACTION', 'CASCADE', 'SET NULL', 'SET DEFAULT', 'RESTRICT'] as const)

const foreignKeySchema = z.object({
  name: z.string(),
  schema: z.string().nullable(),
  table: z.string(),
  columns: z.array(z.string()),
  referencedSchema: z.string().nullable(),
  referencedTable: z.string(),
  referencedColumns: z.array(z.string()),
  onDelete: referentialActionSchema,
  onUpdate: referentialActionSchema,
  onDeleteColumns: z.array(z.string()).nullable().optional(),
})

const indexColumnSchema = z.object({
  name: z.string().nullable(),
  descending: z.boolean(),
  orderOrdinal: z.number().int().optional(),
})

const indexSchema = z.object({
  name: z.string(),
  schema: z.string().nullable().optional(),
  unique: z.boolean(),
  primary: z.boolean(),
  columns: z.array(indexColumnSchema),
  filtered: z.boolean().optional(),
  filterDefinition: z.string().nullable().optional(),
})

const constraintSchema = z.object({
  name: z.string(),
  type: z.enum(['primary_key', 'unique', 'check'] as const),
  columns: z.array(z.string()),
  expression: z.string().nullable(),
  schema: z.string().nullable().optional(),
})

const routineSchema = z.object({
  schema: z.string().nullable(),
  name: z.string(),
  kind: z.enum(['procedure', 'function'] as const),
  argTypes: z.array(z.string()).nullable(),
})

const triggerSchema = z.object({
  schema: z.string().nullable(),
  name: z.string(),
  table: z.string(),
  tableSchema: z.string().nullable(),
  column: z.string().nullable(),
  timing: z.enum(['before', 'after', 'instead_of', 'compound'] as const),
  events: z.array(z.enum(['insert', 'update', 'delete', 'truncate'] as const)),
  enabled: z.boolean(),
})

const sequenceSchema = z.object({
  schema: z.string().nullable(),
  name: z.string(),
})

const definitionSchema = z.object({
  schema: z.string().nullable(),
  name: z.string(),
  table: z.string().nullable(),
  objectType: z.enum(['view', 'procedure', 'function', 'trigger'] as const),
  definition: z.string().nullable(),
  definitionKind: z.enum(['full', 'body'] as const),
})

// --- общие хелперы meta-инструментов ---

/** Firebird не имеет схем: переданный schema — ошибка invalid_argument (раздел 4.1). */
function assertSchemaAllowed(kind: TDbKind, schema: string | undefined): void {
  if (kind === 'fb' && schema !== undefined) {
    throw new ServerError('invalid_argument', 'Firebird не имеет схем; параметр schema недопустим')
  }
}

/**
 * Выполняет метод db.meta и пробрасывает ошибку TResult как ToolError.
 * db.meta возвращает ошибку выполнения каталога как `{ ok: false, error }`,
 * консистентно с exec; здесь она превращается в throw с указанием подключения.
 */
async function callMeta<T>(p: Promise<TResult<T, TDbError>>, connection: string): Promise<T> {
  const r = await p
  if (!r.ok) throwDbError(r.error, { connection })
  return r.result
}

/** nameContains-фильтр + limit/truncated. Сортировку выполняет db.meta. */
function filterLimit<T extends { name: string }>(
  items: T[],
  nameContains: string | undefined,
  limit: number,
): { items: T[]; truncated: boolean } {
  const filtered = items.filter((i) => matchesFilter(i.name, nameContains))
  return applyLimit(filtered, limit)
}

// --- 6.6 listSchemas ---

export const listSchemasTool = defineTool({
  name: 'listSchemas',
  title: 'listSchemas',
  description:
    'Схемы подключения (несистемные): MSSQL schema, PostgreSQL schema, Oracle owner. ' +
    'Возвращаются все несистемные схемы. На Firebird схем нет: возвращается пустой список и warnings ["Firebird не имеет схем"].',
  input: z.strictObject({ connection: connSchema }),
  output: z.object({
    ok: z.literal(true),
    schemas: z.array(z.string()),
    warnings: warningsSchema.optional(),
  }),
  annotations: READ_ANNOTATIONS,
  handler: async (args, ctx, signal) => {
    const entry = getEntry(ctx, args.connection)
    const schemas = await callMeta(entry.db.meta.listSchemas({ signal }), entry.name)
    const warnings = entry.kind === 'fb' ? ['Firebird не имеет схем'] : undefined
    return { ok: true as const, schemas, ...(warnings !== undefined ? { warnings } : {}) }
  },
})

// --- 6.7 listTables / listViews ---

const listRelationInput = z.strictObject({
  connection: connSchema,
  schema: schemaParamSchema.optional(),
  nameContains: filterParamSchema.optional(),
  limit: limitSchema,
})

function listRelationTool(opts: { name: 'listTables' | 'listViews'; field: 'tables' | 'views'; fn: 'listTables' | 'listViews' }) {
  return defineTool({
    name: opts.name,
    title: opts.name,
    description:
      opts.name === 'listTables'
        ? 'Базовые таблицы подключения (системные и материализованные объекты исключены). Сортировка по schema, затем name; nameContains — регистронезависимая подстрока.'
        : 'Представления подключения (системные исключены; в PostgreSQL также материализованные; материализованные представления Oracle не включены). Сортировка по schema, затем name; nameContains — регистронезависимая подстрока.',
    input: listRelationInput,
    output: z.object({
      ok: z.literal(true),
      truncated: z.boolean(),
      [opts.field]: z.array(tableRefSchema),
    }),
    annotations: READ_ANNOTATIONS,
    handler: async (args, ctx, signal) => {
      const entry = getEntry(ctx, args.connection)
      assertSchemaAllowed(entry.kind, args.schema)
      const refs = await callMeta(entry.db.meta[opts.fn]({ signal, schema: args.schema }), entry.name)
      const { items, truncated } = filterLimit(refs, args.nameContains, args.limit)
      return { ok: true as const, truncated, [opts.field]: items }
    },
  })
}

export const listTablesTool = listRelationTool({ name: 'listTables', field: 'tables', fn: 'listTables' })
export const listViewsTool = listRelationTool({ name: 'listViews', field: 'views', fn: 'listViews' })

// --- 6.8 describeTable ---

export const describeTableTool = defineTool({
  name: 'describeTable',
  title: 'describeTable',
  description:
    'Структура таблицы или представления: столбцы (позиция, тип, категория typeCategory, длина, точность, шкала, nullable, default, признак ПК, комментарий) и первичный ключ. ' +
    'typeCategory — единая классификация типов для переноса данных между СУБД (приложение B); массивы PostgreSQL классифицируются по типу элемента, а в dataType сохраняется суффикс [].',
  input: z.strictObject({
    connection: connSchema,
    table: z.string().min(1),
    schema: schemaParamSchema.optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    schema: z.string().nullable(),
    name: z.string(),
    objectType: z.enum(['table', 'view'] as const),
    comment: z.string().nullable(),
    columns: z.array(columnInfoSchema),
    primaryKey: z.array(z.string()),
  }),
  annotations: READ_ANNOTATIONS,
  handler: async (args, ctx, signal) => {
    const entry = getEntry(ctx, args.connection)
    assertSchemaAllowed(entry.kind, args.schema)
    const desc = await callMeta(
      entry.db.meta.describeTable({ signal, schema: args.schema ?? null, table: args.table }),
      entry.name,
    )
    return { ok: true as const, ...desc }
  },
})

// --- 6.9 listForeignKeys ---

export const listForeignKeysTool = defineTool({
  name: 'listForeignKeys',
  title: 'listForeignKeys',
  description:
    'Внешние ключи (связи между таблицами). Если указан table — ключи, где эта таблица дочерняя или родительская; каждая запись содержит обе стороны. ' +
    'schema сужает по любой из сторон. Многостолбцовые ключи — массивы columns ↔ referencedColumns в одинаковом порядке.',
  input: z.strictObject({
    connection: connSchema,
    schema: schemaParamSchema.optional(),
    table: z.string().min(1).optional(),
    limit: limitSchema,
  }),
  output: z.object({
    ok: z.literal(true),
    truncated: z.boolean(),
    foreignKeys: z.array(foreignKeySchema),
  }),
  annotations: READ_ANNOTATIONS,
  handler: async (args, ctx, signal) => {
    const entry = getEntry(ctx, args.connection)
    assertSchemaAllowed(entry.kind, args.schema)
    const fks = await callMeta(
      entry.db.meta.listForeignKeys({ signal, schema: args.schema, table: args.table }),
      entry.name,
    )
    const { items, truncated } = applyLimit(fks, args.limit)
    return { ok: true as const, truncated, foreignKeys: items }
  },
})

// --- 6.10 listIndexes ---

export const listIndexesTool = defineTool({
  name: 'listIndexes',
  title: 'listIndexes',
  description:
    'Индексы таблицы. Индексы, обслуживающие ограничения, включаются с признаками unique/primary. ' +
    'INCLUDE-столбцы (MSSQL, PostgreSQL) и частичные условия PostgreSQL в контракт не входят.',
  input: z.strictObject({
    connection: connSchema,
    table: z.string().min(1),
    schema: schemaParamSchema.optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    schema: z.string().nullable(),
    table: z.string(),
    indexes: z.array(indexSchema),
  }),
  annotations: READ_ANNOTATIONS,
  handler: async (args, ctx, signal) => {
    const entry = getEntry(ctx, args.connection)
    assertSchemaAllowed(entry.kind, args.schema)
    // describeTable разрешает имя в фактическую пару (schema, name), которую возвращает
    // вывод (как и раньше через resolveTableRef); db.meta не отдаёт её в listIndexes.
    const desc = await callMeta(
      entry.db.meta.describeTable({ signal, schema: args.schema ?? null, table: args.table }),
      entry.name,
    )
    const indexes = await callMeta(
      entry.db.meta.listIndexes({ signal, schema: desc.schema, table: desc.name }),
      entry.name,
    )
    return { ok: true as const, schema: desc.schema, table: desc.name, indexes }
  },
})

// --- 6.11 listConstraints ---

export const listConstraintsTool = defineTool({
  name: 'listConstraints',
  title: 'listConstraints',
  description:
    'Ограничения таблицы: первичный ключ, уникальные, проверочные (check). Внешние ключи — в listForeignKeys; NOT NULL — в nullable у describeTable. ' +
    'Для check columns — пустой массив, текст условия — в expression.',
  input: z.strictObject({
    connection: connSchema,
    table: z.string().min(1),
    schema: schemaParamSchema.optional(),
    type: z.enum(['primary_key', 'unique', 'check'] as const).optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    schema: z.string().nullable(),
    table: z.string(),
    constraints: z.array(constraintSchema),
  }),
  annotations: READ_ANNOTATIONS,
  handler: async (args, ctx, signal) => {
    const entry = getEntry(ctx, args.connection)
    assertSchemaAllowed(entry.kind, args.schema)
    const desc = await callMeta(
      entry.db.meta.describeTable({ signal, schema: args.schema ?? null, table: args.table }),
      entry.name,
    )
    const constraints = await callMeta(
      entry.db.meta.listConstraints({ signal, schema: desc.schema, table: desc.name, type: args.type }),
      entry.name,
    )
    return { ok: true as const, schema: desc.schema, table: desc.name, constraints }
  },
})

// --- 6.12 listRoutines ---

export const listRoutinesTool = defineTool({
  name: 'listRoutines',
  title: 'listRoutines',
  description:
    'Хранимые процедуры и функции (автономные объекты; пакеты Oracle, UDF Firebird и CLR-объекты MSSQL не входят).',
  input: z.strictObject({
    connection: connSchema,
    schema: schemaParamSchema.optional(),
    kind: z.enum(['procedure', 'function'] as const).optional(),
    nameContains: filterParamSchema.optional(),
    limit: limitSchema,
  }),
  output: z.object({
    ok: z.literal(true),
    truncated: z.boolean(),
    routines: z.array(routineSchema),
  }),
  annotations: READ_ANNOTATIONS,
  handler: async (args, ctx, signal) => {
    const entry = getEntry(ctx, args.connection)
    assertSchemaAllowed(entry.kind, args.schema)
    const routines = await callMeta(
      entry.db.meta.listRoutines({ signal, schema: args.schema, kind: args.kind }),
      entry.name,
    )
    const { items, truncated } = filterLimit(routines, args.nameContains, args.limit)
    return { ok: true as const, truncated, routines: items }
  },
})

// --- 6.13 listTriggers ---

export const listTriggersTool = defineTool({
  name: 'listTriggers',
  title: 'listTriggers',
  description:
    'Триггеры таблиц и представлений (в MSSQL — только таблиц; триггеры уровня базы Firebird и DDL-триггеры исключены). timing отражает реальность СУБД (в MSSQL нет before). Триггеры PostgreSQL только на TRUNCATE отдаются с events: [] — схема events не включает truncate.',
  input: z.strictObject({
    connection: connSchema,
    schema: schemaParamSchema.optional(),
    table: z.string().min(1).optional(),
    limit: limitSchema,
  }),
  output: z.object({
    ok: z.literal(true),
    truncated: z.boolean(),
    triggers: z.array(triggerSchema),
  }),
  annotations: READ_ANNOTATIONS,
  handler: async (args, ctx, signal) => {
    const entry = getEntry(ctx, args.connection)
    assertSchemaAllowed(entry.kind, args.schema)
    const triggers = await callMeta(
      entry.db.meta.listTriggers({ signal, schema: args.schema, table: args.table }),
      entry.name,
    )
    const { items, truncated } = applyLimit(triggers, args.limit)
    return { ok: true as const, truncated, triggers: items }
  },
})

// --- 6.14 listSequences ---

export const listSequencesTool = defineTool({
  name: 'listSequences',
  title: 'listSequences',
  description:
    'Последовательности (MSSQL SEQUENCE, PostgreSQL SEQUENCE, Oracle SEQUENCE, Firebird генераторы). Текущее значение и шаг не входят.',
  input: z.strictObject({
    connection: connSchema,
    schema: schemaParamSchema.optional(),
    nameContains: filterParamSchema.optional(),
    limit: limitSchema,
  }),
  output: z.object({
    ok: z.literal(true),
    truncated: z.boolean(),
    sequences: z.array(sequenceSchema),
  }),
  annotations: READ_ANNOTATIONS,
  handler: async (args, ctx, signal) => {
    const entry = getEntry(ctx, args.connection)
    assertSchemaAllowed(entry.kind, args.schema)
    const sequences = await callMeta(
      entry.db.meta.listSequences({ signal, schema: args.schema }),
      entry.name,
    )
    const { items, truncated } = filterLimit(sequences, args.nameContains, args.limit)
    return { ok: true as const, truncated, sequences: items }
  },
})

// --- 6.15 getDdl ---

export const getDefinitionTool = defineTool({
  name: 'getDdl',
  title: 'getDdl',
  description:
    'Текст определения представления, процедуры, функции или триггера. Возвращает массив definitions, потому что имя не всегда уникально ' +
    '(перегрузки функций PostgreSQL и одноимённые триггеры разных таблиц). definitionKind: full — полный CREATE, body — только тело. ' +
    'definition — null, если текст недоступен (шифрование, нет прав).',
  input: z.strictObject({
    connection: connSchema,
    name: z.string().min(1),
    objectType: z.enum(['view', 'procedure', 'function', 'trigger'] as const),
    schema: schemaParamSchema.optional(),
    table: z.string().min(1).optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    definitions: z.array(definitionSchema),
  }),
  annotations: READ_ANNOTATIONS,
  handler: async (args, ctx, signal) => {
    const entry = getEntry(ctx, args.connection)
    assertSchemaAllowed(entry.kind, args.schema)
    // Имя НЕ разрешается до вызова: перегрузки функций и одноимённые триггеры разных
    // таблиц — легитимный случай, db.meta.getDdl вернёт все совпадения. Несуществующий
    // объект даёт пустой массив (не ошибку) — это и есть контракт db.meta.
    const defs = await callMeta(
      entry.db.meta.getDdl({
        signal,
        schema: args.schema,
        name: args.name,
        objectType: args.objectType,
        table: args.table,
      }),
      entry.name,
    )
    return { ok: true as const, definitions: defs }
  },
})

// --- 6.16 listSampleRows ---

const sampleLimitSchema = z.number().int().min(1).max(1000).default(10)

export const sampleRowsTool = defineTool({
  name: 'listSampleRows',
  title: 'listSampleRows',
  description:
    'Первые N строк таблицы или представления. Сервер сам строит SELECT на диалекте СУБД (MSSQL TOP, PostgreSQL LIMIT, Oracle FETCH FIRST, Firebird FIRST); ' +
    'имена объектов и столбцов берутся из каталога и экранируются — пользовательский текст в SQL не подставляется. Порядок строк не определён (без ORDER BY).',
  input: z.strictObject({
    connection: connSchema,
    table: z.string().min(1),
    schema: schemaParamSchema.optional(),
    columns: z.array(z.string().min(1)).min(1).optional(),
    limit: sampleLimitSchema,
  }),
  output: z.object({
    ok: z.literal(true),
    schema: z.string().nullable(),
    table: z.string(),
    columns: z.array(columnSchema),
    rows: z.array(z.record(z.string(), z.unknown())),
    rowCount: z.number().int(),
    truncated: z.boolean(),
    warnings: warningsSchema.optional(),
  }),
  annotations: READ_ANNOTATIONS,
  handler: async (args, ctx, signal) => {
    const entry = getEntry(ctx, args.connection)
    assertSchemaAllowed(entry.kind, args.schema)
    // describeTable даёт фактическую пару (schema, name) и реальный список столбцов —
    // имена для SQL берутся из каталога (как обещает описание), а не из ввода.
    const desc = await callMeta(
      entry.db.meta.describeTable({ signal, schema: args.schema ?? null, table: args.table }),
      entry.name,
    )
    const limit = args.limit
    // Пользовательский список столбцов валидируется против реальных и экранируется
    // только для существующих — опечатка даёт понятную ошибку, а не молчаливый пустой набор.
    const columns: string[] = []
    if (args.columns !== undefined) {
      // Валидация регистронезависима, но в SQL уходит каталожное имя (UPPERCASE у
      // Oracle/Firebird, реальный регистр у mixed-case PG), а не пользовательский
      // текст — иначе `columns:["id"]` на Oracle дал бы `"id"` и ORA-00904.
      const byLower = new Map(desc.columns.map((c) => [c.name.toLowerCase(), c.name]))
      for (const col of args.columns) {
        const real = byLower.get(col.toLowerCase())
        if (real === undefined) {
          throw new ServerError('invalid_argument', `столбец "${col}" не найден в "${desc.name}"`)
        }
        columns.push(real)
      }
    }
    const cap = limit
    // cap + 1: лишняя строка нужна только для вычисления truncated и отбрасывается из результата.
    const sql = buildSampleSql(entry.kind, { schema: desc.schema, table: desc.name, columns, limit: cap + 1 })
    const res = await runSql(entry.db, sql, [], { connection: entry.name, signal })
    const set = res.resultSets[0]
    const rows = set?.rows ?? []
    const truncated = rows.length > cap
    const outRows = truncated ? rows.slice(0, cap) : rows
    return {
      ok: true as const,
      schema: desc.schema,
      table: desc.name,
      columns: set?.columns ?? [],
      rows: outRows,
      rowCount: outRows.length,
      truncated,
      ...(res.warnings !== undefined ? { warnings: res.warnings } : {}),
    }
  },
})
