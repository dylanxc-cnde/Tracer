import { useRef, useState } from 'react'
import { useCardDetailCopy } from '../cardDetailCopy'
import './PostingCardAboutCompany.css'
import { PostingCardDeleteConfirmation } from './PostingCardDeleteConfirmation'
import type { CompanyInfo } from '../../../../postings/types/postingDetails'
import type { TextItemDraft } from '../editor/PostingCardDraft'

type PostingCardAboutCompanyProps = {
  company: CompanyInfo
  companySummaryDraft: string
  industryTagsDraft: TextItemDraft[]
  employeeRangeDraft: string
  isEditing: boolean
  isSavingCardChanges: boolean
  onCompanySummaryChange: (value: string) => void
  onIndustryAdd: () => void
  onIndustryChange: (id: string, value: string) => void
  onIndustryDelete: (id: string) => void
  onEmployeeRangeChange: (value: string) => void
}

export function PostingCardAboutCompany({
  company,
  companySummaryDraft,
  industryTagsDraft,
  employeeRangeDraft,
  isEditing,
  isSavingCardChanges,
  onCompanySummaryChange,
  onIndustryAdd,
  onIndustryChange,
  onIndustryDelete,
  onEmployeeRangeChange,
}: PostingCardAboutCompanyProps) {
  const { copy } = useCardDetailCopy()
  const [pendingDeleteIndustryId, setPendingDeleteIndustryId] = useState<string | null>(null)
  const deleteTrigger = useRef<HTMLButtonElement>(null)
  const pendingDeleteIndustry = industryTagsDraft.find(
    (industry) => industry.id === pendingDeleteIndustryId,
  )

  function handleDeleteIndustry(id: string) {
    if (isSavingCardChanges) {
      return
    }

    onIndustryDelete(id)
    setPendingDeleteIndustryId(null)
  }

  return (
    <div className="posting-card-about-company">
      <div className="posting-card-about-company__text">
        {isEditing ? (
          <>
            <span
              className="posting-card-about-company__value posting-card-about-company__value--sizing"
              aria-hidden="true"
            >
              {companySummaryDraft}
            </span>
            <textarea
              className="posting-card-about-company__input"
              aria-label={copy('companySummary')}
              value={companySummaryDraft}
              disabled={isSavingCardChanges}
              placeholder={copy('addCompanySummary')}
              onChange={(event) => onCompanySummaryChange(event.target.value)}
            />
          </>
        ) : (
          <p
            className={`posting-card-about-company__value${company.company_summary === null ? ' posting-card-details__empty-value' : ''}`}
          >
            {company.company_summary?.value ?? '—'}
          </p>
        )}
      </div>

      <div className="posting-card-about-company__tag-group">
        <div className="posting-card-about-company__industry-heading">
          <strong>{copy('industries')}</strong>

          {isEditing && (
            <button
              className="posting-card-about-company__add-industry button--primary"
              type="button"
              aria-label={copy('addIndustry')}
              title={copy('addIndustry')}
              disabled={isSavingCardChanges}
              onClick={onIndustryAdd}
            >
              +
            </button>
          )}
        </div>

        {isEditing ? (
          industryTagsDraft.length === 0 ? (
            <p className="posting-card-details__empty-value">—</p>
          ) : (
            <div className="posting-card-about-company__pill-list">
              {industryTagsDraft.map((industry, index) => (
                <span className="posting-card-about-company__pill" key={industry.id}>
                  <span className="posting-card-about-company__industry-text">
                    <span
                      className="posting-card-about-company__pill-value posting-card-about-company__pill-value--sizing"
                      aria-hidden="true"
                    >
                      {industry.value || copy('newIndustry')}
                    </span>
                    <input
                      className="posting-card-about-company__pill-input"
                      type="text"
                      aria-label={copy('industryNumber', index + 1)}
                      value={industry.value}
                      disabled={isSavingCardChanges}
                      placeholder={copy('newIndustry')}
                      autoFocus={industry.value.length === 0}
                      onChange={(event) => onIndustryChange(industry.id, event.target.value)}
                    />
                  </span>

                  <button
                    className="posting-card-about-company__delete-industry-button"
                    type="button"
                    aria-label={copy('deleteIndustryNumber', index + 1)}
                    title={copy('deleteIndustry')}
                    aria-expanded={pendingDeleteIndustryId === industry.id}
                    disabled={isSavingCardChanges}
                    onClick={(event) => {
                      deleteTrigger.current = event.currentTarget
                      setPendingDeleteIndustryId(industry.id)
                    }}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </span>
              ))}
            </div>
          )
        ) : company.industry_tags.length === 0 ? (
          <p className="posting-card-details__empty-value">—</p>
        ) : (
          <div className="posting-card-about-company__pill-list">
            {company.industry_tags.map((industry, index) => (
              <span
                className="posting-card-about-company__pill"
                key={`${industry.value}-${index}`}
              >
                <span className="posting-card-about-company__industry-text">
                  <span className="posting-card-about-company__pill-value">
                    {industry.value}
                  </span>
                </span>
              </span>
            ))}
          </div>
        )}

        {isEditing && pendingDeleteIndustry !== undefined && (
          <div className="posting-card-about-company__delete-confirmation">
            <PostingCardDeleteConfirmation
              message={copy('confirmDeleteNamed', pendingDeleteIndustry.value || copy('newIndustry'))}
              isDisabled={isSavingCardChanges}
              onCancel={() => {
                setPendingDeleteIndustryId(null)
                deleteTrigger.current?.focus()
              }}
              onConfirm={() => handleDeleteIndustry(pendingDeleteIndustry.id)}
            />
          </div>
        )}
      </div>

      <div className="posting-card-about-company__size">
        <strong>{copy('companySize')}</strong>

        <div className="posting-card-about-company__text">
          {isEditing ? (
            <>
              <span
                className="posting-card-about-company__value posting-card-about-company__value--sizing"
                aria-hidden="true"
              >
                {employeeRangeDraft}
              </span>
              <textarea
                className="posting-card-about-company__input"
                aria-label={copy('companySizeLabel')}
                value={employeeRangeDraft}
                disabled={isSavingCardChanges}
                placeholder={copy('addCompanySize')}
                onChange={(event) => onEmployeeRangeChange(event.target.value)}
              />
            </>
          ) : (
            <p
              className={`posting-card-about-company__value${company.employee_range === null ? ' posting-card-details__empty-value' : ''}`}
            >
              {company.employee_range?.value ?? '—'}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
