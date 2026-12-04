import type { CandidateProfile, JobSearchGoal, MatchCardEvidence, MatchRecord, MatchView, SaveGoalRequest, SaveJudgmentRequest, SaveProfileRequest } from '../types/profileMatch'
import { constraintKinds, evidenceKinds, statusLabels } from '../types/profileMatch'
import { isCompensationEntry } from '../../postings/api/postingCardResponse'
import { EXPECTED_CARD_EDIT_WORKSPACE_HEADER, requirePostingCardEditWorkspace } from '../../postings/cardEditWorkspace'

const API_BASE_URL = 'http://127.0.0.1:8000'
export class PersonalApiError extends Error {
  readonly reconcile: boolean
  readonly code?: 'conflict' | 'invalid'
  constructor(message: string, reconcile = false, code?: 'conflict' | 'invalid') {
    super(message)
    this.reconcile = reconcile
    this.code = code
  }
}
export class MissingPostingMatchCardError extends PersonalApiError {
  constructor() { super('This Card is unavailable. Close the review and refresh your library.') }
}
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const optionalText = (v: unknown) => v === null || typeof v === 'string'
const revision = (v: unknown) => Number.isInteger(v) && Number(v) >= 0
const importance = (v: unknown) => ['required', 'preferred', 'unknown'].includes(String(v))
function profile(v: unknown): boolean {
  return v === null || (record(v) && text(v.profile_id) && revision(v.revision) && text(v.confirmed_at)
    && Array.isArray(v.evidence) && v.evidence.every(e => record(e) && text(e.evidence_id)
      && evidenceKinds.some(kind => kind === e.kind) && text(e.label) && optionalText(e.description)))
}
function goal(v: unknown): boolean {
  return v === null || (record(v) && text(v.goal_id) && revision(v.revision) && text(v.confirmed_at)
    && optionalText(v.objective) && Array.isArray(v.constraints) && v.constraints.every(e => record(e)
      && text(e.constraint_id) && constraintKinds.some(kind => kind === e.kind) && text(e.label)
      && optionalText(e.description) && importance(e.importance)))
}
function inputs(v: unknown): boolean {
  return record(v) && text(v.fingerprint) && text(v.posting_revision) && revision(v.profile_revision)
    && revision(v.goal_revision) && text(v.rule_revision)
}
function source(v: unknown): boolean {
  return record(v) && Array.isArray(v.excerpts) && v.excerpts.every(e => typeof e === 'string')
    && Array.isArray(v.source_urls) && v.source_urls.every(e => typeof e === 'string')
}
function parsed(v: unknown, array = false): boolean {
  return v === null || (record(v) && (array ? Array.isArray(v.value) && v.value.every(e => typeof e === 'string') : typeof v.value === 'string'))
}
function postingContext(v: unknown): boolean {
  if (!record(v) || !record(v.classification) || !record(v.requirements)
    || !record(v.work_conditions) || !record(v.compensation)) return false
  const c = v.classification, w = v.work_conditions, salary = v.compensation, weekly = w.weekly_hours
  return source(c.source) && source(v.requirements.source) && source(w.source) && source(salary.source)
    && parsed(c.role_families, true) && parsed(c.workload_type) && parsed(w.work_modes, true)
    && ['primary_address', 'schedule', 'start_on', 'duration'].every(k => parsed(w[k]))
    && Array.isArray(w.address_candidates) && w.address_candidates.every(e => typeof e === 'string')
    && (weekly === null || (record(weekly) && ['minimum', 'maximum'].every(k => weekly[k] === null || typeof weekly[k] === 'number')))
    && Array.isArray(salary.entries) && salary.entries.every(e => record(e) && text(e.compensation_type)
      && (e.minimum_amount === null || typeof e.minimum_amount === 'number')
      && (e.maximum_amount === null || typeof e.maximum_amount === 'number')
      && optionalText(e.currency) && optionalText(e.period) && text(e.pay_basis)
      && optionalText(e.payment_conditions) && Array.isArray(e.applicable_groups) && e.applicable_groups.every(g => typeof g === 'string'))
}
function match(v: unknown): boolean {
  if (!record(v) || typeof v.stale !== 'boolean' || !Array.isArray(v.stale_reasons)
    || !v.stale_reasons.every(r => ['posting', 'profile', 'goal', 'rules', 'card_missing'].includes(r))
    || !(v.current_inputs === null || inputs(v.current_inputs))) return false
  return v.match === null || matchRecord(v.match)
}
function legacyUnknownEligibility(posting: unknown, group: Record<string, unknown>, target: Record<string, unknown>): boolean {
  if (!record(posting) || !record(posting.classification) || group.dimension !== 'qualification' ||
    group.label !== 'Applicant eligibility' || target.label !== '' || target.posting_available !== false ||
    target.constraint_id !== null || target.is_example !== false) return false
  const eligibility = posting.classification.eligibility
  return eligibility == null || (record(eligibility) && typeof eligibility.value === 'string' && eligibility.value.trim() === '')
}

function matchRecord(m: unknown): boolean {
  if (!record(m) || !text(m.match_id) || !text(m.card_key) || !revision(m.version) || !revision(m.revision)
    || m.mode !== 'local_review' || !inputs(m.inputs) || !profile(m.profile_snapshot) || !goal(m.goal_snapshot)
    || !postingContext(m.posting_snapshot)
    || !Array.isArray(m.groups) || !Array.isArray(m.judgments) || !record(m.summary)) return false
  const s = m.summary, coverage = s.evidence_coverage
  return m.groups.every(g => record(g) && text(g.group_id) && text(g.label)
    && ['qualification', 'capability', 'preference'].includes(String(g.dimension)) && importance(g.importance)
    && ['all_of', 'any_of', 'unknown'].includes(String(g.item_rule)) && Array.isArray(g.targets)
    && g.targets.every(t => record(t) && text(t.target_id) &&
      (text(t.label) || legacyUnknownEligibility(m.posting_snapshot, g, t)) && typeof t.is_example === 'boolean'
      && typeof t.posting_available === 'boolean' && optionalText(t.constraint_id)))
    && m.judgments.every(j => record(j) && text(j.judgment_id) && text(j.target_id)
      && Object.hasOwn(statusLabels, String(j.status)) && optionalText(j.reason) && optionalText(j.confirmed_at)
      && (j.confirmed_importance === null || importance(j.confirmed_importance)) && Array.isArray(j.evidence)
      && j.evidence.every(e => record(e) && ['profile', 'goal'].includes(String(e.kind)) && text(e.entry_id)))
    && Array.isArray(s.groups) && s.groups.every(g => record(g) && text(g.group_id) && importance(g.importance)
      && ['qualification', 'capability', 'preference'].includes(String(g.dimension)) && Object.hasOwn(statusLabels, String(g.status)))
    && ['qualification_warnings', 'capability_gaps', 'preference_conflicts'].every(k => Array.isArray(s[k]) && s[k].every(text))
    && record(coverage) && ['total', 'linked', 'unknown', 'explicitly_not_applicable'].every(k => revision(coverage[k]))
}

export function isMatchRecordForCard(value: unknown, key: string): value is MatchRecord {
  return record(value) && value.card_key === key && matchRecord(value)
    && text(value.created_at) && Number.isFinite(Date.parse(value.created_at))
    && text(value.updated_at) && Number.isFinite(Date.parse(value.updated_at))
}

function matchForCard(v: unknown, key: string): boolean {
  return match(v) && record(v) && (v.match === null || (record(v.match) && v.match.card_key === key))
}

function cardEvidence(v: unknown, key: string): boolean {
  return record(v) && v.card_key === key && optionalText(v.import_url) &&
    Array.isArray(v.compensation_entries) && v.compensation_entries.every(isCompensationEntry)
}

function matchHistory(v: unknown, key: string, includeRevisions: boolean): boolean {
  if (!Array.isArray(v)) return false
  const cardMissing = record(v[0]) && v[0].current_inputs === null
  const ids = new Set<string>()
  let previous: { match_id: string; version: number; revision: number } | undefined
  return v.every((entry, index) => {
    if (!record(entry) || !record(entry.match) || !matchForCard(entry, key)) return false
    if (entry.card_evidence !== undefined && (index !== 0 || cardMissing || !cardEvidence(entry.card_evidence, key))) return false
    const { match_id, updated_at, version, revision } = entry.match
    if (!text(match_id) || !text(updated_at) || !Number.isFinite(Date.parse(updated_at)) ||
        typeof version !== 'number' || typeof revision !== 'number' || (entry.current_inputs === null) !== cardMissing) return false
    if (previous && version === previous.version) {
      if (!includeRevisions || match_id !== previous.match_id || revision >= previous.revision) return false
    } else if (ids.has(match_id) || (previous && version > previous.version)) return false
    if (!Array.isArray(entry.stale_reasons) || entry.stale_reasons.includes('card_missing') !== cardMissing ||
        (cardMissing && (!entry.stale || entry.stale_reasons.length !== 1))) return false
    ids.add(match_id)
    previous = { match_id, version, revision }
    return true
  })
}

async function request<T>(path: string, method: 'GET' | 'PUT' | 'POST', validate: (v: unknown) => boolean,
  body?: object, signal?: AbortSignal, expectedWorkspaceFile?: string): Promise<T> {
  const writing = method !== 'GET'
  let response: Response
  try {
    const headers = body || expectedWorkspaceFile ? {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(expectedWorkspaceFile && { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: expectedWorkspaceFile }),
    } : undefined
    response = await fetch(`${API_BASE_URL}${path}`, {
      method, signal,
      ...(headers && { headers }), ...(body && { body: JSON.stringify(body) }),
      ...(expectedWorkspaceFile && { cache: 'no-store', redirect: 'error' }),
    })
  } catch {
    throw new PersonalApiError(writing ? 'Save outcome unknown. Read saved data before another write.' : 'Could not load local data. Try again.', writing)
  }
  if (expectedWorkspaceFile) await requirePostingCardEditWorkspace(response, expectedWorkspaceFile, signal)
  if (!response.ok) {
    // Never display response bodies, personal values or storage exception text.
    if (response.status === 409) throw new PersonalApiError('Inputs changed. Read saved data and compare before confirming again.', true, 'conflict')
    if (response.status === 422) throw new PersonalApiError('Check the entries and confirmed evidence. This change was rejected.', false, 'invalid')
    if (response.status === 404) {
      const error: unknown = await response.json().catch(() => undefined)
      if (record(error) && error.detail === 'match.card_not_found') throw new MissingPostingMatchCardError()
      throw new PersonalApiError('This Card is unavailable. Close the review and refresh your library.')
    }
    throw new PersonalApiError(writing ? 'Could not confirm the save. Read saved data before another write.' : 'Local storage is unavailable. Try reading again.', writing)
  }
  const value: unknown = await response.json().catch(() => undefined)
  if (!validate(value)) throw new PersonalApiError(writing ? 'Save response unreadable. Read saved data before another write.' : 'Could not read valid local data. Try again.', writing)
  return value as T
}
export const getCandidateProfile = () => request<CandidateProfile | null>('/profile', 'GET', profile)
export const getJobSearchGoal = () => request<JobSearchGoal | null>('/goal', 'GET', goal)
export const saveCandidateProfile = (body: SaveProfileRequest) => request<CandidateProfile>('/profile', 'PUT', v => v !== null && profile(v), body)
export const saveJobSearchGoal = (body: SaveGoalRequest) => request<JobSearchGoal>('/goal', 'PUT', v => v !== null && goal(v), body)
const base = (key: string) => `/matching/card/${encodeURIComponent(key)}`
export const getPostingMatch = (key: string, signal?: AbortSignal, expectedWorkspaceFile?: string) =>
  request<MatchView>(base(key), 'GET', v => matchForCard(v, key), undefined, signal, expectedWorkspaceFile)
export async function getPostingMatchHistory(key: string, signal: AbortSignal, {
  includeRevisions = false, includeCardEvidence = false, workspaceFile,
}: {
  includeRevisions?: boolean; includeCardEvidence?: boolean; workspaceFile?: string
} = {}): Promise<{
  records: MatchRecord[]; cardMissing: boolean; earlierInputs: ReadonlySet<string>
  latest: (MatchView & { match: MatchRecord }) | null
  cardEvidence: MatchCardEvidence | null
}> {
  const query = new URLSearchParams()
  if (includeRevisions) query.set('include_revisions', 'true')
  if (includeCardEvidence && workspaceFile) query.set('include_card_evidence', 'true')
  const path = `${base(key)}/history${query.size ? `?${query}` : ''}`
  const entries = await request<(MatchView & { match: MatchRecord })[]>(path, 'GET',
    v => matchHistory(v, key, includeRevisions), undefined, signal, workspaceFile)
  return {
    records: entries.map(entry => entry.match),
    cardMissing: entries[0]?.current_inputs === null,
    earlierInputs: new Set(entries.filter(entry => entry.stale).map(entry => entry.match.match_id)),
    latest: entries[0] ?? null,
    cardEvidence: entries[0]?.card_evidence ?? null,
  }
}
export const evaluatePostingMatch = (key: string, fingerprint: string, workspaceFile?: string) => request<MatchView>(
  `${base(key)}/${workspaceFile ? 'evaluate-in-workspace' : 'evaluate'}`, 'POST', value => matchForCard(value, key),
  { expected_inputs: fingerprint }, undefined, workspaceFile,
)
export const savePostingJudgment = (key: string, matchId: string, targetId: string, body: SaveJudgmentRequest, workspaceFile?: string) => request<MatchView>(
  `${base(key)}/${encodeURIComponent(matchId)}/judgment/${encodeURIComponent(targetId)}${workspaceFile ? '/workspace-write' : ''}`,
  'PUT', value => matchForCard(value, key), body, undefined, workspaceFile,
)
