import { useEffect, useRef, useState, type FormEvent } from 'react'
import { getCandidateProfile, getJobSearchGoal, PersonalApiError, saveCandidateProfile, saveJobSearchGoal } from '../../profile/api/profileMatch'
import { constraintKinds, evidenceKinds, importanceLabels } from '../../profile/types/profileMatch'
import type { CandidateProfile, ConstraintKind, EvidenceKind, JobSearchGoal } from '../../profile/types/profileMatch'
import type { RequirementImportance } from '../../postings/types/postingDetails'
import { useFirstVisitLanguage } from '../../firstVisitLanguage'
import { getCandidateCopy, type CandidateCopyKey } from './candidateWorkspaceCopy'
import './CandidateWorkspace.css'

type Document = CandidateProfile | JobSearchGoal | null
type Entry = { localId: string; serverId: string | null; kind: EvidenceKind | ConstraintKind; label: string; description: string; importance: RequirementImportance }
function entries(document: Document): Entry[] {
  if (document === null) return []
  return ('evidence' in document ? document.evidence : document.constraints).map(e => ({
    localId: 'evidence_id' in e ? e.evidence_id : e.constraint_id,
    serverId: 'evidence_id' in e ? e.evidence_id : e.constraint_id,
    kind: e.kind, label: e.label, description: e.description ?? '', importance: 'importance' in e ? e.importance : 'unknown',
  }))
}

function PersonalDocumentEditor({ kind }: { kind: 'profile' | 'goal' }) {
  const { language, t } = useFirstVisitLanguage()
  const copy = getCandidateCopy(language)
  const isProfile = kind === 'profile'
  const [saved, setSaved] = useState<Document>(null)
  const [draft, setDraft] = useState<Entry[]>([])
  const [objective, setObjective] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(true)
  const [confirmed, setConfirmed] = useState(false)
  const [message, setMessage] = useState<CandidateCopyKey | null>(null)
  const [error, setError] = useState<CandidateCopyKey | null>(null)
  const [needsRead, setNeedsRead] = useState(false)
  const [comparison, setComparison] = useState<{ document: Document } | null>(null)
  const active = useRef(false)
  const inFlight = useRef(true)
  const initialRequest = useRef<Promise<Document> | null>(null)
  const editTrigger = useRef<HTMLButtonElement>(null)
  const draftHeading = useRef<HTMLLegendElement>(null)
  const wasEditing = useRef(false)

  useEffect(() => {
    if (editing) draftHeading.current?.focus()
    else if (wasEditing.current) editTrigger.current?.focus()
    wasEditing.current = editing
  }, [editing])

  function adopt(document: Document) {
    setSaved(document); setDraft(entries(document))
    setObjective(document !== null && 'objective' in document ? document.objective ?? '' : '')
    setConfirmed(false); setNeedsRead(false); setComparison(null); setError(null); setLoaded(true)
  }

  useEffect(() => {
    active.current = true
    const promise = initialRequest.current ??= kind === 'profile' ? getCandidateProfile() : getJobSearchGoal()
    promise.then(document => {
      if (!active.current) return
      setSaved(document); setDraft(entries(document))
      setObjective(document !== null && 'objective' in document ? document.objective ?? '' : '')
      setLoaded(true)
      inFlight.current = false; setBusy(false)
    }, () => { if (active.current) { setError('loadError'); inFlight.current = false; setBusy(false) } })
    return () => { active.current = false }
  }, [kind])

  async function read() {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError(null)
    try {
      const document = await (kind === 'profile' ? getCandidateProfile() : getJobSearchGoal())
      if (!active.current) return
      if (needsRead) { setComparison({ document }); setMessage('compare') }
      else { adopt(document); setMessage('read') }
    } catch { if (active.current) setError('readError') }
    finally { inFlight.current = false; if (active.current) setBusy(false) }
  }

  function changeEntry(id: string, patch: Partial<Entry>) {
    setDraft(current => current.map(e => e.localId === id ? { ...e, ...patch } : e))
    setConfirmed(false); setMessage(null)
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (inFlight.current || !loaded || !confirmed || needsRead) return
    inFlight.current = true; setBusy(true); setError(null); setMessage(null)
    try {
      const expected_revision = saved?.revision ?? 0
      const document = kind === 'profile' ? await saveCandidateProfile({ expected_revision, evidence: draft.map(e => ({
        evidence_id: e.serverId, kind: e.kind as EvidenceKind, label: e.label.trim(), description: e.description.trim() || null,
      })) }) : await saveJobSearchGoal({ expected_revision, objective: objective.trim() || null, constraints: draft.map(e => ({
        constraint_id: e.serverId, kind: e.kind as ConstraintKind, label: e.label.trim(), description: e.description.trim() || null, importance: e.importance,
      })) })
      if (active.current) { adopt(document); setEditing(false); setMessage(isProfile ? 'savedProfile' : 'savedGoal') }
    } catch (caught) {
      if (active.current) {
        const needsComparison = !(caught instanceof PersonalApiError) || caught.reconcile
        setError(caught instanceof PersonalApiError && caught.code ? caught.code : needsComparison ? 'uncertain' : 'invalid')
        if (needsComparison) { setNeedsRead(true); setConfirmed(false) }
      }
    } finally { inFlight.current = false; if (active.current) setBusy(false) }
  }

  const savedEntries = entries(saved)
  const savedObjective = saved !== null && 'objective' in saved ? saved.objective : null
  const hasContent = savedEntries.length > 0 || Boolean(savedObjective)

  return <section className="candidate-workspace__section" aria-labelledby={`${kind}-title`} aria-busy={busy}>
    <div className="candidate-workspace__heading"><h2 id={`${kind}-title`}>{t(kind === 'profile' ? 'backgroundSkills' : 'jobPreferences')}</h2>
      {loaded && !editing && <button type="button" ref={editTrigger} disabled={busy} onClick={() => { if (inFlight.current) return; setEditing(true); setMessage(null) }}>
        {t(hasContent ? 'editProfileFact' : kind === 'profile' ? 'addBackground' : 'setJobPreferences')}
      </button>}</div>
    {error && <p className="candidate-workspace__error" role="alert">{copy(error)}</p>}
    {error && loaded && !needsRead && editing && <p>{copy('draftKept')}</p>}
    {(busy || message) && <p role="status">{busy ? copy(loaded ? 'working' : 'loading') : message && copy(message)}</p>}
    {!loaded && !busy && <button type="button" onClick={() => void read()}>{copy('retry')}</button>}
    {needsRead && <div className="candidate-workspace__recovery">
      <button type="button" onClick={() => void read()} disabled={busy}>{copy(isProfile ? 'readProfile' : 'readGoal')}</button>
    </div>}
    {comparison && <div className="candidate-workspace__comparison">
      <h4>{copy('savedVersion')}</h4>
      {!comparison.document && <p>{copy('noVersion')}</p>}
      {comparison.document && 'objective' in comparison.document && comparison.document.objective && <p>{comparison.document.objective}</p>}
      <ul>{entries(comparison.document).map(e => <li key={e.serverId}><strong>{e.label}</strong> · {copy(e.kind)}{!isProfile && <> · {copy(e.importance)}</>}{e.description && <p>{e.description}</p>}</li>)}</ul>
      <p>{copy('useSavedHelp')}</p>
      <button type="button" disabled={busy} onClick={() => { if (inFlight.current) return; adopt(comparison.document); setEditing(false); setMessage('adopted') }}>{copy('useSaved')}</button>
    </div>}
    {loaded && !editing && <div className="candidate-workspace__saved">
      {saved && <p className="candidate-workspace__saved-label">{copy('savedLabel')}</p>}
      {savedObjective && <p className="candidate-workspace__objective"><strong>{copy('lookingFor')}</strong>{savedObjective}</p>}
      {savedEntries.length > 0 ? <ul className="candidate-workspace__saved-list">
        {savedEntries.map(entry => <li key={entry.serverId}>
          <div className="candidate-workspace__saved-meta">{copy(entry.kind)}{!isProfile && <> · {copy(entry.importance)}</>}</div>
          <strong>{entry.label}</strong>
          {entry.description && <p>{entry.description}</p>}
        </li>)}
      </ul> : <p>{t(kind === 'profile' ? 'noBackground' : 'noJobPreferences')}</p>}
      <button className="candidate-workspace__secondary" type="button" disabled={busy} onClick={() => void read()}>{copy(isProfile ? 'refreshProfile' : 'refreshGoal')}</button>
    </div>}
    {loaded && editing && <form onSubmit={save}>
      <fieldset disabled={busy || needsRead}>
        <legend className="candidate-workspace__legend" ref={draftHeading} tabIndex={-1}>{copy(isProfile ? 'editProfile' : 'editGoal')}</legend>
        <p className="candidate-workspace__help">{copy(isProfile ? 'profileHint' : 'goalHint')}</p>
        {kind === 'goal' && <label className="candidate-workspace__field">{copy('objective')}
          <textarea value={objective} placeholder={copy('skip')} onChange={e => { setObjective(e.target.value); setConfirmed(false); setMessage(null) }} />
        </label>}
        {draft.length === 0 && <p>{copy('emptyDraft')}</p>}
        {draft.map((entry, index) => <div className="candidate-workspace__entry" key={entry.localId}>
          <div className="candidate-workspace__entry-heading"><strong>{copy(isProfile ? 'profileEntry' : 'goalEntry', index + 1)}</strong>
            <button className="candidate-workspace__secondary" type="button" onClick={() => { setDraft(current => current.filter(e => e.localId !== entry.localId)); setConfirmed(false); setMessage(null) }}>{copy(isProfile ? 'removeProfile' : 'removeGoal', index + 1)}</button></div>
          <div className={`candidate-workspace__row candidate-workspace__row--${kind}`}>
            <label className="candidate-workspace__field">{copy('type')}<select value={entry.kind} onChange={e => changeEntry(entry.localId, { kind: e.target.value as Entry['kind'] })}>
              {(kind === 'profile' ? evidenceKinds : constraintKinds).map(value => <option key={value} value={value}>{copy(value)}</option>)}
            </select></label>
            <label className="candidate-workspace__field">{copy(isProfile ? 'fact' : 'preference')}<input required value={entry.label}
              onInvalid={e => e.currentTarget.setCustomValidity(copy(isProfile ? 'missingFact' : 'missingPreference'))}
              onChange={e => { e.currentTarget.setCustomValidity(''); changeEntry(entry.localId, { label: e.target.value }) }} /></label>
            {kind === 'goal' && <label className="candidate-workspace__field">{copy('priority')}<select value={entry.importance} onChange={e => changeEntry(entry.localId, { importance: e.target.value as RequirementImportance })}>
              {Object.keys(importanceLabels).map(value => <option key={value} value={value}>{copy(value as RequirementImportance)}</option>)}
            </select></label>}
          </div>
          <label className="candidate-workspace__field">{copy(isProfile ? 'profileDetail' : 'goalDetail')}<textarea value={entry.description} placeholder={copy('skip')} onChange={e => changeEntry(entry.localId, { description: e.target.value })} /></label>
        </div>)}
        <button type="button" onClick={() => { setDraft(current => [...current, { localId: crypto.randomUUID(), serverId: null, kind: kind === 'profile' ? 'skill' : 'location', label: '', description: '', importance: 'unknown' }]); setConfirmed(false); setMessage(null) }}>{copy(isProfile ? 'addProfile' : 'addGoal')}</button>
        <label className="candidate-workspace__confirmation"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{copy(isProfile ? 'confirmProfile' : 'confirmGoal')}</label>
      </fieldset>
      <div className="candidate-workspace__actions">
        <button className="button--primary" type="submit" disabled={busy || !confirmed || needsRead}>{copy(isProfile ? 'saveProfile' : 'saveGoal')}</button>
        <button type="button" disabled={busy || needsRead} onClick={() => { if (inFlight.current || needsRead) return; adopt(saved); setEditing(false); setMessage('cancelled') }}>{copy('cancel')}</button>
      </div>
    </form>}
  </section>
}

export function CandidateWorkspace() {
  return <div className="candidate-workspace">
    <PersonalDocumentEditor kind="profile" />
    <PersonalDocumentEditor kind="goal" />
  </div>
}
