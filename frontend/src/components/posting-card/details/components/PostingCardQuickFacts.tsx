import './PostingCardQuickFacts.css'
import type { ReactNode } from 'react'
import { useFirstVisitLanguage, type Language } from '../../../../firstVisitLanguage'
import type { PostingDetails } from '../../../../postings/types/postingDetails'
import { PostingCardDeadline } from './PostingCardDeadline'
import {
  formatCompensationEntry,
  formatCardFact,
  formatAddressPreview,
  formatWeeklyHours,
} from '../PostingCardFormatters'

type PostingCardQuickFact = {
  label: string
  value: ReactNode
}

type PostingCardQuickFactsProps = {
  posting: PostingDetails
}

function createQuickFacts(posting: PostingDetails, language: Language, deadlineLabel: string) {
  const [location, mode, workload, type, contract, hours, salary] = {
    en: ['Location', 'Work mode', 'Workload', 'Job type', 'Contract type', 'Weekly hours', 'Salary'],
    'zh-CN': ['地点', '工作方式', '工作时间类型', '岗位类型', '合同类型', '每周工时', '薪酬'],
    de: ['Ort', 'Arbeitsform', 'Arbeitszeitmodell', 'Stellenart', 'Vertragsart', 'Wochenstunden', 'Gehalt'],
    fr: ['Lieu', 'Mode de travail', 'Temps de travail', 'Type de poste', 'Type de contrat', 'Heures par semaine', 'Salaire'],
  }[language]
  const facts: PostingCardQuickFact[] = []
  const address = formatAddressPreview(
    posting.work_conditions.primary_address?.value ?? null,
  )

  if (address !== null) {
    facts.push({ label: location, value: address })
  }

  if (posting.work_conditions.work_modes !== null) {
    facts.push({
      label: mode,
      value: posting.work_conditions.work_modes.value
        .map((value) => formatCardFact(value, language))
        .join(' · '),
    })
  }

  if (posting.classification.workload_type !== null) {
    const workloadType = posting.classification.workload_type.value

    facts.push({
      label: workload,
      value: formatCardFact(workloadType, language),
    })
  }

  if (posting.classification.role_families !== null) {
    facts.push({
      label: type,
      value: posting.classification.role_families.value
        .map((value) => formatCardFact(value, language))
        .join(' · '),
    })
  }

  if (posting.classification.contract_type !== null) {
    facts.push({
      label: contract,
      value: formatCardFact(posting.classification.contract_type.value, language),
    })
  }

  if (posting.work_conditions.weekly_hours !== null) {
    const weeklyHours = formatWeeklyHours(
      posting.work_conditions.weekly_hours,
      language,
    )

    if (weeklyHours !== null) {
      facts.push({
        label: hours,
        value: weeklyHours,
      })
    }
  }

  if (posting.application_instructions.application_deadline !== null) {
    facts.push({
      label: deadlineLabel,
      value: <PostingCardDeadline value={posting.application_instructions.application_deadline.value} />,
    })
  }

  const salaries = posting.compensation.entries
    .filter((entry) => entry.compensation_type === 'base_salary')
    .map((entry) => formatCompensationEntry(entry, language))
    .filter((salary): salary is string => salary !== null)

  if (salaries.length > 0) {
    facts.push({
      label: salary,
      value: salaries.join(' · '),
    })
  }

  return facts
}

export function PostingCardQuickFacts({
  posting,
}: PostingCardQuickFactsProps) {
  const { language, t } = useFirstVisitLanguage()
  const facts = createQuickFacts(posting, language, t('deadline'))

  if (facts.length === 0) {
    return null
  }

  return (
    <dl className="posting-card-quick-facts">
      {facts.map((fact) => (
        <div className="posting-card-quick-facts__fact" key={fact.label}>
          <dt>{fact.label}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
  )
}
