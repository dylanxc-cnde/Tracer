import type { Language } from '../firstVisitLanguage'
import type { ApplicationStatus } from './types/home'

export const applicationStatusLabels: Record<ApplicationStatus, string> = {
  applied: 'Applied',
  interviewing: 'Interviewing',
  offer: 'Offer',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
}

const localizedStatus = {
  'zh-CN': { applied: '已投递', interviewing: '面试中', offer: '已获录用', rejected: '未获录用', withdrawn: '已撤回' },
  de: { applied: 'Beworben', interviewing: 'Im Gespräch', offer: 'Angebot', rejected: 'Absage', withdrawn: 'Zurückgezogen' },
  fr: { applied: 'Envoyée', interviewing: 'En entretien', offer: 'Offre reçue', rejected: 'Refusée', withdrawn: 'Retirée' },
} satisfies Record<Exclude<Language, 'en'>, Record<ApplicationStatus, string>>

export const formatApplicationStatus = (status: ApplicationStatus, language: Language) =>
  language === 'en' ? applicationStatusLabels[status] : localizedStatus[language][status]

export function isApplicationStatus(value: unknown): value is ApplicationStatus {
  return typeof value === 'string' && Object.hasOwn(applicationStatusLabels, value)
}
