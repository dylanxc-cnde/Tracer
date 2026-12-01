import { useLayoutEffect, useRef, useState } from 'react'
import { IconArrowRight, IconFileText } from '@tabler/icons-react'
import { formatDay, formatWindow, getMarketObservation, MarketObservationWorkspaceError } from '../../market/observations'
import type { MarketObservation } from '../../market/observations'
import { useInformationHeight } from '../motion/useInformationHeight'

const formatCount = new Intl.NumberFormat('en-GB')

type BriefRead = {
  workspaceFile?: string
  observation: MarketObservation | null | undefined
  reading: boolean
  error: string | null
}

function BriefEvidence({ observation }: { observation: MarketObservation }) {
  const counts = { current: 0, previous: 0 }
  for (const job of observation.jobs) {
    if (job.period === 'current' || job.period === 'previous') counts[job.period] += 1
  }
  const difference = counts.current - counts.previous
  return <div className="home-page__brief-evidence">
    <p>Observed <time dateTime={observation.observed_on}>{formatDay(observation.observed_on)}</time> · {observation.cohort.label}</p>
    <dl className="home-page__brief-periods">
      {(['previous', 'current'] as const).map(period => <div key={period}>
        <dt>{period === 'previous' ? 'Previous period' : 'Current period'}</dt>
        <dd><strong>{formatCount.format(counts[period])}</strong> {counts[period] === 1 ? 'new posting' : 'new postings'}</dd>
        <dd className="home-page__brief-window">{formatWindow(observation[period])}{observation[period].complete ? '' : ' · Partial'}</dd>
      </div>)}
    </dl>
    <p>{!observation.comparable ? 'The periods are not comparable.' : difference === 0 ? 'No change between periods.'
      : `${formatCount.format(Math.abs(difference))} ${difference > 0 ? 'more' : 'fewer'} than the previous period.`}</p>
    <p className="home-page__brief-source">Source <a href={observation.source.url} target="_blank" rel="noreferrer">{observation.source.name}</a>
      {observation.source.license_url && <> · <a href={observation.source.license_url} target="_blank" rel="noreferrer">Source license</a></>}
    </p>
    {observation.source.attribution && <p className="home-page__brief-source">{observation.source.attribution}</p>}
  </div>
}

export function HomeMarketBrief({ workspaceFile, onOpenMarketBrief }: {
  workspaceFile?: string
  onOpenMarketBrief: (fileSha256: string | null, workspaceFile?: string) => void
}) {
  const [read, setRead] = useState<BriefRead>()
  const current = read?.workspaceFile === workspaceFile ? read : undefined
  const observation = current?.observation
  const reading = current?.reading ?? false
  const error = current?.error ?? null
  const activeRead = useRef<AbortController | null>(null)
  const { frameRef, contentRef, animateHeight } = useInformationHeight()

  useLayoutEffect(() => () => {
    activeRead.current?.abort()
    activeRead.current = null
  }, [workspaceFile])
  useLayoutEffect(animateHeight, [animateHeight, observation, reading, error])

  async function readBrief() {
    if (activeRead.current) return
    const request = new AbortController()
    activeRead.current = request
    setRead({ workspaceFile, observation, reading: true, error })
    try {
      const saved = await getMarketObservation(request.signal, workspaceFile)
      if (!request.signal.aborted) {
        setRead({ workspaceFile, observation: saved, reading: false, error: null })
      }
    } catch (reason) {
      if (!request.signal.aborted) setRead({ workspaceFile, observation, reading: false,
        error: reason instanceof MarketObservationWorkspaceError
          ? 'Could not verify the original workspace. Reopen it and retry the market brief.' : 'Could not read the market brief.',
      })
    } finally {
      if (activeRead.current === request) activeRead.current = null
    }
  }

  return <section className="home-page__market" aria-labelledby="home-market-title">
    <div className="home-page__market-heading">
      <span className="home-page__brief-icon" aria-hidden="true"><IconFileText /></span>
      <h3 id="home-market-title">Market brief</h3>
    </div>
    <div className="information-height" ref={frameRef}><div className="home-page__brief-copy" ref={contentRef}>
      {reading && <p role="status">{observation === undefined ? 'Reading market brief…' : 'Updating market brief…'}</p>}
      {error && !reading && <p role="alert">{error}{observation && ' The last loaded batch is still available.'}</p>}
      {observation === null && <p>No saved observation batch.</p>}
      {observation && <BriefEvidence key={observation.file_sha256} observation={observation} />}
    </div></div>
    <div className="home-page__brief-actions">
      <button type="button" aria-disabled={reading} onClick={() => void readBrief()}>
        {error ? 'Retry market brief' : observation === undefined ? 'Read market brief' : 'Refresh market brief'}
      </button>
      <button type="button" onClick={() => onOpenMarketBrief(observation?.file_sha256 ?? null, workspaceFile)}>
        Open observation in Market <IconArrowRight aria-hidden="true" />
      </button>
    </div>
  </section>
}
