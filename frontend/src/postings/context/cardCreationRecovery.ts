import { getInitialSettings, getProfileWorkspace, getSettings } from '../../settings/api/settings'
import { readCardCreationWorkspace } from '../api/postings'
import type { CreatePostingCardRequest } from '../types/postingCard'

export type RecoveryScope = 'verified' | 'different' | 'legacy-different' | 'unverified'
export type RecoveryAction = 'retry' | 'check-workspace' | 'check-receipt'

type CardCreationRecovery = {
  action: RecoveryAction
  title: string
  posting: CreatePostingCardRequest | null
  message: string | null
  restartFile: string | null
}

const unnamedRecoveryPosting = 'the previously confirmed posting'

export async function inspectPendingCardWorkspace(
  request: CreatePostingCardRequest, { fresh = false, signal }: { fresh?: boolean; signal?: AbortSignal } = {},
): Promise<RecoveryScope> {
  try {
    if (request.expected_workspace_file) {
      const scope = await readCardCreationWorkspace(signal)
      return scope.workspaceFile === request.expected_workspace_file ? 'verified' : 'different'
    }
    const workspace = getProfileWorkspace(await (fresh ? getSettings({ fresh: true }) : getInitialSettings()))
    if (!workspace) return 'unverified'
    return workspace === request.expected_workspace_id ? 'verified' : 'legacy-different'
  } catch {
    return 'unverified'
  }
}

export function pendingCardRecovery(
  scope: RecoveryScope, request: CreatePostingCardRequest, showPosting: boolean, message?: string,
): CardCreationRecovery {
  if (scope === 'verified') {
    const title = request.posting.identity.position_title?.value.trim() || unnamedRecoveryPosting
    return {
      action: 'retry', posting: showPosting ? request : null, message: null, restartFile: null,
      title: request.observed_posting && request.expected_workspace_id ? `${title} (from Market)` : title,
    }
  }
  const action = scope === 'legacy-different' ? 'check-receipt' : 'check-workspace'
  return {
    action, title: unnamedRecoveryPosting, posting: null, restartFile: null,
    message: message ?? (scope === 'legacy-different'
      ? 'The local workspace changed. Check for a matching receipt here without saving another Card.'
      : scope === 'different'
        ? 'The local workspace changed. Return to the original workspace and check again to recover the previous save.'
        : 'Could not verify the local workspace. Check again to recover the previous save.'),
  }
}
