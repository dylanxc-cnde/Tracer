import type { MarketObservation, ObservedJob, ObservedPeriod } from './observations'

export type ObservedPostingReference = {
  fileSha256: string
  workspaceFile?: string
  postingId: string
  sourceUrl: string
  evidenceUrl: string
  title: string
  employer: string | null
  publishedOn: string | null
  workMode: ObservedJob['work_mode']
  postedWorkplaceAddress: string | null
}

export type ObservationPeriodSelection = ObservedPeriod | 'all'

export type ObservationReturnFocus = { target: 'selection' } | { target: 'posting'; id: string }

export type ObservationView = {
  conditions: { region: string; role: string }
  period: ObservationPeriodSelection
  industry: string
  view: 'list' | 'map'
  selectedId: string | null
  limit: number
}

export type TrackedPostingReturn = {
  fileSha256: string
  previous: ObservationView
}

export type MarketObservationReturn = ObservationView & {
  observation: MarketObservation
  workspaceFile?: string
  focus: ObservationReturnFocus
  observedPostingId?: string
  missingCardKeys: ReadonlySet<string>
  trackedPosting?: TrackedPostingReturn
  recheckBeforeFocus?: true
}
