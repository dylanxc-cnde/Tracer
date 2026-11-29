import type { MarketObservation, ObservedPeriod } from './observations'

export type ObservationPeriodSelection = ObservedPeriod | 'all'

export type MarketObservationReturn = {
  observation: MarketObservation
  conditions: { region: string; role: string }
  period: ObservationPeriodSelection
  industry: string
  view: 'list' | 'map'
  selectedId: string | null
  limit: number
  missingCardKeys: ReadonlySet<string>
}
