import type { MarketObservation, ObservedPeriod } from './observations'

export type ObservedPostingReference = {
  fileSha256: string
  postingId: string
  sourceUrl: string
}

export type ObservationPeriodSelection = ObservedPeriod | 'all'

export type ObservationReturnFocus = { target: 'selection' } | { target: 'posting'; id: string }

export type MarketObservationReturn = {
  observation: MarketObservation
  conditions: { region: string; role: string }
  period: ObservationPeriodSelection
  industry: string
  view: 'list' | 'map'
  selectedId: string | null
  focus: ObservationReturnFocus
  limit: number
  missingCardKeys: ReadonlySet<string>
}
