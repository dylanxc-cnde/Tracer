import type {
  ApplicationChannel,
  CompensationEntry,
  CompensationPeriod,
  CompensationType,
  ContractType,
  FactOrigin,
  InternshipRequirement,
  PayBasis,
  RequirementImportance,
  RequirementItem,
  RequirementItemRule,
  RoleFamily,
  Seniority,
  WorkMode,
  WorkloadType,
} from '../../../../postings/types/postingDetails'

export type TextItemDraft = {
  id: string
  value: string
}

export type ResponsibilityDraft = TextItemDraft & {
  saved?: { index: number | null; value: string; origin: FactOrigin }
}

export type PostingInfoDraft = {
  canonicalPostingUrl: string
  sourcePlatform: string
  publishedOn: string
  postingLanguage: string
}

// Editor-only ID: keep the same pill when its name changes; never send this ID.
export type RequirementItemDraft = RequirementItem & {
  id: string
}

export type RequirementGroupDraft = {
  id: string
  itemRule: RequirementItemRule
  items: RequirementItemDraft[]
}

export type RequirementSectionDraft = {
  importance: RequirementImportance
  groups: RequirementGroupDraft[]
}

export type JobDetailsDraft = {
  positionTitle: string
  companyName: string
  departmentName: string
  externalJobId: string
  workloadType: WorkloadType | null
  roleFamilies: RoleFamily[]
  contractType: ContractType | null
  seniority: Seniority | null
  workModes: WorkMode[]
  primaryAddress: string
  addressCandidates: TextItemDraft[]
  internshipRequirement: InternshipRequirement | null
  eligibility: string
}

export type WorkConditionsDraft = {
  weeklyHours: { minimum: string; maximum: string } | null
  schedule: string | null
  travelRequirement: string | null
  startOn: string | null
  duration: string | null
}

export type WorkConditionField = keyof WorkConditionsDraft
export type WorkConditionTextField = Exclude<WorkConditionField, 'weeklyHours'>

export type CompensationEntryFields = {
  id: string
  saved?: CompensationEntry & { index: number | null }
  compensationType: CompensationType
  minimumAmount: string
  maximumAmount: string
  currency: string
  period: CompensationPeriod | null
  payBasis: PayBasis
  applicableGroups: (TextItemDraft & { saved?: string })[]
  paymentConditions: string
}

export type ApplicationFactsDraft = {
  channels: ApplicationChannel[]
  applicationUrl: string
  applicationDeadline: string
  requiredEmailSubject: string
}

export type ApplicationTextField = Exclude<keyof ApplicationFactsDraft, 'channels'>

// Type Definition: CardDraft
export type PostingCardUserDraft = {
  postingInfo: PostingInfoDraft
  roleSummary: string
  responsibilities: ResponsibilityDraft[]
  roleDomains: TextItemDraft[]
  requirements: RequirementSectionDraft[]
  jobDetails: JobDetailsDraft
  workConditions: WorkConditionsDraft
  compensationEntries: CompensationEntryFields[]
  benefits: TextItemDraft[]
  vacationDays: string
  applicationFacts: ApplicationFactsDraft
  requiredDocuments: TextItemDraft[]
  specialInstructions: TextItemDraft[]
  contactName: string
  contactRole: string
  contactEmail: string
  contactPhone: string
  companySummary: string
  industryTags: TextItemDraft[]
  employeeRange: string
  postingAlias: string
  tags: TextItemDraft[]
  userNotes: string
}
