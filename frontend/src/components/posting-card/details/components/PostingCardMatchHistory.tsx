import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { getPostingMatchHistory, MissingPostingMatchCardError } from '../../../../profile/api/profileMatch'
import type { MatchRecord } from '../../../../profile/types/profileMatch'
import { PostingCardEditWorkspaceError } from '../../../../postings/cardEditWorkspace'
import { PostingCardMatchEvidence } from './PostingCardMatchEvidence'

type HistoryState =
  | { status: 'loading' | 'missing' }
  | { status: 'error'; workspace: boolean }
  | { status: 'loaded'; records: MatchRecord[]; cardMissing: boolean }

const savedAt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function PostingCardMatchHistory({ cardKey, workspaceFile, onCardMissing, onClose }: {
  cardKey: string; workspaceFile?: string; onCardMissing?: (cardKey: string) => void; onClose: () => void
}) {
  const [history, setHistory] = useState<HistoryState>({ status: 'loading' })
  const [readAttempt, setReadAttempt] = useState(0)
  const [openRecordId, setOpenRecordId] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const reportMissing = useEffectEvent(() => onCardMissing?.(cardKey))

  useEffect(() => { heading.current?.focus() }, [])

  useEffect(() => {
    const controller = new AbortController()

    async function loadHistory() {
      // Skip the first Strict Mode setup before sending a request.
      await Promise.resolve()
      if (controller.signal.aborted) return
      try {
        const result = await getPostingMatchHistory(cardKey, controller.signal, { workspaceFile })
        if (controller.signal.aborted || !heading.current?.isConnected) return
        setHistory({ status: 'loaded', ...result })
        if (result.cardMissing) reportMissing()
      } catch (caught) {
        if (controller.signal.aborted || !heading.current?.isConnected) return
        if (caught instanceof MissingPostingMatchCardError) {
          setHistory({ status: 'missing' })
          reportMissing()
        } else {
          setHistory({ status: 'error', workspace: caught instanceof PostingCardEditWorkspaceError })
        }
      }
    }

    void loadHistory()
    return () => controller.abort()
  }, [cardKey, readAttempt, workspaceFile])

  function handleRetry() {
    if (history.status !== 'error') return
    heading.current?.focus()
    setHistory({ status: 'loading' })
    setReadAttempt(attempt => attempt + 1)
  }

  return <section className="posting-match__panel" aria-labelledby="posting-match-history-title" aria-busy={history.status === 'loading'}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }}>
    <div className="posting-match__heading">
      <h3 id="posting-match-history-title" ref={heading} tabIndex={-1}>Match history</h3>
      <button type="button" onClick={onClose}>Close match history</button>
    </div>
    {history.status === 'loading' && <p role="status">Loading match history…</p>}
    {history.status === 'error' && <>
      <p className="posting-match__error" role="alert">{history.workspace
        ? 'Could not verify the original workspace. Reopen it and retry match history.'
        : 'Could not load match history.'}</p>
      <button type="button" onClick={handleRetry}>Retry match history</button>
    </>}
    {history.status === 'missing' && <p className="posting-match__stale" role="status">This job is no longer available.</p>}
    {history.status === 'loaded' && <>
      {history.cardMissing && <p className="posting-match__stale" role="status">This job was deleted. Saved versions are still available.</p>}
      {history.records.length === 0 ? <p>No saved match history for this job.</p> : <>
        <p>Each version shows its last saved judgments and evidence.</p>
        <ul className="posting-match__history-list">
          {history.records.map(match => {
            const isOpen = openRecordId === match.match_id
            return <li key={match.match_id} className="posting-match__history-version">
              <div className="posting-match__heading">
                <button type="button" aria-expanded={isOpen} onClick={() => setOpenRecordId(isOpen ? null : match.match_id)}>
                  Review {match.version}
                </button>
                <p>Saved revision {match.revision} · <time dateTime={match.updated_at}>{savedAt.format(new Date(match.updated_at))}</time></p>
              </div>
              {isOpen && <>
                <p>Posting snapshot: {match.inputs.posting_revision}<br />Profile {match.inputs.profile_revision} · Goal {match.inputs.goal_revision} · Rules {match.inputs.rule_revision}</p>
                <PostingCardMatchEvidence match={match} />
              </>}
            </li>
          })}
        </ul>
      </>}
    </>}
  </section>
}
