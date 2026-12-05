import { expect, test as base } from '@playwright/test'
import { answerAppSettings, openStartPage } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const API = 'http://127.0.0.1:8000'
const NOW = '2026-11-29T11:00:00.000Z'
const CARD_KEY = 'a0000000-0000-4000-8000-000000000051'
const APPLICATION_ID = 'a0000000-0000-4000-8000-000000000052'
const OTHER_APPLICATION = 'a0000000-0000-4000-8000-000000000053'
const INTERVIEWS = `/home/applications/${APPLICATION_ID}/interviews`
const EVENTS = '/home/events'
const ADJUSTED_ID = 'a0000000-0000-4000-8000-000000000058'
const ADJUSTED_EVENT = `${EVENTS}/${ADJUSTED_ID}`
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const JOB = 'Werkstudent für barrierefreie Fahrgastinformation und kommunale Schienenverkehrsentwicklung (DEMO)'
const FIRST = 'Erstes Vorstellungsgespräch zur regionalen Verkehrsplanung und Fahrgastinformation (DEMO)'
const SECOND = 'Zweites Gespräch mit der Fachbereichsleitung für kommunale Infrastruktur und Regulierungsmanagement (DEMO)'
const SECOND_RESCHEDULED = `${SECOND} – Termin verlegt`
const FIRST_RESCHEDULED = `${FIRST} – aktualisierte Einladung`
const FIRST_NOTES = 'Beispiele zur Auswertung barrierefreier Fahrgastdaten und zur regionalen Mobilitätsplanung vorbereiten (DEMO)'
const SECOND_NOTES = 'Rückfragen zur Zusammenarbeit mit Kommunen und zur Datenqualität für Verkehrsentwicklungspläne sammeln (DEMO)'
const RECEIPT_HEADER = 'Tracer-Card-Edit-Workspace-File'
const EXPECTED_FILE = 'tracer-expected-card-edit-workspace-file'
const workspaceReceipt = file => ({ [RECEIPT_HEADER]: file, 'Access-Control-Expose-Headers': RECEIPT_HEADER })
const prepPath = eventId => `${INTERVIEWS}/${eventId}/preparation`
const reflectionPath = eventId => `${INTERVIEWS}/${eventId}/reflection`

const test = base.extend({ timezoneId: 'Europe/Berlin', locale: 'en-GB' })

const posting = postingFixture('a0000000-0000-4000-8000-000000000054', JOB, { kind: 'text', text: JOB, source_url: null })
const card = { card_key: CARD_KEY, import_key: posting.importKey, schema_version: 1, created_at: NOW,
  posting: posting.details, posting_alias: null, user_notes: null, tags: [] }
const application = { application_id: APPLICATION_ID, card_key: CARD_KEY, applied_on: '2026-11-26', status: 'applied', created_at: NOW, updated_at: NOW }
const otherApplication = { ...application, application_id: OTHER_APPLICATION, card_key: 'a0000000-0000-4000-8000-000000000055' }

function interview(title, id, date, preparation = null) {
  const creation = { event_id: id, application_id: APPLICATION_ID, card_key: CARD_KEY, title, kind: 'interview', starts_at: date,
    ends_at: null, cancelled: false }
  return { creation, event: { ...creation, created_at: NOW, revision: 0 }, preparation }
}

async function openWorkspace({ page, context, baseURL }, { initialSessions = [], sharedSessions, maySchedule = false,
  lostCreateTitle, writePreparation, writeReflection, adjustments, extraRoutes = {}, workspaceFile, initialPage = 'Home' } = {}) {
  const sessions = sharedSessions ?? structuredClone(initialSessions)
  const writes = []
  const calls = []
  const unexpected = []
  const diagnostics = []
  await page.clock.setFixedTime(new Date(NOW))
  page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
  })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === API) {
      const key = `${request.method()} ${url.pathname}`
      calls.push(key)
      if (extraRoutes[key]) return extraRoutes[key](route, request)
      if (key === 'GET /home/overview') {
        const events = sessions.map(session => session.event).filter(event => !event.cancelled)
        const before = field => events.filter(event => event.starts_at < url.searchParams.get(field))
          .map(event => ({ event, card_missing: false }))
        return route.fulfill({ headers: workspaceFile ? workspaceReceipt(workspaceFile) : undefined, json: {
          today: { tasks: [], completed_tasks: [], completed_count: 0, events: before('day_end') },
          upcoming: { tasks: [], events: before('upcoming_end') },
          your_search: { active: 2, awaiting_reply: 2, interviews: before('interviews_end').length },
          applications: [{ record: application, card_missing: false, card_title: JOB },
            { record: otherApplication, card_missing: false, card_title: 'Anderes Praktikum für Mobilitätsforschung (DEMO)' }],
          recent_jobs: [{ card, application }], recent_activity: [],
          ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
        } })
      }
      if (key === 'GET /home/activity') return route.fulfill({ json: { events: [], recording_started_at: null } })
      if (key === `GET ${INTERVIEWS}`) return route.fulfill({ json: { application_id: APPLICATION_ID, interviews: sessions } })
      if (maySchedule && key === `POST ${EVENTS}`) {
        const body = request.postDataJSON()
        writes.push({ key, body })
        const event = { ...body, created_at: NOW, revision: 0 }
        if (event.title === lostCreateTitle) {
          // The original request committed. Another client then changed the current session.
          sessions.push({ creation: body, event: { ...event, title: SECOND_RESCHEDULED, starts_at: '2026-12-23T13:00:00.000Z', revision: 1 }, preparation: null })
          return route.fulfill({ status: 502, json: { detail: 'synthetic lost receipt' } })
        }
        sessions.push({ creation: body, event, preparation: null })
        return route.fulfill({ status: 201, json: event })
      }
      const session = sessions.find(({ event }) => key === `PUT ${prepPath(event.event_id)}`)
      if (session) {
        const body = request.postDataJSON()
        writes.push({ key, body })
        if (writePreparation) return writePreparation(route, session, body)
        session.preparation = { text: body.text, revision: body.expected_revision + 1 }
        return route.fulfill({ json: session.preparation })
      }
      const reflected = sessions.find(({ event }) => key === `PUT ${reflectionPath(event.event_id)}`)
      if (reflected) {
        const body = request.postDataJSON()
        writes.push({ key, body })
        if (writeReflection) return writeReflection(route, reflected, body)
        reflected.reflection = { text: body.text, revision: body.expected_revision + 1 }
        return route.fulfill({ json: reflected.reflection })
      }
      const adjustment = adjustments?.(route, request, url.pathname)
      if (adjustment) return adjustment
    }
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) return route.continue()
    unexpected.push(`${request.method()} ${request.url()}`)
    return route.abort('blockedbyclient')
  })
  await context.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') socket.connectToServer()
    else { unexpected.push(`WebSocket ${socket.url()}`); socket.close() }
  })
  await answerAppSettings(context)
  if (initialPage === 'Home') await page.goto('/')
  else await openStartPage(page, initialPage)
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  const home = nav.getByRole('button', { name: 'Home', exact: true })
  const history = page.getByRole('region', { name: 'Your search', exact: true })
    .locator('details').filter({ has: page.getByText('Applications (2)', { exact: true }) })
  const row = history.getByRole('listitem').filter({ has: page.getByText(JOB, { exact: true }) })
  const interviewReads = () => calls.filter(key => key === `GET ${INTERVIEWS}`)
  return { nav, home, history, row, calls, writes, unexpected, diagnostics, interviewReads }
}

async function openInterviewSessions(history, row) {
  await history.getByText('Applications (2)', { exact: true }).press('Enter')
  await expect(row.getByText(JOB, { exact: true })).toBeVisible()
  await row.getByText('Interview sessions', { exact: true }).press('Enter')
}

const sessionTitle = (row, title) => row.getByText(title, { exact: true })
const sessionToggle = (row, title) => row.locator('summary').filter({ hasText: title })

const noteCopy = {
  de: {
    preparation: 'Gesprächsvorbereitung', preparationNotes: 'Notizen zur Vorbereitung', savePreparation: 'Vorbereitung speichern',
    reflection: 'Gesprächsrückblick', reflectionNotes: 'Notizen zum Rückblick', saveReflection: 'Rückblick speichern',
    openReflection: 'Gespräch reflektieren', closeReflection: 'Rückblick schließen', application: 'Zur Bewerbung zurück',
    version: 'Gespeicherte Version 2', saved: 'Rückblick gespeichert.',
  },
  fr: {
    preparation: 'Préparation à l’entretien', preparationNotes: 'Notes de préparation', savePreparation: 'Enregistrer la préparation',
    reflection: 'Bilan de l’entretien', reflectionNotes: 'Notes de bilan', saveReflection: 'Enregistrer le bilan',
    openReflection: 'Faire le bilan de l’entretien', closeReflection: 'Fermer le bilan', application: 'Revenir à la candidature',
    version: 'Version enregistrée 2', saved: 'Bilan enregistré.',
  },
}

for (const [locale, width, saved, schedule, reload, dates] of [
  ['de', 1440, 'Gespeicherte Vorstellungsgespräche', 'Vorstellungsgespräch planen', 'Vorstellungsgespräche aktualisieren', '7. Dez. 2026, 09:00 bis 7. Dez. 2026, 09:45 · Geplant'],
  ['fr', 900, 'Entretiens enregistrés', 'Planifier un entretien', 'Actualiser les entretiens', '7 déc. 2026, 09:00 au 7 déc. 2026, 09:45 · Prévu'],
]) {
  test(`Home shows the interview schedule in ${locale} at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const session = interview(FIRST, ADJUSTED_ID, '2026-12-07T08:00:00.000Z', { text: FIRST_NOTES, revision: 2 })
    session.event.ends_at = '2026-12-07T08:45:00.000Z'
    session.reflection = { text: SECOND_NOTES, revision: 2 }
    const { history, row, writes, unexpected, interviewReads } = await openWorkspace({ page, context, baseURL }, { initialSessions: [session] })
    await openInterviewSessions(history, row)
    await page.locator('.app-shell__language').selectOption(locale)
    const list = page.getByRole('list', { name: saved, exact: true })
    const body = page.locator('.application-interviews__body').filter({ has: list })
    await expect(body.getByRole('button', { name: schedule, exact: true })).toBeEnabled()
    await expect(body.getByRole('button', { name: reload, exact: true })).toBeEnabled()
    const summary = sessionToggle(list, FIRST)
    await expect(summary.locator('.application-interviews__session-facts')).toHaveText(dates)
    expect({ writes, unexpected, reads: interviewReads() }).toEqual({ writes: [], unexpected: [], reads: [`GET ${INTERVIEWS}`] })
    await summary.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('interviews.png'), animations: 'disabled' })
    await summary.press('Enter')
    const labels = noteCopy[locale]
    const prepare = list.getByRole('form', { name: labels.preparation, exact: true })
    await expect(prepare.getByText(labels.version, { exact: true })).toBeVisible()
    await expect(prepare.getByRole('textbox', { name: labels.preparationNotes, exact: true })).toHaveValue(FIRST_NOTES)
    await expect(prepare.getByRole('button', { name: labels.savePreparation, exact: true })).toBeVisible()
    const opener = list.getByRole('button', { name: labels.openReflection, exact: true })
    await opener.press('Enter')
    const reflection = list.getByRole('form', { name: labels.reflection, exact: true })
    const reflectionText = reflection.getByRole('textbox', { name: labels.reflectionNotes, exact: true })
    await expect(reflectionText).toBeFocused()
    await expect(reflectionText).toHaveValue(SECOND_NOTES)
    await expect(reflection.getByText(labels.version, { exact: true })).toBeVisible()
    await expect(reflection.getByRole('button', { name: labels.closeReflection, exact: true })).toBeEnabled()
    await expect(reflection.getByRole('button', { name: labels.application, exact: true })).toBeEnabled()
    await reflectionText.fill(`${SECOND_NOTES}\nFrage zum Team beantwortet.`)
    const save = reflection.getByRole('button', { name: labels.saveReflection, exact: true })
    await expect(save).toHaveCSS('background-color', await body.evaluate(element => getComputedStyle(element).color))
    await save.press('Enter')
    await expect(reflection.getByRole('status')).toHaveText(labels.saved)
    expect(writes).toEqual([{ key: `PUT ${reflectionPath(ADJUSTED_ID)}`, body: {
      text: `${SECOND_NOTES}\nFrage zum Team beantwortet.`, expected_revision: 2,
    } }])
    await page.screenshot({ path: testInfo.outputPath('notes.png'), animations: 'disabled' })
    await reflectionText.press('Escape')
    await expect(opener).toBeFocused()
  })
}

test('weekly review retains the draft across stale feedback and retries one scoped save', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const weekStart = '2026-11-23'
  const path = '/home/weekly-review'
  const original = 'a'.repeat(64)
  const copy = 'b'.repeat(64)
  const eventId = 'a0000000-0000-4000-8000-00000000005b'
  const digest = 'c'.repeat(64)
  const cvVersion = 'Synthetic original application CV v2'
  const note = 'Keep the dated interview feedback and widen next week’s observation.'
  const role = 'Rail signals draft'
  const material = { application_id: APPLICATION_ID, cv_version: cvVersion, cover_letter_version: null,
    cv_text: 'Synthetic CV read from the exact original submission.', cover_letter_text: null }
  const marketSource = { name: 'Synthetic operator', url: 'https://example.test/feed', reuse_basis: 'user-provided',
    license_url: null, attribution: null, posting_id_namespace: 'synthetic-test' }
  const cohort = { label: 'Synthetic Berlin observers', method_version: 'synthetic-1', country_code: 'DE' }
  const snapshot = { file_sha256: digest, observed_on: '2026-11-26', imported_at: '2026-11-26T10:00:00Z' }
  const conditions = { region: 'DE-BE', role: null }
  const initialTracking = { settings: { revision: 1, state: 'active', conditions, source: marketSource, cohort }, latest: snapshot }
  let tracking = initialTracking
  let feedback = {
    event: interview(FIRST, eventId, '2026-11-25T09:30:00Z').event,
    reflection: { text: 'Synthetic dated interview feedback.', revision: 1 },
    application: { application_id: APPLICATION_ID, card_key: CARD_KEY, applied_on: application.applied_on,
      cv_version: cvVersion, cover_letter_version: null, has_cv_text: true, has_cover_letter_text: false, assessment: null },
  }
  let currentFile = original
  let openedFile = original
  let releaseFirstSave
  const firstSave = new Promise(resolve => { releaseFirstSave = resolve })
  const reviews = []
  const attempts = []
  const materialProofs = []
  const { nav, row, unexpected } = await openWorkspace({ page, context, baseURL }, { workspaceFile: original, extraRoutes: {
    'GET /home/activity': route => route.fulfill({ headers: workspaceReceipt(openedFile), json: { events: [], recording_started_at: null } }),
    [`GET /search/records/application/${APPLICATION_ID}`]: (route, request) => {
      expect(request.headers()[EXPECTED_FILE]).toBe(original)
      return route.fulfill({ headers: workspaceReceipt(original), json: {
        type: 'application', id: APPLICATION_ID, title: JOB, source: 'Home', card_key: CARD_KEY, card_missing: false, fields: [],
      } })
    },
    [`GET ${path}`]: (route, request) => {
      expect(new URL(request.url()).searchParams.get('week_start')).toBe(weekStart)
      expect(request.headers()[EXPECTED_FILE]).toBe(openedFile)
      return route.fulfill({ headers: workspaceReceipt(currentFile), json: {
        week_start: weekStart, week_revision: openedFile === original ? reviews.length : 0, interviews: [feedback],
        reviews: openedFile === original ? reviews : [], tracking: openedFile === original ? tracking : initialTracking,
      } })
    },
    [`POST ${path}`]: async (route, request) => {
      expect(new URL(request.url()).searchParams.get('week_start')).toBe(weekStart)
      expect(request.headers()[EXPECTED_FILE]).toBe(original)
      const body = request.postDataJSON()
      attempts.push(body)
      if (currentFile !== original) return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
      if (attempts.length === 1) {
        await firstSave
        feedback = { ...feedback, event: { ...feedback.event, starts_at: '2026-11-26T09:30:00Z', revision: 1 } }
        return route.fulfill({ status: 409, json: { detail: 'home.weekly_review_feedback_changed' } })
      }
      return route.abort('failed')
    },
    [`GET /home/applications/${APPLICATION_ID}/materials`]: (route, request) => {
      materialProofs.push(request.headers()[EXPECTED_FILE])
      return route.fulfill({ headers: workspaceReceipt(original), json: material })
    },
  } })
  const open = page.getByRole('button', { name: 'Review the week', exact: true })
  await open.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Weekly review', exact: true })
  const draft = dialog.getByRole('textbox', { name: 'Review note', exact: true })
  const feedbackChoice = dialog.getByRole('combobox', { name: 'Interview feedback (optional)', exact: true })
  const save = dialog.getByRole('button', { name: 'Save review and apply conditions', exact: true })
  const reread = dialog.getByRole('button', { name: 'Read saved week', exact: true })
  const retry = dialog.getByRole('button', { name: 'Retry same save', exact: true })
  const close = dialog.getByRole('button', { name: 'Close weekly review', exact: true })
  const openApplication = dialog.getByRole('region', { name: 'Interview feedback for this week', exact: true })
    .getByRole('button', { name: 'Open original application', exact: true })
  const region = dialog.getByLabel('Next-week region', { exact: true })
  const roleField = dialog.getByLabel('Next-week role', { exact: true })
  await draft.fill(note)
  await feedbackChoice.selectOption(`${eventId}:0:1`)
  await region.selectOption('DE-BB')
  await roleField.fill(role)

  await openApplication.press('Enter')
  const applicationDialog = page.getByRole('dialog', { name: 'Search record', exact: true })
  await applicationDialog.getByRole('button', { name: 'Open application in Home', exact: true }).press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(row.getByText(JOB, { exact: true })).toBeVisible()
  await open.press('Enter')
  await expect(draft).toHaveValue(note)
  await expect(feedbackChoice).toHaveValue(`${eventId}:0:1`)
  await expect(region).toHaveValue('DE-BB')
  await expect(roleField).toHaveValue(role)
  expect(attempts).toHaveLength(0)

  await save.press('Enter')
  await expect(dialog.getByRole('status').filter({ hasText: 'Saving weekly review…' })).toBeVisible()
  await expect(openApplication).toBeDisabled()
  releaseFirstSave()
  await expect(dialog.getByRole('alert')).toContainText('The selected interview feedback changed.')
  await reread.press('Enter')
  await expect(feedbackChoice).toHaveValue('unavailable')
  await expect(draft).toHaveValue(note)
  await expect(save).toBeDisabled()
  await feedbackChoice.selectOption(`${eventId}:1:1`)
  await save.press('Enter')
  await expect(retry).toBeDisabled()
  await close.press('Enter')
  await expect(dialog).toHaveCount(0)
  await open.press('Enter')
  await expect(retry).toBeEnabled()
  await expect(draft).toHaveValue(note)
  await expect(roleField).toHaveValue(role)
  expect(attempts).toHaveLength(2)

  currentFile = copy
  await reread.press('Enter')
  await expect(dialog.getByRole('alert')).toContainText('Open the original data file, then read the saved week.')
  await expect(retry).toBeDisabled()
  expect(attempts).toHaveLength(2)
  currentFile = original
  await reread.press('Enter')
  await expect(retry).toBeEnabled()
  currentFile = copy
  await retry.press('Enter')
  await expect(dialog.getByRole('alert')).toContainText('The data file changed.')
  await expect(retry).toBeDisabled()
  // A's first request settles after the retry was refused by B.
  const committed = attempts[1]
  reviews.push({ operation_id: committed.operation_id, week_start: weekStart, revision: 1, saved_at: NOW,
    note: committed.note, feedback, previous_conditions: conditions, conditions: committed.conditions,
    tracking_revision: 2, tracking_snapshot: snapshot, applies_from: '2026-11-29' })
  tracking = { ...tracking, settings: { ...tracking.settings, revision: 2, conditions: committed.conditions } }
  currentFile = original
  await reread.press('Enter')
  const saved = dialog.getByRole('region', { name: 'Saved weekly reviews', exact: true })
  await expect(saved.getByText(note, { exact: true })).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'Saved reviews', exact: true })).toBeFocused()
  await expect(saved.locator('time[datetime="2026-11-26T09:30:00Z"]')).toBeVisible()
  const materials = saved.getByRole('button', { name: 'View material versions', exact: true })
  await materials.press('Enter')
  await expect(saved.getByText(material.cv_text, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await expect(materials).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  await open.press('Enter')
  expect(materialProofs).toEqual([original])
  expect(attempts[0].expected_event_revision).toBe(0)
  expect(attempts[1]).toMatchObject({ note, expected_event_revision: 1, expected_reflection_revision: 1, expected_tracking_revision: 1,
    event_id: eventId, conditions: { region: 'DE-BB', role } })
  expect(attempts[2]).toEqual(attempts[1])
  expect(attempts).toHaveLength(3)
  expect(reviews).toHaveLength(1)
  await dialog.getByRole('button', { name: 'Write another review', exact: true }).press('Enter')
  await draft.fill('Unsaved note only in the original workspace')
  await close.press('Enter')
  await expect(open).toBeFocused()
  currentFile = copy
  openedFile = copy
  await nav.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  await open.press('Enter')
  await expect(draft).toHaveValue('')
  await expect(feedbackChoice).toHaveValue('')
  await expect(region).toHaveValue('DE-BE')
  await expect(roleField).toHaveValue('')
  await expect(retry).toHaveCount(0)
  expect(unexpected).toEqual([])
})

async function openWeeklyDraft(browser, width, interviews = [], withoutFeedback = [], {
  locale, entry = 'Home', labels = {}, progress, upcoming, extraRoutes = {},
} = {}) {
  const { page } = browser
  const workspaceFile = 'a'.repeat(64)
  const weekStart = '2026-10-19'
  const conditions = { region: 'DE-BE', role: null }
  const source = { name: 'Synthetic operator', url: 'https://example.test/feed', reuse_basis: 'user-provided',
    license_url: null, attribution: null, posting_id_namespace: 'synthetic-test' }
  const cohort = { label: 'Synthetic observers', method_version: 'synthetic-1', country_code: 'DE' }
  const latest = { file_sha256: 'c'.repeat(64), observed_on: '2026-10-24', imported_at: '2026-10-24T10:00:00Z' }
  let settings = { revision: 1, state: 'active', conditions, source, cohort }
  const attempts = []
  const reviews = []
  let unavailable = false
  await page.setViewportSize({ width, height: 1000 })
  const workspace = await openWorkspace(browser, { workspaceFile, extraRoutes: {
    'GET /home/activity': route => route.fulfill({ headers: workspaceReceipt(workspaceFile), json: { events: [], recording_started_at: null } }),
    'GET /home/weekly-review': (route, request) => {
      expect(request.headers()[EXPECTED_FILE]).toBe(workspaceFile)
      const week = new URL(request.url()).searchParams.get('week_start')
      if (unavailable) {
        unavailable = false
        return route.fulfill({ status: 503, headers: workspaceReceipt(workspaceFile), json: { detail: 'Unreachable in this test' } })
      }
      return route.fulfill({ headers: workspaceReceipt(workspaceFile), json: {
        week_start: week, week_revision: reviews.length, interviews: week === weekStart ? interviews : [],
        interviews_without_feedback: week === weekStart ? withoutFeedback : [],
        progress: week === weekStart ? progress : undefined,
        upcoming, reviews, tracking: { settings, latest },
      } })
    },
    'POST /home/weekly-review': (route, request) => {
      expect(request.headers()[EXPECTED_FILE]).toBe(workspaceFile)
      expect(new URL(request.url()).searchParams.get('week_start')).toBe(weekStart)
      const body = request.postDataJSON()
      expect(body.expected_tracking_revision).toBe(settings.revision)
      expect(body.expected_tracking_file_sha256).toBe(latest.file_sha256)
      attempts.push(body)
      const previous = settings.conditions
      const changed = body.conditions.region !== previous.region || body.conditions.role !== previous.role
      settings = { ...settings, conditions: body.conditions, revision: settings.revision + Number(changed) }
      const review = {
        operation_id: body.operation_id, week_start: weekStart, revision: reviews.length + 1, saved_at: NOW, note: body.note,
        feedback: interviews.find(item => item.event.event_id === body.event_id) ?? null,
        previous_conditions: previous, conditions: settings.conditions, tracking_revision: settings.revision,
        tracking_snapshot: latest, applies_from: '2026-11-29',
      }
      reviews.unshift(review)
      return route.fulfill({ headers: workspaceReceipt(workspaceFile), json: review })
    },
    ...extraRoutes,
  } })
  if (locale) await page.locator('.app-shell__language').selectOption(locale)
  if (entry === 'Activity') await page.getByRole('button', { name: labels.activity, exact: true }).press('Enter')
  const open = page.getByRole('button', { name: labels[entry] ?? 'Review the week', exact: true })
  const dialog = page.getByRole('dialog', { name: labels.dialog ?? 'Weekly review', exact: true })
  const note = dialog.getByRole('textbox', { name: labels.note ?? 'Review note', exact: true })
  await open.press('Enter')
  await dialog.getByLabel(labels.week ?? 'Week starting Monday', { exact: true }).fill(weekStart)
  const openWeek = dialog.getByRole('button', { name: labels.openWeek ?? 'Open review week', exact: true })
  await expect(openWeek).toBeEnabled()
  await openWeek.press('Enter')
  await expect(dialog.locator(`time[datetime="${weekStart}"]`)).toBeVisible()
  await expect(note).toBeVisible()
  return {
    ...workspace, open, dialog, attempts, note,
    failNextRead: () => { unavailable = true },
    changeTracking: next => { settings = { ...settings, conditions: next, revision: settings.revision + 1 } },
    region: dialog.getByLabel('Next-week region', { exact: true }),
    role: dialog.getByLabel('Next-week role', { exact: true }),
    save: dialog.getByRole('button', { name: labels.save ?? 'Save review and apply conditions', exact: true }),
    close: dialog.getByRole('button', { name: 'Close weekly review', exact: true }),
  }
}

for (const { width, locale, entry, labels } of [
  { width: 1440, locale: 'de', entry: 'Home', labels: {
    Home: 'Wochenrückblick', Activity: 'Woche auswerten', home: 'Übersicht', activity: 'Aktivitäten',
    dialog: 'Wochenrückblick', week: 'Woche ab Montag', openWeek: 'Woche öffnen', saved: 'Gespeicherte Rückblicke',
    empty: 'Für diese Woche wurde noch kein Rückblick gespeichert.', interviews: 'Für diese Woche sind keine Gespräche verknüpft.',
    refresh: 'Wochenrückblick aktualisieren', retry: 'Gespeicherte Woche lesen', error: 'Der Wochenrückblick konnte nicht geladen werden. Versuche es erneut.',
    note: 'Rückblick-Notiz', save: 'Rückblick speichern und Suchkriterien anwenden', dates: ['19. Okt. 2026', '25. Okt. 2026'],
    progress: 'Fortschritt dieser Woche', milestones: ['Stelle gespeichert', 'Bewerbung abgeschickt', 'Vorstellungsgespräch geplant'],
    recordDialog: 'Suchergebnis', back: 'Zurück zum Wochenrückblick', upcoming: 'Anstehende Fristen und Gespräche',
    agenda: ['Bewerbungsfrist', 'Vorstellungsgespräch'], next: 'Nächstes Vorstellungsgespräch vorbereiten',
    openInterview: 'Gespeichertes Gespräch öffnen', interviewDialog: 'Gespeichertes Vorstellungsgespräch',
  } },
  { width: 900, locale: 'fr', entry: 'Activity', labels: {
    Home: 'Bilan de la semaine', Activity: 'Faire le bilan de la semaine', home: 'Accueil', activity: 'Activité',
    dialog: 'Bilan de la semaine', week: 'Semaine à partir du lundi', openWeek: 'Ouvrir la semaine', saved: 'Bilans enregistrés',
    empty: 'Aucun bilan enregistré pour cette semaine.', interviews: 'Aucun entretien associé cette semaine.',
    refresh: 'Actualiser le bilan', retry: 'Relire la semaine enregistrée', error: 'Impossible de charger le bilan de la semaine. Réessayez.',
    note: 'Note du bilan', save: 'Enregistrer le bilan et appliquer les critères', dates: ['19 oct. 2026', '25 oct. 2026'],
    progress: 'Avancement de la semaine', milestones: ['Offre enregistrée', 'Candidature envoyée', 'Entretien planifié'],
    recordDialog: 'Résultat de recherche', back: 'Revenir au bilan de la semaine', upcoming: 'Échéances et entretiens à venir',
    agenda: ['Date limite de candidature', 'Entretien'], next: 'Préparer le prochain entretien',
    openInterview: 'Ouvrir l’entretien enregistré', interviewDialog: 'Entretien enregistré',
  } },
]) {
  test(`B1 weekly progress opens the same application in ${locale} at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const company = 'Synthetische Stadtwerke'
    const eventId = 'a0000000-0000-4000-8000-000000000070'
    const milestones = [
      ['card', CARD_KEY, '2026-10-20', null],
      ['application', APPLICATION_ID, '2026-10-21', null],
      ['event', eventId, '2026-10-22', APPLICATION_ID],
    ]
    const progress = milestones.map(([kind, record_id, on, interview_application_id]) => ({
      kind, record_id, on, interview_application_id, card_key: CARD_KEY, title: JOB, company,
    }))
    const upcoming = [{ ...progress[0], on: '2026-11-30' }, { ...progress[2], on: '2026-12-01' }]
    const detailReads = []
    const { dialog, attempts, unexpected } = await openWeeklyDraft({ page, context, baseURL }, width, [], [], {
      locale, entry, labels, progress, upcoming, extraRoutes: {
        [`GET /search/records/application/${APPLICATION_ID}`]: (route, request) => {
          detailReads.push(request.headers()[EXPECTED_FILE])
          return route.fulfill({ headers: workspaceReceipt('a'.repeat(64)), json: {
            type: 'application', id: APPLICATION_ID, title: JOB, source: 'Home', fields: [], card_key: CARD_KEY, card_missing: false,
          } })
        },
        [`GET /search/records/event/${eventId}`]: (route, request) => {
          detailReads.push(request.headers()[EXPECTED_FILE])
          return route.fulfill({ headers: workspaceReceipt('a'.repeat(64)), json: {
            type: 'event', id: eventId, title: FIRST, source: 'Home',
            fields: [{ label: 'Starts at', value: '2026-12-01T09:00:00Z' }], card_key: CARD_KEY, card_missing: false,
            interview: { application_id: APPLICATION_ID, applied_on: '2026-10-21', has_saved_reflection: false },
          } })
        },
      },
    })
    const section = dialog.getByRole('region', { name: labels.progress, exact: true })
    const next = dialog.getByRole('region', { name: labels.next, exact: true })
    const agenda = dialog.getByRole('region', { name: labels.upcoming, exact: true })
    await expect(agenda.locator('li strong')).toHaveText(labels.agenda)
    await expect(agenda.locator('[data-urgent]')).toHaveText(labels.agenda[0])
    await expect(section.locator('li strong')).toHaveText(labels.milestones)
    await expect(section.locator('li time')).toHaveCount(3)
    await expect(section.getByText(company, { exact: true })).toHaveCount(3)
    const application = section.getByRole('button', { name: `${labels.milestones[1]} · ${JOB}`, exact: true })
    expect(detailReads).toHaveLength(0)
    await section.scrollIntoViewIfNeeded()
    await expect(next).toBeInViewport({ ratio: 1 })
    await expect(agenda).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath('weekly-progress.png'), animations: 'disabled' })
    await application.press('Enter')
    const detail = page.getByRole('dialog', { name: labels.recordDialog, exact: true })
    await expect(detail.getByRole('heading', { name: JOB, exact: true })).toBeVisible()
    await expect(detail.getByRole('button', { name: labels.back, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(application).toBeFocused()
    const openInterview = next.getByRole('button', { name: labels.openInterview, exact: true })
    await openInterview.press('Enter')
    await expect(page.getByRole('dialog', { name: labels.interviewDialog, exact: true })
      .getByRole('heading', { name: FIRST, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(openInterview).toBeFocused()
    expect(detailReads).toEqual(['a'.repeat(64), 'a'.repeat(64)])
    expect(attempts).toEqual([])
    expect(unexpected).toEqual([])
  })

  test(`Weekly review localizes the ${entry} journey in ${locale} at ${width}×1000`, async ({ page, context, baseURL }) => {
    const { open, dialog, note, save, attempts, failNextRead, unexpected } = await openWeeklyDraft(
      { page, context, baseURL }, width, [], [], { locale, entry, labels })
    await expect(dialog.getByText(labels.empty, { exact: true })).toBeVisible()
    await expect(dialog.getByText(labels.interviews, { exact: true })).toBeVisible()
    for (const [index, date] of ['2026-10-19', '2026-10-25'].entries()) {
      await expect(dialog.locator(`time[datetime="${date}"]`)).toHaveText(labels.dates[index])
    }
    const reflection = '复盘｜Nach dem Gespräch: Rückfrage zur S-Bahn.'
    await note.fill(reflection)
    failNextRead()
    await dialog.getByRole('button', { name: labels.refresh, exact: true }).press('Enter')
    await expect(dialog.getByRole('alert')).toContainText(labels.error)
    await dialog.getByRole('button', { name: labels.retry, exact: true }).press('Enter')
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await expect(note).toHaveValue(reflection)
    await expect(save).toBeEnabled()
    await save.press('Enter')
    await expect(dialog.getByRole('heading', { name: labels.saved, exact: true })).toBeFocused()
    expect(attempts.map(attempt => attempt.note)).toEqual([reflection])
    await page.keyboard.press('Escape')
    await expect(open).toBeFocused()

    const alternate = entry === 'Home' ? 'Activity' : 'Home'
    await page.getByRole('button', { name: labels[alternate.toLowerCase()], exact: true }).press('Enter')
    await page.getByRole('button', { name: labels[alternate], exact: true }).press('Enter')
    await expect(dialog.getByText(reflection, { exact: true })).toBeVisible()
    expect(attempts).toHaveLength(1)
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R057-21 requires an explicit choice after a same-field tracking edit at ${width}×1000`, async ({ page, context, baseURL }) => {
    const { open, dialog, note, region, role, save, close, nav, attempts, changeTracking, unexpected, diagnostics } =
      await openWeeklyDraft({ page, context, baseURL }, width)
    await expect(region).toHaveValue('DE-BE')
    const editedNote = 'Keep the reflection from this past week.'
    await note.fill(editedNote)
    await close.press('Enter')
    await expect(dialog).toHaveCount(0)

    changeTracking({ region: 'DE-HH', role: 'Rail traffic' })
    await nav.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    await open.press('Enter')
    await expect(note).toHaveValue(editedNote)
    await expect(region).toHaveValue('DE-HH')
    await expect(role).toHaveValue('Rail traffic')
    await save.press('Enter')
    const saved = dialog.getByRole('region', { name: 'Saved weekly reviews' })
    await expect(saved.getByText(editedNote, { exact: true })).toBeVisible()
    expect(attempts).toHaveLength(1)
    expect(attempts[0]).toMatchObject({ expected_tracking_revision: 2, note: editedNote,
      conditions: { region: 'DE-HH', role: 'Rail traffic' } })

    await dialog.getByRole('button', { name: 'Write another review', exact: true }).press('Enter')
    await note.fill('Keep this explicit location change.')
    await region.selectOption('DE-BB')
    await close.press('Enter')
    await expect(dialog).toHaveCount(0)
    changeTracking({ region: 'DE-NI', role: 'Signal maintenance' })
    await open.press('Enter')
    await expect(region).toHaveValue('DE-BB')
    await expect(role).toHaveValue('Signal maintenance')
    await expect(dialog.getByRole('alert')).toHaveText(/saved region changed to Niedersachsen.*draft says Brandenburg/s)
    await expect(save).toBeDisabled()
    expect(attempts).toHaveLength(1)
    await dialog.getByRole('button', { name: 'Keep my region', exact: true }).press('Enter')
    await expect(save).toBeEnabled()
    await save.press('Enter')
    await expect(saved.getByText('Keep this explicit location change.', { exact: true })).toBeVisible()
    expect(attempts[1]).toMatchObject({ expected_tracking_revision: 3, conditions: { region: 'DE-BB', role: 'Signal maintenance' } })

    await dialog.getByRole('button', { name: 'Write another review', exact: true }).press('Enter')
    await note.fill('Preserve the more recent role.')
    await role.fill('Data reporting')
    changeTracking({ region: 'DE-BB', role: 'Track safety' })
    await dialog.getByRole('button', { name: 'Refresh weekly review', exact: true }).press('Enter')
    await expect(dialog.getByRole('alert')).toHaveText(/saved role changed to Track safety.*draft says Data reporting/s)
    await expect(save).toBeDisabled()
    await dialog.getByRole('button', { name: 'Use saved role', exact: true }).press('Enter')
    await expect(role).toHaveValue('Track safety')
    await save.press('Enter')
    await expect(saved.getByText('Preserve the more recent role.', { exact: true })).toBeVisible()
    expect(attempts[2]).toMatchObject({ expected_tracking_revision: 5, conditions: { region: 'DE-BB', role: 'Track safety' } })
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })

  test(`R056-23 weekly review distinguishes Berlin fall-back, cancelled and unreviewed sessions at ${width}×1000`, async ({ page, context, baseURL }) => {
    const applicationProof = { application_id: APPLICATION_ID, card_key: CARD_KEY, applied_on: '2026-10-15',
      cv_version: null, cover_letter_version: null, has_cv_text: false, has_cover_letter_text: false, assessment: null }
    const interviews = ['2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z'].map((startsAt, index) => ({
      event: interview(FIRST, `a0000000-0000-4000-8000-00000000006${index}`, startsAt).event,
      reflection: { text: `Feedback for the ${index ? 'second' : 'first'} session.`, revision: 1 },
      application: applicationProof,
    }))
    interviews.push({ ...interviews[1], event: { ...interviews[1].event,
      event_id: 'a0000000-0000-4000-8000-000000000062', revision: 1, cancelled: true },
    reflection: { text: 'Feedback from the cancelled session.', revision: 1 } })
    const otherAtSameTime = interview(FIRST.replace(' ', '  '), 'a0000000-0000-4000-8000-000000000063',
      '2026-10-25T01:30:00Z').event
    interviews.push({ event: otherAtSameTime, reflection: { text: 'Feedback from the other interview.', revision: 1 },
      application: applicationProof })
    const withoutFeedback = { event: interview(FIRST.replace(' ', '\t'), 'a0000000-0000-4000-8000-000000000064',
      '2026-10-25T01:30:00Z').event,
      application: applicationProof }
    const { dialog, note, save, attempts, unexpected, diagnostics } = await openWeeklyDraft(
      { page, context, baseURL }, width, interviews, [withoutFeedback],
    )
    const options = dialog.getByRole('combobox', { name: 'Interview feedback (optional)' })
    await expect(options.getByRole('option')).toHaveCount(5)
    const labels = await options.getByRole('option').allTextContents()
    expect(labels[1]).toMatch(/02:30.*GMT\+2/)
    expect(labels[2]).toContain(`Interview reference ${interviews[1].event.event_id}`)
    expect(labels[3]).toMatch(/02:30.*GMT\+1.*Cancelled/)
    expect(labels[4]).toContain(`Interview reference ${otherAtSameTime.event_id}`)
    const cards = dialog.getByRole('region', { name: 'Interview feedback for this week' }).getByRole('article')
    await expect(cards.nth(0).locator('time').first()).toHaveText(/02:30.*GMT\+2/)
    await expect(cards.nth(1).getByRole('button', { name: 'Open saved interview', exact: true }))
      .toHaveAccessibleDescription(new RegExp(`02:30 GMT\\+1.*Interview reference ${interviews[1].event.event_id}`))
    await expect(cards.nth(2).getByRole('button', { name: 'Open saved interview', exact: true }))
      .toHaveAccessibleDescription(/02:30.*GMT\+1.*Cancelled/)
    await expect(cards.nth(3).getByRole('button', { name: 'Open saved interview', exact: true }))
      .toHaveAccessibleDescription(new RegExp(`Interview reference ${otherAtSameTime.event_id}`))
    await expect(cards.nth(4).getByText('No feedback saved for this interview.')).toBeVisible()
    await expect(cards.nth(4).getByRole('button', { name: 'Open original application', exact: true }))
      .toHaveAccessibleDescription(new RegExp(`Interview reference ${withoutFeedback.event.event_id}`))
    await options.selectOption(`${otherAtSameTime.event_id}:0:1`)
    await note.fill('Keep the feedback from the other interview at the same time.')
    await save.press('Enter')
    const saved = dialog.getByRole('region', { name: 'Saved weekly reviews' })
    await expect(saved.locator('time[datetime="2026-10-25T01:30:00Z"]')).toHaveText(/02:30.*GMT\+1/)
    await expect(saved.getByRole('button', { name: 'Open saved interview', exact: true }))
      .toHaveAccessibleDescription(new RegExp(`Interview reference ${otherAtSameTime.event_id}`))
    expect(attempts).toHaveLength(1)
    expect(attempts[0].event_id).toBe(otherAtSameTime.event_id)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })

  test(`R058-41 Escape closes only the saved decision task from weekly feedback at ${width}×1000`,
    async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height: 1000 })
      if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
      const file = 'a'.repeat(64)
      const weekStart = '2026-10-19'
      const event = interview(FIRST, 'a0000000-0000-4000-8000-000000000065', '2026-10-25T01:30:00Z').event
      const assessment = { match_id: 'a0000000-0000-4000-8000-000000000066', revision: 1 }
      const applicationProof = { application_id: APPLICATION_ID, card_key: CARD_KEY, applied_on: '2026-10-15',
        cv_version: null, cover_letter_version: null, has_cv_text: false, has_cover_letter_text: false, assessment }
      const capturedAt = '2026-10-12T09:30:00Z'
      const id = 'a0000000-0000-4000-8000-000000000067'
      const taskTitle = 'Follow up on the railway planning job'
      const decision = {
        decision_id: id, reference: { ...assessment, card_key: CARD_KEY, version: 1, title: JOB, company: null },
        related: { revision: 1, version: 1, match_id: 'a0000000-0000-4000-8000-000000000068',
          card_key: otherApplication.card_key, title: 'Regional research internship', company: null },
        chosen_side: 'reference', action: 'follow_up', reason: 'Clarify which accessibility data is available.',
        revisit_on: '2026-10-26', captured_at: capturedAt,
        basis: { profile_revision: 1, goal_revision: 1, rule_revision: 'test' },
        source: { kind: 'card', source_urls: [], published_on: null, observed_on: null,
          publisher: null, publisher_url: null, file_sha256: null, posting_id: null },
        task: { task_id: id, title: taskTitle, due_on: '2026-10-26', created_at: capturedAt, completed_at: null },
      }
      const reads = []
      const { unexpected, diagnostics } = await openWorkspace({ page, context, baseURL }, {
        workspaceFile: file, initialPage: width === 1440 ? 'Home' : 'Activity',
        extraRoutes: {
          'GET /home/activity': route => route.fulfill({ headers: workspaceReceipt(file),
            json: { events: [], recording_started_at: null } }),
          'GET /home/weekly-review': (route, request) => {
            const week = new URL(request.url()).searchParams.get('week_start')
            const hasFeedback = week === weekStart
            return route.fulfill({ headers: workspaceReceipt(file), json: {
              week_start: week, week_revision: 0, reviews: [], tracking: null,
              interviews: hasFeedback ? [{ event, application: applicationProof,
                reflection: { text: 'Discussion of accessible timetables.', revision: 1 } }] : [],
              interview_decisions: hasFeedback ? { [`${event.event_id}:0`]: [decision] } : {},
            } })
          },
          [`GET /search/records/task/${id}`]: (route, request) => {
            reads.push(request.headers()[EXPECTED_FILE])
            return route.fulfill({ headers: workspaceReceipt(file), json: {
              type: 'task', id, title: taskTitle, source: 'Home', fields: [{ label: 'Due', value: '2026-10-26' }],
              card_missing: false, card_key: null,
            } })
          },
        },
      })
      const open = page.getByRole('button', { name: 'Review the week', exact: true })
      await open.press('Enter')
      const review = page.getByRole('dialog', { name: 'Weekly review', exact: true })
      await review.getByLabel('Week starting Monday').fill(weekStart)
      await review.getByRole('button', { name: 'Open review week', exact: true }).press('Enter')
      const feedback = review.getByRole('article', { name: FIRST })
      await feedback.getByText(/^Follow up · Saved card ·/).press('Enter')
      const trigger = feedback.getByRole('button', { name: 'Open saved Home task', exact: true })
      await trigger.press('Enter')
      const task = page.getByRole('dialog', { name: 'Search record', exact: true })
      await expect(task.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(task).toHaveCount(0)
      await expect(review).toBeVisible()
      await expect(feedback.getByText(decision.reason, { exact: true })).toBeVisible()
      await expect(trigger).toBeFocused()
      await expect(trigger).toBeInViewport()
      await page.keyboard.press('Escape')
      await expect(review).toHaveCount(0)
      await expect(open).toBeFocused()
      expect(reads).toEqual([file])
      expect(unexpected).toEqual([])
      expect(diagnostics).toEqual([])
    })
}

for (const width of [1440, 900]) {
  test(`NS-15 keeps interview sessions and notes in the verified original application at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const fileA = 'a'.repeat(64)
    const fileB = 'b'.repeat(64)
    const eventId = 'a0000000-0000-4000-8000-000000000056'
    const secondId = 'a0000000-0000-4000-8000-000000000057'
    const originalDate = '2026-11-30T13:20:00.000Z'
    const copiedDate = '2026-12-08T15:05:00.000Z'
    const copiedTitle = 'Nur in der Kopie gespeichertes zweites Gespräch (DEMO)'
    const copiedPreparation = 'Nur in der Kopie gespeicherte Vorbereitung (DEMO)'
    const originalReflection = 'Auswertung des Gesprächs im ursprünglichen Arbeitsbereich (DEMO)'
    const preparationDraft = 'Neue Vorbereitung aus dem ursprünglichen Anwendungsentwurf (DEMO)'
    const original = {
      ...interview(FIRST, eventId, originalDate, { text: FIRST_NOTES, revision: 2 }),
      reflection: { text: originalReflection, revision: 4 },
    }
    const copy = [
      { ...interview(FIRST, eventId, copiedDate, { text: copiedPreparation, revision: 2 }),
        reflection: { text: '', revision: 5 } },
      interview(copiedTitle, secondId, copiedDate, { text: copiedPreparation, revision: 3 }),
    ]
    const copiedBefore = structuredClone(copy)
    const activity = { event_id: 'a0000000-0000-4000-8000-000000000059',
      kind: 'application_recorded', occurred_at: NOW, card_key: CARD_KEY, subject_key: `application_recorded:${APPLICATION_ID}` }
    const prep = `${prepPath(eventId)}/workspace-save`
    const reflect = `${reflectionPath(eventId)}/workspace-save`
    const reads = []
    const writes = []
    let currentFile = fileA
    const changedFile = route => route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
    const writeNote = kind => (route, request) => {
      const file = request.headers()[EXPECTED_FILE]
      const body = request.postDataJSON()
      writes.push({ kind, file, currentFile, body })
      if (currentFile !== file) return changedFile(route)
      expect(file).toBe(fileA)
      expect(body.expected_revision).toBe(original[kind].revision)
      const saved = { text: body.text, revision: body.expected_revision + 1 }
      original[kind] = saved
      if (kind === 'reflection') return route.fulfill({ status: 502, json: { detail: 'synthetic lost save receipt' } })
      return route.fulfill({ headers: workspaceReceipt(fileA),
        json: { application_id: APPLICATION_ID, event_id: eventId, ...saved } })
    }
    const { row, unexpected, calls, diagnostics } = await openWorkspace({ page, context, baseURL }, {
      workspaceFile: fileA, initialPage: 'Activity',
      extraRoutes: {
        'GET /home/activity': route => route.fulfill({ headers: workspaceReceipt(fileA), json: {
          events: [activity], recording_started_at: NOW,
          linked_jobs: [{ card_key: CARD_KEY, card_title: JOB, card_missing: false }],
          application_statuses: [{ ...application, event_id: activity.event_id }],
        } }),
        [`GET ${INTERVIEWS}`]: (route, request) => {
          const file = request.headers()[EXPECTED_FILE]
          reads.push({ file, currentFile })
          if (width === 1440 && file === fileA && currentFile === fileB) return changedFile(route)
          return route.fulfill({ headers: workspaceReceipt(currentFile), json: {
            application_id: APPLICATION_ID, interviews: currentFile === fileA ? [original] : copy,
          } })
        },
        [`PUT ${prep}`]: writeNote('preparation'),
        [`PUT ${reflect}`]: writeNote('reflection'),
      },
    })
    await page.getByRole('button', { name: 'Open application', exact: true }).press('Enter')
    await expect(row.getByRole('button', { name: 'View application activity', exact: true })).toBeFocused()
    expect(reads).toEqual([])
    const interviews = row.locator('details.application-interviews')
    const sessionSummary = sessionToggle(interviews, FIRST)
    const sessions = interviews.getByRole('list', { name: 'Saved interview sessions' })
    const copyDate = interviews.locator(`time[datetime="${copiedDate}"]`)
    const expectNoCopy = async () => {
      await expect(copyDate).toHaveCount(0)
      await expect(interviews.getByText(copiedTitle, { exact: true })).toHaveCount(0)
      await expect(interviews.getByText(copiedPreparation, { exact: true })).toHaveCount(0)
    }

    currentFile = fileB
    await interviews.getByText('Interview sessions', { exact: true }).press('Enter')
    const retryList = interviews.getByRole('button', { name: 'Retry loading interviews', exact: true })
    await expect(interviews.getByRole('alert')).toContainText('Open the original data file, then retry.')
    await expect(sessions).toHaveCount(0)
    await expectNoCopy()
    expect(reads).toEqual([{ file: fileA, currentFile: fileB }])

    currentFile = fileA
    await retryList.press('Enter')
    await expect(sessionSummary).toBeVisible()
    await expect(sessions.locator(`time[datetime="${originalDate}"]`)).toBeVisible()
    await sessionSummary.press('Enter')
    const session = sessionSummary.locator('..')
    async function attemptFromCopy(kind, notes, draft, revision) {
      const form = session.getByRole('form', { name: `Interview ${kind}`, exact: true })
      const save = form.getByRole('button', { name: `Save ${kind}`, exact: true })
      const read = form.getByRole('button', { name: `Read saved ${kind}`, exact: true })
      const savedRevision = form.getByText(`Saved version ${revision}`, { exact: true })
      await notes.fill(draft)
      currentFile = fileB
      await save.press('Enter')
      await expect(form.getByRole('alert')).toContainText('Open the original data file to load the saved note.')
      await expect(read).toBeEnabled()
      await expect(save).toBeDisabled()
      await expect(notes).toHaveValue(draft)
      await expect(savedRevision).toBeVisible()
      await read.press('Enter')
      await expect(form.getByRole('alert')).toContainText(/your draft is still here/i)
      await expect(save).toBeDisabled()
      await expect(notes).toHaveValue(draft)
      await expect(savedRevision).toBeVisible()
      await expectNoCopy()

      currentFile = fileA
      await read.press('Enter')
      await expect(form.getByRole('status')).toContainText(`Saved ${kind} read.`)
      await expect(notes).toHaveValue(draft)
      await expect(notes).toBeFocused()
      await expect(save).toBeEnabled()
      return { form, save, read }
    }

    const preparation = session.getByRole('textbox', { name: 'Preparation notes', exact: true })
    await expect(preparation).toHaveValue(FIRST_NOTES)
    const prepared = await attemptFromCopy('preparation', preparation, preparationDraft, 2)
    expect(original.preparation).toEqual({ text: FIRST_NOTES, revision: 2 })
    await prepared.save.press('Enter')
    await expect(prepared.form.getByRole('status')).toHaveText('Preparation saved.')
    await expect(prepared.form.getByText('Saved version 3', { exact: true })).toBeVisible()
    expect(original.preparation).toEqual({ text: preparationDraft, revision: 3 })

    const reflectionOpener = session.getByRole('button', { name: 'Reflect on interview', exact: true })
    await reflectionOpener.press('Enter')
    const reflection = session.getByRole('textbox', { name: 'Reflection notes', exact: true })
    await expect(reflection).toBeFocused()
    await expect(reflection).toHaveValue(originalReflection)
    const reflected = await attemptFromCopy('reflection', reflection, '', 4)
    expect(original.reflection).toEqual({ text: originalReflection, revision: 4 })
    await reflected.save.press('Enter')
    await expect(reflected.read).toBeEnabled()
    await expect(reflected.form.getByRole('alert')).toContainText('Could not confirm this save.')
    expect(original.reflection).toEqual({ text: '', revision: 5 })

    currentFile = fileB
    await reflected.read.press('Enter')
    await expect(reflected.form.getByRole('alert')).toContainText(/your draft is still here/i)
    await expect(reflected.form.getByText('Saved version 4', { exact: true })).toBeVisible()
    await expect(reflection).toHaveValue('')
    await expect(reflected.save).toBeDisabled()

    currentFile = fileA
    await reflected.read.press('Enter')
    await expect(reflected.form.getByRole('status')).toHaveText('Saved reflection matches the draft.')
    await expect(reflected.form.getByText('Saved version 5', { exact: true })).toBeVisible()
    await expect(reflection).toBeFocused()
    await expect(reflection).toHaveValue('')
    await expect(reflected.read).toHaveCount(0)
    await expect(reflected.save).toBeDisabled()
    await page.screenshot({ path: testInfo.outputPath('verified-original-interview-notes.png'), animations: 'disabled' })
    await reflection.press('Escape')
    await expect(reflectionOpener).toBeFocused()
    await reflectionOpener.press('Enter')
    await reflected.form.getByRole('button', { name: 'Return to application', exact: true }).press('Enter')
    await expect(row.getByText(JOB, { exact: true })).toBeFocused()

    expect(reads).toEqual([fileB, fileA, fileB, fileA, fileB, fileA, fileB, fileA].map(active => ({ file: fileA, currentFile: active })))
    expect(writes).toEqual([
      { kind: 'preparation', file: fileA, currentFile: fileB, body: { text: preparationDraft, expected_revision: 2 } },
      { kind: 'preparation', file: fileA, currentFile: fileA, body: { text: preparationDraft, expected_revision: 2 } },
      { kind: 'reflection', file: fileA, currentFile: fileB, body: { text: '', expected_revision: 4 } },
      { kind: 'reflection', file: fileA, currentFile: fileA, body: { text: '', expected_revision: 4 } },
    ])
    expect(calls.filter(call => call.startsWith('PUT '))).toEqual([`PUT ${prep}`, `PUT ${prep}`, `PUT ${reflect}`, `PUT ${reflect}`])
    expect(copy).toEqual(copiedBefore)
    expect(unexpected).toEqual([])
    expect(diagnostics.filter(entry => entry.type === 'pageerror')).toEqual([])
  })
}

test('Home schedules independent application-linked interview sessions and preparation at 1440×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const { nav, home, history, row, calls, writes, unexpected, diagnostics, interviewReads } = await openWorkspace({ page, context, baseURL }, {
    maySchedule: true, lostCreateTitle: SECOND,
  })
  await expect(history.getByText('Applications (2)', { exact: true })).toBeVisible()
  expect(interviewReads()).toEqual([])
  await openInterviewSessions(history, row)
  await expect.poll(() => interviewReads()).toEqual([`GET ${INTERVIEWS}`])
  const schedule = row.getByRole('button', { name: 'Schedule interview', exact: true })
  const form = page.getByRole('form', { name: 'Add event', exact: true })
  const eventTitle = form.getByLabel('Event title', { exact: true })
  const dates = [
    { title: FIRST, local: '2026-11-30T14:20', utc: '2026-11-30T13:20:00.000Z' },
    { title: SECOND, local: '2026-12-22T16:05', utc: '2026-12-22T15:05:00.000Z' },
  ]
  const expectedWrites = []
  for (const { title, local, utc } of dates) {
    await expect(schedule).toBeEnabled()
    await schedule.press('Enter')
    await expect(eventTitle).toBeFocused()
    await expect(form).toContainText('Original application')
    await expect(form).toContainText(JOB)
    await expect(form.getByRole('combobox', { name: 'Event type', exact: true })).toHaveCount(0)
    await expect(form.getByRole('button', { name: /(?:Link|Change linked) (?:saved )?job/i })).toHaveCount(0)
    const start = form.getByLabel('Starts (local time)', { exact: true })
    await expect(start).toHaveValue('')
    await expect(form.getByLabel('Ends (optional)', { exact: true })).toHaveValue('')
    await eventTitle.fill(title)
    await start.fill(local)
    expect(writes).toEqual(expectedWrites)
    await form.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
    expectedWrites.push({ key: `POST ${EVENTS}`, body: { event_id: expect.stringMatching(UUID), application_id: APPLICATION_ID,
      card_key: CARD_KEY, title, starts_at: utc, ends_at: null, cancelled: false, kind: 'interview' } })
    if (title === SECOND) {
      const check = form.getByRole('button', { name: 'Refresh to check', exact: true })
      await expect(check).toBeEnabled()
      await expect(eventTitle).toHaveValue(title)
      await expect(start).toHaveValue(local)
      await expect(form.getByRole('button', { name: 'Retry same request', exact: true })).toBeDisabled()
      await expect(sessionTitle(row, title)).toHaveCount(0)
      expect(writes).toEqual(expectedWrites)
      const readback = page.waitForRequest(request => request.method() === 'GET' && request.url() === `${API}${INTERVIEWS}`)
      await check.press('Enter')
      await readback
      await expect(row.getByText('This interview was changed after it was scheduled.', { exact: true })).toBeVisible()
    }
    await expect(form).toHaveCount(0)
    await expect(sessionTitle(row, title === SECOND ? SECOND_RESCHEDULED : title)).toBeVisible()
    expect(writes).toEqual(expectedWrites)
  }
  const [firstEvent, secondEvent] = writes.map(write => write.body.event_id)
  expect(firstEvent).not.toBe(secondEvent)
  const upcoming = page.getByRole('region', { name: 'Upcoming', exact: true })
  await expect(upcoming.getByText(FIRST, { exact: true })).toBeVisible()
  await expect(upcoming.getByText(SECOND_RESCHEDULED, { exact: true })).toHaveCount(0)
  await expect(sessionTitle(row, FIRST)).toBeVisible()
  await expect(sessionTitle(row, SECOND_RESCHEDULED)).toBeVisible()

  for (const [title, notes, eventId] of [[FIRST, FIRST_NOTES, firstEvent], [SECOND_RESCHEDULED, SECOND_NOTES, secondEvent]]) {
    await sessionToggle(row, title).press('Enter')
    const preparationForm = row.getByRole('form', { name: 'Interview preparation', exact: true })
    const preparation = preparationForm.getByRole('textbox', { name: 'Preparation notes', exact: true })
    await expect(preparation).toHaveValue('')
    await preparation.fill(notes)
    expect(writes).toEqual(expectedWrites)
    await preparationForm.getByRole('button', { name: 'Save preparation', exact: true }).press('Enter')
    expectedWrites.push({ key: `PUT ${prepPath(eventId)}`, body: { text: notes, expected_revision: 0 } })
    await expect.poll(() => writes).toEqual(expectedWrites)
    await expect(preparationForm.getByRole('status')).toHaveText('Preparation saved.')
    await expect(preparation).toHaveValue(notes)
    await sessionToggle(row, title).press('Enter')
  }
  await row.scrollIntoViewIfNeeded()
  expect(await page.getByRole('main').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('linked-interview-sessions-desktop.png'), animations: 'disabled' })

  await nav.getByRole('button', { name: 'Import posting', exact: true }).press('Enter')
  await home.press('Enter')
  const readsBeforeReentry = interviewReads().length
  await openInterviewSessions(history, row)
  await expect.poll(() => interviewReads().length).toBe(readsBeforeReentry + 1)
  for (const [title, notes] of [[FIRST, FIRST_NOTES], [SECOND_RESCHEDULED, SECOND_NOTES]]) {
    await sessionToggle(row, title).press('Enter')
    await expect(row.getByRole('textbox', { name: 'Preparation notes', exact: true })).toHaveValue(notes)
    await sessionToggle(row, title).press('Enter')
  }
  expect(calls.filter(key => key.endsWith('/interviews')).every(key => key === `GET ${INTERVIEWS}`)).toBe(true)
  expect(writes).toEqual(expectedWrites)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([{ type: 'error', url: `${API}${EVENTS}`, text: expect.stringContaining('502') }])
})

for (const width of [1440, 900]) {
  test(`R053-02 Home confirms the original interview creation after a later cancellation at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const originalFile = 'a'.repeat(64)
    const copyFile = 'b'.repeat(64)
    const eventId = 'a0000000-0000-4000-8000-000000000059'
    const markedTime = '2026-12-01T09:00:00.000Z'
    const copy = interview(SECOND, eventId, '2026-12-02T10:00:00.000Z')
    const activity = { event_id: 'a0000000-0000-4000-8000-00000000005a', kind: 'application_recorded', occurred_at: NOW,
      card_key: CARD_KEY, subject_key: `application_recorded:${APPLICATION_ID}` }
    const creationWrites = []
    const receiptReads = []
    let session
    let currentFile = originalFile
    const changedFile = route => route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
    const extraRoutes = {
      'GET /home/activity': route => route.fulfill({ headers: workspaceReceipt(originalFile), json: {
        events: [activity], recording_started_at: NOW, linked_jobs: [{ card_key: CARD_KEY, card_title: JOB, card_missing: false }],
        application_statuses: [{ ...application, event_id: activity.event_id }],
      } }),
      [`GET ${INTERVIEWS}`]: (route, request) => {
        const file = request.headers()[EXPECTED_FILE]
        receiptReads.push([file, currentFile])
        if (file && file !== currentFile) return changedFile(route)
        const interviews = currentFile === copyFile ? [copy] : session ? [session] : []
        return route.fulfill({ headers: workspaceReceipt(currentFile), json: { application_id: APPLICATION_ID, interviews } })
      },
      [`POST ${EVENTS}/workspace-create`]: (route, request) => {
        const creation = request.postDataJSON()
        creationWrites.push({ file: request.headers()[EXPECTED_FILE], creation })
        session = { creation, event: { ...creation, created_at: NOW, revision: 0 }, preparation: null }
        extraRoutes[`GET ${EVENTS}/${creation.event_id}`] = (read, eventRequest) => eventRequest.headers()[EXPECTED_FILE] === currentFile
          ? read.fulfill({ headers: workspaceReceipt(currentFile), json: currentFile === originalFile ? session.event : copy.event })
          : changedFile(read)
        return route.fulfill({ status: 502, json: { detail: 'synthetic lost creation receipt' } })
      },
    }
    const { row, calls, unexpected } = await openWorkspace({ page, context, baseURL }, { workspaceFile: originalFile, initialPage: 'Activity', extraRoutes })
    await page.getByRole('button', { name: 'Open application', exact: true }).press('Enter')
    const interviews = row.locator('details.application-interviews')
    await interviews.getByText('Interview sessions', { exact: true }).press('Enter')
    await expect(interviews.getByText('No interviews yet.', { exact: true })).toBeVisible()
    const schedule = interviews.getByRole('button', { name: 'Schedule interview', exact: true })
    await schedule.press('Enter')
    const form = page.getByRole('form', { name: 'Add event', exact: true })
    await form.getByLabel('Event title', { exact: true }).fill(FIRST)
    await form.getByLabel('Starts (local time)', { exact: true }).fill('2026-11-30T14:20')
    await form.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
    const refresh = form.getByRole('button', { name: 'Refresh to check', exact: true })
    await expect(refresh).toBeEnabled()
    session.event = { ...session.event, title: FIRST_RESCHEDULED, starts_at: markedTime, revision: 2, cancelled: true }
    currentFile = copyFile
    await refresh.press('Enter')
    await expect(form.getByRole('alert')).toContainText('Refresh failed.')
    await expect(form.getByLabel('Event title', { exact: true })).toHaveValue(FIRST)
    await expect(interviews.getByText(SECOND, { exact: true })).toHaveCount(0)
    currentFile = originalFile
    await refresh.press('Enter')
    await expect(form).toHaveCount(0)
    await expect(interviews.getByText('This interview was changed after it was scheduled.', { exact: true })).toBeVisible()
    const updated = sessionToggle(interviews, FIRST_RESCHEDULED)
    await expect(updated).toContainText('Cancelled')
    await expect(updated.locator('time')).toHaveAttribute('datetime', markedTime)
    await expect(schedule).toBeFocused()
    expect(creationWrites).toEqual([{ file: originalFile, creation: { event_id: expect.stringMatching(UUID), application_id: APPLICATION_ID,
      card_key: CARD_KEY, title: FIRST, starts_at: '2026-11-30T13:20:00.000Z', ends_at: null, cancelled: false, kind: 'interview' } }])
    expect(receiptReads).toContainEqual([originalFile, copyFile])
    expect(receiptReads.every(([file]) => file === originalFile)).toBe(true)
    expect(calls.filter(call => call.startsWith('POST '))).toEqual([`POST ${EVENTS}/workspace-create`])
    expect(unexpected).toEqual([])
  })
}

for (const [width, legacy] of [[1440, false], [900, false], [900, true]]) {
  const scenario = legacy ? 'on the older service' : 'after a later cancellation'
  test(`R054-01 Upcoming recovers a standalone interview ${scenario} at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const originalFile = 'a'.repeat(64)
    const copyFile = 'b'.repeat(64)
    const latestTime = '2026-12-01T09:00:00.000Z'
    const receiptReads = []
    const creationWrites = []
    const sessions = []
    let currentFile = originalFile
    let receipt
    const extraRoutes = {
      'GET /home/activity': route => route.fulfill({ headers: workspaceReceipt(originalFile), json: {
        events: [], recording_started_at: null,
      } }),
      [`POST ${EVENTS}/workspace-create`]: (route, request) => {
        const creation = { card_key: null, ...request.postDataJSON() }
        creationWrites.push([request.headers()[EXPECTED_FILE], creation])
        receipt = { creation, event: { ...creation, created_at: NOW, revision: 0 } }
        sessions.push(receipt)
        const eventPath = `${EVENTS}/${creation.event_id}`
        const read = complete => (readRoute, readRequest) => {
          const expected = readRequest.headers()[EXPECTED_FILE]
          receiptReads.push([expected, currentFile, complete])
          return expected === currentFile
            ? readRoute.fulfill({ headers: workspaceReceipt(currentFile), json: complete ? receipt : receipt.event })
            : readRoute.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
        }
        extraRoutes[`GET ${eventPath}`] = read(false)
        extraRoutes[`GET ${eventPath}/creation`] = legacy
          ? readRoute => readRoute.fulfill({ status: 404, json: { detail: 'Not Found' } }) : read(true)
        return route.fulfill({ status: 502, json: { detail: 'synthetic lost creation receipt' } })
      },
    }
    const { calls, unexpected } = await openWorkspace({ page, context, baseURL }, {
      workspaceFile: originalFile, sharedSessions: sessions, extraRoutes,
    })
    const upcoming = page.getByRole('region', { name: 'Upcoming', exact: true })
    await upcoming.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
    const form = upcoming.getByRole('form', { name: 'Add event', exact: true })
    await form.getByLabel('Event title', { exact: true }).fill(FIRST)
    await form.getByLabel('Starts (local time)', { exact: true }).fill('2026-11-30T14:20')
    await form.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
    const refresh = form.getByRole('button', { name: 'Refresh to check', exact: true })
    await expect(refresh).toBeEnabled()
    if (!legacy) receipt.event = { ...receipt.event, title: FIRST_RESCHEDULED, starts_at: latestTime, revision: 2, cancelled: true }
    currentFile = copyFile
    await refresh.press('Enter')
    await expect(form.getByRole('alert')).toContainText('Refresh failed.')
    await expect(form.getByLabel('Event title', { exact: true })).toHaveValue(FIRST)
    await expect(form.getByRole('button', { name: 'Retry same request', exact: true })).toBeDisabled()
    currentFile = originalFile
    await refresh.press('Enter')
    await expect(form).toHaveCount(0)
    if (legacy) {
      await expect(upcoming.getByText(FIRST, { exact: true })).toBeVisible()
    } else {
      const latest = upcoming.getByRole('status').filter({ hasText: 'Interview saved. The event was changed later.' })
      await expect(latest).toContainText(FIRST_RESCHEDULED)
      await expect(latest).toContainText('Cancelled')
      await expect(latest.locator('time').first()).toHaveAttribute('datetime', latestTime)
    }
    await expect(upcoming.getByRole('heading', { name: 'Upcoming', exact: true })).toBeFocused()
    expect(creationWrites).toEqual([[originalFile, {
      event_id: expect.stringMatching(UUID), card_key: null, title: FIRST, starts_at: '2026-11-30T13:20:00.000Z',
      ends_at: null, cancelled: false, kind: 'interview',
    }]])
    expect(receiptReads).toEqual([[originalFile, copyFile, !legacy], [originalFile, originalFile, !legacy]])
    expect(calls.filter(call => call.startsWith('POST '))).toEqual([`POST ${EVENTS}/workspace-create`])
    expect(unexpected).toEqual([])
  })
}

test('Home keeps a preparation draft through a stale save and explicit readback at 900×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const firstId = 'a0000000-0000-4000-8000-000000000056'
  const secondId = 'a0000000-0000-4000-8000-000000000057'
  const savedElsewhere = 'Neue bestätigte Vorbereitung nach Rücksprache mit der Arbeitsgruppe (DEMO)'
  const draft = 'Eigenen Entwurf mit konkreten Rückfragen zu Datenquellen und Aufgabenteilung beibehalten (DEMO)'
  let preparationAttempts = 0
  const { history, row, writes, unexpected, diagnostics, interviewReads } = await openWorkspace({ page, context, baseURL }, {
    initialSessions: [interview(FIRST, firstId, '2026-11-30T13:20:00.000Z', { text: FIRST_NOTES, revision: 1 }),
      interview(SECOND, secondId, '2026-12-22T15:05:00.000Z', { text: SECOND_NOTES, revision: 2 })],
    writePreparation: (route, session, body) => {
      if (++preparationAttempts === 1) {
        session.preparation = { text: savedElsewhere, revision: 2 }
        return route.fulfill({ status: 409, json: { detail: 'home.preparation_conflict' } })
      }
      session.preparation = { text: body.text, revision: body.expected_revision + 1 }
      return route.fulfill({ json: session.preparation })
    },
  })
  await openInterviewSessions(history, row)
  const first = sessionToggle(row, FIRST)
  await first.press('Enter')
  const notes = row.getByRole('textbox', { name: 'Preparation notes', exact: true })
  const save = row.getByRole('button', { name: 'Save preparation', exact: true })
  await expect(notes).toHaveValue(FIRST_NOTES)
  await notes.fill(draft)
  expect(writes).toEqual([])
  await save.press('Enter')
  await expect(row.getByRole('alert')).toHaveText('Saved preparation changed. Read the saved version before trying again.')
  await expect(notes).toHaveValue(draft)
  await expect(save).toBeDisabled()
  const staleWrite = { key: `PUT ${prepPath(firstId)}`, body: { text: draft, expected_revision: 1 } }
  expect(writes).toEqual([staleWrite])
  await first.press('Enter')
  await expect(notes).toBeHidden()
  await first.press('Enter')
  await expect(notes).toHaveValue(draft)
  const readsBeforeCheck = interviewReads().length
  await row.getByRole('button', { name: 'Read saved preparation', exact: true }).press('Enter')
  await expect.poll(() => interviewReads().length).toBe(readsBeforeCheck + 1)
  await expect(row.getByText(savedElsewhere, { exact: true })).toBeVisible()
  await expect(row.getByText('Saved preparation read. Review the saved version before saving your draft again.', { exact: true })).toBeVisible()
  await expect(notes).toHaveValue(draft)
  expect(writes).toEqual([staleWrite])
  await expect(save).toBeEnabled()
  await save.press('Enter')
  await expect.poll(() => writes).toEqual([staleWrite, { key: `PUT ${prepPath(firstId)}`, body: { text: draft, expected_revision: 2 } }])
  await expect(row.getByText('Preparation saved.', { exact: true })).toBeVisible()
  await expect(notes).toHaveValue(draft)
  await first.press('Enter')
  await sessionToggle(row, SECOND).press('Enter')
  await expect(notes).toHaveValue(SECOND_NOTES)
  expect(await page.getByRole('main').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await notes.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('linked-interview-preparation-tablet.png'), animations: 'disabled' })
  expect(unexpected).toEqual([])
  expect(diagnostics.length).toBeLessThanOrEqual(1)
  for (const diagnostic of diagnostics) {
    expect(diagnostic).toEqual({ type: 'error', url: `${API}${prepPath(firstId)}`, text: expect.stringContaining('409') })
  }
})

for (const width of [1440, 900]) {
  test(`Home saves and clears a reflection on the exact interview at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const firstId = 'a0000000-0000-4000-8000-000000000056'
    const secondId = 'a0000000-0000-4000-8000-000000000057'
    const draft = 'Im Gespräch wurde die barrierefreie Fahrgastinformation anhand konkreter Anforderungen zur kommunalen Verkehrsplanung besprochen.\nNächstes Mal Messgrößen zur Datenqualität genauer erläutern (DEMO).'
    const elsewhere = 'Zeitplan und Rückmeldung zur regionalen Fahrgastinformation wurden separat festgehalten (DEMO).'
    const secondReflection = 'Das zweite Gespräch konzentrierte sich auf Zusammenarbeit mit den Kommunen (DEMO).'
    let conflict = width === 900
    const { history, row, writes, unexpected, diagnostics, interviewReads } = await openWorkspace({ page, context, baseURL }, {
      initialSessions: [
        interview(FIRST, firstId, '2026-11-30T13:20:00.000Z', { text: FIRST_NOTES, revision: 1 }),
        { ...interview(SECOND, secondId, '2026-12-22T15:05:00.000Z', { text: SECOND_NOTES, revision: 1 }),
          reflection: { text: secondReflection, revision: 1 } },
      ],
      writeReflection: (route, interviewSession, body) => {
        if (conflict) {
          conflict = false
          interviewSession.reflection = { text: elsewhere, revision: 1 }
          return route.fulfill({ status: 409, json: { detail: 'home.reflection_conflict' } })
        }
        interviewSession.reflection = { text: body.text, revision: body.expected_revision + 1 }
        return route.fulfill({ json: interviewSession.reflection })
      },
    })
    await openInterviewSessions(history, row)
    const first = sessionToggle(row, FIRST)
    await first.press('Enter')
    const session = first.locator('..')
    const action = session.getByRole('button', { name: 'Reflect on interview', exact: true })
    const form = session.getByRole('form', { name: 'Interview reflection', exact: true })
    const notes = form.getByRole('textbox', { name: 'Reflection notes', exact: true })
    const save = form.getByRole('button', { name: 'Save reflection', exact: true })
    const close = form.getByRole('button', { name: 'Close reflection', exact: true })
    const prepare = session.getByRole('textbox', { name: 'Preparation notes', exact: true })
    async function expectTouchTarget(control) {
      const size = await control.boundingBox()
      expect(size.width).toBeGreaterThanOrEqual(44)
      expect(size.height).toBeGreaterThanOrEqual(44)
    }
    await expect(prepare).toHaveValue(FIRST_NOTES)
    await expect(form).toBeHidden()
    await action.press('Enter')
    await expect(action).toHaveAttribute('aria-expanded', 'true')
    await expect(notes).toBeFocused()
    await expect(notes).toHaveValue('')
    await Promise.all([action, notes, save, close].map(expectTouchTarget))
    await notes.fill(draft)
    await notes.press('Escape')
    await expect(form).toBeHidden()
    await expect(action).toBeFocused()
    expect(writes).toEqual([])
    await action.press('Enter')
    await expect(notes).toHaveValue(draft)
    await save.press('Enter')
    const write = (text, revision) => ({ key: `PUT ${reflectionPath(firstId)}`,
      body: { text, expected_revision: revision } })
    const expectedWrites = [write(draft, 0)]
    if (width === 900) {
      await expect(form.getByRole('alert')).toHaveText('Saved reflection changed. Read the saved version before trying again.')
      await expect(notes).toHaveValue(draft)
      await expect(save).toBeDisabled()
      expect(writes).toEqual(expectedWrites)
      const readsBefore = interviewReads().length
      const readSaved = form.getByRole('button', { name: 'Read saved reflection', exact: true })
      await expectTouchTarget(readSaved)
      await readSaved.press('Enter')
      await expect.poll(() => interviewReads().length).toBe(readsBefore + 1)
      await expect(form.getByText(elsewhere, { exact: true })).toBeVisible()
      await expect(notes).toBeFocused()
      await expect(notes).toHaveValue(draft)
      expect(writes).toEqual(expectedWrites)
      await save.press('Enter')
      expectedWrites.push(write(draft, 1))
    }
    await expect(form.getByRole('status')).toHaveText('Reflection saved.')
    expect(writes).toEqual(expectedWrites)
    await expect(row.getByText(JOB, { exact: true })).toBeVisible()
    await expect(prepare).toHaveValue(FIRST_NOTES)
    expect(await page.getByRole('main').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('interview-reflection.png'), animations: 'disabled' })
    await close.press('Enter')
    await expect(action).toBeFocused()
    await expect(form).toBeHidden()
    await action.press('Enter')
    await expect(notes).toHaveValue(draft)
    await notes.fill('  ')
    await save.press('Enter')
    await expect(form.getByRole('status')).toHaveText('Reflection saved.')
    await expect(notes).toHaveValue('')
    expectedWrites.push(write('', width === 900 ? 2 : 1))
    expect(writes).toEqual(expectedWrites)
    await first.press('Enter')

    const second = sessionToggle(row, SECOND)
    await second.press('Enter')
    const secondSession = second.locator('..')
    const reflectSecond = secondSession.getByRole('button', { name: 'Reflect on interview', exact: true })
    await reflectSecond.press('Enter')
    const secondForm = secondSession.getByRole('form', { name: 'Interview reflection', exact: true })
    const secondNotes = secondForm.getByRole('textbox', { name: 'Reflection notes', exact: true })
    const returnToApplication = secondForm.getByRole('button', { name: 'Return to application', exact: true })
    await expect(secondNotes).toHaveValue(secondReflection)
    await expect(secondSession.getByRole('textbox', { name: 'Preparation notes', exact: true })).toHaveValue(SECOND_NOTES)
    await expectTouchTarget(returnToApplication)
    await secondNotes.fill(draft)
    await returnToApplication.press('Enter')
    await expect(secondForm).toBeHidden()
    const originalApplication = row.getByText(JOB, { exact: true })
    await expect(originalApplication).toBeFocused()
    await expect(originalApplication).toBeInViewport()
    await reflectSecond.press('Enter')
    await expect(secondNotes).toHaveValue(draft)
    expect(writes).toEqual(expectedWrites)
    expect(unexpected).toEqual([])
    expect(diagnostics.length).toBeLessThanOrEqual(width === 900 ? 1 : 0)
    for (const diagnostic of diagnostics) {
      expect(diagnostic).toEqual({ type: 'error', url: `${API}${reflectionPath(firstId)}`, text: expect.stringContaining('409') })
    }
  })
}

async function openAdjustmentPair({ browser, page, context, baseURL }, width, loseFirst) {
  const reducedMotion = width === 900 ? 'reduce' : 'no-preference'
  await page.setViewportSize({ width, height: 1000 })
  await page.emulateMedia({ reducedMotion })
  const otherContext = await browser.newContext({ baseURL, viewport: { width, height: 1000 }, locale: 'en-GB',
    timezoneId: 'Europe/Berlin', reducedMotion, serviceWorkers: 'block' })
  const otherPage = await otherContext.newPage()
  const session = interview(FIRST, ADJUSTED_ID, '2026-11-29T13:20:00.000Z')
  const adjustmentCalls = []
  const receipts = new Map()
  const receiptPrefix = `${ADJUSTED_EVENT}/adjustments/`
  const adjustments = client => (route, request, pathname) => {
    const key = `${request.method()} ${pathname}`
    if (key === `GET ${ADJUSTED_EVENT}`) {
      adjustmentCalls.push({ client, key })
      return route.fulfill({ json: session.event })
    }
    if (request.method() === 'GET' && pathname.startsWith(receiptPrefix)) {
      adjustmentCalls.push({ client, key })
      const receipt = receipts.get(pathname.slice(receiptPrefix.length))
      return receipt ? route.fulfill({ json: receipt }) : route.fulfill({ status: 404, json: { detail: 'home.adjustment_not_found' } })
    }
    if (key !== `PATCH ${ADJUSTED_EVENT}`) return undefined
    const body = request.postDataJSON()
    const { adjustment_id, expected_revision, ...fields } = body
    if (!UUID.test(adjustment_id) || !Number.isInteger(expected_revision)) {
      adjustmentCalls.push({ client, key, body, status: 422 })
      return route.fulfill({ status: 422, json: { detail: 'home.invalid_request' } })
    }
    if (!receipts.has(adjustment_id) && expected_revision !== session.event.revision) {
      adjustmentCalls.push({ client, key, body, status: 409 })
      return route.fulfill({ status: 409, json: { detail: 'home.event_revision_conflict' } })
    }
    if (!receipts.has(adjustment_id)) {
      session.event = { ...session.event, ...fields, revision: expected_revision + 1 }
      receipts.set(adjustment_id, session.event)
    }
    const status = loseFirst && adjustmentCalls.length === 0 ? 502 : 200
    adjustmentCalls.push({ client, key, body, status })
    return status === 502 ? route.fulfill({ status, json: { detail: 'synthetic lost receipt' } }) : route.fulfill({ json: receipts.get(adjustment_id) })
  }
  async function open(client, currentPage, currentContext) {
    const state = await openWorkspace({ page: currentPage, context: currentContext, baseURL }, { sharedSessions: [session], adjustments: adjustments(client) })
    const today = currentPage.getByRole('region', { name: 'Today', exact: true })
    const form = currentPage.getByRole('form', { name: 'Adjust event', exact: true })
    await expect(today.getByText(FIRST, { exact: true })).toBeVisible()
    return { ...state, today, form, edit: today.getByRole('button', { name: 'Adjust event', exact: true }),
      title: form.getByLabel('Event title', { exact: true }), start: form.getByLabel('Starts (local time)', { exact: true }),
      save: form.getByRole('button', { name: 'Save event', exact: true }) }
  }
  try {
    const [first, second] = await Promise.all([open('A', page, context), open('B', otherPage, otherContext)])
    return { first, second, otherPage, otherContext, session, adjustmentCalls }
  } catch (error) {
    await otherContext.close()
    throw error
  }
}

const expectedPatch = (client, fields, revision, status) => ({ client, key: `PATCH ${ADJUSTED_EVENT}`, status,
  body: { ...fields, expected_revision: revision, adjustment_id: expect.stringMatching(UUID) } })

test('Home recognizes a lost interview adjustment without undoing a later cancellation at 1440×1000', async ({ browser, page, context, baseURL }, testInfo) => {
  const { first, second, otherPage, otherContext, session, adjustmentCalls } = await openAdjustmentPair({ browser, page, context, baseURL }, 1440, true)
  const expectedWrites = [expectedPatch('A', { title: FIRST_RESCHEDULED }, 0, 502), expectedPatch('B', { cancelled: true }, 1, 200)]
  try {
    await first.edit.press('Enter')
    await first.title.fill(FIRST_RESCHEDULED)
    await first.save.press('Enter')
    const read = first.form.getByRole('button', { name: 'Read saved event', exact: true })
    await expect(read).toBeEnabled()
    await expect(first.title).toHaveValue(FIRST_RESCHEDULED)
    await expect(first.title).toBeDisabled()
    expect(adjustmentCalls).toEqual(expectedWrites.slice(0, 1))

    await otherPage.getByRole('button', { name: 'Refresh UI', exact: true }).press('Enter')
    await expect(second.today.getByText(FIRST_RESCHEDULED, { exact: true })).toBeVisible()
    await second.edit.press('Enter')
    await second.form.getByRole('checkbox', { name: 'Cancel this event', exact: true }).check()
    await second.save.press('Enter')
    await expect(second.form).toHaveCount(0)
    expect(session.event).toMatchObject({ title: FIRST_RESCHEDULED, cancelled: true, revision: 2 })
    expect(adjustmentCalls).toEqual(expectedWrites)

    await read.press('Enter')
    const notice = first.form.getByText('Your change was saved. The event has a later saved version.', { exact: true })
    await expect(notice).toBeVisible()
    await expect(first.form.getByRole('button', { name: 'Retry same request', exact: true })).toHaveCount(0)
    expect(adjustmentCalls.slice(2).map(call => call.key).sort()).toEqual([
      `GET ${ADJUSTED_EVENT}`, `GET ${ADJUSTED_EVENT}/adjustments/${adjustmentCalls[0].body.adjustment_id}`,
    ])
    expect(adjustmentCalls.slice(2).every(call => call.client === 'A')).toBe(true)
    await notice.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('adjustment-lost-ack-cancelled.png'), animations: 'disabled' })
    await first.form.getByRole('button', { name: 'Close editor', exact: true }).press('Enter')
    await expect(first.form).toHaveCount(0)
    await expect(first.today.getByText(FIRST_RESCHEDULED, { exact: true })).toHaveCount(0)
    await openInterviewSessions(first.history, first.row)
    await expect(sessionToggle(first.row, FIRST_RESCHEDULED)).toContainText('Cancelled')
    expect(session.event).toMatchObject({ title: FIRST_RESCHEDULED, cancelled: true, revision: 2 })
    expect(adjustmentCalls.filter(call => call.key.startsWith('PATCH'))).toEqual(expectedWrites)
    expect([...first.unexpected, ...second.unexpected]).toEqual([])
    expect([...first.diagnostics, ...second.diagnostics]).toEqual([{ type: 'error', url: `${API}${ADJUSTED_EVENT}`, text: expect.stringContaining('502') }])
  } finally {
    await otherContext.close()
  }
})

test('Home rebases a stale interview date draft onto the saved title at 900×1000', async ({ browser, page, context, baseURL }, testInfo) => {
  const { first, second, otherPage, otherContext, session, adjustmentCalls } = await openAdjustmentPair({ browser, page, context, baseURL }, 900, false)
  const proposedLocal = '2026-11-30T16:05'
  const starts_at = '2026-11-30T15:05:00.000Z'
  const expectedWrites = [expectedPatch('A', { title: FIRST_RESCHEDULED }, 0, 200), expectedPatch('B', { starts_at }, 0, 409)]
  try {
    await first.edit.press('Enter')
    await second.edit.press('Enter')
    await expect(second.title).toHaveValue(FIRST)
    await first.title.fill(FIRST_RESCHEDULED)
    await first.save.press('Enter')
    await expect(first.form).toHaveCount(0)
    await second.start.fill(proposedLocal)
    await second.save.press('Enter')
    const read = second.form.getByRole('button', { name: 'Read saved event', exact: true })
    await expect(read).toBeEnabled()
    await expect(second.start).toHaveValue(proposedLocal)
    await expect(second.title).toHaveValue(FIRST)
    expect(adjustmentCalls).toEqual(expectedWrites)
    expect(session.event).toMatchObject({ title: FIRST_RESCHEDULED, starts_at: '2026-11-29T13:20:00.000Z', revision: 1 })

    await read.press('Enter')
    const rebase = second.form.getByRole('button', { name: 'Use saved event as base', exact: true })
    await expect(rebase).toBeEnabled()
    const currentRead = { client: 'B', key: `GET ${ADJUSTED_EVENT}` }
    expect(adjustmentCalls).toEqual([...expectedWrites, currentRead])
    await rebase.press('Enter')
    await expect(second.title).toHaveValue(FIRST_RESCHEDULED)
    await expect(second.start).toHaveValue(proposedLocal)
    await expect(second.save).toBeEnabled()
    expect(adjustmentCalls).toEqual([...expectedWrites, currentRead])
    await second.form.scrollIntoViewIfNeeded()
    await otherPage.screenshot({ path: testInfo.outputPath('adjustment-date-rebase.png'), animations: 'disabled' })
    await second.save.press('Enter')
    await expect(second.form).toHaveCount(0)
    const upcoming = otherPage.getByRole('region', { name: 'Upcoming', exact: true })
    await expect(upcoming.getByText(FIRST_RESCHEDULED, { exact: true })).toBeVisible()
    await expect(upcoming.locator(`time[datetime="${starts_at}"]`)).toBeVisible()
    expect(adjustmentCalls).toEqual([...expectedWrites, currentRead, expectedPatch('B', { starts_at }, 1, 200)])
    expect(adjustmentCalls[3].body.adjustment_id).not.toBe(adjustmentCalls[1].body.adjustment_id)
    expect(session.event).toMatchObject({ title: FIRST_RESCHEDULED, starts_at, cancelled: false, revision: 2 })
    expect([...first.unexpected, ...second.unexpected]).toEqual([])
    expect([...first.diagnostics, ...second.diagnostics]).toEqual([{ type: 'error', url: `${API}${ADJUSTED_EVENT}`, text: expect.stringContaining('409') }])
  } finally {
    await otherContext.close()
  }
})
