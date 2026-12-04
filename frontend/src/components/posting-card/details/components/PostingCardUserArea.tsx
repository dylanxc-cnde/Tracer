import { useState } from 'react'
import './PostingCardUserArea.css'
import { PostingCardDeleteConfirmation } from './PostingCardDeleteConfirmation'
import type { PostingCardUserDraft } from '../editor/PostingCardDraft'
import { useCardDetailCopy } from '../cardDetailCopy'

type PostingCardUserAreaProps = {
  draft: PostingCardUserDraft
  isEditing: boolean
  isSavingCardChanges: boolean
  onAliasChange: (postingAlias: string) => void
  onTagAdd: () => void
  onTagChange: (id: string, value: string) => void
  onTagDelete: (id: string) => void
  onNotesChange: (userNotes: string) => void
}

export function PostingCardUserArea({
  draft,
  isEditing,
  isSavingCardChanges,
  onAliasChange,
  onTagAdd,
  onTagChange,
  onTagDelete,
  onNotesChange,
}: PostingCardUserAreaProps) {
  const { copy } = useCardDetailCopy()
  const [pendingDeleteTagId, setPendingDeleteTagId] = useState<string | null>(null)
  const pendingDeleteTag = draft.tags.find((tag) => tag.id === pendingDeleteTagId)

  function handleDeleteTag(id: string) {
    if (isSavingCardChanges) {
      return
    }

    onTagDelete(id)
    setPendingDeleteTagId(null)
  }

  return (
    <section className="posting-card-user-area">
      <h3>{copy('myCard')}</h3>

      <div className="posting-card-user-area__field">
        <label htmlFor="posting-card-alias">{copy('alias')}</label>
        <div className="posting-card-user-area__text">
          {isEditing ? (
            <>
              <span
                className={`posting-card-user-area__value posting-card-user-area__value--sizing${!draft.postingAlias ? ' is-empty' : ''}`}
                aria-hidden="true"
              >
                {draft.postingAlias || copy('noAlias')}
              </span>
              <textarea
                id="posting-card-alias"
                className="posting-card-user-area__input"
                value={draft.postingAlias}
                disabled={isSavingCardChanges}
                placeholder={copy('addAlias')}
                onChange={(event) => onAliasChange(event.target.value)}
              />
            </>
          ) : (
            <p className={`posting-card-user-area__value${!draft.postingAlias ? ' is-empty' : ''}`}>
              {draft.postingAlias || copy('noAlias')}
            </p>
          )}
        </div>
      </div>

      <div className="posting-card-user-area__field posting-card-user-area__field--tags">
        <div className="posting-card-user-area__tag-heading">
          <span className="posting-card-user-area__label">{copy('tags')}</span>

          {isEditing && (
            <button
              className="posting-card-user-area__add-tag button--primary"
              type="button"
              aria-label={copy('addTag')}
              title={copy('addTag')}
              disabled={isSavingCardChanges}
              onClick={onTagAdd}
            >
              +
            </button>
          )}
        </div>

        {draft.tags.length > 0 ? (
          <div className="posting-card-user-area__tags">
            {draft.tags.map((tag, index) => (
              <span className="posting-card-user-area__tag" key={tag.id}>
                <span className="posting-card-user-area__tag-text">
                  {isEditing ? (
                    <>
                      <span
                        className="posting-card-user-area__tag-value posting-card-user-area__tag-value--sizing"
                        aria-hidden="true"
                      >
                        {tag.value || copy('newTag')}
                      </span>
                      <input
                        className="posting-card-user-area__tag-input"
                        type="text"
                        aria-label={copy('tagNumber', index + 1)}
                        value={tag.value}
                        disabled={isSavingCardChanges}
                        placeholder={copy('newTag')}
                        autoFocus={tag.value.length === 0}
                        onChange={(event) => onTagChange(tag.id, event.target.value)}
                      />
                    </>
                  ) : (
                    <span className="posting-card-user-area__tag-value">{tag.value}</span>
                  )}
                </span>

                {isEditing && (
                  <button
                    className="posting-card-user-area__delete-tag-button"
                    type="button"
                    aria-label={copy('deleteTagNumber', index + 1)}
                    title={copy('deleteTag')}
                    aria-expanded={pendingDeleteTagId === tag.id}
                    disabled={isSavingCardChanges}
                    onClick={() => setPendingDeleteTagId(tag.id)}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                )}
              </span>
            ))}
          </div>
        ) : (
          <p className="is-empty">{copy('noTags')}</p>
        )}

        {isEditing && pendingDeleteTag !== undefined && (
          <div className="posting-card-user-area__delete-confirmation">
            <PostingCardDeleteConfirmation
              message={copy('confirmDeleteNamed', pendingDeleteTag.value || copy('newTag'))}
              isDisabled={isSavingCardChanges}
              onCancel={() => setPendingDeleteTagId(null)}
              onConfirm={() => handleDeleteTag(pendingDeleteTag.id)}
            />
          </div>
        )}
      </div>

      <div className="posting-card-user-area__field">
        <label htmlFor="posting-card-notes">{copy('notes')}</label>
        <div className="posting-card-user-area__text">
          {isEditing ? (
            <>
              <span
                className={`posting-card-user-area__value posting-card-user-area__value--sizing${!draft.userNotes ? ' is-empty' : ''}`}
                aria-hidden="true"
              >
                {draft.userNotes || copy('noNotes')}
              </span>
              <textarea
                id="posting-card-notes"
                className="posting-card-user-area__input"
                value={draft.userNotes}
                disabled={isSavingCardChanges}
                placeholder={copy('addNotes')}
                onChange={(event) => onNotesChange(event.target.value)}
              />
            </>
          ) : (
            <p className={`posting-card-user-area__value${!draft.userNotes ? ' is-empty' : ''}`}>
              {draft.userNotes || copy('noNotes')}
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
