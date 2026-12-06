import type { TDbParam } from 'vv-db-connection'
import type { Param } from '../tools/schemas.js'
import { ServerError } from '../errors/map.js'

/**
 * Входные `Param` → `TDbParam[]` пакета (раздел 5 ТЗ).
 * `as` превращает JSON-значение в JS-значение до отправки; неверное значение
 * даёт `invalid_argument`, а не `internal` (SyntaxError/Invalid Date не уходят в драйвер).
 *
 * С vv-db-connection 2.8.4 `TDbParam` — discriminated union: `out` и `inout` требуют
 * `type` (выходному буферу нужен тип). Требование проверяется здесь, чтобы клиент
 * получал понятный `invalid_argument`, а не внутреннюю ошибку драйвера.
 */
export function toDbParams(params: Param[]): TDbParam[] {
  return params.map((p) => {
    if (p.direction === 'out') {
      if (p.type === undefined) {
        throw new ServerError('invalid_argument', `параметр "${p.name}": direction="out" требует type`)
      }
      return { name: p.name, direction: 'out', type: p.type }
    }
    if (p.direction === 'inout') {
      if (p.type === undefined) {
        throw new ServerError('invalid_argument', `параметр "${p.name}": direction="inout" требует type`)
      }
      return { name: p.name, direction: 'inout', type: p.type, value: resolveValue(p) }
    }
    // Направление не задано или 'in' — входной параметр.
    const value = resolveValue(p)
    return {
      name: p.name,
      ...(p.direction === 'in' ? { direction: 'in' as const } : {}),
      ...(p.type !== undefined ? { type: p.type } : {}),
      ...(value !== undefined ? { value } : {}),
    }
  })
}

function resolveValue(p: Param): unknown {
  if (p.as !== undefined) return convertValue(p.as, p.value, p.name)
  return p.value
}

function convertValue(as: 'date' | 'bigint' | 'binary_base64', value: unknown, name: string): unknown {
  if (value === undefined || value === null) {
    throw new ServerError('invalid_argument', `параметр "${name}": as="${as}" требует value`)
  }
  switch (as) {
    case 'date': {
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new ServerError('invalid_argument', `параметр "${name}": as="date" требует строку или число`)
      }
      const d = new Date(value)
      if (Number.isNaN(d.getTime())) {
        throw new ServerError('invalid_argument', `параметр "${name}": неверная дата "${String(value)}"`)
      }
      return d
    }
    case 'bigint': {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
        throw new ServerError('invalid_argument', `параметр "${name}": as="bigint" требует строку, число или bigint`)
      }
      if (typeof value === 'string' && value.trim() === '') {
        throw new ServerError('invalid_argument', `параметр "${name}": as="bigint" требует непустую строку`)
      }
      try {
        return BigInt(value)
      } catch {
        throw new ServerError('invalid_argument', `параметр "${name}": неверное целое "${String(value)}"`)
      }
    }
    case 'binary_base64': {
      if (typeof value !== 'string') {
        throw new ServerError('invalid_argument', `параметр "${name}": as="binary_base64" требует строку base64`)
      }
      // Нормализуем url-safe и допускаем отсутствие паддинга; валидируем уже
      // дополненную строку, чтобы отсечь остаточные случаи «a=» / «==».
      const norm = value.trim().replace(/-/g, '+').replace(/_/g, '/')
      // Пустой бинарный параметр (пустой bytea / 0x) легитимен — отдаём пустой буфер.
      if (norm === '') return Buffer.alloc(0)
      const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4)
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(padded)) {
        throw new ServerError('invalid_argument', `параметр "${name}": неверный base64`)
      }
      return Buffer.from(padded, 'base64')
    }
  }
}
