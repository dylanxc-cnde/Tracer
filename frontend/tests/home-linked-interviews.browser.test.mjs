import { expect, test as base } from '@playwright/test'
import { answerAppSettings } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const API = 'http://127.0.0.1:8000'
const NOW = '2026-11-29T11:00:00.000Z'
const CARD_KEY = 'a0000000-0000-4000-8000-000000000051'
const APPLICATION_ID = 'a0000000-0000-4000-8000-000000000052'
const OTHER_APPLICATION = 'a0000000-0000-4000-8000-000000000053'
const INTERVIEWS = `/home/applications/${APPLICATION_ID}/interviews`
const EVENTS = '/home/events'
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const JOB = 'Werkstudent für barrierefreie Fahrgastinformation und kommunale Schienenverkehrsentwicklung (DEMO)'
const FIRST = 'Erstes Vorstellungsgespräch zur regionalen Verkehrsplanung und Fahrgastinformation (DEMO)'
const SECOND = 'Zweites Gespräch mit der Fachbereichsleitung für kommunale Infrastruktur und Regulierungsmanagement (DEMO)'
const SECOND_RESCHEDULED = `${SECOND} – Termin verlegt`
const FIRST_NOTES = 'Beispiele zur Auswertung barrierefreier Fahrgastdaten und zur regionalen Mobilitätsplanung vorbereiten (DEMO)'
const SECOND_NOTES = 'Rückfragen zur Zusammenarbeit mit Kommunen und zur Datenqualität für Verkehrsentwicklungspläne sammeln (DEMO)'
const prepPath = eventId => `${INTERVIEWS}/${eventId}/preparation`

const test = base.extend({ timezoneId: 'Europe/Berlin', locale: 'en-GB' })

const posting = postingFixture('a0000000-0000-4000-8000-000000000054', JOB, { kind: 'text', text: JOB, source_url: null })
const card = { card_key: CARD_KEY, import_key: posting.importKey, schema_version: 1, created_at: NOW,
  posting: posting.details, posting_alias: null, user_notes: null, tags: [] }
const application = { application_id: APPLICATION_ID, card_key: CARD_KEY, applied_on: '2026-11-26', status: 'applied', created_at: NOW, updated_at: NOW }
const otherApplication = { ...application, application_id: OTHER_APPLICATION, card_key: 'a0000000-0000-4000-8000-000000000055' }

function interview(title, id, date, preparation = null) {
  const creation = { event_id: id, application_id: APPLICATION_ID, card_key: CARD_KEY, title, kind: 'interview', starts_at: date,
    ends_at: null, cancelled: false }
  return { creation, event: { ...creation, created_at: NOW }, preparation }
}

async function openWorkspace({ page, context, baseURL }, { initialSessions = [], maySchedule = false, lostCreateTitle, writePreparation } = {}) {
  const sessions = structuredClone(initialSessions)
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
      if (key === 'GET /home/overview') {
        const events = sessions.map(session => session.event)
        const before = field => events.filter(event => event.starts_at < url.searchParams.get(field))
          .map(event => ({ event, card_missing: false }))
        return route.fulfill({ json: {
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
        const event = { ...body, created_at: NOW }
        if (event.title === lostCreateTitle) {
          // The original request committed. Another client then changed the current session.
          sessions.push({ creation: body, event: { ...event, title: SECOND_RESCHEDULED, starts_at: '2026-12-23T13:00:00.000Z' }, preparation: null })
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
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  const home = nav.getByRole('button', { name: 'Home', exact: true })
  await home.press('Enter')
  const history = page.getByRole('region', { name: 'Your search', exact: true })
    .locator('details').filter({ has: page.getByText('Recorded applications (2)', { exact: true }) })
  const row = history.getByRole('listitem').filter({ has: page.getByText(JOB, { exact: true }) })
  const interviewReads = () => calls.filter(key => key === `GET ${INTERVIEWS}`)
  return { nav, home, history, row, calls, writes, unexpected, diagnostics, interviewReads }
}

async function openInterviewSessions(history, row) {
  await history.getByText('Recorded applications (2)', { exact: true }).press('Enter')
  await expect(row.getByText(JOB, { exact: true })).toBeVisible()
  await row.getByText('Interview sessions', { exact: true }).press('Enter')
}

const sessionTitle = (row, title) => row.getByText(title, { exact: true })
const sessionToggle = (row, title) => row.locator('summary').filter({ hasText: title })

test('Home schedules independent application-linked interview sessions and preparation at 1440×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const { nav, home, history, row, calls, writes, unexpected, diagnostics, interviewReads } = await openWorkspace({ page, context, baseURL }, {
    maySchedule: true, lostCreateTitle: SECOND,
  })
  await expect(history.getByText('Recorded applications (2)', { exact: true })).toBeVisible()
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
      await expect(row.getByText('Interview saved. The session was changed later.', { exact: true })).toBeVisible()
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
