export function matchesFilter(name: string, filter?: string): boolean {
  if (filter === undefined) return true
  return name.toLowerCase().includes(filter.toLowerCase())
}

export function applyLimit<T>(items: T[], limit: number): { items: T[]; truncated: boolean } {
  if (items.length > limit) return { items: items.slice(0, limit), truncated: true }
  return { items, truncated: false }
}
