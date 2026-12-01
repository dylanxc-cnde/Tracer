import { useEffect, useRef, useState } from 'react'
import { adjustEvent, getEventAdjustmentReceipt, getScheduleEvent, HomeApiError, HomeEventRevisionConflictError } from '../../home/api/home'
import type { AdjustEventRequest, ScheduleEvent } from '../../home/types/home'
import { PostingCardEditWorkspaceError } from '../../postings/cardEditWorkspace'
import type { HomeRecordsRefresh } from './useRecordWrite'

type Attempt = { base: ScheduleEvent; body: AdjustEventRequest }
type Recovery =
  | { kind: 'read'; attempt: Attempt; conflict: boolean }
  | { kind: 'retry'; attempt: Attempt }
  | { kind: 'rebase'; attempt: Attempt; current: ScheduleEvent }
  | { kind: 'saved'; current: ScheduleEvent }
type Feedback = { kind: 'error' | 'status'; text: string }

const fields = ['title', 'kind', 'starts_at', 'ends_at', 'cancelled', 'card_key'] as const

function equalField(field: typeof fields[number], left: ScheduleEvent[typeof field], right: AdjustEventRequest[typeof field]) {
  if ((field === 'starts_at' || field === 'ends_at') && typeof left === 'string' && typeof right === 'string') {
    return Date.parse(left) === Date.parse(right)
  }
  return left === right
}

function matchesDraft(event: ScheduleEvent, { base, body }: Attempt) {
  return (event.application_id ?? null) === (base.application_id ?? null) &&
    (!base.application_id || event.card_key === base.card_key) &&
    fields.every(key => !Object.hasOwn(body, key) || equalField(key, event[key], body[key]))
}

function sameEventFields(left: ScheduleEvent, right: ScheduleEvent) {
  return fields.every(key => equalField(key, left[key], right[key]))
}

function confirmsAdjustment(event: ScheduleEvent, attempt: Attempt) {
  const expected = attempt.body.expected_revision
  return matchesDraft(event, attempt) && (expected === undefined ||
    (event.revision !== undefined && event.revision >= expected && event.revision <= expected + 1))
}

export function useEventAdjustment(event: ScheduleEvent | null, refresh: HomeRecordsRefresh,
  close: (saved?: boolean, laterChange?: boolean) => void, workspaceFile?: string) {
  const [base, setBase] = useState(event)
  const [pending, setPending] = useState(false)
  const [recovery, setRecovery] = useState<Recovery | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const operation = useRef<{ controller?: AbortController } | null>(null)

  useEffect(() => () => {
    operation.current?.controller?.abort()
    operation.current = null
  }, [])

  function refreshOverview() {
    void refresh.start().result.catch(() => {})
  }

  function finish() {
    close(true)
    refreshOverview()
  }

  async function save(changes: AdjustEventRequest) {
    if (!base || operation.current || (recovery && recovery.kind !== 'retry')) return
    if (!recovery && !fields.some(field => Object.hasOwn(changes, field))) return
    if (!recovery && workspaceFile && base.revision === undefined) {
      setRecovery({ kind: 'read', attempt: { base, body: changes }, conflict: true })
      setFeedback({ kind: 'error', text: 'Read the saved event before saving this draft.' })
      return
    }
    const attempt = recovery?.kind === 'retry' ? recovery.attempt : {
      base,
      body: base.revision === undefined ? changes : {
        ...changes, expected_revision: base.revision, adjustment_id: crypto.randomUUID(),
      },
    }
    const request = {}
    operation.current = request
    setPending(true)
    setFeedback(null)
    try {
      const receipt = await adjustEvent(base.event_id, attempt.body, workspaceFile)
      if (operation.current !== request) return
      if (!confirmsAdjustment(receipt, attempt)) {
        throw new HomeApiError('The response did not confirm this change. Read the saved event before trying again.', true)
      }
      // Refresh current data instead of applying a receipt that might have been replayed.
      finish()
    } catch (caught) {
      if (operation.current !== request) return
      const conflict = caught instanceof HomeEventRevisionConflictError
      if (conflict || !(caught instanceof HomeApiError) || caught.uncertain) {
        setRecovery({ kind: 'read', attempt, conflict })
      } else {
        setRecovery(null)
      }
      setFeedback({ kind: 'error', text: caught instanceof HomeApiError ? caught.message : 'Read the saved event before trying again.' })
    } finally {
      if (operation.current === request) {
        operation.current = null
        setPending(false)
      }
    }
  }

  async function check() {
    if (!recovery || (recovery.kind !== 'read' && recovery.kind !== 'retry') || operation.current) return
    const { attempt } = recovery
    const conflict = recovery.kind === 'read' && recovery.conflict
    const request = { controller: new AbortController() }
    operation.current = request
    setRecovery({ kind: 'read', attempt, conflict })
    setPending(true)
    setFeedback(null)
    try {
      const { base, body } = attempt
      const receipt = !conflict && body.adjustment_id
        ? await getEventAdjustmentReceipt(base.event_id, body.adjustment_id, request.controller.signal, workspaceFile) : null
      const current = await getScheduleEvent(base.event_id, request.controller.signal, workspaceFile)
      if (operation.current !== request) return
      if ((current.application_id ?? null) !== (base.application_id ?? null) ||
        (base.application_id && current.card_key !== base.card_key) ||
        (workspaceFile && current.revision === undefined) ||
        (base.revision !== undefined && (current.revision === undefined || current.revision < base.revision)) ||
        (receipt && (!confirmsAdjustment(receipt, attempt) || receipt.revision === undefined || current.revision === undefined ||
          current.revision < receipt.revision || (current.revision === receipt.revision && !sameEventFields(current, receipt))))) {
        throw new Error('The returned event evidence does not match this adjustment.')
      }
      if (receipt || (!conflict && !body.adjustment_id && matchesDraft(current, attempt))) {
        if (receipt && current.revision !== receipt.revision) {
          setRecovery({ kind: 'saved', current })
          setFeedback({ kind: 'status', text: 'Your change was saved. The event has a later saved version.' })
          refreshOverview()
        } else {
          finish()
        }
      } else if (!conflict && body.adjustment_id && current.revision === base.revision && sameEventFields(current, base)) {
        setRecovery({ kind: 'retry', attempt })
        setFeedback({ kind: 'status', text: 'Your change is unconfirmed and the saved event has not changed. You can retry the same request.' })
      } else {
        setRecovery({ kind: 'rebase', attempt, current })
        setFeedback({ kind: 'status', text: 'Review the saved event before applying your retained changes.' })
      }
    } catch (error) {
      if (operation.current !== request) return
      const reason = error instanceof PostingCardEditWorkspaceError && error.issue === 'workspace-changed'
        ? 'The local workspace changed. Reopen the original workspace and try again.'
        : workspaceFile && error instanceof HomeApiError ? error.message : 'Could not verify the saved event.'
      setFeedback({ kind: 'error', text: `${reason} Your draft is still here.` })
    } finally {
      if (operation.current === request) {
        operation.current = null
        setPending(false)
      }
    }
  }

  function useSavedBase() {
    if (recovery?.kind !== 'rebase' || operation.current) return null
    const { current, attempt } = recovery
    setBase(current)
    setRecovery(null)
    setFeedback({ kind: 'status', text: 'Saved event is the new base. Review your draft before saving.' })
    return { current, changes: attempt.body }
  }

  return { base, pending, recovery, feedback, save, check, useSavedBase }
}
