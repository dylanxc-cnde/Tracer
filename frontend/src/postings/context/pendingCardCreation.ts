import { isPostingDetailsResponse } from '../api/postingCardResponse'
import type { CreatePostingCardRequest } from '../types/postingCard'

const storageKey = 'tracer:pending-card-creation:v1'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value)
}

function isPendingRequest(value: unknown): value is CreatePostingCardRequest & { expected_workspace_id: string } {
  if (!isRecord(value) || !isUuid(value.creation_id) || !isUuid(value.import_key) || !isUuid(value.expected_workspace_id)
    || (value.expected_workspace_file !== undefined && (typeof value.expected_workspace_file !== 'string'
      || !/^[0-9a-f]{64}$/.test(value.expected_workspace_file)))
    || !isPostingDetailsResponse(value.posting) || (value.posting_alias !== null && typeof value.posting_alias !== 'string')
    || (value.user_notes !== null && typeof value.user_notes !== 'string') || !Array.isArray(value.tags)
    || !value.tags.every(tag => typeof tag === 'string')) return false

  const observed = value.observed_posting
  return observed === undefined || (isRecord(observed) && typeof observed.file_sha256 === 'string'
    && /^[0-9a-f]{64}$/.test(observed.file_sha256) && typeof observed.posting_id === 'string' && observed.posting_id.length > 0)
}

export function readPendingCardCreation() {
  try {
    const stored = window.sessionStorage.getItem(storageKey)
    if (stored === null) return null
    const request: unknown = JSON.parse(stored)
    return isPendingRequest(request) ? request : null
  } catch {
    return null
  }
}

export function storePendingCardCreation(request: CreatePostingCardRequest) {
  if (!request.expected_workspace_id) return
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(request))
  } catch {
    // The in-page retry remains available if the browser prevents storage.
  }
}

export function clearPendingCardCreation() {
  try {
    window.sessionStorage.removeItem(storageKey)
  } catch {
    // Receipt handling still completes when browser storage is unavailable.
  }
}
