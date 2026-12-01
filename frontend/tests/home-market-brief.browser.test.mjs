import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { answerAppSettings } from './fixtures/app-settings.mjs'

const api = 'http://127.0.0.1:8000'
const observationPath = '/market/observation'
const workspaceImportPath = `${observationPath}/workspace-import`
const trackingPath = `${observationPath}/tracking`
const workspaceSaveTrackingPath = `${trackingPath}/workspace-save`
const workspaceHeader = 'Tracer-Card-Edit-Workspace-File'
const expectedWorkspaceHeader = 'tracer-expected-card-edit-workspace-file'
const workspaceProof = file => ({ [workspaceHeader]: file, 'Access-Control-Expose-Headers': workspaceHeader })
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

async function openHome({ page, context, baseURL }, readObservation, workspaceFile, writeObservation, tracking, nativeHome) {
  const requests = []
  const unexpected = []
  const diagnostics = []
  const applicationId = 'a0000000-0000-4000-8000-000000000091'
  const cardKey = 'a0000000-0000-4000-8000-000000000092'
  const eventId = 'a0000000-0000-4000-8000-000000000093'
  const occurred = '2026-11-28T09:00:00.000Z'
  const application = { application_id: applicationId, card_key: cardKey,
    status: 'applied', applied_on: '2026-11-27', created_at: occurred, updated_at: occurred }
  const file = workspaceFile ?? nativeHome?.file
  const receipt = file ? workspaceProof(file) : undefined
  if (workspaceFile) await page.clock.setFixedTime(new Date('2026-11-29T12:00:00.000Z'))
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', entry => {
    if (!['warning', 'error'].includes(entry.type())) return
    if (entry.location().url.startsWith(api + observationPath) && /status of (409|503)|net::ERR_(FAILED|CONNECTION_RESET)/.test(entry.text())) return
    diagnostics.push(entry.text())
  })
  await page.addInitScript(({ filterKey, persistedFilters }) => localStorage.setItem(filterKey, persistedFilters),
    { filterKey, persistedFilters })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === api && tracking && request.method() === 'GET' && url.pathname === trackingPath) return tracking.read(route)
    if (url.origin === api && tracking && request.method() === 'PUT' &&
        [trackingPath, workspaceSaveTrackingPath].includes(url.pathname)) return tracking.write(route, url.pathname)
    if (url.origin === api && request.method() === 'PUT' && writeObservation &&
        [observationPath, workspaceImportPath].includes(url.pathname)) return writeObservation(route, url)
    if (url.origin === api && request.method() === 'GET') {
      requests.push(url.pathname)
      if (url.pathname === '/home/overview') {
        if (nativeHome) return nativeHome.readOverview(route)
        if (workspaceFile) expect(request.headers()[expectedWorkspaceHeader]).toBe(workspaceFile)
        return route.fulfill({ headers: receipt, json: workspaceFile ? { ...overview, applications: [
          { record: application, card_missing: false, card_title: berlin },
        ] } : overview })
      }
      if (url.pathname === '/home/activity') {
        if (workspaceFile && url.searchParams.has('include_linked_jobs')) return route.fulfill({ headers: receipt, json: {
          events: [{ event_id: eventId, kind: 'application_recorded', occurred_at: occurred,
            card_key: cardKey, subject_key: `application_recorded:${applicationId}` }],
          recording_started_at: occurred, application_statuses: [{ ...application, event_id: eventId }],
        } })
        if (file) expect(request.headers()[expectedWorkspaceHeader]).toBe(file)
        return route.fulfill({ headers: receipt, json: { events: [], recording_started_at: null } })
      }
      if (url.pathname === '/posting/card') return route.fulfill({ headers: receipt, json: [] })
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
  await navigation.getByRole('button', { name: workspaceFile ? 'Activity' : 'Home', exact: true }).press('Enter')
  if (workspaceFile) {
    await page.getByRole('main').getByRole('button', { name: 'Open recorded application', exact: true }).press('Enter')
    const original = page.locator(`[data-home-record="application:${applicationId}"]`)
    await expect(original.getByRole('button', { name: 'View application activity', exact: true })).toBeFocused()
  }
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
  test(`Native Home discards a late unverified Market brief after confirming its overview at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const file = '7'.repeat(64)
    const otherFile = '8'.repeat(64)
    const copy = { ...latest, source: { ...latest.source, name: 'Different workspace source (DEMO)' } }
    const allowOverview = Promise.withResolvers()
    const copiedReadStarted = Promise.withResolvers()
    const allowCopy = Promise.withResolvers()
    const copySettled = Promise.withResolvers()
    const scopes = []
    const { brief, unexpected, diagnostics } = await openHome({ page, context, baseURL }, async route => {
      const requested = route.request().headers()[expectedWorkspaceHeader]
      scopes.push(requested)
      if (scopes.length === 1) {
        copiedReadStarted.resolve()
        await allowCopy.promise
        try { await route.fulfill({ headers: workspaceProof(otherFile), json: copy }) }
        catch { /* The browser can cancel the retired read. */ }
        finally { copySettled.resolve() }
        return
      }
      return route.fulfill({ headers: workspaceProof(file), json: observation })
    }, undefined, undefined, undefined, {
      file,
      readOverview: async route => {
        await allowOverview.promise
        await route.fulfill({ headers: workspaceProof(file), json: overview })
      },
    })
    const read = brief.getByRole('button', { name: 'Read market brief', exact: true })
    try {
      await read.press('Enter')
      await copiedReadStarted.promise
      await expect(brief.getByRole('status')).toContainText('Reading market brief')
      allowOverview.resolve()
      await expect(page.getByRole('textbox', { name: 'Task title', exact: true })).toBeVisible()
    } finally {
      allowOverview.resolve()
      allowCopy.resolve()
    }
    await copySettled.promise
    await page.evaluate(async () => {
      for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame)
    })
    await expect(brief.getByRole('link', { name: copy.source.name, exact: true })).toHaveCount(0)
    await expect(brief.locator('time')).toHaveCount(0)
    await expect(read).toBeFocused()

    await brief.getByRole('button', { name: 'Open observation in Market', exact: true }).press('Enter')
    const explorer = await expectFilteredMarket(page, cohort)
    const marketBrief = explorer.getByRole('region', { name: 'Market brief', exact: true })
    await expect(marketBrief.getByRole('heading')).toBeFocused()
    await expect(marketBrief.getByText(/The Market observation changed since Home/)).toHaveCount(0)
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Home', exact: true }).press('Enter')
    await expect(page.getByRole('textbox', { name: 'Task title', exact: true })).toBeVisible()
    await read.press('Enter')
    await expectWholeBatch(brief)
    await expect(brief.getByRole('button', { name: 'Refresh market brief', exact: true })).toBeFocused()
    expect(scopes).toEqual([undefined, file, file])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })

  test(`NS-08/12 Home Market brief keeps the original verified workspace at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const file = '7'.repeat(64)
    const copyFile = '8'.repeat(64)
    const copiedTitle = 'Kopierte Stelle mit gleicher Kennung in einer anderen Arbeitsumgebung (DEMO)'
    const copiedSource = { ...latest.source, name: 'Quelle aus einem anderen Arbeitsbereich (DEMO)', url: `${source}/copy` }
    const copy = { ...latest, source: copiedSource, jobs: [job('berlin', copiedTitle, 'current')] }
    let useCopy = true
    const scopes = []
    const { brief, reads, unexpected, diagnostics } = await openHome({ page, context, baseURL }, route => {
      const requested = route.request().headers()[expectedWorkspaceHeader]
      scopes.push(requested)
      if (useCopy && width === 1440 && requested === file) {
        return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
      }
      const headers = useCopy && scopes.length === 3 ? undefined : workspaceProof(useCopy ? copyFile : file)
      return route.fulfill({ headers, json: useCopy ? copy : observation })
    }, file)
    const main = page.getByRole('main')
    const noCopiedFacts = async () => {
      await expect(main.getByText(updatedCohort, { exact: false })).toHaveCount(0)
      await expect(main.getByText(copiedTitle, { exact: true })).toHaveCount(0)
      await expect(main.getByRole('link', { name: copiedSource.name, exact: true })).toHaveCount(0)
    }
    const alert = brief.getByRole('alert')
    const retryBrief = brief.getByRole('button', { name: 'Retry market brief', exact: true })
    expect(reads(observationPath)).toHaveLength(0)
    await brief.getByRole('button', { name: 'Read market brief', exact: true }).press('Enter')
    await expect(alert).toContainText(/original workspace/i)
    await expect(brief.locator('time')).toHaveCount(0)
    await noCopiedFacts()
    expect(scopes).toEqual([file])

    useCopy = false
    await retryBrief.press('Enter')
    await expectWholeBatch(brief)
    await expect(alert).toHaveCount(0)
    await expect(brief.getByText('2 more than the previous period.', { exact: true })).toBeVisible()
    useCopy = true
    await brief.getByRole('button', { name: 'Refresh market brief', exact: true }).press('Enter')
    await expect(alert).toContainText(/original workspace/i)
    await expect(alert).toContainText('The last loaded batch is still available.')
    await expectWholeBatch(brief)
    await noCopiedFacts()
    expect(scopes).toEqual([file, file, file])

    useCopy = false
    await retryBrief.press('Enter')
    await expect(alert).toHaveCount(0)
    await expectWholeBatch(brief)
    useCopy = true
    await brief.getByRole('button', { name: 'Open observation in Market', exact: true }).press('Enter')
    const explorer = page.locator('.market-evidence')
    await expect(explorer.getByRole('alert')).toContainText(/original workspace/i)
    await expect(explorer.getByRole('list', { name: 'Observed job results', exact: true })).toHaveCount(0)
    await expect(explorer.getByText('Explore observed jobs', { exact: true })).toBeFocused()
    await noCopiedFacts()
    expect(scopes).toEqual(Array(5).fill(file))

    useCopy = false
    await explorer.getByRole('button', { name: 'Retry observation read', exact: true }).press('Enter')
    await expectFilteredMarket(page, cohort)
    await expect(explorer.getByRole('heading', { name: 'Market brief', exact: true })).toBeFocused()
    await expect(explorer.getByRole('region', { name: 'Market brief', exact: true })
      .getByRole('link', { name: observation.source.name, exact: true })).toHaveAttribute('href', observation.source.url)
    await expect(explorer.getByRole('alert')).toHaveCount(0)
    await noCopiedFacts()
    expect(scopes).toEqual(Array(6).fill(file))
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })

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

for (const width of [1440, 900]) {
  test(`NS-08 a verified Market observation import needs the original file and batch at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const file = '2'.repeat(64)
    const copyFile = '3'.repeat(64)
    const initial = width === 1440 ? observation : null
    const initialDigest = initial?.file_sha256 ?? 'empty'
    const importedCohort = 'Für diesen Import vorgesehene Stellenbeobachtung (DEMO)'
    const importedSource = { ...observation.source, name: 'Verifizierter Import der Originalumgebung (DEMO)', url: `${source}/import` }
    const uploaded = {
      schema_version: 1, observed_on: '2026-11-29', source: importedSource,
      cohort: { ...observation.cohort, label: importedCohort }, previous: observation.previous, current: observation.current,
      jobs: observation.jobs.map(({ card_key: _, period: _period, ...job }) => job),
    }
    const bytes = Buffer.from(`${JSON.stringify(uploaded, null, 2)}\n`)
    const digest = createHash('sha256').update(bytes).digest('hex')
    const imported = { ...observation, source: importedSource, cohort: uploaded.cohort, file_sha256: digest }
    const copiedBatch = structuredClone(imported)
    const requests = []
    const writeEffects = []
    let active = 'original'
    let current = initial
    const { brief, unexpected, diagnostics } = await openHome({ page, context, baseURL }, route => {
      const scope = route.request().headers()[expectedWorkspaceHeader]
      requests.push({ method: 'GET', scope })
      const batch = active === 'original' ? current : copiedBatch
      return route.fulfill({ headers: workspaceProof(active === 'original' ? file : copyFile), json: batch })
    }, file, (route, url) => {
      const request = route.request()
      const scope = request.headers()[expectedWorkspaceHeader]
      const expectedBatch = url.searchParams.get('expected_file_sha256')
      requests.push({ method: 'PUT', path: url.pathname, scope, expectedBatch, content: request.postDataBuffer() })
      if (url.pathname === workspaceImportPath && active === 'copy') {
        return route.fulfill({ status: 409, json: { detail: { code: 'market.observation_workspace_changed' } } })
      }
      if (url.pathname === workspaceImportPath && expectedBatch !== (current?.file_sha256 ?? 'empty')) {
        return route.fulfill({ status: 409, json: { detail: { code: 'market.observation_changed' } } })
      }
      writeEffects.push(active)
      if (active === 'original') current = imported
      if (width === 1440) return route.abort('connectionreset')
      return route.fulfill({ headers: workspaceProof(file), json: { ...imported, file_sha256: '9'.repeat(64) } })
    })
    await brief.getByRole('button', { name: 'Read market brief', exact: true }).press('Enter')
    if (initial) await expectWholeBatch(brief)
    else await expect(brief.getByText('No saved observation batch.', { exact: true })).toBeVisible()
    await brief.getByRole('button', { name: 'Open observation in Market', exact: true }).press('Enter')
    const explorer = page.locator('.market-evidence')
    if (initial) await expectFilteredMarket(page, cohort)
    else await expect(explorer.getByText(/Import a dated batch of job observations/)).toBeVisible()
    const upload = explorer.getByLabel('Observation file', { exact: true })
    const submit = explorer.getByRole('button', { name: 'Import observations', exact: true })
    const refresh = explorer.getByRole('button', { name: 'Refresh observations', exact: true })
    const alert = explorer.getByRole('alert')
    const selectedFile = /original-observations\.json$/
    await upload.setInputFiles({ name: 'original-observations.json', mimeType: 'application/json', buffer: bytes })
    await expect(submit).toBeEnabled()

    active = 'copy'
    await submit.press('Enter')
    await expect(alert).toContainText(/original workspace/i)
    await expect(upload).toHaveValue(selectedFile)
    await expect(submit).toBeDisabled()
    expect(writeEffects).toEqual([])
    expect(current).toBe(initial)
    active = 'original'
    await refresh.press('Enter')
    await expect(alert).toHaveCount(0)
    await expect(upload).toHaveValue(selectedFile)
    await expect(submit).toBeEnabled()
    expect(requests.filter(request => request.method === 'PUT')).toHaveLength(1)

    current = latest
    await submit.press('Enter')
    await expect(alert).toContainText(/observation.*changed/i)
    await expect(upload).toHaveValue(selectedFile)
    await expect(submit).toBeDisabled()
    await expect(explorer.getByText(updatedCohort, { exact: false })).toHaveCount(0)
    expect(writeEffects).toEqual([])
    await refresh.press('Enter')
    await expectFilteredMarket(page, updatedCohort)
    await expect(upload).toHaveValue(selectedFile)
    await expect(submit).toBeEnabled()
    expect(requests.filter(request => request.method === 'PUT')).toHaveLength(2)

    await submit.press('Enter')
    await expect(alert).toContainText('Could not confirm the import. Refresh the saved observation before importing again.')
    await expect(upload).toHaveValue(selectedFile)
    await expect(submit).toBeDisabled()
    await expect(explorer.getByText('Saved observation confirmed.', { exact: true })).toHaveCount(0)
    expect(writeEffects).toEqual(['original'])
    await expect(explorer.getByText(importedCohort, { exact: false })).toHaveCount(0)

    active = 'copy'
    await refresh.press('Enter')
    await expect(alert).toContainText(/original workspace/i)
    await expect(upload).toHaveValue(selectedFile)
    await expect(submit).toBeDisabled()
    await expect(explorer.getByText(importedCohort, { exact: false })).toHaveCount(0)
    expect(requests.filter(request => request.method === 'PUT')).toHaveLength(3)

    active = 'original'
    await refresh.press('Enter')
    await expect(explorer.getByText('Saved observation confirmed.', { exact: true })).toBeVisible()
    await expectFilteredMarket(page, importedCohort)
    await expect(explorer.getByRole('link', { name: importedSource.name, exact: true })).toHaveAttribute('href', importedSource.url)
    await expect(upload).toHaveValue('')
    await expect(submit).toBeDisabled()
    await expect(alert).toHaveCount(0)
    expect(writeEffects).toEqual(['original'])
    expect(requests).toEqual([
      { method: 'GET', scope: file }, { method: 'GET', scope: file },
      { method: 'PUT', path: workspaceImportPath, scope: file, expectedBatch: initialDigest, content: bytes },
      { method: 'GET', scope: file },
      { method: 'PUT', path: workspaceImportPath, scope: file, expectedBatch: initialDigest, content: bytes },
      { method: 'GET', scope: file },
      { method: 'PUT', path: workspaceImportPath, scope: file, expectedBatch: latest.file_sha256, content: bytes },
      { method: 'GET', scope: file }, { method: 'GET', scope: file },
    ])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`NS-13 verified Market tracking reads and recovers changes only in its original workspace at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const file = '4'.repeat(64)
    const copyFile = '5'.repeat(64)
    const saveConditions = width === 1440
    const batch = { ...observation, source: { ...observation.source, posting_id_namespace: 'demo-mobility-postings' } }
    const initial = { settings: { revision: 3, state: 'active', conditions: { region: null, role: null },
      source: batch.source, cohort: batch.cohort }, comparison: null,
    latest: { file_sha256: batch.file_sha256, observed_on: batch.observed_on, imported_at: batch.imported_at } }
    const copiedSource = { ...batch.source, name: 'Fremde Quelle für die Beobachtungsverfolgung (DEMO)', url: `${source}/copied-tracking` }
    const copiedCohort = 'Verfolgung aus der anderen Arbeitsumgebung (DEMO)'
    const copied = { ...initial, settings: { ...initial.settings, source: copiedSource, cohort: { ...batch.cohort, label: copiedCohort } } }
    const choice = saveConditions ? { state: 'active', conditions: { region: 'DE-BE', role: 'Werkstudent' } }
      : { state: 'paused', conditions: { region: null, role: null } }
    const observationScopes = []
    const snapshotReads = []
    const writes = []
    const writeEffects = []
    let useCopy = false
    let current = initial
    let copiedConfirmation = false
    const tracking = {
      read: route => {
        const expected = route.request().headers()[expectedWorkspaceHeader]
        snapshotReads.push(expected)
        if (useCopy && saveConditions && !copiedConfirmation && expected === file) {
          return route.fulfill({ status: 409, json: { detail: { code: 'market.tracking_workspace_changed' } } })
        }
        return route.fulfill({ headers: workspaceProof(useCopy ? copyFile : file),
          json: useCopy ? (copiedConfirmation ? current : copied) : current })
      },
      write: (route, path) => {
        const request = route.request()
        const expected = request.headers()[expectedWorkspaceHeader]
        const body = request.postDataJSON()
        writes.push({ path, file: expected, body })
        if (useCopy && path === workspaceSaveTrackingPath) {
          return route.fulfill({ status: 409, json: { detail: { code: 'market.tracking_workspace_changed' } } })
        }
        writeEffects.push(useCopy ? 'copy' : 'original')
        if (!useCopy) current = { ...current, settings: { ...current.settings, state: body.state,
          conditions: body.conditions, revision: body.expected_revision + 1 } }
        return writeEffects.length === 1 ? route.abort('connectionreset')
          : route.fulfill({ headers: workspaceProof(file), json: current })
      },
    }
    const { brief, unexpected, diagnostics } = await openHome({ page, context, baseURL }, route => {
      observationScopes.push(route.request().headers()[expectedWorkspaceHeader])
      return route.fulfill({ headers: workspaceProof(useCopy ? copyFile : file), json: batch })
    }, file, undefined, tracking)
    await brief.getByRole('button', { name: 'Read market brief', exact: true }).press('Enter')
    await expectWholeBatch(brief)
    await brief.getByRole('button', { name: 'Open observation in Market', exact: true }).press('Enter')
    const explorer = await expectFilteredMarket(page, cohort)
    const panel = explorer.locator('.market-tracking')
    const summary = panel.getByText('Observation tracking', { exact: true })
    const noCopiedTracking = async () => {
      await expect(panel.getByText(copiedCohort, { exact: false })).toHaveCount(0)
      await expect(panel.getByRole('link', { name: copiedSource.name, exact: true })).toHaveCount(0)
    }
    useCopy = true
    await summary.press('Enter')
    await expect(panel.getByRole('alert')).toBeVisible()
    await noCopiedTracking()
    expect(snapshotReads).toEqual([file])

    useCopy = false
    await panel.getByRole('button', { name: 'Retry loading tracking', exact: true }).press('Enter')
    await expect(panel.getByRole('link', { name: batch.source.name, exact: true })).toHaveAttribute('href', batch.source.url)
    await expect(panel.getByText(/Tracking active/)).toBeVisible()
    await expect(panel.getByRole('heading', { name: 'All roles · All regions', exact: true })).toBeVisible()
    await expect(panel.getByRole('alert')).toHaveCount(0)
    expect(snapshotReads).toEqual([file, file])
    expect(writes).toEqual([])

    useCopy = true
    await panel.getByRole('button', { name: saveConditions ? 'Save tracking conditions' : 'Pause tracking', exact: true }).press('Enter')
    const retained = panel.getByText(saveConditions ? 'Retained change · Werkstudent · Berlin · active'
      : 'Retained change · All roles · All regions · paused', { exact: true })
    const read = panel.getByRole('button', { name: 'Read saved tracking', exact: true })
    const apply = panel.getByRole('button', { name: 'Apply retained tracking change', exact: true })
    await expect(panel.getByRole('alert')).toContainText(/original workspace/i)
    await expect(retained).toBeVisible()
    await expect(apply).toHaveCount(0)
    expect(writeEffects).toEqual([])
    expect(current).toBe(initial)

    if (saveConditions) {
      await explorer.getByRole('button', { name: 'Refresh observations', exact: true }).press('Enter')
      await expect(explorer.getByRole('alert')).toContainText(/original workspace/i)
      await expect(panel).toBeHidden()
      await expect(retained).toHaveCount(1)
      expect(snapshotReads).toEqual([file, file])
      useCopy = false
      await explorer.getByRole('button', { name: 'Retry observation read', exact: true }).press('Enter')
      await expectFilteredMarket(page, cohort)
      await expect(retained).toBeVisible()
      await expect.poll(() => snapshotReads).toEqual([file, file, file])
      await expect(read).toBeEnabled()
      expect(writes).toHaveLength(1)
    }
    useCopy = false
    await read.press('Enter')
    await expect(apply).toBeEnabled()
    await expect(retained).toBeVisible()
    expect(writes).toHaveLength(1)
    await apply.press('Enter')
    await expect(panel.getByRole('alert')).toContainText('Could not confirm the tracking change.')
    await expect(retained).toBeVisible()
    expect(writeEffects).toEqual(['original'])
    const save = { path: workspaceSaveTrackingPath, file, body: { ...choice, expected_revision: 3 } }
    expect(writes).toEqual([save, save])

    useCopy = true
    copiedConfirmation = true
    await read.press('Enter')
    await expect(panel.getByRole('alert')).toBeVisible()
    await expect(retained).toBeVisible()
    await expect(apply).toBeDisabled()
    const confirmed = panel.getByText('Saved tracking matches your pending change.', { exact: true })
    await expect(confirmed).toHaveCount(0)
    expect(writes).toHaveLength(2)

    useCopy = false
    await read.press('Enter')
    await expect(confirmed).toBeVisible()
    await expect(summary).toBeFocused()
    await expect(retained).toHaveCount(0)
    await expect(panel.getByRole('heading', { name: saveConditions ? 'Werkstudent · Berlin' : 'All roles · All regions', exact: true })).toBeVisible()
    await expect(panel.getByRole('alert')).toHaveCount(0)
    expect(snapshotReads).toEqual(Array(saveConditions ? 6 : 5).fill(file))
    expect(observationScopes).toEqual(Array(saveConditions ? 4 : 2).fill(file))
    expect(writes).toHaveLength(2)
    expect(writeEffects).toEqual(['original'])
    if (!saveConditions) {
      await panel.getByRole('button', { name: 'Resume tracking', exact: true }).press('Enter')
      await expect(panel.getByText('Tracking resumed.', { exact: true })).toBeVisible()
      expect(writes[2]).toEqual({ path: workspaceSaveTrackingPath, file, body: { ...choice, state: 'active', expected_revision: 4 } })
      expect(writeEffects).toEqual(['original', 'original'])
    }
    await noCopiedTracking()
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
