import { expect, test } from '@playwright/test'
import { answerAppSettings } from './fixtures/app-settings.mjs'

const api = 'http://127.0.0.1:8000'
const observationPath = '/market/observation'
const source = 'https://observations.example.test'
const filterKey = 'tracer.market.filters.v1'
const persistedFilters = JSON.stringify({ region: 'DE-BE', role: 'Werkstudent' })
const cohort = 'Beobachtete studentische Verkehrs- und Mobilitätsstellen (DEMO)'
const updatedCohort = 'Neuere Beobachtung studentischer Stadtentwicklungsstellen (DEMO)'
const berlin = 'Werkstudentin für barrierefreie Fahrgastinformation in Berlin (DEMO)'
const hamburg = 'Praktikum für regionale Infrastrukturentwicklung in Hamburg (DEMO)'

const job = (id, title, period, region = 'DE-BE', role = 'Werkstudent') => ({
  source_posting_id: id, title, period, region, role, source_url: `${source}/jobs/${id}`,
  employer: null, industry: null, work_mode: null, workplace: null, card_key: null,
  published_on: { current: '2026-11-24', previous: '2026-11-17', unknown: null }[period],
})
const observation = {
  schema_version: 1, observed_on: '2026-11-29', file_sha256: 'a'.repeat(64), imported_at: '2026-11-29T10:10:00Z',
  comparable: true,
  source: { name: 'Synthetisches Karriereportal (DEMO)', url: `${source}/bulletin`, reuse_basis: 'licensed',
    license_url: `${source}/license`, attribution: 'Synthetische Beobachtungen (DEMO)' },
  cohort: { label: cohort, method_version: 'documented-2026-11', country_code: 'DE' },
  previous: { start_on: '2026-11-15', end_before: '2026-11-22', complete: true },
  current: { start_on: '2026-11-22', end_before: '2026-11-29', complete: true },
  jobs: [
    job('berlin', berlin, 'current'),
    job('hamburg', hamburg, 'current', 'DE-HH', 'Praktikum'),
    job('aachen', 'Praktikum für kommunale Verkehrsplanung in Aachen (DEMO)', 'current', 'DE-NW', 'Praktikum'),
    job('earlier', 'Frühere Beobachtung aus Hamburg (DEMO)', 'previous', 'DE-HH'),
    job('unknown', 'Beobachtung ohne Veröffentlichungsdatum (DEMO)', 'unknown'),
  ],
}
const latest = { ...observation, file_sha256: 'b'.repeat(64), observed_on: '2026-11-30',
  imported_at: '2026-11-30T10:10:00Z', cohort: { ...observation.cohort, label: updatedCohort } }
const incomparable = { ...observation, file_sha256: 'c'.repeat(64), comparable: false,
  previous: { ...observation.previous, complete: false } }
const overview = {
  today: { tasks: [], completed_tasks: [], completed_count: 0, events: [] },
  upcoming: { tasks: [], events: [] }, your_search: { active: 0, awaiting_reply: 0, interviews: 0 },
  applications: [], recent_jobs: [], recent_activity: [],
  ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
}

async function openHome({ page, context, baseURL }, readObservation) {
  const requests = []
  const unexpected = []
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', entry => {
    if (!['warning', 'error'].includes(entry.type())) return
    if (entry.location().url === api + observationPath && /status of 503/.test(entry.text())) return
    diagnostics.push(entry.text())
  })
  await page.addInitScript(({ filterKey, persistedFilters }) => localStorage.setItem(filterKey, persistedFilters),
    { filterKey, persistedFilters })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === api && request.method() === 'GET') {
      requests.push(url.pathname)
      if (url.pathname === '/home/overview') return route.fulfill({ json: overview })
      if (url.pathname === '/home/activity') return route.fulfill({ json: { events: [], recording_started_at: null } })
      if (url.pathname === '/posting/card') return route.fulfill({ json: [] })
      if (url.pathname === observationPath) return readObservation(route)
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
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await navigation.getByRole('button', { name: 'Home', exact: true }).press('Enter')
  return {
    brief: page.getByRole('region', { name: 'Market brief', exact: true }),
    reads: path => requests.filter(request => request === path), unexpected, diagnostics,
  }
}

async function expectWholeBatch(brief) {
  await expect(brief.locator('time')).toHaveAttribute('datetime', observation.observed_on)
  await expect(brief.locator('time')).toHaveText('29 Nov 2026')
  await expect(brief.getByText(cohort)).toBeVisible()
  await expect(brief.getByRole('link', { name: observation.source.name, exact: true })).toHaveAttribute('href', observation.source.url)
  await expect(brief.getByText(berlin, { exact: true })).toHaveCount(0)
  for (const [label, count] of [['Current period', '3 new postings'], ['Previous period', '1 new posting']]) {
    await expect(brief.getByText(label, { exact: true }).locator('..')).toContainText(count)
  }
}

async function expectFilteredMarket(page, displayedCohort) {
  const explorer = page.locator('.market-evidence')
  await expect(explorer).toHaveAttribute('open', '')
  await expect(explorer.locator('.market-evidence__source')).toContainText(displayedCohort)
  const filters = explorer.getByRole('group', { name: 'Observation filters', exact: true })
  await expect(filters.getByRole('combobox', { name: 'Region', exact: true })).toHaveValue('DE-BE')
  await expect(filters.getByRole('combobox', { name: 'Role', exact: true })).toHaveValue('Werkstudent')
  const results = explorer.getByRole('list', { name: 'Observed job results', exact: true })
  await expect(results.getByRole('article', { name: berlin, exact: true })).toBeVisible()
  await expect(results.getByRole('article', { name: hamburg, exact: true })).toHaveCount(0)
  expect(await page.evaluate(key => localStorage.getItem(key), filterKey)).toBe(persistedFilters)
  return explorer
}

for (const width of [1440, 900]) {
  test(`NS-12 reads the whole Market brief on demand and opens the observation at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const releaseRead = Promise.withResolvers()
    const releaseHandoff = Promise.withResolvers()
    let first = true
    let handoff = false
    let failure = false
    let current = null
    const { brief, reads, unexpected, diagnostics } = await openHome({ page, context, baseURL }, async route => {
      if (first) {
        first = false
        await releaseRead.promise
      }
      if (handoff) await releaseHandoff.promise
      if (failure) return route.fulfill({ status: 503, json: { detail: 'Synthetic service timeout' } })
      return route.fulfill({ json: current })
    })
    await expect(page.getByRole('region', { name: 'Discover', exact: true })).toHaveAccessibleDescription(
      'Market brief shows dated saved observations. Recommended jobs and Ask Tracer are previews.',
    )
    const begin = brief.getByRole('button', { name: 'Read market brief', exact: true })
    const refresh = brief.getByRole('button', { name: 'Refresh market brief', exact: true })
    const open = brief.getByRole('button', { name: 'Open observation in Market', exact: true })
    await expect(begin).toBeEnabled()
    expect(reads(observationPath)).toEqual([])
    const refreshHome = page.getByRole('button', { name: 'Refresh UI', exact: true })
    await expect(refreshHome).toBeEnabled()
    const homeReads = reads('/home/overview').length
    await refreshHome.press('Enter')
    await expect.poll(() => reads('/home/overview').length).toBe(homeReads + 1)
    expect(reads(observationPath)).toEqual([])

    try {
      await begin.press('Enter')
      await expect.poll(() => reads(observationPath).length).toBe(1)
      await expect(brief.getByRole('status')).toContainText('Reading market brief…')
      expect(reads(observationPath)).toHaveLength(1)
    } finally {
      releaseRead.resolve()
    }
    await expect(brief.getByText('No saved observation batch.', { exact: true })).toBeVisible()
    current = observation
    await refresh.press('Enter')
    await expectWholeBatch(brief)
    await expect(brief.getByText('2 more than the previous period.', { exact: true })).toBeVisible()
    expect((await open.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await brief.screenshot({ path: testInfo.outputPath('home-market-brief.png'), animations: 'disabled' })

    failure = true
    await refresh.press('Enter')
    await expect(brief.getByRole('alert')).toContainText('Could not read the market brief.')
    await expect(brief.getByRole('alert')).toContainText('The last loaded batch is still available.')
    await expectWholeBatch(brief)
    failure = false
    await brief.getByRole('button', { name: 'Retry market brief', exact: true }).press('Enter')
    await expect(brief.getByRole('alert')).toHaveCount(0)
    await expect(refresh).toBeEnabled()
    await expectWholeBatch(brief)
    expect(reads(observationPath)).toHaveLength(4)

    current = width === 1440 ? observation : latest
    handoff = true
    try {
      await open.press('Enter')
      await expect.poll(() => reads(observationPath).length).toBe(5)
      const explorer = page.locator('.market-evidence')
      await expect(explorer.getByText('Explore observed jobs', { exact: true })).toBeFocused()
      await expect(explorer.getByRole('list', { name: 'Observed job results', exact: true })).toHaveCount(0)
    } finally {
      releaseHandoff.resolve()
    }
    const explorer = await expectFilteredMarket(page, current.cohort.label)
    await expect(explorer.getByRole('heading', { name: 'Market brief', exact: true })).toBeFocused()
    await expect(explorer.getByRole('heading', { name: 'Observed postings', exact: true })).toBeVisible()
    const changed = explorer.getByText(/The Market observation changed since Home/)
    if (width === 900) {
      await expect(changed).toContainText('Showing the current batch observed 30 Nov 2026')
      await expect(changed.locator('time')).toHaveAttribute('datetime', latest.observed_on)
    } else {
      await expect(changed).toHaveCount(0)
    }
    expect(reads(observationPath)).toHaveLength(5)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('NS-12 reports incomparable periods and opens Market after the batch was cleared', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  let current = incomparable
  const { brief, reads, unexpected, diagnostics } = await openHome({ page, context, baseURL }, route => route.fulfill({ json: current }))
  await brief.getByRole('button', { name: 'Read market brief', exact: true }).press('Enter')
  await expectWholeBatch(brief)
  await expect(brief.getByText('The periods are not comparable.', { exact: true })).toBeVisible()
  await expect(brief.getByText(/more than the previous period|fewer than the previous period|No change between periods/)).toHaveCount(0)
  current = null
  await brief.getByRole('button', { name: 'Open observation in Market', exact: true }).press('Enter')
  const explorer = page.locator('.market-evidence')
  await expect(explorer).toHaveAttribute('open', '')
  const empty = explorer.getByText(/The batch shown on Home is no longer available/)
  await expect(empty).toBeVisible()
  await expect(empty).toContainText('Import a dated batch of job observations with its source and reuse terms.')
  await expect(explorer.getByRole('list', { name: 'Observed job results', exact: true })).toHaveCount(0)
  expect(reads(observationPath)).toHaveLength(2)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})
