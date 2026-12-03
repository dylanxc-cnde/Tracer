import { isApplicationDate, isUuid } from '../home/api/applicationAssessment'
import { isCreateDecision } from './decisions'
import type { CreateDecision, DecisionSide } from './decisions'

export type DecisionPair = Record<DecisionSide, string>
export type PendingDecision = {
  request: CreateDecision
  observed?: { observedOn: string; publisher: string }
}

const pendingPrefix = 'tracer:pending-market-decision:v1:'

function pairKey(pair: DecisionPair) {
  return [pair.reference, pair.related].sort().join(':')
}

function storageKey(workspace: string, pair: DecisionPair) {
  return `${pendingPrefix}${workspace}:${pairKey(pair)}`
}

const retainedPrefix = (key: string) => `${key}:receipt:`
const retainedKey = (key: string, id: string) => `${retainedPrefix(key)}${id}`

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
  const pending = readStoredDecision('localStorage', key, pair) ?? readStoredDecision('sessionStorage', key, pair)
  if (pending) return pending
  try {
    const prefix = retainedPrefix(key)
    for (const retained of Object.keys(window.localStorage)) {
      if (!retained.startsWith(prefix)) continue
      const receipt = readStoredDecision('localStorage', retained, pair)
      if (receipt?.request.decision_id === retained.slice(prefix.length)) return receipt
    }
  } catch {
    return null
  }
  return null
}

function retainLegacyDecision(key: string, pair: DecisionPair) {
  const pending = readStoredDecision('sessionStorage', key, pair)
  if (!pending) return true
  try {
    // Each earlier confirmation has its own key, including when the pair already has a newer claim.
    window.localStorage.setItem(retainedKey(key, pending.request.decision_id), JSON.stringify(pending))
  } catch {
    return false
  }
  try {
    window.sessionStorage.removeItem(key)
  } catch {
    // The same confirmation is now recoverable in another tab.
  }
  return true
}

export function isLegacyDecisionOnlyInThisTab(workspace: string, pair: DecisionPair) {
  const key = storageKey(workspace, pair)
  const pending = readStoredDecision('sessionStorage', key, pair)
  if (!pending) return false
  const id = pending.request.decision_id
  return readStoredDecision('localStorage', key, pair)?.request.decision_id !== id &&
    readStoredDecision('localStorage', retainedKey(key, id), pair)?.request.decision_id !== id
}

export function retryKeepingLegacyDecision(workspace: string, pair: DecisionPair) {
  return retainLegacyDecision(storageKey(workspace, pair), pair)
}

export function retainLegacyDecisionReceipts() {
  try {
    for (const key of Object.keys(window.sessionStorage)) {
      if (!key.startsWith(pendingPrefix)) continue
      const [workspace, reference, related, extra] = key.slice(pendingPrefix.length).split(':')
      if (!/^[0-9a-f]{64}$/.test(workspace) || !isUuid(reference) || !isUuid(related) || extra !== undefined) continue
      const pair = { reference, related }
      if (!retainLegacyDecision(key, pair)) retainLegacyDecision(key, pair)
    }
  } catch {
    // The old tab can still check receipts that could not be copied.
  }
}

function withDecisionLock<T>(key: string, work: () => T): Promise<T> {
  return navigator.locks ? navigator.locks.request(key, work) : Promise.resolve(work())
}

export async function reservePendingDecision(
  workspace: string, pair: DecisionPair, proposed: PendingDecision, signal: AbortSignal, retry: boolean,
) {
  const key = storageKey(workspace, pair)
  try {
    return await withDecisionLock(key, () => {
      signal.throwIfAborted()
      if (retry) {
        // A verified retry belongs to its original ID even if another tab has a different claim.
        if (readStoredDecision('localStorage', key, pair)?.request.decision_id !== proposed.request.decision_id) {
          window.localStorage.setItem(retainedKey(key, proposed.request.decision_id), JSON.stringify(proposed))
        }
        return proposed
      }
      // Store before sending and share the claim across tabs on this app origin.
      const pending = readPendingDecision(workspace, pair)
      if (pending) return pending
      window.localStorage.setItem(key, JSON.stringify(proposed))
      return proposed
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
      window.localStorage.removeItem(retainedKey(key, id))
    })
  } catch {
    // A verified receipt can still finish in this view. The same ID stays recoverable later.
  }
}
