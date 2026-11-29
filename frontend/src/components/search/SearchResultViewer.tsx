import { useCallback, useEffect, useRef, useState } from 'react'
import type { MouseEvent, ReactNode, RefObject } from 'react'
import { getSavedInterviewReflection } from '../../home/api/interviews'
import { getSearchCard, getSearchRecord } from '../../search/api/search'
import type { SearchRecord, SearchTarget } from '../../search/types/search'
import type { PostingCard } from '../../postings/types/postingCard'
import { PostingCardDetails } from '../posting-card/details/PostingCardDetails'
import { useInformationHeight } from '../motion/useInformationHeight'
import { useModalSurface } from '../motion/useModalSurface'
import { useHomeRecordRead } from '../home/useHomeRecordRead'

type RecordDialogProps = {
  children: (dismiss: (finish: () => void) => void) => ReactNode
  initialFocusRef?: RefObject<HTMLElement | null>
  closeLabel: string
  closeActionRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
  onCloseStart: () => void
}

function RecordDialog({ children, initialFocusRef, closeLabel, closeActionRef, onClose, onCloseStart }: RecordDialogProps) {
  const { dialog, close } = useModalSurface(initialFocusRef)
  const { frameRef, contentRef } = useInformationHeight()
  function handleClose(finish = onClose) {
    close(finish, onCloseStart)
  }

  return <dialog ref={dialog} className="search-record app-modal" aria-label="Search record" onCancel={event => {
    event.preventDefault()
    handleClose()
  }}>
    <div className="search-record__header"><span>Saved local record</span><button ref={closeActionRef} type="button" onClick={() => handleClose()}>{closeLabel}</button></div>
    <div className="information-height" ref={frameRef}><div ref={contentRef}>{children(handleClose)}</div></div>
  </dialog>
}

export function SearchResultViewer({ target, expectedCard, closeLabel = 'Close record', onClose, onGoHome, onMatchCardMissing }: {
  target: SearchTarget
  expectedCard?: string
  closeLabel?: string
  onClose: () => void
  onGoHome: () => void
  onMatchCardMissing?: (cardKey: string) => void
}) {
  const [card, setCard] = useState<PostingCard | null>(null)
  const [record, setRecord] = useState<SearchRecord | null>(null)
  const [linkedTarget, setLinkedTarget] = useState<SearchTarget | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [isClosing, setIsClosing] = useState(false)
  const [returningTo, setReturningTo] = useState<'card' | 'application' | null>(null)
  const linkedJobButton = useRef<HTMLButtonElement>(null)
  const originalApplicationButton = useRef<HTMLButtonElement>(null)
  const recordHeading = useRef<HTMLHeadingElement>(null)
  const closeAction = useRef<HTMLButtonElement>(null)
  const { kind, id } = target
  const recordCardKey = record?.card_key
  const reflectionError = 'Could not read the saved reflection. Try again.'
  const reflection = useHomeRecordRead(signal => {
    if (!record?.interview) throw new Error(reflectionError)
    return getSavedInterviewReflection(record.interview.application_id, record.id, signal)
  }, reflectionError)
  useEffect(() => {
    if (isClosing || card || record) return
    const controller = new AbortController()
    async function load() {
      try {
        if (kind === 'card') {
          const result = await getSearchCard(id, controller.signal)
          if (!controller.signal.aborted) setCard(result)
        } else {
          const result = await getSearchRecord({ kind, id }, controller.signal, expectedCard)
          if (controller.signal.aborted) return
          setRecord(result)
          if (result.type === 'application' && expectedCard && result.card_key === expectedCard && result.card_missing) {
            onMatchCardMissing?.(expectedCard)
          }
        }
      } catch (caught) {
        if (controller.signal.aborted) return
        const missing = caught instanceof Error && caught.message.startsWith('This record')
        if (expectedCard) setError(missing
          ? 'The original application is no longer available. Try again or return to the interview.'
          : 'The original application could not be verified. Try again or return to the interview.')
        else setError(missing
          ? caught.message : 'This local record could not be opened. Please try again.')
      }
    }
    void load()
    return () => controller.abort()
  }, [kind, id, expectedCard, attempt, isClosing, card, record, onMatchCardMissing])

  const handleLinkedCardMissing = useCallback((cardKey: string) => {
    if (recordCardKey !== cardKey) return
    setRecord(current => {
      if (!current || current.card_key !== cardKey || current.card_missing) return current
      return {
        ...current,
        card_missing: true,
        title: current.type === 'application' ? 'Deleted job' : current.title,
        // Search adds these display fields from the live Card.
        fields: current.fields.filter(field => field.label !== 'Job' && field.label !== 'Company'),
      }
    })
    onMatchCardMissing?.(cardKey)
  }, [onMatchCardMissing, recordCardKey])

  function handleRetry(event: MouseEvent<HTMLButtonElement>) {
    if (document.activeElement === event.currentTarget) closeAction.current?.focus({ preventScroll: true })
    setError(null)
    setAttempt(value => value + 1)
  }

  if (linkedTarget) {
    const originalApplication = linkedTarget.kind === 'application'
    return <SearchResultViewer key={`${linkedTarget.kind}:${linkedTarget.id}`} target={linkedTarget}
      expectedCard={originalApplication ? record?.card_key ?? undefined : undefined}
      closeLabel={originalApplication ? 'Back to interview' : undefined} onClose={() => {
        setReturningTo(originalApplication ? 'application' : 'card')
        setLinkedTarget(null)
      }} onGoHome={onGoHome} onMatchCardMissing={handleLinkedCardMissing} />
  }
  if (card && !isClosing) return <PostingCardDetails card={card} isReadOnly showSavedMatch onMatchCardMissing={onMatchCardMissing}
    onClose={onClose} onUpdate={async () => { throw new Error('Edit this job in Card library.') }} />
  const linkedJobReturnTarget = record?.card_missing ? recordHeading : linkedJobButton
  return <RecordDialog
    initialFocusRef={returningTo === 'card' ? linkedJobReturnTarget : returningTo === 'application' ? originalApplicationButton : undefined}
    closeLabel={closeLabel}
    closeActionRef={closeAction}
    onClose={onClose}
    onCloseStart={() => setIsClosing(true)}
  >
    {dismiss => {
      if (error) return <div><p role="alert">{error}</p><button type="button" onClick={handleRetry}>Retry opening record</button></div>
      if (!record) return <p role="status">Loading saved record…</p>
      const { interview, card_key: cardKey } = record
      function openLinkedRecord(next: SearchTarget) {
        dismiss(() => {
          setLinkedTarget(next)
          setIsClosing(false)
        })
      }
      const applicationButton = interview && <button ref={originalApplicationButton} type="button" aria-haspopup="dialog"
        onClick={() => openLinkedRecord({ kind: 'application', id: interview.application_id })}>Open original application</button>
      return <>
        <p className="global-search__meta">{record.type} · {record.source}</p>
        <h2 ref={recordHeading} tabIndex={-1}>{record.title}</h2>
        <dl className={returningTo ? undefined : 'information-reveal'}>{record.fields.map(field => <div key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>
        {record.card_missing && <p>Linked job deleted. This saved record is retained; it does not recreate the job.</p>}
        {interview?.has_saved_reflection && <div className="search-record__reflection">
          <button ref={reflection.opener} type="button" aria-expanded={reflection.open}
            aria-controls={reflection.open ? reflection.panelId : undefined}
            onClick={() => reflection.open ? reflection.close() : void reflection.load()}>
            {reflection.open ? 'Close saved reflection' : 'View saved reflection'}
          </button>
          {reflection.open && <section id={reflection.panelId} aria-labelledby={`${reflection.panelId}-title`} onKeyDown={event => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.stopPropagation()
            reflection.close()
          }}>
            <h3 id={`${reflection.panelId}-title`} ref={reflection.heading} tabIndex={-1}>Saved interview reflection</h3>
            {reflection.state.kind === 'loading' && <p role="status">Reading saved reflection…</p>}
            {reflection.state.kind === 'error' && <>
              <p role="alert">{reflection.state.message}</p>
              <button type="button" onClick={() => void reflection.load()}>Retry reflection</button>
            </>}
            {reflection.state.kind === 'ready' && <p className="search-record__reflection-text">{reflection.state.value.text}</p>}
            {applicationButton}
          </section>}
        </div>}
        <div className="search-record__actions">
          {!reflection.open && applicationButton}
          {cardKey && !record.card_missing && <button ref={linkedJobButton} type="button"
            onClick={() => openLinkedRecord({ kind: 'card', id: cardKey })}>Open linked job</button>}
          <button type="button" onClick={() => dismiss(onGoHome)}>Go to Home</button>
        </div>
      </>
    }}
  </RecordDialog>
}
