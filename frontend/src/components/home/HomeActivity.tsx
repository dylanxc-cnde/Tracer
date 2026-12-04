import { cloneElement, useCallback, useMemo, useRef } from 'react'
import { ActivityCalendar } from 'react-activity-calendar'
import { localDate } from '../../home/api/home'
import { useFirstVisitLanguage } from '../../firstVisitLanguage'
import { activityMessage } from '../../pages/activityMessages'
import { formatDate, formatDateTime } from '../../presentation'
import { providerBudgetFormatter } from '../../settings/providerBudget'
import type { HomeActivityData, HomeOverview } from '../../home/types/home'

export function HomeActivity({ overview, activity, error, loading, year, today, retry }: {
  overview: HomeOverview | null; activity: HomeActivityData | null; error: string | null
  loading: boolean; year: number; today: string; retry: () => void
}) {
  const { t, language } = useFirstVisitLanguage()
  const budgetFormat = providerBudgetFormatter(language)
  const calendarLabels = useMemo(() => {
    const month = new Intl.DateTimeFormat(language, { month: 'short', timeZone: 'UTC' })
    const weekday = new Intl.DateTimeFormat(language, { weekday: 'short', timeZone: 'UTC' })
    return {
      months: Array.from({ length: 12 }, (_, index) => month.format(new Date(Date.UTC(2023, index, 1)))),
      weekdays: Array.from({ length: 7 }, (_, index) => weekday.format(new Date(Date.UTC(2023, 0, index + 1)))),
    }
  }, [language])
  const number = new Intl.NumberFormat(language)
  const plural = new Intl.PluralRules(language)
  const calendar = useRef<HTMLDivElement>(null)
  const bindRetry = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      if (document.activeElement !== button) return
      queueMicrotask(() => {
        if (!button.isConnected && document.activeElement === document.body) calendar.current?.focus({ preventScroll: true })
      })
    }
  }, [])
  const days = useMemo(() => {
    if (!activity) return []
    const counts = new Map<string, number>()
    const seen = new Set<string>()
    for (const event of activity.events) {
      if (seen.has(event.event_id)) continue
      seen.add(event.event_id)
      const day = localDate(new Date(event.occurred_at))
      counts.set(day, (counts.get(day) ?? 0) + 1)
    }
    const cells = []
    // UTC enumerates date facts only; event bucketing above uses device-local time.
    const day = new Date(Date.UTC(year, 0, 1))
    while (day.getUTCFullYear() === year) {
      const date = day.toISOString().slice(0, 10)
      const count = counts.get(date) ?? 0
      cells.push({ date, count, level: Math.min(4, count) })
      day.setUTCDate(day.getUTCDate() + 1)
    }
    return cells
  }, [activity, year])
  const dayLabels = useMemo(() => new Map(days.map(({ date }) => [date, formatDate(date, language)])), [days, language])
  const first = activity?.recording_started_at ? localDate(new Date(activity.recording_started_at)) : null
  return <>
    <section className="home-page__activity" aria-labelledby="home-activity-title">
      <div className="home-page__section-heading">
        <h2 className="home-page__section-title" id="home-activity-title">{t('calendar')}</h2>
        <span className="home-page__activity-period">{year}</span>
        <span className="home-page__refresh-status" role="status">{loading && (activity || error) ? t('calendarRefreshing') : ''}</span>
      </div>
      <div aria-busy={loading}>
        {error ? <div className="home-page__load-error"><p role="alert">{t('activityFailed')}</p><button ref={bindRetry} className="home-page__record-action" type="button" aria-disabled={loading} onClick={retry}>{t('retryActivity')}</button></div> : activity ? <>
          {!first && <p className="home-page__empty">{t('noCalendar')}</p>}
          <div ref={calendar} className="home-page__activity-scroll" role="region" aria-labelledby="home-activity-title" tabIndex={0}>
            <ActivityCalendar data={days} className="home-page__activity-calendar" colorScheme="light" blockSize={11} blockMargin={3} blockRadius={3} fontSize={14} weekStart={1} showWeekdayLabels={['mon', 'wed', 'fri', 'sun']} showTotalCount={false}
              theme={{ light: ['var(--color-surface-muted)', 'var(--color-action-primary)'] }}
              labels={{ ...calendarLabels, legend: { less: t('calendarLess'), more: t('calendarMore') } }}
              renderBlock={(block, cell) => {
                const future = cell.date > today
                const unrecorded = !first || cell.date < first
                const count = `${number.format(cell.count)} ${t(plural.select(cell.count) === 'one' ? 'entryOne' : 'entryMany')}`
                const label = `${dayLabels.get(cell.date) ?? formatDate(cell.date, language)}: ${future ? t('futureDate') : unrecorded ? t('noCalendarHistory') : count}`
                return cloneElement(block, { role: 'img', 'aria-label': label, className: future ? 'home-page__activity-day--future' : unrecorded ? 'home-page__activity-day--unrecorded' : undefined, children: <title>{label}</title> })
              }} />
          </div>
        </> : <p role="status">{activityMessage(language, 'loading')}</p>}
      </div>
    </section>
    {overview && <>
      <section aria-labelledby="home-recent-activity-title"><div className="home-page__section-heading"><h2 className="home-page__section-title" id="home-recent-activity-title">{t('recentActivity')}</h2></div>
        {overview.recent_activity.length ? <ul className="home-page__recent-list">
          {overview.recent_activity.map(({ event, card_missing }) => <li className="home-page__record-activity" key={event.event_id}>
            <span>{activityMessage(language, event.kind)}{card_missing ? ` · ${activityMessage(language, 'jobDeleted')}` : ''}</span>
            <time dateTime={event.occurred_at}>{formatDateTime(event.occurred_at, language)}</time>
          </li>)}
        </ul> : <p className="home-page__empty">{t('noRecentActivity')}</p>}
      </section>
      <section className="home-page__usage" aria-labelledby="home-usage-title">
        <h2 className="home-page__usage-title" id="home-usage-title">{t('homeAiUsage')}</h2>
        <dl className="home-page__usage-metrics">
          <div><dt>{t('homeAiCost')}</dt><dd>{t('homeAiUsageUnavailable')}</dd></div>
          <div><dt>{t('homeAiTokens')}</dt><dd>{t('homeAiUsageUnavailable')}</dd></div>
        </dl>
        <h3 className="home-page__budget-title">{t('homeMonthlyBudgets')}</h3>
        {overview.ai_usage.providers.length ? <dl className="home-page__provider-budgets">
          {overview.ai_usage.providers.map(provider => <div key={provider.provider_key}>
            <dt>{provider.display_name} · {provider.provider}</dt>
            <dd>{provider.monthly_budget_usd === null ? t('providerBudgetUnset') : budgetFormat.format(provider.monthly_budget_usd)}</dd>
          </div>)}
        </dl> : <p className="home-page__empty">{t('homeNoProviderBudget')}</p>}
      </section>
    </>}
  </>
}
