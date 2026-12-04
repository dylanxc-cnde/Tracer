import type {
  UpdateCompensationEntryRequest,
  UpdateRequirementGroupRequest,
} from '../../../../postings/types/postingCard'
import type { Requirement } from '../../../../postings/types/postingDetails'
import { isCompensationAmountValid, isInvertedCompensationRange } from '../../../../postings/compensationAmounts'
import type { useCardDetailCopy } from '../cardDetailCopy'
import type { RequirementSectionDraft } from './PostingCardDraft'

type CardCopy = ReturnType<typeof useCardDetailCopy>['copy']

// Blank additions disappear from the request, but Save can still clear them.
export function hasEmptyRequirementDrafts(sections: RequirementSectionDraft[]): boolean {
  return sections.some((section) =>
    section.groups.length === 0 || section.groups.some((group) =>
      group.items.length === 0 || group.items.some((item) => item.name.trim().length === 0),
    ),
  )
}

// Return the first save-time problem, or null; the caller decides how to show it.
export function getRequirementValidationError(
  groups: UpdateRequirementGroupRequest[],
  savedGroups: Requirement[],
  copy: CardCopy,
): string | null {
  for (const group of groups) {
    // Compare with the current saved card, not original; leave untouched legacy groups alone.
    const isUnchanged = savedGroups.some((saved) => {
      if (
        saved.importance !== group.importance || saved.item_rule !== group.item_rule ||
        saved.items.length !== group.items.length
      ) {
        return false
      }
      return group.items.every((item, itemIndex) => {
        const savedItem = saved.items[itemIndex]
        return item.name === savedItem.name && item.category === savedItem.category &&
          item.is_example === savedItem.is_example
      })
    })
    if (isUnchanged) {
      continue
    }

    // The request has already dropped blank pills; examples don't count as core items.
    const coreCount = group.items.filter((item) => !item.is_example).length
    // Include the lane and item names so the user can find the box that needs fixing.
    const label = `${copy(group.importance)} — ${copy(group.item_rule === 'unknown' ? 'unclearRule' : group.item_rule)}`
    const preview = group.items.map((item) => item.name).join(', ')
    // Check known AND/OR rules only; don't guess a rule for unknown groups.
    if (group.item_rule === 'any_of' && coreCount < 2) {
      return `${label} (${preview}): ${copy('keepTwoRequirements')}`
    }
    if (group.item_rule === 'all_of' && coreCount === 0) {
      return `${label} (${preview}): ${copy('keepOneRequirement')}`
    }
  }
  return null
}

export function getCompensationValidationError(
  entries: UpdateCompensationEntryRequest[],
  copy: CardCopy,
): string | null {
  for (const [index, entry] of entries.entries()) {
    const minimum = entry.minimum_amount
    const maximum = entry.maximum_amount
    const label = copy('entry', index + 1)

    if (!isCompensationAmountValid(minimum) || !isCompensationAmountValid(maximum)) {
      return `${label}: ${copy('amountsError')}`
    }
    if (isInvertedCompensationRange(minimum, maximum)) {
      return `${label}: ${copy('amountsRangeError')}`
    }
  }
  return null
}

export function hasDuplicateTags(tags: readonly string[]): boolean {
  const normalizedTags = tags.map((tag) => tag.trim().toLowerCase())
  const uniqueTags = new Set(normalizedTags)

  return uniqueTags.size !== normalizedTags.length
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }

  const [year, month, day] = value.split('-').map(Number)
  if (year < 1 || month < 1 || month > 12 || day < 1) {
    return false
  }

  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysPerMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

  return day <= daysPerMonth[month - 1]
}
