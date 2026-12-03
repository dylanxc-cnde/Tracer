import { useState, type ReactNode } from 'react'
import { useFirstVisitLanguage } from '../../firstVisitLanguage'
import { createTask, localDate } from '../../home/api/home'
import { daysUntil, type DeadlineJob } from '../../home/briefDeadlines'
import { downloadBrief } from '../../home/downloadBrief'
import type { BriefJob, HomeOverview, ScheduleEvent } from '../../home/types/home'
import { formatDate, formatDateTime } from '../../presentation'
import type { HomeRecordsRefresh } from './useRecordWrite'
import './HomeBrief.css'

type RenderJob = (place: string, job: BriefJob) => ReactNode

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

export function HomeBrief({ data, jobs, deadlines, today, renderJob, refresh, interview }: {
  data: HomeOverview; jobs: BriefJob[]; deadlines: DeadlineJob[]; today: string; renderJob: RenderJob; refresh: HomeRecordsRefresh; interview?: ScheduleEvent
}) {
  const { t, language } = useFirstVisitLanguage()
  const number = new Intl.NumberFormat(language)
  const applications = data.applications.map(({ record }) => record)
  const applied = new Set(applications.map(record => record.card_key))
  const toApply = deadlines.find(job => !applied.has(job.card_key))
  const suggestion = deadlines.find(job => job.suggested_task_id && !applied.has(job.card_key)) ?? toApply
  const interviewFirst = interview && (!toApply || localDate(new Date(interview.starts_at)) <= toApply.deadline)
  const interviewDetails = interview && <><a href={`#home-interview-${interview.event_id}`}>{interview.title}</a>
    <time dateTime={interview.starts_at}>{formatDateTime(interview.starts_at, language)}</time></>
  const stages = [['saved', jobs.length], ['applied', applications.length],
    ['interviewing', applications.filter(record => record.status === 'interviewing').length],
    ['offers', applications.filter(record => record.status === 'offer').length]] as const
  const total = Math.max(jobs.length, applications.length, 1)
  const paid = jobs.filter(job => job.hourly_eur)
  function download() {
    const datedJob = (job: DeadlineJob, highlight = false) => ({ text: job.title, date: {
      value: job.deadline, label: deadlineText(job.deadline, today, language), soon: highlight && daysUntil(job.deadline, today) <= 3,
    } })
    const appointment = interview && { text: interview.title, date: { value: interview.starts_at, label: formatDateTime(interview.starts_at, language) } }
    downloadBrief(language, t('brief'), today, [
      { heading: t('nextStep'), rows: interviewFirst && appointment ? [appointment] : toApply ? [datedJob(toApply)] : [{ text: t('reviewSaved') }] },
      { heading: t('progress'), rows: stages.map(([label, count]) => ({ text: `${t(label)} · ${number.format(count)}` })) },
      { heading: t('briefDeadlines'), rows: deadlines.length ? deadlines.map((job, index) => datedJob(job, index === 0)) : [{ text: t('briefNoDate') }] },
      { heading: t('briefPay'), rows: [{ text: `${number.format(paid.length)} / ${number.format(jobs.length)} · ${t('briefPayKnown')}` }, ...paid.map(job => ({ text: job.title }))] },
      ...(suggestion ? [{ heading: t('suggestedTask'), rows: [{ ...datedJob(suggestion), text: `${t('applyTo')} ${suggestion.title}` }] }] : []),
      ...(appointment && !interviewFirst ? [{ heading: t('nextInterview'), rows: [appointment] }] : []),
    ])
  }
  return <section className="home-brief" aria-labelledby="home-brief-title">
    <div className="home-brief__header">
      <h2 id="home-brief-title">{t('brief')}</h2>
      <button className="home-page__record-action" type="button" onClick={download}>{t('downloadBrief')}</button>
    </div>
    <div className="home-brief__grid">
      <article className="home-brief__pane" data-brief-block="next" aria-labelledby="home-brief-next">
        <h3 id="home-brief-next">{t('nextStep')}</h3>
        {interviewFirst ? <><p>{t('nextInterview')}</p>{interviewDetails}</>
          : toApply ? <><p>{t('deadline')}</p>{renderJob('next', toApply)}<DeadlineDate date={toApply.deadline} today={today} /></>
          : <a href="#home-recent-jobs-title">{t('reviewSaved')}</a>}
      </article>
      <article className="home-brief__pane" data-brief-block="progress" aria-labelledby="home-brief-progress">
        <h3 id="home-brief-progress">{t('progress')}</h3>
        <dl className="home-brief__stages">{stages.map(([label, count]) => <div key={label}>
          <dt>{t(label)}</dt><dd>{number.format(count)}</dd><span aria-hidden="true" style={{ inlineSize: `${100 * count / total}%` }} />
        </div>)}</dl>
      </article>
      <article className="home-brief__pane" data-brief-block="deadlines" aria-labelledby="home-brief-deadlines">
        <h3 id="home-brief-deadlines">{t('briefDeadlines')}</h3>
        {deadlines.length ? <><p><strong>{number.format(deadlines.length)}</strong> · {t('briefUntil')}</p>
          <BriefDeadlineList jobs={deadlines.slice(0, 2)} today={today} renderJob={renderJob} place="preview" />
          {deadlines.length > 2 && <a href="#home-application-deadlines">{t('briefAll')}</a>}</> : <p>{t('briefNoDate')}</p>}
      </article>
      <article className="home-brief__pane" data-brief-block="pay" aria-labelledby="home-brief-pay">
        <h3 id="home-brief-pay">{t('briefPay')}</h3>
        <p><strong>{number.format(paid.length)} / {number.format(jobs.length)}</strong> · {t('briefPayKnown')}</p>
        {paid.length > 0 && <details><summary>{t('briefSeeJobs')}</summary><ul>{paid.map(job => <li key={job.card_key}>{renderJob('pay', job)}</li>)}</ul></details>}
      </article>
      {suggestion && <SuggestedTask job={suggestion} refresh={refresh} />}
      {interview && !interviewFirst && <article className="home-brief__pane" data-brief-block="interview" aria-labelledby="home-brief-interview">
        <h3 id="home-brief-interview">{t('nextInterview')}</h3>{interviewDetails}
      </article>}
    </div>
  </section>
}
