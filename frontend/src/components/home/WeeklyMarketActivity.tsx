import { useId, useRef } from 'react'
import { languages, useFirstVisitLanguage } from '../../firstVisitLanguage'
import type { WeeklyReviewApplication, WeeklyReviewMarket } from '../../home/api/weeklyReview'
import type { DecisionMatch } from '../../market/decisions'
import { regions, workModes } from '../../market/observations'
import { changedFieldLabels, trackingReviewKey } from '../../market/marketTracking'
import { MarketTrackedFieldEvidence } from '../../market/MarketTrackedFieldEvidence'
import type { SearchTarget } from '../../search/types/search'
import { RecordedApplicationMaterials } from './HomeApplicationMaterials'
import { useWeeklyReviewCopy } from './weeklyReviewCopy'

export type WeeklyEvidenceRecord = {
  target: SearchTarget
  expectedCard?: string
  interviewApplication?: string
}
type OpenRecord = (record: WeeklyEvidenceRecord, trigger: HTMLButtonElement) => void
type Controls = { workspaceFile: string; openingDisabled: boolean; onOpenRecord: OpenRecord }

const messages = {
  activity: ['Market activity', '市场动态', 'Arbeitsmarktaktivität', 'Activité du marché'],
  activityLabel: ['Market activity for this week', '本周市场动态', 'Arbeitsmarktaktivität dieser Woche', 'Activité du marché cette semaine'],
  handled: ['Handled job changes', '已处理的岗位变化', 'Bearbeitete Änderungen an Stellenangeboten', 'Modifications d’offres traitées'],
  noHandled: ['No job changes were marked handled this week.', '本周没有标记为已处理的岗位变化。', 'Diese Woche wurden keine Änderungen an Stellenangeboten als bearbeitet markiert.', 'Cette semaine, aucune modification d’offre n’a été marquée comme traitée.'],
  earlierChange: ['{0} undated handled change from earlier tracking.', '此前有 {0} 项已处理的变化未注明日期。', '{0} früher bearbeitete Änderung ohne Datum.', '{0} modification traitée précédemment sans date.'],
  earlierChanges: ['{0} undated handled changes from earlier tracking.', '此前有 {0} 项已处理的变化未注明日期。', '{0} früher bearbeitete Änderungen ohne Datum.', '{0} modifications traitées précédemment sans date.'],
  handledJobs: ['Handled jobs', '已处理的岗位', 'Bearbeitete Stellenangebote', 'Offres traitées'],
  observedOn: ['Observed', '观察日期', 'Beobachtet am', 'Observé le'],
  handledOn: ['Handled', '处理时间', 'Bearbeitet am', 'Traité le'],
  changedFields: ['Changed fields', '变化内容', 'Geänderte Angaben', 'Informations modifiées'],
  originalPosting: ['Open original posting', '打开招聘原文', 'Originalanzeige öffnen', 'Ouvrir l’annonce originale'],
  observationSource: ['Open observation source', '打开观察来源', 'Beobachtungsquelle öffnen', 'Ouvrir la source de l’observation'],
  goToDecision: ['Go to decision', '查看决定', 'Zur Entscheidung', 'Accéder à la décision'],
  applications: ['Applications for this saved job', '此岗位的申请', 'Bewerbungen für diese gespeicherte Stelle', 'Candidatures à cette offre enregistrée'],
  savedDecisions: ['Saved decisions', '已保存的决定', 'Gespeicherte Entscheidungen', 'Décisions enregistrées'],
  noDecisions: ['No decisions were saved this week.', '本周没有保存决定。', 'Diese Woche wurden keine Entscheidungen gespeichert.', 'Aucune décision n’a été enregistrée cette semaine.'],
  decisions: ['Decisions for this week', '本周决定', 'Entscheidungen dieser Woche', 'Décisions de la semaine'],
  decisionFor: ['Decision for {0}', '关于 {0} 的决定', 'Entscheidung zu {0}', 'Décision pour {0}'],
  untitled: ['Untitled saved job', '未命名的已保存岗位', 'Gespeicherte Stelle ohne Titel', 'Offre enregistrée sans titre'],
  decidedOn: ['Decided', '决定时间', 'Entschieden am', 'Décidé le'],
  source: ['Source', '来源', 'Quelle', 'Source'],
  reason: ['Reason', '原因', 'Grund', 'Motif'],
  comparison: ['Evaluation {0}, revision {1} · Compared with {2}, evaluation {3}, revision {4} · Profile {5} · Goal {6}', '评估 {0}，修订 {1} · 对比 {2}，评估 {3}，修订 {4} · 个人资料 {5} · 目标 {6}', 'Bewertung {0}, Revision {1} · Verglichen mit {2}, Bewertung {3}, Revision {4} · Profil {5} · Ziel {6}', 'Évaluation {0}, révision {1} · Comparaison avec {2}, évaluation {3}, révision {4} · Profil {5} · Objectif {6}'],
  sourceObservation: ['Source observation', '来源观察日期', 'Quellbeobachtung vom', 'Date de l’observation source'],
  publisher: ['Observation publisher', '观察信息发布方', 'Herausgeber der Beobachtung', 'Éditeur de l’observation'],
  decisionSource: ['Open decision source', '打开决定来源', 'Entscheidungsquelle öffnen', 'Ouvrir la source de la décision'],
  sourceRecord: ['Open source record {0}', '打开来源信息 {0}', 'Quellennachweis {0} öffnen', 'Ouvrir la référence source {0}'],
  completed: ['Completed', '完成时间', 'Erledigt am', 'Terminé le'],
  revisit: ['Open · Revisit', '待处理 · 再查看日期', 'Offen · Erneut prüfen am', 'En cours · À revoir le'],
  openTask: ['Open saved Home task', '打开已保存的任务', 'Gespeicherte Aufgabe öffnen', 'Ouvrir la tâche enregistrée'],
  applied: ['Applied', '申请日期', 'Beworben am', 'Candidature envoyée le'],
  cv: ['CV', '简历', 'Lebenslauf', 'CV'],
  cover: ['Cover letter', '求职信', 'Anschreiben', 'Lettre de motivation'],
  revision: ['Evaluation revision', '评估修订', 'Revision der Bewertung', 'Révision de l’évaluation'],
  originalApplication: ['Open original application', '打开原始申请', 'Ursprüngliche Bewerbung öffnen', 'Ouvrir la candidature d’origine'],
  new: ['New posting', '新招聘', 'Neue Anzeige', 'Nouvelle annonce'], changed: ['Changed posting', '更新的招聘', 'Geänderte Anzeige', 'Annonce modifiée'], reposted: ['Reposted job', '重新发布的招聘', 'Erneut veröffentlichte Anzeige', 'Annonce republiée'],
  follow_up: ['Follow up', '跟进', 'Nachfassen', 'Relancer'], later: ['Decide later', '稍后决定', 'Später entscheiden', 'Décider plus tard'],
  observation: ['Observed posting', '已观察的招聘', 'Beobachtete Anzeige', 'Annonce observée'], card: ['Saved card', '已保存的卡片', 'Gespeicherte Stellenkarte', 'Fiche enregistrée'],
  onsite: [workModes.onsite, '现场办公', 'Vor Ort', 'Sur site'], hybrid: [workModes.hybrid, '混合办公', 'Hybrid', 'Hybride'], remote: [workModes.remote, '远程办公', 'Remote', 'À distance'],
  field_based: [workModes.field_based, '外勤', 'Außendienst', 'Sur le terrain'], other: [workModes.other, '其他办公方式', 'Andere Arbeitsform', 'Autre mode de travail'],
  title: [changedFieldLabels.title, '标题', 'Titel', 'Titre'], employer: [changedFieldLabels.employer, '雇主', 'Arbeitgeber', 'Employeur'], role: [changedFieldLabels.role, '岗位', 'Tätigkeit', 'Poste'],
  industry: [changedFieldLabels.industry, '行业', 'Branche', 'Secteur'], source_url: [changedFieldLabels.source_url, '招聘链接', 'Link zur Anzeige', 'Lien de l’annonce'], published_on: [changedFieldLabels.published_on, '发布日期', 'Veröffentlichungsdatum', 'Date de publication'],
  region: [changedFieldLabels.region, '地区', 'Region', 'Région'], work_mode: [changedFieldLabels.work_mode, '办公方式', 'Arbeitsform', 'Mode de travail'], workplaces: [changedFieldLabels.workplaces, '工作地点', 'Arbeitsorte', 'Lieux de travail'],
  posted_workplace_address: [changedFieldLabels.posted_workplace_address, '雇主注明的地址', 'Vom Arbeitgeber angegebene Adresse', 'Adresse indiquée par l’employeur'],
} as const

function useMarketReviewCopy() {
  const { language } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  return (key: keyof typeof messages, ...values: (string | number)[]) => messages[key][index]
    .replace(/\{(\d+)\}/g, (_, position: string) => String(values[Number(position)] ?? ''))
}

function OriginalApplication({ application, workspaceFile, openingDisabled, onOpenRecord }: Controls & {
  application: WeeklyReviewApplication
}) {
  const id = useId()
  const copy = useMarketReviewCopy()
  const { day } = useWeeklyReviewCopy()
  const { assessment } = application
  return <li>
    <p id={id}>{copy('applied')} <time dateTime={application.applied_on}>{day(application.applied_on)}</time>
      {application.cv_version && <> · {copy('cv')} {application.cv_version}</>}
      {application.cover_letter_version && <> · {copy('cover')} {application.cover_letter_version}</>}
      {assessment && <> · {copy('revision')} {assessment.revision}</>}</p>
    <button type="button" aria-describedby={id} aria-haspopup="dialog" disabled={openingDisabled} onClick={event => {
      onOpenRecord({ target: { kind: 'application', id: application.application_id }, expectedCard: application.card_key }, event.currentTarget)
    }}>{copy('originalApplication')}</button>
    {(application.cv_version || application.cover_letter_version) &&
      <RecordedApplicationMaterials record={application} titleId={id} workspaceFile={workspaceFile} />}
  </li>
}

export function WeeklyMarketActivity({ market, workspaceFile, openingDisabled, onOpenRecord }: Controls & {
  market: WeeklyReviewMarket
}) {
  const copy = useMarketReviewCopy()
  const { day, timestamp, language } = useWeeklyReviewCopy()
  const decisionHeadings = useRef(new Map<string, HTMLHeadingElement>())
  const controls = { workspaceFile, openingDisabled, onOpenRecord }
  const decisionById = new Map(market.decisions.map(({ decision }) => [decision.decision_id, decision]))
  const title = (match: DecisionMatch) => [match.title?.trim() || copy('untitled'), match.company?.trim()].filter(Boolean).join(' · ')
  return <section className="weekly-review__section" aria-label={copy('activityLabel')}>
    <h3>{copy('activity')}</h3>
    <h4>{copy('handled')}</h4>
    {market.handled.length === 0 && <p>{copy('noHandled')}</p>}
    {market.undated_handled_count > 0 && <p className="weekly-review__muted">
      {copy(market.undated_handled_count === 1 ? 'earlierChange' : 'earlierChanges', new Intl.NumberFormat(language).format(market.undated_handled_count))}
    </p>}
    {market.handled.length > 0 && <ul className="weekly-review__market-list" aria-label={copy('handledJobs')}>
      {market.handled.map(({ handled_at: handledAt, item, applications, decision_ids: decisionIds }) => {
        const { snapshot, change } = item
        const { job } = change
        const scope = [job.employer, job.role, job.region && regions[job.region], job.work_mode && copy(job.work_mode)]
          .filter(Boolean).join(' · ')
        return <li key={trackingReviewKey(item)}>
          <article className="weekly-review__evidence" aria-label={`${job.title} · ${job.posted_workplace_address ?? job.source_posting_id}`}>
            <h5>{job.title}</h5>
            <p>{scope}</p>
            <p>{copy(change.kind)} · {copy('observedOn')} <time dateTime={snapshot.observed_on}>{day(snapshot.observed_on)}</time>
              {' · '}{copy('handledOn')} <time dateTime={handledAt}>{timestamp(handledAt)}</time></p>
            {change.changed_fields.length > 0 && <p>{copy('changedFields')} · {change.changed_fields.map(field => copy(field)).join(', ')}</p>}
            <p><a href={job.source_url} target="_blank" rel="noreferrer">{copy('originalPosting')}</a>
              {job.source_record_url && job.source_record_url !== job.source_url && <> · <a href={job.source_record_url} target="_blank"
                rel="noreferrer">{copy('observationSource')}</a></>}</p>
            <MarketTrackedFieldEvidence change={change} observedOn={snapshot.observed_on} />
            {decisionIds.map(id => {
              const decision = decisionById.get(id)
              return decision && <button key={id} type="button" disabled={openingDisabled} onClick={() => decisionHeadings.current.get(id)?.focus()}>
                {copy('goToDecision')} · {copy(decision.action)} · {title(decision[decision.chosen_side])} · {copy(decision.source.kind)}
              </button>
            })}
            {applications.length > 0 && <ul className="weekly-review__market-list" aria-label={copy('applications')}>
              {applications.map(application => <OriginalApplication key={application.application_id} application={application} {...controls} />)}
            </ul>}
          </article>
        </li>
      })}
    </ul>}
    <h4>{copy('savedDecisions')}</h4>
    {market.decisions.length === 0 && <p>{copy('noDecisions')}</p>}
    {market.decisions.length > 0 && <ul className="weekly-review__market-list" aria-label={copy('decisions')}>
      {market.decisions.map(({ decision, applications }) => {
        const chosen = decision[decision.chosen_side]
        const other = decision.chosen_side === 'reference' ? decision.related : decision.reference
        const id = decision.decision_id
        const { source, task } = decision
        return <li key={id}>
          <article className="weekly-review__evidence" aria-label={copy('decisionFor', title(chosen))}>
            <h5 tabIndex={-1} className="weekly-review__decision-title" ref={heading => {
              if (heading) decisionHeadings.current.set(id, heading)
              else decisionHeadings.current.delete(id)
            }}>{copy(decision.action)} · {title(chosen)}</h5>
            <p>{copy('decidedOn')} <time dateTime={decision.captured_at}>{timestamp(decision.captured_at)}</time></p>
            <p>{copy('source')} · {copy(source.kind)}</p>
            <p className="weekly-review__text"><strong>{copy('reason')}</strong> · {decision.reason}</p>
            <p>{copy('comparison', chosen.version, chosen.revision, title(other), other.version, other.revision,
              decision.basis.profile_revision, decision.basis.goal_revision)}</p>
            {source.observed_on && <p>{copy('sourceObservation')} <time dateTime={source.observed_on}>{day(source.observed_on)}</time>
              {source.publisher_url && <> · <a href={source.publisher_url} target="_blank" rel="noreferrer">
                {source.publisher ?? copy('publisher')}
              </a></>}</p>}
            {source.source_urls.filter(url => url !== source.publisher_url).map((url, index) => <a key={url} href={url} target="_blank"
              rel="noreferrer">{index === 0 ? copy('decisionSource') : copy('sourceRecord', index + 1)}</a>)}
            <p>{task.title} · {task.completed_at ? <>{copy('completed')} <time dateTime={task.completed_at}>{timestamp(task.completed_at)}</time></>
              : <>{copy('revisit')} <time dateTime={decision.revisit_on}>{day(decision.revisit_on)}</time></>}</p>
            <button type="button" aria-haspopup="dialog" disabled={openingDisabled} onClick={event => {
              onOpenRecord({ target: { kind: 'task', id: task.task_id } }, event.currentTarget)
            }}>{copy('openTask')}</button>
            {applications.length > 0 && <ul className="weekly-review__market-list" aria-label={copy('applications')}>
              {applications.map(application => <OriginalApplication key={application.application_id} application={application} {...controls} />)}
            </ul>}
          </article>
        </li>
      })}
    </ul>}
  </section>
}
