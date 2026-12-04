import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, ReactNode, RefObject } from 'react'
import { getSavedInterviewPreparation, getSavedInterviewReflection } from '../../home/api/interviews'
import type { InterviewNote, InterviewNoteKind } from '../../home/api/interviews'
import type { MarketCardOrigin } from '../../market/observationCardOrigin'
import { getSearchRecord } from '../../search/api/search'
import type { SearchRecordRead } from '../../search/api/search'
import type { SearchRecord, SearchTarget } from '../../search/types/search'
import { getPostingCard, MissingPostingCardError, PostingCardEditWorkspaceError } from '../../postings/api/postings'
import { rememberMissingPostingCard } from '../../postings/currentPostingCards'
import type { PostingCard } from '../../postings/types/postingCard'
import { formatDate } from '../../presentation'
import { PostingCardDetails } from '../posting-card/details/PostingCardDetails'
import { useInformationHeight } from '../motion/useInformationHeight'
import { useModalSurface } from '../motion/useModalSurface'
import { useHomeRecordRead } from '../home/useHomeRecordRead'
import { useSearchRecordCopy } from './searchRecordCopy'

type NoteReturnAction = { kind: InterviewNoteKind; close: () => void }

function closeNoteOnEscape(event: KeyboardEvent<HTMLElement>, close: () => void) {
  if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  close()
}

type RecordDialogProps = {
  children: (dismiss: (finish: () => void) => void) => ReactNode
  initialFocusRef?: RefObject<HTMLElement | null>
  contentState: 'loading' | 'error' | 'ready'
  homeRead: 'loading' | 'error' | null
  dialogLabel: string
  closeLabel: string
  closeActionRef: RefObject<HTMLButtonElement | null>
  noteReturns: NoteReturnAction[]
  onClose: () => void
  onCloseStart: () => void
}

function RecordDialog({ children, initialFocusRef, contentState, homeRead, dialogLabel, closeLabel, closeActionRef,
  noteReturns, onClose, onCloseStart }: RecordDialogProps) {
  const { copy } = useSearchRecordCopy()
  const { dialog, close } = useModalSurface(initialFocusRef)
  // Individual note panels animate in flow. The dialog follows those frames.
  const { frameRef, contentRef, animateHeight } = useInformationHeight(false)
  useLayoutEffect(animateHeight, [animateHeight, contentState, homeRead])
  useLayoutEffect(() => {
    const target = initialFocusRef?.current
    if (target && document.activeElement === target) target.scrollIntoView({ block: 'nearest' })
  }, [initialFocusRef])

  function handleClose(finish = onClose) {
    close(finish, onCloseStart)
  }

  return <dialog ref={dialog} className="search-record app-modal" aria-label={dialogLabel} onCancel={event => {
    event.preventDefault()
    event.stopPropagation()
    handleClose()
  }}>
    <div className="search-record__header">
      {noteReturns.length ? <div className="search-record__note-returns">
        {noteReturns.map(({ kind, close: closeNote }) => <button key={kind} type="button"
          aria-label={`Back from ${kind} to interview`} onClick={closeNote} onKeyDown={event => closeNoteOnEscape(event, closeNote)}>
          Back from {kind}
        </button>)}
      </div> : <span>{copy('savedRecord')}</span>}
      <button ref={closeActionRef} type="button" onClick={() => handleClose()}>{closeLabel}</button>
    </div>
    <div className="information-height" ref={frameRef}><div ref={contentRef}>{children(handleClose)}</div></div>
  </dialog>
}

function SavedInterviewNote({ kind, note, children }: {
  kind: InterviewNoteKind
  note: ReturnType<typeof useHomeRecordRead<InterviewNote>>
  children?: ReactNode
}) {
  const { frameRef, contentRef, animateHeight } = useInformationHeight(false)
  useLayoutEffect(animateHeight, [animateHeight, note.state])
  useLayoutEffect(() => {
    const opener = note.opener.current
    if (!note.open && opener && document.activeElement === opener) opener.scrollIntoView({ block: 'nearest' })
  }, [note.open, note.opener])
  return <div className="search-record__interview-note">
    <button ref={note.opener} type="button" aria-expanded={note.open}
      aria-controls={note.open ? note.panelId : undefined}
      onClick={() => note.open ? note.close() : void note.load()}>
      {note.open ? `Close saved ${kind}` : `View saved ${kind}`}
    </button>
    <div className="information-height" ref={frameRef}><div ref={contentRef}>
      {note.open && <section className="information-reveal" id={note.panelId} aria-labelledby={`${note.panelId}-title`}
        onKeyDown={event => closeNoteOnEscape(event, note.close)}>
        <h3 id={`${note.panelId}-title`} ref={note.heading} tabIndex={-1}>Saved interview {kind}</h3>
        {note.state.kind === 'loading' && <p role="status">Reading saved {kind}…</p>}
        {note.state.kind === 'error' && <>
          <p role="alert">{note.state.message}</p>
          <button type="button" onClick={() => void note.load()}>Retry {kind}</button>
        </>}
        {note.state.kind === 'ready' && <p className={`search-record__${kind}-text`}>{note.state.value.text}</p>}
        {children}
      </section>}
    </div></div>
  </div>
}

function TaskRecordField({ label, value }: SearchRecord['fields'][number]) {
  const { language, t, copy } = useSearchRecordCopy()
  if (label === 'Due date') return <div><dt>{copy('dueDate')}</dt>
    <dd>{value === 'No due date' ? t('noDue') : <time dateTime={value}>{formatDate(value, language)}</time>}</dd></div>
  if (label === 'Status') return <div><dt>{copy('status')}</dt>
    <dd>{value === 'Completed' ? copy('completed') : value === 'Pending' ? copy('pending') : value}</dd></div>
  return <div><dt>{label}</dt><dd>{value}</dd></div>
}

export function SearchResultViewer({ target, expectedCard, expectedInterviewApplication, expectedWorkspaceFile, closeLabel, onClose, onGoHome,
  onOpenApplicationInHome, onOpenMarketObservation, onMatchCardMissing }: {
  target: SearchTarget
  expectedCard?: string
  expectedInterviewApplication?: string
  expectedWorkspaceFile?: string
  closeLabel?: string
  onClose: () => void
  onGoHome?: () => void
  onOpenApplicationInHome?: (applicationId: string, cardKey: string, workspaceFile: string) => void
  onOpenMarketObservation?: (origin: MarketCardOrigin) => void
  onMatchCardMissing?: (cardKey: string) => void
}) {
  const { t, copy } = useSearchRecordCopy()
  const [card, setCard] = useState<PostingCard | null>(null)
  const [recordRead, setRecordRead] = useState<SearchRecordRead | null>(null)
  const record = recordRead?.record ?? null
  const recordWorkspaceFile = recordRead?.workspaceFile ?? undefined
  const [linkedTarget, setLinkedTarget] = useState<SearchTarget | null>(null)
  const [error, setError] = useState<string | { task: 'taskOriginal' | 'taskMissing' | 'taskReadFailed' } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [isClosing, setIsClosing] = useState(false)
  const [returningTo, setReturningTo] = useState<'card' | 'application' | null>(null)
  const [homeRead, setHomeRead] = useState<RecordDialogProps['homeRead']>(null)
  const homeRequest = useRef<AbortController | null>(null)
  const recordRequest = useRef<AbortController | null>(null)
  const linkedJobButton = useRef<HTMLButtonElement>(null)
  const originalApplicationButton = useRef<HTMLButtonElement>(null)
  const recordHeading = useRef<HTMLHeadingElement>(null)
  const closeAction = useRef<HTMLButtonElement>(null)
  const { kind, id } = target
  const recordCardKey = record?.card_key
  const preparationError = 'Could not read the saved preparation. Try again.'
  const preparation = useHomeRecordRead(signal => {
    if (!record?.interview) throw new Error(preparationError)
    return getSavedInterviewPreparation(record.interview.application_id, record.id, signal, recordWorkspaceFile)
  }, preparationError)
  const reflectionError = 'Could not read the saved reflection. Try again.'
  const reflection = useHomeRecordRead(signal => {
    if (!record?.interview) throw new Error(reflectionError)
    return getSavedInterviewReflection(record.interview.application_id, record.id, signal, recordWorkspaceFile)
  }, reflectionError)
  useEffect(() => () => homeRequest.current?.abort(), [])
  useEffect(() => {
    if (isClosing || card || record) return
    const controller = new AbortController()
    recordRequest.current = controller
    async function load() {
      // Let Strict Mode discard the first setup before it issues a read.
      await Promise.resolve()
      if (controller.signal.aborted) return
      try {
        if (kind === 'card') {
          const result = await getPostingCard(id, controller.signal, expectedWorkspaceFile)
          if (!controller.signal.aborted) setCard(result)
        } else {
          const read = await getSearchRecord({ kind, id }, controller.signal, expectedCard, expectedWorkspaceFile)
          if (controller.signal.aborted) return
          const { record: result } = read
          if (expectedInterviewApplication && result.interview?.application_id !== expectedInterviewApplication) {
            throw new Error('Saved interview application changed')
          }
          setRecordRead(read)
          if (result.type === 'application' && expectedCard && result.card_key === expectedCard && result.card_missing) {
            onMatchCardMissing?.(expectedCard)
          }
        }
      } catch (caught) {
        if (controller.signal.aborted) return
        if (caught instanceof PostingCardEditWorkspaceError) {
          setError(kind === 'task' ? { task: 'taskOriginal' } : 'Could not verify the original workspace. Reopen it and retry opening this record.')
          return
        }
        if (kind === 'card' && caught instanceof MissingPostingCardError) {
          rememberMissingPostingCard(id, expectedWorkspaceFile)
          onMatchCardMissing?.(id)
          setError('This record is no longer available. Search again to refresh the results.')
          return
        }
        const missing = caught instanceof Error && caught.message.startsWith('This record')
        if (kind === 'task') setError({ task: missing ? 'taskMissing' : 'taskReadFailed' })
        else if (expectedInterviewApplication) setError(missing
          ? 'This saved interview is no longer available. Try again or return to Activity.'
          : 'Could not verify this saved interview. Try again or return to Activity.')
        else if (expectedCard) setError(missing
          ? 'The original application is no longer available. Try again or return to the interview.'
          : 'The original application could not be verified. Try again or return to the interview.')
        else setError(missing
          ? caught.message : 'This local record could not be opened. Please try again.')
      }
    }
    void load()
    return () => {
      controller.abort()
      if (recordRequest.current === controller) recordRequest.current = null
    }
  }, [kind, id, expectedCard, expectedInterviewApplication, expectedWorkspaceFile, attempt, isClosing, card, record, onMatchCardMissing])

  const handleLinkedCardMissing = useCallback((cardKey: string) => {
    if (recordCardKey !== cardKey) return
    setRecordRead(current => {
      if (!current || current.record.card_key !== cardKey || current.record.card_missing) return current
      const { record } = current
      return {
        ...current,
        record: {
          ...record,
          card_missing: true,
          title: record.type === 'application' ? 'Deleted job' : record.title,
          // Search adds these display fields from the live Card.
          fields: record.fields.filter(field => field.label !== 'Job' && field.label !== 'Company'),
        },
      }
    })
    onMatchCardMissing?.(cardKey)
  }, [onMatchCardMissing, recordCardKey])

  function handleRetry(event: MouseEvent<HTMLButtonElement>) {
    if (document.activeElement === event.currentTarget) closeAction.current?.focus({ preventScroll: true })
    setError(null)
    setAttempt(value => value + 1)
  }

  async function handleOpenApplicationInHome(application: SearchRecord, dismiss: (finish: () => void) => void) {
    if (!onOpenApplicationInHome || application.type !== 'application' || !application.card_key ||
      !recordWorkspaceFile || homeRequest.current) return
    const controller = new AbortController()
    homeRequest.current = controller
    setHomeRead('loading')
    try {
      const { record: { id: verifiedId, card_key: verifiedCardKey }, workspaceFile } = await getSearchRecord(
        { kind: 'application', id: application.id }, controller.signal, application.card_key, recordWorkspaceFile,
      )
      if (!controller.signal.aborted && verifiedCardKey && workspaceFile) {
        dismiss(() => onOpenApplicationInHome(verifiedId, verifiedCardKey, workspaceFile))
      }
    } catch {
      if (!controller.signal.aborted) setHomeRead('error')
    } finally {
      if (homeRequest.current === controller) homeRequest.current = null
    }
  }

  if (linkedTarget) {
    const originalApplication = linkedTarget.kind === 'application'
    return <SearchResultViewer key={`${linkedTarget.kind}:${linkedTarget.id}`} target={linkedTarget}
      expectedCard={originalApplication ? record?.card_key ?? undefined : undefined}
      expectedWorkspaceFile={recordWorkspaceFile}
      closeLabel={originalApplication ? 'Back to interview' : undefined} onClose={() => {
        setReturningTo(originalApplication ? 'application' : 'card')
        setLinkedTarget(null)
      }} onGoHome={onGoHome} onOpenApplicationInHome={onOpenApplicationInHome} onOpenMarketObservation={onOpenMarketObservation}
      onMatchCardMissing={handleLinkedCardMissing} />
  }
  if (card && !isClosing) return <PostingCardDetails card={card} isReadOnly showSavedMatch onMatchCardMissing={onMatchCardMissing}
    onClose={onClose} onOpenMarketObservation={onOpenMarketObservation}
    onUpdate={async () => { throw new Error('Edit this job in Card library.') }} />
  const linkedJobReturnTarget = record?.card_missing ? recordHeading : linkedJobButton
  const noteReturns: NoteReturnAction[] = []
  if (preparation.open) noteReturns.push({ kind: 'preparation', close: preparation.close })
  if (reflection.open) noteReturns.push({ kind: 'reflection', close: reflection.close })
  return <RecordDialog
    initialFocusRef={returningTo === 'card' ? linkedJobReturnTarget : returningTo === 'application' ? originalApplicationButton : undefined}
    contentState={error ? 'error' : record ? 'ready' : 'loading'}
    homeRead={homeRead}
    dialogLabel={expectedInterviewApplication ? 'Saved interview' : copy('dialog')}
    closeLabel={closeLabel ?? copy('close')}
    closeActionRef={closeAction}
    noteReturns={noteReturns}
    onClose={onClose}
    onCloseStart={() => {
      const pendingHome = homeRequest.current
      if (pendingHome) {
        homeRequest.current = null
        pendingHome.abort()
        setHomeRead(null)
      }
      recordRequest.current?.abort()
      setIsClosing(true)
    }}
  >
    {dismiss => {
      if (error) return <div><p role="alert">{typeof error === 'string' ? error : copy(error.task)}</p>
        <button type="button" onClick={handleRetry}>{copy('retry')}</button></div>
      if (!record) return <p role="status">{copy('loading')}</p>
      const { interview, card_key: cardKey } = record
      function openLinkedRecord(next: SearchTarget) {
        dismiss(() => {
          setLinkedTarget(next)
          setIsClosing(false)
        })
      }
      const applicationButton = interview && recordWorkspaceFile && <button ref={originalApplicationButton} type="button" aria-haspopup="dialog"
        onClick={() => openLinkedRecord({ kind: 'application', id: interview.application_id })}>Open original application</button>
      return <>
        <p className="global-search__meta">{record.type === 'task' ? copy('task') : record.type} · {record.source === 'Home' ? t('home') : record.source}</p>
        <h2 ref={recordHeading} tabIndex={-1}>{record.title}</h2>
        <dl className={returningTo ? undefined : 'information-reveal'}>{record.fields.map(field => record.type === 'task'
          ? <TaskRecordField key={field.label} {...field} /> : <div key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>
        {record.card_missing && <p>Linked job deleted. This saved record is retained; it does not recreate the job.</p>}
        {interview && !recordWorkspaceFile && <p role="status">Reopen the original workspace to view the linked application and saved notes.</p>}
        {recordWorkspaceFile && interview?.has_saved_preparation && <SavedInterviewNote kind="preparation" note={preparation} />}
        {recordWorkspaceFile && interview?.has_saved_reflection && <SavedInterviewNote kind="reflection" note={reflection}>
          {applicationButton}
        </SavedInterviewNote>}
        <div className="search-record__actions">
          {!reflection.open && applicationButton}
          {recordWorkspaceFile && cardKey && !record.card_missing && <button ref={linkedJobButton} type="button"
            onClick={() => openLinkedRecord({ kind: 'card', id: cardKey })}>Open linked job</button>}
          {onOpenApplicationInHome && record.type === 'application' && cardKey && recordWorkspaceFile
            ? <button type="button" aria-disabled={homeRead === 'loading'} onClick={() => void handleOpenApplicationInHome(record, dismiss)}>
              Open application in Home
            </button>
            : onGoHome && <button type="button" onClick={() => dismiss(onGoHome)}>Go to Home</button>}
        </div>
        {homeRead === 'loading' && <p role="status">Checking original application…</p>}
        {homeRead === 'error' && <p role="alert">The original application could not be verified for Home. Try opening it again.</p>}
      </>
    }}
  </RecordDialog>
}
