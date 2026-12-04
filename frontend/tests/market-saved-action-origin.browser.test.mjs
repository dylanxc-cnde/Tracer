import { expect, test } from '@playwright/test'
import { answerAppSettings, openStartPage } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const api = 'http://127.0.0.1:8000'
const observations = '/market/observation'
const cards = '/posting/card'
const now = '2026-11-29T12:00:00.000Z'
const source = 'https://observations.example.test'
const title = 'Werkstudentin für barrierefreie Fahrgastinformation und regionale Verkehrsplanung (DEMO)'
const employer = 'Berliner Verkehrsforschungsgesellschaft (DEMO)'
const otherEmployer = 'Hamburger Verkehrsforschungsgesellschaft (DEMO)'
const followUp = 'Nachfrage zum Bewerbungsstand im Verkehrsprojekt (DEMO)'
const cardKey = 'a0000000-0000-4000-8000-000000000071'
const siblingKey = 'a0000000-0000-4000-8000-000000000072'
const originPath = `${observations}/card-origin/${cardKey}`
const siblingOriginPath = `${observations}/card-origin/${siblingKey}`
const searchQuery = 'Verkehrsplanung'
const storageKey = 'tracer.market.filters.v1'
const filterSettings = JSON.stringify({ region: 'DE-HH', role: 'Werkstudent' })
const expectedWorkspaceHeader = 'tracer-expected-card-edit-workspace-file'
const workspaceHeader = 'Tracer-Card-Edit-Workspace-File'
const workspaceScope = 'c'.repeat(64)
const copiedWorkspaceScope = 'd'.repeat(64)
const scopedCard = (json, scope = workspaceScope) => ({
  json, headers: { [workspaceHeader]: scope, 'Access-Control-Expose-Headers': workspaceHeader },
})
const matchPath = key => `/matching/card/${key}`
const posting = postingFixture('a0000000-0000-4000-8000-000000000073', title, { kind: 'url', url: `${source}/shared-posting` })
posting.details.identity.company_name = { value: employer, origin: 'source' }
const card = { card_key: cardKey, import_key: posting.importKey, schema_version: 1, created_at: now,
  posting: posting.details, posting_alias: null, user_notes: null, tags: [] }
const siblingCard = {
  ...card, card_key: siblingKey, import_key: 'a0000000-0000-4000-8000-000000000074',
  posting: { ...card.posting, identity: { ...card.posting.identity, company_name: { value: otherEmployer, origin: 'source' } } },
}
const savedEvent = {
  event_id: 'a0000000-0000-4000-8000-000000000075', title: followUp, kind: 'other', card_key: cardKey,
  starts_at: '2026-11-30T10:30:00.000Z', ends_at: null, cancelled: false, revision: 0, created_at: now,
}

const postingId = 'berlin-posting'
const row = (id, key, region, company) => ({
  source_posting_id: id, title, employer: company, role: 'Werkstudent', industry: 'Verkehr (DEMO)',
  source_url: `${source}/shared-posting`, source_record_url: `${source}/records/${id}`,
  work_mode: null, workplace: null, region, published_on: '2026-11-24', period: 'current', card_key: key,
})
const target = row(postingId, cardKey, 'DE-BE', employer)
const sibling = row('hamburg-posting', siblingKey, 'DE-HH', otherEmployer)
const batch = {
  file_sha256: 'a'.repeat(64), schema_version: 1, observed_on: '2026-11-29', imported_at: now, comparable: true,
  source: { name: 'Synthetisches Karriereportal (DEMO)', url: `${source}/bulletin`, reuse_basis: 'licensed',
    license_url: `${source}/license`, attribution: 'Synthetischer Verlag (DEMO)' },
  cohort: { label: 'Beobachtete studentische Verkehrsstellen (DEMO)', method_version: 'documented-2026-11', country_code: 'DE' },
  previous: { start_on: '2026-11-15', end_before: '2026-11-22', complete: true },
  current: { start_on: '2026-11-22', end_before: '2026-11-29', complete: true },
  jobs: [sibling, target],
}
const verified = { file_sha256: batch.file_sha256, posting_id: postingId, card_key: cardKey }

async function openSearchCard(page, company) {
  const search = page.getByRole('combobox', { name: 'Search jobs and activity', exact: true })
  await search.click()
  await search.fill(searchQuery)
  await page.getByRole('listbox', { name: 'Search results', exact: true }).getByRole('option').filter({ hasText: company }).click()
  return search
}

async function openSavedAction({ page, context, baseURL }, {
  readOrigin, readSiblingOrigin, observation = batch, readObservation, readCard, readSiblingCard, readCards, readMatch, readMatchHistory, importObservation,
  today = false, entry = 'home', prepareExplorer, watchedKey = cardKey, readActivity, readOverview, readEventReceipt, writeHome, prepareActivity,
}) {
  const requests = []
  const unexpected = []
  const diagnostics = []
  const upcomingEvents = today ? [] : [{ event: savedEvent, card_missing: false }]
  const todayEvents = today ? [{ event: { ...savedEvent, starts_at: '2026-11-29T16:30:00.000Z' }, card_missing: false }] : []
  await page.clock.setFixedTime(new Date(now))
  await page.addInitScript(({ storageKey, filterSettings }) => localStorage.setItem(storageKey, filterSettings),
    { storageKey, filterSettings })
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', entry => {
    if (!['warning', 'error'].includes(entry.type())) return
    if ([originPath, siblingOriginPath, observations].some(path => entry.location().url === api + path) && /status of 503/.test(entry.text())) return
    if (readCard && entry.location().url === `${api}${cards}/${cardKey}` && /status of (409|503)/.test(entry.text())) return
    if (readCards && entry.location().url === `${api}${cards}` && /status of 503/.test(entry.text())) return
    if (readSiblingCard && entry.location().url === `${api}${cards}/${siblingKey}` && /status of 409/.test(entry.text())) return
    if (readMatch && [cardKey, siblingKey].some(key => entry.location().url === api + matchPath(key)) && /status of 503/.test(entry.text())) return
    if (writeHome && entry.location().url.startsWith(`${api}/home/`) && /status of (404|409)/.test(entry.text())) return
    diagnostics.push(entry.text())
  })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === api && url.pathname === observations && request.method() === 'PUT' && importObservation) {
      return importObservation(route)
    }
    if (url.origin === api && url.pathname.startsWith('/home/') && request.method() === 'POST' && writeHome) return writeHome(route, url.pathname)
    if (url.origin === api && request.method() === 'GET') {
      requests.push(url.pathname)
      if (url.pathname === originPath) return readOrigin(route)
      if (url.pathname === siblingOriginPath && readSiblingOrigin) return readSiblingOrigin(route)
      if (url.pathname === observations) return readObservation ? readObservation(route)
        : route.fulfill(request.headers()[expectedWorkspaceHeader] ? scopedCard(observation) : { json: observation })
      if (url.pathname === cards) {
        if (readCards) return readCards(route)
        const available = [siblingCard, card]
        return route.fulfill(request.headers()[expectedWorkspaceHeader] ? scopedCard(available) : { json: available })
      }
      if (url.pathname === `${cards}/${cardKey}`) return readCard ? readCard(route) : route.fulfill({ json: card })
      if (url.pathname === `${cards}/${siblingKey}`) return readSiblingCard ? readSiblingCard(route) : route.fulfill({ json: siblingCard })
      if (readMatch && [cardKey, siblingKey].some(key => url.pathname === matchPath(key))) {
        return readMatch(route, url.pathname.split('/').at(-1))
      }
      if (readMatchHistory && url.pathname === `${matchPath(siblingKey)}/history`) return readMatchHistory(route)
      if (url.pathname === '/search') return route.fulfill({ json: {
        results: [[otherEmployer, siblingKey], [employer, cardKey]].map(([company, key]) => ({
          type: 'job', source: 'Card library', title, snippet: company, target: { kind: 'card', id: key }, card_missing: false,
        })), has_more: false,
      } })
      if (url.pathname === '/posting/watchlist') return route.fulfill({ json: [{
        card_key: watchedKey, watch_id: 'a0000000-0000-4000-8000-000000000076', watched_at: now,
      }] })
      if (url.pathname === '/home/overview') {
        const data = {
          today: { tasks: [], completed_tasks: [], completed_count: 0, events: todayEvents },
          upcoming: { tasks: [], events: upcomingEvents },
          your_search: { active: 0, awaiting_reply: 0, interviews: 0 },
          applications: [], recent_jobs: [], recent_activity: [],
          ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
        }
        return readOverview ? readOverview(route, data)
          : route.fulfill(request.headers()[expectedWorkspaceHeader] ? scopedCard(data) : { json: data })
      }
      if (url.pathname === '/home/activity') return readActivity ? readActivity(route, Object.fromEntries(url.searchParams))
        : route.fulfill(request.headers()[expectedWorkspaceHeader] ? scopedCard({ events: [], recording_started_at: null })
          : { json: { events: [], recording_started_at: null } })
      if (readEventReceipt && url.pathname.startsWith('/home/events/')) return readEventReceipt(route)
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
  const initialPage = { home: 'Home', search: 'Home', library: 'Card library', watchlist: 'Market', activity: 'Activity' }[entry]
  if (initialPage === 'Home') await page.goto('/')
  else await openStartPage(page, initialPage)
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  let linkedJob
  if (entry === 'watchlist') {
    await prepareExplorer?.(marketExplorer(page))
    await page.getByText('Watchlist', { exact: true }).press('Enter')
    linkedJob = page.getByRole('list', { name: 'Watched jobs', exact: true }).getByRole('button', { name: /^View saved job:/ })
  } else if (entry === 'library') {
    linkedJob = page.getByRole('button', { name: `View details: ${title} at ${employer}`, exact: true })
  } else if (entry === 'home') {
    linkedJob = page.getByRole('region', { name: today ? 'Today' : 'Upcoming', exact: true })
      .getByRole('button', { name: `View linked job: ${followUp}`, exact: true })
  } else if (entry === 'activity') {
    linkedJob = await prepareActivity(page)
  }
  const dialog = page.getByRole('dialog')
  const openOrigin = dialog.getByRole('button', { name: 'Open Market observation', exact: true })
  const retryOrigin = dialog.getByRole('button', { name: 'Retry Market observation', exact: true })
  if (entry === 'search') await openSearchCard(page, employer)
  else await linkedJob.press('Enter')
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
  return { nav, dialog, linkedJob, openOrigin, retryOrigin, reads: path => requests.filter(request => request === path).length,
    unexpected, diagnostics }
}

for (const width of [1440, 900]) {
  test(`R050-11 focuses the precise saved origin after the first Market read fails at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    let failure = true
    const { openOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
      readOrigin: route => route.fulfill({ json: verified }),
      readObservation: route => failure ? route.fulfill({ status: 503, json: { detail: 'Synthetic read outage' } })
        : route.fulfill({ json: batch }),
    })
    await openOrigin.press('Enter')
    const explorer = marketExplorer(page)
    await expect(explorer.getByRole('alert')).toBeVisible()
    await expect(explorer.getByText('Explore observed jobs', { exact: true })).toBeFocused()
    expect(reads(observations)).toBe(1)
    failure = false
    await explorer.getByRole('button', { name: 'Retry observation read', exact: true }).press('Enter')
    await expectExactMarketRow(page)
    expect(reads(observations)).toBe(2)
    expect(reads(originPath)).toBe(1)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

const marketExplorer = page => page.locator('.market-evidence')
const backToSavedCard = page => page.getByRole('button', { name: 'Back to saved Card', exact: true })
const observedRow = (explorer, company) => explorer.getByRole('list', { name: 'Observed job results', exact: true })
  .getByRole('article', { name: title, exact: true }).filter({ hasText: company })

async function expectExactMarketRow(page) {
  const explorer = marketExplorer(page)
  await expect(explorer).toHaveAttribute('open', '')
  const targetRow = observedRow(explorer, employer)
  const siblingRow = observedRow(explorer, otherEmployer)
  await expect(targetRow.locator('..')).toBeFocused()
  await expect(siblingRow).toBeVisible()
  await expect(targetRow.getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', target.source_url)
  await expect(siblingRow.getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', target.source_url)
  await expect(targetRow.getByRole('link', { name: 'View observation source', exact: true })).toHaveAttribute('href', target.source_record_url)
  await expect(explorer.getByRole('combobox', { name: 'Region', exact: true })).toHaveValue('')
  await expect(explorer.getByRole('combobox', { name: 'Role', exact: true })).toHaveValue('Werkstudent')
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(filterSettings)
}

for (const width of [1440, 900]) {
  test(`verified Home opens only the original linked Card and Market origin at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const today = width === 1440
    if (!today) await page.emulateMedia({ reducedMotion: 'reduce' })
    const original = { ...card, revision: 0 }
    const copied = { ...original, revision: 3, posting_alias: 'Gleichschlüssige Karte aus anderer Umgebung (DEMO)' }
    const cardScopes = []
    const originScopes = []
    const batchScopes = []
    let useCopy = false
    const scope = route => route.request().headers()[expectedWorkspaceHeader]
    const { nav, dialog, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
      entry: 'library',
      today,
      readCards: route => route.fulfill(scopedCard([original, siblingCard])),
      readCard: route => {
        cardScopes.push(scope(route))
        if (!useCopy) return route.fulfill(scopedCard(original))
        return route.fulfill(today ? scopedCard(copied, copiedWorkspaceScope) : { json: copied })
      },
      readOrigin: route => {
        originScopes.push(scope(route))
        return route.fulfill(scopedCard(verified))
      },
      readObservation: route => {
        batchScopes.push(scope(route))
        return route.fulfill(scopedCard(batch))
      },
    })
    await dialog.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
    await expect(dialog).toHaveCount(0)
    const form = page.getByRole('form', { name: 'Record application', exact: true })
    const version = form.getByLabel('CV version used (optional)', { exact: true })
    await version.fill('Lebenslauf für die Originalstelle (DEMO)')
    const section = page.getByRole('region', { name: today ? 'Today' : 'Upcoming', exact: true })
    const linked = section.getByRole('button', { name: `View linked job: ${followUp}`, exact: true })
    useCopy = true
    await linked.press('Enter')
    await expect(section.getByRole('alert')).toHaveText(today
      ? 'The local workspace changed. Reopen the original workspace and try again.'
      : 'Could not verify the original workspace. Try again.')
    await expect(linked).toBeFocused()
    await expect(dialog).toHaveCount(0)
    await expect(version).toHaveValue('Lebenslauf für die Originalstelle (DEMO)')
    expect(cardScopes).toEqual([workspaceScope, workspaceScope])
    expect(originScopes).toEqual([])
    expect(batchScopes).toEqual([])

    useCopy = false
    await linked.press('Enter')
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Open Market observation', exact: true }).press('Enter')
    await expectExactMarketRow(page)
    await expect(nav.getByRole('button', { name: 'Market', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(cardScopes).toEqual([workspaceScope, workspaceScope, workspaceScope])
    expect(originScopes).toEqual([workspaceScope])
    expect(batchScopes).toEqual([workspaceScope])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`NS-06/08 Activity returns from an exact Market observation to its original row and current read-only Card at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const checkWorkspace = width === 900
    if (checkWorkspace) await page.emulateMedia({ reducedMotion: 'reduce' })
    const savedOperation = (id, occurredAt, kind = 'application_status_changed') => ({
      event_id: `a0000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      occurred_at: occurredAt, kind, subject_key: `synthetic-operation:${id}`, card_key: cardKey,
    })
    const exact = savedOperation(77, '2026-11-29T09:30:00.000Z')
    const siblingActivity = savedOperation(78, '2026-11-29T11:15:00.000Z')
    const older = savedOperation(79, '2026-11-18T11:15:00.000Z')
    const nonApplication = savedOperation(80, '2026-11-29T08:30:00.000Z', 'card_updated')
    const events = [siblingActivity, nonApplication, older, exact]
    const activityReads = []
    const main = page.getByRole('main')
    const range = main.getByRole('combobox', { name: 'Time range', exact: true })
    const applicationFilter = main.getByRole('checkbox', { name: 'Application activity only', exact: true })
    const activityRow = event => main.getByRole('listitem').filter({ has: page.locator(`time[datetime="${event.occurred_at}"]`) })
    const workplace = {
      label: 'Arbeitsstätte Berlin (DEMO)', precision: 'worksite', latitude: 52.5186, longitude: 13.4081,
      source_url: `${source}/workplaces/berlin`,
    }
    const observedBatch = { ...batch, jobs: [sibling, { ...target, workplace, work_mode: 'hybrid' }] }
    const copiedEmployer = 'Nicht bestätigte Arbeitsumgebung (DEMO)'
    const copiedBatch = { ...observedBatch, jobs: [sibling, { ...observedBatch.jobs[1], employer: copiedEmployer }] }
    const freshNote = 'Die zuletzt gespeicherte Notiz zur Berliner Arbeitsstätte (DEMO)'
    const unrelatedNote = 'Gleichschlüssige Karte aus anderer Arbeitsumgebung (DEMO)'
    const editScopes = []
    const originScopes = []
    const observationScopes = []
    const releaseScopedRead = Promise.withResolvers()
    const { nav, dialog, linkedJob, openOrigin, retryOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
      entry: 'activity',
      async prepareActivity() {
        await expect(range).toHaveValue('30')
        await expect(activityRow(older)).toBeVisible()
        await range.press('Home')
        await expect(range).toHaveValue('7')
        await applicationFilter.press('Space')
        await expect(applicationFilter).toBeChecked()
        await expect(activityRow(older)).toHaveCount(0)
        await expect(activityRow(nonApplication)).toHaveCount(0)
        await expect(activityRow(siblingActivity)).toBeVisible()
        return activityRow(exact).getByRole('button', { name: 'Open job', exact: true })
      },
      readActivity(route, query) {
        activityReads.push(query)
        return route.fulfill({ json: {
          events: events.filter(event => event.occurred_at >= query.from && event.occurred_at < query.to),
          recording_started_at: older.occurred_at,
          linked_jobs: [{ card_key: cardKey, card_title: title, card_missing: false }],
        } })
      },
      readOrigin(route) {
        originScopes.push(route.request().headers()[expectedWorkspaceHeader])
        if (originScopes.length !== 1) return route.fulfill(scopedCard(verified))
        return checkWorkspace ? route.fulfill(scopedCard(verified, 'd'.repeat(64)))
          : route.fulfill({ status: 503, json: { detail: 'Synthetic current observation outage' } })
      },
      readObservation(route) {
        observationScopes.push(route.request().headers()[expectedWorkspaceHeader])
        if (checkWorkspace && observationScopes.length === 1) return route.fulfill(scopedCard(copiedBatch, 'd'.repeat(64)))
        if (checkWorkspace && observationScopes.length === 2) return route.fulfill({ json: copiedBatch })
        return route.fulfill(scopedCard(observedBatch))
      },
      async readCard(route) {
        editScopes.push(route.request().headers()[expectedWorkspaceHeader])
        if (editScopes.length === 1) return route.fulfill(scopedCard({ ...card, revision: 0 }))
        if (checkWorkspace && editScopes.length === 2) {
          return route.fulfill(scopedCard({ ...card, revision: 0, user_notes: unrelatedNote }, 'd'.repeat(64)))
        }
        if (checkWorkspace && editScopes.length === 3) await releaseScopedRead.promise
        return route.fulfill(scopedCard({ ...card, revision: 1, user_notes: freshNote }))
      },
    })
    expect(reads(originPath)).toBe(0)
    expect(reads(observations)).toBe(0)
    await expect(openOrigin).toBeVisible()
    await openOrigin.press('Enter')
    await expect(dialog.getByRole('alert')).toHaveText(checkWorkspace
      ? 'Open the original data file, then try again.'
      : 'Could not load the Market observation. Try again.')
    await expect(retryOrigin).toBeFocused()
    expect(originScopes).toEqual([workspaceScope])
    expect(reads(originPath)).toBe(1)
    expect(reads(observations)).toBe(0)
    await retryOrigin.press('Enter')
    await expect(dialog).toHaveCount(0)
    const explorer = marketExplorer(page)
    const back = page.getByRole('button', { name: 'Back to Activity', exact: true })
    if (checkWorkspace) {
      const retryObservation = explorer.getByRole('button', { name: 'Retry observation read', exact: true })
      for (const rejected of [1, 2]) {
        await expect.poll(() => reads(observations)).toBe(rejected)
        await expect(explorer.getByRole('alert')).toContainText('Could not verify the original workspace. Reopen it and retry the observation read.')
        await expect(retryObservation).toBeEnabled()
        await expect(back).toBeInViewport({ ratio: 1 })
        await expect(main.getByText(copiedEmployer, { exact: true })).toHaveCount(0)
        await expect(explorer.getByRole('heading', { name: 'Selected workplace', exact: true })).toHaveCount(0)
        await retryObservation.press('Enter')
      }
    }
    await expectExactMarketRow(page)
    await observedRow(explorer, employer).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
    const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true }).locator('..')
    await expect(selected.getByRole('link', { name: workplace.label, exact: true })).toHaveAttribute('href', workplace.source_url)
    await expect(back).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath('activity-exact-market-workplace.png'), animations: 'disabled' })

    const priorWeek = activityReads.at(-1)
    const earlierReadCount = activityReads.length
    await back.press('Enter')
    await expect(nav.getByRole('button', { name: 'Activity', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(range).toHaveValue('7')
    await expect(applicationFilter).toBeChecked()
    await expect(activityRow(siblingActivity)).toBeVisible()
    await expect(activityRow(older)).toHaveCount(0)
    await expect(activityRow(nonApplication)).toHaveCount(0)
    if (checkWorkspace) {
      await expect(main.getByRole('alert')).toHaveText('The local workspace changed. Reopen the original workspace and try again.')
      await expect(dialog).toHaveCount(0)
      await expect(main.getByText(unrelatedNote, { exact: true })).toHaveCount(0)
      const siblingAction = activityRow(siblingActivity).getByRole('button', { name: 'Open job', exact: true })
      try {
        await main.getByRole('button', { name: 'Retry saved job', exact: true }).press('Enter')
        await expect.poll(() => editScopes.length).toBe(3)
        await expect(activityRow(exact).getByRole('button', { name: 'Opening job…', exact: true })).toBeFocused()
        await page.keyboard.press('Shift+Tab')
        await expect(siblingAction).toBeFocused()
      } finally {
        releaseScopedRead.resolve()
      }
      const continueOpening = main.getByRole('button', { name: 'Open original saved job', exact: true })
      await expect(continueOpening).toBeVisible()
      await expect(siblingAction).toBeFocused()
      await expect(dialog).toHaveCount(0)
      await continueOpening.press('Enter')
    }
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(dialog.getByText(freshNote, { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(linkedJob).toBeFocused()
    await expect(linkedJob).toBeInViewport({ ratio: 1 })
    expect(editScopes).toEqual(checkWorkspace ? [undefined, workspaceScope, workspaceScope, workspaceScope] : [undefined, workspaceScope])
    expect(activityReads.length).toBeGreaterThan(earlierReadCount)
    for (const query of activityReads.slice(earlierReadCount)) expect(query).toEqual(priorWeek)
    expect(originScopes).toEqual([workspaceScope, workspaceScope])
    expect(observationScopes).toEqual(checkWorkspace
      ? [workspaceScope, workspaceScope, workspaceScope] : [workspaceScope])
    expect(reads(`${cards}/${siblingKey}`)).toBe(0)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`NS-06/13 Activity retains both returns after a Market personal action at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const exactTime = '2026-11-29T09:30:00.000Z'
    const events = [exactTime, '2026-11-29T11:15:00.000Z'].map((occurred_at, index) => ({
      event_id: `a0000000-0000-4000-8000-00000000009${index + 1}`, occurred_at,
      kind: 'card_updated', subject_key: `synthetic-update:${index}`, card_key: cardKey,
    }))
    const workplace = {
      label: 'Arbeitsstätte Berlin (DEMO)', precision: 'worksite', latitude: 52.5186, longitude: 13.4081,
      source_url: `${source}/workplaces/berlin`,
    }
    const observedBatch = { ...batch, jobs: [sibling, { ...target, workplace, work_mode: 'hybrid' }] }
    const main = page.getByRole('main')
    const range = main.getByRole('combobox', { name: 'Time range', exact: true })
    const editScopes = []
    const originScopes = []
    const observationScopes = []
    const latestNote = 'Aktuelle Notiz nach dem Ausflug vom ursprünglichen Aktivitätseintrag (DEMO)'
    const { nav, dialog, linkedJob, openOrigin, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
      entry: 'activity',
      async prepareActivity() {
        await expect(range).toHaveValue('30')
        await range.press('Home')
        await expect(range).toHaveValue('7')
        return main.getByRole('listitem').filter({ has: page.locator(`time[datetime="${exactTime}"]`) })
          .getByRole('button', { name: 'Open job', exact: true })
      },
      readActivity(route, query) {
        return route.fulfill({ json: query.include_linked_jobs ? {
          events, recording_started_at: exactTime,
          linked_jobs: [{ card_key: cardKey, card_title: title, card_missing: false }],
        } : { events: [], recording_started_at: null } })
      },
      readOrigin(route) {
        originScopes.push(route.request().headers()[expectedWorkspaceHeader])
        return route.fulfill(scopedCard(verified))
      },
      readObservation(route) {
        observationScopes.push(route.request().headers()[expectedWorkspaceHeader])
        if (tablet && observationScopes.length === 2) return route.fulfill(scopedCard(observedBatch, 'd'.repeat(64)))
        return route.fulfill(scopedCard(observedBatch))
      },
      readCard(route) {
        editScopes.push(route.request().headers()[expectedWorkspaceHeader])
        return route.fulfill(scopedCard(editScopes.length === 3
          ? { ...card, revision: 1, user_notes: latestNote } : { ...card, revision: 0 }))
      },
    })
    await openOrigin.press('Enter')
    await expectExactMarketRow(page)
    const explorer = marketExplorer(page)
    const selectedWorkplace = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
    await observedRow(explorer, employer).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
    const mapJob = selectedWorkplace.locator('..').getByRole('article', { name: title, exact: true })
    await expect(mapJob.getByRole('link', { name: workplace.label, exact: true })).toHaveAttribute('href', workplace.source_url)
    await mapJob.getByRole('button', { name: 'Open saved Card', exact: true }).press('Enter')
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()

    await dialog.getByRole('button', { name: tablet ? 'Record application' : 'Plan follow-up', exact: true }).press('Enter')
    const form = page.getByRole('form', { name: tablet ? 'Record application' : 'Add event', exact: true })
    await expect(form.getByText(/^Selected job:/)).toContainText(title)
    const field = form.getByLabel(tablet ? 'Application date' : 'Event title', { exact: true })
    await expect(field).toBeFocused()
    await field.fill(tablet ? '2026-11-28' : 'Nachfrage zur Bewerbung (DEMO)')
    await form.getByRole('button', { name: tablet ? 'Cancel' : 'Cancel editing', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)
    await page.getByRole('button', { name: 'Back to Market observation', exact: true }).press('Enter')
    const back = page.getByRole('button', { name: 'Back to Activity', exact: true })
    if (tablet) {
      await expect(explorer.getByRole('alert')).toContainText('Could not verify the original workspace. Reopen it and retry the observation read.')
      await expect(selectedWorkplace).toHaveCount(0)
      await expect(back).toBeInViewport({ ratio: 1 })
      await explorer.getByRole('button', { name: 'Retry observation read', exact: true }).press('Enter')
    }
    await expect(selectedWorkplace).toBeFocused()
    await expect(mapJob.getByRole('link', { name: workplace.label, exact: true })).toHaveAttribute('href', workplace.source_url)
    await expect(back).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath('market-return-after-home-draft.png'), animations: 'disabled' })

    await back.press('Enter')
    await expect(nav.getByRole('button', { name: 'Activity', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(range).toHaveValue('7')
    await expect(dialog.getByText(latestNote, { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(linkedJob).toBeFocused()
    expect(editScopes).toEqual([undefined, workspaceScope, workspaceScope])
    expect(originScopes).toEqual([workspaceScope])
    expect(observationScopes).toEqual(tablet ? [workspaceScope, workspaceScope, workspaceScope] : [workspaceScope, workspaceScope])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

function savedComparisonMatch(savedCard, version) {
  const inputs = { fingerprint: `inputs-${savedCard.card_key}`, posting_revision: 'current-card',
    profile_revision: 1, goal_revision: 1, rule_revision: 'confirmed-rules' }
  return { current_inputs: inputs, stale: false, stale_reasons: [], match: {
    match_id: `b${savedCard.card_key.slice(1)}`, card_key: savedCard.card_key, version, revision: 1,
    created_at: now, updated_at: now, mode: 'local_review', inputs, posting_snapshot: savedCard.posting,
    profile_snapshot: { profile_id: 'a0000000-0000-4000-8000-000000000095', revision: 1, confirmed_at: now, evidence: [] },
    goal_snapshot: { goal_id: 'a0000000-0000-4000-8000-000000000096', revision: 1, confirmed_at: now, objective: null, constraints: [] },
    groups: [], judgments: [],
    summary: { groups: [], qualification_warnings: [], capability_gaps: [], preference_conflicts: [],
      evidence_coverage: { total: 0, linked: 0, unknown: 0, explicitly_not_applicable: 0 } },
  } }
}

for (const width of [1440, 900]) {
  for (const action of ['application', 'follow-up']) {
    test(`R052-11 saves a compared ${action} only to the verified workspace at ${width}×1000`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height: 1000 })
      if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
      const workplace = { label: 'Arbeitsstätte Berlin (DEMO)', precision: 'worksite', latitude: 52.5186,
        longitude: 13.4081, source_url: `${source}/workplaces/berlin` }
      const observed = { ...batch, jobs: [sibling, { ...target, workplace, work_mode: 'hybrid' }] }
      const otherTitle = 'Vergleich für Fahrplanentwicklung (DEMO)'
      const other = { ...siblingCard, posting_alias: otherTitle, revision: 0 }
      const assessment = savedComparisonMatch(other, 4)
      const isApplication = action === 'application'
      const writePath = isApplication ? '/home/applications' : '/home/events'
      const title = 'Rückfrage zur Fahrplanentwicklung (DEMO)'
      const withUnprovedReceipt = width === 900
      const scopes = { overview: [], history: [] }
      const attempts = []
      const writes = { original: [], replacement: [] }
      let server = 'original'
      const requestScope = route => route.request().headers()[expectedWorkspaceHeader]
      function savedRecord(body) {
        return isApplication ? { ...body, status: 'applied', created_at: now, updated_at: now }
          : { ...body, revision: 0, created_at: now }
      }
      const { dialog, openOrigin, linkedJob, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
        entry: 'activity',
        async prepareActivity() {
          return page.getByRole('main').getByRole('button', { name: 'Open job', exact: true })
        },
        readActivity(route, query) {
          const payload = { recording_started_at: now, events: query.include_linked_jobs ? [{
            event_id: savedEvent.event_id, occurred_at: now, kind: 'card_updated', subject_key: 'task:comparison', card_key: cardKey,
          }] : [], linked_jobs: [{ card_key: cardKey, card_title: card.posting.identity.position_title.value, card_missing: false }] }
          return route.fulfill(requestScope(route) ? scopedCard(payload) : { json: payload })
        },
        readOrigin: route => route.fulfill(scopedCard(verified)),
        readObservation: route => route.fulfill(scopedCard(observed)),
        readCard: route => route.fulfill(scopedCard({ ...card, revision: 0 })),
        readCards: route => route.fulfill(scopedCard([{ ...card, revision: 0 }, other])),
        readSiblingCard: route => route.fulfill(scopedCard(other)),
        readMatch: (route, key) => route.fulfill(scopedCard(key === siblingKey ? assessment : savedComparisonMatch(card, 2))),
        readMatchHistory(route) {
          scopes.history.push(requestScope(route))
          return route.fulfill(scopedCard([assessment]))
        },
        readOverview(route, data) {
          scopes.overview.push(requestScope(route))
          if (isApplication && writes.original[0]) {
            data.applications = [{ record: savedRecord(writes.original[0]), card_title: otherTitle, card_missing: false }]
          }
          return route.fulfill(scopedCard(data, server === 'replacement' ? copiedWorkspaceScope : workspaceScope))
        },
        readEventReceipt(route) {
          expect(requestScope(route)).toBe(workspaceScope)
          expect(new URL(route.request().url()).pathname).toBe(`/home/events/${writes.original[0].event_id}`)
          return route.fulfill(scopedCard(savedRecord(writes.original[0]),
            server === 'replacement' ? copiedWorkspaceScope : workspaceScope))
        },
        writeHome(route, path) {
          const body = route.request().postDataJSON()
          const file = requestScope(route)
          attempts.push({ path, body, file })
          if (path.endsWith('/workspace-create')) {
            if (server === 'legacy') return route.fulfill({ status: 404, json: { detail: 'Not Found' } })
            if (server === 'replacement' || file !== workspaceScope) {
              return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
            }
          }
          const destination = server === 'original' || server === 'unproved' ? 'original' : 'replacement'
          writes[destination].push(body)
          const saved = savedRecord(body)
          return route.fulfill({ status: 201, ...(server === 'unproved' ? { json: saved }
            : scopedCard(saved, destination === 'original' ? workspaceScope : copiedWorkspaceScope)) })
        },
      })
      await openOrigin.press('Enter')
      const explorer = marketExplorer(page)
      await observedRow(explorer, employer).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
      const selectedWorkplace = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
      await selectedWorkplace.locator('..').getByRole('button', { name: 'Open saved Card', exact: true }).press('Enter')
      await dialog.getByRole('button', { name: 'Compare with a saved job', exact: true }).press('Enter')
      await page.getByRole('combobox', { name: 'Other saved job', exact: true }).selectOption(siblingKey)
      await page.getByRole('button', { name: 'Compare selected jobs', exact: true }).press('Enter')
      const compared = page.getByRole('region', { name: 'Saved match comparison', exact: true })
        .getByRole('article', { name: otherTitle, exact: true })
      await compared.getByRole('button', { name: isApplication ? 'Record application' : 'Plan follow-up', exact: true }).press('Enter')
      const form = page.getByRole('form', { name: isApplication ? 'Record application' : 'Add event', exact: true })
      await expect(form.getByText(/^Selected job:/)).toContainText(otherTitle)
      const edited = isApplication ? form.getByLabel('Application date', { exact: true }) : form.getByLabel('Event title', { exact: true })
      const draft = isApplication ? '2026-11-29' : title
      await edited.fill(draft)
      if (isApplication) {
        await form.getByRole('button', { name: 'Choose saved assessment (optional)', exact: true }).press('Enter')
        await form.getByLabel('Saved assessment version').selectOption(`${assessment.match.match_id}:1`)
        await form.getByRole('button', { name: 'Attach selected assessment', exact: true }).press('Enter')
      } else {
        await form.getByLabel('Starts (local time)', { exact: true }).fill('2026-11-30T09:30')
      }
      const save = form.getByRole('button', { name: isApplication ? 'Record application' : 'Add event', exact: true })
      server = 'replacement'
      await save.press('Enter')
      await expect.poll(() => attempts.length).toBe(1)
      expect(writes.replacement).toEqual([])
      await expect(form.getByRole('alert')).toContainText('original workspace')
      await expect(edited).toHaveValue(draft)
      if (isApplication) await expect(form.getByText(/^Assessment attached to this draft/)).toContainText('Review 4')
      server = 'legacy'
      await save.press('Enter')
      await expect(form.getByRole('alert')).toContainText('cannot verify the original workspace')
      expect(writes.replacement).toEqual([])
      await expect(edited).toHaveValue(draft)
      server = withUnprovedReceipt ? 'unproved' : 'original'
      await save.press('Enter')
      if (withUnprovedReceipt) {
        await expect(form.getByRole('alert')).toContainText('could not be confirmed in the original workspace')
        const check = form.getByRole('button', { name: 'Refresh to check', exact: true })
        server = 'replacement'
        await check.press('Enter')
        await expect(form.getByRole('alert')).toContainText('Refresh failed')
        await expect(edited).toHaveValue(draft)
        server = 'original'
        await check.press('Enter')
      }
      await expect(form).toHaveCount(0)
      expect(writes.original).toHaveLength(1)
      expect(attempts.map(({ path, file }) => [path, file])).toEqual(Array(3).fill([`${writePath}/workspace-create`, workspaceScope]))
      expect(attempts.map(({ body }) => body)).toEqual(Array(3).fill(writes.original[0]))
      expect(writes.original[0]).toMatchObject(isApplication ?
        { card_key: siblingKey, assessment: { match_id: assessment.match.match_id, revision: 1 } }
        : { card_key: siblingKey, title })
      expect(scopes.overview.every(scope => scope === workspaceScope)).toBe(true)
      expect(scopes.history).toEqual(isApplication ? [workspaceScope] : [])
      await page.getByRole('button', { name: 'Back to Market observation', exact: true }).press('Enter')
      await expect(selectedWorkplace).toBeFocused()
      await page.getByRole('button', { name: 'Back to Activity', exact: true }).press('Enter')
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(linkedJob).toBeFocused()
      expect(unexpected).toEqual([])
      expect(diagnostics).toEqual([])
    })
  }
}

for (const width of [1440, 900]) {
  test(`NS-13 Activity verifies the workspace for Market comparisons at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const workplace = {
      label: 'Arbeitsstätte Berlin (DEMO)', precision: 'worksite', latitude: 52.5186, longitude: 13.4081,
      source_url: `${source}/workplaces/berlin`,
    }
    const observed = { ...batch, jobs: [sibling, { ...target, workplace, work_mode: 'hybrid' }] }
    const otherTitle = 'Vergleichsstelle für regionale Infrastruktur (DEMO)'
    const otherCard = { ...siblingCard, posting_alias: otherTitle, revision: 0 }
    const copiedTitle = 'Vergleichsstelle aus der kopierten Datenbank (DEMO)'
    const copiedCard = { ...otherCard, posting_alias: copiedTitle, revision: 2 }
    const exactTime = '2026-11-29T09:30:00.000Z'
    const event = { event_id: savedEvent.event_id, occurred_at: exactTime, kind: 'card_updated',
      subject_key: 'synthetic-operation:comparison', card_key: cardKey }
    const activityBody = { events: [event], recording_started_at: exactTime,
      linked_jobs: [{ card_key: cardKey, card_title: title, card_missing: false }] }
    const main = page.getByRole('main')
    const range = main.getByRole('combobox', { name: 'Time range', exact: true })
    const listScopes = []
    const matchScopes = new Map([[cardKey, []], [siblingKey, []]])
    const actionScopes = []
    const scope = route => route.request().headers()[expectedWorkspaceHeader]
    const { nav, dialog, linkedJob, openOrigin, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
      entry: 'activity',
      async prepareActivity() {
        await expect(range).toHaveValue('30')
        await range.press('Home')
        return main.getByRole('listitem').filter({ has: page.locator(`time[datetime="${exactTime}"]`) })
          .getByRole('button', { name: 'Open job', exact: true })
      },
      readActivity: (route, query) => {
        const data = query.include_linked_jobs ? activityBody : { events: [], recording_started_at: null }
        return route.fulfill(scope(route) ? scopedCard(data) : { json: data })
      },
      readOrigin: route => route.fulfill(scopedCard(verified)),
      readObservation: route => route.fulfill(scopedCard(observed)),
      readCard: route => route.fulfill(scopedCard({ ...card, revision: 0 })),
      readCards(route) {
        listScopes.push(scope(route))
        if (listScopes.length > 1) return route.fulfill(scopedCard([card, otherCard]))
        return route.fulfill(tablet ? { json: [card, copiedCard] } : scopedCard([card, copiedCard], copiedWorkspaceScope))
      },
      readMatch(route, key) {
        const attempts = matchScopes.get(key)
        attempts.push(scope(route))
        if (attempts.length > 1) return route.fulfill(scopedCard(savedComparisonMatch(key === cardKey ? card : otherCard,
          key === cardKey ? 2 : 4)))
        if (key === siblingKey) return route.fulfill({ status: 503, json: { detail: 'Synthetic comparison read outage' } })
        const copy = savedComparisonMatch(card, 9)
        return route.fulfill(tablet ? { json: copy } : scopedCard(copy, copiedWorkspaceScope))
      },
      readSiblingCard(route) {
        actionScopes.push(scope(route))
        if (actionScopes.length > 1) return route.fulfill(scopedCard(otherCard))
        if (tablet) return route.fulfill({ json: copiedCard })
        return actionScopes[0] === workspaceScope
          ? route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
          : route.fulfill(scopedCard(copiedCard, copiedWorkspaceScope))
      },
    })
    await openOrigin.press('Enter')
    await expectExactMarketRow(page)
    const explorer = marketExplorer(page)
    const related = main.getByRole('region', { name: 'Related saved jobs', exact: true })
    const copiedOption = related.getByRole('option', { name: new RegExp(copiedTitle.replace(' (DEMO)', '')) })
    const listRetry = related.getByRole('button', { name: 'Retry loading saved jobs', exact: true })
    await expect.poll(async () => ({ canRetry: await listRetry.isVisible(), offeredCopy: await copiedOption.count() }))
      .toEqual({ canRetry: true, offeredCopy: 0 })
    await expect(related.getByRole('alert')).toHaveText('Open the original data file, then reload saved jobs.')
    await listRetry.press('Enter')
    await expect(related.getByRole('combobox', { name: 'Reference saved job', exact: true }).locator(`option[value="${siblingKey}"]`))
      .toContainText(otherTitle)
    expect(listScopes).toEqual([workspaceScope, workspaceScope])

    await observedRow(explorer, employer).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
    const selectedWorkplace = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
    const mapJob = selectedWorkplace.locator('..').getByRole('article', { name: title, exact: true })
    await expect(mapJob.getByRole('link', { name: workplace.label, exact: true })).toHaveAttribute('href', workplace.source_url)
    await mapJob.getByRole('button', { name: 'Open saved Card', exact: true }).press('Enter')
    await dialog.getByRole('button', { name: 'Compare with a saved job', exact: true }).press('Enter')
    await related.getByRole('combobox', { name: 'Other saved job', exact: true }).selectOption(siblingKey)
    await related.getByRole('button', { name: 'Compare selected jobs', exact: true }).press('Enter')
    const comparison = related.getByRole('region', { name: 'Saved match comparison', exact: true })
    const reference = comparison.getByRole('article', { name: title, exact: true })
    const compared = comparison.getByRole('article', { name: otherTitle, exact: true })
    await expect(reference.getByRole('alert')).toContainText('the data file that contains this review')
    await expect(reference.getByText(/^Review 9,/)).toHaveCount(0)
    await expect(compared.getByRole('alert')).toContainText('Could not load this saved match')
    await reference.getByRole('button', { name: 'Retry saved match', exact: true }).press('Enter')
    await compared.getByRole('button', { name: 'Retry saved match', exact: true }).press('Enter')
    await expect(reference.getByText(/^Review 2,/)).toBeVisible()
    await expect(compared.getByText(/^Review 4,/)).toBeVisible()
    await expect(comparison.getByText('Both reviews use the same profile and preferences.')).toBeVisible()
    expect([...matchScopes.values()]).toEqual([[workspaceScope, workspaceScope], [workspaceScope, workspaceScope]])

    const action = compared.getByRole('button', { name: tablet ? 'Record application' : 'Plan follow-up', exact: true })
    const form = page.getByRole('form', { name: tablet ? 'Record application' : 'Add event', exact: true })
    await action.press('Enter')
    await expect(compared.getByRole('alert')).toContainText('the data file that contains this job')
    await expect(nav.getByRole('button', { name: 'Market', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(form).toHaveCount(0)
    await action.press('Enter')
    await expect(form.getByText(/^Selected job:/)).toContainText(otherTitle)
    await expect(form.getByText(copiedTitle, { exact: true })).toHaveCount(0)
    expect(actionScopes).toEqual([workspaceScope, workspaceScope])
    const cancel = form.getByRole('button', { name: tablet ? 'Cancel' : 'Cancel editing', exact: true })
    const returnToMarket = page.getByRole('button', { name: 'Back to Market observation', exact: true })
    if (tablet) {
      await cancel.press('Enter')
    } else {
      // Move to the return button before the event editor's deferred focus restoration runs.
      await returnToMarket.evaluate(async (button, cancelButton) => {
        cancelButton.focus()
        cancelButton.click()
        button.focus()
        await new Promise(resolve => requestAnimationFrame(resolve))
      }, await cancel.elementHandle())
      await expect(returnToMarket).toBeFocused()
    }
    await expect(form).toHaveCount(0)
    await returnToMarket.press('Enter')
    await expect(selectedWorkplace).toBeFocused()
    await expect(mapJob.getByRole('link', { name: workplace.label, exact: true })).toHaveAttribute('href', workplace.source_url)
    await page.getByRole('button', { name: 'Back to Activity', exact: true }).press('Enter')
    await expect(range).toHaveValue('7')
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(linkedJob).toBeFocused()
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('NS-08 Card library opens the exact current observation and returns from its map Card at 1440×1000', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const workplace = {
    label: 'Arbeitsstätte Berlin (DEMO)', precision: 'worksite',
    latitude: 52.5186, longitude: 13.4081, source_url: `${source}/workplaces/berlin`,
  }
  const mapped = { ...batch, jobs: [sibling, { ...target, workplace, work_mode: 'hybrid' }] }
  let fail = true
  const { dialog, openOrigin, retryOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
    entry: 'library', observation: mapped,
    readOrigin: route => fail ? route.fulfill({ status: 503, json: { detail: 'Synthetic origin read outage' } })
      : route.fulfill({ json: verified }),
  })
  expect(reads(originPath)).toBe(0)
  expect((await openOrigin.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await openOrigin.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('Could not load the Market observation. Try again.')
  await expect(retryOrigin).toBeFocused()
  expect(reads(observations)).toBe(0)
  fail = false
  await retryOrigin.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expectExactMarketRow(page)
  const explorer = marketExplorer(page)
  await observedRow(explorer, employer).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
  const workplaceHeading = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
  const selected = workplaceHeading.locator('..')
  await expect(selected.getByRole('link', { name: workplace.label, exact: true })).toHaveAttribute('href', workplace.source_url)
  const cardOpener = selected.getByRole('button', { name: 'Open saved Card', exact: true })
  await cardOpener.press('Enter')
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(cardOpener).toBeFocused()
  expect(reads(`${cards}/${cardKey}`)).toBe(2)
  expect(reads(originPath)).toBe(2)
  expect(reads(observations)).toBe(1)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('R051-12 returns from an exact Market observation to the latest editable library Card at 1440×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const newerNote = 'Arbeitszeiten und Tätigkeit sind im aktuellen Card bestätigt. (DEMO)'
  const readScopes = []
  const { nav, dialog, linkedJob, openOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
    entry: 'library',
    readOrigin: route => route.fulfill(scopedCard(verified)),
    readCard(route) {
      readScopes.push(route.request().headers()[expectedWorkspaceHeader])
      const current = readScopes.length === 1 ? { ...card, revision: 0 } : { ...card, revision: 1, user_notes: newerNote }
      return route.fulfill(scopedCard(current))
    },
  })
  await openOrigin.press('Enter')
  await expectExactMarketRow(page)
  expect(readScopes).toEqual([undefined])
  const back = backToSavedCard(page)
  await expect(back).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('market-explicit-library-return.png'), animations: 'disabled' })
  await back.click()

  await expect(nav.getByRole('button', { name: 'Card library', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
  await expect(dialog.getByText(newerNote, { exact: true })).toBeVisible()
  const edit = dialog.getByRole('button', { name: 'Edit card', exact: true })
  await expect(edit).toBeFocused()
  await edit.press('Enter')
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(linkedJob).toBeFocused()
  expect(readScopes).toEqual([undefined, workspaceScope])
  expect(reads(`${cards}/${siblingKey}`)).toBe(0)
  expect(reads(originPath)).toBe(1)
  expect(reads(observations)).toBe(1)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R053-12 keeps both original library rows when its return list read fails at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const latestNote = 'Original live edit now visible (DEMO)'
    const scopes = []
    let cardReads = 0
    const { dialog, linkedJob, openOrigin, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
      entry: 'library',
      readOrigin: route => route.fulfill(scopedCard(verified)),
      readCard: route => route.fulfill(scopedCard({ ...card, revision: ++cardReads, user_notes: cardReads > 1 ? latestNote : null })),
      readCards(route) {
        scopes.push(route.request().headers()[expectedWorkspaceHeader])
        return scopes.length === 3 ? route.fulfill({ status: 503, json: { detail: 'Return list unavailable (DEMO)' } })
          : route.fulfill(scopedCard([siblingCard, card]))
      },
    })
    const library = page.getByRole('region', { name: 'Saved jobs' })
    await expect(library.getByRole('listitem')).toHaveCount(2)
    await openOrigin.press('Enter')
    await expectExactMarketRow(page)
    await backToSavedCard(page).press('Enter')
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeFocused()
    await expect(dialog.getByText(latestNote, { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(linkedJob).toBeFocused()
    await expect(library.getByRole('listitem')).toHaveCount(2)
    await expect(library.getByRole('alert')).toHaveText('Could not refresh saved jobs. Showing the last confirmed list.')
    await expect(library.getByText(otherEmployer, { exact: true })).toBeVisible()
    expect(scopes).toEqual([undefined, workspaceScope, workspaceScope])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('R051-12 retries an exact library return, masks mismatched workspace and aborts a late retry at 900×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const pending = Promise.withResolvers()
  const finished = Promise.withResolvers()
  const readScopes = []
  const currentPath = `${cards}/${cardKey}`
  const copiedTitle = 'Fremde, gleichschlüsselige Karte (DEMO)'
  const copiedCard = { ...card, revision: 0, posting_alias: copiedTitle }
  const { nav, dialog, openOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
    entry: 'library',
    readOrigin: route => route.fulfill(scopedCard(verified)),
    async readCard(route) {
      readScopes.push(route.request().headers()[expectedWorkspaceHeader])
      if (readScopes.length === 2) return route.fulfill({ status: 503, json: { detail: 'Synthetic exact Card read outage' } })
      if (readScopes.length === 4) return route.fulfill(scopedCard(copiedCard, 'd'.repeat(64)))
      if (readScopes.length === 5) {
        await pending.promise
        try { return await route.fulfill(scopedCard({ ...card, revision: 0 })) }
        finally { finished.resolve() }
      }
      return route.fulfill(scopedCard({ ...card, revision: 0 }))
    },
  })
  await openOrigin.press('Enter')
  await expectExactMarketRow(page)
  await expect(backToSavedCard(page)).toBeInViewport({ ratio: 1 })
  await backToSavedCard(page).press('Enter')
  const library = page.getByRole('region', { name: 'Saved jobs' })
  const retry = library.getByRole('button', { name: 'Retry opening saved Card', exact: true })
  await expect(library.getByRole('alert')).toHaveText('Could not open the saved Card. Try again.')
  await expect(dialog).toHaveCount(0)
  await expect(retry).toBeFocused()
  await retry.press('Enter')
  await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeFocused()
  await openOrigin.press('Enter')
  await expectExactMarketRow(page)
  await backToSavedCard(page).press('Enter')
  await expect(library.getByRole('alert')).toHaveText('The local workspace changed. Reopen the original workspace and try again.')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(copiedTitle, { exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('library-workspace-mismatch.png'), animations: 'disabled' })

  const aborted = page.waitForEvent('requestfailed', { predicate: request => request.url() === api + currentPath })
  try {
    await retry.press('Enter')
    await expect.poll(() => reads(currentPath)).toBe(5)
    await nav.getByRole('button', { name: 'Home', exact: true }).press('Enter')
    await expect(nav.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page')
  } finally {
    pending.resolve()
  }
  expect((await aborted).failure()?.errorText).toBe('net::ERR_ABORTED')
  await finished.promise
  await nav.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
  await expect(library).toBeVisible()
  await expect(library.getByRole('alert')).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  expect(readScopes).toEqual([undefined, workspaceScope, workspaceScope, workspaceScope, workspaceScope])
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('R051-12 drops the older library return after a Watchlist or Search origin at 900×1000', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const siblingOrigin = { file_sha256: batch.file_sha256, posting_id: sibling.source_posting_id, card_key: siblingKey }
  const { nav, dialog, linkedJob, openOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
    entry: 'library',
    readOrigin: route => route.fulfill({ json: verified }),
    readSiblingOrigin: route => route.fulfill({ json: siblingOrigin }),
    watchedKey: siblingKey,
  })
  const explorer = marketExplorer(page)
  const siblingRow = observedRow(explorer, otherEmployer)
  await openOrigin.press('Enter')
  await expectExactMarketRow(page)
  await expect(backToSavedCard(page)).toBeVisible()

  await page.getByText('Watchlist', { exact: true }).press('Enter')
  const watched = page.getByRole('list', { name: 'Watched jobs', exact: true })
  await watched.getByRole('button', { name: /^View saved job:/ }).press('Enter')
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
  await openOrigin.press('Enter')
  await expect(siblingRow.locator('..')).toBeFocused()
  await expect(backToSavedCard(page)).toHaveCount(0)

  await nav.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
  await linkedJob.press('Enter')
  await openOrigin.press('Enter')
  await expectExactMarketRow(page)
  await expect(backToSavedCard(page)).toBeVisible()
  const search = await openSearchCard(page, otherEmployer)
  await openOrigin.press('Enter')
  await expect(siblingRow.locator('..')).toBeFocused()
  await expect(backToSavedCard(page)).toHaveCount(0)
  await expect(search).toHaveValue(searchQuery)
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(filterSettings)
  expect(reads(originPath)).toBe(2)
  expect(reads(siblingOriginPath)).toBe(2)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('NS-08 Card library keeps its Card for no origin and aborts read on close at 900×1000', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const pending = Promise.withResolvers()
  const settled = Promise.withResolvers()
  let reply = 'absent'
  const { nav, linkedJob, dialog, openOrigin, retryOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
    entry: 'library',
    async readOrigin(route) {
      if (reply === 'absent') return route.fulfill({ json: null })
      if (reply === 'verified') return route.fulfill({ json: verified })
      await pending.promise
      try { return await route.fulfill({ json: verified }) }
      finally { settled.resolve() }
    },
    observation: { ...batch, file_sha256: 'b'.repeat(64), observed_on: '2026-11-30' },
  })
  await openOrigin.press('Enter')
  await expect(dialog.getByRole('status')).toHaveText('No current Market observation is linked to this card.')
  await expect(retryOrigin).toBeFocused()
  expect(reads(observations)).toBe(0)
  reply = 'pending'
  const aborted = page.waitForEvent('requestfailed', { predicate: request => request.url() === api + originPath })
  try {
    await retryOrigin.press('Enter')
    await expect.poll(() => reads(originPath)).toBe(2)
    await page.keyboard.press('Escape')
    await expect(linkedJob).toBeFocused()
  } finally {
    pending.resolve()
  }
  expect((await aborted).failure()?.errorText).toBe('net::ERR_ABORTED')
  await settled.promise
  await expect(nav.getByRole('button', { name: 'Card library', exact: true })).toHaveAttribute('aria-current', 'page')
  expect(reads(observations)).toBe(0)
  reply = 'verified'
  await linkedJob.press('Enter')
  await openOrigin.press('Enter')
  const explorer = marketExplorer(page)
  await expect(explorer.getByText('The Card no longer links to this Market observation.', { exact: true })).toBeVisible()
  await expect(explorer.getByText('Explore observed jobs', { exact: true })).toBeFocused()
  await expect(observedRow(explorer, employer)).toHaveCount(0)
  await expect(observedRow(explorer, otherEmployer)).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(filterSettings)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('NS-09 Watchlist focuses its exact observation after superseding an earlier read at 1440×1000', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const earlier = Promise.withResolvers()
  let observationReads = 0
  const { dialog, openOrigin, linkedJob, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
    entry: 'watchlist',
    prepareExplorer: explorer => explorer.getByText('Explore observed jobs', { exact: true }).press('Enter'),
    readOrigin: route => route.fulfill({ json: verified }),
    async readObservation(route) {
      if (++observationReads === 1) {
        await earlier.promise
        return route.fulfill({ json: { ...batch, file_sha256: 'b'.repeat(64), jobs: [sibling] } }).catch(() => {})
      }
      return route.fulfill({ json: batch })
    },
  })
  await expect.poll(() => reads(observations)).toBe(1)
  expect(reads(originPath)).toBe(0)
  const cancelled = page.waitForEvent('requestfailed', { predicate: request => request.url() === api + observations })
  try {
    await openOrigin.press('Enter')
    await expect(dialog).toHaveCount(0)
    await expectExactMarketRow(page)
    await expect(linkedJob).toBeVisible()
    expect(reads('/posting/watchlist')).toBe(1)
    expect(reads(observations)).toBe(2)
    expect((await cancelled).failure()?.errorText).toBe('net::ERR_ABORTED')
  } finally {
    earlier.resolve()
  }
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('NS-09 Watchlist waits for a pending import and rechecks the new batch at 900×1000', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const importGate = Promise.withResolvers()
  const changed = { ...batch, file_sha256: 'b'.repeat(64), observed_on: '2026-11-30', jobs: [sibling] }
  let writes = 0
  let current = batch
  try {
    const { dialog, openOrigin, linkedJob, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
      entry: 'watchlist',
      async prepareExplorer(explorer) {
        await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
        await expect(observedRow(explorer, otherEmployer)).toBeVisible()
        await explorer.getByLabel('Observation file', { exact: true }).setInputFiles({
          name: 'scheduled-observation.json', mimeType: 'application/json', buffer: Buffer.from('{}'),
        })
        await explorer.getByRole('button', { name: 'Import observations', exact: true }).press('Enter')
        await expect.poll(() => writes).toBe(1)
      },
      readOrigin: route => route.fulfill({ json: verified }),
      readObservation: route => route.fulfill({ json: current }),
      async importObservation(route) {
        writes++
        await importGate.promise
        current = changed
        return route.fulfill({ json: changed })
      },
    })
    await openOrigin.press('Enter')
    await expect(dialog).toHaveCount(0)
    expect(reads(observations)).toBe(1)
    importGate.resolve()
    const explorer = marketExplorer(page)
    await expect(explorer.getByText('The Card no longer links to this Market observation.', { exact: true })).toBeVisible()
    await expect(explorer.getByText('Explore observed jobs', { exact: true })).toBeFocused()
    await expect(observedRow(explorer, employer)).toHaveCount(0)
    await expect(observedRow(explorer, otherEmployer)).toBeVisible()
    await expect(linkedJob).toBeVisible()
    expect(reads(observations)).toBe(2)
    expect(reads('/posting/watchlist')).toBe(1)
    expect(writes).toBe(1)
    expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(filterSettings)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  } finally {
    importGate.resolve()
  }
})

test('NS-06 Search retries the current Market origin and opens the same map Card at 1440×1000', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const workplace = {
    label: 'Arbeitsstätte Berlin (DEMO)', precision: 'worksite',
    latitude: 52.5186, longitude: 13.4081, source_url: `${source}/workplaces/berlin`,
  }
  const mapped = { ...batch, jobs: [sibling, { ...target, workplace, work_mode: 'hybrid' }] }
  let fail = true
  const { dialog, openOrigin, retryOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
    entry: 'search', observation: mapped,
    readOrigin: route => fail ? route.fulfill({ status: 503, json: { detail: 'Synthetic origin read outage' } })
      : route.fulfill({ json: verified }),
  })
  expect(reads(originPath)).toBe(0)
  expect(reads(siblingOriginPath)).toBe(0)
  expect((await openOrigin.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await openOrigin.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('Could not load the Market observation. Try again.')
  await expect(retryOrigin).toBeFocused()
  expect(reads(observations)).toBe(0)
  fail = false
  await retryOrigin.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expectExactMarketRow(page)
  const search = page.getByRole('combobox', { name: 'Search jobs and activity', exact: true })
  await expect(search).toHaveValue(searchQuery)
  await expect(search).toHaveAttribute('aria-expanded', 'false')
  const explorer = marketExplorer(page)
  await observedRow(explorer, employer).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
  const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true }).locator('..')
  await expect(selected.getByRole('link', { name: workplace.label, exact: true })).toHaveAttribute('href', workplace.source_url)
  const cardOpener = selected.getByRole('button', { name: 'Open saved Card', exact: true })
  await cardOpener.press('Enter')
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(cardOpener).toBeFocused()
  expect(reads(`${cards}/${cardKey}`)).toBe(2)
  expect(reads(`${cards}/${siblingKey}`)).toBe(0)
  expect(reads('/search')).toBe(1)
  expect(reads(originPath)).toBe(2)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('NS-06 Search cancels an origin on Escape and supersedes the earlier Watchlist origin at 900×1000', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const pending = Promise.withResolvers()
  const finished = Promise.withResolvers()
  const siblingOrigin = { file_sha256: batch.file_sha256, posting_id: sibling.source_posting_id, card_key: siblingKey }
  let hold = true
  const { dialog, openOrigin, linkedJob, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
    entry: 'watchlist', readOrigin: route => route.fulfill({ json: verified }),
    async readSiblingOrigin(route) {
      if (!hold) return route.fulfill({ json: siblingOrigin })
      await pending.promise
      try { await route.fulfill({ json: siblingOrigin }) }
      finally { finished.resolve() }
    },
  })
  await openOrigin.press('Enter')
  await expectExactMarketRow(page)
  const explorer = marketExplorer(page)
  const search = await openSearchCard(page, otherEmployer)
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
  expect(reads(siblingOriginPath)).toBe(0)
  await expect(openOrigin).toBeVisible()
  const cancelled = page.waitForEvent('requestfailed', { predicate: request => request.url() === api + siblingOriginPath })
  try {
    await openOrigin.press('Enter')
    await expect(dialog.getByRole('status')).toHaveText('Checking the Market observation…')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(search).toBeFocused()
    await expect(search).toHaveValue(searchQuery)
    await expect(search).toHaveAttribute('aria-expanded', 'false')
  } finally {
    pending.resolve()
  }
  expect((await cancelled).failure()?.errorText).toBe('net::ERR_ABORTED')
  await finished.promise
  expect(reads(observations)).toBe(1)

  hold = false
  await openSearchCard(page, otherEmployer)
  await openOrigin.press('Enter')
  await expect(dialog).toHaveCount(0)
  const exactRow = observedRow(explorer, otherEmployer)
  await expect(exactRow.locator('..')).toBeFocused()
  await expect(exactRow.getByRole('link', { name: 'View observation source', exact: true })).toHaveAttribute('href', sibling.source_record_url)
  await expect(linkedJob).toBeVisible()
  expect(reads('/posting/watchlist')).toBe(1)
  expect(reads(siblingOriginPath)).toBe(2)
  expect(reads(observations)).toBe(2)
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(filterSettings)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('NS-06 retries the saved action origin and focuses the exact observed row at 1440×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  let fail = true
  const { dialog, openOrigin, retryOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
    readOrigin: route => fail ? route.fulfill({ status: 503, json: { detail: 'Synthetic storage error' } })
      : route.fulfill({ json: verified }),
  })
  expect(reads(originPath)).toBe(0)
  expect(reads(observations)).toBe(0)
  expect((await openOrigin.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await openOrigin.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('Could not load the Market observation. Try again.')
  await expect(retryOrigin).toBeFocused()
  expect(reads(originPath)).toBe(1)
  expect(reads(observations)).toBe(0)
  fail = false
  await retryOrigin.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => reads(observations)).toBe(1)
  await expectExactMarketRow(page)
  await page.screenshot({ path: testInfo.outputPath('exact-market-origin.png'), animations: 'disabled' })
  expect(reads(originPath)).toBe(2)
  expect(reads(observations)).toBe(1)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('NS-06 keeps the Home Card for absent origin and cancels the pending read at 900×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const pending = Promise.withResolvers()
  const pendingFinished = Promise.withResolvers()
  let result = 'absent'
  const { nav, dialog, linkedJob, openOrigin, retryOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
    today: true,
    async readOrigin(route) {
      if (result === 'absent') return route.fulfill({ json: null })
      if (result === 'pending') {
        await pending.promise
        try { return await route.fulfill({ json: verified }) }
        finally { pendingFinished.resolve() }
      }
      return route.fulfill({ json: verified })
    },
  })
  await openOrigin.press('Enter')
  await expect(dialog.getByRole('status')).toHaveText('No current Market observation is linked to this card.')
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
  await expect(retryOrigin).toBeFocused()
  expect(reads(observations)).toBe(0)

  result = 'pending'
  const aborted = page.waitForEvent('requestfailed', { timeout: 5000, predicate: request => request.url() === api + originPath })
  try {
    await retryOrigin.press('Enter')
    await expect.poll(() => reads(originPath)).toBe(2)
    await expect(dialog.getByRole('status')).toHaveText('Checking the Market observation…')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(linkedJob).toBeFocused()
  } finally {
    pending.resolve()
  }
  expect((await aborted).failure()?.errorText).toBe('net::ERR_ABORTED')
  await pendingFinished.promise
  await expect(nav.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page')
  expect(reads(observations)).toBe(0)

  result = 'verified'
  await linkedJob.press('Enter')
  await openOrigin.press('Enter')
  await expect.poll(() => reads(observations)).toBe(1)
  await expectExactMarketRow(page)
  await page.screenshot({ path: testInfo.outputPath('exact-market-origin.png'), animations: 'disabled' })
  expect(reads(originPath)).toBe(3)
  expect(reads(observations)).toBe(1)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

for (const [mismatch, observation] of [
  ['changed digest', { ...batch, file_sha256: 'b'.repeat(64), observed_on: '2026-11-30' }],
  ['changed Card', { ...batch, jobs: [sibling, { ...target, card_key: siblingKey }] }],
]) {
  test(`NS-06 reports an invalid origin after Market rechecks the ${mismatch}`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 900, height: 1000 })
    const { openOrigin, reads, unexpected, diagnostics } = await openSavedAction({ page, context, baseURL }, {
      readOrigin: route => route.fulfill({ json: verified }), observation,
    })
    await openOrigin.press('Enter')
    await expect.poll(() => reads(observations)).toBe(1)
    const explorer = marketExplorer(page)
    await expect(explorer.getByText('The Card no longer links to this Market observation.', { exact: true })).toBeVisible()
    await expect(explorer.getByText('Explore observed jobs', { exact: true })).toBeFocused()
    await expect(explorer.getByRole('combobox', { name: 'Region', exact: true })).toHaveValue('DE-HH')
    await expect(observedRow(explorer, employer)).toHaveCount(0)
    await expect(observedRow(explorer, otherEmployer)).toBeVisible()
    expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(filterSettings)
    expect(reads(originPath)).toBe(1)
    expect(reads(observations)).toBe(1)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}
