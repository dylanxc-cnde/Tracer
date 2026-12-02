import type { PostingCard } from './types/postingCard'

export const EXPECTED_CARD_EDIT_WORKSPACE_HEADER = 'Tracer-Expected-Card-Edit-Workspace-File'
export const CONFIRM_CARD_EDIT_WORKSPACE_HEADER = 'Tracer-Confirm-Card-Edit-Workspace'
const CARD_EDIT_WORKSPACE_HEADER = 'Tracer-Card-Edit-Workspace-File'
const scopeByCard = new WeakMap<PostingCard, string>()

export class PostingCardEditWorkspaceError extends Error {
  readonly issue: 'workspace-changed' | 'workspace-unverified'

  constructor(issue: PostingCardEditWorkspaceError['issue']) {
    super('Could not verify the original Card workspace.')
    this.issue = issue
  }
}

export function hasCardEditWorkspaceConflict(error: unknown) {
  return typeof error === 'object' && error !== null && 'detail' in error &&
    error.detail === 'posting.card_edit_workspace_changed'
}

export function readPostingCardEditWorkspace(response: Response): string | null | undefined {
  const file = response.headers.get(CARD_EDIT_WORKSPACE_HEADER)
  if (file === null) return null
  return /^[0-9a-f]{64}$/.test(file) ? file : undefined
}

export async function requirePostingCardEditWorkspace(response: Response, expected: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (response.status === 409) {
    const error: unknown = await response.json().catch(() => null)
    signal?.throwIfAborted()
    if (hasCardEditWorkspaceConflict(error)) throw new PostingCardEditWorkspaceError('workspace-changed')
  }
  if (!response.ok && response.status !== 404) return
  const file = readPostingCardEditWorkspace(response)
  if (!file) throw new PostingCardEditWorkspaceError('workspace-unverified')
  if (file !== expected) throw new PostingCardEditWorkspaceError('workspace-changed')
}

export function bindPostingCardEditWorkspace(card: PostingCard, file: string | null) {
  if (file !== null) scopeByCard.set(card, file)
}

export function postingCardEditWorkspace(card: PostingCard): string | null {
  return scopeByCard.get(card) ?? null
}
