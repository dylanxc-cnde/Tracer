import { isMatchRecordForCard } from '../../profile/api/profileMatch'
import type { MatchRecord } from '../../profile/types/profileMatch'
import type { ApplicationAssessment } from '../types/home'

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
}

export function isApplicationAssessment(value: unknown): value is ApplicationAssessment {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const fields = value as Record<string, unknown>
  return isUuid(fields.match_id)
    && Number.isSafeInteger(fields.revision) && Number(fields.revision) > 0
}

export function sameApplicationAssessment(left?: ApplicationAssessment | null, right?: ApplicationAssessment | null) {
  return left?.match_id === right?.match_id && left?.revision === right?.revision
}

export async function getApplicationAssessment(
  applicationId: string, cardKey: string, reference: ApplicationAssessment, signal: AbortSignal,
): Promise<MatchRecord> {
  const unavailable = 'The assessment attached to this application is unavailable.'
  const unreadable = 'Could not read the recorded assessment. Try again.'
  const response = await fetch(
    `http://127.0.0.1:8000/home/applications/${encodeURIComponent(applicationId)}/assessment`,
    { signal, cache: 'no-store' },
  ).catch(() => { throw new Error(unreadable) })
  if (response.status === 404) throw new Error(unavailable)
  if (!response.ok) throw new Error(unreadable)
  const value: unknown = await response.json().catch(() => null)
  if (!isMatchRecordForCard(value, cardKey) || !sameApplicationAssessment(value, reference)) throw new Error(unreadable)
  return value
}
