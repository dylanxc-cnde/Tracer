export function parseCompensationAmount(value: string, saved?: number | null): number | null {
  if (saved !== undefined && value === (saved?.toString() ?? '')) return saved
  const amount = value.trim().replace(',', '.')
  if (amount.length === 0) return null
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount)) return Number.NaN
  return Number(amount)
}

export function isInvertedCompensationRange(minimum: number | null, maximum: number | null): boolean {
  return minimum !== null && maximum !== null && minimum > maximum
}

export function isCompensationAmountValid(amount: number | null): boolean {
  return amount === null || (Number.isFinite(amount) && amount >= 0)
}
