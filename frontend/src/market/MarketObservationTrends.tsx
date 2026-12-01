import type { CSSProperties, Ref } from 'react'
import { formatDay, formatWindow } from './observations'
import type { MarketObservation, ObservedJob, ObservedPeriod } from './observations'

export function MarketObservationTrends({ observation, jobs, briefHeading, briefChanged, onPeriod, onIndustry }: {
  observation: MarketObservation
  jobs: ObservedJob[]
  briefHeading: Ref<HTMLHeadingElement>
  briefChanged: boolean
  onPeriod: (period: ObservedPeriod) => void
  onIndustry: (industry: string) => void
}) {
  const previous = jobs.filter(job => job.period === 'previous').length
  const currentJobs = jobs.filter(job => job.period === 'current')
  const current = currentJobs.length
  const unknown = jobs.filter(job => job.period === 'unknown').length
  const outside = jobs.filter(job => job.period === 'outside').length
  const afterObservation = jobs.filter(job => job.period === 'after_observation').length
  const industries = new Map<string, number>()
  for (const job of currentJobs) {
    if (job.industry) industries.set(job.industry, (industries.get(job.industry) ?? 0) + 1)
  }
  const industryRows = [...industries].sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b, 'de'))
  const trend = current - previous
  const scale = Math.max(previous, current, 1)

  return <section className="market-evidence__trends" aria-labelledby="market-evidence-trend-title">
    <div>
      <h3 id="market-evidence-trend-title">New postings by period</h3>
      <p>Counts from {observation.cohort.label}, using stated publication dates.</p>
      {observation.comparable
        ? <p>{trend === 0 ? 'No change between periods.' : `${Math.abs(trend)} ${trend > 0 ? 'more' : 'fewer'} new ${Math.abs(trend) === 1 ? 'posting' : 'postings'} in the current period.`}</p>
        : <p>These periods are not comparable. The windows must be complete, equal in length and consecutive.</p>}
      <ul className="market-evidence__periods" aria-label="Publication periods">
        {(['previous', 'current'] as const).map(period => {
          const count = period === 'previous' ? previous : current
          const window = observation[period]
          return <li key={period}>
            <button type="button" onClick={() => onPeriod(period)} style={{ '--market-bar': `${count / scale * 100}%` } as CSSProperties}>
              <span>{period === 'previous' ? 'Previous period' : 'Current period'}</span>
              <strong>{count}</strong><small>{formatWindow(window)}{window.complete ? '' : ' · Partial'}</small>
            </button>
          </li>
        })}
      </ul>
      {unknown > 0 && <button type="button" onClick={() => onPeriod('unknown')}>Publication date unknown ({unknown})</button>}
      {outside > 0 && <button type="button" onClick={() => onPeriod('outside')}>Outside these periods ({outside})</button>}
      {afterObservation > 0 && <button type="button" onClick={() => onPeriod('after_observation')}>After observation date ({afterObservation})</button>}
    </div>
    <div>
      <h3>Industry hotspots</h3>
      <p>Current-period new postings within the active filters.</p>
      {industryRows.length > 0 ? <ul className="market-evidence__industries">
        {industryRows.map(([industry, count]) => <li key={industry}>
          <button type="button" onClick={() => onIndustry(industry)}><span>{industry}</span><strong>{count}</strong></button>
        </li>)}
      </ul> : <p>No recorded industries for these new postings.</p>}
      {currentJobs.some(job => !job.industry) && <p>{currentJobs.filter(job => !job.industry).length} with industry unknown.</p>}
    </div>
    <section className="market-evidence__brief" aria-labelledby="market-evidence-brief-title">
      <h3 id="market-evidence-brief-title" ref={briefHeading} tabIndex={-1}
        aria-describedby={briefChanged ? 'market-evidence-brief-date' : undefined}>Market brief</h3>
      <p id="market-evidence-brief-date" role={briefChanged ? 'status' : undefined}>
        {briefChanged ? 'The Market observation changed since Home. Showing the current batch observed ' : 'Observed '}
        <time dateTime={observation.observed_on}>{formatDay(observation.observed_on)}</time>.{' '}
        {current} new {current === 1 ? 'posting matches' : 'postings match'} the current filters.
        {industryRows[0] && ` ${industryRows[0][0]} has ${industryRows[0][1]}, the highest recorded count${industryRows[1]?.[1] === industryRows[0][1] ? ' (tied)' : ''}.`}
      </p>
      <p>Source <a href={observation.source.url} target="_blank" rel="noreferrer">{observation.source.name}</a> · Method {observation.cohort.method_version}
        {observation.source.license_url && <> · <a href={observation.source.license_url} target="_blank" rel="noreferrer">Source license</a></>}
      </p>
      {observation.source.attribution && <p>{observation.source.attribution}</p>}
    </section>
  </section>
}
