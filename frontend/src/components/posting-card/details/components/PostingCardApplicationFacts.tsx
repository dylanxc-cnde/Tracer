import { useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import './PostingCardApplicationFacts.css'
import { languages, type Language } from '../../../../firstVisitLanguage'
import type { ApplicationChannel, ApplicationInstructions } from '../../../../postings/types/postingDetails'
import { cardDateParts, useCardDetailCopy } from '../cardDetailCopy'
import { formatCardFact } from '../PostingCardFormatters'
import { getSafeHttpUrl } from '../PostingCardSanitizers'
import type { ApplicationFactsDraft, ApplicationTextField } from '../editor/PostingCardDraft'
import { PostingCardDeadline } from './PostingCardDeadline'

const APPLICATION_CHANNELS = ['portal', 'email', 'postal', 'other'] as const satisfies readonly ApplicationChannel[]

const factLabels = {
  channels: ['Channels', '申请方式', 'Bewerbungswege', 'Modes de candidature'],
  url: ['Application URL', '申请链接', 'Bewerbungslink', 'Lien de candidature'],
  emailSubject: ['Email subject', '邮件主题', 'E-Mail-Betreff', 'Objet de l’e-mail'],
} as const

type PostingCardApplicationFactsProps = {
  applicationInstructions: ApplicationInstructions
  draft: ApplicationFactsDraft
  isEditing: boolean
  isSavingCardChanges: boolean
  onChannelChange: (channel: ApplicationChannel, isSelected: boolean) => void
  onTextChange: (field: ApplicationTextField, value: string) => void
}

type ApplicationFactValue = {
  key: keyof ApplicationFactsDraft
  label: string
  value: string | null
  url: string | null
}

type ApplicationFactProps = {
  fact: ApplicationFactValue
  isEditing: boolean
  children: ReactNode
}

type ApplicationChannelsChoiceProps = {
  channels: ApplicationChannel[]
  isDisabled: boolean
  onChange: (channel: ApplicationChannel, isSelected: boolean) => void
}

function ApplicationChannelsChoice({ channels, isDisabled, onChange }: ApplicationChannelsChoiceProps) {
  const { language, copy } = useCardDetailCopy()
  const label = (channel: ApplicationChannel) => formatCardFact(channel, language)
  const [isOpen, setIsOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const optionsId = useId()

  return (
    <div
      className="posting-card-application-facts__channels"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setIsOpen(false)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && isOpen) {
          event.preventDefault()
          event.stopPropagation()
          setIsOpen(false)
          buttonRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="posting-card-application-facts__channel-trigger"
        aria-label={copy('chooseChannels')}
        aria-expanded={isOpen && !isDisabled}
        aria-controls={optionsId}
        disabled={isDisabled}
        onClick={() => setIsOpen((current) => !current)}
      >
        {channels.length > 0 ? channels.map(label).join(' · ') : '—'}
      </button>
      {isOpen && !isDisabled && (
        <div
          id={optionsId}
          className="posting-card-application-facts__channel-options"
          role="group"
          aria-label={copy('channels')}
        >
          {APPLICATION_CHANNELS.map((channel) => (
            <label className="posting-card-application-facts__channel-option" key={channel}>
              <input
                type="checkbox"
                checked={channels.includes(channel)}
                disabled={isDisabled}
                onChange={(event) => onChange(channel, event.target.checked)}
              />
              <span>{label(channel)}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

function createApplicationFacts(
  applicationInstructions: ApplicationInstructions,
  deadlineLabel: string,
  language: Language,
) {
  const index = languages.indexOf(language)
  const channels =
    applicationInstructions.channels !== null &&
    applicationInstructions.channels.value.length > 0
      ? applicationInstructions.channels.value.map((channel) => formatCardFact(channel, language)).join(' · ')
      : null
  const applicationUrl =
    applicationInstructions.application_url?.value ?? null

  return [
    {
      key: 'channels',
      label: factLabels.channels[index],
      value: channels,
      url: null,
    },
    {
      key: 'applicationUrl',
      label: factLabels.url[index],
      value: applicationUrl,
      url: applicationUrl === null ? null : getSafeHttpUrl(applicationUrl),
    },
    {
      key: 'applicationDeadline',
      label: deadlineLabel,
      value: applicationInstructions.application_deadline?.value ?? null,
      url: null,
    },
    {
      key: 'requiredEmailSubject',
      label: factLabels.emailSubject[index],
      value: applicationInstructions.required_email_subject?.value ?? null,
      url: null,
    },
  ] satisfies ApplicationFactValue[]
}

function ApplicationFact({ fact, isEditing, children }: ApplicationFactProps) {
  let content: ReactNode = children
  if (!isEditing) {
    if (fact.value === null) {
      content = '—'
    } else if (fact.key === 'applicationDeadline') {
      content = <PostingCardDeadline value={fact.value} />
    } else if (fact.url === null) {
      content = <span className="posting-card-application-facts__value">{fact.value}</span>
    } else {
      content = (
        <a
          href={fact.url}
          className="posting-card-application-facts__value"
          target="_blank"
          rel="noopener noreferrer"
        >
          {fact.value}
        </a>
      )
    }
  }

  return (
    <div className={`posting-card-application-facts__field posting-card-application-facts__field--${fact.key}`}>
      <dt>{fact.label}</dt>
      <dd
        className={
          !isEditing && fact.value === null ? 'posting-card-details__empty-value' : undefined
        }
      >
        {content}
      </dd>
    </div>
  )
}

export function PostingCardApplicationFacts({
  applicationInstructions,
  draft,
  isEditing,
  isSavingCardChanges,
  onChannelChange,
  onTextChange,
}: PostingCardApplicationFactsProps) {
  const { language, t, copy } = useCardDetailCopy()
  const facts = createApplicationFacts(applicationInstructions, t('deadline'), language)
  const deadlineParts = draft.applicationDeadline.split('-')

  function handleDeadlinePartChange(index: number, value: string) {
    if (isSavingCardChanges || !/^\d*$/.test(value)) {
      return
    }
    const parts = cardDateParts.map((_, partIndex) => deadlineParts[partIndex] ?? '')
    parts[index] = value.slice(0, cardDateParts[index].length)
    onTextChange('applicationDeadline', parts.every((part) => part === '') ? '' : parts.join('-'))
  }

  return (
    <dl className="posting-card-application-facts">
      {facts.map((fact) => {
        const field = fact.key
        return (
          <ApplicationFact fact={fact} key={field} isEditing={isEditing}>
            {field === 'channels' ? (
              <ApplicationChannelsChoice
                channels={draft.channels}
                isDisabled={isSavingCardChanges}
                onChange={onChannelChange}
              />
            ) : field === 'applicationDeadline' ? (
              <div className="posting-card-application-facts__date" role="group" aria-label={copy('deadlineDate')}>
                {cardDateParts.map((part, index) => (
                  <span className="posting-card-application-facts__date-part" key={part.deadline}>
                    {index > 0 && <span aria-hidden="true">-</span>}
                    <span className="posting-card-application-facts__date-number">
                      <span className="posting-card-application-facts__date-sizing" aria-hidden="true">
                        {deadlineParts[index] || copy(part.placeholder)}
                      </span>
                      <input
                        className="posting-card-application-facts__date-input"
                        type="text"
                        inputMode="numeric"
                        maxLength={part.length}
                        aria-label={copy(part.deadline)}
                        placeholder={copy(part.placeholder)}
                        value={deadlineParts[index] ?? ''}
                        disabled={isSavingCardChanges}
                        onChange={(event) => handleDeadlinePartChange(index, event.target.value)}
                        onBlur={(event) => {
                          const value = event.target.value
                          if (index > 0 && value.length === 1) {
                            handleDeadlinePartChange(index, value.padStart(2, '0'))
                          }
                        }}
                      />
                    </span>
                  </span>
                ))}
              </div>
            ) : (
              <div className="posting-card-application-facts__text">
                <span className="posting-card-application-facts__value posting-card-application-facts__value--sizing" aria-hidden="true">
                  {draft[field]}
                </span>
                <textarea
                  className="posting-card-application-facts__input"
                  aria-label={fact.label}
                  placeholder="—"
                  value={draft[field]}
                  disabled={isSavingCardChanges}
                  onChange={(event) => onTextChange(field, event.target.value)}
                />
              </div>
            )}
          </ApplicationFact>
        )
      })}
    </dl>
  )
}
