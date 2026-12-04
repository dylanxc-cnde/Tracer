import { useId } from 'react'
import type { RefObject } from 'react'
import { hasVisibleApplicationMaterialText } from '../../home/applicationMaterials'
import type { ApplicationMaterialDraft, ApplicationMaterialErrors, ApplicationMaterialReference } from '../../home/applicationMaterials'
import { useApplicationMaterialRead } from './useApplicationMaterialRead'
import { useHomeRecordsCopy } from './homeRecordsCopy'
import '../posting-card/details/components/PostingCardMatch.css'
import './HomeApplicationMaterials.css'

export type ApplicationMaterialInputs = {
  disclosure: RefObject<HTMLDetailsElement | null>
  cvVersion: RefObject<HTMLInputElement | null>
  coverLetterVersion: RefObject<HTMLInputElement | null>
  cvText: RefObject<HTMLTextAreaElement | null>
  coverLetterText: RefObject<HTMLTextAreaElement | null>
}

const versionFields = [
  ['cvVersion', 'cvVersionUsed'],
  ['coverLetterVersion', 'coverVersionUsed'],
] as const
const textFields = [
  ['cvText', 'cvText'],
  ['coverLetterText', 'coverText'],
] as const

export function ApplicationMaterialFields({ draft, errors, inputs, onChange }: {
  draft: ApplicationMaterialDraft; errors: ApplicationMaterialErrors; inputs: ApplicationMaterialInputs
  onChange: (field: keyof ApplicationMaterialDraft, value: string) => void
}) {
  const { copy } = useHomeRecordsCopy()
  const id = useId()
  function describe(field: keyof ApplicationMaterialDraft) {
    const message = errors[field]
    return {
      input: { 'aria-invalid': message ? true : undefined, 'aria-describedby': message ? `${id}-${field}` : undefined },
      error: message ? <p id={`${id}-${field}`} role="alert" className="home-application-materials__field-error">{copy(message)}</p> : null,
    }
  }

  return <>
    {versionFields.map(([field, label]) => {
      const feedback = describe(field)
      return <div key={field} className="home-page__application-material-field">
        <label>{copy(label)}<input ref={inputs[field]} value={draft[field]} maxLength={200}
          onChange={event => onChange(field, event.target.value)} {...feedback.input} /></label>
        {feedback.error}
      </div>
    })}
    <details ref={inputs.disclosure} className="home-page__application-material-field home-application-materials__draft information-details">
      <summary onClick={event => {
        if (inputs.disclosure.current?.open && inputs.disclosure.current.contains(document.activeElement)) {
          event.currentTarget.focus({ preventScroll: true })
        }
      }}>{copy('addMaterialText')}</summary>
      <div className="home-application-materials__fields">
        <p>{copy('materialTextHelp')}</p>
        {textFields.map(([field, label]) => {
          const feedback = describe(field)
          return <div key={field}>
            <label>{copy(label)}<textarea ref={inputs[field]} value={draft[field]} rows={4}
              onChange={event => onChange(field, event.target.value)} {...feedback.input} /></label>
            {feedback.error}
          </div>
        })}
      </div>
    </details>
  </>
}

export function RecordedApplicationMaterials({ record, titleId, workspaceFile }: {
  record: ApplicationMaterialReference; titleId: string; workspaceFile?: string
}) {
  const { copy } = useHomeRecordsCopy()
  const reader = useApplicationMaterialRead(record, copy('failedMaterials'), workspaceFile, copy('originalMaterials'))
  const { shown } = reader
  const materials = shown?.kind === 'ready' ? shown.value : null

  return <div className="home-application-materials">
    <button ref={reader.opener} className="home-page__record-action" type="button" aria-describedby={titleId}
      aria-expanded={reader.open} aria-controls={reader.panelId}
      onClick={() => reader.open ? reader.close() : void reader.load()}>{copy('openMaterials')}</button>
    <div ref={reader.frameRef} id={reader.panelId} className="home-application-materials__reveal">
      <div ref={reader.contentRef} inert={!reader.open}>
        {shown && <section className="posting-match posting-match__panel home-application-materials__panel"
          aria-labelledby={`${reader.panelId}-title`} onKeyDown={event => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.stopPropagation()
              reader.close()
            }
          }}>
          <div className="posting-match__heading">
            <h3 id={`${reader.panelId}-title`} ref={reader.heading} tabIndex={-1}>{copy('savedMaterials')}</h3>
            <button type="button" onClick={reader.close}>{copy('closeMaterials')}</button>
          </div>
          {shown.kind === 'loading' && <p role="status">{copy('loadingMaterials')}</p>}
          {shown.kind === 'error' && <>
            <p role="alert" className="posting-match__error">{shown.message}</p>
            <button type="button" onClick={() => void reader.load()}>{copy('retryMaterials')}</button>
          </>}
          {materials && [
            { label: copy('cv'), version: materials.cv_version, text: materials.cv_text },
            { label: copy('coverLetter'), version: materials.cover_letter_version, text: materials.cover_letter_text },
          ].map(({ label, version, text }) => version !== null && <section key={label} className="home-application-materials__item">
            <h4>{label}</h4>
            <p>{version}</p>
            {text === null ? <p>{copy('noMaterialText')}</p>
                : hasVisibleApplicationMaterialText(text) ? <pre className="home-application-materials__text">{text}</pre>
                : <p>{copy('blankMaterialText')}</p>}
          </section>)}
        </section>}
      </div>
    </div>
  </div>
}
