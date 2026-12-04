import { expect, test } from '@playwright/test'
import { answerAppSettings, openStartPage } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const api = 'http://127.0.0.1:8000'
const batchPath = '/market/observation'
const cardsPath = '/posting/card'
const source = 'https://workspaces.example.test'
const title = 'Werkstudentin für kommunale Mobilitätsplanung (DEMO)'
const employer = 'Berliner Infrastrukturgesellschaft (DEMO)'
const copiedEmployer = 'Gleichschlüssige Kopie aus fremder Umgebung (DEMO)'
const originalNote = 'Geprüfte Notiz der ursprünglichen Karte (DEMO)'
const now = '2026-11-29T12:00:00.000Z'
const cardKey = 'b0000000-0000-4000-8000-000000000071'
const detailPath = `${cardsPath}/${cardKey}`
const originPath = `${batchPath}/card-origin/${cardKey}`
const original = 'c'.repeat(64)
const copy = 'd'.repeat(64)
const requestHeader = 'tracer-expected-card-edit-workspace-file'
const receiptHeader = 'Tracer-Card-Edit-Workspace-File'
const scoped = (json, file = original) => ({
  json, headers: { [receiptHeader]: file, 'Access-Control-Expose-Headers': receiptHeader },
})
const posting = postingFixture('b0000000-0000-4000-8000-000000000072', title, { kind: 'url', url: `${source}/posting` })
posting.details.identity.company_name = { value: employer, origin: 'source' }
const card = { card_key: cardKey, import_key: posting.importKey, schema_version: 1, created_at: now,
  posting: posting.details, posting_alias: null, user_notes: originalNote, tags: [], revision: 0 }
const workplace = { label: 'Arbeitsstätte Berlin (DEMO)', precision: 'worksite', latitude: 52.5186,
  longitude: 13.4081, source_url: `${source}/berlin` }
const job = { source_posting_id: 'berlin-job', title, employer, role: 'Werkstudent', industry: 'Verkehr',
  region: 'DE-BE', work_mode: 'hybrid', workplace, published_on: '2026-11-24', period: 'current', card_key: cardKey,
  source_url: `${source}/posting`, source_record_url: `${source}/records/berlin-job` }
const batch = { file_sha256: 'a'.repeat(64), schema_version: 1, observed_on: '2026-11-29', imported_at: now, comparable: true,
  source: { name: 'Beobachtungen (DEMO)', url: `${source}/bulletin`, reuse_basis: 'licensed',
    license_url: `${source}/license`, attribution: 'Synthetischer Verlag (DEMO)' },
  cohort: { label: 'Studentische Mobilitätsstellen (DEMO)', method_version: 'documented-2026-11', country_code: 'DE' },
  previous: { start_on: '2026-11-15', end_before: '2026-11-22', complete: true },
  current: { start_on: '2026-11-22', end_before: '2026-11-29', complete: true }, jobs: [job] }
const origin = { file_sha256: batch.file_sha256, posting_id: job.source_posting_id, card_key: cardKey }
const home = { today: { tasks: [], completed_tasks: [], completed_count: 0, events: [] },
  upcoming: { tasks: [], events: [] }, your_search: { active: 0, awaiting_reply: 0, interviews: 0 },
  applications: [], recent_jobs: [], recent_activity: [],
  ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] } }

async function mockCardOrigin({ page, context, baseURL }) {
  const scopes = { card: [], origin: [], batch: [] }
  const unexpected = []
  const diagnostics = []
  await page.clock.setFixedTime(new Date(now))
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', entry => {
    if (['warning', 'error'].includes(entry.type())) diagnostics.push(entry.text())
  })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const scope = request.headers()[requestHeader]
    if (url.origin === api && request.method() === 'GET') {
      if (url.pathname === cardsPath) return route.fulfill(scoped([card]))
      if (url.pathname === detailPath) {
        scopes.card.push(scope)
        return route.fulfill(scoped(card))
      }
      if (url.pathname === originPath) {
        scopes.origin.push(scope)
        return route.fulfill(scoped(origin, scopes.origin.length === 1 ? copy : original))
      }
      if (url.pathname === batchPath) {
        if (scopes.origin.length === 0) return route.fulfill({ json: batch })
        scopes.batch.push(scope)
        return scopes.batch.length === 1
          ? route.fulfill(scoped({ ...batch, jobs: [{ ...job, employer: copiedEmployer }] }, copy))
          : route.fulfill(scoped(batch))
      }
      if (url.pathname === '/posting/watchlist') return route.fulfill({ json: [{
        card_key: cardKey, watch_id: 'b0000000-0000-4000-8000-000000000073', watched_at: now,
      }] })
      if (url.pathname === '/search') return route.fulfill({ json: { results: [{
        type: 'job', source: 'Card library', title, snippet: employer, target: { kind: 'card', id: cardKey }, card_missing: false,
      }], has_more: false } })
      if (url.pathname === '/home/overview') return route.fulfill(scoped(home))
      if (url.pathname === '/home/activity') return route.fulfill(scoped({ events: [], recording_started_at: null }))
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
  await openStartPage(page, 'Import posting')
  return { nav: page.getByRole('navigation', { name: 'Main navigation' }), scopes, unexpected, diagnostics }
}

async function openExistingCard(page, nav, entry) {
  if (entry === 'Library') {
    await nav.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${title} at ${employer}`, exact: true }).press('Enter')
  } else if (entry === 'Watchlist') {
    await nav.getByRole('button', { name: 'Market', exact: true }).press('Enter')
    const reference = page.getByRole('combobox', { name: 'Reference saved job', exact: true })
    await expect(reference.getByRole('option', { name: `${title} · ${employer}`, exact: true })).toHaveCount(1)
    await page.getByText('Watchlist', { exact: true }).press('Enter')
    await page.getByRole('list', { name: 'Watched jobs', exact: true }).getByRole('button', { name: /^View saved job:/ }).press('Enter')
  } else {
    const search = page.getByRole('combobox', { name: 'Search jobs and activity', exact: true })
    await search.fill('Mobilitätsplanung')
    await page.getByRole('listbox', { name: 'Search results', exact: true }).getByRole('option').filter({ hasText: title }).click()
  }
  return page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
}

for (const width of [1440, 900]) {
  for (const entry of ['Library', 'Watchlist', 'Global Search']) {
    test(`R052-13/14 ${entry} keeps the original Market Card workspace at ${width}×1000`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height: 1000 })
      if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
      const { nav, scopes, unexpected, diagnostics } = await mockCardOrigin({ page, context, baseURL })
      const dialog = await openExistingCard(page, nav, entry)
      const open = dialog.getByRole('button', { name: 'Open Market observation', exact: true })
      await expect(open).toBeVisible()
      await open.press('Enter')
      const retryOrigin = dialog.getByRole('button', { name: 'Retry Market observation', exact: true })
      await expect(dialog.getByRole('alert')).toHaveText('Open the original data file, then try again.')
      await expect(retryOrigin).toBeFocused()
      expect(scopes.origin).toEqual([original])
      expect(scopes.batch).toEqual([])
      expect(scopes.card).toEqual([entry === 'Global Search' ? undefined : original])
      await retryOrigin.press('Enter')
      await expect(dialog).toHaveCount(0)

      const explorer = page.locator('.market-evidence')
      const observed = explorer.getByRole('list', { name: 'Observed job results', exact: true })
        .getByRole('article', { name: title, exact: true })
      await expect(explorer.getByRole('alert')).toContainText('Open the original data file')
      await expect(explorer.getByText(copiedEmployer, { exact: true })).toHaveCount(0)
      await explorer.getByRole('button', { name: 'Retry observation read', exact: true }).press('Enter')
      await expect(observed.locator('..')).toBeFocused()
      await expect(observed.getByRole('link', { name: 'View observation source', exact: true })).toHaveAttribute('href', job.source_record_url)
      expect(scopes.origin).toEqual([original, original])
      expect(scopes.batch).toEqual([original, original])

      if (entry === 'Library') {
        await observed.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
        const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
        const selectedJob = selected.locator('..').getByRole('article', { name: title, exact: true })
        const locationLink = selectedJob.getByRole('link', { name: workplace.label, exact: true })
        await expect(locationLink).toHaveAttribute('href', workplace.source_url)
        await selectedJob.getByRole('button', { name: 'Open saved Card', exact: true }).press('Enter')
        await dialog.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
        const form = page.getByRole('form', { name: 'Record application', exact: true })
        await expect(form.getByText(/^Selected job:/)).toContainText(title)
        await form.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
        await page.getByRole('button', { name: 'Back to Market observation', exact: true }).press('Enter')
        await expect(selected).toBeFocused()
        await expect(locationLink).toHaveAttribute('href', workplace.source_url)
        const back = page.getByRole('button', { name: 'Back to saved Card', exact: true })
        await expect(back).toBeInViewport({ ratio: 1 })
        await back.press('Enter')
        await expect(nav.getByRole('button', { name: 'Card library', exact: true })).toHaveAttribute('aria-current', 'page')
        await expect(dialog.getByText(originalNote, { exact: true })).toBeVisible()
        const edit = dialog.getByRole('button', { name: 'Edit card', exact: true })
        await expect(edit).toBeFocused()
        await edit.press('Enter')
        await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
        await dialog.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
        expect(scopes.card).toEqual([original, original, original])
        expect(scopes.batch).toEqual([original, original, original])
      }

      expect(unexpected).toEqual([])
      expect(diagnostics).toEqual([])
    })
  }
}
