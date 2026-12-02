import { isApplicationDate, isUuid } from '../home/api/applicationAssessment'
import type { Task } from '../home/types/home'
import { EXPECTED_CARD_EDIT_WORKSPACE_HEADER, readPostingCardEditWorkspace } from '../postings/cardEditWorkspace'
import { webUrl } from './observations'

export type DecisionSide = 'reference' | 'related'
export type DecisionAction = 'follow_up' | 'later'
export type DecisionMatchRef = { card_key: string; match_id: string; revision: number }
export type DecisionObservationRef = { file_sha256: string; posting_id: string }
export type CreateDecision = {
  decision_id: string
  reference: DecisionMatchRef
  related: DecisionMatchRef
  chosen_side: DecisionSide
  action: DecisionAction
  reason: string
  revisit_on: string
  observation?: DecisionObservationRef
}
export type DecisionMatch = DecisionMatchRef & { version: number; title: string | null; company: string | null }
type DecisionSource = {
  kind: 'observation' | 'card'
  source_urls: string[]
  published_on: string | null
  observed_on: string | null
  publisher: string | null
  publisher_url: string | null
  file_sha256: string | null
  posting_id: string | null
}
export type MarketDecision = Omit<CreateDecision, 'reference' | 'related' | 'observation'> & {
  reference: DecisionMatch
  related: DecisionMatch
  captured_at: string
  basis: { profile_revision: number; goal_revision: number; rule_revision: string }
  source: DecisionSource
  task: Task
}

const endpoint = 'http://127.0.0.1:8000/market/decisions'
const messages = {
  'market.decision_workspace_changed': 'The workspace changed. Return to the original workspace and try again.',
  'market.decision_inputs_changed': 'The saved reviews changed. Reload both reviews and confirm your decision again.',
  'market.decision_observation_changed': 'The selected observation changed. Open the posting from the latest observation and compare again.',
  'market.decision_id_conflict': 'This decision already has different saved details. Open Saved decisions to check.',
  'market.invalid_decision': 'Check the reason and revisit date, then confirm again.',
}

export class DecisionError extends Error {
  readonly uncertain: boolean
  readonly code?: keyof typeof messages
  constructor(message: string, uncertain = false, code?: keyof typeof messages) {
    super(message)
    this.uncertain = uncertain
    this.code = code
  }
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const nullableText = (value: unknown) => value === null || text(value)
const revision = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0
const instant = (value: unknown) => text(value) && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) && Number.isFinite(Date.parse(value))

function matchRef(value: unknown): value is DecisionMatchRef {
  return record(value) && isUuid(value.card_key) && isUuid(value.match_id) && revision(value.revision)
}

export function isCreateDecision(value: unknown): value is CreateDecision {
  if (!record(value) || !isUuid(value.decision_id) || !matchRef(value.reference) || !matchRef(value.related) ||
    value.reference.card_key === value.related.card_key ||
    (value.chosen_side !== 'reference' && value.chosen_side !== 'related') ||
    (value.action !== 'follow_up' && value.action !== 'later') || !text(value.reason) ||
    !isApplicationDate(value.revisit_on)) return false
  const observation = value.observation
  return observation === undefined || (record(observation) && typeof observation.file_sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(observation.file_sha256) && text(observation.posting_id))
}

function match(value: unknown): value is DecisionMatch {
  return record(value) && isUuid(value.card_key) && isUuid(value.match_id) && revision(value.revision) && revision(value.version) &&
    (value.title === null || typeof value.title === 'string') && (value.company === null || typeof value.company === 'string')
}

function source(value: unknown): boolean {
  if (!record(value) || !Array.isArray(value.source_urls) || !value.source_urls.every(webUrl) ||
    !(value.published_on === null || isApplicationDate(value.published_on)) || !nullableText(value.publisher) ||
    !(value.publisher_url === null || webUrl(value.publisher_url))) return false
  if (value.kind === 'card') return value.observed_on === null && value.file_sha256 === null &&
    value.posting_id === null
  return value.kind === 'observation' && isApplicationDate(value.observed_on) && text(value.publisher) &&
    webUrl(value.publisher_url) && typeof value.file_sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.file_sha256) &&
    text(value.posting_id)
}

export function isMarketDecision(value: unknown): value is MarketDecision {
  if (!record(value) || !isUuid(value.decision_id) || !match(value.reference) || !match(value.related) ||
    value.reference.card_key === value.related.card_key ||
    (value.chosen_side !== 'reference' && value.chosen_side !== 'related') ||
    (value.action !== 'follow_up' && value.action !== 'later') || !text(value.reason) ||
    !isApplicationDate(value.revisit_on) || !instant(value.captured_at) || !record(value.basis) ||
    !revision(value.basis.profile_revision) || !revision(value.basis.goal_revision) || !text(value.basis.rule_revision) ||
    !source(value.source) || !record(value.task)) return false
  return value.task.task_id === value.decision_id && value.task.due_on === value.revisit_on &&
    text(value.task.title) && instant(value.task.created_at) &&
    (value.task.completed_at === null || instant(value.task.completed_at))
}

export function sameDecisionMatch(first: DecisionMatchRef, second: DecisionMatchRef) {
  return first.card_key === second.card_key && first.match_id === second.match_id && first.revision === second.revision
}

export function matchesDecisionRequest(saved: MarketDecision, request: CreateDecision) {
  return saved.decision_id === request.decision_id && sameDecisionMatch(saved.reference, request.reference) &&
    sameDecisionMatch(saved.related, request.related) && saved.chosen_side === request.chosen_side &&
    saved.action === request.action && saved.reason === request.reason && saved.revisit_on === request.revisit_on &&
    (!request.observation || (saved.source.file_sha256 === request.observation.file_sha256 &&
      saved.source.posting_id === request.observation.posting_id))
}

async function request(workspace: string, signal: AbortSignal, path = '', body?: CreateDecision): Promise<unknown> {
  const uncertain = new DecisionError('Save outcome unknown. Check for the saved decision before retrying.', true)
  const unreadable = new DecisionError('Could not read saved decisions. Try again.')
  const response = await fetch(`${endpoint}${path}`, {
    signal, cache: 'no-store', redirect: 'error',
    method: body ? 'POST' : 'GET',
    headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspace, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  }).catch(() => { throw body ? uncertain : unreadable })
  const payload: unknown = await response.json().catch(() => null)
  signal.throwIfAborted()
  if (!response.ok) {
    const code = record(payload) && record(payload.detail) ? payload.detail.code : undefined
    if (!body && path && response.status === 404 && code === 'market.decision_not_found' &&
      readPostingCardEditWorkspace(response) === workspace) return null
    if (typeof code === 'string' && Object.hasOwn(messages, code) &&
      (response.status === 409 || response.status === 422)) {
      const recognized = code as keyof typeof messages
      throw new DecisionError(messages[recognized], false, recognized)
    }
    throw body ? uncertain : unreadable
  }
  if (readPostingCardEditWorkspace(response) !== workspace) {
    if (body) throw uncertain
    throw new DecisionError('Could not verify the original workspace. Reopen it and try again.')
  }
  if (response.status !== (body ? 201 : 200) || payload === null) throw body ? uncertain : unreadable
  return payload
}

export async function listDecisions(workspace: string, signal: AbortSignal): Promise<MarketDecision[]> {
  const payload = await request(workspace, signal)
  if (!record(payload) || !Array.isArray(payload.items) || !payload.items.every(isMarketDecision) ||
    new Set(payload.items.map(item => item.decision_id)).size !== payload.items.length) {
    throw new DecisionError('Could not verify saved decisions. Try again.')
  }
  return payload.items
}

export async function getDecision(id: string, workspace: string, signal: AbortSignal): Promise<MarketDecision | null> {
  const payload = await request(workspace, signal, `/${encodeURIComponent(id)}`)
  if (payload === null) return null
  if (!isMarketDecision(payload) || payload.decision_id !== id) throw new DecisionError('Could not verify this saved decision. Try again.')
  return payload
}

export async function createDecision(body: CreateDecision, workspace: string, signal: AbortSignal): Promise<MarketDecision> {
  const payload = await request(workspace, signal, '', body)
  if (!isMarketDecision(payload) || !matchesDecisionRequest(payload, body)) {
    throw new DecisionError('Could not verify the save. Check for the saved decision before retrying.', true)
  }
  return payload
}
