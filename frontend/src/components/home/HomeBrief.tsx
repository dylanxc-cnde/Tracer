import { useState, type ReactNode } from 'react'
import { useFirstVisitLanguage } from '../../firstVisitLanguage'
import { createTask, localDate } from '../../home/api/home'
import { daysUntil, type DeadlineJob } from '../../home/briefDeadlines'
import { downloadBrief } from '../../home/downloadBrief'
import type { BriefJob, HomeOverview, ScheduleEvent } from '../../home/types/home'
import { formatDate, formatDateTime } from '../../presentation'
import { formatCompensationEntry, visiblePostingText } from '../posting-card/details/PostingCardFormatters'
import { getSafeHttpUrl } from '../posting-card/details/PostingCardSanitizers'
import { useHomeRecordsCopy } from './homeRecordsCopy'
import type { HomeRecordsRefresh } from './useRecordWrite'
import './HomeBrief.css'

type RenderJob = (place: string, job: BriefJob, label?: string) => ReactNode

function deadlineText(date: string, today: string, language: string) {
  const relative = new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(daysUntil(date, today), 'day')
  return `${formatDate(date, language)} · ${relative}`
}

function DeadlineDate({ date, today }: { date: string; today: string }) {
  const { language } = useFirstVisitLanguage()
  return <time dateTime={date} className={daysUntil(date, today) <= 3 ? 'home-brief__soon' : undefined}>{deadlineText(date, today, language)}</time>
}

export function BriefDeadlineList({ jobs, today, renderJob, place }: { jobs: DeadlineJob[]; today: string; renderJob: RenderJob; place: string }) {
  return <ul className="home-brief__deadlines">{jobs.map(job => <li key={job.card_key}>
    {renderJob(place, job)} <DeadlineDate date={job.deadline} today={today} />
  </li>)}</ul>
}

function SuggestedTask({ job, refresh }: { job: DeadlineJob; refresh: HomeRecordsRefresh }) {
  const { t } = useFirstVisitLanguage()
  const [operation, setOperation] = useState<{ id: string; status: 'saving' | 'added' | 'error' }>()
  const id = job.suggested_task_id
  const status = operation?.id === id ? operation.status : undefined
  async function add() {
    if (!id || status === 'saving' || status === 'added') return
    setOperation({ id, status: 'saving' })
    try {
      await createTask({ task_id: id, title: Array.from(`${t('applyTo')} ${job.title}`).slice(0, 200).join(''), due_on: job.deadline })
      setOperation({ id, status: 'added' })
      void refresh.start().result.catch(() => {})
    } catch {
      setOperation({ id, status: 'error' })
    }
  }
  return <article className="home-brief__pane" data-brief-block="task" aria-labelledby="home-brief-task">
    <h3 id="home-brief-task">{t('suggestedTask')}</h3>
    <p>{t('applyTo')} <strong>{job.title}</strong></p>
    {id && <button className="home-page__record-action" type="button" onClick={add} aria-disabled={status === 'saving' || status === 'added'}>
      {status === 'saving' ? t('addingTask') : status === 'error' ? t('retry') : t('addTask')}
    </button>}
    {(!id || operation?.status === 'added') && <p role="status">{t('taskAdded')}</p>}
    {status === 'error' && <p role="alert">{t('taskRetry')}</p>}
  </article>
}

export function HomeBrief({ data, jobs, deadlines, today, renderJob, refresh, interviews, headerActions, savedJobs }: {
  data: HomeOverview; jobs: BriefJob[]; deadlines: DeadlineJob[]; today: string; renderJob: RenderJob; refresh: HomeRecordsRefresh
  interviews: ScheduleEvent[]; headerActions?: ReactNode; savedJobs: (summary: ReactNode) => ReactNode
}) {
  const { t, language, copy } = useHomeRecordsCopy()
  const number = new Intl.NumberFormat(language)
  const applications = data.applications.map(({ record }) => record)
  const applied = new Set(applications.map(record => record.card_key))
  const toApply = deadlines.find(job => !applied.has(job.card_key))
  const suggestion = deadlines.find(job => job.suggested_task_id && !applied.has(job.card_key)) ?? toApply
  const [interview] = interviews
  const interviewFirst = interview && (!toApply || localDate(new Date(interview.starts_at)) <= toApply.deadline)
  const upcomingIds = new Set(data.upcoming.events.map(({ event }) => event.event_id))
  const interviewLink = (event: ScheduleEvent, label: string) => <a href={`#home-interview-${event.event_id}`}>{label}</a>
  const cards = new Map(data.recent_jobs.map(({ card }) => [card.card_key, card]))
  const lead = cards.get((interviewFirst ? interview.card_key : toApply?.card_key) ?? '')?.posting
  const company = visiblePostingText(lead?.identity.company_name?.value)
  const leadPay = lead?.compensation.entries.find(entry => entry.period === 'hour' && entry.compensation_type === 'base_salary')
  const requirements = lead?.requirements.groups.filter(group => group.origin === 'source' && group.item_rule === 'all_of')
    .flatMap(group => group.items.filter(item => !item.is_example).map(item => visiblePostingText(item.name)))
    .filter((item): item is string => item !== null).slice(0, 2) ?? []
  const source = [...(lead?.requirements.source.source_urls ?? []), lead?.identity.canonical_posting_url?.value ?? null]
    .map(getSafeHttpUrl).find(Boolean)
  const excerpt = lead?.requirements.source.excerpts.find(text => text.trim())
  const schedule = data.upcoming.events.map(({ event }) => event).filter(event => !event.cancelled)
  if (interview && !upcomingIds.has(interview.event_id)) schedule.push(interview)
  const plans = [
    ...schedule.filter(event => !interviewFirst || event.event_id !== interview.event_id)
      .map(event => ({ key: event.event_id, date: localDate(new Date(event.starts_at)), event } as const)),
    ...data.upcoming.tasks.flatMap(task => task.due_on ? [{ key: task.task_id, date: task.due_on, task } as const] : []),
    ...deadlines.filter(job => interviewFirst || job !== toApply).map(job => ({ key: job.card_key, date: job.deadline, job } as const)),
  ].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 2)
  const month = new Intl.DateTimeFormat(language, { month: 'short', timeZone: 'UTC' })
  const stages = [['saved', jobs.length], ['applied', applications.length],
    ['interviewing', applications.filter(record => record.status === 'interviewing').length],
    ['offers', applications.filter(record => record.status === 'offer').length]] as const
  const paid = jobs.filter(job => job.hourly_eur)
  function download() {
    const datedJob = (job: DeadlineJob, highlight = false) => ({ text: job.title, date: {
      value: job.deadline, label: deadlineText(job.deadline, today, language), soon: highlight && daysUntil(job.deadline, today) <= 3,
    } })
    const appointment = interview && { text: interview.title, date: { value: interview.starts_at, label: formatDateTime(interview.starts_at, language) } }
    downloadBrief(language, t('brief'), today, [
      { heading: t('nextStep'), rows: interviewFirst && appointment ? [appointment] : toApply ? [datedJob(toApply, true)] : [{ text: t('reviewSaved') }] },
      { heading: t('progress'), rows: stages.map(([label, count]) => ({ text: `${t(label)} · ${number.format(count)}` })) },
      { heading: t('briefDeadlines'), rows: deadlines.length ? deadlines.map((job, index) => datedJob(job, !!interviewFirst && index === 0)) : [{ text: t('briefNoDate') }] },
      { heading: t('briefPay'), rows: [{ text: `${number.format(paid.length)} / ${number.format(jobs.length)} · ${t('briefPayKnown')}` }, ...paid.map(job => ({ text: job.title }))] },
      ...(suggestion ? [{ heading: t('suggestedTask'), rows: [{ ...datedJob(suggestion), text: `${t('applyTo')} ${suggestion.title}` }] }] : []),
      ...(appointment && !interviewFirst ? [{ heading: t('nextInterview'), rows: [appointment] }] : []),
    ])
  }
  return <section className="home-brief" aria-labelledby="home-brief-title">
    <header className="home-brief__header">
      <div><h1 id="home-brief-title">{t('brief')}</h1><time dateTime={today}>{formatDate(today, language)}</time></div>
      <div>{headerActions}<button className="home-page__record-action" type="button" onClick={download}>{t('downloadBrief')}</button></div>
    </header>
    <div className="home-brief__grid">
      <article className="home-brief__pane" data-brief-block="next" aria-labelledby="home-brief-next">
        <div className="home-brief__lead-date">
          {interviewFirst ? <>{t('nextInterview')} · <time dateTime={interview.starts_at}>{formatDateTime(interview.starts_at, language)}</time></>
            : toApply ? <>{t('deadline')} · <DeadlineDate date={toApply.deadline} today={today} /></> : t('nextStep')}
        </div>
        <h2 id="home-brief-next">{interviewFirst ? interview.title : toApply?.title ?? t('reviewSaved')}</h2>
        {company && <p>{company}</p>}
        <div className="home-brief__lead-action">
          <p>{[leadPay && formatCompensationEntry(leadPay, language), ...requirements].filter(Boolean).join(' · ')}</p>
          {interviewFirst ? interviewLink(interview, t('viewInterview')) : toApply ? renderJob('next', toApply, t('viewJob'))
            : <a href="#home-recent-jobs-title">{t('reviewSaved')}</a>}
        </div>
      </article>
      <aside className="home-brief__pane home-brief__plans" data-brief-block="deadlines" aria-labelledby="home-brief-deadlines">
        <h2 id="home-brief-deadlines">{t('upcomingPlans')}</h2>
        {plans.length ? <ul>{plans.map(plan => <li key={plan.key}>
          <time dateTime={plan.date} aria-label={formatDate(plan.date, language)}>
            {month.format(new Date(plan.date))}<strong>{number.format(Number(plan.date.slice(-2)))}</strong>
          </time>
          <div>{'event' in plan ? <>{plan.event.kind === 'interview' ? interviewLink(plan.event, plan.event.title)
            : <a href={`#home-schedule-event-${plan.key}`}>{plan.event.title}</a>}<p>{copy(plan.event.kind)}</p></>
            : 'task' in plan ? <><a href={`#home-schedule-task-${plan.key}`}>{plan.task.title}</a><p>{copy('taskDue')}</p></>
              : <>{renderJob('preview', plan.job)}<p>{t('deadline')}</p></>}</div>
        </li>)}</ul> : <p>{t('noOtherPlans')}</p>}
        {deadlines.length > 0 && <a href="#home-application-deadlines">{t('briefAll')}</a>}
      </aside>
    </div>
    {savedJobs(<dl className="home-brief__stages" data-brief-block="progress" aria-label={t('progress')}>{stages.map(([label, count]) => <div key={label}>
      <dt>{t(label)}</dt><dd>{number.format(count)}</dd>
    </div>)}</dl>)}
    <div className="home-brief__insights">
      <article className="home-brief__pane" data-brief-block="pay" aria-labelledby="home-brief-pay">
        <h3 id="home-brief-pay">{t('briefPay')}</h3>
        <p><strong>{number.format(paid.length)} / {number.format(jobs.length)}</strong> · {t('briefPayKnown')}</p>
        {paid.length > 0 && <details><summary>{t('briefSeeJobs')}</summary><ul>{paid.map(job => <li key={job.card_key}>{renderJob('pay', job)}</li>)}</ul></details>}
      </article>
      {toApply && !interviewFirst && requirements.length > 0 && <article className="home-brief__pane">
        <h3>{t('requirements')}</h3><p>{requirements.join(' · ')}</p>
        {source ? <a href={source} target="_blank" rel="noreferrer">{t('briefSource')}</a>
          : excerpt ? <details><summary>{t('briefSource')}</summary><blockquote>{excerpt}</blockquote></details>
            : renderJob('requirements', toApply, t('viewJob'))}
      </article>}
    </div>
    {suggestion && <SuggestedTask job={suggestion} refresh={refresh} />}
  </section>
}
