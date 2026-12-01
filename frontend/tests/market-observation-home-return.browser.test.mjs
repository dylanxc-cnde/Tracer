import { expect, test as base } from '@playwright/test'
import { answerAppSettings } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const test = base.extend({ timezoneId: 'Europe/Berlin', locale: 'en-GB' })
const api = 'http://127.0.0.1:8000'
const path = '/market/observation'
const cardsPath = '/posting/card'
const eventsPath = '/home/events'
const now = '2026-11-29T11:00:00.000Z'
const source = 'https://observations.example.test'
const title = 'Werkstudentin für barrierefreie Fahrgastinformation und kommunale Verkehrsplanung in Berlin (DEMO)'
const otherTitle = 'Praktikum für regionale Infrastrukturentwicklung (DEMO)'
const company = 'Verkehrsforschungsgesellschaft (DEMO)'
const industry = 'Verkehr (DEMO)'
const place = 'Arbeitsstätte Berlin-Mitte (DEMO)'
const changedPlace = 'Andere Arbeitsstätte Berlin (DEMO)'
const cohort = 'Beobachtete studentische Verkehrs- und Mobilitätsstellen (DEMO)'
const cardKey = 'a0000000-0000-4000-8000-000000000061'
const posting = postingFixture('a0000000-0000-4000-8000-000000000062', title,
  { kind: 'url', url: `${source}/jobs/berlin` })
posting.details.identity.company_name = { value: company, origin: 'source' }
posting.details.role_content.domains = [{ value: 'Öffentliche Mobilität', origin: 'source' }]
const card = { card_key: cardKey, import_key: posting.importKey, schema_version: 1,
  created_at: now, posting: posting.details, posting_alias: null, user_notes: null, tags: [] }
const otherCard = { ...card, card_key: 'a0000000-0000-4000-8000-000000000063',
  import_key: 'a0000000-0000-4000-8000-000000000064', posting: { ...card.posting,
    identity: { ...card.posting.identity, position_title: { value: otherTitle, origin: 'source' } },
  } }
const observed = { source_posting_id: 'berlin', title, employer: company, role: 'Werkstudent',
  industry, region: 'DE-BE', work_mode: 'onsite', published_on: '2026-11-24', period: 'current',
  source_url: `${source}/jobs/berlin`, card_key: cardKey,
  workplace: { latitude: 52.5186, longitude: 13.4081, label: place, precision: 'worksite',
    source_url: `${source}/places/berlin` },
}
const observation = {
  file_sha256: 'a'.repeat(64), schema_version: 1, observed_on: '2026-11-29', imported_at: now, comparable: true,
  source: { name: 'Synthetisches Karriereportal (DEMO)', url: `${source}/bulletin`, reuse_basis: 'licensed',
    license_url: `${source}/license`, attribution: 'Synthetischer Verlag (DEMO)' },
  cohort: { label: cohort, method_version: 'documented-2026-11', country_code: 'DE' },
  previous: { start_on: '2026-11-15', end_before: '2026-11-22', complete: true },
  current: { start_on: '2026-11-22', end_before: '2026-11-29', complete: true },
  jobs: [observed, { ...observed, source_posting_id: 'hamburg', title: otherTitle, role: 'Praktikum', region: 'DE-HH',
    workplace: null, source_url: `${source}/jobs/hamburg`, card_key: null }],
}
const replacement = { ...observation, file_sha256: 'b'.repeat(64), observed_on: '2026-11-30',
  imported_at: '2026-11-30T10:10:00Z', jobs: [{ ...observed,
    workplace: { ...observed.workplace, latitude: 52.49, label: changedPlace, source_url: `${source}/places/changed-berlin` } }] }

async function openMarket({ page, context, baseURL }, state) {
  const requests = []
  const writes = []
  const events = []
  const unexpected = []
  const diagnostics = []
  await page.clock.setFixedTime(new Date(now))
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', entry => {
    if (!['warning', 'error'].includes(entry.type())) return
    if (entry.location().url === api + path && /status of 503/.test(entry.text())) return
    diagnostics.push(entry.text())
  })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === api) {
      const method = request.method()
      requests.push(`${method} ${url.pathname}`)
      if (method === 'GET') {
        if (url.pathname === cardsPath) return route.fulfill({ json: state.comparison ? [card, otherCard] : [card] })
        if (url.pathname === `${cardsPath}/${cardKey}`) return route.fulfill({ json: card })
        if (state.comparison && url.pathname === `${cardsPath}/${otherCard.card_key}`) return route.fulfill({ json: otherCard })
        if (state.comparison && [cardKey, otherCard.card_key].some(key => url.pathname === `/matching/card/${key}`)) {
          return route.fulfill({ json: { current_inputs: null, match: null, stale: false, stale_reasons: [] } })
        }
        if (url.pathname === path) {
          if (state.pending) await state.pending.promise
          return state.failed
            ? route.fulfill({ status: 503, json: { detail: 'Synthetic failure' } })
            : route.fulfill({ json: state.current })
        }
        if (url.pathname === '/home/overview') return route.fulfill({ json: {
          today: { tasks: [], completed_tasks: [], completed_count: 0, events: [] },
          upcoming: { tasks: [], events: events.map(event => ({ event, card_missing: false })) },
          your_search: { active: 0, awaiting_reply: 0, interviews: 0 },
          applications: [], recent_jobs: [{ card, application: null }], recent_activity: [],
          ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
        } })
        if (url.pathname === '/home/activity') return route.fulfill({ json: { events: [], recording_started_at: null } })
      }
      if (method === 'POST' && url.pathname === eventsPath) {
        const submitted = request.postDataJSON()
        writes.push({ path: url.pathname, body: submitted })
        const event = { ...submitted, created_at: now, revision: 0 }
        events.push(event)
        return route.fulfill({ status: 201, json: event })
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
  await nav.getByRole('button', { name: 'Market', exact: true }).press('Enter')
  const explorer = page.locator('.market-evidence')
  const summary = explorer.getByText('Explore observed jobs', { exact: true })
  await summary.press('Enter')
  return { explorer, summary, writes, unexpected, diagnostics,
    reads: () => requests.filter(request => request === `GET ${path}`).length }
}

const scopedJob = (area, jobTitle = title) => area.getByRole('article', { name: jobTitle, exact: true })
const filterKey = 'tracer.market.filters.v1'

for (const width of [1440, 900]) {
  test(`NS-13 returns from a Home action to the observed ${width === 900 ? 'map' : 'list'} at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const state = { current: observation, failed: false, pending: null }
    const { explorer, summary, writes, reads, diagnostics, unexpected } = await openMarket({ page, context, baseURL }, state)
    const filters = explorer.getByRole('group', { name: 'Observation filters', exact: true })
    const region = filters.getByRole('combobox', { name: 'Region', exact: true })
    const role = filters.getByRole('combobox', { name: 'Role', exact: true })
    const period = explorer.getByRole('combobox', { name: 'Publication period', exact: true })
    const industryFilter = filters.getByRole('button', { name: `Clear industry filter ${industry}`, exact: true })
    const list = explorer.getByRole('list', { name: 'Observed job results', exact: true })
    const row = scopedJob(list)
    const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
    const mapJob = scopedJob(selected.locator('..'))
    const dialog = page.getByRole('dialog')
    const back = page.getByRole('button', { name: 'Back to Market observation', exact: true })

    await region.selectOption('DE-BE')
    await role.selectOption('Werkstudent')
    await explorer.getByRole('button', { name: `${industry} 1`, exact: true }).press('Enter')
    await period.selectOption('all')
    await expect(row).toBeVisible()
    await expect(scopedJob(list, otherTitle)).toHaveCount(0)
    if (tablet) {
      await row.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
      await expect(mapJob.getByRole('link', { name: place, exact: true })).toBeVisible()
    }

    async function enterHome(action) {
      const origin = tablet ? mapJob : row
      await origin.getByRole('button', { name: 'Open saved Card', exact: true }).press('Enter')
      await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
      await dialog.getByRole('button', { name: action, exact: true }).press('Enter')
      await expect(dialog).toHaveCount(0)
      await expect(back).toBeVisible()
    }
    async function checkFilters() {
      await expect(region).toHaveValue('DE-BE')
      await expect(role).toHaveValue('Werkstudent')
      await expect(period).toHaveValue('all')
      await expect(industryFilter).toBeVisible()
      expect(await page.evaluate(key => localStorage.getItem(key), filterKey)).toBeNull()
    }
    async function cancelApplication() {
      await enterHome('Record application')
      const form = page.getByRole('form', { name: 'Record application', exact: true })
      const date = form.getByLabel('Application date', { exact: true })
      await expect(date).toBeFocused()
      await expect(form.getByText(/^Selected job:/)).toContainText(title)
      await date.fill('2026-11-28')
      await form.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
      await expect(form).toHaveCount(0)
      await expect(page.getByRole('heading', { name: 'Your search', exact: true })).toBeFocused()
      await expect(back).toBeVisible()
    }

    if (tablet) {
      await cancelApplication()
      expect(writes).toEqual([])
    } else {
      await enterHome('Plan follow-up')
      const form = page.getByRole('form', { name: 'Add event', exact: true })
      const eventTitle = form.getByLabel('Event title', { exact: true })
      await expect(eventTitle).toBeFocused()
      await expect(eventTitle).toHaveValue('Follow up')
      await expect(form.getByText(/^Selected job:/)).toContainText(title)
      await form.getByLabel('Starts (local time)', { exact: true }).fill('2026-12-01T11:30')
      await form.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
      await expect(form).toHaveCount(0)
      await expect(back).toBeVisible()
      expect(writes).toHaveLength(1)
      expect(writes[0]).toMatchObject({ path: eventsPath, body: { card_key: cardKey, title: 'Follow up',
        starts_at: '2026-12-01T10:30:00.000Z' } })
    }
    await back.press('Enter')
    await expect.poll(reads).toBe(2)
    await expect(tablet ? selected : row.locator('..')).toBeFocused()
    await checkFilters()
    if (tablet) await expect(mapJob.getByRole('link', { name: place, exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('returned-market-observation.png'), animations: 'disabled' })

    await cancelApplication()
    if (tablet) {
      state.current = replacement
      await back.press('Enter')
      await expect(summary).toBeFocused()
      await expect(explorer.getByText('The Market observation changed while you were away.', { exact: true })).toBeVisible()
      await expect(selected).toHaveCount(0)
      await expect(row.getByRole('link', { name: changedPlace, exact: true })).toBeVisible()
      await expect(row.getByRole('link', { name: place, exact: true })).toHaveCount(0)
      expect(reads()).toBe(3)
    } else {
      state.failed = true
      state.pending = Promise.withResolvers()
      const file = explorer.getByLabel('Observation file', { exact: true })
      try {
        await back.press('Enter')
        await expect.poll(reads).toBe(3)
        await expect(summary).toBeFocused()
        await file.focus()
      } finally {
        state.pending.resolve()
      }
      await expect(explorer.getByRole('alert')).toContainText('The last loaded batch is still available.')
      await expect(row).toBeVisible()
      await expect(file).toBeFocused()
      state.failed = false
      state.pending = null
      await explorer.getByRole('button', { name: 'Retry observation read', exact: true }).press('Enter')
      await expect.poll(reads).toBe(4)
      await expect(explorer.getByRole('alert')).toHaveCount(0)
      await expect(explorer.getByRole('button', { name: 'Refresh observations', exact: true })).toBeFocused()
      await expect(row).toBeVisible()
    }
    await checkFilters()
    expect(writes).toHaveLength(tablet ? 0 : 1)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('NS-13 returns from the other compared Card to the originating observation', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const { explorer, writes, reads, diagnostics, unexpected } = await openMarket(
    { page, context, baseURL }, { current: observation, comparison: true },
  )
  const region = explorer.getByRole('combobox', { name: 'Region', exact: true })
  const row = scopedJob(explorer.getByRole('list', { name: 'Observed job results', exact: true }))
  await region.selectOption('DE-BE')
  await row.getByRole('button', { name: 'Open saved Card', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Compare with a saved job', exact: true }).press('Enter')
  await page.getByRole('combobox', { name: 'Other saved job', exact: true }).selectOption(otherCard.card_key)
  await page.getByRole('button', { name: 'Compare selected jobs', exact: true }).press('Enter')
  const comparison = page.getByRole('region', { name: 'Saved match comparison', exact: true })
  const other = scopedJob(comparison, otherTitle)
  await other.getByRole('button', { name: 'Plan follow-up', exact: true }).press('Enter')
  const form = page.getByRole('form', { name: 'Add event', exact: true })
  await expect(form.getByText(/^Selected job:/)).toContainText(otherTitle)
  await form.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
  await expect(form).toHaveCount(0)
  await page.getByRole('button', { name: 'Back to Market observation', exact: true }).press('Enter')
  await expect(row.locator('..')).toBeFocused()
  await expect(region).toHaveValue('DE-BE')
  await expect(comparison).toHaveCount(0)
  expect(reads()).toBe(2)
  expect(writes).toEqual([])
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})
