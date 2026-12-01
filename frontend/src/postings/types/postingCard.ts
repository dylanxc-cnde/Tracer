import type {
  ApplicationChannel,
  CompensationEntry,
  CompensationPeriod,
  CompensationType,
  ContractType,
  FactOrigin,
  InternshipRequirement,
  PayBasis,
  PostingDetails,
  RequirementImportance,
  RequirementItem,
  RequirementItemRule,
  RoleFamily,
  Seniority,
  WorkMode,
  WorkloadType,
} from './postingDetails'

export type CreatePostingCardRequest = {
  creation_id: string
  import_key: string
  expected_workspace_id?: string
  expected_workspace_file?: string
  posting: PostingDetails
  posting_alias: string | null
  user_notes: string | null
  tags: string[]
  observed_posting?: { file_sha256: string; posting_id: string }
}

export type PostingCard = {
  card_key: string
  import_key: string
  schema_version: number
  revision?: number
  created_at: string
  posting: PostingDetails
  compensation_lineage?: readonly { key: string; original: CompensationEntry | null }[]
  posting_alias: string | null
  user_notes: string | null
  tags: string[]
}

export type UpdateRequirementGroupRequest = {
  importance: RequirementImportance
  item_rule: RequirementItemRule
  items: RequirementItem[]
}

export type UpdateCompensationEntryRequest = {
  compensation_type: CompensationType
  minimum_amount: number | null
  maximum_amount: number | null
  currency: string | null
  period: CompensationPeriod | null
  pay_basis: PayBasis
  applicable_groups: string[]
  payment_conditions: string | null
}

export type UpdatePostingCardFields = {
  canonical_posting_url: string | null
  source_platform: string | null
  published_on: string | null
  posting_language: string | null
  role_summary: string | null
  responsibilities: string[]
  role_domains: string[]
  requirement_groups: UpdateRequirementGroupRequest[]
  position_title: string | null
  company_name: string | null
  department_name: string | null
  external_job_id: string | null
  workload_type: WorkloadType | null
  role_families: RoleFamily[]
  contract_type: ContractType | null
  seniority: Seniority | null
  work_modes: WorkMode[]
  primary_address: string | null
  address_candidates: string[]
  internship_requirement: InternshipRequirement | null
  eligibility: string | null
  weekly_hours_minimum: number | null
  weekly_hours_maximum: number | null
  schedule: string | null
  travel_requirement: string | null
  start_on: string | null
  duration: string | null
  compensation_entries: UpdateCompensationEntryRequest[]
  benefits: string[]
  vacation_days: number | null
  application_channels: ApplicationChannel[]
  application_url: string | null
  application_deadline: string | null
  required_email_subject: string | null
  required_documents: string[]
  special_instructions: string[]
  contact_name: string | null
  contact_role: string | null
  contact_email: string | null
  contact_phone: string | null
  company_summary: string | null
  industry_tags: string[]
  employee_range: string | null
  posting_alias: string | null
  user_notes: string | null
  tags: string[]
}

export type UpdatePostingCardRequest = UpdatePostingCardFields & {
  expected_revision: number
  changed_fields: Array<keyof UpdatePostingCardFields>
  responsibility_indices?: (number | null)[]
  compensation_indices?: (number | null)[]
}

export type PostingCardResponsibility = PostingDetails['role_content']['responsibilities'][number]

export type PostingCardUpdateExpectations = {
  workspaceFile?: string | null
  responsibilities?: readonly PostingCardResponsibility[]
  compensationOrigins?: readonly (FactOrigin | null)[]
  compensationKeys?: readonly (string | null)[]
  compensationBaselineKeys?: readonly string[]
}

export type PostingCardUpdate = (
  cardKey: string,
  request: UpdatePostingCardRequest,
  expected?: PostingCardUpdateExpectations,
) => Promise<PostingCard>

export type PostingSourceCheckResult = 'listed' | 'not_listed' | 'unable_to_confirm'

export type RecordPostingSourceCheckRequest = {
  check_id: string
  result: PostingSourceCheckResult
}

export type PostingSourceCheck = RecordPostingSourceCheckRequest & {
  recorded_at: string
}

export type PostingSourceObservation = Pick<PostingSourceCheck, 'result' | 'recorded_at'>

export type WatchedPostingCardIdentity = {
  posting_alias: string | null
  position_title: string | null
  company_name: string | null
  primary_address?: string | null
  external_job_id?: string | null
}

export type WatchedPostingCard = {
  card_key: string
  watch_id: string
  watched_at: string
  card_identity?: WatchedPostingCardIdentity | null
  last_source_check?: PostingSourceObservation | null
  last_source_check_unavailable?: boolean
}

export type PostingWatchChange =
  | { cardKey: string; watching: true }
  | { cardKey: string; watching: false; watchId: string }
