import type { ApplicationStatus } from './types/home'

export const applicationStatusLabels: Record<ApplicationStatus, string> = {
  applied: 'Applied',
  interviewing: 'Interviewing',
  offer: 'Offer',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
}

export function isApplicationStatus(value: unknown): value is ApplicationStatus {
  return typeof value === 'string' && Object.hasOwn(applicationStatusLabels, value)
}
