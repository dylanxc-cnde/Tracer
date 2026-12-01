import type { PostingCard } from './types/postingCard'

export const EXPECTED_CARD_EDIT_WORKSPACE_HEADER = 'Tracer-Expected-Card-Edit-Workspace-File'
const CARD_EDIT_WORKSPACE_HEADER = 'Tracer-Card-Edit-Workspace-File'
const scopeByCard = new WeakMap<PostingCard, string>()

export function readPostingCardEditWorkspace(response: Response): string | null | undefined {
  const file = response.headers.get(CARD_EDIT_WORKSPACE_HEADER)
  if (file === null) return null
  return /^[0-9a-f]{64}$/.test(file) ? file : undefined
}

export function bindPostingCardEditWorkspace(card: PostingCard, file: string | null) {
  if (file !== null) scopeByCard.set(card, file)
}

export function postingCardEditWorkspace(card: PostingCard): string | null {
  return scopeByCard.get(card) ?? null
}
