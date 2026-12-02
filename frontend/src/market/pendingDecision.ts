import { isApplicationDate } from '../home/api/applicationAssessment'
import { isCreateDecision } from './decisions'
import type { CreateDecision, DecisionSide } from './decisions'

export type DecisionPair = Record<DecisionSide, string>
export type PendingDecision = {
  request: CreateDecision
  observed?: { observedOn: string; publisher: string }
}

function pairKey(pair: DecisionPair) {
  return [pair.reference, pair.related].sort().join(':')
}

function storageKey(workspace: string, pair: DecisionPair) {
  return `tracer:pending-market-decision:v1:${workspace}:${pairKey(pair)}`
}

export function readPendingDecision(workspace: string, pair: DecisionPair): PendingDecision | null {
  try {
    const raw = window.sessionStorage.getItem(storageKey(workspace, pair))
    const saved: unknown = raw === null ? null : JSON.parse(raw)
    if (!saved || typeof saved !== 'object' || !('request' in saved) || !isCreateDecision(saved.request)) return null
    const { request } = saved
    if (pairKey({ reference: request.reference.card_key, related: request.related.card_key }) !== pairKey(pair)) return null
    const observed = 'observed' in saved ? saved.observed : undefined
    if (request.observation && observed && typeof observed === 'object' &&
      'observedOn' in observed && isApplicationDate(observed.observedOn) &&
      'publisher' in observed && typeof observed.publisher === 'string' && observed.publisher.trim()) {
      return { request, observed: { observedOn: observed.observedOn, publisher: observed.publisher } }
    }
    return { request }
  } catch {
    return null
  }
}

export function storePendingDecision(workspace: string, pair: DecisionPair, pending: PendingDecision) {
  try {
    window.sessionStorage.setItem(storageKey(workspace, pair), JSON.stringify(pending))
    return true
  } catch {
    return false
  }
}

export function clearPendingDecision(workspace: string, pair: DecisionPair, id: string) {
  try {
    if (readPendingDecision(workspace, pair)?.request.decision_id === id) {
      window.sessionStorage.removeItem(storageKey(workspace, pair))
    }
  } catch {
    // A verified receipt can still finish in this view. The same ID stays recoverable later.
  }
}
