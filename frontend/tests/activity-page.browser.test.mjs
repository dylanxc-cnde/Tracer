import { expect, test as base } from '@playwright/test'
import { answerAppSettings, openStartPage } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const API = 'http://127.0.0.1:8000'
const ACTIVITY_PATH = '/home/activity'
const RECEIPT_HEADER = 'Tracer-Card-Edit-Workspace-File'
const EXPECTED_WORKSPACE_HEADER = 'tracer-expected-card-edit-workspace-file'
const INTERVIEW_WORKSPACE_FILE = 'a'.repeat(64)
const APPLICATION_WORKSPACE_FILE = 'e'.repeat(64)
const workspaceReceipt = file => ({ [RECEIPT_HEADER]: file, 'Access-Control-Expose-Headers': RECEIPT_HEADER })
const NOW = new Date('2026-12-31T23:20:00.000Z')
const RANGE = {
  from: '2026-12-02T23:00:00.000Z', to: '2027-01-01T23:00:00.000Z',
  include_linked_jobs: 'true', include_application_statuses: 'true', include_application_origins: 'true', include_interview_origins: 'true',
}
const SPRING_NOW = new Date('2026-03-29T22:15:00.000Z')
const SPRING_RANGE = {
  from: '2026-02-28T23:00:00.000Z', to: '2026-03-30T22:00:00.000Z',
  include_linked_jobs: 'true', include_application_statuses: 'true', include_application_origins: 'true', include_interview_origins: 'true',
}
const WINTER_WEEK = { ...RANGE, from: '2026-12-25T23:00:00.000Z' }
const WINTER_QUARTER = { ...RANGE, from: '2026-10-03T22:00:00.000Z' }
const SPRING_WEEK = { ...SPRING_RANGE, from: '2026-03-23T23:00:00.000Z' }
const SPRING_NEXT_RANGE = { ...SPRING_RANGE, from: '2026-03-01T23:00:00.000Z', to: '2026-03-31T22:00:00.000Z' }
const SPRING_NEXT_WEEK = { ...SPRING_NEXT_RANGE, from: '2026-03-24T23:00:00.000Z' }
const CARD_KEY = 'a0000000-0000-4000-8000-000000000061'
const MISSING_CARD_KEY = 'a0000000-0000-4000-8000-000000000062'
const JOB_TITLE = 'Werkstudent (m/w/d) für barrierefreie Fahrgastinformation und regionale Nahverkehrsplanung (DEMO)'
const CARD_PATH = `/posting/card/${CARD_KEY}`
const ORIGINAL_CARD_PATH = `${CARD_PATH}/original`
const MISSING_CARD_PATH = `/posting/card/${MISSING_CARD_KEY}`
const MATCH_PATH = `/matching/card/${CARD_KEY}`

const fixture = postingFixture('a0000000-0000-4000-8000-000000000063', JOB_TITLE, { kind: 'text', text: JOB_TITLE, source_url: null })
const CARD = {
  card_key: CARD_KEY, import_key: fixture.importKey, schema_version: 1, created_at: '2026-12-31T23:05:00.000Z',
  posting: fixture.details, posting_alias: null, user_notes: null, tags: [],
}

function operation(id, kind, occurredAt, cardKey = null) {
  return { event_id: `a0000000-0000-4000-8000-${String(id).padStart(12, '0')}`, kind,
    occurred_at: occurredAt, subject_key: `synthetic-operation:${id}`, card_key: cardKey }
}

const OPERATIONS = [
  operation(1, 'task_completed', RANGE.from),
  operation(2, 'card_saved', '2026-12-31T23:05:00.000Z', CARD_KEY),
  operation(3, 'event_adjusted', '2026-12-31T22:50:00.000Z', MISSING_CARD_KEY),
  operation(4, 'application_status_changed', '2026-12-31T23:15:00.000Z', CARD_KEY),
]

async function openWorkspace({ page, context, baseURL }, {
  failFirstActivity = false, events = OPERATIONS, now = NOW, readLinkedJobs, applicationStatuses, interviewOrigins, readActivity,
  cards = [], readCards, readCard = route => route.fulfill({ json: CARD }), readOriginalCard, readOverview, writeEvent, readMatch, readAssessment, readSavedRecord,
  readInterviewNote, activityWorkspaceFile,
} = {}) {
  const activityReads = []
  const cardListReads = []
  const cardReads = []
  const matchReads = []
  const unexpected = []
  await page.clock.setFixedTime(now)
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === API && request.method() === 'GET') {
      if (readOverview && url.pathname === '/settings') {
        await route.fulfill({ json: { user: { display_name: 'Demo Student' }, ai: { providers: [], tasks: [] } } })
        return
      }
      if (readOverview && url.pathname === '/home/overview') {
        await readOverview(route, Object.fromEntries(url.searchParams))
        return
      }
      if (url.pathname === ACTIVITY_PATH) {
        const query = Object.fromEntries(url.searchParams)
        activityReads.push(query)
        if (readActivity) {
          await readActivity(route, query, activityReads.length)
          return
        }
        if (failFirstActivity && activityReads.length === 1) {
          await route.fulfill({ status: 503, json: { detail: 'Synthetic activity unavailable' } })
          return
        }
        const linkedJobs = await readLinkedJobs?.(activityReads.length)
        await route.fulfill({ headers: activityWorkspaceFile ? workspaceReceipt(activityWorkspaceFile) : undefined, json: {
          events, recording_started_at: events.length ? RANGE.from : null,
          linked_jobs: linkedJobs, application_statuses: applicationStatuses, interview_origins: interviewOrigins,
        } })
        return
      }
      if (url.pathname === '/posting/card') {
        cardListReads.push(url.pathname)
        if (readCards) await readCards(route, cardListReads.length)
        else await route.fulfill({ json: cards })
        return
      }
      if (url.pathname === CARD_PATH) {
        cardReads.push(url.pathname)
        await readCard(route)
        return
      }
      if (url.pathname === ORIGINAL_CARD_PATH && readOriginalCard) {
        cardReads.push(url.pathname)
        await readOriginalCard(route)
        return
      }
      if (url.pathname === MISSING_CARD_PATH) {
        cardReads.push(url.pathname)
        await route.fulfill({ status: 404, json: { detail: 'Posting card not found' } })
        return
      }
      if (url.pathname === MATCH_PATH && readMatch) {
        matchReads.push(`${url.pathname}${url.search}`)
        await readMatch(route, matchReads.length)
        return
      }
      if (readAssessment && /^\/home\/applications\/[^/]+\/assessment$/.test(url.pathname)) {
        await readAssessment(route, url.pathname)
        return
      }
      if (readSavedRecord && url.pathname.startsWith('/search/records/')) {
        await readSavedRecord(route, url.pathname)
        return
      }
      if (readInterviewNote && /^\/home\/applications\/[^/]+\/interviews\/[^/]+\/preparation$/.test(url.pathname)) {
        await readInterviewNote(route, url.pathname)
        return
      }
    }
    if (writeEvent && url.origin === API && ['/home/events', '/home/events/workspace-create'].includes(url.pathname) && request.method() === 'POST') {
      await writeEvent(route, request.postDataJSON(), url.pathname)
      return
    }
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
      await route.continue()
      return
    }
    unexpected.push(`${request.method()} ${request.url()}`)
    await route.abort('blockedbyclient')
  })
  await answerAppSettings(context)
  await context.routeWebSocket('**/*', (socket) => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') {
      socket.connectToServer()
      return
    }
    unexpected.push(`WebSocket ${socket.url()}`)
    socket.close()
  })
  await openStartPage(page, 'Import posting')
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  return { navigation, activityReads, cardListReads, cardReads, matchReads, unexpected }
}

const test = base.extend({ timezoneId: 'Europe/Berlin', locale: 'en-GB' })

function savedMatchFixture() {
  const label = 'Barrierefreie Fahrgastinformation und kommunale Datenanalyse (DEMO)'
  const reason = 'Bestätigte Erfahrungen in der Schienenverkehrsentwicklung und fachbereichsübergreifenden Fahrplananalyse (DEMO)'
  const evidence = 'Projektbericht zur Auswertung barrierefreier Fahrgastinformationssysteme für regionale Verkehrsverbünde und kommunale Mobilitätsdienstleister (DEMO)'
  const quotedPosting = 'Erfahrung mit regionaler Fahrplananalyse und verständlicher Aufbereitung kommunaler Verkehrsdaten erforderlich (DEMO)'
  const inputs = { fingerprint: 'synthetic-match-fingerprint', posting_revision: 'sample-posting-revision', profile_revision: 1, goal_revision: 0, rule_revision: 'rules-1' }
  const snapshot = structuredClone(CARD.posting)
  snapshot.requirements.source.excerpts = [quotedPosting]
  const match = {
    match_id: 'a0000000-0000-4000-8000-000000000081', card_key: CARD_KEY, version: 1, revision: 2,
    created_at: NOW.toISOString(), updated_at: NOW.toISOString(), mode: 'local_review', inputs,
    posting_snapshot: snapshot, goal_snapshot: null,
    profile_snapshot: { profile_id: 'a0000000-0000-4000-8000-000000000082', revision: 1,
      confirmed_at: NOW.toISOString(), evidence: [{ evidence_id: 'synthetic-evidence', kind: 'experience', label, description: evidence }] },
    groups: [{ group_id: 'synthetic-group', dimension: 'capability', label: 'kommunale Datenanalyse', importance: 'required', item_rule: 'all_of',
      targets: [{ target_id: 'synthetic-target', label, is_example: false, posting_available: true, constraint_id: null, category: 'experience' }] }],
    judgments: [{ judgment_id: 'synthetic-judgment', target_id: 'synthetic-target', status: 'met', reason,
      evidence: [{ kind: 'profile', entry_id: 'synthetic-evidence' }], confirmed_importance: null, confirmed_at: NOW.toISOString() }],
    summary: {
      groups: [{ group_id: 'synthetic-group', dimension: 'capability', importance: 'required', status: 'met' }],
      qualification_warnings: [], capability_gaps: [], preference_conflicts: [],
      evidence_coverage: { total: 1, linked: 1, unknown: 0, explicitly_not_applicable: 0 },
    },
  }
  const current = { stale: false, stale_reasons: [], current_inputs: inputs, match }
  const stale = { ...current, stale: true, stale_reasons: ['profile'],
    current_inputs: { ...inputs, fingerprint: 'changed-profile-fingerprint', profile_revision: 2 } }
  return { current, stale, label, reason, evidence, quotedPosting }
}

async function openVerifiedApplicationActivity({ page, context, baseURL, width, legacyFirstRead = false }) {
  await page.setViewportSize({ width, height: 1000 })
  const originalFile = APPLICATION_WORKSPACE_FILE
  const copiedFile = 'f'.repeat(64)
  const requestFile = route => route.request().headers()[EXPECTED_WORKSPACE_HEADER]
  const applicationId = 'a0000000-0000-4000-8000-000000000094'
  const { current, reason } = savedMatchFixture()
  const originalCV = 'CV from the original workspace (DEMO)'
  const originalLetter = 'Cover letter from the original workspace (DEMO)'
  const copiedCV = 'CV from the copied workspace (DEMO)'
  const copiedReason = 'Assessment evidence from the copied workspace (DEMO)'
  const copiedMatch = structuredClone(current.match)
  copiedMatch.posting_snapshot.identity.position_title.value = 'Assessment posting from the copied workspace (DEMO)'
  copiedMatch.judgments[0].reason = copiedReason
  const event = { ...operation(94, 'application_recorded', '2026-12-31T23:15:00.000Z', CARD_KEY),
    subject_key: `application_recorded:${applicationId}` }
  const transitionId = 'a0000000-0000-4000-8000-000000000096'
  const transition = { ...operation(95, 'application_status_changed', '2026-12-31T23:16:00.000Z', CARD_KEY),
    subject_key: `application_status_changed:${transitionId}` }
  const assessment = { match_id: current.match.match_id, revision: current.match.revision }
  const original = { application_id: applicationId, card_key: CARD_KEY, applied_on: '2027-01-01', status: 'applied',
    created_at: event.occurred_at, updated_at: event.occurred_at, cv_version: originalCV, cover_letter_version: originalLetter, assessment }
  const activityScopes = []
  const overviewScopes = []
  const assessmentReads = []
  let useCopy = false

  const { navigation, unexpected } = await openWorkspace({ page, context, baseURL }, {
    readActivity: (route, query) => {
      activityScopes.push({ file: requestFile(route), inActivity: query.include_linked_jobs === 'true' })
      const headers = legacyFirstRead && activityScopes.length === 1 ? undefined : workspaceReceipt(useCopy ? copiedFile : originalFile)
      return route.fulfill({ headers, json: {
        events: legacyFirstRead ? [event, transition] : [event], recording_started_at: event.occurred_at,
        linked_jobs: [{ card_key: CARD_KEY, card_title: JOB_TITLE, card_missing: false }],
        application_statuses: [
          { ...original, event_id: event.event_id },
          ...(legacyFirstRead ? [{ event_id: transition.event_id, status: 'interviewing', transition_origin: { application_id: applicationId, transition_id: transitionId } }] : []),
        ],
      } })
    },
    readOverview: route => {
      overviewScopes.push(requestFile(route))
      if (useCopy && width === 1440 && requestFile(route) === originalFile) {
        return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
      }
      return route.fulfill({ headers: workspaceReceipt(useCopy ? copiedFile : originalFile), json: {
        today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
        upcoming: { tasks: [], events: [] },
        your_search: { active: 1, awaiting_reply: 1, interviews: 0 }, recent_jobs: [], recent_activity: [],
        applications: [{ record: useCopy ? { ...original, cv_version: copiedCV } : original, card_title: JOB_TITLE, card_missing: false }],
        ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
      } })
    },
    readAssessment: (route, path) => {
      assessmentReads.push({ path, file: requestFile(route) })
      const headers = useCopy && width === 900 ? undefined : workspaceReceipt(useCopy ? copiedFile : originalFile)
      return route.fulfill({ headers, json: useCopy ? copiedMatch : current.match })
    },
  })
  await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  const main = page.getByRole('main')
  const row = main.getByRole('listitem').filter({ hasText: originalCV })
  await expect(row).toBeVisible()
  expect(activityScopes).toEqual([{ file: undefined, inActivity: true }])
  return { main, row, applicationId, originalCV, originalLetter, originalFile, copiedCV, copiedReason, reason,
    copiedTitle: copiedMatch.posting_snapshot.identity.position_title.value, overviewScopes, assessmentReads, activityScopes, unexpected,
    putCopyInPlace() { useCopy = true }, restoreOriginal() { useCopy = false } }
}

async function expectVerifiedApplicationReturn(fixture, trigger) {
  fixture.putCopyInPlace()
  await trigger.press('Enter')
  const { main, applicationId, originalCV, originalLetter, copiedCV, overviewScopes, originalFile } = fixture
  const retry = main.getByRole('button', { name: 'Retry Home', exact: true })
  const record = main.locator(`[data-home-record="application:${applicationId}"]`)
  await expect(retry).toBeFocused()
  await expect(retry.locator('..').getByRole('alert')).toHaveText('Open the original data file, then try again.')
  await expect(record).toHaveCount(0)
  await expect(main.getByText(`CV version: ${copiedCV}`, { exact: true })).toHaveCount(0)
  expect(new Set(overviewScopes)).toEqual(new Set([originalFile]))

  fixture.restoreOriginal()
  await retry.press('Enter')
  await expect(record.getByRole('button', { name: 'View application activity', exact: true })).toBeFocused()
  await expect(record.getByText(`CV version: ${originalCV}`, { exact: true })).toBeVisible()
  await expect(record.getByText(`Cover letter version: ${originalLetter}`, { exact: true })).toBeVisible()
  await expect(main.getByText(`CV version: ${copiedCV}`, { exact: true })).toHaveCount(0)
  expect(new Set(overviewScopes)).toEqual(new Set([originalFile]))
  const annualScopes = () => new Set(fixture.activityScopes.filter(({ inActivity }) => !inActivity).map(({ file }) => file))
  await expect.poll(annualScopes).toEqual(new Set([originalFile]))
  expect(fixture.unexpected).toEqual([])
}

for (const width of [1440, 900]) {
  test(`R053-31 Activity verifies a legacy original application before opening it at ${width}×1000`, async ({ page, context, baseURL }) => {
    const fixture = await openVerifiedApplicationActivity({ page, context, baseURL, width, legacyFirstRead: true })
    const { main, row, applicationId, originalFile, overviewScopes, assessmentReads, activityScopes, copiedTitle } = fixture
    const direct = row.getByRole('button', { name: 'Open application', exact: true })
    const transition = main.getByRole('listitem').filter({ hasText: 'Application status changed · Interviewing' })
    const fromTransition = transition.getByRole('button', { name: 'Open application', exact: true })
    const assessment = row.getByRole('button', { name: 'View attached assessment', exact: true })
    const refresh = main.getByRole('button', { name: 'Refresh activity', exact: true })

    fixture.putCopyInPlace()
    await expect(row.getByText('Application recorded · Applied', { exact: true })).toBeVisible()
    await expect(direct).toHaveCount(0)
    await expect(transition).toBeVisible()
    await expect(fromTransition).toHaveCount(0)
    await expect(assessment).toHaveCount(0)
    await expect(main.getByRole('status')).toHaveText('Refresh activity to open this application or its assessment.')
    expect(overviewScopes).toEqual([])
    expect(assessmentReads).toEqual([])

    fixture.restoreOriginal()
    await refresh.press('Enter')
    await expect(direct).toBeVisible()
    await expect(fromTransition).toBeVisible()
    await expect(assessment).toBeVisible()
    await expect(refresh).toBeFocused()
    expect(activityScopes).toEqual(Array(2).fill({ file: undefined, inActivity: true }))
    expect(overviewScopes).toEqual([])
    expect(assessmentReads).toEqual([])

    if (width === 1440) {
      await expectVerifiedApplicationReturn(fixture, fromTransition)
      expect(assessmentReads).toEqual([])
      return
    }

    fixture.putCopyInPlace()
    await assessment.press('Enter')
    const panel = row.getByRole('region', { name: 'Assessment attached to this application', exact: true })
    await expect(panel.getByRole('alert')).toHaveText('Open the original data file, then retry.')
    await expect(panel.getByText(copiedTitle, { exact: false })).toHaveCount(0)
    const openOriginal = panel.getByRole('button', { name: 'Open original application', exact: true })
    await expect(openOriginal).toHaveCount(0)

    fixture.restoreOriginal()
    await panel.getByRole('button', { name: 'Reload attached assessment', exact: true }).press('Enter')
    await expect(panel.getByRole('heading', { level: 3 })).toBeFocused()
    await expect(panel.getByText(`Saved posting · ${JOB_TITLE}`, { exact: true })).toBeVisible()
    expect(assessmentReads).toEqual(Array(2).fill({ path: `/home/applications/${applicationId}/assessment`, file: originalFile }))
    await expectVerifiedApplicationReturn(fixture, openOriginal)
  })
}

for (const width of [1440, 900]) {
  test(`R052 direct Activity opens the original workspace application at ${width}×1000`, async ({ page, context, baseURL }) => {
    const fixture = await openVerifiedApplicationActivity({ page, context, baseURL, width })
    await expectVerifiedApplicationReturn(fixture, fixture.row.getByRole('button', { name: 'Open application', exact: true }))
    expect(fixture.assessmentReads).toEqual([])
  })

  test(`R052 direct Activity reads attached assessment evidence only in its workspace at ${width}×1000`, async ({ page, context, baseURL }) => {
    const fixture = await openVerifiedApplicationActivity({ page, context, baseURL, width })
    const { row, applicationId, assessmentReads, originalFile, copiedTitle, copiedReason, reason } = fixture
    const matchRead = { path: `/home/applications/${applicationId}/assessment`, file: originalFile }
    expect(assessmentReads).toEqual([])
    fixture.putCopyInPlace()
    await row.getByRole('button', { name: 'View attached assessment', exact: true }).press('Enter')
    const panel = row.getByRole('region', { name: 'Assessment attached to this application', exact: true })
    const openApplication = panel.getByRole('button', { name: 'Open original application', exact: true })
    const retry = panel.getByRole('button', { name: 'Reload attached assessment', exact: true })
    await expect(panel.getByRole('alert')).toHaveText('Open the original data file, then retry.')
    await expect(panel.getByText(copiedTitle, { exact: false })).toHaveCount(0)
    await expect(panel.getByText(copiedReason, { exact: false })).toHaveCount(0)
    await expect(openApplication).toHaveCount(0)
    expect(assessmentReads).toEqual([matchRead])

    fixture.restoreOriginal()
    await retry.press('Enter')
    await expect(panel.getByRole('heading', { level: 3 })).toBeFocused()
    await expect(panel.getByText(`Saved posting · ${JOB_TITLE}`, { exact: true })).toBeVisible()
    await expect(panel.getByText('0 unknown judgments · Confirmed evidence for 1 item out of 1', { exact: true })).toBeVisible()
    await panel.getByText('Review saved evidence', { exact: true }).press('Enter')
    await panel.locator('summary').filter({ hasText: 'kommunale Datenanalyse' }).press('Enter')
    await expect(panel.getByText(`User-confirmed judgment — ${reason}`, { exact: true })).toBeVisible()
    await expect(panel.getByText(copiedReason, { exact: false })).toHaveCount(0)
    expect(assessmentReads).toEqual([matchRead, matchRead])
    await expectVerifiedApplicationReturn(fixture, openApplication)
  })
}

for (const width of [1440, 900]) {
  test(`Activity reopens a recorded assessment and its original application at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const { current } = savedMatchFixture()
    const applicationId = 'a0000000-0000-4000-8000-000000000071'
    const anotherId = 'a0000000-0000-4000-8000-000000000072'
    const event = {
      ...operation(41, 'application_recorded', '2026-12-31T23:15:00.000Z', CARD_KEY),
      subject_key: `application_recorded:${applicationId}`,
    }
    const prior = operation(42, 'application_recorded', '2026-12-31T23:14:00.000Z', MISSING_CARD_KEY)
    const transition = operation(43, 'application_status_changed', '2026-12-31T23:16:00.000Z', CARD_KEY)
    const legacy = operation(44, 'application_recorded', '2026-12-31T23:13:00.000Z', MISSING_CARD_KEY)
    const assessment = { match_id: current.match.match_id, revision: current.match.revision }
    const materials = {
      cv_version: 'Lebenslauf für die Bewerbung zur kommunalen Schienenverkehrsentwicklung, Version 3',
      cover_letter_version: 'Anschreiben, Version 2',
    }
    const matchingPath = `/home/applications/${applicationId}/assessment`
    const appliedOn = width === 1440 ? '2026-12-30' : '2027-01-01'
    const record = {
      application_id: applicationId, card_key: CARD_KEY, status: 'interviewing', applied_on: appliedOn,
      created_at: event.occurred_at, updated_at: transition.occurred_at, assessment, ...materials,
    }
    const assessmentReads = []
    const { navigation, activityReads, cardListReads, cardReads, matchReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
      events: [event, prior, transition, legacy],
      activityWorkspaceFile: APPLICATION_WORKSPACE_FILE,
      applicationStatuses: [
        { event_id: event.event_id, application_id: applicationId, status: 'applied', applied_on: appliedOn, assessment, ...materials },
        { event_id: prior.event_id, status: 'applied' },
        { event_id: transition.event_id, status: 'interviewing' },
        { event_id: legacy.event_id, status: 'applied', assessment },
      ],
      readLinkedJobs: () => [{ card_key: CARD_KEY, card_title: null, card_missing: true }],
      readAssessment: (route, path) => {
        assessmentReads.push(path)
        if (assessmentReads.length === 1) return route.fulfill({ status: 503, json: { detail: 'Synthetic read failed' } })
        if (assessmentReads.length === 2) {
          return route.fulfill({ headers: workspaceReceipt(APPLICATION_WORKSPACE_FILE), json: { ...current.match, revision: current.match.revision + 1 } })
        }
        return route.fulfill({ headers: workspaceReceipt(APPLICATION_WORKSPACE_FILE), json: current.match })
      },
      readOverview: route => route.fulfill({ headers: workspaceReceipt(APPLICATION_WORKSPACE_FILE), json: {
        today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
        upcoming: { tasks: [], events: [] },
        your_search: { active: 0, awaiting_reply: 0, interviews: 0 }, recent_jobs: [], recent_activity: [],
        applications: [
          { record: { ...record, application_id: anotherId, card_key: MISSING_CARD_KEY }, card_missing: true },
          { record, card_missing: true },
        ],
        ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
      } }),
    })
    await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const main = page.getByRole('main')
    const row = main.getByRole('listitem').filter({ hasText: materials.cv_version })
    const opener = row.getByRole('button', { name: 'View attached assessment', exact: true })
    await expect(opener).toBeVisible()
    await expect(main.getByRole('button', { name: 'View attached assessment', exact: true })).toHaveCount(1)
    await expect(row.getByText('Job deleted', { exact: true })).toBeVisible()
    await expect(row.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
    expect(assessmentReads).toEqual([])
    const openerBox = await opener.boundingBox()
    expect(openerBox?.width).toBeGreaterThanOrEqual(44)
    expect(openerBox?.height).toBeGreaterThanOrEqual(44)
    await opener.press('Enter')
    const panel = row.getByRole('region', { name: 'Assessment attached to this application', exact: true })
    await expect(panel.getByRole('alert')).toHaveText('Could not read the attached assessment. Try again.')
    const retry = panel.getByRole('button', { name: 'Reload attached assessment', exact: true })
    await retry.press('Enter')
    await expect(panel.getByRole('alert')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Open original application', exact: true })).toHaveCount(0)
    await retry.press('Enter')
    const openApplication = panel.getByRole('button', { name: 'Open original application', exact: true })
    await expect(openApplication).toBeVisible()
    await expect(panel.getByText(/Review 1, saved revision 2/)).toBeVisible()
    await expect(panel.locator(`time[datetime="${appliedOn}"]`)).toBeVisible()
    await expect(panel.locator(`time[datetime="${current.match.updated_at}"]`)).toBeVisible()
    await expect(panel.getByText('This assessment was saved after the application date.', { exact: true })).toHaveCount(width === 1440 ? 1 : 0)
    await expect(panel.getByRole('heading', { level: 3 })).toBeFocused()
    const returnBox = await openApplication.boundingBox()
    expect(returnBox?.width).toBeGreaterThanOrEqual(44)
    expect(returnBox?.height).toBeGreaterThanOrEqual(44)
    await page.screenshot({ path: testInfo.outputPath('activity-recorded-assessment.png') })
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(opener).toBeFocused()
    await opener.press('Enter')
    await openApplication.press('Enter')
    const original = main.locator(`[data-home-record="application:${applicationId}"]`)
    const viewActivity = original.getByRole('button', { name: 'View application activity', exact: true })
    await expect(viewActivity).toBeFocused()
    const target = await viewActivity.boundingBox()
    expect(target?.width).toBeGreaterThanOrEqual(44)
    expect(target?.height).toBeGreaterThanOrEqual(44)
    await expect(original.getByText(`CV version: ${materials.cv_version}`, { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('original-application-from-activity.png') })
    expect(assessmentReads).toEqual(Array(4).fill(matchingPath))
    expect(activityReads[0]).toEqual(RANGE)
    expect(cardListReads).toEqual([])
    expect(cardReads).toEqual([])
    expect(matchReads).toEqual([])
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`NS-15 Activity opens the exact unassessed application with read retry at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const targetId = 'a0000000-0000-4000-8000-000000000074'
    const otherId = 'a0000000-0000-4000-8000-000000000075'
    const target = {
      ...operation(46, 'application_recorded', '2026-12-31T23:15:00.000Z', MISSING_CARD_KEY),
      subject_key: `application_recorded:${targetId}`,
    }
    const other = {
      ...operation(47, 'application_recorded', '2026-12-31T23:14:00.000Z', CARD_KEY),
      subject_key: `application_recorded:${otherId}`,
    }
    const invalid = operation(48, 'application_recorded', '2026-12-31T23:13:00.000Z', CARD_KEY)
    const changed = operation(49, 'application_status_changed', '2026-12-31T23:12:00.000Z', CARD_KEY)
    const cv = 'Bewerbung zur barrierefreien Fahrgastinformation und regionalen Schienenverkehrsentwicklung (DEMO)'
    const appliedOn = '2026-12-30'
    const record = {
      application_id: targetId, card_key: MISSING_CARD_KEY, status: 'interviewing', applied_on: appliedOn,
      created_at: target.occurred_at, updated_at: target.occurred_at, cv_version: cv, cover_letter_version: 'Target letter v2',
    }
    let overviewAvailable = true
    let rejectedOverviews = 0
    let retriedOverviews = 0
    const { navigation, cardReads, cardListReads, matchReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
      events: [target, other, invalid, changed],
      activityWorkspaceFile: APPLICATION_WORKSPACE_FILE,
      applicationStatuses: [
        { event_id: target.event_id, application_id: targetId, status: 'applied', applied_on: appliedOn, cv_version: cv },
        { event_id: other.event_id, application_id: otherId, status: 'applied', applied_on: appliedOn, cv_version: 'Other CV' },
        { event_id: invalid.event_id, application_id: targetId, status: 'applied', applied_on: appliedOn, cv_version: 'Unverified CV' },
        { event_id: changed.event_id, status: 'interviewing' },
      ],
      readLinkedJobs: () => [
        { card_key: CARD_KEY, card_title: JOB_TITLE, card_missing: false },
        { card_key: MISSING_CARD_KEY, card_title: null, card_missing: true },
      ],
      readOverview: route => {
        if (!overviewAvailable) {
          rejectedOverviews += 1
          return route.fulfill({ status: 503, json: { detail: 'Synthetic overview unavailable' } })
        }
        if (rejectedOverviews) retriedOverviews += 1
        return route.fulfill({ headers: workspaceReceipt(APPLICATION_WORKSPACE_FILE), json: {
          today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
          upcoming: { tasks: [], events: [] },
          your_search: { active: 2, awaiting_reply: 1, interviews: 1 }, recent_jobs: [], recent_activity: [],
          applications: [
            { record: { ...record, application_id: otherId, card_key: CARD_KEY, cv_version: 'Other CV' }, card_title: JOB_TITLE, card_missing: false },
            { record, card_title: JOB_TITLE, card_missing: true },
          ],
          ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
        } })
      },
    })
    await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const main = page.getByRole('main')
    const targetRow = main.getByRole('listitem').filter({ hasText: cv })
    const directAction = (container) => container.getByRole('button', { name: 'Open application', exact: true })
    await expect(directAction(main)).toHaveCount(2)
    await expect(targetRow.getByText('Job deleted', { exact: true })).toBeVisible()
    await expect(targetRow.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
    await expect(main.getByRole('button', { name: 'View attached assessment', exact: true })).toHaveCount(0)
    const opener = directAction(targetRow)
    const openerBox = await opener.boundingBox()
    expect(openerBox?.width).toBeGreaterThanOrEqual(44)
    expect(openerBox?.height).toBeGreaterThanOrEqual(44)
    await page.screenshot({ path: testInfo.outputPath('activity-direct-application.png') })

    overviewAvailable = false
    await opener.press('Enter')
    const retry = main.getByRole('button', { name: 'Retry Home', exact: true })
    await expect(retry).toBeFocused()
    expect(rejectedOverviews).toBeGreaterThan(0)
    overviewAvailable = true
    await retry.press('Enter')
    const original = main.locator(`[data-home-record="application:${targetId}"]`)
    await expect(original.getByRole('button', { name: 'View application activity', exact: true })).toBeFocused()
    await expect(original.getByText(`CV version: ${cv}`, { exact: true })).toBeVisible()
    await expect(original.getByText('Cover letter version: Target letter v2', { exact: true })).toBeVisible()
    await expect(original.getByText('CV version: Other CV', { exact: true })).toHaveCount(0)
    expect(retriedOverviews).toBe(1)
    expect(cardListReads).toEqual([])
    expect(cardReads).toEqual([])
    expect(matchReads).toEqual([])
    expect(unexpected).toEqual([])
  })
}

test('Activity reveals the original application after it leaves the prior status filter', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { current } = savedMatchFixture()
  const applicationId = 'a0000000-0000-4000-8000-000000000073'
  const event = {
    ...operation(45, 'application_recorded', '2026-12-31T23:15:00.000Z', CARD_KEY),
    subject_key: `application_recorded:${applicationId}`,
  }
  const assessment = { match_id: current.match.match_id, revision: current.match.revision }
  const record = {
    application_id: applicationId, card_key: CARD_KEY, status: 'applied', applied_on: '2026-12-30',
    created_at: event.occurred_at, updated_at: event.occurred_at, assessment,
    cv_version: 'CV v3', cover_letter_version: null,
  }
  const { navigation, unexpected } = await openWorkspace({ page, context, baseURL }, {
    events: [event],
    activityWorkspaceFile: APPLICATION_WORKSPACE_FILE,
    applicationStatuses: [{ event_id: event.event_id, application_id: applicationId, status: 'applied', assessment }],
    readLinkedJobs: () => [{ card_key: CARD_KEY, card_title: null, card_missing: true }],
    readAssessment: route => route.fulfill({ headers: workspaceReceipt(APPLICATION_WORKSPACE_FILE), json: current.match }),
    readOverview: route => route.fulfill({ headers: workspaceReceipt(APPLICATION_WORKSPACE_FILE), json: {
      today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
      upcoming: { tasks: [], events: [] },
      your_search: { active: 1, awaiting_reply: 0, interviews: 0 }, recent_jobs: [], recent_activity: [],
      applications: [{ record, card_missing: true }],
      ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
    } }),
  })

  await navigation.getByRole('button', { name: 'Home', exact: true }).press('Enter')
  const main = page.getByRole('main')
  await main.getByText('Applications (1)', { exact: true }).click()
  const status = main.getByRole('combobox', { name: 'Application status', exact: true })
  await status.selectOption('applied')
  const original = main.locator(`[data-home-record="application:${applicationId}"]`)
  const viewActivity = original.getByRole('button', { name: 'View application activity', exact: true })
  await viewActivity.press('Enter')
  await main.getByRole('button', { name: 'View attached assessment', exact: true }).press('Enter')
  const recorded = main.getByRole('region', { name: 'Assessment attached to this application', exact: true })
  await expect(recorded.getByText('Application date: Date unavailable', { exact: true })).toBeVisible()
  await expect(recorded.getByText('This assessment was saved after the application date.', { exact: true })).toHaveCount(0)
  record.status = 'interviewing'
  await main.getByRole('button', { name: 'Open original application', exact: true }).press('Enter')

  await expect(original).toBeVisible()
  await expect(viewActivity).toBeFocused()
  await expect(original).toContainText('· interviewing ·')
  await expect(status).toHaveValue('all')
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  for (const [language, applications, view, details, progress, next, open, close, back, duration, prepare] of [
    ['en', 'Applications', 'View application activity', 'Application details', 'Progress history', 'Next interview', 'Open interview', 'Close interview', 'Back to applications', '45 minutes', 'View saved preparation'],
    ['zh-CN', '申请', '查看申请进展', '申请详情', '进展记录', '下一场面试', '打开面试', '关闭面试', '返回申请', '45分钟', '查看已保存的面试准备'],
    ['de', 'Bewerbungen', 'Bewerbungsverlauf ansehen', 'Bewerbungsdetails', 'Bewerbungsverlauf', 'Nächstes Vorstellungsgespräch', 'Gespräch öffnen', 'Gespräch schließen', 'Zurück zu den Bewerbungen', '45 Minuten', 'Gespeicherte Vorbereitung ansehen'],
    ['fr', 'Candidatures', 'Voir l’activité de la candidature', 'Détails de la candidature', 'Historique de la candidature', 'Prochain entretien', 'Ouvrir l’entretien', 'Fermer l’entretien', 'Revenir aux candidatures', '45 minutes', 'Consulter la préparation enregistrée'],
  ]) {
    test(`B1 application details connect progress and the next interview in ${language} at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 })
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
      const applicationId = operation(160, 'application_recorded', RANGE.from).event_id
      const otherId = operation(161, 'application_recorded', RANGE.from).event_id
      const interviewId = operation(162, 'event_recorded', RANGE.from).event_id
      const submitted = { ...operation(163, 'application_recorded', '2026-12-20T10:00:00Z', CARD_KEY),
        subject_key: `application_recorded:${applicationId}` }
      const unrelated = { ...operation(164, 'application_recorded', '2026-12-29T12:00:00Z', CARD_KEY),
        subject_key: `application_recorded:${otherId}` }
      const scheduled = { ...operation(165, 'event_recorded', '2026-12-30T12:00:00Z', CARD_KEY),
        subject_key: `event_recorded:${interviewId}` }
      const record = { application_id: applicationId, card_key: CARD_KEY, status: 'interviewing', applied_on: '2026-12-20',
        created_at: submitted.occurred_at, updated_at: scheduled.occurred_at }
      const interview = { event_id: interviewId, title: 'Gespräch mit der Fachabteilung (DEMO)', starts_at: '2027-01-04T10:00:00Z' }
      const company = 'Atelier für Verkehrsdaten · Réseau urbain (DEMO)'
      const preparation = 'Rückfragen zur Datenerhebung · Exemples d’analyse (DEMO)'
      const preparationPath = `/home/applications/${applicationId}/interviews/${interviewId}/preparation`
      const headers = workspaceReceipt(APPLICATION_WORKSPACE_FILE)
      const requests = []
      const { navigation, activityReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
        readCard: route => route.fulfill({ headers, json: CARD }),
        readOverview: route => route.fulfill({ headers, json: {
          today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] }, upcoming: { tasks: [], events: [] },
          your_search: { active: 1, awaiting_reply: 0, interviews: 1 }, recent_jobs: [], recent_activity: [],
          applications: [{ record, card_title: JOB_TITLE, card_missing: false }],
          ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
        } }),
        readActivity: (route, query) => route.fulfill({ headers, json: {
          events: [submitted, unrelated, scheduled].filter(event => event.occurred_at >= query.from), recording_started_at: RANGE.from,
          application_statuses: [submitted, unrelated].map((event, index) => ({ event_id: event.event_id,
            status: 'applied', application_id: index === 0 ? applicationId : otherId, applied_on: record.applied_on })),
          interview_origins: [{ activity_id: scheduled.event_id, application_id: applicationId, ...interview }],
          ...(query.application_id === applicationId && { application_detail: {
            ...record, card_title: JOB_TITLE, card_missing: false, company, next_interview: interview,
          } }),
        } }),
        readSavedRecord: (route, path) => {
          requests.push(path)
          return route.fulfill({ headers, json: {
            type: 'event', id: interviewId, card_key: CARD_KEY, card_missing: false, source: 'Home', title: interview.title,
            fields: [
              { label: 'Starts at', value: interview.starts_at }, { label: 'Ends at', value: '2027-01-04T10:45:00Z' },
              { label: 'Job', value: JOB_TITLE }, { label: 'Company', value: company },
            ],
            interview: { application_id: applicationId, applied_on: record.applied_on, has_saved_reflection: false, has_saved_preparation: true },
          } })
        },
        readInterviewNote: (route, path) => {
          requests.push(path)
          return route.fulfill({ headers, json: { application_id: applicationId, event_id: interviewId, text: preparation, revision: 1 } })
        },
      })
      await navigation.getByRole('button', { name: 'Home', exact: true }).press('Enter')
      await page.locator('.app-shell__language').selectOption(language)
      const main = page.getByRole('main')
      await main.getByText(`${applications} (1)`, { exact: true }).press('Enter')
      const origin = main.getByRole('button', { name: view, exact: true })
      await origin.press('Enter')

      await expect(main.getByRole('heading', { name: details, level: 1 })).toBeFocused()
      const summary = main.getByRole('region', { name: JOB_TITLE, exact: true })
      await expect(summary.getByText(company, { exact: true })).toBeVisible()
      await expect(summary.locator('time')).toHaveAttribute('datetime', record.applied_on)
      await expect(summary.locator('time')).not.toHaveText(record.applied_on)
      await expect(main.getByRole('heading', { name: progress, level: 2 })).toBeVisible()
      await expect(main.getByRole('listitem')).toHaveCount(2)
      const nextInterview = main.getByRole('region', { name: next, exact: true })
      await expect(nextInterview.getByText(interview.title)).toBeVisible()
      expect((await summary.boundingBox())?.y).toBe((await nextInterview.boundingBox())?.y)
      expect(await main.evaluate(element => element.scrollWidth === element.clientWidth)).toBe(true)
      expect(activityReads.find(query => query.application_id)).toEqual({ ...RANGE, application_id: applicationId })
      expect(requests).toEqual([])
      await page.screenshot({ path: testInfo.outputPath('b1-application.png'), animations: 'disabled' })
      const interviewAction = nextInterview.getByRole('button', { name: open, exact: true })
      await interviewAction.press('Enter')
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByRole('heading', { name: interview.title, exact: true })).toBeVisible()
      await expect(dialog.getByText(duration, { exact: true })).toBeVisible()
      await expect(dialog.getByText(company, { exact: true })).toBeVisible()
      await expect(dialog.locator(`time[datetime="${record.applied_on}"]`)).toBeVisible()
      expect(requests).toEqual([`/search/records/event/${interviewId}`])
      const prep = dialog.getByRole('button', { name: prepare, exact: true })
      await expect(prep).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('b1-interview.png'), animations: 'disabled' })
      await prep.press('Enter')
      await expect(dialog.getByText(preparation, { exact: true })).toBeVisible()
      expect(requests).toEqual([`/search/records/event/${interviewId}`, preparationPath])
      await page.keyboard.press('Escape')
      await expect(prep).toBeFocused()
      await dialog.getByRole('button', { name: close, exact: true }).press('Enter')
      await expect(interviewAction).toBeFocused()
      if (language === 'en') {
        const range = main.getByRole('combobox', { name: 'Time range', exact: true })
        await range.focus()
        await range.selectOption('7')
        await expect(main.getByRole('listitem')).toHaveCount(1)
        await expect(range).toBeFocused()
        const job = summary.getByRole('button', { name: 'View linked job', exact: true })
        await job.press('Enter')
        await expect(dialog.getByRole('heading', { name: JOB_TITLE, exact: true })).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(job).toBeFocused()
      }
      const palette = () => summary.evaluate(element => getComputedStyle(element).backgroundColor)
      expect(await palette()).toBe('rgb(45, 45, 45)')
      await page.emulateMedia({ colorScheme: 'light' })
      await expect.poll(palette).toBe('rgb(255, 255, 255)')
      await page.screenshot({ path: testInfo.outputPath('b1-application-light.png'), animations: 'disabled' })
      await main.getByRole('button', { name: back, exact: true }).press('Enter')
      await expect(origin).toBeFocused()
      expect(unexpected).toEqual([])
    })
  }
}

test('NS-06 Activity opens a verified interview and returns focus to the same activity', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const applicationId = 'a0000000-0000-4000-8000-000000000074'
  const otherApplicationId = 'a0000000-0000-4000-8000-000000000075'
  const interviewId = 'a0000000-0000-4000-8000-000000000076'
  const otherInterviewId = 'a0000000-0000-4000-8000-000000000077'
  const recorded = {
    ...operation(46, 'event_recorded', '2026-12-31T23:15:00.000Z', MISSING_CARD_KEY),
    subject_key: `event_recorded:${interviewId}`,
  }
  const unrelated = {
    ...operation(47, 'event_recorded', '2026-12-31T23:14:00.000Z', CARD_KEY),
    subject_key: `event_recorded:${otherInterviewId}`,
  }
  const adjusted = operation(48, 'event_adjusted', '2026-12-31T23:13:00.000Z', MISSING_CARD_KEY)
  const interviewPath = `/search/records/event/${interviewId}`
  const applicationPath = `/search/records/application/${applicationId}`
  const reads = []
  const { navigation, cardReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    events: [recorded, unrelated, adjusted],
    activityWorkspaceFile: INTERVIEW_WORKSPACE_FILE,
    readLinkedJobs: () => [{ card_key: MISSING_CARD_KEY, card_title: null, card_missing: true }],
    interviewOrigins: [
      { activity_id: recorded.event_id, event_id: interviewId, application_id: applicationId },
      { activity_id: unrelated.event_id, event_id: interviewId, application_id: otherApplicationId },
      { activity_id: adjusted.event_id, event_id: interviewId, application_id: applicationId },
    ],
    readSavedRecord: (route, path) => {
      expect(route.request().headers()[EXPECTED_WORKSPACE_HEADER]).toBe(INTERVIEW_WORKSPACE_FILE)
      reads.push(path)
      if (path === interviewPath) return route.fulfill({ headers: workspaceReceipt(INTERVIEW_WORKSPACE_FILE), json: {
        type: 'event', id: interviewId, card_key: MISSING_CARD_KEY, card_missing: true,
        source: 'Home', title: reads.length === 1 ? 'Wrong saved interview' : 'Exact saved interview',
        fields: [{ label: 'Status', value: 'scheduled' }],
        interview: { application_id: reads.length === 1 ? otherApplicationId : applicationId, has_saved_reflection: false },
      } })
      expect(path).toBe(applicationPath)
      return route.fulfill({ headers: workspaceReceipt(INTERVIEW_WORKSPACE_FILE), json: {
        type: 'application', id: applicationId, card_key: MISSING_CARD_KEY, card_missing: true,
        source: 'Home', title: 'Exact original application', fields: [{ label: 'Status', value: 'applied' }],
      } })
    },
  })
  await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  const main = page.getByRole('main')
  const open = main.getByRole('button', { name: 'Open saved interview', exact: true })
  await expect(open).toHaveCount(1)
  await expect(open.locator('..').getByText('Job deleted', { exact: true })).toBeVisible()
  expect(reads).toEqual([])
  await open.press('Enter')
  const interview = page.getByRole('dialog', { name: 'Saved interview' })
  await expect(interview.getByRole('alert')).toBeVisible()
  await expect(interview.getByRole('heading', { name: 'Wrong saved interview' })).toHaveCount(0)
  await interview.getByRole('button', { name: 'Retry opening record', exact: true }).press('Enter')
  await expect(interview.getByRole('heading', { name: 'Exact saved interview' })).toBeVisible()
  await interview.getByRole('button', { name: 'Open original application', exact: true }).press('Enter')
  const original = page.getByRole('dialog', { name: 'Search record' })
  await expect(original.getByRole('heading', { name: 'Exact original application' })).toBeVisible()
  await original.getByRole('button', { name: 'Back to interview', exact: true }).press('Enter')
  await expect(interview.getByRole('button', { name: 'Open original application', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(interview).toHaveCount(0)
  await expect(open).toBeFocused()
  expect(reads).toEqual([interviewPath, interviewPath, applicationPath])
  expect(cardReads).toEqual([])
  expect(unexpected).toEqual([])
})

test('R052-01 Activity waits for an initial workspace receipt before opening an interview', async ({ page, context, baseURL }) => {
  const applicationId = 'a0000000-0000-4000-8000-000000000074'
  const interviewId = 'a0000000-0000-4000-8000-000000000076'
  const title = 'Gespräch zur kommunalen Verkehrsplanung'
  const recorded = {
    ...operation(46, 'event_recorded', '2026-12-31T23:15:00.000Z', MISSING_CARD_KEY),
    subject_key: `event_recorded:${interviewId}`,
  }
  const interviewPath = `/search/records/event/${interviewId}`
  const reads = []
  const { navigation, activityReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    readActivity: (route, _query, count) => route.fulfill({
      headers: count === 1 ? undefined : workspaceReceipt(INTERVIEW_WORKSPACE_FILE),
      json: {
        events: [recorded], recording_started_at: recorded.occurred_at,
        interview_origins: [{ activity_id: recorded.event_id, event_id: interviewId, application_id: applicationId,
          title, starts_at: '2027-01-04T11:00:00+00:00' }],
      },
    }),
    readSavedRecord: (route, path) => {
      reads.push({ path, file: route.request().headers()[EXPECTED_WORKSPACE_HEADER] })
      return route.fulfill({ headers: workspaceReceipt(INTERVIEW_WORKSPACE_FILE), json: {
        type: 'event', id: interviewId, card_key: MISSING_CARD_KEY, card_missing: true, source: 'Home', title,
        fields: [{ label: 'Status', value: 'scheduled' }],
        interview: { application_id: applicationId, has_saved_reflection: false },
      } })
    },
  })
  await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  const open = page.getByRole('button', { name: /^Open saved interview:/ })
  await expect(page.getByText('Event recorded', { exact: true })).toBeVisible()
  await expect(open).toHaveCount(0)
  await expect(page.getByRole('status')).toContainText('Refresh activity to open this interview')
  expect(reads).toEqual([])
  await page.getByRole('button', { name: 'Refresh activity', exact: true }).press('Enter')
  await open.press('Enter')
  const interview = page.getByRole('dialog', { name: 'Saved interview' })
  await expect(interview.getByRole('heading', { name: title })).toBeVisible()
  expect(activityReads).toEqual([RANGE, RANGE])
  expect(reads).toEqual([{ path: interviewPath, file: INTERVIEW_WORKSPACE_FILE }])
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R052-01 Activity keeps saved interview preparation in the verified workspace at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const workspaceFile = INTERVIEW_WORKSPACE_FILE
    const copiedFile = 'b'.repeat(64)
    const applicationId = 'a0000000-0000-4000-8000-000000000074'
    const interviewId = 'a0000000-0000-4000-8000-000000000076'
    const title = 'Gespräch zur kommunalen Verkehrsplanung'
    const startsAt = '2027-01-04T11:00:00+00:00'
    const originalNote = 'Original workspace preparation for this interview.'
    const copiedNote = 'Copied workspace preparation for the same interview key.'
    const recorded = {
      ...operation(46, 'event_recorded', '2026-12-31T23:15:00.000Z', MISSING_CARD_KEY),
      subject_key: `event_recorded:${interviewId}`,
    }
    const interviewPath = `/search/records/event/${interviewId}`
    const notePath = `/home/applications/${applicationId}/interviews/${interviewId}/preparation`
    const reads = []
    let copied = false
    const { navigation, unexpected } = await openWorkspace({ page, context, baseURL }, {
      readActivity: route => route.fulfill({ headers: workspaceReceipt(workspaceFile), json: {
        events: [recorded], recording_started_at: recorded.occurred_at,
        interview_origins: [{ activity_id: recorded.event_id, event_id: interviewId, application_id: applicationId, title, starts_at: startsAt }],
      } }),
      readSavedRecord: (route, path) => {
        expect(path).toBe(interviewPath)
        reads.push({ path, file: route.request().headers()[EXPECTED_WORKSPACE_HEADER] })
        if (copied) return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
        return route.fulfill({ headers: workspaceReceipt(workspaceFile), json: {
          type: 'event', id: interviewId, card_key: MISSING_CARD_KEY, card_missing: true,
          source: 'Home', title, fields: [{ label: 'Starts at', value: startsAt }],
          interview: { application_id: applicationId, has_saved_reflection: false, has_saved_preparation: true },
        } })
      },
      readInterviewNote: (route, path) => {
        expect(path).toBe(notePath)
        reads.push({ path, file: route.request().headers()[EXPECTED_WORKSPACE_HEADER] })
        return route.fulfill({
          headers: copied && width === 900 ? undefined : workspaceReceipt(copied ? copiedFile : workspaceFile),
          json: { application_id: applicationId, event_id: interviewId, text: copied ? copiedNote : originalNote, revision: 1 },
        })
      },
    })
    await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const open = page.getByRole('button', { name: /^Open saved interview:/ })
    await open.press('Enter')

    const interview = page.getByRole('dialog', { name: 'Saved interview' })
    await expect(interview.locator(`time[datetime="${startsAt}"]`)).toBeVisible()
    expect(reads.map(({ path }) => path)).toEqual([interviewPath])
    copied = true
    await interview.getByRole('button', { name: 'View saved preparation', exact: true }).press('Enter')
    await expect(interview.getByRole('alert')).toHaveText('Open the original data file to read this note.')
    await expect(interview.getByText(copiedNote)).toHaveCount(0)
    await expect(interview.locator(`time[datetime="${startsAt}"]`)).toBeVisible()

    copied = false
    await interview.getByRole('button', { name: 'Retry preparation', exact: true }).press('Enter')
    await expect(interview.getByText(originalNote)).toBeVisible()
    await interview.getByRole('button', { name: 'Back from preparation to interview', exact: true }).press('Enter')
    await interview.getByRole('button', { name: 'Close interview', exact: true }).press('Enter')
    await expect(open).toBeFocused()

    copied = true
    await open.press('Enter')
    await expect(interview.getByRole('alert')).toHaveText('Could not open this record from the original data file.')
    await expect(interview.getByRole('heading', { name: title })).toHaveCount(0)
    copied = false
    await interview.getByRole('button', { name: 'Retry opening record', exact: true }).press('Enter')
    await expect(interview.locator(`time[datetime="${startsAt}"]`)).toBeVisible()
    expect(reads).toEqual([interviewPath, notePath, notePath, interviewPath, interviewPath]
      .map(path => ({ path, file: workspaceFile })))
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`NS-06 recent interview adjustments identify the exact saved record at ${width}px`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const applicationId = 'a0000000-0000-4000-8000-000000000071'
    const firstId = 'a0000000-0000-4000-8000-000000000072'
    const secondId = 'a0000000-0000-4000-8000-000000000073'
    const title = 'Gespräch mit der Fachabteilung'
    const first = { ...operation(47, 'event_adjusted', '2026-12-31T23:15:00.000Z', CARD_KEY),
      subject_key: `event_adjusted:${firstId}:3` }
    const second = { ...operation(48, 'event_adjusted', '2026-12-31T23:14:00.000Z', CARD_KEY),
      subject_key: `event_adjusted:${secondId}:1` }
    const legacy = operation(49, 'event_adjusted', '2026-12-31T23:13:00.000Z', CARD_KEY)
    const mismatched = { ...operation(56, 'event_adjusted', '2026-12-31T23:12:00.000Z', CARD_KEY),
      subject_key: `event_adjusted:${secondId}:2` }
    const recording = { ...operation(46, 'event_recorded', '2026-12-20T15:00:00.000Z', CARD_KEY),
      subject_key: `event_recorded:${secondId}` }
    const events = [recording, first, second, legacy, mismatched]
    const origins = [
      { activity_id: first.event_id, event_id: firstId, application_id: applicationId,
        title, starts_at: '2027-01-04T11:00:00Z', adjusted_revision: 3, cancelled: false },
      { activity_id: second.event_id, event_id: secondId, application_id: applicationId,
        title, starts_at: '2027-01-06T13:00:00Z', adjusted_revision: 1, cancelled: true },
    ]
    const recordReads = []
    const { navigation, activityReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
      readActivity: (route, query) => route.fulfill({ headers: workspaceReceipt(INTERVIEW_WORKSPACE_FILE), json: {
        events: events.filter(row => row.occurred_at >= query.from),
        recording_started_at: recording.occurred_at,
        interview_origins: [...origins, { ...origins[0], activity_id: legacy.event_id },
          { ...origins[1], activity_id: mismatched.event_id },
          { activity_id: recording.event_id, event_id: secondId, application_id: applicationId, title,
            starts_at: origins[1].starts_at, cancelled: true,
            recorded_title: title, recorded_starts_at: '2027-01-02T09:00:00Z', recorded_cancelled: false }],
      } }),
      readSavedRecord: (route, path) => {
        expect(route.request().headers()[EXPECTED_WORKSPACE_HEADER]).toBe(INTERVIEW_WORKSPACE_FILE)
        recordReads.push(path)
        if (recordReads.length === 1) return route.fulfill({ status: 503, json: { detail: 'synthetic failure' } })
        const id = path.split('/').at(-1)
        expect([firstId, secondId]).toContain(id)
        return route.fulfill({ headers: workspaceReceipt(INTERVIEW_WORKSPACE_FILE), json: { type: 'event', id, title, card_key: CARD_KEY, card_missing: false, source: 'Home',
          fields: [{ label: 'Status', value: id === secondId ? 'cancelled' : 'scheduled' }],
          interview: { application_id: applicationId, has_saved_reflection: false } } })
      },
    })
    await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const main = page.getByRole('main')
    await expect(main.getByText('Event recorded', { exact: true })).toBeVisible()
    const recordedRow = main.getByRole('listitem').filter({ hasText: 'Event recorded' })
    await expect(recordedRow).toContainText(`Original interview: ${title} · 2 Jan 2027, 10:00 · Scheduled`)
    await expect(recordedRow).toContainText(`Current interview: ${title} · 6 Jan 2027, 14:00 · Cancelled`)
    const recordedAction = recordedRow.getByRole('button', { name: `Open saved interview: ${title} · 6 Jan 2027, 14:00`, exact: true })
    await recordedRow.getByRole('button', { name: 'Open job', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(recordedAction).toBeFocused()
    await expect(recordedAction).toHaveAccessibleDescription('Event recorded Current interview is cancelled.')
    await main.getByRole('combobox', { name: 'Time range', exact: true }).selectOption('7')
    await expect(main.getByText('Event recorded', { exact: true })).toHaveCount(0)
    const firstAction = main.getByRole('button', { name: `Open saved interview: ${title} · 4 Jan 2027, 12:00`, exact: true })
    const secondAction = main.getByRole('button', { name: `Open saved interview: ${title} · 6 Jan 2027, 14:00`, exact: true })
    await expect(main.getByRole('button', { name: /^Open saved interview/ })).toHaveCount(2)
    await expect(secondAction.locator('..')).toContainText('Cancelled')
    expect(recordReads).toEqual([])
    await firstAction.press('Enter')
    const viewer = page.getByRole('dialog', { name: 'Saved interview' })
    await expect(viewer.getByRole('alert')).toBeVisible()
    await viewer.getByRole('button', { name: 'Retry opening record', exact: true }).press('Enter')
    await expect(viewer.getByText('scheduled', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(firstAction).toBeFocused()
    await expect(firstAction).toHaveAccessibleDescription('Event adjusted Current interview is scheduled.')
    await secondAction.press('Enter')
    await expect(viewer.getByText('cancelled', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(secondAction).toBeFocused()
    await expect(secondAction).toHaveAccessibleDescription('Event adjusted Current interview is cancelled.')
    expect(activityReads.slice(0, 2)).toEqual([RANGE, WINTER_WEEK])
    expect(recordReads).toEqual([`/search/records/event/${firstId}`, `/search/records/event/${firstId}`, `/search/records/event/${secondId}`])
    expect(unexpected).toEqual([])
  })
}

test('NS-06 Activity reopens the exact application from a recent status change', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const applicationId = 'a0000000-0000-4000-8000-000000000074'
  const otherApplicationId = 'a0000000-0000-4000-8000-000000000075'
  const transitionId = 'a0000000-0000-4000-8000-000000000076'
  const unrelatedTransitionId = 'a0000000-0000-4000-8000-000000000077'
  const recorded = {
    ...operation(46, 'application_recorded', '2026-12-20T15:00:00.000Z', MISSING_CARD_KEY),
    subject_key: `application_recorded:${applicationId}`,
  }
  const changed = {
    ...operation(47, 'application_status_changed', '2026-12-31T23:15:00.000Z', MISSING_CARD_KEY),
    subject_key: `application_status_changed:${transitionId}`,
  }
  const mismatch = {
    ...operation(48, 'application_status_changed', '2026-12-31T23:14:00.000Z', CARD_KEY),
    subject_key: `application_status_changed:${unrelatedTransitionId}`,
  }
  const previous = operation(49, 'application_status_changed', '2026-12-31T23:12:00.000Z', CARD_KEY)
  const events = [recorded, changed, mismatch, previous]
  const statuses = [
    { event_id: recorded.event_id, status: 'applied', application_id: applicationId, applied_on: '2026-12-20' },
    { event_id: changed.event_id, status: 'withdrawn', transition_origin: { application_id: applicationId, transition_id: transitionId } },
    { event_id: mismatch.event_id, status: 'rejected', transition_origin: { application_id: otherApplicationId, transition_id: transitionId } },
    { event_id: previous.event_id, status: 'offer' },
  ]
  const linkedJobs = [
    { card_key: CARD_KEY, card_title: JOB_TITLE, card_missing: false },
    { card_key: MISSING_CARD_KEY, card_title: null, card_missing: true },
  ]
  const record = {
    application_id: applicationId, card_key: MISSING_CARD_KEY, status: 'withdrawn', applied_on: '2026-12-20',
    created_at: recorded.occurred_at, updated_at: changed.occurred_at, cv_version: 'Exact CV',
  }
  const { navigation, activityReads, cardReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    readActivity: (route, query) => {
      const headers = workspaceReceipt(APPLICATION_WORKSPACE_FILE)
      if (query.include_application_statuses !== 'true') return route.fulfill({ headers, json: { events, recording_started_at: recorded.occurred_at } })
      const visible = events.filter(event => event.occurred_at >= query.from)
      return route.fulfill({ headers, json: {
        events: visible, recording_started_at: recorded.occurred_at, linked_jobs: linkedJobs,
        application_statuses: statuses.filter(status => visible.some(event => event.event_id === status.event_id)),
      } })
    },
    readOverview: route => route.fulfill({ headers: workspaceReceipt(APPLICATION_WORKSPACE_FILE), json: {
      today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
      upcoming: { tasks: [], events: [] }, your_search: { active: 1, awaiting_reply: 1, interviews: 0 },
      recent_jobs: [], recent_activity: [],
      applications: [
        { record: { ...record, application_id: otherApplicationId, card_key: CARD_KEY, status: 'offer', cv_version: 'Other CV' }, card_title: JOB_TITLE, card_missing: false },
        { record, card_title: JOB_TITLE, card_missing: true },
      ],
      ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
    } }),
  })
  await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  const main = page.getByRole('main')
  await expect(main.getByText('Application recorded · Applied', { exact: true })).toBeVisible()
  await main.getByRole('combobox', { name: 'Time range', exact: true }).selectOption('7')
  await expect(main.getByText('Application recorded · Applied', { exact: true })).toHaveCount(0)
  const row = main.getByRole('listitem').filter({ hasText: 'Application status changed · Withdrawn' })
  await expect(row.getByText('Job deleted', { exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
  const open = row.getByRole('button', { name: 'Open application', exact: true })
  await expect(main.getByRole('button', { name: 'Open application', exact: true })).toHaveCount(1)
  expect(activityReads.slice(0, 2)).toEqual([RANGE, WINTER_WEEK])
  await open.press('Enter')
  const original = main.locator(`[data-home-record="application:${applicationId}"]`)
  await expect(original.getByRole('button', { name: 'View application activity', exact: true })).toBeFocused()
  await expect(original.getByText('CV version: Exact CV', { exact: true })).toBeVisible()
  await expect(original.getByText('CV version: Other CV', { exact: true })).toHaveCount(0)
  expect(cardReads).toEqual([])
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`Activity reads a saved match without editing it at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const { current, stale, label, reason, evidence, quotedPosting } = savedMatchFixture()
    const wrong = { ...current, match: { ...current.match, card_key: MISSING_CARD_KEY } }
    const empty = { ...current, match: null }
    const reverifiedTitle = `${JOB_TITLE} – aktualisierte Angaben`
    const releaseRead = Promise.withResolvers()
    const lateResponse = Promise.withResolvers()
    const releaseCurrentReview = Promise.withResolvers()
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) {
        diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
      }
    })
    const { navigation, activityReads, cardListReads, cardReads, matchReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
      readLinkedJobs: attempt => attempt === 2 ? undefined : [{
        card_key: CARD_KEY, card_title: attempt === 3 ? reverifiedTitle : JOB_TITLE, card_missing: false,
      }],
      readMatch: async (route, attempt) => {
        if (!tablet) {
          if (attempt === 4) return route.fulfill({ status: 404, json: { detail: 'match.card_not_found' } })
          if (attempt === 3) await releaseCurrentReview.promise
          return route.fulfill({ json: attempt === 2 ? stale : current })
        }
        if (attempt === 2) return route.fulfill({ status: 503, json: { detail: 'Synthetic saved review unavailable' } })
        if (attempt === 5) return route.fulfill({ status: 404, json: { detail: 'Synthetic unclassified missing route' } })
        if (attempt === 6) {
          await releaseRead.promise
          try {
            return await route.fulfill({ json: stale })
          } finally {
            lateResponse.resolve()
          }
        }
        return route.fulfill({ json: attempt === 1 ? wrong : attempt === 3 ? empty : current })
      },
    })
    await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const row = page.getByRole('main').getByRole('listitem').filter({ hasText: tablet ? 'Job saved' : 'Application status changed' })
    const opener = row.getByRole('button', { name: 'Open job', exact: true })
    await opener.press('Enter')
    const dialog = page.getByRole('dialog')
    const cardTitle = dialog.getByRole('heading', { name: JOB_TITLE, exact: true })
    const trigger = dialog.getByRole('button', { name: 'View saved match', exact: true })
    const plan = dialog.getByRole('button', { name: 'Plan follow-up', exact: true })
    await expect(cardTitle).toBeVisible()
    await expect(trigger).toBeEnabled()
    if (!tablet) await expect(plan).toBeEnabled()
    expect(cardReads).toEqual([CARD_PATH])
    expect(matchReads).toEqual([])

    await trigger.press('Enter')
    const panel = dialog.getByRole('region', { name: 'Saved match review', exact: true })
    const heading = panel.getByRole('heading', { name: 'Saved match review', exact: true })
    const read = panel.getByRole('button', { name: 'Read saved review', exact: true })
    const handoff = panel.getByRole('button', { name: 'Open match in Card library', exact: true })
    await expect(heading).toBeFocused()
    await expect.poll(() => matchReads).toEqual([MATCH_PATH])
    if (tablet) {
      const error = panel.getByRole('alert')
      const noReview = panel.getByText('No saved match review for this job.', { exact: true })
      await expect(error).toHaveText('Could not load this local review. Try reading again or close to continue with the Card.')
      await expect(panel.getByRole('heading', { name: 'Advantages', exact: true })).toHaveCount(0)
      await expect(noReview).toHaveCount(0)
      await read.press('Enter')
      await expect.poll(() => matchReads).toEqual([MATCH_PATH, MATCH_PATH])
      await expect(read).toBeEnabled()
      await expect(error).toHaveText('Could not read the review. Existing results and drafts remain unchanged.')
      await expect(noReview).toHaveCount(0)
      await read.press('Enter')
      await expect(noReview).toBeVisible()
      await expect(error).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('activity-saved-match-empty.png'), animations: 'disabled' })
      await read.press('Enter')
    }
    await expect(panel.getByRole('heading', { name: 'Advantages', exact: true })).toBeVisible()
    await expect(panel.getByRole('heading', { name: 'Explicit gaps', exact: true })).toBeVisible()
    await expect(panel.getByText(/0 unknown judgments; 1 of 1 items linked to confirmed evidence/)).toBeVisible()
    await expect(panel.getByText(/^Inputs current at last read\./)).toBeVisible()
    await expect(handoff).toHaveCount(0)
    if (!tablet) {
      await read.press('Enter')
      await expect(panel.getByText(/^Needs re-evaluation: profile\./)).toBeVisible()
      await expect(handoff).toBeVisible()
    }
    const group = panel.locator('summary').filter({ hasText: 'Abilities · kommunale Datenanalyse' })
    await group.press('Enter')
    const evidenceText = panel.getByText(`${label} — ${evidence}`, { exact: true })
    await expect(evidenceText).toBeVisible()
    await expect(panel.getByText(`User-confirmed judgment — ${reason}`, { exact: true })).toBeVisible()
    await panel.getByText('Posting source context (snapshot)', { exact: true }).press('Enter')
    await expect(panel.getByText(quotedPosting, { exact: true })).toBeVisible()
    const mutation = panel.getByRole('button', { name: /^(Start local review|Review current inputs|Re-evaluate current inputs|Confirm or correct .+|Save judgment)$/ })
    await expect(mutation).toHaveCount(0)
    await evidenceText.scrollIntoViewIfNeeded()
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('activity-saved-match-evidence.png'), animations: 'disabled' })
    if (tablet) {
      await read.press('Enter')
      await expect(panel.getByRole('alert')).toContainText('Could not read the review.')
      await expect(evidenceText).toBeVisible()
      await expect(read).toBeEnabled()
      try {
        await read.press('Enter')
        await expect.poll(() => matchReads.length).toBe(6)
        await expect(read).toHaveAttribute('aria-disabled', 'true')
        await expect(read).toBeFocused()
        await page.keyboard.press('Enter')
        await page.keyboard.press('Escape')
        await expect(panel).toHaveCount(0)
        await expect(cardTitle).toBeVisible()
        await expect(trigger).toBeFocused()
        expect(matchReads).toEqual(Array(6).fill(MATCH_PATH))
        await page.keyboard.press('Enter')
        await expect(panel.getByText(/^Inputs current at last read\./)).toBeVisible()
      } finally {
        releaseRead.resolve()
      }
      await lateResponse.promise
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(panel.getByText(/^Inputs current at last read\./)).toBeVisible()
      await expect(panel.getByText(/^Needs re-evaluation:/)).toHaveCount(0)
      await expect(heading).toBeFocused()
    } else {
      try {
        await read.press('Enter')
        await expect.poll(() => matchReads.length).toBe(3)
        await handoff.focus()
        await expect(handoff).toBeFocused()
      } finally {
        releaseCurrentReview.resolve()
      }
      await expect(panel.getByText(/^Inputs current at last read\./)).toBeVisible()
      await expect(handoff).toHaveCount(0)
      await expect(heading).toBeFocused()
      await panel.getByText('Input versions and posting context', { exact: true }).press('Enter')
      await expect(panel.getByText(/Current Profile 1/)).toBeVisible()
      await expect(plan).toBeEnabled()
      await read.press('Enter')
      await expect(panel.getByText(/^This job was deleted\. The saved review reflects earlier inputs\./)).toBeVisible()
      await expect(evidenceText).toBeVisible()
      await expect(panel.getByText(/^Inputs current at last read\./)).toHaveCount(0)
      await expect(panel.getByText(/Current Profile 1/)).toHaveCount(0)
      await expect(plan).toHaveCount(0)
      await expect(handoff).toHaveCount(0)
      await expect(read).toHaveAttribute('aria-disabled', 'true')
      await page.screenshot({ path: testInfo.outputPath('activity-saved-match-deleted-job.png'), animations: 'disabled' })
    }
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(cardTitle).toBeVisible()
    await expect(trigger).toBeFocused()
    if (!tablet) {
      await expect(trigger).toHaveAttribute('aria-disabled', 'true')
      await page.keyboard.press('Enter')
      await expect(panel).toHaveCount(0)
      expect(matchReads).toEqual(Array(4).fill(MATCH_PATH))
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    if (tablet) await expect(opener).toBeFocused()
    else {
      await expect(row.getByText('Job deleted', { exact: true })).toBeVisible()
      await expect(opener).toHaveCount(0)
      const refresh = page.getByRole('button', { name: 'Refresh activity', exact: true })
      await expect(refresh).toBeFocused()
      await page.keyboard.press('Enter')
      await expect.poll(() => activityReads).toEqual([RANGE, RANGE])
      await expect(refresh).toBeEnabled()
      await expect(row.getByText('Job deleted', { exact: true })).toBeVisible()
      await expect(opener).toHaveCount(0)
      await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(4)
      expect(matchReads).toEqual(Array(4).fill(MATCH_PATH))
      await page.keyboard.press('Enter')
      await expect(opener).toHaveAccessibleDescription(`Current job: ${reverifiedTitle}`)
      await expect(row.getByText('Job deleted', { exact: true })).toHaveCount(0)
    }
    expect(activityReads).toEqual(tablet ? [RANGE] : [RANGE, RANGE, RANGE])
    expect(cardReads).toEqual([CARD_PATH])
    expect(cardListReads).toEqual([])
    expect(matchReads).toEqual(Array(tablet ? 7 : 4).fill(MATCH_PATH))
    expect(unexpected).toEqual([])
    expect(diagnostics.length).toBeLessThanOrEqual(tablet ? 2 : 1)
    for (const diagnostic of diagnostics) {
      expect(diagnostic).toEqual({ type: 'error', url: `${API}${MATCH_PATH}`, text: expect.stringMatching(tablet ? /404|503/ : /404/) })
    }
  })
}

test('Activity withdraws a follow-up when the job is deleted during Card exit', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const { current } = savedMatchFixture()
  const releaseRead = Promise.withResolvers()
  const { navigation, activityReads, cardListReads, cardReads, matchReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    readLinkedJobs: () => [{ card_key: CARD_KEY, card_title: JOB_TITLE, card_missing: false }],
    readMatch: async (route, attempt) => {
      if (attempt === 1) return route.fulfill({ json: current })
      await releaseRead.promise
      return route.fulfill({ status: 404, json: { detail: 'match.card_not_found' } })
    },
  })
  await page.addStyleTag({ content: 'dialog.posting-card-details { --motion-surface-exit: 15s; }' })
  await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  const main = page.getByRole('main')
  const row = main.getByRole('listitem').filter({ hasText: 'Application status changed' })
  await row.getByRole('button', { name: 'Open job', exact: true }).press('Enter')
  const card = page.locator('dialog.posting-card-details')
  const plan = card.getByRole('button', { name: 'Plan follow-up', exact: true })
  const rawPlan = card.locator('button').filter({ hasText: /^Plan follow-up$/ })
  await card.getByRole('button', { name: 'View saved match', exact: true }).press('Enter')
  await expect(card.getByText(/^Inputs current at last read\./)).toBeVisible()
  await expect(card).toHaveCSS('opacity', '1')
  try {
    await card.getByRole('button', { name: 'Read saved review', exact: true }).press('Enter')
    await expect.poll(() => matchReads).toEqual([MATCH_PATH, MATCH_PATH])
    await plan.press('Enter')
    await expect(card).toHaveAttribute('inert', '')
    expect(await card.evaluate(element => {
      const transitions = element.getAnimations()
      for (const transition of transitions) transition.pause()
      return transitions.length
    })).toBeGreaterThan(0)
    await expect(rawPlan).toHaveCount(1)
  } finally {
    releaseRead.resolve()
  }
  await expect(rawPlan).toHaveCount(0)
  await expect(card).toHaveAttribute('open', '')
  await expect(card.getByText(/^This job was deleted\. The saved review reflects earlier inputs\./)).toBeVisible()
  await card.evaluate(element => { for (const transition of element.getAnimations()) transition.finish() })
  await expect(card).toHaveCount(0)
  await expect(main.getByRole('heading', { name: 'Activity', level: 1, exact: true })).toBeVisible()
  await expect(row.getByText('Job deleted', { exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
  await expect(main.getByRole('button', { name: 'Refresh activity', exact: true })).toBeFocused()
  expect(activityReads).toEqual([RANGE])
  expect(cardReads).toEqual([CARD_PATH])
  expect(cardListReads).toEqual([])
  expect(matchReads).toEqual([MATCH_PATH, MATCH_PATH])
  expect(unexpected).toEqual([])
})

async function openActivityMatchHandoff(page, navigation) {
  await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  const row = page.getByRole('main').getByRole('listitem').filter({ hasText: 'Application status changed' })
  await row.getByRole('button', { name: 'Open job', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: JOB_TITLE, exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'View saved match', exact: true }).press('Enter')
  const panel = dialog.getByRole('region', { name: 'Saved match review', exact: true })
  await expect(panel.getByText(/^Needs re-evaluation: profile\./)).toBeVisible()
  return panel.getByRole('button', { name: 'Open match in Card library', exact: true })
}

for (const width of [1440, 900]) {
  test(`Activity match handoff refuses a same-key copy and retries the original at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const originalFile = 'b'.repeat(64)
    const copyFile = 'c'.repeat(64)
    const original = { ...CARD, revision: 1 }
    const copy = { ...original, posting_alias: 'Alias from a different workspace' }
    const { stale } = savedMatchFixture()
    const listScopes = []
    const detailScopes = []
    const matchScopes = []
    let activeFile = originalFile
    const { navigation, unexpected } = await openWorkspace({ page, context, baseURL }, {
      activityWorkspaceFile: originalFile,
      readCards: route => {
        listScopes.push(route.request().headers()[EXPECTED_WORKSPACE_HEADER])
        return route.fulfill({ headers: workspaceReceipt(activeFile), json: [activeFile === originalFile ? original : copy] })
      },
      readCard: route => {
        detailScopes.push(route.request().headers()[EXPECTED_WORKSPACE_HEADER])
        return route.fulfill({ headers: workspaceReceipt(activeFile), json: activeFile === originalFile ? original : copy })
      },
      readMatch: route => {
        matchScopes.push(route.request().headers()[EXPECTED_WORKSPACE_HEADER])
        return route.fulfill({ headers: workspaceReceipt(activeFile), json: stale })
      },
    })
    const handoff = await openActivityMatchHandoff(page, navigation)
    expect(detailScopes).toEqual([originalFile])

    activeFile = copyFile
    await handoff.press('Enter')
    const savedJobs = page.getByRole('region', { name: 'Saved jobs', exact: true })
    const retry = savedJobs.getByRole('button', { name: 'Retry opening match', exact: true })
    const dialog = page.getByRole('dialog')
    await expect(savedJobs.getByRole('alert')).toHaveText('The local workspace changed. Reopen the original workspace and try again.')
    await expect(retry).toBeFocused()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText(copy.posting_alias, { exact: true })).toHaveCount(0)
    expect(listScopes).toEqual([originalFile])
    expect(detailScopes).toEqual([originalFile, originalFile])
    expect(matchScopes).toEqual([originalFile])

    activeFile = originalFile
    await retry.press('Enter')
    await expect(dialog.getByRole('heading', { name: JOB_TITLE, exact: true })).toBeVisible()
    const match = dialog.getByRole('region', { name: 'Local match review', exact: true })
    await expect(match.getByRole('heading', { name: 'Local match review', exact: true })).toBeFocused()
    await expect(match.getByText(/^Needs re-evaluation: profile\./)).toBeVisible()
    expect(detailScopes).toEqual([originalFile, originalFile, originalFile])
    expect(matchScopes).toEqual([originalFile, originalFile])
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`Activity hands an exact stale match to Card library at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const { stale } = savedMatchFixture()
    const newMatchView = { ...stale, current_inputs: { ...stale.current_inputs, fingerprint: 'current-library-inputs', profile_revision: 3 } }
    const libraryTitle = `${JOB_TITLE} – Aktualisierte Ausschreibung für kommunale Schieneninfrastruktur und barrierefreie Mobilität`
    const fresh = structuredClone(CARD)
    fresh.posting.identity.position_title.value = libraryTitle
    const sibling = { ...CARD, card_key: MISSING_CARD_KEY }
    const releaseList = Promise.withResolvers()
    const diagnostics = []
    let reads = 0
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
    const { navigation, activityReads, cardListReads, cardReads, matchReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
      readCards: async (route, attempt) => {
        if (tablet && attempt === 2) {
          await releaseList.promise
          return route.fulfill({ json: [sibling] })
        }
        return route.fulfill({ json: [CARD, sibling] })
      },
      readCard: route => {
        reads += 1
        return route.fulfill({ json: reads === 1 ? CARD : tablet && reads === 2 ? sibling : fresh })
      },
      readMatch: (route, attempt) => route.fulfill({ json: attempt === 1 ? stale : newMatchView }),
    })
    const handoff = await openActivityMatchHandoff(page, navigation)
    await expect(handoff).toBeEnabled()
    expect(cardReads).toEqual([CARD_PATH])
    expect(matchReads).toEqual([MATCH_PATH])
    expect(cardListReads).toEqual([])
    await handoff.press('Enter')
    const library = page.getByRole('heading', { name: 'Card library', level: 1, exact: true })
    const savedJobs = page.getByRole('region', { name: 'Saved jobs', exact: true })
    const dialog = page.getByRole('dialog')
    if (tablet) {
      await expect(savedJobs.getByRole('alert')).toHaveText('Could not open this job for match review.')
      await expect(dialog).toHaveCount(0)
      expect(cardReads).toEqual([CARD_PATH, CARD_PATH])
      expect(matchReads).toEqual([MATCH_PATH])
      const refreshLibrary = page.getByRole('button', { name: 'Refresh card library', exact: true })
      try {
        await refreshLibrary.press('Enter')
        await expect.poll(() => cardListReads.length).toBe(2)
        await savedJobs.getByRole('button', { name: 'Retry opening match', exact: true }).press('Enter')
        await expect(dialog.getByRole('heading', { name: libraryTitle, exact: true })).toBeVisible()
      } finally {
        releaseList.resolve()
      }
    }
    await expect(dialog.getByRole('heading', { name: libraryTitle, exact: true })).toBeVisible()
    const panel = dialog.getByRole('region', { name: 'Local match review', exact: true })
    await expect(panel.getByRole('heading', { name: 'Local match review', exact: true })).toBeFocused()
    await expect(panel.getByRole('button', { name: 'Re-evaluate current inputs', exact: true })).toBeEnabled()
    await expect(panel.getByText(/^Needs re-evaluation: profile\./)).toBeVisible()
    await panel.getByText('Input versions and posting context', { exact: true }).press('Enter')
    await expect(panel.getByText(/Current Profile 3/)).toBeVisible()
    expect(cardReads).toEqual(Array(tablet ? 3 : 2).fill(CARD_PATH))
    expect(matchReads).toEqual([MATCH_PATH, MATCH_PATH])
    await expect.poll(() => cardListReads).toEqual(Array(tablet ? 2 : 1).fill('/posting/card'))
    await page.screenshot({ path: testInfo.outputPath('activity-match-library-handoff.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Review match', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(library).toBeVisible()
    await expect(savedJobs).toBeFocused()
    await expect(savedJobs).toHaveAttribute('aria-busy', 'false')
    await expect(savedJobs.getByRole('button', { name: /^View details:/ })).toHaveCount(2)
    await expect(savedJobs.getByText(libraryTitle, { exact: true })).toBeVisible()

    await navigation.getByRole('button', { name: 'Import posting', exact: true }).press('Enter')
    await navigation.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await expect(savedJobs.getByRole('button', { name: /^View details:/ })).toHaveCount(2)
    await expect(dialog).toHaveCount(0)
    expect(cardListReads).toEqual(Array(tablet ? 3 : 2).fill('/posting/card'))
    expect(cardReads).toEqual(Array(tablet ? 3 : 2).fill(CARD_PATH))
    expect(matchReads).toEqual([MATCH_PATH, MATCH_PATH])
    expect(activityReads).toEqual([RANGE])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('Activity does not open a Library match for a Card deleted during handoff', async ({ page, context, baseURL }) => {
  const { stale } = savedMatchFixture()
  let reads = 0
  const { navigation, cardListReads, cardReads, matchReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    cards: [CARD],
    readCard: route => ++reads === 1 ? route.fulfill({ json: CARD }) : route.fulfill({ status: 404, json: { detail: 'Posting card not found' } }),
    readMatch: route => route.fulfill({ json: stale }),
  })
  const handoff = await openActivityMatchHandoff(page, navigation)
  await handoff.press('Enter')
  const savedJobs = page.getByRole('region', { name: 'Saved jobs', exact: true })
  await expect(savedJobs.getByRole('alert')).toHaveText('This job is no longer in Card library.')
  await expect(savedJobs.getByRole('button', { name: 'Retry opening match', exact: true })).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(cardListReads).toEqual(['/posting/card'])
  expect(cardReads).toEqual([CARD_PATH, CARD_PATH])
  expect(matchReads).toEqual([MATCH_PATH])
  expect(unexpected).toEqual([])
})

test('Activity handoff preserves search focus while opening a Library match', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { stale } = savedMatchFixture()
  const releaseCard = Promise.withResolvers()
  let reads = 0
  const { navigation, cardListReads, cardReads, matchReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    cards: [CARD],
    readCard: async route => {
      if (++reads === 2) await releaseCard.promise
      return route.fulfill({ json: CARD })
    },
    readMatch: route => route.fulfill({ json: stale }),
  })
  const handoff = await openActivityMatchHandoff(page, navigation)
  const search = page.getByRole('combobox', { name: 'Search jobs and activity', exact: true })
  const dialog = page.getByRole('dialog')
  try {
    await handoff.press('Enter')
    await expect.poll(() => cardReads).toEqual([CARD_PATH, CARD_PATH])
    await page.keyboard.press('Control+k')
    await expect(search).toBeFocused()
  } finally {
    releaseCard.resolve()
  }
  const savedJobs = page.getByRole('region', { name: 'Saved jobs', exact: true })
  const resume = savedJobs.getByRole('button', { name: 'Open match review', exact: true })
  await expect(resume).toBeEnabled()
  await expect(search).toBeFocused()
  await expect(dialog).toHaveCount(0)
  expect(matchReads).toEqual([MATCH_PATH])
  expect(cardReads).toEqual([CARD_PATH, CARD_PATH])
  await resume.press('Enter')
  await expect(dialog.getByRole('heading', { name: 'Local match review', exact: true })).toBeFocused()
  await expect(dialog.getByRole('button', { name: 'Re-evaluate current inputs', exact: true })).toBeEnabled()
  expect(cardReads).toEqual([CARD_PATH, CARD_PATH, CARD_PATH])
  expect(cardListReads).toEqual(['/posting/card'])
  expect(matchReads).toEqual([MATCH_PATH, MATCH_PATH])
  expect(unexpected).toEqual([])
})

test('Activity handoff removes saved-job actions if the Library match confirms deletion', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const { stale } = savedMatchFixture()
  const siblingTitle = 'Praktikum für nachhaltige Schieneninfrastruktur und Nahverkehrsplanung (DEMO)'
  const sibling = structuredClone(CARD)
  sibling.card_key = MISSING_CARD_KEY
  sibling.posting.identity.position_title.value = siblingTitle
  const releaseMatch = Promise.withResolvers()
  const { navigation, cardListReads, cardReads, matchReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    cards: [CARD, sibling],
    readMatch: async (route, attempt) => {
      if (attempt === 1) return route.fulfill({ json: stale })
      await releaseMatch.promise
      return route.fulfill({ status: 404, json: { detail: 'match.card_not_found' } })
    },
  })
  const handoff = await openActivityMatchHandoff(page, navigation)
  const dialog = page.getByRole('dialog')
  const actions = dialog.getByRole('button', { name: /^(Edit card|Plan follow-up|Record application)$/ })
  const panel = dialog.getByRole('region', { name: 'Local match review', exact: true })
  try {
    await handoff.press('Enter')
    await expect(panel.getByRole('heading', { name: 'Local match review', exact: true })).toBeFocused()
    await expect.poll(() => matchReads).toEqual([MATCH_PATH, MATCH_PATH])
    await expect(actions).toHaveCount(3)
  } finally {
    releaseMatch.resolve()
  }
  const savedPanel = dialog.getByRole('region', { name: 'Saved match review', exact: true })
  await expect(savedPanel.getByText('This job is no longer available.', { exact: true })).toBeVisible()
  await expect(actions).toHaveCount(0)
  await expect(savedPanel.getByRole('button', { name: 'Re-evaluate current inputs', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(savedPanel).toHaveCount(0)
  await expect(actions).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  const savedJobs = page.getByRole('region', { name: 'Saved jobs', exact: true })
  await expect(savedJobs).toBeFocused()
  await expect(savedJobs.getByRole('button', { name: /^View details:/ })).toHaveCount(1)
  await expect(savedJobs.getByText(siblingTitle, { exact: true })).toBeVisible()
  expect(cardReads).toEqual([CARD_PATH, CARD_PATH])
  expect(cardListReads).toEqual(['/posting/card'])
  expect(matchReads).toEqual([MATCH_PATH, MATCH_PATH])
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`Activity plans a follow-up from an application Card at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const title = `${JOB_TITLE} – Schwerpunkt kommunale Schienenverkehrsentwicklung und barrierefreie Mobilitätskonzepte`
    const company = 'Norddeutsche Nahverkehrsplanungs- und Infrastrukturentwicklungsgesellschaft (DEMO)'
    const current = structuredClone(CARD)
    current.posting.identity.position_title.value = title
    current.posting.identity.company_name = { origin: 'source', value: company }
    const application = operation(51, tablet ? 'application_recorded' : 'application_status_changed', '2026-12-31T23:13:00.000Z', CARD_KEY)
    const saved = operation(52, 'card_saved', '2026-12-31T23:11:00.000Z', CARD_KEY)
    const scheduled = operation(53, 'event_adjusted', '2026-12-31T23:09:00.000Z', CARD_KEY)
    const deleted = operation(54, 'application_recorded', '2026-12-31T23:07:00.000Z', MISSING_CARD_KEY)
    const overviewReads = []
    const writes = []
    const upcomingEvents = []
    const diagnostics = []
    let returnWrongCard = false
    let linkedJobDeleted = false
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
    const { navigation, activityReads, cardListReads, cardReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
      events: [application, saved, scheduled, deleted],
      applicationStatuses: tablet ? [{ event_id: application.event_id, status: 'applied' }] : undefined,
      readLinkedJobs: () => [
        { card_key: CARD_KEY, card_title: JOB_TITLE, card_missing: false },
        { card_key: MISSING_CARD_KEY, card_title: null, card_missing: true },
      ],
      readCard: route => route.fulfill({ json: returnWrongCard ? { ...current, card_key: MISSING_CARD_KEY } : current }),
      readOverview: (route, query) => {
        overviewReads.push(query)
        return route.fulfill({ json: {
          today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
          upcoming: { tasks: [], events: upcomingEvents },
          your_search: { active: 0, awaiting_reply: 0, interviews: 0 }, recent_jobs: [], recent_activity: [],
          applications: linkedJobDeleted ? [{
            record: { application_id: 'a0000000-0000-4000-8000-000000000071', card_key: CARD_KEY,
              applied_on: '2026-12-29', status: 'interviewing', created_at: application.occurred_at, updated_at: application.occurred_at },
            card_missing: true, card_title: null,
          }] : [],
          ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
        } })
      },
      writeEvent: (route, body) => {
        writes.push(body)
        const event = { ...body, created_at: NOW.toISOString() }
        upcomingEvents.push({ event, card_missing: false })
        return route.fulfill({ status: 201, json: event })
      },
    })
    await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const main = page.getByRole('main')
    const rows = main.getByRole('listitem')
    const dialog = page.getByRole('dialog')
    const plan = dialog.getByRole('button', { name: 'Plan follow-up', exact: true })
    const openJob = { name: 'Open job', exact: true }
    const applicationRow = rows.filter({ has: page.getByText(tablet ? 'Application recorded · Applied' : 'Application status changed', { exact: true }) })
    const openApplicationCard = applicationRow.getByRole('button', openJob)
    await expect(rows).toHaveCount(4)
    const deletedRow = rows.filter({ hasText: 'Job deleted' })
    await expect(deletedRow.getByText('Application recorded', { exact: true })).toBeVisible()
    await expect(deletedRow.getByRole('button', openJob)).toHaveCount(0)
    expect(cardReads).toEqual([])
    expect(activityReads).toEqual([RANGE])
    for (const label of ['Job saved', 'Event adjusted']) {
      const openOtherCard = rows.filter({ hasText: label }).getByRole('button', openJob)
      await openOtherCard.press('Enter')
      await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
      await expect(plan).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(openOtherCard).toBeFocused()
    }
    if (!tablet) {
      returnWrongCard = true
      await openApplicationCard.press('Enter')
      await expect(applicationRow.getByRole('alert')).toHaveText('Could not open the saved job. Try again.')
      await expect(dialog).toHaveCount(0)
      await expect(openApplicationCard).toBeFocused()
      returnWrongCard = false
    }
    await openApplicationCard.press('Enter')
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
    await expect(plan).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath('activity-application-card.png'), animations: 'disabled' })
    const detailReads = Array(tablet ? 3 : 4).fill(CARD_PATH)
    expect(cardReads).toEqual(detailReads)
    expect(overviewReads).toEqual([])
    linkedJobDeleted = !tablet
    await plan.press('Enter')
    await expect(dialog).toHaveCount(0)
    const upcoming = main.getByRole('region', { name: 'Upcoming', exact: true })
    const draft = upcoming.getByRole('form', { name: 'Add event', exact: true })
    const titleInput = draft.getByLabel('Event title', { exact: true })
    const start = draft.getByLabel('Starts (local time)', { exact: true })
    await expect(titleInput).toBeFocused()
    await expect(titleInput).toHaveValue('Follow up')
    await expect(draft.getByRole('combobox', { name: 'Event type', exact: true })).toHaveValue('other')
    await expect(start).toHaveValue('')
    await expect(draft.getByLabel('Ends (optional)', { exact: true })).toHaveValue('')
    await expect(draft.getByRole('button', { name: 'Change linked job', exact: true })).toBeVisible()
    const selectedJob = draft.getByText(`${title} · ${company}`, { exact: true })
    const add = draft.getByRole('button', { name: 'Add event', exact: true })
    expect(cardReads).toEqual(detailReads)
    expect(writes).toEqual([])
    await draft.scrollIntoViewIfNeeded()
    if (tablet) {
      await expect(selectedJob).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('activity-follow-up-draft.png'), animations: 'disabled' })
      await start.fill('2027-01-03T11:30')
      expect(writes).toEqual([])
      await add.press('Enter')
      await expect(upcoming.getByRole('button', { name: 'View linked job: Follow up', exact: true })).toBeVisible()
      expect(writes).toEqual([{
        event_id: expect.stringMatching(/^[0-9a-f-]{36}$/), title: 'Follow up', kind: 'other', starts_at: '2027-01-03T10:30:00.000Z',
        ends_at: null, cancelled: false, card_key: CARD_KEY,
      }])
    } else {
      const missingLink = draft.getByRole('alert')
      await expect(missingLink).toHaveText('This linked job is no longer available. Remove or change the link before saving.')
      await expect(selectedJob).toHaveCount(0)
      await titleInput.fill('Nachfassen zur regionalen Nahverkehrsplanung')
      await start.fill('2027-01-03T11:30')
      await expect(add).toBeDisabled()
      await titleInput.press('Enter')
      expect(writes).toEqual([])
      await page.screenshot({ path: testInfo.outputPath('activity-follow-up-deleted-job.png'), animations: 'disabled' })
      await draft.getByRole('button', { name: 'Remove link', exact: true }).press('Enter')
      await expect(draft.getByRole('button', { name: 'Link saved job', exact: true })).toBeFocused()
      await expect(missingLink).toHaveCount(0)
      await expect(add).toBeEnabled()
      await expect(titleInput).toHaveValue('Nachfassen zur regionalen Nahverkehrsplanung')
      await expect(start).toHaveValue('2027-01-03T11:30')
      expect(cardListReads).toEqual([])
      await draft.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
      await expect(upcoming.getByRole('heading', { name: 'Upcoming', exact: true })).toBeFocused()
      expect(writes).toEqual([])
    }
    await expect(draft).toHaveCount(0)
    const annual = { from: '2026-12-31T23:00:00.000Z', to: '2027-12-31T23:00:00.000Z' }
    await expect.poll(() => activityReads.slice(1).length).toBeGreaterThan(0)
    for (const query of activityReads.slice(1)) expect(query).toEqual(annual)
    expect(overviewReads.length).toBeGreaterThan(0)
    for (const query of overviewReads) {
      expect(query).toEqual({ today: '2027-01-01', day_start: annual.from, day_end: '2027-01-01T23:00:00.000Z',
        upcoming_end: '2027-01-14T23:00:00.000Z', interviews_end: '2027-01-07T23:00:00.000Z' })
    }
    expect(cardReads).toEqual(detailReads)
    expect(cardListReads).toEqual([])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('Activity follow-up pins Home reads and the linked event to the verified Card workspace', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const workspaceFile = 'd'.repeat(64)
  const scope = route => route.request().headers()[EXPECTED_WORKSPACE_HEADER]
  const activityScopes = []
  const overviewScopes = []
  const cardScopes = []
  const writes = []
  const upcoming = []
  const { navigation, unexpected } = await openWorkspace({ page, context, baseURL }, {
    readActivity: (route, query) => {
      activityScopes.push(scope(route))
      return route.fulfill({ headers: workspaceReceipt(workspaceFile), json: {
        events: query.include_linked_jobs ? OPERATIONS : [], recording_started_at: RANGE.from,
      } })
    },
    readCard: route => {
      cardScopes.push(scope(route))
      return route.fulfill({ headers: workspaceReceipt(workspaceFile), json: { ...CARD, revision: 1 } })
    },
    readOverview: route => {
      overviewScopes.push(scope(route))
      return route.fulfill({ headers: workspaceReceipt(workspaceFile), json: {
        today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
        upcoming: { tasks: [], events: upcoming },
        your_search: { active: 0, awaiting_reply: 0, interviews: 0 }, recent_jobs: [], recent_activity: [], applications: [],
        ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
      } })
    },
    writeEvent: (route, body, path) => {
      writes.push({ path, workspaceFile: scope(route), body })
      const event = { ...body, created_at: NOW.toISOString() }
      upcoming.push({ event, card_missing: false })
      return route.fulfill({ status: 201, headers: workspaceReceipt(workspaceFile), json: event })
    },
  })
  await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  const row = page.getByRole('main').getByRole('listitem').filter({ hasText: 'Application status changed' })
  await row.getByRole('button', { name: 'Open job', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: JOB_TITLE, exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Plan follow-up', exact: true }).press('Enter')
  const homeUpcoming = page.getByRole('region', { name: 'Upcoming', exact: true })
  const draft = homeUpcoming.getByRole('form', { name: 'Add event', exact: true })
  await expect(draft.getByLabel('Event title', { exact: true })).toHaveValue('Follow up')
  await expect(draft.getByText(JOB_TITLE, { exact: true })).toBeVisible()
  await expect.poll(() => activityScopes.length).toBeGreaterThan(1)
  expect(activityScopes[0]).toBeUndefined()
  expect(new Set(activityScopes.slice(1))).toEqual(new Set([workspaceFile]))
  expect(cardScopes).toEqual([workspaceFile])
  expect(new Set(overviewScopes)).toEqual(new Set([workspaceFile]))
  expect(writes).toEqual([])

  const initialOverviewReads = overviewScopes.length
  const initialActivityReads = activityScopes.length
  await draft.getByLabel('Starts (local time)', { exact: true }).fill('2027-01-03T11:30')
  await draft.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
  await expect(homeUpcoming.getByRole('button', { name: 'View linked job: Follow up', exact: true })).toBeVisible()
  expect(writes).toEqual([{
    path: '/home/events/workspace-create', workspaceFile,
    body: { event_id: expect.stringMatching(/^[0-9a-f-]{36}$/), title: 'Follow up', kind: 'other',
      starts_at: '2027-01-03T10:30:00.000Z', ends_at: null, cancelled: false, card_key: CARD_KEY },
  }])
  expect(overviewScopes.slice(initialOverviewReads)).toEqual([workspaceFile])
  await expect.poll(() => activityScopes.slice(initialActivityReads)).toEqual([workspaceFile])
  expect(unexpected).toEqual([])
})

test('Activity locally filters applications and cancels only omitted Card reads at 1440×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const title = `${JOB_TITLE} – Schwerpunkt Schieneninfrastruktur und kommunale Verkehrsnetze`
  const recorded = operation(41, 'application_recorded', '2026-12-31T23:15:00.000Z', CARD_KEY)
  const saved = operation(42, 'card_saved', '2026-12-31T23:10:00.000Z', CARD_KEY)
  const unknown = { ...operation(43, 'application_status_changed', '2026-12-31T23:08:00.000Z', CARD_KEY), event_id: saved.event_id }
  const deleted = operation(44, 'application_status_changed', '2026-12-31T23:04:00.000Z', MISSING_CARD_KEY)
  const task = operation(45, 'task_completed', '2026-12-31T23:01:00.000Z')
  const events = [recorded, unknown, saved, deleted, task]
  const cvVersion = 'Lebenslauf – Fassung für Fahrgastinformationssysteme und barrierefreie Mobilitätsplanung (DEMO)'
  const coverVersion = 'Anschreiben – Fassung für regionale Schienenverkehrsentwicklung (DEMO)'
  const linkedJobs = [
    { card_key: CARD_KEY, card_title: title, card_missing: false },
    { card_key: MISSING_CARD_KEY, card_title: null, card_missing: true },
  ]
  const applicationStatuses = [
    { event_id: recorded.event_id, status: 'applied', cv_version: cvVersion, cover_letter_version: coverVersion },
    { event_id: deleted.event_id, status: 'withdrawn' },
  ]
  const omitted = Promise.withResolvers()
  const included = Promise.withResolvers()
  const omittedSent = Promise.withResolvers()
  const aborted = []
  const diagnostics = []
  let reads = 0
  page.on('requestfailed', request => {
    if (request.url() === `${API}${CARD_PATH}`) aborted.push(request.failure()?.errorText)
  })
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
  const { navigation, activityReads, cardListReads, cardReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    events, applicationStatuses, readLinkedJobs: () => linkedJobs,
    readCard: async route => {
      const first = ++reads === 1
      try {
        await (first ? omitted.promise : included.promise)
        await route.fulfill({ json: CARD })
      } finally {
        if (first) omittedSent.resolve()
      }
    },
  })
  await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  const main = page.getByRole('main')
  const filter = main.getByRole('checkbox', { name: 'Application activity only', exact: true })
  const rows = main.getByRole('listitem')
  const recordedRow = rows.filter({ hasText: 'Application recorded · Applied' })
  const savedRow = rows.filter({ hasText: 'Job saved' })
  const legacyRow = rows.filter({ has: page.getByText('Application status changed', { exact: true }) })
  const dialog = page.getByRole('dialog')
  await expect(filter).not.toBeChecked()
  await expect(rows).toHaveCount(5)
  expect(activityReads).toEqual([RANGE])

  try {
    await savedRow.getByRole('button', { name: 'Open job', exact: true }).press('Enter')
    await expect.poll(() => cardReads).toEqual([CARD_PATH])
    await expect(legacyRow.getByRole('button', { name: 'Open job', exact: true })).toBeEnabled()
    await filter.press('Space')
    await expect(filter).toBeChecked()
    await expect(filter).toBeFocused()
    await expect.poll(() => aborted).toEqual(['net::ERR_ABORTED'])
  } finally {
    omitted.resolve()
  }
  await omittedSent.promise
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(dialog).toHaveCount(0)
  await expect(rows).toHaveCount(3)
  await expect(legacyRow).toBeVisible()
  await expect(legacyRow.getByText(/^(CV|Cover letter) version:/)).toHaveCount(0)
  await expect(recordedRow.getByText(`CV version: ${cvVersion}`, { exact: true })).toBeVisible()
  await expect(recordedRow.getByText(`Cover letter version: ${coverVersion}`, { exact: true })).toBeVisible()
  await expect(rows.filter({ hasText: 'Application status changed · Withdrawn' }).getByText('Job deleted', { exact: true })).toBeVisible()
  await expect(savedRow).toHaveCount(0)
  await expect(rows.filter({ hasText: 'Task completed' })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('activity-application-only.png'), animations: 'disabled' })

  await filter.press('Space')
  await expect(rows).toHaveCount(5)
  try {
    await legacyRow.getByRole('button', { name: 'Open job', exact: true }).press('Enter')
    await expect.poll(() => cardReads).toEqual([CARD_PATH, CARD_PATH])
    await filter.press('Space')
    await expect(filter).toBeChecked()
    await expect(filter).toBeFocused()
    await expect(legacyRow.getByRole('button', { name: 'Opening job…', exact: true })).toBeDisabled()
  } finally {
    included.resolve()
  }
  await expect(dialog.getByRole('heading', { name: JOB_TITLE, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(rows).toHaveCount(3)
  await expect(filter).toBeChecked()
  expect(aborted).toEqual(['net::ERR_ABORTED'])
  expect(activityReads).toEqual([RANGE])
  expect(cardReads).toEqual([CARD_PATH, CARD_PATH])
  expect(cardListReads).toEqual([])
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('Activity combines application, date and Card filters without refetching at 900×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const title = `${JOB_TITLE} – kommunale Nahverkehrsentwicklung und barrierefreie Linienkommunikation`
  const current = structuredClone(CARD)
  current.posting.identity.position_title.value = title
  const ownSaved = operation(46, 'card_saved', '2026-03-29T22:05:00.000Z', CARD_KEY)
  const ownApplication = operation(47, 'application_status_changed', '2026-03-12T09:00:00.000Z', CARD_KEY)
  const otherApplication = operation(48, 'application_recorded', '2026-03-11T09:00:00.000Z', MISSING_CARD_KEY)
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
  const { navigation, activityReads, cardListReads, cardReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    now: SPRING_NOW, cards: [CARD], readCard: route => route.fulfill({ json: current }),
    readActivity: (route, query) => route.fulfill({ json: {
      events: [ownSaved, ownApplication, otherApplication].filter(item => item.occurred_at >= query.from && item.occurred_at < query.to),
      recording_started_at: otherApplication.occurred_at,
      linked_jobs: [CARD_KEY, MISSING_CARD_KEY].map(card_key => ({ card_key, card_title: title, card_missing: false })),
      application_statuses: [{ event_id: ownApplication.event_id, status: 'rejected' }, { event_id: otherApplication.event_id, status: 'applied' }],
    } }),
  })
  await navigation.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
  await page.getByRole('button', { name: `View details: ${JOB_TITLE} at Unknown company`, exact: true }).press('Enter')
  await page.getByRole('dialog').getByRole('button', { name: 'View activity', exact: true }).press('Enter')
  const main = page.getByRole('main')
  const heading = main.getByRole('heading', { name: 'Activity', level: 1, exact: true })
  const filter = main.getByRole('checkbox', { name: 'Application activity only', exact: true })
  const range = main.getByRole('combobox', { name: 'Time range', exact: true })
  const scope = main.getByText(/^Activity for /)
  const rows = main.getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await expect(filter).not.toBeChecked()
  await expect(main.getByRole('button', { name: 'View all activity', exact: true })).toBeVisible()
  await filter.press('Space')
  await expect(filter).toBeFocused()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Application status changed · Rejected')
  expect(activityReads).toEqual([SPRING_RANGE])
  await range.press('Home')
  await expect(range).toHaveValue('7')
  await expect(filter).toBeChecked()
  await expect(scope).toHaveText(`Activity for ${title}`)
  await expect(main.getByText('No application activity recorded for this job in the last 7 days.', { exact: true })).toBeVisible()
  await expect(rows).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('activity-application-only-scoped-empty.png'), animations: 'disabled' })
  await main.getByRole('button', { name: 'Clear job filter', exact: true }).press('Enter')
  await expect(scope).toHaveCount(0)
  await expect(heading).toBeFocused()
  await expect(filter).toBeChecked()
  await expect(range).toHaveValue('7')
  await expect(main.getByText('No application activity recorded in the last 7 days.', { exact: true })).toBeVisible()
  await filter.press('Space')
  await expect(filter).not.toBeChecked()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Job saved')
  await expect(rows).toContainText(`Current job: ${title}`)
  expect(activityReads).toEqual([SPRING_RANGE, SPRING_WEEK])
  expect(cardReads).toEqual([CARD_PATH])
  expect(cardListReads).toEqual(['/posting/card'])
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('activity-application-filters-cleared.png'), animations: 'disabled' })
})

test('Activity switches local time ranges and ignores superseded reads at 1440×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const title = `${JOB_TITLE} – Schwerpunkt barrierefreie Schieneninfrastruktur und kommunale Verkehrsnetze`
  const today = operation(31, 'application_status_changed', '2026-12-31T23:10:00.000Z', CARD_KEY)
  const quarterStart = operation(32, 'event_adjusted', WINTER_QUARTER.from)
  const events = [
    operation(33, 'task_completed', '2026-10-03T21:59:59.999Z'), quarterStart,
    operation(34, 'card_saved', WINTER_WEEK.from, CARD_KEY), today,
    operation(35, 'event_recorded', RANGE.to),
  ]
  const linkedJobs = [{ card_key: CARD_KEY, card_title: title, card_missing: false }]
  const applicationStatuses = [{ event_id: today.event_id, status: 'interviewing' }]
  const heldWeek = Promise.withResolvers()
  const heldCard = Promise.withResolvers()
  const weekSent = Promise.withResolvers()
  const cardSent = Promise.withResolvers()
  const aborted = []
  const diagnostics = []
  page.on('requestfailed', request => {
    if (request.failure()?.errorText === 'net::ERR_ABORTED' && request.url().startsWith(API)) aborted.push(request.url())
  })
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
  const { navigation, activityReads, cardListReads, cardReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    readActivity: async (route, query) => {
      const selected = events.filter(event => event.occurred_at >= query.from && event.occurred_at < query.to)
      try {
        if (query.from === WINTER_WEEK.from) await heldWeek.promise
        await route.fulfill({ json: {
          events: selected, recording_started_at: WINTER_QUARTER.from, linked_jobs: linkedJobs, application_statuses: applicationStatuses,
        } })
      } finally {
        if (query.from === WINTER_WEEK.from) weekSent.resolve()
      }
    },
    readCard: async route => {
      try { await heldCard.promise; await route.fulfill({ json: CARD }) } finally { cardSent.resolve() }
    },
  })
  await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  const main = page.getByRole('main')
  const range = main.getByRole('combobox', { name: 'Time range', exact: true })
  const rows = main.getByRole('listitem')
  const dialog = page.getByRole('dialog')
  await expect(range).toHaveValue('30')
  await expect(range.locator('option')).toHaveText(['Last 7 days', 'Last 30 days', 'Last 90 days'])
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: 'Application status changed · Interviewing' })).toContainText(title)
  expect(activityReads).toEqual([RANGE])
  expect(cardReads).toEqual([])
  try {
    await rows.filter({ hasText: 'Job saved' }).getByRole('button', { name: 'Open job', exact: true }).press('Enter')
    await expect.poll(() => cardReads).toEqual([CARD_PATH])
    await range.press('Home')
    await expect(range).toHaveValue('7')
    await expect.poll(() => activityReads).toEqual([RANGE, WINTER_WEEK])
    await expect(main.getByRole('status')).toHaveText('Loading activity…')
    await expect(rows).toHaveCount(0)
    await expect(main.getByText(/^No activity recorded/)).toHaveCount(0)
    await range.press('End')
    await expect(range).toHaveValue('90')
    await expect(main.getByRole('heading', { name: 'Sunday, 4 October 2026', exact: true })).toBeVisible()
    await expect.poll(() => aborted).toEqual(expect.arrayContaining([
      `${API}${CARD_PATH}`, expect.stringContaining(encodeURIComponent(WINTER_WEEK.from)),
    ]))
  } finally {
    heldWeek.resolve()
    heldCard.resolve()
  }
  await Promise.all([weekSent.promise, cardSent.promise])
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(rows).toHaveCount(3)
  await expect(rows).toContainText(['Application status changed · Interviewing', 'Job saved', 'Event adjusted'])
  await expect(rows.getByText('00:00', { exact: true })).toHaveCount(2)
  await expect(range).toBeFocused()
  await expect(dialog).toHaveCount(0)
  expect(activityReads).toEqual([RANGE, WINTER_WEEK, WINTER_QUARTER])
  expect(cardReads).toEqual([CARD_PATH])
  expect(cardListReads).toEqual([])
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('activity-90-day-range.png'), animations: 'disabled' })
})

test('Activity retains job scope when retrying a different time range at 900×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const title = `${JOB_TITLE} – kommunale Verkehrsplanung und barrierefreie Stadtentwicklung`
  const current = structuredClone(CARD)
  current.posting.identity.position_title.value = title
  const owned = operation(36, 'card_saved', '2026-03-12T09:00:00.000Z', CARD_KEY)
  const other = operation(37, 'application_status_changed', '2026-03-29T22:05:00.000Z', MISSING_CARD_KEY)
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
  })
  const { navigation, activityReads, cardListReads, cardReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
    now: SPRING_NOW, cards: [CARD], readCard: route => route.fulfill({ json: current }),
    readActivity: (route, query, reads) => {
      if (reads === 2) return route.fulfill({ status: 503, json: { detail: 'Synthetic week unavailable' } })
      const events = [owned, other].filter(event => event.occurred_at >= query.from && event.occurred_at < query.to)
      return route.fulfill({ json: {
        events, recording_started_at: owned.occurred_at,
        linked_jobs: events.map(event => ({ card_key: event.card_key, card_title: title, card_missing: false })),
        application_statuses: [{ event_id: other.event_id, status: 'rejected' }],
      } })
    },
  })
  await navigation.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
  await page.getByRole('button', { name: `View details: ${JOB_TITLE} at Unknown company`, exact: true }).press('Enter')
  await page.getByRole('dialog').getByRole('button', { name: 'View activity', exact: true }).press('Enter')
  const main = page.getByRole('main')
  const range = main.getByRole('combobox', { name: 'Time range', exact: true })
  const scope = main.getByText(/^Activity for /)
  const rows = main.getByRole('listitem')
  const empty = main.getByText('No activity recorded for this job in the last 7 days.', { exact: true })
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Job saved')
  await expect(scope).toHaveText(`Activity for ${title}`)
  expect(activityReads).toEqual([SPRING_RANGE])
  await range.press('Home')
  await expect(main.getByRole('alert')).toHaveText('Activity could not be loaded. Please retry.')
  await expect(range).toHaveValue('7')
  await expect(rows).toHaveCount(0)
  await expect(empty).toHaveCount(0)
  expect(activityReads).toEqual([SPRING_RANGE, SPRING_WEEK])
  await main.getByRole('button', { name: 'Retry activity', exact: true }).press('Enter')
  await expect(empty).toBeVisible()
  await expect(scope).toHaveText(`Activity for ${title}`)
  await expect(range).toHaveValue('7')
  await expect(rows).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('activity-7-day-scoped-empty.png'), animations: 'disabled' })
  await main.getByRole('button', { name: 'View all activity', exact: true }).press('Enter')
  await expect(scope).toHaveCount(0)
  await expect(range).toHaveValue('7')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Application status changed · Rejected')
  await expect(rows).toContainText(`Current job: ${title}`)
  expect(activityReads).toEqual([SPRING_RANGE, SPRING_WEEK, SPRING_WEEK])
  expect(cardListReads).toEqual(['/posting/card'])
  expect(cardReads).toEqual([CARD_PATH])
  expect(unexpected).toEqual([])
  expect(diagnostics.length).toBeLessThanOrEqual(1)
  for (const diagnostic of diagnostics) {
    expect(diagnostic).toEqual({ type: 'error', url: expect.stringContaining(`${API}${ACTIVITY_PATH}?`), text: expect.stringContaining('503') })
  }
  await page.screenshot({ path: testInfo.outputPath('activity-7-day-reset.png'), animations: 'disabled' })
})

for (const width of [1440, 900]) {
  test(`Card Library opens Activity filtered to the exact saved job at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const currentTitle = 'Aktualisiertes Praktikum für barrierefreie Fahrgastinformation, Fahrplananalyse und regionale Verkehrsplanung im Rheinland (DEMO)'
    const correctedTitle = `${currentTitle} – Schwerpunkt Regionalverkehr`
    const originalTitle = 'Ursprüngliches Praktikum für Fahrgastzählungen im Rheinland (DEMO)'
    const otherCompany = 'Andere Verkehrsgesellschaft im Rheinland (DEMO)'
    const current = structuredClone(CARD)
    current.posting.identity.position_title.value = currentTitle
    const corrected = structuredClone(CARD)
    corrected.posting.identity.position_title.value = correctedTitle
    const original = structuredClone(CARD)
    original.posting.identity.position_title.value = originalTitle
    const other = { ...structuredClone(current), card_key: MISSING_CARD_KEY }
    other.posting.identity.company_name = { value: otherCompany, origin: 'source' }
    const linkedJobs = [
      { card_key: CARD_KEY, card_title: currentTitle, card_missing: false },
      { card_key: other.card_key, card_title: currentTitle, card_missing: false },
    ]
    const events = tablet ? OPERATIONS.filter(event => event.card_key !== CARD_KEY) : OPERATIONS
    let cardDetailReads = 0
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) {
        diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
      }
    })
    const { navigation, activityReads, cardListReads, cardReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
      events, failFirstActivity: tablet, cards: [CARD, other],
      readLinkedJobs: reads => {
        if (tablet) return linkedJobs.slice(1)
        if (reads === 1) return linkedJobs
        if (reads === 2) return undefined
        return [{ card_key: CARD_KEY, card_title: null, card_missing: true }, linkedJobs[1]]
      },
      readCard: route => route.fulfill({ json: ++cardDetailReads === 1 ? current : corrected }),
      readOriginalCard: route => route.fulfill({ json: original }),
    })
    await navigation.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    const viewActivity = dialog.getByRole('button', { name: 'View activity', exact: true })
    await page.getByRole('button', { name: `View first card version: ${JOB_TITLE}`, exact: true }).press('Enter')
    await expect(dialog.getByRole('heading', { name: originalTitle, exact: true })).toBeVisible()
    await expect(viewActivity).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: `View details: ${JOB_TITLE} at Unknown company`, exact: true }).press('Enter')
    await expect(dialog.getByRole('heading', { name: currentTitle, exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    await expect(viewActivity).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
    await expect(viewActivity).toBeVisible()
    expect(activityReads).toEqual([])
    expect(cardReads).toEqual([ORIGINAL_CARD_PATH, CARD_PATH])

    await viewActivity.press('Enter')
    await expect(dialog).toHaveCount(0)
    const main = page.getByRole('main')
    const heading = main.getByRole('heading', { name: 'Activity', level: 1, exact: true })
    const scope = main.getByText(/^Activity for /)
    const reset = main.getByRole('button', { name: 'View all activity', exact: true })
    const rows = main.getByRole('listitem')
    await expect(heading).toBeFocused()
    await expect(scope).toHaveText(`Activity for ${currentTitle}`)
    await expect(reset).toBeVisible()
    if (tablet) {
      await expect(main.getByRole('alert')).toHaveText('Activity could not be loaded. Please retry.')
      expect(activityReads).toEqual([RANGE])
      await main.getByRole('button', { name: 'Retry activity', exact: true }).press('Enter')
      await expect(main.getByText('No activity recorded for this job in the last 30 days.', { exact: true })).toBeVisible()
      await expect(rows).toHaveCount(0)
    } else {
      await expect(rows).toHaveCount(2)
      await expect(rows).toContainText(['Application status changed', 'Job saved'])
      await expect(rows.filter({ hasText: 'Event adjusted' })).toHaveCount(0)
      await expect(rows.filter({ hasText: 'Task completed' })).toHaveCount(0)
    }
    await expect(scope).toBeVisible()
    expect(activityReads).toEqual(tablet ? [RANGE, RANGE] : [RANGE])
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('job-scoped-activity.png'), animations: 'disabled' })

    if (!tablet) {
      const opener = rows.filter({ hasText: 'Job saved' }).getByRole('button', { name: 'Open job', exact: true })
      await opener.press('Enter')
      await expect(dialog.getByRole('heading', { name: correctedTitle, exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(opener).toBeFocused()
      await expect(scope).toHaveText(`Activity for ${correctedTitle}`)

      const refresh = main.getByRole('button', { name: 'Refresh activity', exact: true })
      await refresh.press('Enter')
      await expect.poll(() => activityReads).toEqual([RANGE, RANGE])
      await expect(refresh).toBeEnabled()
      await expect(scope).toHaveText(`Activity for ${correctedTitle}`)
      await refresh.press('Enter')
      await expect(scope).toHaveText(`Activity for ${correctedTitle} · Job deleted`)
      await expect(rows).toHaveCount(2)
      await expect(rows.getByText('Job deleted', { exact: true })).toHaveCount(2)
      await expect(rows.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('job-scoped-deleted-activity.png'), animations: 'disabled' })
    }

    await reset.press('Enter')
    await expect(scope).toHaveCount(0)
    await expect(heading).toBeFocused()
    await expect(rows).toHaveCount(events.length)
    const otherRow = rows.filter({ hasText: 'Event adjusted' })
    await expect(otherRow).toContainText(`Current job: ${currentTitle}`)
    await expect(otherRow.getByRole('button', { name: 'Open job', exact: true })).toBeVisible()
    await expect(rows.filter({ hasText: 'Task completed' })).toBeVisible()
    expect(activityReads).toEqual(tablet ? [RANGE, RANGE] : [RANGE, RANGE, RANGE])
    expect(cardListReads).toEqual(['/posting/card'])
    expect(cardReads).toEqual(tablet ? [ORIGINAL_CARD_PATH, CARD_PATH] : [ORIGINAL_CARD_PATH, CARD_PATH, CARD_PATH])
    expect(unexpected).toEqual([])
    if (tablet) {
      expect(diagnostics.length).toBeLessThanOrEqual(1)
      for (const diagnostic of diagnostics) {
        expect(diagnostic).toEqual({ type: 'error', url: expect.stringContaining(`${API}${ACTIVITY_PATH}?`), text: expect.stringContaining('503') })
      }
    } else expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`Activity reports proven application statuses by historical event at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const recorded = operation(11, 'application_recorded', '2026-12-31T23:01:00.000Z', CARD_KEY)
    const interviewed = operation(12, 'application_status_changed', '2026-12-31T23:03:00.000Z', CARD_KEY)
    const unknown = operation(13, 'application_status_changed', '2026-12-31T23:07:00.000Z', CARD_KEY)
    const rejected = operation(14, 'application_status_changed', '2026-12-31T23:09:00.000Z', CARD_KEY)
    const withdrawn = operation(15, 'application_status_changed', '2026-12-31T22:45:00.000Z', MISSING_CARD_KEY)
    const deletedRecord = operation(16, 'application_recorded', '2026-12-31T22:35:00.000Z', MISSING_CARD_KEY)
    const legacyRecord = operation(17, 'application_recorded', '2026-12-31T23:12:00.000Z', CARD_KEY)
    const task = operation(18, 'task_completed', '2026-12-31T22:20:00.000Z')
    const events = [recorded, interviewed, unknown, rejected, withdrawn, deletedRecord, legacyRecord, task]
    const cvVersion = 'Lebenslauf – Fassung für die regionale Fahrplananalyse und barrierefreie Mobilitätsberatung (DEMO)'
    const coverVersion = 'Anschreiben – Fassung für die Fahrgastinformationssysteme und Verkehrsentwicklungsplanung im Rheinland (DEMO)'
    const deletedCvVersion = 'Lebenslauf Fassung für das frühere Verkehrsprojekt (DEMO)'
    const deletedCoverVersion = 'Anschreiben Fassung für die frühere Mobilitätsplanung (DEMO)'
    const unrelatedLabels = { cv_version: 'Synthetischer nicht zugehöriger Lebenslauf', cover_letter_version: 'Synthetisches nicht zugehöriges Anschreiben' }
    const applicationStatuses = [
      { event_id: withdrawn.event_id, status: 'withdrawn' },
      { event_id: recorded.event_id, status: 'applied', cv_version: cvVersion, cover_letter_version: coverVersion },
      { event_id: rejected.event_id, status: 'rejected', ...unrelatedLabels },
      { event_id: interviewed.event_id, status: 'interviewing' },
      { event_id: task.event_id, status: 'applied', ...unrelatedLabels },
      { event_id: deletedRecord.event_id, status: 'applied', cv_version: deletedCvVersion, cover_letter_version: deletedCoverVersion },
    ]
    const currentTitle = 'Werkstudent (m/w/d) für barrierefreie Fahrgastinformation, Fahrplananalyse und fachbereichsübergreifende Nahverkehrsentwicklung im Rheinland (DEMO)'
    const linkedJobs = [
      { card_key: CARD_KEY, card_title: currentTitle, card_missing: false },
      { card_key: MISSING_CARD_KEY, card_title: null, card_missing: true },
    ]
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
    const { navigation, activityReads, cardListReads, cardReads, unexpected } = await openWorkspace(
      { page, context, baseURL }, { events, applicationStatuses, readLinkedJobs: () => linkedJobs },
    )
    await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const main = page.getByRole('main')
    const rows = main.getByRole('listitem')
    const labels = [
      'Application recorded', 'Application status changed · Rejected', 'Application status changed',
      'Application status changed · Interviewing', 'Application recorded · Applied',
      'Application status changed · Withdrawn', 'Application recorded · Applied', 'Task completed',
    ]
    await expect(rows).toHaveCount(labels.length)
    await expect(rows.locator('time')).toHaveText(['00:12', '00:09', '00:07', '00:03', '00:01', '23:45', '23:35', '23:20'])
    for (const [index, label] of labels.entries()) {
      const row = rows.nth(index)
      await expect(row.getByText(label, { exact: true })).toBeVisible()
      if (index < 5) await expect(row).toContainText(`Current job: ${currentTitle}`)
    }
    const recordedRow = rows.nth(4)
    await expect(recordedRow.getByText(`CV version: ${cvVersion}`, { exact: true })).toBeVisible()
    await expect(recordedRow.getByText(`Cover letter version: ${coverVersion}`, { exact: true })).toBeVisible()
    const deleted = rows.filter({ hasText: 'Application status changed · Withdrawn' })
    await expect(deleted.getByText('Job deleted', { exact: true })).toBeVisible()
    await expect(deleted.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
    const deletedRow = rows.nth(6)
    await expect(deletedRow.getByText('Job deleted', { exact: true })).toBeVisible()
    await expect(deletedRow.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
    await expect(deletedRow.getByText(`CV version: ${deletedCvVersion}`, { exact: true })).toBeVisible()
    await expect(deletedRow.getByText(`Cover letter version: ${deletedCoverVersion}`, { exact: true })).toBeVisible()
    await expect(rows.getByText(/^CV version:/)).toHaveCount(2)
    await expect(rows.getByText(/^Cover letter version:/)).toHaveCount(2)
    await expect(main.getByText(/nicht zugehörig/)).toHaveCount(0)
    expect(activityReads).toEqual([RANGE])
    expect(cardListReads).toEqual([])
    expect(cardReads).toEqual([])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await recordedRow.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('activity-historical-application-statuses.png'), animations: 'disabled' })
    await deletedRow.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('activity-deleted-application-documents.png'), animations: 'disabled' })
  })
}

for (const width of [1440, 900]) {
  test(`Activity identifies current jobs and opens their saved Cards at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const projectedTitle = 'Werkstudent (m/w/d) für barrierefreie Fahrgastinformation, Fahrplananalyse und fachbereichsübergreifende Nahverkehrsentwicklung im Rheinland (DEMO)'
    const currentTitle = `${projectedTitle} – aktualisiert`
    const currentCard = structuredClone(CARD)
    currentCard.posting.identity.position_title.value = currentTitle
    const linkedJobs = [
      { card_key: CARD_KEY, card_title: projectedTitle, card_missing: false },
      { card_key: MISSING_CARD_KEY, card_title: null, card_missing: true },
    ]
    let cardMissing = false
    const refreshGate = Promise.withResolvers()
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) {
        diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
      }
    })
    const { navigation, activityReads, cardListReads, cardReads, unexpected } = await openWorkspace(
      { page, context, baseURL }, {
        readLinkedJobs: async reads => {
          if (reads === 1) return linkedJobs
          await refreshGate.promise
          return linkedJobs.map(job => ({ ...job, card_title: null, card_missing: true }))
        },
        readCard: route => cardMissing
          ? route.fulfill({ status: 404, json: { detail: 'Posting card not found' } })
          : route.fulfill({ json: currentCard }),
      },
    )
    await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const main = page.getByRole('main')
    const rows = main.getByRole('listitem')
    await expect(rows).toHaveCount(4)
    const liveRow = rows.filter({ hasText: 'Application status changed' })
    const otherLiveRow = rows.filter({ hasText: 'Job saved' })
    const missingRow = rows.filter({ hasText: 'Event adjusted' })
    const taskRow = rows.filter({ hasText: 'Task completed' })
    const openJob = liveRow.getByRole('button', { name: 'Open job', exact: true })
    const label = `Current job: ${projectedTitle}`
    await expect(liveRow).toContainText(label)
    await expect(openJob).toHaveAccessibleDescription(label)
    await expect(otherLiveRow).toContainText(label)
    await expect(otherLiveRow.getByRole('button', { name: 'Open job', exact: true })).toHaveAccessibleDescription(label)
    await expect(missingRow.getByText('Job deleted', { exact: true })).toBeVisible()
    await expect(missingRow.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
    await expect(taskRow.getByText(/Current job:/)).toHaveCount(0)
    await expect(taskRow.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
    expect(activityReads).toEqual([RANGE])
    expect(cardListReads).toEqual([])
    expect(cardReads).toEqual([])
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('activity-current-jobs.png'), animations: 'disabled' })

    await openJob.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: currentTitle, exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Review match', exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('activity-current-card.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(openJob).toBeFocused()
    for (const row of [liveRow, otherLiveRow]) {
      await expect(row).toContainText(`Current job: ${currentTitle}`)
      await expect(row.getByRole('button', { name: 'Open job', exact: true })).toHaveAccessibleDescription(`Current job: ${currentTitle}`)
    }
    expect(activityReads).toEqual([RANGE])
    expect(cardListReads).toEqual([])
    expect(cardReads).toEqual([CARD_PATH])

    const refresh = main.getByRole('button', { name: 'Refresh activity', exact: true })
    if (width === 900) {
      try {
        await refresh.press('Enter')
        await expect.poll(() => activityReads).toEqual([RANGE, RANGE])
        await expect(openJob).toBeDisabled()
        await openJob.focus()
        await expect(openJob).toBeFocused()
        await page.keyboard.press('Enter')
        expect(cardReads).toEqual([CARD_PATH])
        await expect(dialog).toHaveCount(0)
      } finally {
        refreshGate.resolve()
      }
    } else {
      cardMissing = true
      await page.keyboard.press('Enter')
      await expect(liveRow.getByRole('alert')).toHaveText('This saved job is no longer available. Its activity remains here.')
      await expect(otherLiveRow.getByRole('alert')).toHaveCount(0)
    }
    for (const row of [liveRow, otherLiveRow]) {
      await expect(row.getByText('Job deleted', { exact: true })).toBeVisible()
      await expect(row.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
    }
    await expect(dialog).toHaveCount(0)
    await expect(refresh).toBeFocused()
    await expect(rows).toHaveCount(4)
    expect(activityReads).toEqual(width === 900 ? [RANGE, RANGE] : [RANGE])
    expect(cardReads).toEqual(width === 900 ? [CARD_PATH] : [CARD_PATH, CARD_PATH])
    expect(cardListReads).toEqual([])
    expect(unexpected).toEqual([])
    if (width === 900) expect(diagnostics).toEqual([])
    else {
      expect(diagnostics.length).toBeLessThanOrEqual(1)
      for (const diagnostic of diagnostics) {
        expect(diagnostic).toEqual({ type: 'error', url: `${API}${CARD_PATH}`, text: expect.stringContaining('404') })
      }
    }
  })
}

test('Activity groups recent local operations and opens linked jobs only when requested', async ({ page, context, baseURL }) => {
  const { navigation, activityReads, cardReads, unexpected } = await openWorkspace({ page, context, baseURL })
  await expect(page.getByRole('heading', { name: 'Import posting' })).toBeVisible()
  await navigation.getByRole('button', { name: 'Card library', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'No saved jobs yet', exact: true })).toBeVisible()
  expect(activityReads).toEqual([])
  expect(cardReads).toEqual([])

  await navigation.getByRole('button', { name: 'Activity', exact: true }).click()
  const main = page.getByRole('main')
  const rows = main.getByRole('listitem')
  await expect(rows).toHaveCount(4)
  await expect(rows).toContainText(['Application status changed', 'Job saved', 'Event adjusted', 'Task completed'])
  await expect(rows.locator('time')).toHaveText(['00:15', '00:05', '23:50', '00:00'])
  const days = ['Friday, 1 January 2027', 'Thursday, 31 December 2026', 'Thursday, 3 December 2026']
  await expect(main.getByRole('heading', { level: 2 })).toHaveText(days)
  await expect(main.getByRole('region', { name: days[0], exact: true }).getByRole('listitem'))
    .toContainText(['Application status changed', 'Job saved'])
  await expect(main.getByRole('region', { name: days[1], exact: true }).getByRole('listitem')).toContainText(['Event adjusted'])
  await expect(main.getByRole('region', { name: days[2], exact: true }).getByRole('listitem')).toContainText(['Task completed'])
  expect(activityReads).toEqual([RANGE])
  expect(cardReads).toEqual([])

  const liveRow = rows.filter({ hasText: 'Application status changed' })
  await expect(liveRow.getByText('Application status changed', { exact: true })).toBeVisible()
  const openJob = liveRow.getByRole('button', { name: 'Open job', exact: true })
  await openJob.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: JOB_TITLE, exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Edit card' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Review match' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(openJob).toBeFocused()

  const missingRow = rows.filter({ hasText: 'Event adjusted' })
  const openMissing = missingRow.getByRole('button', { name: 'Open job', exact: true })
  await openMissing.click()
  await expect(missingRow.getByRole('alert')).toHaveText('This saved job is no longer available. Its activity remains here.')
  await expect(openMissing).toBeEnabled()
  await expect(missingRow).toBeVisible()
  await expect(rows).toHaveCount(4)
  await expect(dialog).toHaveCount(0)
  expect(cardReads).toEqual([CARD_PATH, MISSING_CARD_PATH])
  expect(activityReads).toEqual([RANGE])
  expect(unexpected).toEqual([])
})

test('Activity retries a failed read explicitly and then reports an empty period', async ({ page, context, baseURL }) => {
  const { navigation, activityReads, cardReads, unexpected } = await openWorkspace(
    { page, context, baseURL }, {
      now: SPRING_NOW,
      readActivity: (route, query, reads) => reads === 1 || reads === 3
        ? route.fulfill({ status: 503, json: { detail: 'Synthetic activity unavailable' } })
        : route.fulfill({ json: { events: [], recording_started_at: null } }),
    },
  )
  await navigation.getByRole('button', { name: 'Activity', exact: true }).click()
  const main = page.getByRole('main')
  const empty = main.getByText('No activity recorded in the last 30 days.', { exact: true })
  const retry = main.getByRole('button', { name: 'Retry activity', exact: true })
  await expect(main.getByRole('alert')).toHaveText('Activity could not be loaded. Please retry.')
  await expect(empty).toBeHidden()
  expect(activityReads).toEqual([SPRING_RANGE])
  await retry.focus()
  await page.keyboard.press('Enter')
  await expect(empty).toBeVisible()
  await expect(main.getByRole('alert')).toHaveCount(0)
  await expect(retry).toHaveCount(0)
  expect(activityReads).toEqual([SPRING_RANGE, SPRING_RANGE])

  await page.clock.setFixedTime(new Date('2026-03-30T22:15:00.000Z'))
  await main.getByRole('button', { name: 'Refresh activity', exact: true }).press('Enter')
  await expect(main.getByRole('alert')).toHaveText('Activity could not be loaded. Please retry.')
  await expect(empty).toHaveCount(0)
  expect(activityReads).toEqual([SPRING_RANGE, SPRING_RANGE, SPRING_NEXT_RANGE])
  await retry.press('Enter')
  await expect(empty).toBeVisible()
  await main.getByRole('combobox', { name: 'Time range', exact: true }).press('Home')
  await expect(main.getByText('No activity recorded in the last 7 days.', { exact: true })).toBeVisible()
  await expect(empty).toHaveCount(0)
  expect(activityReads).toEqual([SPRING_RANGE, SPRING_RANGE, SPRING_NEXT_RANGE, SPRING_NEXT_RANGE, SPRING_NEXT_WEEK])
  expect(cardReads).toEqual([])
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R051-01 Activity distinguishes same-title interviews by their saved dates at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const title = 'Bewerbungsgespräch zur regionalen ÖPNV-Planung (DEMO)'
    const applicationId = 'a0000000-0000-4000-8000-000000000074'
    const sessions = [
      ['a0000000-0000-4000-8000-000000000076', '2026-12-25T23:15:00+00:00', '26 Dec 2026, 00:15'],
      ['a0000000-0000-4000-8000-000000000077', '2026-12-27T09:45:00+00:00', '27 Dec 2026, 10:45'],
    ]
    const events = sessions.map(([eventId], index) => ({
      ...operation(51 + index, 'event_recorded', '2026-12-31T23:15:00.000Z', CARD_KEY),
      subject_key: `event_recorded:${eventId}`,
    }))
    const reads = []
    const { navigation, cardReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
      events,
      activityWorkspaceFile: INTERVIEW_WORKSPACE_FILE,
      readLinkedJobs: () => [{ card_key: CARD_KEY, card_title: JOB_TITLE, card_missing: false }],
      interviewOrigins: sessions.map(([eventId, startsAt], index) => ({
        activity_id: events[index].event_id, event_id: eventId, application_id: applicationId, title, starts_at: startsAt,
      })),
      readSavedRecord: (route, path) => {
        expect(route.request().headers()[EXPECTED_WORKSPACE_HEADER]).toBe(INTERVIEW_WORKSPACE_FILE)
        reads.push(path)
        const session = sessions.find(([eventId]) => path === `/search/records/event/${eventId}`)
        if (!session) throw new Error(`Unexpected saved record read ${path}`)
        return route.fulfill({ headers: workspaceReceipt(INTERVIEW_WORKSPACE_FILE), json: {
          type: 'event', id: session[0], title, card_key: CARD_KEY, card_missing: false, source: 'Home',
          fields: [{ label: 'Starts at', value: session[1] }],
          interview: { application_id: applicationId, has_saved_reflection: false },
        } })
      },
    })
    await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const main = page.getByRole('main')
    const buttons = sessions.map(([, , date]) => main.getByRole('button', { name: `Open saved interview: ${title} · ${date}`, exact: true }))
    for (const [index, button] of buttons.entries()) {
      await expect(button).toBeInViewport()
      const row = button.locator('..')
      await expect(row.getByText(sessions[index][2], { exact: true })).toHaveAttribute('datetime', sessions[index][1])
    }
    expect(reads).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('interview-schedule-context.png') })
    const exact = buttons[1]
    await exact.press('Enter')
    const interview = page.getByRole('dialog', { name: 'Saved interview', exact: true })
    await expect(interview.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(interview.locator(`time[datetime="${sessions[1][1]}"]`)).toBeVisible()
    await interview.getByRole('button', { name: 'Close interview', exact: true }).press('Enter')
    await expect(exact).toBeFocused()
    expect(reads).toEqual([`/search/records/event/${sessions[1][0]}`])
    expect(cardReads).toEqual([])
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`P0-3 Activity localizes controls, recovery and saved rows without changing job titles at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const event = operation(4, 'application_status_changed', '2026-12-31T23:15:00.000Z', CARD_KEY)
    const { navigation, activityReads, unexpected } = await openWorkspace({ page, context, baseURL }, {
      readActivity: (route, query, attempt) => {
        if (attempt === 1) return route.fulfill({ status: 503, json: { detail: 'Synthetic unavailable' } })
        return route.fulfill({ json: {
          events: query.from === WINTER_WEEK.from ? [] : [event], recording_started_at: event.occurred_at,
          linked_jobs: [{ card_key: CARD_KEY, card_title: JOB_TITLE, card_missing: false }],
          application_statuses: [{ event_id: event.event_id, status: 'offer' }],
        } })
      },
    })
    await navigation.getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const main = page.getByRole('main')
    const language = page.getByRole('combobox', { name: /language|界面语言|sprache|langue/i })
    const alert = main.getByRole('alert')
    for (const [locale, heading, period, failure] of [
      ['en', 'Activity', 'Time range', 'Activity could not be loaded. Please retry.'],
      ['zh-CN', '求职记录', '时间范围', '暂时无法加载求职记录，请重试。'],
      ['de', 'Aktivitäten', 'Zeitraum', 'Aktivitäten konnten nicht geladen werden. Versuche es erneut.'],
      ['fr', 'Activité', 'Période', 'Impossible de charger les activités. Réessayez.'],
    ]) {
      await language.selectOption(locale)
      await expect(main.getByRole('heading', { name: heading, exact: true })).toBeVisible()
      await expect(main.getByRole('combobox', { name: period, exact: true })).toHaveValue('30')
      await expect(alert).toHaveText(failure)
    }
    expect(activityReads).toHaveLength(1)
    await main.getByRole('button', { name: 'Réessayer les activités', exact: true }).press('Enter')
    await expect(main.getByText('Statut de la candidature modifié · Offre reçue', { exact: true })).toBeVisible()
    await expect(main.getByRole('heading', { name: 'vendredi 1 janvier 2027', exact: true })).toBeVisible()
    await expect(main.getByText(JOB_TITLE, { exact: false })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Ouvrir l’offre', exact: true })).toBeVisible()

    await language.selectOption('de')
    await expect(main.getByText('Bewerbungsstatus geändert · Angebot', { exact: true })).toBeVisible()
    await expect(main.getByText(JOB_TITLE, { exact: false })).toBeVisible()
    expect(activityReads).toHaveLength(2)
    await main.getByRole('combobox', { name: 'Zeitraum', exact: true }).selectOption('7')
    await expect(main.getByText('Keine Aktivitäten in den letzten 7 Tagen erfasst.', { exact: true })).toBeVisible()
    await language.selectOption('zh-CN')
    await expect(main.getByText('最近 7 天没有求职记录。', { exact: true })).toBeVisible()
    await expect(main.getByRole('checkbox', { name: '仅显示申请记录', exact: true })).toBeVisible()
    expect(activityReads).toHaveLength(3)
    expect(unexpected).toEqual([])
  })
}
