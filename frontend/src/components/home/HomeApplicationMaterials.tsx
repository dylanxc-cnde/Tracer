import { useId, useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'
import { applicationMaterialsMatchRecord, hasVisibleApplicationMaterialText } from '../../home/applicationMaterials'
import type { ApplicationMaterialDraft, ApplicationMaterialErrors } from '../../home/applicationMaterials'
import { getApplicationMaterials } from '../../home/api/home'
import type { ApplicationRecord } from '../../home/types/home'
import { useInformationHeight } from '../motion/useInformationHeight'
import { useHomeRecordRead } from './useHomeRecordRead'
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
  ['cvVersion', 'CV version used (optional)'],
  ['coverLetterVersion', 'Cover letter version used (optional)'],
] as const
const textFields = [
  ['cvText', 'CV text (optional)'],
  ['coverLetterText', 'Cover letter text (optional)'],
] as const

export function ApplicationMaterialFields({ draft, errors, inputs, onChange }: {
  draft: ApplicationMaterialDraft; errors: ApplicationMaterialErrors; inputs: ApplicationMaterialInputs
  onChange: (field: keyof ApplicationMaterialDraft, value: string) => void
}) {
  const id = useId()
  function describe(field: keyof ApplicationMaterialDraft) {
    const message = errors[field]
    return {
      input: { 'aria-invalid': message ? true : undefined, 'aria-describedby': message ? `${id}-${field}` : undefined },
      error: message ? <p id={`${id}-${field}`} role="alert" className="home-application-materials__field-error">{message}</p> : null,
    }
  }

  return <>
    {versionFields.map(([field, label]) => {
      const feedback = describe(field)
      return <div key={field} className="home-page__application-material-field">
        <label>{label}<input ref={inputs[field]} value={draft[field]} maxLength={200}
          onChange={event => onChange(field, event.target.value)} {...feedback.input} /></label>
        {feedback.error}
      </div>
    })}
    <details ref={inputs.disclosure} className="home-page__application-material-field home-application-materials__draft information-details">
      <summary onClick={event => {
        if (inputs.disclosure.current?.open && inputs.disclosure.current.contains(document.activeElement)) {
          event.currentTarget.focus({ preventScroll: true })
        }
      }}>Add material text (optional)</summary>
      <div className="home-application-materials__fields">
        <p>Keep a plain-text copy with this application. Use up to 20,000 characters per material.</p>
        {textFields.map(([field, label]) => {
          const feedback = describe(field)
          return <div key={field}>
            <label>{label}<textarea ref={inputs[field]} value={draft[field]} rows={4}
              onChange={event => onChange(field, event.target.value)} {...feedback.input} /></label>
            {feedback.error}
          </div>
        })}
      </div>
    </details>
  </>
}

export function RecordedApplicationMaterials({ record, titleId }: { record: ApplicationRecord; titleId: string }) {
  const unreadable = 'Could not read saved material versions. Try again.'
  const reader = useHomeRecordRead(async signal => {
    const materials = await getApplicationMaterials(record.application_id, signal)
    if (!applicationMaterialsMatchRecord(materials, record)) throw new Error(unreadable)
    return materials
  }, unreadable)
  const [leaving, setLeaving] = useState<typeof reader.state | null>(null)
  const { frameRef, contentRef, animateHeight } = useInformationHeight()
  const shown = reader.open ? reader.state : leaving

  useLayoutEffect(() => {
    animateHeight()
    if (reader.open || !leaving) return
    // Let the frame finish closing before removing the material text.
    const transition = frameRef.current?.getAnimations()[0]
    if (!transition) { setLeaving(null); return }
    let active = true
    function clear() { if (active) setLeaving(null) }
    void transition.finished.then(clear, clear)
    return () => { active = false }
  }, [animateHeight, frameRef, leaving, reader.open])

  function handleClose() {
    setLeaving(reader.state)
    reader.close()
  }

  function handleToggle() {
    if (reader.open) handleClose()
    else {
      setLeaving(null)
      void reader.load()
    }
  }

  const materials = shown?.kind === 'ready' ? shown.value : null

  return <div className="home-application-materials">
    <button ref={reader.opener} className="home-page__record-action" type="button" aria-describedby={titleId}
      aria-expanded={reader.open} aria-controls={reader.panelId} onClick={handleToggle}>View material versions</button>
    <div ref={frameRef} id={reader.panelId} className="home-application-materials__reveal">
      <div ref={contentRef} inert={!reader.open}>
        {shown && <section className="posting-match posting-match__panel home-application-materials__panel"
          aria-labelledby={`${reader.panelId}-title`} onKeyDown={event => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.stopPropagation(); handleClose() }
          }}>
          <div className="posting-match__heading">
            <h3 id={`${reader.panelId}-title`} ref={reader.heading} tabIndex={-1}>Saved material versions</h3>
            <button type="button" onClick={handleClose}>Close material versions</button>
          </div>
          {shown.kind === 'loading' && <p role="status">Reading saved material versions…</p>}
          {shown.kind === 'error' && <>
            <p role="alert" className="posting-match__error">{shown.message}</p>
            <button type="button" onClick={() => void reader.load()}>Retry material versions</button>
          </>}
          {materials && [
            { label: 'CV', version: materials.cv_version, text: materials.cv_text },
            { label: 'Cover letter', version: materials.cover_letter_version, text: materials.cover_letter_text },
          ].map(({ label, version, text }) => version !== null && <section key={label} className="home-application-materials__item">
            <h4>{label}</h4>
            <p>{version}</p>
            {text === null ? <p>No text saved for this version.</p>
                : hasVisibleApplicationMaterialText(text) ? <pre>{text}</pre>
                : <p>Saved text contains only invisible characters.</p>}
          </section>)}
        </section>}
      </div>
    </div>
  </div>
}
