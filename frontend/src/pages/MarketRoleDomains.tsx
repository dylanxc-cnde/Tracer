import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { IconChevronRight } from '@tabler/icons-react'
import type { PostingCard } from '../postings/types/postingCard'
import { savedJobCompany, savedJobDistinctions, savedJobTitle } from './marketJobs'
import type { MarketJobRead, SavedCardRoleDomains } from './marketJobs'
import { useJobPageCopy } from './jobPageCopy'
import './MarketRoleDomains.css'

const missingGroup = Symbol('missing role domains')

type GroupKey = string | typeof missingGroup
type DomainGroup = { label: string; cards: PostingCard[] }

function summarizeRoleDomains(cards: SavedCardRoleDomains[]) {
  const groups = new Map<string, DomainGroup>()
  const withoutDomains: PostingCard[] = []
  for (const { card, domains } of cards) {
    if (!domains.size) withoutDomains.push(card)
    for (const [key, label] of domains) {
      const recorded = groups.get(key)
      if (recorded) recorded.cards.push(card)
      else groups.set(key, { label, cards: [card] })
    }
  }

  const rows = [...groups].sort(([, left], [, right]) =>
    right.cards.length - left.cards.length || left.label.localeCompare(right.label, 'de'),
  )
  return { rows, withoutDomains }
}

type RoleDomainsProps = {
  cards: SavedCardRoleDomains[]
  detailRead: MarketJobRead | null
  missingJobNotice: string | null
  onOpenJob: (cardKey: string, opener: HTMLButtonElement, groupTrigger: HTMLButtonElement | null) => void
  onDismiss: () => void
}

export function MarketRoleDomains({ cards, detailRead, missingJobNotice, onOpenJob, onDismiss }: RoleDomainsProps) {
  const { copy, language } = useJobPageCopy()
  const { rows, withoutDomains } = useMemo(() => summarizeRoleDomains(cards), [cards])
  const [expandedGroup, setExpandedGroup] = useState<GroupKey | null>(null)
  const chart = useRef<HTMLDetailsElement>(null)
  const groupTrigger = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const total = cards.length
  const numbers = new Intl.NumberFormat(language)
  const missingLabel = copy('roleDomainMissing')
  const sample = copy(total === 1 ? 'roleDomainSampleOne' : 'roleDomainSampleMany').replace('{n}', numbers.format(total))
  const countLabel = (count: number) =>
    copy('roleDomainCount').replace('{count}', numbers.format(count)).replace('{total}', numbers.format(total))
  const expandedGroupExists = expandedGroup === null || (expandedGroup === missingGroup
    ? withoutDomains.length > 0
    : rows.some(([key]) => key === expandedGroup))

  useEffect(() => {
    if (!expandedGroupExists) setExpandedGroup(null)
  }, [expandedGroupExists])

  function collapseChart() {
    setExpandedGroup(null)
    onDismiss()
  }

  function toggleGroup(groupKey: GroupKey) {
    onDismiss()
    setExpandedGroup((current) => current === groupKey ? null : groupKey)
  }

  function renderGroup(group: DomainGroup, groupKey: GroupKey) {
    const { label, cards: matchingCards } = group
    const count = matchingCards.length
    const expanded = expandedGroup === groupKey
    const showBar = groupKey !== missingGroup
    const distinctions = expanded
      ? savedJobDistinctions(matchingCards, { jobId: copy('jobId'), noDetails: copy('noDistinction') }) : null
    return <>
      <button type="button" className="market-role-domains__values market-role-domains__toggle"
        ref={expanded ? groupTrigger : undefined}
        aria-expanded={expanded} aria-controls={expanded ? panelId : undefined}
        onClick={() => toggleGroup(groupKey)}>
        <IconChevronRight aria-hidden="true" />
        <span>{label}</span>
        <span className="market-role-domains__count">{countLabel(count)}</span>
      </button>
      {showBar && <span className="market-role-domains__track" aria-hidden="true">
        <span className="market-role-domains__bar" style={{ width: `${count * 100 / total}%` }} />
      </span>}
      {expanded && <ul id={panelId} className="market-page__jobs market-role-domains__evidence"
        role="list" aria-label={showBar ? copy('roleDomainJobs').replace('{domain}', () => label) : missingLabel}>
        {matchingCards.map((card) => {
          const title = savedJobTitle(card, copy('unknownPosition'))
          const distinction = distinctions?.get(card.card_key)
          const status = detailRead?.cardKey === card.card_key ? detailRead : null
          const isOpening = status?.status === 'loading'
          const buttonLabel = `${copy('viewSaved')}: ${title}${distinction ? ` · ${distinction}` : ''}`
          return <li key={card.card_key} className="market-page__job">
            <div className="market-page__job-copy">
              <h3>{title}</h3>
              <p className="market-page__company">{savedJobCompany(card, copy('unknownCompany'))}</p>
              {distinction && <p className="market-page__job-distinction">{distinction}</p>}
            </div>
            <button className="market-page__action" type="button" aria-label={buttonLabel}
              aria-haspopup="dialog" aria-disabled={isOpening}
              onClick={(event) => onOpenJob(card.card_key, event.currentTarget, groupTrigger.current)}>
              {copy(isOpening ? 'openingCard' : 'viewSaved')}
            </button>
            {status?.status === 'failed' && <p className="market-page__error" role="alert">{status.message}</p>}
          </li>
        })}
      </ul>}
    </>
  }

  return (
    <details className="market-role-domains" ref={chart} onToggle={(event) => {
      if (event.target === event.currentTarget && (!event.currentTarget.open || event.oldState === 'open')) {
        collapseChart()
      }
    }}>
      <summary onClick={() => { if (chart.current?.open) collapseChart() }}>{copy('roleDomains')}</summary>
      <div className="market-role-domains__body">
        {missingJobNotice && <p className="market-page__error" role="alert">{missingJobNotice}</p>}
        {total === 0 ? <p>{copy('roleDomainEmpty')}</p> : <>
          <p>
            <span>{sample}</span>{' '}
            <span>{copy('roleDomainOverlap')}</span>
          </p>
          {rows.length > 0 && <ul className="market-role-domains__rows" role="list" aria-label={copy('roleDomainList')}>
            {rows.map(([key, group]) => <li key={key}>
              {renderGroup(group, key)}
            </li>)}
          </ul>}
          <div className="market-role-domains__missing">
            {withoutDomains.length > 0
              ? renderGroup({ label: missingLabel, cards: withoutDomains }, missingGroup)
              : <dl className="market-role-domains__values market-role-domains__missing-values">
                <dt>{missingLabel}</dt>
                <dd className="market-role-domains__count">{countLabel(0)}</dd>
              </dl>}
          </div>
        </>}
      </div>
    </details>
  )
}
