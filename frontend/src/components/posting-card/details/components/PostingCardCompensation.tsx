import { useState } from 'react'
import './PostingCardCompensation.css'
import { languages } from '../../../../firstVisitLanguage'
import { useCardDetailCopy } from '../cardDetailCopy'
import type {
  CompensationEntry,
  CompensationPeriod,
  CompensationType,
  PayBasis,
} from '../../../../postings/types/postingDetails'
import { createCompensationEntryFields } from '../editor/PostingCardDraftCreator'
import type { CompensationEntryFields } from '../editor/PostingCardDraft'
import { formatCardFact, formatCardPayAmount, formatEnumValue } from '../PostingCardFormatters'
import { PostingCardAddFieldMenu } from './PostingCardAddFieldMenu'
import { PostingCardDeleteConfirmation } from './PostingCardDeleteConfirmation'

const COMPENSATION_TYPES: readonly CompensationType[] = ['base_salary', 'bonus', 'allowance', 'other']

const COMPENSATION_PERIODS: { key: CompensationPeriod | ''; label: string }[] = [
  { key: '', label: 'Not specified' },
  { key: 'hour', label: 'Per hour' },
  { key: 'week', label: 'Per week' },
  { key: 'month', label: 'Per month' },
  { key: 'year', label: 'Per year' },
  { key: 'one_time', label: 'One-time' },
]

const PAY_BASES: { key: PayBasis; label: string }[] = [
  { key: 'unknown', label: 'Unknown' },
  { key: 'gross', label: 'Gross' },
  { key: 'net', label: 'Net' },
]

const copy = {
  fromSource: ['From source', '来自招聘信息', 'Aus der Anzeige', 'Tiré de l’annonce'],
  userEntered: ['User-entered', '手动录入', 'Manuell eingetragen', 'Saisi manuellement'],
  minimum: ['Minimum', '最低金额', 'Mindestbetrag', 'Montant minimal'],
  maximum: ['Maximum', '最高金额', 'Höchstbetrag', 'Montant maximal'],
  currency: ['Currency', '币种', 'Währung', 'Devise'],
  period: ['Period', '计薪周期', 'Zeitraum', 'Période'],
  payBasis: ['Pay basis', '税前或税后', 'Brutto oder netto', 'Brut ou net'],
  groups: ['Applicable groups', '适用人群', 'Gilt für', 'Groupes concernés'],
  conditions: ['Payment conditions', '支付条件', 'Zahlungsbedingungen', 'Conditions de paiement'],
} as const

type PostingCardCompensationAddProps = {
  isSavingCardChanges: boolean
  onAdd: (compensationType: CompensationType) => void
}

export function PostingCardCompensationAdd({
  isSavingCardChanges,
  onAdd,
}: PostingCardCompensationAddProps) {
  const { language, copy: editCopy } = useCardDetailCopy()
  return (
    <div className="posting-card-compensation__add-control">
      <PostingCardAddFieldMenu
        options={COMPENSATION_TYPES.map((key) => ({ key, label: formatCardFact(key, language) }))}
        label={editCopy('addSalary')}
        emptyLabel={editCopy('noSalaryOptions')}
        isDisabled={isSavingCardChanges}
        onSelect={onAdd}
      />
    </div>
  )
}

type CompensationTextProps = {
  value: string
  label: string
  isEditing: boolean
  isDisabled: boolean
  onChange: (value: string) => void
  isMultiline?: boolean
  isAmount?: boolean
}

function CompensationText({
  value,
  label,
  isEditing,
  isDisabled,
  onChange,
  isMultiline = false,
  isAmount = false,
}: CompensationTextProps) {
  return (
    <span className={`posting-card-compensation__text${isMultiline ? ' posting-card-compensation__text--multiline' : ''}`}>
      <span
        className={`posting-card-compensation__value${isEditing ? ' posting-card-compensation__value--sizing' : ''}`}
        aria-hidden={isEditing || undefined}
      >
        {value || '—'}
      </span>
      {isEditing && (isMultiline ? (
        <textarea
          className="posting-card-compensation__input"
          aria-label={label}
          value={value}
          placeholder="—"
          disabled={isDisabled}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          className="posting-card-compensation__input"
          type="text"
          inputMode={isAmount ? 'decimal' : undefined}
          aria-label={label}
          value={value}
          placeholder="—"
          disabled={isDisabled}
          onChange={(event) => onChange(event.target.value)}
        />
      ))}
    </span>
  )
}

type CompensationChoiceProps = {
  value: string
  label: string
  options: readonly { key: string; label: string }[]
  isEditing: boolean
  isDisabled: boolean
  onChange: (value: string) => void
}

function CompensationChoice({
  value,
  label,
  options,
  isEditing,
  isDisabled,
  onChange,
}: CompensationChoiceProps) {
  const { language } = useCardDetailCopy()
  const selectedOption = options.find((option) => option.key === value)
  return (
    <span className="posting-card-compensation__choice">
      <span
        className={isEditing ? 'posting-card-compensation__value--sizing' : undefined}
        aria-hidden={isEditing || undefined}
      >
        {selectedOption?.label ?? formatCardFact('unspecified', language)}
      </span>
      {isEditing && (
        <select
          className="posting-card-compensation__select"
          aria-label={label}
          value={value}
          disabled={isDisabled}
          onChange={(event) => onChange(event.target.value)}
        >
          {options.map((option) => (
            <option value={option.key} key={option.key}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </span>
  )
}

type CompensationFieldProps = {
  entry: CompensationEntryFields
  index: number
  isEditing: boolean
  isSavingCardChanges: boolean
  isDeletePending: boolean
  onEntryChange: (entry: CompensationEntryFields) => void
  onDelete: () => void
}

function CompensationField({
  entry,
  index,
  isEditing,
  isSavingCardChanges,
  isDeletePending,
  onEntryChange,
  onDelete,
}: CompensationFieldProps) {
  const { language, copy: editCopy } = useCardDetailCopy()
  const locale = languages.indexOf(language)
  const [pendingGroupId, setPendingGroupId] = useState<string | null>(null)
  const pendingGroup = entry.applicableGroups.find((group) => group.id === pendingGroupId)
  const entryNumber = index + 1
  const amount = (value: number | null | undefined, draft: string) => isEditing || value == null ? draft : formatCardPayAmount(value, language)

  function handleAddGroup() {
    if (isSavingCardChanges) {
      return
    }
    onEntryChange({
      ...entry,
      applicableGroups: [...entry.applicableGroups, { id: crypto.randomUUID(), value: '' }],
    })
  }

  function handleChangeGroup(id: string, value: string) {
    onEntryChange({
      ...entry,
      applicableGroups: entry.applicableGroups.map((group) =>
        group.id === id ? { ...group, value } : group,
      ),
    })
  }

  function handleDeleteGroup() {
    if (isSavingCardChanges || pendingGroupId === null) {
      return
    }
    onEntryChange({
      ...entry,
      applicableGroups: entry.applicableGroups.filter((group) => group.id !== pendingGroupId),
    })
    setPendingGroupId(null)
  }

  return (
    <li className="posting-card-compensation__field" aria-label={editCopy('entry', entryNumber)}>
      <div className="posting-card-compensation__entry-heading">
        <strong>
          <CompensationChoice
            value={entry.compensationType}
            label={editCopy('salaryType', entryNumber)}
            options={COMPENSATION_TYPES.map((key) => ({ key, label: formatCardFact(key, language) }))}
            isEditing={isEditing}
            isDisabled={isSavingCardChanges}
            onChange={(value) =>
              onEntryChange({ ...entry, compensationType: value as CompensationType })
            }
          />
        </strong>
        {!isEditing && entry.saved && <span className="posting-card-compensation__origin">
          {copy[entry.saved.origin === 'source' ? 'fromSource' : 'userEntered'][locale]}
        </span>}
        {isEditing && (
          <button
            className="posting-card-compensation__delete"
            type="button"
            aria-label={editCopy('deleteSalary', entryNumber)}
            aria-expanded={isDeletePending}
            disabled={isSavingCardChanges}
            onClick={onDelete}
          >
            <span aria-hidden="true">×</span>
          </button>
        )}
      </div>

      <dl className="posting-card-compensation__values">
        <div>
          <dt>{copy.minimum[locale]}</dt>
          <dd>
            <CompensationText
              value={amount(entry.saved?.minimum_amount, entry.minimumAmount)}
              label={editCopy('salaryMinimum', entryNumber)}
              isEditing={isEditing}
              isDisabled={isSavingCardChanges}
              isAmount
              onChange={(minimumAmount) => onEntryChange({ ...entry, minimumAmount })}
            />
          </dd>
        </div>
        <div>
          <dt>{copy.maximum[locale]}</dt>
          <dd>
            <CompensationText
              value={amount(entry.saved?.maximum_amount, entry.maximumAmount)}
              label={editCopy('salaryMaximum', entryNumber)}
              isEditing={isEditing}
              isDisabled={isSavingCardChanges}
              isAmount
              onChange={(maximumAmount) => onEntryChange({ ...entry, maximumAmount })}
            />
          </dd>
        </div>
        <div>
          <dt>{copy.currency[locale]}</dt>
          <dd>
            <CompensationText
              value={entry.currency}
              label={editCopy('salaryCurrency', entryNumber)}
              isEditing={isEditing}
              isDisabled={isSavingCardChanges}
              onChange={(currency) => onEntryChange({ ...entry, currency })}
            />
          </dd>
        </div>
        <div>
          <dt>{copy.period[locale]}</dt>
          <dd>
            <CompensationChoice
              value={entry.period ?? ''}
              label={editCopy('salaryPeriod', entryNumber)}
              options={language === 'en' ? COMPENSATION_PERIODS : COMPENSATION_PERIODS.map(({ key }) => ({ key, label: formatCardFact(key || 'unspecified', language) }))}
              isEditing={isEditing}
              isDisabled={isSavingCardChanges}
              onChange={(value) =>
                onEntryChange({ ...entry, period: value === '' ? null : value as CompensationPeriod })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{copy.payBasis[locale]}</dt>
          <dd>
            <CompensationChoice
              value={entry.payBasis}
              label={editCopy('salaryBasis', entryNumber)}
              options={language === 'en' ? PAY_BASES : PAY_BASES.map(({ key }) => ({ key, label: formatCardFact(key, language) }))}
              isEditing={isEditing}
              isDisabled={isSavingCardChanges}
              onChange={(value) => onEntryChange({ ...entry, payBasis: value as PayBasis })}
            />
          </dd>
        </div>
      </dl>

      <div className="posting-card-compensation__groups-heading">
        <span>{copy.groups[locale]}</span>
        {isEditing && (
          <button
            className="posting-card-compensation__add-group button--primary"
            type="button"
            aria-label={editCopy('addSalaryGroup', entryNumber)}
            disabled={isSavingCardChanges}
            onClick={handleAddGroup}
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M10 3V17M3 10H17" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
            </svg>
          </button>
        )}
      </div>
      <div className="posting-card-compensation__groups">
        {entry.applicableGroups.length === 0 && (
          <span className="posting-card-details__empty-value">—</span>
        )}
        {entry.applicableGroups.map((group, groupIndex) => (
          <span className="posting-card-compensation__pill" key={group.id}>
            <CompensationText
              value={group.value}
              label={editCopy('salaryGroup', entryNumber, groupIndex + 1)}
              isEditing={isEditing}
              isDisabled={isSavingCardChanges}
              onChange={(value) => handleChangeGroup(group.id, value)}
            />
            {isEditing && (
              <button
                className="posting-card-compensation__delete-group"
                type="button"
                aria-label={editCopy('deleteSalaryGroup', entryNumber, groupIndex + 1)}
                aria-expanded={pendingGroupId === group.id}
                disabled={isSavingCardChanges}
                onClick={() => setPendingGroupId(group.id)}
              >
                <span aria-hidden="true">×</span>
              </button>
            )}
          </span>
        ))}
      </div>
      {isEditing && pendingGroup !== undefined && (
        <PostingCardDeleteConfirmation
          message={editCopy('confirmGroup', pendingGroup.value || editCopy('newGroup'))}
          isDisabled={isSavingCardChanges}
          onCancel={() => setPendingGroupId(null)}
          onConfirm={handleDeleteGroup}
        />
      )}

      <div className="posting-card-compensation__conditions">
        <span className="posting-card-compensation__label">{copy.conditions[locale]}</span>
        <CompensationText
          value={entry.paymentConditions}
          label={editCopy('salaryConditions', entryNumber)}
          isEditing={isEditing}
          isDisabled={isSavingCardChanges}
          isMultiline
          onChange={(paymentConditions) => onEntryChange({ ...entry, paymentConditions })}
        />
      </div>
    </li>
  )
}

type PostingCardCompensationProps = {
  entries: CompensationEntry[]
  draft: CompensationEntryFields[]
  isEditing: boolean
  isSavingCardChanges: boolean
  onEntryChange: (entry: CompensationEntryFields) => void
  onEntryDelete: (id: string) => void
}

export function PostingCardCompensation({
  entries,
  draft,
  isEditing,
  isSavingCardChanges,
  onEntryChange,
  onEntryDelete,
}: PostingCardCompensationProps) {
  const { language, copy: editCopy } = useCardDetailCopy()
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  // Read saved values outside editing; this projection creates no local draft state.
  const displayedEntries = isEditing ? draft : entries.map((entry, index) =>
    createCompensationEntryFields(entry, `saved-${index}`),
  )
  const pendingEntry = draft.find((entry) => entry.id === pendingDeleteId)

  function handleDeleteEntry() {
    if (isSavingCardChanges || pendingDeleteId === null) {
      return
    }
    onEntryDelete(pendingDeleteId)
    setPendingDeleteId(null)
  }

  return (
    <>
      {displayedEntries.length === 0 ? (
        <p className="posting-card-details__empty-value">—</p>
      ) : (
        <ul className="posting-card-compensation">
          {displayedEntries.map((entry, index) => (
            <CompensationField
              key={entry.id}
              entry={entry}
              index={index}
              isEditing={isEditing}
              isSavingCardChanges={isSavingCardChanges}
              isDeletePending={pendingDeleteId === entry.id}
              onEntryChange={onEntryChange}
              onDelete={() => setPendingDeleteId(entry.id)}
            />
          ))}
        </ul>
      )}
      {isEditing && pendingEntry !== undefined && (
        <div className="posting-card-compensation__confirmation">
          <PostingCardDeleteConfirmation
            message={editCopy('confirmSalary',
              language === 'en' ? formatEnumValue(pendingEntry.compensationType) : formatCardFact(pendingEntry.compensationType, language),
              draft.indexOf(pendingEntry) + 1,
            )}
            isDisabled={isSavingCardChanges}
            onCancel={() => setPendingDeleteId(null)}
            onConfirm={handleDeleteEntry}
          />
        </div>
      )}
    </>
  )
}
