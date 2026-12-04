import { useEffect, useId, useRef, useState } from 'react'
import { IconSearch, IconX } from '@tabler/icons-react'
import { formatApplicationStatus, isApplicationStatus } from '../../home/applicationStatuses'
import { isApplicationDate } from '../../home/api/applicationAssessment'
import type { MarketCardOrigin } from '../../market/observationCardOrigin'
import { PostingCardEditWorkspaceError } from '../../postings/cardEditWorkspace'
import { formatDate, formatDateTime } from '../../presentation'
import { getSearchResults } from '../../search/api/search'
import type { SearchResultsRead } from '../../search/api/search'
import type { SearchResult } from '../../search/types/search'
import { SearchResultViewer } from './SearchResultViewer'
import { useInformationHeight } from '../motion/useInformationHeight'
import { useSearchRecordCopy } from './searchRecordCopy'
import './GlobalSearch.css'

function resultKey(result: SearchResult) {
  return `${result.type}:${result.target.id}`
}

function resultSnippet(result: SearchResult, { language, t, copy }: ReturnType<typeof useSearchRecordCopy>) {
  if (result.source !== 'Home') return result.snippet
  // Home search composes these snippets from dates and statuses.
  const parts = result.snippet.split(' · ')
  const [first, second, third] = parts
  if (result.type === 'task' && parts.length === 2 && (second === 'Pending' || second === 'Completed')) {
    const day = first === 'No due date' ? t('noDue') : isApplicationDate(first) ? formatDate(first, language) : first
    return `${day} · ${copy(second === 'Pending' ? 'pending' : 'completed')}`
  }
  if (result.type === 'event' && (parts.length === 2 || (parts.length === 3 && third === 'Cancelled')) &&
    (first === 'interview' || first === 'deadline' || first === 'other')) {
    const when = formatDateTime(second, language)
    if (when) return [copy(first), when, third && copy('cancelled')].filter(Boolean).join(' · ')
  }
  if (result.type === 'application' && parts.length === 2 && first.startsWith('Applied ') && isApplicationStatus(second)) {
    const date = first.slice('Applied '.length)
    if (isApplicationDate(date)) return `${copy('appliedOn', formatDate(date, language))} · ${formatApplicationStatus(second, language)}`
  }
  return result.snippet
}

export function GlobalSearch({ onGoHome, onOpenApplicationInHome, onOpenMarketObservation, initialWorkspaceFile }: {
  onGoHome: () => void
  onOpenApplicationInHome: (applicationId: string, cardKey: string, workspaceFile: string) => void
  onOpenMarketObservation: (origin: MarketCardOrigin) => void
  initialWorkspaceFile?: string
}) {
  const searchCopy = useSearchRecordCopy()
  const { language, t, copy } = searchCopy
  const [query, setQuery] = useState('')
  const [isOpen, setIsOpen] = useState(false)
  const [data, setData] = useState<SearchResultsRead | null>(null)
  const [error, setError] = useState<'searchOriginal' | 'searchFailed' | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [attempt, setAttempt] = useState(0)
  const [selection, setSelection] = useState<{ result: SearchResult; workspaceFile?: string } | null>(null)
  const [arrivingResults, setArrivingResults] = useState<ReadonlyMap<string, number>>(new Map())
  const lastResults = useRef(new Map<string, string>())
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const generation = useRef(0)
  const searchWorkspace = useRef<string | undefined>(undefined)
  const restoringFocus = useRef(false)
  const returnFocus = useRef(false)
  const listId = useId()
  const helpId = useId()
  const { frameRef, contentRef } = useInformationHeight()

  function open() {
    if (restoringFocus.current || isOpen || selection) return
    searchWorkspace.current = initialWorkspaceFile
    setIsOpen(true)
    setIsLoading(Boolean(query.trim()))
    setData(null)
    setError(null)
    setActiveIndex(-1)
  }
  function focusInputWithoutOpening() {
    restoringFocus.current = true
    input.current?.focus({ preventScroll: true })
    restoringFocus.current = false
  }
  function dismiss(restoreFocus = false) {
    generation.current += 1
    setIsOpen(false)
    if (restoreFocus) focusInputWithoutOpening()
  }
  function changeQuery(value: string) {
    generation.current += 1
    if (!isOpen) searchWorkspace.current = initialWorkspaceFile
    setQuery(value)
    setIsOpen(true)
    setIsLoading(Boolean(value.trim()))
    setData(null)
    setError(null)
    setActiveIndex(-1)
  }
  function handleClearSearch() {
    changeQuery('')
    focusInputWithoutOpening()
  }
  function handleRetrySearch() {
    focusInputWithoutOpening()
    setError(null)
    setIsLoading(true)
    setAttempt(value => value + 1)
  }
  function select(result: SearchResult) {
    const workspaceFile = data?.workspaceFile ?? undefined
    if (!workspaceFile && (result.target.kind === 'event' || result.target.kind === 'application')) {
      setError('searchOriginal')
      return
    }
    dismiss()
    setSelection({ result, workspaceFile })
  }
  function closeViewer() {
    // Native dialog teardown may restore focus before our effect runs.
    restoringFocus.current = true
    returnFocus.current = true
    setSelection(null)
  }

  function closeViewerForNavigation() {
    restoringFocus.current = true
    returnFocus.current = false
    if (document.activeElement instanceof HTMLElement && root.current?.contains(document.activeElement)) {
      document.activeElement.blur()
    }
    setSelection(null)
  }

  function handleOpenApplicationInHome(applicationId: string, cardKey: string, workspaceFile: string) {
    closeViewerForNavigation()
    onOpenApplicationInHome(applicationId, cardKey, workspaceFile)
  }

  function handleOpenMarketObservation(origin: MarketCardOrigin) {
    closeViewerForNavigation()
    onOpenMarketObservation(origin)
  }

  useEffect(() => {
    if (selection) return
    if (!returnFocus.current) {
      restoringFocus.current = false
      return
    }
    returnFocus.current = false
    // Restore focus without reopening the panel or issuing another search.
    focusInputWithoutOpening()
  }, [selection])

  useEffect(() => {
    if (!isOpen || !query.trim()) return
    const current = ++generation.current
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void getSearchResults(query.trim(), controller.signal, searchWorkspace.current).then(result => {
        if (controller.signal.aborted || current !== generation.current) return
        if (result.workspaceFile) searchWorkspace.current = result.workspaceFile
        const nextResults = new Map<string, string>()
        const arrivals = new Map<string, number>()
        for (const row of result.results) {
          const key = resultKey(row)
          const signature = JSON.stringify([row.title, row.source, row.snippet, row.card_missing])
          nextResults.set(key, signature)
          if (lastResults.current.get(key) !== signature) arrivals.set(key, Math.min(arrivals.size, 4))
        }
        lastResults.current = nextResults
        setArrivingResults(arrivals)
        setData(result)
        setActiveIndex(result.results.length ? 0 : -1)
        setIsLoading(false)
      }).catch((caught: unknown) => {
        if (controller.signal.aborted || current !== generation.current) return
        setError(caught instanceof PostingCardEditWorkspaceError ? 'searchOriginal' : 'searchFailed')
        setIsLoading(false)
      })
    }, 250)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [query, isOpen, attempt])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      // Never steal focus from an existing modal or another browser shortcut.
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
        event.preventDefault()
        input.current?.focus()
        input.current?.click()
      }
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        generation.current += 1
        setIsOpen(false)
      }
    }
    window.addEventListener('keydown', shortcut)
    document.addEventListener('pointerdown', outside)
    return () => { window.removeEventListener('keydown', shortcut); document.removeEventListener('pointerdown', outside) }
  }, [])

  useEffect(() => {
    if (isOpen && activeIndex >= 0) document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, isOpen, listId])

  const results = data?.results ?? []
  const resultCount = new Intl.NumberFormat(language).format(results.length)
  return <>
    <div className="global-search" ref={root} onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault()
        dismiss(true)
      }
    }} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) dismiss()
    }}>
      <div className="global-search__field">
        <IconSearch aria-hidden="true" />
        <input ref={input} type="text" role="combobox" aria-label={t('search')} placeholder={`${t('search')}…`}
          autoComplete="off" maxLength={200} value={query} aria-expanded={isOpen} aria-controls={isOpen ? listId : undefined}
          aria-autocomplete="list" aria-activedescendant={isOpen && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
          aria-describedby={isOpen ? helpId : undefined} onFocus={open} onClick={open}
          onChange={event => changeQuery(event.target.value)} onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              if (!isOpen) { open(); return }
              if (results.length) setActiveIndex(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
            }
            if (event.key === 'Enter' && isOpen && activeIndex >= 0 && results[activeIndex]) { event.preventDefault(); select(results[activeIndex]) }
          }} />
        {query ? <button type="button" className="global-search__clear" aria-label={copy('clearSearch')} onClick={handleClearSearch}><IconX aria-hidden="true" /></button>
          : <kbd className="app-shell__search-shortcut" aria-hidden="true">Ctrl K</kbd>}
      </div>
      <section className="global-search__panel" aria-label={copy('panel')} inert={!isOpen}>
        <div className="information-height" ref={frameRef}>
          <div ref={contentRef}>
            <p id={helpId} className="global-search__help">{copy('searchHelp')}</p>
            {!query.trim() && <p>{copy('searchPrompt')}</p>}
            {isLoading && <p role="status">{copy('searching')}</p>}
            {error && <div><p role="alert">{copy(error)}</p><button type="button" onClick={handleRetrySearch}>{copy('searchRetry')}</button></div>}
            {data && !results.length && <p role="status">{copy('searchEmpty', query.trim())}</p>}
            {data && results.length > 0 && <p className="global-search__count" role="status">
              {copy(results.length === 1 ? 'resultOne' : 'resultMany', resultCount)}
              {data.has_more && ` · ${copy('moreResults')}`}
            </p>}
            <ul id={listId} role="listbox" aria-label={copy('results')} aria-busy={isLoading} className={arrivingResults.size ? 'information-reveal' : undefined}>
              {results.map((result, index) => <li key={resultKey(result)} role="presentation" data-result-arrival={arrivingResults.get(resultKey(result))}>
                <button id={`${listId}-${index}`} type="button" role="option" tabIndex={-1} aria-selected={activeIndex === index}
                  onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActiveIndex(index)} onClick={() => select(result)}>
                  <span className="global-search__meta">{copy(result.type)} · {result.source === 'Home' ? t('home') : result.source === 'Card library' ? t('library') : result.source}</span>
                  <strong>{result.card_missing && result.type === 'application' && result.title === 'Deleted job' ? copy('linkedJobDeleted') : result.title}</strong>
                  <span>{resultSnippet(result, searchCopy)}</span>
                  {result.card_missing && result.type !== 'application' && <span className="global-search__missing">{copy('linkedJobDeleted')}</span>}
                </button>
              </li>)}
            </ul>
          </div>
        </div>
      </section>
    </div>
    {selection && <SearchResultViewer key={`${selection.result.target.kind}:${selection.result.target.id}`} target={selection.result.target}
      expectedWorkspaceFile={selection.workspaceFile} onClose={closeViewer}
      onGoHome={() => { closeViewer(); onGoHome() }} onOpenApplicationInHome={handleOpenApplicationInHome}
      onOpenMarketObservation={handleOpenMarketObservation} />}
  </>
}
