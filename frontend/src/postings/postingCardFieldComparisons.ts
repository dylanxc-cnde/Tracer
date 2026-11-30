import type {
  PostingCard,
  PostingCardResponsibility,
  PostingCardUpdateExpectations,
  UpdateCompensationEntryRequest,
  UpdatePostingCardFields,
  UpdatePostingCardRequest,
  UpdateRequirementGroupRequest,
} from './types/postingCard'
import type { FactOrigin } from './types/postingDetails'

type Fields = UpdatePostingCardFields
type Field = keyof Fields

export function getSavedPostingCardFields(card: PostingCard): Fields {
  const {
    identity, company, classification, work_conditions: work, role_content: role,
    requirements, compensation, application_instructions: application, contact,
  } = card.posting

  return {
    canonical_posting_url: identity.canonical_posting_url?.value ?? null,
    source_platform: identity.source_platform?.value ?? null,
    published_on: identity.published_on?.value ?? null,
    posting_language: identity.posting_language?.value ?? null,
    role_summary: role.role_summary?.value ?? null,
    responsibilities: role.responsibilities.map(({ value }) => value),
    role_domains: role.domains.map(({ value }) => value),
    requirement_groups: requirements.groups.map(({ importance, item_rule, items }) => ({ importance, item_rule, items })),
    position_title: identity.position_title?.value ?? null,
    company_name: identity.company_name?.value ?? null,
    department_name: identity.department_name?.value ?? null,
    external_job_id: identity.external_job_id?.value ?? null,
    workload_type: classification.workload_type?.value ?? null,
    role_families: classification.role_families?.value ?? [],
    contract_type: classification.contract_type?.value ?? null,
    seniority: classification.seniority?.value ?? null,
    work_modes: work.work_modes?.value ?? [],
    primary_address: work.primary_address?.value ?? null,
    address_candidates: work.address_candidates,
    internship_requirement: classification.internship_requirement?.value ?? null,
    eligibility: classification.eligibility?.value ?? null,
    weekly_hours_minimum: work.weekly_hours?.minimum ?? null,
    weekly_hours_maximum: work.weekly_hours?.maximum ?? null,
    schedule: work.schedule?.value ?? null,
    travel_requirement: work.travel_requirement?.value ?? null,
    start_on: work.start_on?.value ?? null,
    duration: work.duration?.value ?? null,
    compensation_entries: compensation.entries.map(({ origin: _origin, ...entry }) => entry),
    benefits: compensation.benefits.map(({ value }) => value),
    vacation_days: compensation.vacation_days?.value ?? null,
    application_channels: application.channels?.value ?? [],
    application_url: application.application_url?.value ?? null,
    application_deadline: application.application_deadline?.value ?? null,
    required_email_subject: application.required_email_subject?.value ?? null,
    required_documents: application.required_documents.map(({ value }) => value),
    special_instructions: application.special_instructions.map(({ value }) => value),
    contact_name: contact?.name ?? null,
    contact_role: contact?.role ?? null,
    contact_email: contact?.email ?? null,
    contact_phone: contact?.phone ?? null,
    company_summary: company.company_summary?.value ?? null,
    industry_tags: company.industry_tags.map(({ value }) => value),
    employee_range: company.employee_range?.value ?? null,
    posting_alias: card.posting_alias,
    user_notes: card.user_notes,
    tags: card.tags,
  }
}

function sameList<T>(left: T[], right: T[], equals = (a: T, b: T) => a === b) {
  return left.length === right.length && left.every((value, index) => equals(value, right[index]))
}

function sameSet(left: string[], right: string[]) {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  return leftSet.size === rightSet.size && right.every(value => leftSet.has(value))
}

export function sameHttpUrl(left: string | null, right: string | null) {
  if (left === right) return true
  if (left === null || right === null) return false
  try {
    const normalized = new URL(left)
    return (normalized.protocol === 'https:' || normalized.protocol === 'http:') &&
      normalized.href === new URL(right).href
  } catch {
    return false
  }
}

function sameRequirementGroup(left: UpdateRequirementGroupRequest, right: UpdateRequirementGroupRequest) {
  return left.importance === right.importance && left.item_rule === right.item_rule &&
    sameList(left.items, right.items, (a, b) => a.name === b.name && a.category === b.category && a.is_example === b.is_example)
}

export function sameCompensationEntry(left: UpdateCompensationEntryRequest, right: UpdateCompensationEntryRequest) {
  return left.compensation_type === right.compensation_type &&
    left.minimum_amount === right.minimum_amount && left.maximum_amount === right.maximum_amount &&
    left.currency === right.currency && left.period === right.period && left.pay_basis === right.pay_basis &&
    sameList(left.applicable_groups, right.applicable_groups) && left.payment_conditions === right.payment_conditions
}

export function samePostingCardField(key: Field, left: Fields, right: Fields): boolean {
  switch (key) {
    case 'canonical_posting_url':
    case 'application_url':
      return sameHttpUrl(left[key], right[key])
    case 'role_families':
    case 'work_modes':
    case 'application_channels':
      return sameSet(left[key], right[key])
    case 'requirement_groups': {
      // The editor groups by importance. Order inside each section is preserved.
      const byImportance = (a: UpdateRequirementGroupRequest, b: UpdateRequirementGroupRequest) =>
        a.importance.localeCompare(b.importance)
      return sameList([...left[key]].sort(byImportance), [...right[key]].sort(byImportance), sameRequirementGroup)
    }
    case 'weekly_hours_minimum':
    case 'weekly_hours_maximum':
      return left.weekly_hours_minimum === right.weekly_hours_minimum &&
        left.weekly_hours_maximum === right.weekly_hours_maximum
    case 'compensation_entries':
      return sameList(left[key], right[key], sameCompensationEntry)
    default: {
      const a = left[key]
      const b = right[key]
      return Array.isArray(a) && Array.isArray(b) ? sameList(a, b) : a === b
    }
  }
}

export function savedResponsibilitiesMatch(card: PostingCard, expected: readonly PostingCardResponsibility[]): boolean {
  const actual = card.posting.role_content.responsibilities
  return actual.length === expected.length && expected.every((fact, index) =>
    fact.value === actual[index].value && fact.origin === actual[index].origin)
}

export function savedCompensationOriginsMatch(card: PostingCard, expected: readonly (FactOrigin | null)[]): boolean {
  const actual = card.posting.compensation.entries
  return actual.length === expected.length &&
    expected.every((origin, index) => origin === null || origin === actual[index].origin)
}

export function getSavedCompensationKey(card: PostingCard, index: number): string {
  return card.compensation_lineage?.[index]?.key ?? `row:${index}`
}

export function savedCompensationKeysMatch(
  card: PostingCard, expected: readonly (string | null)[], baselineKeys?: readonly string[],
): boolean {
  const actual = card.compensation_lineage
  if (!actual) return baselineKeys === undefined
  return actual.length === expected.length && expected.every((key, index) => {
    const row = actual[index]
    if (key !== null) return key === row.key
    return baselineKeys === undefined || (!baselineKeys.includes(row.key) && row.original === null)
  })
}

export function postingCardUpdateReceiptMatches(
  card: PostingCard, request: UpdatePostingCardRequest, expected?: PostingCardUpdateExpectations,
): boolean {
  if (expected?.responsibilities && !savedResponsibilitiesMatch(card, expected.responsibilities)) return false
  if (expected?.compensationOrigins && !savedCompensationOriginsMatch(card, expected.compensationOrigins)) return false
  if (expected?.compensationKeys &&
    !savedCompensationKeysMatch(card, expected.compensationKeys, expected.compensationBaselineKeys)) return false
  const saved = getSavedPostingCardFields(card)
  return request.changed_fields.every(key => Object.hasOwn(saved, key) && samePostingCardField(key, request, saved))
}
