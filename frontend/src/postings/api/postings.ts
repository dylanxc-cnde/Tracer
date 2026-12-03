import type {
  CreatePostingCardRequest,
  PostingCard,
  PostingSourceCheck,
  PostingSourceObservation,
  PostingWatchChange,
  RecordPostingSourceCheckRequest,
  UpdatePostingCardRequest,
  PostingCardUpdateExpectations,
  WatchedPostingCard,
  WatchedPostingCardIdentity,
} from '../types/postingCard'
import type {
  PostingImportReceipt,
  PostingImportRequest,
  PostingImportSource,
} from '../types/postingImport'
import type { PostingParseResult } from '../types/postingParse'
import { isPostingCardResponse } from './postingCardResponse'
import {
  bindPostingCardEditWorkspace, CONFIRM_CARD_EDIT_WORKSPACE_HEADER, EXPECTED_CARD_EDIT_WORKSPACE_HEADER, hasCardEditWorkspaceConflict,
  postingCardEditWorkspace, PostingCardEditWorkspaceError, readPostingCardEditWorkspace, requirePostingCardEditWorkspace,
} from '../cardEditWorkspace'
import { postingCardUpdateReceiptMatches, sameHttpUrl } from '../postingCardFieldComparisons'
import {
  isCurrentPostingCardMissing, preferCurrentPostingCard, preservesKnownCompensationLineage, readCurrentPostingCards,
  rememberCurrentPostingCard, rememberMissingPostingCard, rememberProjectedPostingCards,
} from '../currentPostingCards'

const API_BASE_URL = 'http://127.0.0.1:8000'
const EXPECTED_CARD_REVISION_HEADER = 'Tracer-Expected-Card-Revision'

export class MissingPostingImportError extends Error {
    constructor(confirmAgain = false) {
        super(confirmAgain
            ? 'This import is no longer available. Confirm and save again to recreate it.'
            : 'This import is no longer available. Analyze the source again.')
    }
}

export class PostingParseError extends Error {
    readonly kind: 'key' | 'configuration' | 'parseRetry'

    constructor(kind: PostingParseError['kind']) {
        super('Posting analysis failed.')
        this.kind = kind
    }
}

export class MissingPostingCardError extends Error {
  constructor() { super('This card is no longer available.') }
}

export class PostingCardRevisionConflictError extends Error {
  constructor() { super('The saved Card changed while you were editing.') }
}

export { PostingCardEditWorkspaceError } from '../cardEditWorkspace'

function knownCardInEditWorkspace(cardKey: string, file: string | null): PostingCard | undefined {
  const known = readCurrentPostingCards().get(cardKey)
  return known && postingCardEditWorkspace(known) === file ? known : undefined
}

export class PostingCardUpdateUncertainError extends Error {
  constructor() { super('Save outcome unknown. Read the saved Card before saving again.') }
}

export class PostingCardCreationUncertainError extends Error {
  constructor() { super('Save outcome unknown. Retry the same request to recover the Card.') }
}

export class PostingCardCreationWorkspaceChangedError extends Error {
  constructor() { super('The local workspace changed. Check the Card Library in the original workspace for the previous save.') }
}

export class PostingCardCreationGoneError extends Error {
  constructor() { super('This Card was deleted.') }
}

export class PostingCardCreationReceiptNotFoundError extends Error {
  constructor() { super('No matching save receipt was found in this workspace.') }
}

export class PostingSourceCheckUncertainError extends Error {
  constructor() { super('Save outcome unknown. Read source checks before trying again.') }
}

export class PostingSourceCheckUnavailableError extends Error {
  constructor() { super('The submitted link is no longer available.') }
}

export class PostingWatchlistUncertainError extends Error {
  constructor() { super('Change outcome unknown. Check the watchlist before trying again.') }
}

export class PostingWatchlistChangedError extends Error {
  constructor() { super('This saved job was watched again. Check the watchlist to refresh it.') }
}

async function confirmsMissingPostingCard(response: Response) {
  const error: unknown = await response.json().catch(() => null)
  return typeof error === 'object' && error !== null && 'detail' in error &&
    error.detail === 'Posting card not found'
}

function matchesPostingImportSource(candidate: unknown, source: PostingImportSource): candidate is PostingImportSource {
    if (candidate === null || typeof candidate !== 'object' || !('kind' in candidate) || candidate.kind !== source.kind) return false
    if (source.kind === 'url') {
        return 'url' in candidate && typeof candidate.url === 'string' && sameHttpUrl(candidate.url, source.url)
    }
    return 'text' in candidate && candidate.text === source.text && 'source_url' in candidate &&
        (candidate.source_url === null || typeof candidate.source_url === 'string') && sameHttpUrl(candidate.source_url, source.source_url)
}

const creationWorkspaceId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const creationWorkspaceFile = /^[0-9a-f]{64}$/

export async function readCardCreationWorkspace(signal?: AbortSignal): Promise<{ workspaceId: string; workspaceFile: string }> {
  const response = await fetch(`${API_BASE_URL}/posting/card-creation-workspace`, { signal, cache: 'no-store', redirect: 'error' })
  if (response.status !== 200) throw new Error('Could not verify the local workspace.')
  const scope: unknown = await response.json()
  if (!scope || typeof scope !== 'object'
    || !('workspace_id' in scope) || typeof scope.workspace_id !== 'string' || !creationWorkspaceId.test(scope.workspace_id)
    || !('workspace_file' in scope) || typeof scope.workspace_file !== 'string' || !creationWorkspaceFile.test(scope.workspace_file)) {
    throw new Error('Could not verify the local workspace.')
  }
  return { workspaceId: scope.workspace_id, workspaceFile: scope.workspace_file }
}

export async function createPostingImport(
    source: PostingImportSource, expectedWorkspaceFile?: string,
): Promise<PostingImportRequest & { workspaceId: string | null; workspaceFile: string | null }> {
    const path = expectedWorkspaceFile ? '/posting/import/workspace-submit' : '/posting/import'
    const response = await fetch(`${API_BASE_URL}${path}`, {
            method: 'POST',
            ...(expectedWorkspaceFile && { redirect: 'error', cache: 'no-store' }),
            headers: {
                'Content-Type': 'application/json',
                ...(expectedWorkspaceFile && { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: expectedWorkspaceFile }),
            },
            body: JSON.stringify(source),
        }
    )

    if (expectedWorkspaceFile && (response.status === 409 || response.status === 404)) {
        throw new PostingCardCreationWorkspaceChangedError()
    }
    if (!response.ok) {
        const errorBody = await response.text()

        throw new Error(
            `Failed to create posting import (${response.status}): ${errorBody}`,
        )
    }

    const receipt: unknown = await response.json().catch(() => null)
    if (receipt === null || typeof receipt !== 'object' || !('import_key' in receipt) || typeof receipt.import_key !== 'string' ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(receipt.import_key) ||
        !('schema_version' in receipt) || typeof receipt.schema_version !== 'number' || !Number.isInteger(receipt.schema_version) ||
        !('submitted_at' in receipt) || typeof receipt.submitted_at !== 'string' || !Number.isFinite(Date.parse(receipt.submitted_at)) ||
        !('source' in receipt) || !matchesPostingImportSource(receipt.source, source)) {
        throw new Error('Could not verify the imported posting source. Try again.')
    }
    const runtime = response.headers.get('Tracer-Card-Creation-Workspace')
    const workspaceId = runtime && creationWorkspaceId.test(runtime) ? runtime : null
    const workspaceFile = response.headers.get('Tracer-Card-Creation-Workspace-File')
    if ((expectedWorkspaceFile && workspaceFile !== expectedWorkspaceFile) ||
        (workspaceFile !== null && (!workspaceId || !creationWorkspaceFile.test(workspaceFile)))) {
        throw new Error('Could not verify the workspace for this imported source. Try again.')
    }
    return { import_key: receipt.import_key, schema_version: receipt.schema_version, submitted_at: receipt.submitted_at, source: receipt.source,
      workspaceId, workspaceFile,
    }
}

export async function listPostingImports(): Promise<PostingImportRequest[]> {
    const response = await fetch(`${API_BASE_URL}/posting/import`,
        {
            method: 'GET',
        }
    )

    if (!response.ok) {
        const errorBody = await response.text()

        throw new Error(
            `Failed to get posting imports (${response.status}): ${errorBody}`,
        )
    }

    return (await response.json()) as PostingImportRequest[]
}

export async function deletePostingImport(
    importKey: string,
): Promise<void> {
    const response = await fetch(
        `${API_BASE_URL}/posting/import/${importKey}`,
        {
            method: 'DELETE',
        }
    )

    if (!response.ok) {
        const errorBody = await response.text()

        throw new Error(
            `Failed to delete posting import (${response.status}): ${errorBody}`,
        )
    }
}

export async function parsePostingImport(
    importKey: string,
): Promise<PostingParseResult> {
    const response = await fetch(`${API_BASE_URL}/posting/import/${importKey}/parse-results`, { method: 'POST' })
        .catch(() => { throw new PostingParseError('parseRetry') })

    if (response.status === 404) throw new MissingPostingImportError()

    if (!response.ok) {
        const body = await response.json().catch(() => null)
        const code = body?.detail?.code
        if (code === 'settings.posting_parser_key_missing') throw new PostingParseError('key')
        if (code === 'settings.posting_parser_configuration_error') throw new PostingParseError('configuration')
        throw new PostingParseError('parseRetry')
    }

    return (await response.json()) as PostingParseResult
}

export async function createPostingCard(
  request: CreatePostingCardRequest,
  isRetry: boolean,
): Promise<PostingCard> {
  return sendCardCreation('/posting/card', request, isRetry)
}

export async function readPostingCardCreationReceipt(
  request: CreatePostingCardRequest, workspaceFile: string,
): Promise<PostingCard> {
  return sendCardCreation('/posting/card/creation-receipt', { ...request, expected_workspace_file: workspaceFile }, true, true)
}

async function sendCardCreation(path: string, request: CreatePostingCardRequest, isRetry: boolean, receiptOnly = false): Promise<PostingCard> {
  let response: Response
  try {
    response = await fetch(API_BASE_URL + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      redirect: 'error',
    })
  } catch {
    throw new PostingCardCreationUncertainError()
  }

  const matchesCreationId = response.headers.get('Tracer-Card-Creation-Id') === request.creation_id
  const body: unknown = await response.json().catch(() => null)
  if (response.status === 200 || (!receiptOnly && response.status === 201)) {
    const workspaceFile = readPostingCardEditWorkspace(response)
    if (workspaceFile === undefined ||
      (workspaceFile !== null && request.expected_workspace_file !== undefined && workspaceFile !== request.expected_workspace_file) ||
      !matchesCreationId || typeof body !== 'object' || body === null || !('card_key' in body)
      || typeof body.card_key !== 'string' || !isPostingCardResponse(body, body.card_key)
      || response.headers.get('Tracer-Card-Creation-Key') !== body.card_key
      || !preservesKnownCompensationLineage(body, knownCardInEditWorkspace(body.card_key, workspaceFile))
      || body.import_key !== request.import_key || !Number.isFinite(Date.parse(body.created_at))) {
      throw new PostingCardCreationUncertainError()
    }
    if (isCurrentPostingCardMissing(body.card_key, workspaceFile)) {
      throw new PostingCardCreationGoneError()
    }
    bindPostingCardEditWorkspace(body, workspaceFile)
    return body.revision === undefined ? body : rememberCurrentPostingCard(body)
  }

  const detail = typeof body === 'object' && body !== null && 'detail' in body ? body.detail : null
  if (!matchesCreationId) throw new PostingCardCreationUncertainError()
  if (response.status === 409 && detail === 'posting.card_creation_workspace_changed') {
    throw new PostingCardCreationWorkspaceChangedError()
  }
  if (receiptOnly && response.status === 404 && detail === 'posting.card_creation_receipt_not_found') {
    throw new PostingCardCreationReceiptNotFoundError()
  }
  if (request.observed_posting) {
    if (response.status === 409 && detail === 'market.observed_posting_stale') {
      throw new Error('These observed facts are no longer current. Return to Market and review the posting again.')
    }
    if (response.status === 409 && detail === 'market.observed_posting_already_linked') {
      throw new Error('This observed posting already has a saved Card. Return to Market to open it.')
    }
    if (response.status === 422 && detail === 'market.observed_posting_mismatch') {
      throw new Error('Could not match this draft to the observed posting. Return to Market and review the facts again.')
    }
  }
  if (response.status === 404 && detail === 'Posting import not found') {
    throw new MissingPostingImportError(request.observed_posting !== undefined)
  }
  if (response.status === 409 && detail === 'posting.card_creation_conflict') {
    throw new Error('This save identifier belongs to a different request. Review the posting before saving again.')
  }
  if (response.status === 410 && detail === 'posting.card_creation_gone') {
    throw new PostingCardCreationGoneError()
  }
  if (!isRetry && response.status === 422 && detail === 'posting.card_content_invalid') {
    throw new Error('Could not save the Card. Review the posting and try again.')
  }
  throw new PostingCardCreationUncertainError()
}

async function readPostingCardList(signal?: AbortSignal, expectedWorkspaceFile?: string, confirmedList?: 'library' | 'market') {
    const confirmWorkspace = confirmedList !== undefined
    const response = await fetch(`${API_BASE_URL}/posting/card`,
        {
            method: 'GET',
            cache: 'no-store',
            signal,
            ...((expectedWorkspaceFile || confirmWorkspace) && {
              redirect: 'error',
              headers: expectedWorkspaceFile
                ? { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: expectedWorkspaceFile }
                : { [CONFIRM_CARD_EDIT_WORKSPACE_HEADER]: 'true' },
            }),
        }
    )
    if (expectedWorkspaceFile) {
      await requirePostingCardEditWorkspace(response, expectedWorkspaceFile, signal)
    } else if (confirmWorkspace && response.status === 409) {
      const error: unknown = await response.json().catch(() => null)
      if (hasCardEditWorkspaceConflict(error)) throw new PostingCardEditWorkspaceError('workspace-changed')
    }
    if (!response.ok) throw new Error('Could not load saved jobs.')
    const workspaceFile = expectedWorkspaceFile || confirmWorkspace ? readPostingCardEditWorkspace(response) : null
    if (workspaceFile === undefined) throw new PostingCardEditWorkspaceError('workspace-unverified')
    if (workspaceFile !== null) {
      const cards: unknown = await response.json()
      signal?.throwIfAborted()
      if (!Array.isArray(cards) || !cards.every(card => isPostingCardResponse(card, card?.card_key))) {
        throw new Error('Could not read the saved jobs.')
      }
      const current = (cards as PostingCard[]).filter(card => !isCurrentPostingCardMissing(card.card_key, workspaceFile))
      for (const card of current) bindPostingCardEditWorkspace(card, workspaceFile)
      if (!confirmWorkspace) return { cards: current, workspaceFile }
      // A verified list can advance the known revision without borrowing another file's record.
      rememberProjectedPostingCards(current)
      const reconciled = current.map(card => preferCurrentPostingCard(card, knownCardInEditWorkspace(card.card_key, workspaceFile)))
      return { cards: reconciled, workspaceFile }
    }
    const responseBody: PostingCard[] = await response.json()
    signal?.throwIfAborted()
    if (!Array.isArray(responseBody)) throw new Error('Could not read the saved jobs.')
    const value = responseBody.filter(card => !isCurrentPostingCardMissing(card?.card_key))
    // A legacy Library response cannot borrow a label or file receipt from another read.
    if (confirmedList === 'library') return { cards: value, workspaceFile }
    const current = readCurrentPostingCards()
    const usable = new Set(value.filter(card => (card?.revision !== undefined || current.has(card?.card_key)) &&
      isPostingCardResponse(card, card.card_key)))
    rememberProjectedPostingCards(usable)
    const updated = readCurrentPostingCards()
    const cards = value.map(card => usable.has(card) ? preferCurrentPostingCard(card, updated.get(card.card_key)) : card)
    return { cards, workspaceFile }
}

export async function listPostingCards(signal?: AbortSignal, expectedWorkspaceFile?: string): Promise<PostingCard[]> {
  return (await readPostingCardList(signal, expectedWorkspaceFile)).cards
}

export function listPostingCardsInLibrary(expectedWorkspaceFile?: string) {
  return readPostingCardList(undefined, expectedWorkspaceFile, 'library')
}

export function listPostingCardsInMarket(signal: AbortSignal, expectedWorkspaceFile?: string) {
  return readPostingCardList(signal, expectedWorkspaceFile, 'market')
}

export async function getPostingCard(
  cardKey: string, signal: AbortSignal, expectedWorkspaceFile?: string | null,
): Promise<PostingCard> {
  const response = await fetch(`${API_BASE_URL}/posting/card/${encodeURIComponent(cardKey)}`, {
    signal, cache: 'no-store', redirect: 'error',
    ...(expectedWorkspaceFile && { headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: expectedWorkspaceFile } }),
  })
  signal.throwIfAborted()
  if (response.status >= 500) throw new Error('Could not load the saved Card.')
  const workspaceFile = readPostingCardEditWorkspace(response)
  if (response.status === 409) {
    const error: unknown = await response.json().catch(() => null)
    signal.throwIfAborted()
    if (hasCardEditWorkspaceConflict(error)) throw new PostingCardEditWorkspaceError('workspace-changed')
  }
  if (workspaceFile === undefined || (workspaceFile === null && typeof expectedWorkspaceFile === 'string')) {
    throw new PostingCardEditWorkspaceError('workspace-unverified')
  }
  if (expectedWorkspaceFile !== undefined && workspaceFile !== expectedWorkspaceFile) {
    throw new PostingCardEditWorkspaceError('workspace-changed')
  }
  if (!response.ok) {
    const missing = response.status === 404 && await confirmsMissingPostingCard(response)
    signal.throwIfAborted()
    if (missing) throw new MissingPostingCardError()
    throw new Error('Could not load the saved Card.')
  }

  const card: unknown = await response.json()
  if (!isPostingCardResponse(card, cardKey) || !preservesKnownCompensationLineage(card, knownCardInEditWorkspace(cardKey, workspaceFile))) {
    throw new Error('The saved Card response could not be read.')
  }
  signal.throwIfAborted()
  if (isCurrentPostingCardMissing(cardKey, workspaceFile)) throw new MissingPostingCardError()
  bindPostingCardEditWorkspace(card, workspaceFile)
  return rememberCurrentPostingCard(card)
}

const watchIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isWatchedPostingCardIdentity(value: unknown): value is WatchedPostingCardIdentity {
  return typeof value === 'object' && value !== null &&
    'posting_alias' in value && (value.posting_alias === null || typeof value.posting_alias === 'string') &&
    'position_title' in value && (value.position_title === null || typeof value.position_title === 'string') &&
    'company_name' in value && (value.company_name === null || typeof value.company_name === 'string') &&
    (!('primary_address' in value) || value.primary_address === null || typeof value.primary_address === 'string') &&
    (!('external_job_id' in value) || value.external_job_id === null || typeof value.external_job_id === 'string')
}

function isWatchedPostingCard(value: unknown): value is WatchedPostingCard {
  return typeof value === 'object' && value !== null &&
    'card_key' in value && typeof value.card_key === 'string' && value.card_key !== '' &&
    'watch_id' in value && typeof value.watch_id === 'string' && watchIdPattern.test(value.watch_id) &&
    'watched_at' in value && typeof value.watched_at === 'string' &&
    Number.isFinite(Date.parse(value.watched_at)) &&
    (!('card_identity' in value) || value.card_identity === null || isWatchedPostingCardIdentity(value.card_identity)) &&
    (!('last_source_check_unavailable' in value) || (typeof value.last_source_check_unavailable === 'boolean' &&
      (!value.last_source_check_unavailable || ('last_source_check' in value && value.last_source_check === null)))) &&
    (!('last_source_check' in value) || value.last_source_check === null || isPostingSourceObservation(value.last_source_check))
}

export async function getPostingWatchlist(signal: AbortSignal): Promise<WatchedPostingCard[]> {
  const response = await fetch(`${API_BASE_URL}/posting/watchlist`, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Could not load watchlist.')

  const watched: unknown = await response.json().catch(() => null)
  if (!Array.isArray(watched) || !watched.every(isWatchedPostingCard)) {
    throw new Error('The watchlist response could not be read.')
  }
  return watched
}

export async function changePostingWatch(change: PostingWatchChange): Promise<WatchedPostingCard | null> {
  const { cardKey, watching } = change
  const condition = change.watching ? '' : `?expected_watch_id=${encodeURIComponent(change.watchId)}`
  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}/posting/watchlist/${encodeURIComponent(cardKey)}${condition}`, {
      method: watching ? 'PUT' : 'DELETE',
    })
  } catch {
    throw new PostingWatchlistUncertainError()
  }
  if (response.status >= 500) throw new PostingWatchlistUncertainError()
  if (response.status === 404) throw new MissingPostingCardError()
  if (!watching && response.status === 412) throw new PostingWatchlistChangedError()
  if (!response.ok) throw new Error('Could not update watchlist.')

  if (!watching) {
    if (response.status !== 204) throw new PostingWatchlistUncertainError()
    return null
  }
  const saved: unknown = await response.json().catch(() => null)
  if (!isWatchedPostingCard(saved) || saved.card_key !== cardKey) throw new PostingWatchlistUncertainError()
  return saved
}

export async function getPostingCardSourceReceipt(
  cardKey: string, signal: AbortSignal, expected?: { workspaceFile: string; importKey: string },
): Promise<PostingImportReceipt | null> {
  const response = await fetch(`${API_BASE_URL}/posting/card/${encodeURIComponent(cardKey)}/source-receipt`, {
    signal, cache: 'no-store',
    ...(expected && { redirect: 'error', headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: expected.workspaceFile } }),
  })
  if (expected) await requirePostingCardEditWorkspace(response, expected.workspaceFile, signal)
  if (!response.ok) throw new Error('Could not load the import receipt.')

  const receipt: unknown = await response.json()
  if (receipt === null) return null
  if (typeof receipt !== 'object' ||
    !('kind' in receipt) || (receipt.kind !== 'url' && receipt.kind !== 'text') ||
    !('submitted_at' in receipt) || typeof receipt.submitted_at !== 'string' || !Number.isFinite(Date.parse(receipt.submitted_at)) ||
    !('source_url' in receipt) || (receipt.source_url !== null && typeof receipt.source_url !== 'string') ||
    (expected && (!('card_key' in receipt) || receipt.card_key !== cardKey ||
      !('import_key' in receipt) || receipt.import_key !== expected.importKey)) ||
    (receipt.kind === 'url' && !receipt.source_url)) {
    throw new Error('The import receipt response could not be read.')
  }
  return { kind: receipt.kind, submitted_at: receipt.submitted_at, source_url: receipt.source_url }
}

function sourceChecksUrl(cardKey: string) {
  return `${API_BASE_URL}/posting/card/${encodeURIComponent(cardKey)}/source-checks`
}

function isPostingSourceObservation(value: unknown): value is PostingSourceObservation {
  return typeof value === 'object' && value !== null &&
    'recorded_at' in value && typeof value.recorded_at === 'string' && Number.isFinite(Date.parse(value.recorded_at)) &&
    'result' in value && (value.result === 'listed' || value.result === 'not_listed' || value.result === 'unable_to_confirm')
}

function isPostingSourceCheck(value: unknown): value is PostingSourceCheck {
  return isPostingSourceObservation(value) &&
    'check_id' in value && typeof value.check_id === 'string' && value.check_id !== ''
}

export async function getPostingSourceChecks(
  cardKey: string, signal: AbortSignal, workspaceFile?: string,
): Promise<PostingSourceCheck[]> {
  const response = await fetch(sourceChecksUrl(cardKey), {
    signal, cache: 'no-store',
    ...(workspaceFile && { redirect: 'error', headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile } }),
  })
  if (workspaceFile) await requirePostingCardEditWorkspace(response, workspaceFile, signal)
  if (response.status === 404) throw new MissingPostingCardError()
  if (!response.ok) throw new Error('Could not load source checks.')

  const checks: unknown = await response.json().catch(() => null)
  if (!Array.isArray(checks) || !checks.every(isPostingSourceCheck)) throw new Error('The source check history could not be read.')
  return checks
}

export async function recordPostingSourceCheck(
  cardKey: string,
  request: RecordPostingSourceCheckRequest,
  workspaceFile?: string,
): Promise<PostingSourceCheck> {
  let response: Response
  try {
    response = await fetch(`${sourceChecksUrl(cardKey)}${workspaceFile ? '/workspace-record' : ''}`, {
      method: 'POST',
      ...(workspaceFile && { cache: 'no-store', redirect: 'error' }),
      headers: {
        'Content-Type': 'application/json',
        ...(workspaceFile && { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }),
      },
      body: JSON.stringify(request),
    })
  } catch {
    throw new PostingSourceCheckUncertainError()
  }
  if (response.status >= 500) throw new PostingSourceCheckUncertainError()
  if (workspaceFile) {
    if (response.status === 409 && hasCardEditWorkspaceConflict(await response.clone().json().catch(() => null))) {
      throw new PostingCardEditWorkspaceError('workspace-changed')
    }
    if (readPostingCardEditWorkspace(response) !== workspaceFile) throw new PostingSourceCheckUncertainError()
  }
  if (response.status === 404) throw new MissingPostingCardError()
  if (response.status === 409) {
    const error: unknown = await response.json().catch(() => null)
    if (typeof error === 'object' && error !== null && 'detail' in error && error.detail === 'posting.source_check_unavailable') {
      throw new PostingSourceCheckUnavailableError()
    }
    throw new Error('This check conflicts with a recorded source check.')
  }
  if (!response.ok) throw new Error('Could not record the source check.')

  const saved: unknown = await response.json().catch(() => null)
  if (!isPostingSourceCheck(saved) || saved.check_id !== request.check_id || saved.result !== request.result) {
    throw new PostingSourceCheckUncertainError()
  }
  return saved
}

export async function getOriginalPostingCard(
    cardKey: string,
    signal?: AbortSignal,
    expectedWorkspaceFile?: string,
): Promise<PostingCard> {
    const response = await fetch(
        `${API_BASE_URL}/posting/card/${encodeURIComponent(cardKey)}/original`,
        {
            method: 'GET',
            signal,
            ...(expectedWorkspaceFile && {
              cache: 'no-store',
              redirect: 'error',
              headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: expectedWorkspaceFile },
            }),
        }
    )
    if (expectedWorkspaceFile) await requirePostingCardEditWorkspace(response, expectedWorkspaceFile, signal)

    if (!response.ok) {
        const errorBody = await response.text()

        throw new Error(
            `Failed to get original posting card (${response.status}): ${errorBody}`,
        )
    }

    const card: unknown = await response.json()
    if (!isPostingCardResponse(card, cardKey)) throw new Error('The original Card response could not be read.')
    if (expectedWorkspaceFile) bindPostingCardEditWorkspace(card, expectedWorkspaceFile)
    return card
}

export async function deletePostingCard(
    cardKey: string,
): Promise<void> {
    const response = await fetch(`${API_BASE_URL}/posting/card/${cardKey}`,
        {
            method: 'DELETE',
        }
    )

    if (!response.ok) {
        const errorBody = await response.text()

        throw new Error(
            `Failed to delete posting card (${response.status}): ${errorBody}`,
        )
    }
    rememberMissingPostingCard(cardKey)
}

export async function deletePostingCardInWorkspace(card: PostingCard): Promise<void> {
  const workspaceFile = postingCardEditWorkspace(card)
  const revision = card.revision
  if (workspaceFile === null || revision === undefined) throw new PostingCardEditWorkspaceError('workspace-unverified')
  const unconfirmed = 'Could not confirm deletion. Refresh Card library before retrying.'
  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}/posting/card/${encodeURIComponent(card.card_key)}/workspace-delete`, {
      method: 'DELETE',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile,
        [EXPECTED_CARD_REVISION_HEADER]: String(revision),
      },
    })
  } catch {
    throw new Error(unconfirmed)
  }
  if (response.status === 409) {
    const error: unknown = await response.json().catch(() => null)
    if (hasCardEditWorkspaceConflict(error)) throw new PostingCardEditWorkspaceError('workspace-changed')
    if (readPostingCardEditWorkspace(response) === workspaceFile && typeof error === 'object' && error !== null &&
      'detail' in error && error.detail === 'posting.card_revision_conflict') {
      throw new PostingCardRevisionConflictError()
    }
  }
  if (response.status !== 204 && response.status !== 404) throw new Error(unconfirmed)
  await requirePostingCardEditWorkspace(response, workspaceFile)
  if (response.status === 404 && !(await confirmsMissingPostingCard(response))) throw new Error(unconfirmed)
  rememberMissingPostingCard(card.card_key, workspaceFile)
}

export async function updatePostingCard(
  cardKey: string,
  request: UpdatePostingCardRequest,
  expected?: PostingCardUpdateExpectations,
): Promise<PostingCard> {
  const workspaceFile = expected?.workspaceFile ?? null
  const route = `/posting/card/${encodeURIComponent(cardKey)}${workspaceFile === null ? '' : '/workspace-edit'}`
  let response: Response
  try {
    response = await fetch(API_BASE_URL + route, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile ?? 'legacy-unscoped',
      },
      body: JSON.stringify(request),
      redirect: 'error',
    })
  } catch {
    throw new PostingCardUpdateUncertainError()
  }
  if (response.status >= 500) throw new PostingCardUpdateUncertainError()
  const responseWorkspaceFile = readPostingCardEditWorkspace(response)
  if (response.status === 404) {
    if (responseWorkspaceFile !== workspaceFile) throw new PostingCardEditWorkspaceError('workspace-unverified')
    if (await confirmsMissingPostingCard(response)) throw new MissingPostingCardError()
    throw new PostingCardUpdateUncertainError()
  }

  if (response.status === 409) {
    const error: unknown = await response.json().catch(() => null)
    if (hasCardEditWorkspaceConflict(error)) throw new PostingCardEditWorkspaceError('workspace-changed')
    if (typeof error === 'object' && error !== null && 'detail' in error &&
      (error.detail === 'posting.card_revision_conflict' || error.detail === 'posting.card_revision_required')) {
      throw new PostingCardRevisionConflictError()
    }
    throw new Error('The Card could not be saved because of a conflicting update.')
  }

  if (response.status === 422) {
    throw new Error('Some card fields are invalid. Please check or reset your entries.')
  }

  if (!response.ok) {
    const errorBody = await response.text().catch(() => '')

    throw new Error(
      `Failed to update posting card (${response.status}): ${errorBody}`,
    )
  }

  const card: unknown = await response.json().catch(() => null)
  if (responseWorkspaceFile !== workspaceFile || !isPostingCardResponse(card, cardKey) || card.revision === undefined ||
    card.revision < request.expected_revision || card.revision > request.expected_revision + 1 ||
    !preservesKnownCompensationLineage(card, knownCardInEditWorkspace(cardKey, workspaceFile)) ||
    !postingCardUpdateReceiptMatches(card, request, expected)) {
    throw new PostingCardUpdateUncertainError()
  }
  if (isCurrentPostingCardMissing(cardKey, workspaceFile)) throw new MissingPostingCardError()
  bindPostingCardEditWorkspace(card, workspaceFile)
  return rememberCurrentPostingCard(card)
}
