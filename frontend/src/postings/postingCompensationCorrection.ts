import { isCompensationAmountValid, isInvertedCompensationRange, parseCompensationAmount } from './compensationAmounts'
import type { CompensationEntry, PostingDetails } from './types/postingDetails'

export type CompensationRangeDraft = { minimum: string; maximum: string }
export type CompensationCorrections = Partial<Record<number, CompensationRangeDraft>>

export function needsCompensationCorrection(entry: CompensationEntry): boolean {
  return isInvertedCompensationRange(entry.minimum_amount, entry.maximum_amount)
}

export function createCompensationRangeDraft(entry: CompensationEntry): CompensationRangeDraft {
  return {
    minimum: entry.minimum_amount?.toString() ?? '',
    maximum: entry.maximum_amount?.toString() ?? '',
  }
}

export function checkCompensationCorrection(draft: CompensationRangeDraft, entry: CompensationEntry) {
  const minimum = parseCompensationAmount(draft.minimum, entry.minimum_amount)
  const maximum = parseCompensationAmount(draft.maximum, entry.maximum_amount)
  if (!isCompensationAmountValid(minimum) || !isCompensationAmountValid(maximum)) {
    return { error: 'Enter non-negative decimal amounts, or leave a bound empty.' } as const
  }
  if (isInvertedCompensationRange(minimum, maximum)) {
    return { error: 'Minimum amount must not exceed maximum amount.' } as const
  }
  return { error: null, minimum, maximum } as const
}

export function correctPostingCompensation(
  posting: PostingDetails, corrections: CompensationCorrections,
): PostingDetails | null {
  const entries: CompensationEntry[] = []
  for (const [index, entry] of posting.compensation.entries.entries()) {
    if (!needsCompensationCorrection(entry)) {
      entries.push(entry)
      continue
    }
    const correction = corrections[index]
    if (correction === undefined) return null
    const bounds = checkCompensationCorrection(correction, entry)
    if (bounds.error !== null) return null
    entries.push({ ...entry, minimum_amount: bounds.minimum, maximum_amount: bounds.maximum, origin: 'user_defined' })
  }
  return { ...posting, compensation: { ...posting.compensation, entries } }
}
