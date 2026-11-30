/** Сериализация одного значения по разделу 4.4 ТЗ (без обрезки значений).
 *  `seen` защищает от циклических ссылок (иначе рекурсия дала бы переполнение стека). */
export function serializeValue(v: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (v === null || v === undefined) return null
  if (typeof v === 'bigint') return v.toString()
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return 'NaN'
    if (v === Infinity) return 'Infinity'
    if (v === -Infinity) return '-Infinity'
    return v
  }
  if (typeof v === 'boolean') return v
  if (typeof v === 'string') return v
  if (v instanceof Date) {
    const t = v.getTime()
    return Number.isNaN(t) ? null : v.toISOString()
  }
  if (v instanceof Uint8Array) {
    const buf = Buffer.isBuffer(v) ? v : Buffer.from(v)
    return { $base64: buf.toString('base64'), bytes: v.length }
  }
  if (v instanceof Map) {
    if (seen.has(v)) return '[Circular]'
    seen.add(v)
    try {
      const out: Record<string, unknown> = {}
      for (const [k, val] of v) out[String(k)] = serializeValue(val, seen)
      return out
    } finally {
      seen.delete(v)
    }
  }
  if (v instanceof Set) {
    if (seen.has(v)) return '[Circular]'
    seen.add(v)
    try {
      return [...v].map((x) => serializeValue(x, seen))
    } finally {
      seen.delete(v)
    }
  }
  if (typeof v === 'object' && v !== null && typeof (v as { toJSON?: unknown }).toJSON === 'function') {
    // Decimal-подобные типы драйверов: сериализуем через toJSON, а не дамп внутренних полей.
    // seen-проверка до вызова: toJSON() может вернуть this (защита от зацикливания).
    if (seen.has(v)) return '[Circular]'
    seen.add(v)
    try {
      return serializeValue((v as { toJSON: () => unknown }).toJSON(), seen)
    } finally {
      seen.delete(v)
    }
  }
  if (Array.isArray(v)) {
    if (seen.has(v)) return '[Circular]'
    seen.add(v)
    try {
      return v.map((x) => serializeValue(x, seen))
    } finally {
      seen.delete(v)
    }
  }
  if (typeof v === 'object') {
    if (seen.has(v)) return '[Circular]'
    seen.add(v)
    try {
      const out: Record<string, unknown> = {}
      for (const [k, val] of Object.entries(v)) out[k] = serializeValue(val, seen)
      return out
    } finally {
      seen.delete(v)
    }
  }
  return v
}

/** Сериализация строки-объекта `{ имя_столбца: значение }`. */
export function serializeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) out[k] = serializeValue(v)
  return out
}
