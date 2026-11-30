import type {
  PostingCard,
  PostingCardResponsibility,
  UpdateCompensationEntryRequest,
  UpdatePostingCardFields,
  UpdateRequirementGroupRequest,
} from '../../../../postings/types/postingCard'
import { parseCompensationAmount } from '../../../../postings/compensationAmounts'
import { getSavedCompensationKey, sameCompensationEntry } from '../../../../postings/postingCardFieldComparisons'
import type {
  CompensationEntryFields,
  PostingCardUserDraft,
  ResponsibilityDraft,
  RequirementSectionDraft,
  TextItemDraft,
} from './PostingCardDraft'

// Normalize Text: trim, decide if the value is null.
function normalizeOptionalText(value: string) {
  const normalizedValue = value.trim()

  return normalizedValue.length > 0 ? normalizedValue : null
}

function preserveOptionalText(value: string) {
  return value === '' ? null : value
}

function normalizeOptionalNumber(value: string): number | null {
  const normalizedValue = value.trim()

  return normalizedValue.length > 0 ? Number(normalizedValue) : null
}

type DraftText = (value: string) => string | null

function projectTextItems(items: TextItemDraft[], text: DraftText): string[] {
  return items.flatMap(item => {
    const value = text(item.value)
    return value === null ? [] : [value]
  })
}

export function projectResponsibilityEdits(
  items: ResponsibilityDraft[], mode: 'submitted' | 'raw' = 'submitted',
): (PostingCardResponsibility & { index: number | null })[] {
  const text = mode === 'raw' ? preserveOptionalText : normalizeOptionalText
  return items.flatMap(item => {
    const value = item.saved?.value === item.value ? item.value : text(item.value)
    if (value === null) return []
    const retained = item.saved?.value === value && item.saved.index !== null ? item.saved : null
    return [{ value, index: retained?.index ?? null, origin: retained?.origin ?? 'user_defined' }]
  })
}

// Turn section/group drafts into the API's flat group list; no state or HTTP changes here.
function projectRequirementGroups(
  sections: RequirementSectionDraft[], text: DraftText,
): UpdateRequirementGroupRequest[] {
  const groups: UpdateRequirementGroupRequest[] = []

  for (const section of sections) {
    for (const group of section.groups) {
      // Keep API fields and omit empty pills and draft IDs.
      const items = group.items
        .map((item) => ({
          name: text(item.name) ?? '',
          category: item.category,
          is_example: item.is_example,
        }))
        .filter((item) => item.name.length > 0)
      if (items.length === 0) {
        // Clearing the last pill also removes the empty box from the saved card.
        continue
      }
      groups.push({
        importance: section.importance,
        item_rule: group.itemRule,
        items,
      })
    }
  }

  return groups
}

function preserveCompensationText(value: string, saved: string | null | undefined, text: DraftText) {
  return saved !== undefined && value === (saved ?? '') ? saved : text(value)
}

function projectCompensationEntries(
  entries: CompensationEntryFields[], text: DraftText,
): UpdateCompensationEntryRequest[] {
  return entries.map((entry) => ({
    compensation_type: entry.compensationType,
    minimum_amount: parseCompensationAmount(entry.minimumAmount, entry.saved?.minimum_amount),
    maximum_amount: parseCompensationAmount(entry.maximumAmount, entry.saved?.maximum_amount),
    currency: preserveCompensationText(entry.currency, entry.saved?.currency, text),
    period: entry.period,
    pay_basis: entry.payBasis,
    applicable_groups: entry.applicableGroups.flatMap(({ value, saved }) => {
      const projected = preserveCompensationText(value, saved, text)
      return projected === null ? [] : [projected]
    }),
    payment_conditions: preserveCompensationText(entry.paymentConditions, entry.saved?.payment_conditions, text),
  }))
}

export function projectCompensationEdit(
  card: PostingCard, draft: CompensationEntryFields[], entries: UpdateCompensationEntryRequest[],
) {
  const indices = draft.map(entry => entry.saved?.index ?? null)
  const origins = indices.map((index, position) => {
    if (index === null) return 'user_defined'
    const saved = card.posting.compensation.entries[index]
    if (saved && sameCompensationEntry(saved, entries[position])) return saved.origin
    const lineage = card.compensation_lineage?.[index]
    if (!lineage) return null
    const original = lineage.original
    return original && sameCompensationEntry(original, entries[position]) ? original.origin : 'user_defined'
  })
  const keys = indices.map(index => index === null ? null : getSavedCompensationKey(card, index))
  return { indices, origins, keys }
}

// Create Update Card Request using one draft.
export function createPostingCardUpdateRequest(
  draft: PostingCardUserDraft,
  mode: 'submitted' | 'raw' = 'submitted',
): UpdatePostingCardFields {
  const text = mode === 'raw' ? preserveOptionalText : normalizeOptionalText
  return {
    canonical_posting_url: text(draft.postingInfo.canonicalPostingUrl),
    source_platform: text(draft.postingInfo.sourcePlatform),
    published_on: text(draft.postingInfo.publishedOn),
    posting_language: text(draft.postingInfo.postingLanguage),
    role_summary: text(draft.roleSummary),
    responsibilities: projectResponsibilityEdits(draft.responsibilities, mode).map(item => item.value),
    role_domains: projectTextItems(draft.roleDomains, text),
    requirement_groups: projectRequirementGroups(draft.requirements, text),
    position_title: text(draft.jobDetails.positionTitle),
    company_name: text(draft.jobDetails.companyName),
    department_name: text(draft.jobDetails.departmentName),
    external_job_id: text(draft.jobDetails.externalJobId),
    workload_type: draft.jobDetails.workloadType,
    role_families: draft.jobDetails.roleFamilies,
    contract_type: draft.jobDetails.contractType,
    seniority: draft.jobDetails.seniority,
    work_modes: draft.jobDetails.workModes,
    primary_address: text(draft.jobDetails.primaryAddress),
    address_candidates: projectTextItems(draft.jobDetails.addressCandidates, text),
    internship_requirement: draft.jobDetails.internshipRequirement,
    eligibility: text(draft.jobDetails.eligibility),
    weekly_hours_minimum: normalizeOptionalNumber(draft.workConditions.weeklyHours?.minimum ?? ''),
    weekly_hours_maximum: normalizeOptionalNumber(draft.workConditions.weeklyHours?.maximum ?? ''),
    schedule: text(draft.workConditions.schedule ?? ''),
    travel_requirement: text(draft.workConditions.travelRequirement ?? ''),
    start_on: text(draft.workConditions.startOn ?? ''),
    duration: text(draft.workConditions.duration ?? ''),
    compensation_entries: projectCompensationEntries(draft.compensationEntries, text),
    benefits: projectTextItems(draft.benefits, text),
    vacation_days: normalizeOptionalNumber(draft.vacationDays),
    application_channels: draft.applicationFacts.channels,
    application_url: text(draft.applicationFacts.applicationUrl),
    application_deadline: text(draft.applicationFacts.applicationDeadline),
    required_email_subject: text(draft.applicationFacts.requiredEmailSubject),
    required_documents: projectTextItems(draft.requiredDocuments, text),
    special_instructions: projectTextItems(draft.specialInstructions, text),
    contact_name: text(draft.contactName),
    contact_role: text(draft.contactRole),
    contact_email: text(draft.contactEmail),
    contact_phone: text(draft.contactPhone),
    company_summary: text(draft.companySummary),
    industry_tags: projectTextItems(draft.industryTags, text),
    employee_range: text(draft.employeeRange),
    posting_alias: text(draft.postingAlias),
    user_notes: text(draft.userNotes),
    tags: projectTextItems(draft.tags, text),
  }
}
