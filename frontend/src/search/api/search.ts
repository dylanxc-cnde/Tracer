import type { SearchRecord, SearchResults, SearchTarget } from '../types/search'
import { isApplicationDate } from '../../home/api/applicationAssessment'
import {
  EXPECTED_CARD_EDIT_WORKSPACE_HEADER, PostingCardEditWorkspaceError, readPostingCardEditWorkspace, requirePostingCardEditWorkspace,
} from '../../postings/cardEditWorkspace'

const API_BASE_URL = 'http://127.0.0.1:8000'
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'
const isId = (value: unknown): value is string => isText(value) && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const homeTypes = ['task', 'event', 'application']
function isTarget(value: unknown): boolean {
  return isRecord(value) && ['card', ...homeTypes].includes(String(value.kind)) && isId(value.id)
}
function isResults(value: unknown): boolean {
  return isRecord(value) && typeof value.has_more === 'boolean' && Array.isArray(value.results) && value.results.length <= 50 && value.results.every(result =>
    isRecord(result) && ['job', 'company', 'note', ...homeTypes].includes(String(result.type))
    && isText(result.source) && isText(result.title) && isText(result.snippet)
    && typeof result.card_missing === 'boolean' && isTarget(result.target)
    && isRecord(result.target) && result.target.kind === (homeTypes.includes(String(result.type)) ? result.type : 'card'))
}
function isHomeRecord(value: unknown): boolean {
  return isRecord(value) && homeTypes.includes(String(value.type)) && isId(value.id)
    && isText(value.title) && isText(value.source) && typeof value.card_missing === 'boolean'
    && (value.card_key === null || isId(value.card_key)) && Array.isArray(value.fields)
    && value.fields.every(field => isRecord(field) && isText(field.label) && isText(field.value))
    && (value.interview === undefined || (value.type === 'event' && isId(value.card_key)
      && isRecord(value.interview) && isId(value.interview.application_id) && typeof value.interview.has_saved_reflection === 'boolean'
      && (value.interview.applied_on === undefined || isApplicationDate(value.interview.applied_on))
      && (value.interview.has_saved_preparation === undefined || value.interview.has_saved_preparation === true)))
}
async function read<T>(response: Response, validate: (value: unknown) => boolean): Promise<T> {
  if (!response.ok) {
    if (response.status === 404) throw new Error('This record is no longer available. Search again to refresh the results.')
    throw new Error('Local search is unavailable. Please try again.')
  }
  const value: unknown = await response.json()
  if (!validate(value)) throw new Error('Search returned unreadable data. Please try again.')
  return value as T
}
export type SearchResultsRead = SearchResults & { workspaceFile: string | null }

export async function getSearchResults(query: string, signal: AbortSignal, expectedWorkspaceFile?: string): Promise<SearchResultsRead> {
  const params = new URLSearchParams({ q: query, limit: '20' })
  const response = await fetch(`${API_BASE_URL}/search?${params}`, {
    signal, cache: 'no-store', redirect: 'error',
    ...(expectedWorkspaceFile && { headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: expectedWorkspaceFile } }),
  })
  if (expectedWorkspaceFile) await requirePostingCardEditWorkspace(response, expectedWorkspaceFile, signal)
  const workspaceFile = readPostingCardEditWorkspace(response)
  if (workspaceFile === undefined) throw new PostingCardEditWorkspaceError('workspace-unverified')
  const results = await read<SearchResults>(response, isResults)
  return { ...results, workspaceFile }
}

export type SearchRecordRead = { record: SearchRecord; workspaceFile: string | null }

export async function getSearchRecord(
  target: SearchTarget, signal: AbortSignal, expectedCard?: string, expectedWorkspaceFile?: string,
): Promise<SearchRecordRead> {
  const response = await fetch(`${API_BASE_URL}/search/records/${encodeURIComponent(target.kind)}/${encodeURIComponent(target.id)}`, {
    signal, cache: 'no-store', redirect: 'error',
    ...(expectedWorkspaceFile && { headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: expectedWorkspaceFile } }),
  })
  if (expectedWorkspaceFile) await requirePostingCardEditWorkspace(response, expectedWorkspaceFile, signal)
  const workspaceFile = readPostingCardEditWorkspace(response)
  if (workspaceFile === undefined) throw new PostingCardEditWorkspaceError('workspace-unverified')
  const record = await read<SearchRecord>(response,
    value => isHomeRecord(value) && isRecord(value) && value.id === target.id && value.type === target.kind
      && (expectedCard === undefined || value.card_key === expectedCard))
  return { record, workspaceFile }
}
