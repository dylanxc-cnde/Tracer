import type { CSSProperties, Ref } from 'react'
import { formatDate } from '../presentation'
import { useMarketObservedCopy } from './marketObservedCopy'
import { formatWindow } from './observations'
import type { MarketObservation, ObservedJob, ObservedPeriod } from './observations'

export function MarketObservationTrends({ observation, jobs, briefHeading, briefChanged, onPeriod, onIndustry }: {
  observation: MarketObservation
  jobs: ObservedJob[]
  briefHeading: Ref<HTMLHeadingElement>
  briefChanged: boolean
  onPeriod: (period: ObservedPeriod) => void
  onIndustry: (industry: string) => void
}) {
  const { copy, language } = useMarketObservedCopy()
  const numbers = new Intl.NumberFormat(language)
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
  const industryRows = [...industries].sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b, language))
  const unknownIndustry = currentJobs.filter(job => !job.industry).length
  const topIndustry = industryRows[0]
  const trend = current - previous
  const trendMessage = trend === 0 ? 'noPeriodChange'
    : trend === 1 ? 'oneMorePosting' : trend === -1 ? 'oneFewerPosting'
    : trend > 0 ? 'morePostings' : 'fewerPostings'
  const scale = Math.max(previous, current, 1)

  return <section className="market-evidence__trends" aria-labelledby="market-evidence-trend-title">
    <div>
      <h3 id="market-evidence-trend-title">{copy('newByPeriod')}</h3>
      <p>{copy('periodSource', observation.cohort.label)}</p>
      {observation.comparable
        ? <p>{copy(trendMessage, Math.abs(trend))}</p>
        : <p>{copy('periodsNotComparable')}</p>}
      <ul className="market-evidence__periods" aria-label={copy('publicationPeriods')}>
        {(['previous', 'current'] as const).map(period => {
          const count = period === 'previous' ? previous : current
          const window = observation[period]
          return <li key={period}>
            <button type="button" onClick={() => onPeriod(period)} style={{ '--market-bar': `${count / scale * 100}%` } as CSSProperties}>
              <span>{copy(period === 'previous' ? 'priorPeriod' : 'currentPeriod')}</span>
              <strong>{numbers.format(count)}</strong><small>{formatWindow(window, language)}{window.complete ? '' : ` · ${copy('partialPeriod')}`}</small>
            </button>
          </li>
        })}
      </ul>
      {unknown > 0 && <button type="button" onClick={() => onPeriod('unknown')}>{copy('unknownPeriod')} ({numbers.format(unknown)})</button>}
      {outside > 0 && <button type="button" onClick={() => onPeriod('outside')}>{copy('outsidePeriods')} ({numbers.format(outside)})</button>}
      {afterObservation > 0 && <button type="button" onClick={() => onPeriod('after_observation')}>{copy('afterObservation')} ({numbers.format(afterObservation)})</button>}
    </div>
    <div>
      <h3>{copy('industryHotspots')}</h3>
      <p>{copy('industriesInFilters')}</p>
      {industryRows.length > 0 ? <ul className="market-evidence__industries">
        {industryRows.map(([industry, count]) => <li key={industry}>
          <button type="button" onClick={() => onIndustry(industry)}><span>{industry}</span><strong>{numbers.format(count)}</strong></button>
        </li>)}
      </ul> : <p>{copy('noIndustries')}</p>}
      {unknownIndustry > 0 && <p>{copy('unknownIndustryCount', unknownIndustry)}</p>}
    </div>
    <section className="market-evidence__brief" aria-labelledby="market-evidence-brief-title">
      <h3 id="market-evidence-brief-title" ref={briefHeading} tabIndex={-1}
        aria-describedby={briefChanged ? 'market-evidence-brief-date' : undefined}>{copy('brief')}</h3>
      <p id="market-evidence-brief-date" role={briefChanged ? 'status' : undefined}>
        {copy(briefChanged ? 'briefChanged' : 'observedDate')}{' '}
        <time dateTime={observation.observed_on}>{formatDate(observation.observed_on, language)}</time>{language === 'zh-CN' ? '。' : '. '}
        {copy(current === 1 ? 'countMatchingOne' : 'countMatchingMany', current)}
        {topIndustry && ` ${copy(industryRows[1]?.[1] === topIndustry[1] ? 'tiedIndustry' : 'topIndustry', ...topIndustry)}`}
      </p>
      <p>{copy('source')} <a href={observation.source.url} target="_blank" rel="noreferrer">{observation.source.name}</a> · {copy('method')} {observation.cohort.method_version}
        {observation.source.license_url && <> · <a href={observation.source.license_url} target="_blank" rel="noreferrer">{copy('sourceLicense')}</a></>}
      </p>
      {observation.source.attribution && <p>{observation.source.attribution}</p>}
    </section>
  </section>
}
