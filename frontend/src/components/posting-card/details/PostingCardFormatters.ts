import type { Language } from '../../../firstVisitLanguage'
import type { MatchGroup, MatchTarget } from '../../../profile/types/profileMatch'
import type {
  CompensationEntry,
  Requirement,
  WeeklyHours,
} from '../../../postings/types/postingDetails'

export function visiblePostingText(value: string | null | undefined): string | null {
  return value != null && /[^\s\p{Default_Ignorable_Code_Point}]/u.test(value) ? value : null
}

export function matchTargetLabel(group: MatchGroup, target: MatchTarget): string {
  return group.dimension === 'qualification' && group.label === 'Applicant eligibility' &&
    !target.posting_available && !visiblePostingText(target.label) ? 'Eligibility not stated' : target.label
}

export function formatEnumValue(value: string) {
  return value
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

export function formatAddressPreview(address: string | null): string | null {
  const text = address?.trim().replace(/\s+/g, ' ') ?? ''
  if (text.length === 0) {
    return null
  }

  // Shorten only the preview; do not try to extract a city from free text.
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

export function formatWeeklyHours(weeklyHours: WeeklyHours, language: Language = 'en') {
  const { minimum, maximum } = weeklyHours
  if (weeklyHours.origin === 'source' && (minimum ?? 0) === 0 && (maximum ?? 0) === 0) return null
  const [unit, from, upTo] = {
    en: ['hours/week', 'From', 'Up to'], 'zh-CN': ['小时/周', '至少', '最多'],
    de: ['Std./Woche', 'Ab', 'Bis zu'], fr: ['h/semaine', 'À partir de', 'Jusqu’à'],
  }[language]
  const number = new Intl.NumberFormat(language)

  if (minimum !== null && maximum !== null) {
    return minimum === maximum
      ? `${number.format(minimum)} ${language === 'en' && minimum === 1 ? 'hour/week' : unit}`
      : `${number.format(minimum)}–${number.format(maximum)} ${unit}`
  }

  if (minimum !== null) {
    return `${from} ${number.format(minimum)} ${language === 'en' && minimum === 1 ? 'hour/week' : unit}`
  }

  if (maximum !== null) {
    return `${upTo} ${number.format(maximum)} ${language === 'en' && maximum === 1 ? 'hour/week' : unit}`
  }

  return null
}

export function formatCompensationEntry(entry: CompensationEntry) {
  let amount: string

  if (entry.minimum_amount !== null && entry.maximum_amount !== null) {
    amount =
      entry.minimum_amount === entry.maximum_amount
        ? `${entry.minimum_amount}`
        : `${entry.minimum_amount}–${entry.maximum_amount}`
  } else if (entry.minimum_amount !== null) {
    amount = `From ${entry.minimum_amount}`
  } else if (entry.maximum_amount !== null) {
    amount = `Up to ${entry.maximum_amount}`
  } else {
    return null
  }

  let period: string | null = null
  if (entry.period === 'one_time') {
    period = 'one-time'
  } else if (entry.period !== null) {
    period = `per ${entry.period}`
  }

  const compensation = [
    amount,
    entry.currency,
    period,
    entry.pay_basis === 'unknown' ? null : entry.pay_basis,
  ]
    .filter((part): part is string => part !== null)
    .join(' ')

  if (entry.applicable_groups.length === 0) {
    return compensation
  }

  return `${entry.applicable_groups.join(', ')}: ${compensation}`
}

export function formatCompensationOrigin(origin: CompensationEntry['origin'] | undefined) {
  if (origin === 'source') return 'From source'
  if (origin === 'user_defined') return 'Entered or corrected by user'
  return 'Origin unavailable'
}

export function formatRequirementItemRuleLabel(
  itemRule: Requirement['item_rule'],
) {
  if (itemRule === 'any_of') {
    return 'Choose any one'
  }

  if (itemRule === 'all_of') {
    return 'All required together'
  }

  return 'Combination unclear'
}

export function formatRequirementItemRuleConnector(
  itemRule: Requirement['item_rule'],
) {
  if (itemRule === 'any_of') {
    return 'OR'
  }

  if (itemRule === 'all_of') {
    return 'AND'
  }

  return null
}
