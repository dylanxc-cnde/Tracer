import type { PostingCard, PostingCardResponsibility, UpdatePostingCardFields } from '../../../../postings/types/postingCard'
import { getSavedPostingCardFields, samePostingCardField, savedResponsibilitiesMatch } from '../../../../postings/postingCardFieldComparisons'
import type { PostingCardUserDraft } from './PostingCardDraft'
import { createCardUserDraft } from './PostingCardDraftCreator'
import { createPostingCardUpdateRequest, projectResponsibilityEdits } from './PostingCardDraftRequest'

type Draft = PostingCardUserDraft
type FieldKey = Exclude<keyof UpdatePostingCardFields, 'weekly_hours_maximum'>
type ConflictValue = UpdatePostingCardFields[keyof UpdatePostingCardFields]
type Field = { name: string; copy: (target: Draft, source: Draft) => Draft }

function draftField<Key extends keyof Draft>(name: string, field: Key): Field {
  return { name, copy: (target, source) => ({ ...target, [field]: source[field] }) }
}

function sectionField<Section extends 'postingInfo' | 'jobDetails' | 'workConditions' | 'applicationFacts'>(
  name: string, section: Section, field: keyof Draft[Section],
): Field {
  return {
    name,
    copy: (target, source) => ({
      ...target,
      [section]: { ...target[section], [field]: source[section][field] },
    }),
  }
}

// Compound lists and the weekly hours range stay atomic as users review conflicts.
const fields = {
  canonical_posting_url: sectionField('Posting URL', 'postingInfo', 'canonicalPostingUrl'),
  source_platform: sectionField('Source platform', 'postingInfo', 'sourcePlatform'),
  published_on: sectionField('Published date', 'postingInfo', 'publishedOn'),
  posting_language: sectionField('Posting language', 'postingInfo', 'postingLanguage'),
  role_summary: draftField('Role summary', 'roleSummary'),
  responsibilities: draftField('Responsibilities', 'responsibilities'),
  role_domains: draftField('Role domains', 'roleDomains'),
  requirement_groups: draftField('Requirements', 'requirements'),
  position_title: sectionField('Position title', 'jobDetails', 'positionTitle'),
  company_name: sectionField('Company name', 'jobDetails', 'companyName'),
  department_name: sectionField('Department name', 'jobDetails', 'departmentName'),
  external_job_id: sectionField('External job ID', 'jobDetails', 'externalJobId'),
  workload_type: sectionField('Workload', 'jobDetails', 'workloadType'),
  role_families: sectionField('Role families', 'jobDetails', 'roleFamilies'),
  contract_type: sectionField('Contract type', 'jobDetails', 'contractType'),
  seniority: sectionField('Seniority', 'jobDetails', 'seniority'),
  work_modes: sectionField('Work modes', 'jobDetails', 'workModes'),
  primary_address: sectionField('Primary address', 'jobDetails', 'primaryAddress'),
  address_candidates: sectionField('Other possible addresses', 'jobDetails', 'addressCandidates'),
  internship_requirement: sectionField('Internship requirement', 'jobDetails', 'internshipRequirement'),
  eligibility: sectionField('Eligibility', 'jobDetails', 'eligibility'),
  weekly_hours_minimum: sectionField('Weekly hours', 'workConditions', 'weeklyHours'),
  schedule: sectionField('Schedule', 'workConditions', 'schedule'),
  travel_requirement: sectionField('Travel requirement', 'workConditions', 'travelRequirement'),
  start_on: sectionField('Start date', 'workConditions', 'startOn'),
  duration: sectionField('Duration', 'workConditions', 'duration'),
  compensation_entries: draftField('Compensation', 'compensationEntries'),
  benefits: draftField('Benefits', 'benefits'),
  vacation_days: draftField('Vacation days', 'vacationDays'),
  application_channels: sectionField('Application channels', 'applicationFacts', 'channels'),
  application_url: sectionField('Application URL', 'applicationFacts', 'applicationUrl'),
  application_deadline: sectionField('Application deadline', 'applicationFacts', 'applicationDeadline'),
  required_email_subject: sectionField('Required email subject', 'applicationFacts', 'requiredEmailSubject'),
  required_documents: draftField('Required documents', 'requiredDocuments'),
  special_instructions: draftField('Special instructions', 'specialInstructions'),
  contact_name: draftField('Contact name', 'contactName'),
  contact_role: draftField('Contact role', 'contactRole'),
  contact_email: draftField('Contact email', 'contactEmail'),
  contact_phone: draftField('Contact phone', 'contactPhone'),
  company_summary: draftField('Company summary', 'companySummary'),
  industry_tags: draftField('Industry tags', 'industryTags'),
  employee_range: draftField('Employee range', 'employeeRange'),
  posting_alias: draftField('Card title', 'postingAlias'),
  user_notes: draftField('Notes', 'userNotes'),
  tags: draftField('Tags', 'tags'),
} satisfies Record<FieldKey, Field>

const editKeys = Object.keys(fields) as FieldKey[]

function collectEditedFields(includes: (key: FieldKey) => boolean) {
  const changed: Array<keyof UpdatePostingCardFields> = []
  for (const key of editKeys) {
    if (!includes(key)) continue
    changed.push(key)
    if (key === 'weekly_hours_minimum') changed.push('weekly_hours_maximum')
  }
  return changed
}

export function getPostingCardChangedFields(baseline: UpdatePostingCardFields, draft: UpdatePostingCardFields) {
  return collectEditedFields(key => !samePostingCardField(key, baseline, draft))
}

export function hasResponsibilityEdits(card: PostingCard, draft: Draft) {
  return !savedResponsibilitiesMatch(card, projectResponsibilityEdits(draft.responsibilities))
}

export function getPostingCardIntentFields({ baseline, originalDraft, draft, submitted, retained, responsibilitiesChanged }: {
  baseline: UpdatePostingCardFields
  originalDraft: UpdatePostingCardFields
  draft: UpdatePostingCardFields
  submitted: UpdatePostingCardFields
  retained: ReadonlyArray<keyof UpdatePostingCardFields>
  responsibilitiesChanged: boolean
}) {
  // Normalization alone does not express intent. An explicit conflict choice can.
  return collectEditedFields(key => key === 'responsibilities' ? responsibilitiesChanged :
    (retained.includes(key) || !samePostingCardField(key, originalDraft, draft)) &&
      !samePostingCardField(key, baseline, submitted))
}

function fieldValue(edits: UpdatePostingCardFields, key: FieldKey): ConflictValue | (number | null)[] {
  if (key === 'weekly_hours_minimum') return [edits.weekly_hours_minimum, edits.weekly_hours_maximum]
  return edits[key]
}

export type PostingCardConflict = {
  key: FieldKey
  name: string
  mine: ReturnType<typeof fieldValue>
  saved: ReturnType<typeof fieldValue>
  responsibilityFacts?: {
    mine: readonly PostingCardResponsibility[]
    saved: readonly PostingCardResponsibility[]
    sourceUnavailable: boolean
  }
}

export type PostingCardConflictChoices = Partial<Record<FieldKey, 'mine' | 'saved'>>

function refreshResponsibilityIndices(draft: Draft, latest: PostingCard): Draft {
  const current = latest.posting.role_content.responsibilities
  const retained = new Set(projectResponsibilityEdits(draft.responsibilities).map(item => item.index))
  const sources = draft.responsibilities.flatMap(({ saved }) =>
    saved?.index != null ? [{ ...saved, index: saved.index }] : [])
  sources.sort((left, right) => Number(retained.has(right.index)) - Number(retained.has(left.index)))
  const claimed = new Set<number>()
  const remapped = new Map<number, number>()
  for (const saved of sources) {
    const index = current.findIndex((fact, position) =>
      !claimed.has(position) && fact.value === saved.value && fact.origin === saved.origin)
    if (index >= 0) {
      claimed.add(index)
      remapped.set(saved.index, index)
    }
  }
  // A disappeared fact keeps its draft text without borrowing someone else's source.
  return { ...draft, responsibilities: draft.responsibilities.map(item =>
    item.saved?.index != null ? { ...item, saved: { ...item.saved, index: remapped.get(item.saved.index) ?? null } } : item) }
}

export function preparePostingCardRebase(
  baseline: PostingCard, latest: PostingCard, draft: Draft, changedFields: ReadonlyArray<keyof UpdatePostingCardFields>,
  expectedResponsibilities?: readonly PostingCardResponsibility[],
) {
  const baseFields = getSavedPostingCardFields(baseline)
  // Mapping an unavailable source to a new entry does not change the submitted intent.
  const responsibilitiesMatch = expectedResponsibilities !== undefined && savedResponsibilitiesMatch(latest, expectedResponsibilities)
  const currentDraft = changedFields.includes('responsibilities') ? refreshResponsibilityIndices(draft, latest) : draft
  const myFields = createPostingCardUpdateRequest(currentDraft)
  const savedFields = getSavedPostingCardFields(latest)
  let merged = createCardUserDraft(latest)
  const conflicts: PostingCardConflict[] = []
  let hasPendingEdits = false

  for (const key of editKeys) {
    if (!changedFields.includes(key)) continue
    const isResponsibilities = key === 'responsibilities'
    const matchesSaved = isResponsibilities
      ? responsibilitiesMatch
      : samePostingCardField(key, myFields, savedFields)
    if (matchesSaved) continue
    hasPendingEdits = true

    const savedUnchanged = isResponsibilities
      ? savedResponsibilitiesMatch(latest, baseline.posting.role_content.responsibilities)
      : samePostingCardField(key, baseFields, savedFields)
    if (savedUnchanged) {
      merged = fields[key].copy(merged, currentDraft)
    } else {
      const conflict: PostingCardConflict = { key, name: fields[key].name, mine: fieldValue(myFields, key), saved: fieldValue(savedFields, key) }
      if (isResponsibilities && expectedResponsibilities) {
        const remapped = projectResponsibilityEdits(currentDraft.responsibilities)
        conflict.responsibilityFacts = {
          mine: expectedResponsibilities,
          saved: latest.posting.role_content.responsibilities,
          sourceUnavailable: expectedResponsibilities.some((fact, index) => fact.origin === 'source' && remapped[index]?.origin !== 'source'),
        }
      }
      conflicts.push(conflict)
    }
  }

  return { draft: currentDraft, merged, conflicts, hasPendingEdits }
}

export function applyPostingCardConflictChoices(
  merged: Draft, draft: Draft, conflicts: PostingCardConflict[], choices: PostingCardConflictChoices,
): Draft {
  return conflicts.reduce((result, { key }) => choices[key] === 'mine' ? fields[key].copy(result, draft) : result, merged)
}
