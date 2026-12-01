import { isMatchRecordForCard } from '../../profile/api/profileMatch'
import type { MatchRecord } from '../../profile/types/profileMatch'
import { EXPECTED_CARD_EDIT_WORKSPACE_HEADER, PostingCardEditWorkspaceError, requirePostingCardEditWorkspace } from '../../postings/cardEditWorkspace'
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

export function isApplicationDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

export const assessmentTimeZone = 'Europe/Berlin'
const assessmentDay = new Intl.DateTimeFormat('en', {
  timeZone: assessmentTimeZone, calendar: 'gregory', numberingSystem: 'latn',
  year: 'numeric', month: '2-digit', day: '2-digit',
})
type AssessmentTimes = Pick<MatchRecord, 'created_at' | 'updated_at'>

export function assessmentSavedAt({ created_at, updated_at }: AssessmentTimes): number {
  const hasOffset = (value: string) => /(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
  if (!hasOffset(created_at) || !hasOffset(updated_at)) return NaN
  return Math.max(Date.parse(created_at), Date.parse(updated_at))
}

export function assessmentFitsApplicationDate(assessment: AssessmentTimes, appliedOn: string): boolean {
  const savedAt = assessmentSavedAt(assessment)
  if (!Number.isFinite(savedAt)) return false
  if (!appliedOn) return true
  const { year, month, day } = Object.fromEntries(assessmentDay.formatToParts(savedAt).map(({ type, value }) => [type, value]))
  return appliedOn >= `${year.padStart(4, '0')}-${month}-${day}`
}

export async function getApplicationAssessment(
  applicationId: string, cardKey: string, reference: ApplicationAssessment, signal: AbortSignal, workspaceFile?: string,
): Promise<MatchRecord> {
  const unavailable = 'The assessment attached to this application is unavailable.'
  const unreadable = 'Could not read the recorded assessment. Try again.'
  const response = await fetch(
    `http://127.0.0.1:8000/home/applications/${encodeURIComponent(applicationId)}/assessment`,
    { signal, cache: 'no-store', ...(workspaceFile && {
      headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }, redirect: 'error',
    }) },
  ).catch(() => { throw new Error(unreadable) })
  if (workspaceFile) {
    try {
      await requirePostingCardEditWorkspace(response, workspaceFile, signal)
    } catch (error) {
      if (!(error instanceof PostingCardEditWorkspaceError)) throw error
      throw new Error(error.issue === 'workspace-changed'
        ? 'The local workspace changed. Reopen the original workspace and try again.'
        : 'Could not verify the original workspace. Try again.')
    }
  }
  if (response.status === 404) throw new Error(unavailable)
  if (!response.ok) throw new Error(unreadable)
  const value: unknown = await response.json().catch(() => null)
  if (!isMatchRecordForCard(value, cardKey) || !sameApplicationAssessment(value, reference)) throw new Error(unreadable)
  return value
}
