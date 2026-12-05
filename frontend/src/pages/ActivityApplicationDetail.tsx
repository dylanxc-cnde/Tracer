import type { MouseEventHandler } from 'react'
import { useFirstVisitLanguage } from '../firstVisitLanguage'
import { formatApplicationStatus } from '../home/applicationStatuses'
import type { ActivityApplicationDetail as Detail } from '../home/types/home'
import { formatDate, formatDateTime } from '../presentation'
import { activityMessage, type ActivityMessage } from './activityMessages'

export function ActivityApplicationDetail({ detail, jobActionKey, jobLoading, jobError, onJob, onInterview }: {
  detail: Detail
  jobActionKey: string
  jobLoading: boolean
  jobError?: ActivityMessage | null
  onJob?: MouseEventHandler<HTMLButtonElement>
  onInterview?: MouseEventHandler<HTMLButtonElement>
}) {
  const { language } = useFirstVisitLanguage()
  const m = (key: ActivityMessage) => activityMessage(language, key)
  const interview = detail.next_interview
  return <div className="activity-detail__summary">
    <section className="activity-detail__panel" aria-labelledby="activity-application-job">
      <h2 id="activity-application-job">{detail.card_title ?? m(detail.card_missing ? 'jobDeleted' : 'untitledJob')}</h2>
      {detail.company && <p>{detail.company}</p>}
      <dl>
        <div><dt>{m('appliedDate')}</dt><dd><time dateTime={detail.applied_on}>{formatDate(detail.applied_on, language)}</time></dd></div>
        <div><dt>{m('currentProgress')}</dt><dd>{formatApplicationStatus(detail.status, language)}</dd></div>
      </dl>
      {onJob && <button type="button" data-activity-row-key={jobActionKey} data-activity-card-key={detail.card_key}
        aria-disabled={jobLoading} aria-haspopup="dialog" onClick={onJob}>{m(jobLoading ? 'openingJob' : 'viewLinkedJob')}</button>}
      {jobError && <p role="alert">{m(jobError)}</p>}
    </section>
    <section className="activity-detail__panel" aria-labelledby="activity-next-interview">
      <h2 id="activity-next-interview">{m('nextInterview')}</h2>
      {interview ? <>
        <p><strong>{interview.title}</strong></p>
        <p><time dateTime={interview.starts_at}>{formatDateTime(interview.starts_at, language)}</time></p>
        {onInterview && <button className="activity-detail__primary" type="button" aria-haspopup="dialog"
          onClick={onInterview}>{m('openNextInterview')}</button>}
      </> : <p>{m('noInterview')}</p>}
    </section>
  </div>
}
