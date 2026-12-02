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

function readStoredDecision(storage: 'localStorage' | 'sessionStorage', key: string, pair: DecisionPair): PendingDecision | null {
  try {
    const raw = window[storage].getItem(key)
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

export function readPendingDecision(workspace: string, pair: DecisionPair) {
  const key = storageKey(workspace, pair)
  return readStoredDecision('localStorage', key, pair) ?? readStoredDecision('sessionStorage', key, pair)
}

function withDecisionLock<T>(key: string, work: () => T): Promise<T> {
  return navigator.locks ? navigator.locks.request(key, work) : Promise.resolve(work())
}

export async function reservePendingDecision(
  workspace: string, pair: DecisionPair, proposed: PendingDecision, signal: AbortSignal,
) {
  const key = storageKey(workspace, pair)
  try {
    return await withDecisionLock(key, () => {
      signal.throwIfAborted()
      // Store before sending and share the claim across tabs on this app origin.
      const pending = readPendingDecision(workspace, pair) ?? proposed
      window.localStorage.setItem(key, JSON.stringify(pending))
      return pending
    })
  } catch {
    return null
  }
}

export async function clearPendingDecision(workspace: string, pair: DecisionPair, id: string) {
  const key = storageKey(workspace, pair)
  try {
    await withDecisionLock(key, () => {
      if (readStoredDecision('sessionStorage', key, pair)?.request.decision_id === id) window.sessionStorage.removeItem(key)
      if (readStoredDecision('localStorage', key, pair)?.request.decision_id === id) window.localStorage.removeItem(key)
    })
  } catch {
    // A verified receipt can still finish in this view. The same ID stays recoverable later.
  }
}
