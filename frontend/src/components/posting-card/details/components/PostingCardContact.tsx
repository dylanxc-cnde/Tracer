import './PostingCardContact.css'
import type { PostingContact } from '../../../../postings/types/postingDetails'
import { useCardDetailCopy } from '../cardDetailCopy'

type PostingCardContactProps = {
  contact: PostingContact | null
  nameDraft: string
  roleDraft: string
  emailDraft: string
  phoneDraft: string
  isEditing: boolean
  isSavingCardChanges: boolean
  onNameChange: (value: string) => void
  onRoleChange: (value: string) => void
  onEmailChange: (value: string) => void
  onPhoneChange: (value: string) => void
}

type ContactFieldProps = {
  label: string
  value: string | null
  draft: string
  isEditing: boolean
  isSavingCardChanges: boolean
  onChange: (value: string) => void
}

function ContactField({
  label,
  value,
  draft,
  isEditing,
  isSavingCardChanges,
  onChange,
}: ContactFieldProps) {
  const { language } = useCardDetailCopy()
  return (
    <div className="posting-card-contact__field">
      <dt>{label}</dt>
      <dd>
        <div className="posting-card-contact__text">
          {isEditing ? (
            <>
              <span
                className="posting-card-contact__value posting-card-contact__value--sizing"
                aria-hidden="true"
              >
                {draft}
              </span>
              <textarea
                className="posting-card-contact__input"
                aria-label={language === 'en' ? `Contact ${label.toLowerCase()}` : label}
                value={draft}
                disabled={isSavingCardChanges}
                placeholder="—"
                onChange={(event) => onChange(event.target.value)}
              />
            </>
          ) : (
            <span
              className={`posting-card-contact__value${value === null ? ' posting-card-details__empty-value' : ''}`}
            >
              {value ?? '—'}
            </span>
          )}
        </div>
      </dd>
    </div>
  )
}

export function PostingCardContact({
  contact,
  nameDraft,
  roleDraft,
  emailDraft,
  phoneDraft,
  isEditing,
  isSavingCardChanges,
  onNameChange,
  onRoleChange,
  onEmailChange,
  onPhoneChange,
}: PostingCardContactProps) {
  const { copy } = useCardDetailCopy()
  return (
    <dl className="posting-card-contact">
      <ContactField
        label={copy('contactName')}
        value={contact?.name ?? null}
        draft={nameDraft}
        isEditing={isEditing}
        isSavingCardChanges={isSavingCardChanges}
        onChange={onNameChange}
      />
      <ContactField
        label={copy('contactRole')}
        value={contact?.role ?? null}
        draft={roleDraft}
        isEditing={isEditing}
        isSavingCardChanges={isSavingCardChanges}
        onChange={onRoleChange}
      />
      <ContactField
        label={copy('contactEmail')}
        value={contact?.email ?? null}
        draft={emailDraft}
        isEditing={isEditing}
        isSavingCardChanges={isSavingCardChanges}
        onChange={onEmailChange}
      />
      <ContactField
        label={copy('contactPhone')}
        value={contact?.phone ?? null}
        draft={phoneDraft}
        isEditing={isEditing}
        isSavingCardChanges={isSavingCardChanges}
        onChange={onPhoneChange}
      />
    </dl>
  )
}
