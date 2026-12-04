import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { answerAppSettings } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const api = 'http://127.0.0.1:8000'
const observationsPath = '/market/observation'
const trackingPath = `${observationsPath}/tracking`
const source = 'https://public-observations.example.test'
const role = 'Werkstudentin für barrierefreie Mobilitätsdaten und Verkehrsmodellierung (DEMO)'
const title = 'Werkstudentin für barrierefreie Fahrgastinformation und regionale Schienenverkehrsplanung in Berlin (DEMO)'
const cardKey = 'a0000000-0000-4000-8000-000000000021'
const cardPath = `/posting/card/${cardKey}`
const baseline = { file_sha256: 'a'.repeat(64), observed_on: '2026-11-23', imported_at: '2026-11-23T13:00:00Z' }
const latest = { file_sha256: 'b'.repeat(64), observed_on: '2026-11-28', imported_at: '2026-11-28T13:00:00Z' }
const marketSource = {
  name: 'Synthetisches Karriereportal (DEMO)', url: `${source}/feed`, reuse_basis: 'licensed', license_url: `${source}/license`,
  attribution: 'Synthetische Beobachtungen (DEMO)', posting_id_namespace: 'campus-transport',
}
const cohort = { label: 'Studentische Verkehrsstellen (DEMO)', method_version: 'documented-2026-11', country_code: 'DE' }
const conditions = { region: 'DE-BE', role }
const aJob = (id, name, facts = {}) => ({ source_posting_id: id, title: name, employer: null, role, industry: null,
  source_url: `${source}/jobs/${id}`, published_on: '2026-11-26', region: 'DE-BE', work_mode: null, workplace: null,
  card_key: null, period: 'current', ...facts })
const changes = [
  { kind: 'new', job: aJob('new-job', title, { card_key: cardKey }), changed_fields: [], prior_observation: null, previous_published_on: null },
  { kind: 'changed', job: aJob('changed-job', 'Neue Arbeitgeberangabe (DEMO)'), changed_fields: ['employer'], prior_observation: baseline, previous_published_on: '2026-11-20' },
  { kind: 'reposted', job: aJob('reposted-job', 'Erneut veröffentlichtes Praktikum (DEMO)'), changed_fields: ['published_on'], prior_observation: baseline, previous_published_on: '2026-11-21' },
]
const comparison = { previous: baseline, current: latest, changes }
const batch = (ref, jobRows, values = {}) => ({ schema_version: 1, ...ref, source: marketSource, cohort, comparable: true,
  previous: { start_on: '2026-11-14', end_before: '2026-11-21', complete: true },
  current: { start_on: '2026-11-21', end_before: '2026-11-28', complete: true }, jobs: jobRows, ...values })
const initial = batch(baseline, [aJob('prior', 'Frühere Beobachtung (DEMO)', { published_on: '2026-11-22' })])
const update = batch(latest, changes.map(item => item.job))
const fixture = postingFixture('a0000000-0000-4000-8000-000000000022', title, { kind: 'text', text: title, source_url: null })
const card = { card_key: cardKey, import_key: fixture.importKey, schema_version: 1, created_at: latest.imported_at,
  posting: fixture.details, posting_alias: null, user_notes: null, tags: [] }
const empty = { settings: null, latest: null, comparison: null }
const settings = (revision, state, currentConditions = conditions) => ({ revision, state, conditions: currentConditions, source: marketSource, cohort })

async function mockMarket({ page, context, baseURL }, options) {
  const writes = []
  const reads = []
  const unexpected = []
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type())) diagnostics.push(message.text())
  })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === api) {
      const handler = options.routes?.[`${request.method()} ${url.pathname}`]
      if (handler) return handler(route, request, url)
      if (request.method() === 'GET') {
        reads.push(url.pathname)
        if (url.pathname === '/posting/card') return route.fulfill({ json: [card] })
        if (url.pathname === cardPath) return options.readCard ? options.readCard(route) : route.fulfill({ json: card })
        if (url.pathname === observationsPath) return options.readObservation ? options.readObservation(route) : route.fulfill({ json: options.observation })
        if (url.pathname === trackingPath) return route.fulfill({ json: options.tracking })
      }
      if (request.method() === 'PUT' && url.pathname === observationsPath) {
        writes.push({ path: url.pathname, body: request.postDataJSON() })
        options.importObservation()
        return route.fulfill({ json: options.observation })
      }
      if (request.method() === 'PUT' && url.pathname === trackingPath) {
        const body = request.postDataJSON()
        writes.push({ path: url.pathname, body })
        return options.saveTracking(route, body)
      }
    }
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) return route.continue()
    unexpected.push(`${request.method()} ${request.url()}`)
    return route.abort('blockedbyclient')
  })
  await context.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') return socket.connectToServer()
    unexpected.push(`WebSocket ${socket.url()}`)
    socket.close()
  })
  await answerAppSettings(context, { emptyHome: true })
  return { writes, reads, unexpected, diagnostics }
}

async function openTracking(page, { enter = true } = {}) {
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Market', exact: true }).press('Enter')
  const explorer = page.locator('.market-evidence')
  await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
  const panel = explorer.locator('.market-tracking')
  if (enter) await panel.getByText('Observation tracking', { exact: true }).press('Enter')
  return { explorer, panel }
}

async function submitFile(explorer) {
  await explorer.getByLabel('Observation file', { exact: true }).setInputFiles({
    name: 'synthetic-observation.json', mimeType: 'application/json', buffer: Buffer.from('{}'),
  })
  await explorer.getByRole('button', { name: 'Import observations', exact: true }).press('Enter')
  await expect(explorer.getByText('Observation imported.', { exact: true })).toBeVisible()
}

test('saved change review keeps verified rows through stale, unavailable, and foreign receipts', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const reviewPath = `${trackingPath}/review`
  const original = '1'.repeat(64)
  const copy = '2'.repeat(64)
  const expected = 'tracer-expected-card-edit-workspace-file'
  const workspaceReceipt = file => ({ 'Tracer-Card-Edit-Workspace-File': file,
    'Access-Control-Expose-Headers': 'Tracer-Card-Edit-Workspace-File' })
  let tracked = { settings: settings(1, 'active'), latest, comparison }
  const hamburgTitle = 'Hamburg-only review (DEMO)'
  const changedTitle = changes[1].job.title
  const other = { snapshot: latest, change: changes[0], status: 'pending', revision: 0 }
  let saved = { snapshot: latest, change: changes[1], status: 'pending', revision: 0 }
  let readMode = 'original'
  const heldRefresh = Promise.withResolvers()
  const attempts = []
  const { unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, { routes: {
    [`GET ${observationsPath}`]: route => route.fulfill({ json: update, headers: workspaceReceipt(original) }),
    [`GET ${trackingPath}`]: route => route.fulfill({ json: tracked, headers: workspaceReceipt(original) }),
    [`PUT ${trackingPath}/workspace-save`]: (route, request) => {
      expect(request.headers()[expected]).toBe(original)
      const body = request.postDataJSON()
      tracked = { ...tracked, settings: settings(2, body.state, body.conditions) }
      return route.fulfill({ json: tracked, headers: workspaceReceipt(original) })
    },
    [`GET ${reviewPath}`]: async (route, request) => {
      expect(request.headers()[expected]).toBe(original)
      if (readMode === 'unavailable') return route.fulfill({ status: 503, json: { detail: 'temporary failure' } })
      if (readMode === 'copy') return route.fulfill({ headers: workspaceReceipt(copy), json: { items: [{ ...saved,
        change: { ...saved.change, job: { ...saved.change.job, title: 'Job title from the copy' } },
      }] } })
      if (readMode === 'held') await heldRefresh.promise
      const items = tracked.settings.conditions.region === 'DE-HH'
        ? [{ ...saved, change: { ...saved.change, job: { ...saved.change.job, title: hamburgTitle, region: 'DE-HH' } } }]
        : [saved, other]
      return route.fulfill({ json: { items, settings: tracked.settings, tracking: tracked }, headers: workspaceReceipt(original) })
    },
    [`PUT ${reviewPath}`]: (route, request) => {
      expect(request.headers()[expected]).toBe(original)
      const body = request.postDataJSON()
      attempts.push(body)
      if (body.expected_tracking_revision !== tracked.settings.revision) {
        return route.fulfill({ status: 409, json: { detail: { code: 'market.tracking_review_settings_conflict' } } })
      }
      if (attempts.length === 1) {
        saved = { ...saved, status: 'later', revision: 1 }
        return route.fulfill({ status: 409, json: { detail: { code: 'market.tracking_review_revision_conflict' } } })
      }
      if (attempts.length === 2) return route.fulfill({ headers: workspaceReceipt(original), json: {
        ...saved, change: changes[2], status: 'handled', revision: 2,
      } })
      saved = { ...saved, status: body.status, revision: body.expected_revision + 1 }
      const receipt = tracked.settings.conditions.region === 'DE-HH'
        ? { ...saved, change: { ...saved.change, job: { ...saved.change.job, title: hamburgTitle, region: 'DE-HH' } } } : saved
      return route.fulfill({ headers: workspaceReceipt(original), json: receipt })
    },
  } })
  await page.goto('/')
  const { explorer, panel } = await openTracking(page)
  const review = panel.locator('.market-tracking__review')
  await review.locator('summary').first().press('Enter')
  const list = review.getByRole('list', { name: 'Changes to review', exact: true })
  const row = list.getByRole('article', { name: changedTitle, exact: true })
  const handled = row.getByRole('button', { name: 'Mark handled', exact: true })
  const retry = review.getByRole('button', { name: 'Retry loading review', exact: true })
  await expect(row.getByText('Review status · Pending', { exact: true })).toBeVisible()
  await expect(review.getByText('2 pending · 0 later', { exact: true })).toBeVisible()
  await expect(handled).toBeEnabled()
  await handled.press('Enter')
  await expect(review.getByRole('alert')).toContainText('The saved review changed.')
  await expect(row.getByText('Review status · Pending', { exact: true })).toBeVisible()
  await expect(handled).toBeDisabled()

  readMode = 'unavailable'
  await retry.press('Enter')
  await expect(review.getByRole('alert')).toContainText('Showing the last saved review.')
  await expect(row.getByText('Review status · Pending', { exact: true })).toBeVisible()
  readMode = 'copy'
  await retry.press('Enter')
  await expect(review.getByRole('alert')).toContainText('Open the original data file and reload the review.')
  await expect(list.getByText('Job title from the copy', { exact: true })).toHaveCount(0)
  await expect(handled).toBeDisabled()
  expect(attempts).toHaveLength(1)

  readMode = 'original'
  await retry.press('Enter')
  await expect(row.getByText('Review status · Later', { exact: true })).toBeVisible()
  await expect(review.getByText('1 pending · 1 later', { exact: true })).toBeVisible()
  await expect(list.getByRole('article').first()).toHaveAccessibleName(title)
  await expect(handled).toBeEnabled()
  await handled.press('Enter')
  await expect(review.getByRole('alert')).toContainText('Could not confirm the saved status.')
  await expect(row.getByText('Review status · Later', { exact: true })).toBeVisible()
  readMode = 'held'
  await retry.press('Enter')
  await expect(review.getByRole('status').filter({ hasText: 'Reading saved review…' })).toBeVisible()
  await expect(row.getByText('Review status · Later', { exact: true })).toBeVisible()
  await expect(handled).toBeDisabled()
  expect(attempts).toHaveLength(2)
  heldRefresh.resolve()
  await expect(handled).toBeEnabled()
  await handled.press('Enter')
  await expect(row.getByText('Review status · Handled', { exact: true })).toBeVisible()
  await expect(handled).toBeFocused()
  expect(attempts).toEqual([0, 1, 1].map(expected_revision => ({
    file_sha256: latest.file_sha256, posting_id: changes[1].job.source_posting_id, status: 'handled', expected_revision,
    expected_tracking_revision: 1, expected_latest_file_sha256: latest.file_sha256,
  })))
  readMode = 'unavailable'
  await explorer.getByRole('combobox', { name: 'Region', exact: true }).selectOption('DE-BE')
  await panel.getByRole('button', { name: 'Save tracking conditions', exact: true }).press('Enter')
  await expect(review.getByRole('alert')).toContainText('Could not read the saved review.')
  const markPending = row.getByRole('button', { name: 'Mark pending', exact: true })
  await expect(row).toHaveCount(0)
  readMode = 'original'
  await retry.press('Enter')
  await expect(markPending).toBeEnabled()
  await expect(panel.getByRole('heading', { name: 'All roles · Berlin', exact: true })).toBeVisible()
  tracked = { ...tracked, settings: settings(3, 'active', { region: 'DE-HH', role: null }) }
  await review.getByRole('button', { name: 'Refresh review', exact: true }).press('Enter')
  await expect(review.getByRole('alert')).toContainText('Use Refresh tracking')
  await expect(panel.getByRole('heading', { name: 'All roles · Berlin', exact: true })).toBeVisible()
  await expect(list.getByText(hamburgTitle, { exact: true })).toHaveCount(0)
  await expect(markPending).toBeDisabled()
  await markPending.focus()
  await page.keyboard.press('Enter')
  expect(attempts).toHaveLength(3)
  await panel.getByRole('button', { name: 'Refresh tracking', exact: true }).press('Enter')
  await expect(panel.getByRole('heading', { name: 'All roles · Hamburg', exact: true })).toBeVisible()
  const markLater = list.getByRole('article', { name: hamburgTitle, exact: true }).getByRole('button', { name: 'Review later', exact: true })
  await expect(markLater).toBeEnabled()
  await markLater.press('Enter')
  await expect(list.getByText('Review status · Later', { exact: true })).toBeVisible()
  expect(attempts.at(-1)).toMatchObject({ expected_tracking_revision: 3, status: 'later' })
  tracked = { ...tracked, settings: settings(4, 'active', { region: null, role: null }) }
  const hamburgPending = list.getByRole('article', { name: hamburgTitle, exact: true }).getByRole('button', { name: 'Mark pending', exact: true })
  await expect(hamburgPending).toBeEnabled()
  await hamburgPending.press('Enter')
  await expect(review.getByRole('alert')).toContainText('Use Refresh tracking')
  await expect(list.getByText('Review status · Later', { exact: true })).toBeVisible()
  expect(unexpected).toEqual([])
  expect(diagnostics.filter(message => !/status of (409|503)/.test(message))).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R056 refreshes the tracking batch and review together at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const workspace = '1'.repeat(64)
    const headers = { 'Tracer-Card-Edit-Workspace-File': workspace, 'Access-Control-Expose-Headers': 'Tracer-Card-Edit-Workspace-File' }
    const reviewPath = `${trackingPath}/review`
    const former = { snapshot: latest, change: changes[1], status: 'pending', revision: 0 }
    const next = { file_sha256: 'c'.repeat(64), observed_on: '2026-12-02', imported_at: '2026-12-02T13:00:00Z' }
    const nextChange = { ...changes[0], job: aJob('new-batch', 'New Berlin batch job', { published_on: '2026-11-30' }) }
    const newItem = { snapshot: next, change: nextChange, status: 'pending', revision: 0 }
    let items = [former]
    let tracking = { settings: settings(1, 'active'), latest, comparison: { ...comparison, changes: [former.change] } }
    const writes = []
    const { unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, { routes: {
      [`GET ${observationsPath}`]: route => route.fulfill({ headers, json: update }),
      [`GET ${trackingPath}`]: route => route.fulfill({ headers, json: tracking }),
      [`GET ${reviewPath}`]: route => route.fulfill({ headers, json: { settings: tracking.settings, tracking, items } }),
      [`PUT ${reviewPath}`]: (route, request) => {
        const body = request.postDataJSON()
        writes.push(body)
        if (body.expected_latest_file_sha256 !== tracking.latest.file_sha256) {
          return route.fulfill({ status: 409, json: { detail: { code: 'market.tracking_review_batch_conflict' } } })
        }
        const index = items.findIndex(item => item.snapshot.file_sha256 === body.file_sha256 &&
          item.change.job.source_posting_id === body.posting_id)
        expect(index).toBeGreaterThanOrEqual(0)
        items[index] = { ...items[index], status: body.status, revision: items[index].revision + 1 }
        return route.fulfill({ headers, json: items[index] })
      },
    } })
    await page.goto('/')
    const { panel, explorer } = await openTracking(page)
    const review = panel.locator('.market-tracking__review')
    await review.locator(':scope > summary').press('Enter')
    const markHandled = name => review.getByRole('article', { name, exact: true }).getByRole('button', { name: 'Mark handled', exact: true })
    await expect(markHandled(former.change.job.title)).toBeEnabled()
    await expect(panel.getByText(/Latest tracked observation 28 Nov 2026/)).toBeVisible()

    tracking = { ...tracking, latest: next, comparison: { previous: latest, current: next, changes: [nextChange] } }
    items = [newItem, former]
    await review.getByRole('button', { name: 'Refresh review', exact: true }).press('Enter')
    await expect(panel.getByText(/Latest tracked observation 2 Dec 2026/)).toBeVisible()
    await expect(panel.getByText(/The browsing batch observed 28 Nov 2026 is separate/)).toBeVisible()
    await expect(panel.getByRole('list', { name: 'Tracked job changes', exact: true }).getByRole('article', { name: nextChange.job.title, exact: true })).toBeVisible()
    await expect(markHandled(nextChange.job.title)).toBeEnabled()
    await expect(markHandled(former.change.job.title)).toBeEnabled()
    await markHandled(nextChange.job.title).press('Enter')
    const nextRow = review.getByRole('article', { name: nextChange.job.title, exact: true })
    await expect(nextRow).toContainText('Review status · Handled')

    const third = { file_sha256: 'd'.repeat(64), observed_on: '2026-12-09', imported_at: '2026-12-09T13:00:00Z' }
    tracking = { ...tracking, latest: third, comparison: { previous: next, current: third, changes: [] } }
    await nextRow.getByRole('button', { name: 'Mark pending', exact: true }).press('Enter')
    await expect(review.getByRole('alert')).toContainText('A newer tracked observation is available.')
    await expect(markHandled(former.change.job.title)).toBeDisabled()
    await expect(panel.getByText(/Latest tracked observation 2 Dec 2026/)).toBeVisible()
    await expect(nextRow).toContainText('Review status · Handled')
    await review.getByRole('button', { name: 'Retry loading review', exact: true }).press('Enter')
    await expect(panel.getByText(/Latest tracked observation 9 Dec 2026/)).toBeVisible()
    await expect(markHandled(former.change.job.title)).toBeEnabled()
    expect(writes.map(body => [body.expected_latest_file_sha256, body.file_sha256])).toEqual([
      [next.file_sha256, next.file_sha256],
      [next.file_sha256, next.file_sha256],
    ])
    await expect(explorer.getByText('Observation tracking', { exact: true })).toBeVisible()
    expect(unexpected).toEqual([])
    expect(diagnostics.filter(message => !message.includes('status of 409'))).toEqual([])
  })
}

async function sampleReviewDisclosure(page, summary, open) {
  await page.evaluate(() => new Promise(resolve => {
    const disclosure = document.querySelector('.market-tracking__review')
    const following = document.querySelector('.market-tracking__comparison')
    const main = document.querySelector('main')
    const samples = []
    window.reviewMotionProof = new Promise(finish => {
      function sample(frameTime) {
        const review = disclosure.getBoundingClientRect()
        const next = following.getBoundingClientRect()
        const rowOpacity = Array.from(disclosure.querySelectorAll('.market-tracking__review-body > ul > li')).slice(0, 3)
          .map(row => Number(getComputedStyle(row).opacity))
        samples.push({ frameTime, open: disclosure.open, height: review.height, rowOpacity,
          span: next.top - review.top, viewportY: next.top, scrollTop: main.scrollTop })
        if (samples.length === 1) resolve()
        if (samples.length === 24) finish(samples)
        else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
  }))
  await summary.press('Enter')
  const frames = await page.evaluate(() => window.reviewMotionProof)
  const first = frames.findIndex(frame => frame.open === open)
  expect(first).toBeGreaterThan(0)
  const before = frames[first - 1].span
  const after = frames.at(-1).span
  return { before, after, first, frames }
}

async function openPointerReview({ page, context, baseURL }, changedFields, withObservationSource = false) {
  const workspace = '1'.repeat(64)
  const headers = { 'Tracer-Card-Edit-Workspace-File': workspace, 'Access-Control-Expose-Headers': 'Tracer-Card-Edit-Workspace-File' }
  const reviewPath = `${trackingPath}/review`
  const changeRows = Array.from({ length: 9 }, (_, index) => ({
    kind: 'changed', job: aJob(`race-${index}`, `Observed job ${index}`,
      withObservationSource ? { source_record_url: `${source}/records/race-${index}` } : {}), changed_fields: changedFields,
    prior_observation: baseline, previous_published_on: null,
  }))
  const tracked = { settings: settings(7, 'active'), latest, comparison: { ...comparison, changes: changeRows } }
  const live = batch(latest, changeRows.map(change => change.job))
  const items = changeRows.map(change => ({ snapshot: latest, change, status: 'pending', revision: 0 }))
  const attempts = []
  const { unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, { routes: {
    [`GET ${observationsPath}`]: route => route.fulfill({ headers, json: live }),
    [`GET ${trackingPath}`]: route => route.fulfill({ headers, json: tracked }),
    [`GET ${reviewPath}`]: route => route.fulfill({ headers, json: { settings: tracked.settings, tracking: tracked, items } }),
    [`PUT ${reviewPath}`]: (route, request) => {
      const body = request.postDataJSON()
      attempts.push(body)
      const index = items.findIndex(item => item.change.job.source_posting_id === body.posting_id)
      expect(index).toBeGreaterThanOrEqual(0)
      items[index] = { ...items[index], status: body.status, revision: body.expected_revision + 1 }
      return route.fulfill({ headers, json: items[index] })
    },
  } })
  await page.goto('/')
  const { panel } = await openTracking(page)
  const review = panel.locator('.market-tracking__review')
  const summary = review.locator(':scope > summary')
  const queue = review.getByRole('list', { name: 'Changes to review', exact: true })
  await summary.press('Enter')
  await expect(queue.getByRole('article')).toHaveCount(items.length)
  return { review, summary, queue, attempts, unexpected, diagnostics }
}

for (const width of [1440, 900]) {
  test(`R055-04 review opening cannot turn a comparison click into a status change at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const { review, summary, queue, attempts, unexpected, diagnostics } =
      await openPointerReview({ page, context, baseURL }, ['employer'])
    await summary.press('Enter')
    await expect(queue).toBeHidden()
    await expect.poll(() => review.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0)

    await summary.evaluate(element => element.focus({ preventScroll: true }))
    await review.evaluate(element => {
      const tracking = element.closest('.market-tracking')
      const main = element.closest('main')
      element.scrollIntoView({ block: 'start' })
      main.style.overflowAnchor = 'none'
      const rowLabel = element => element.closest('article').getAttribute('aria-label')
      const box = element => element.getBoundingClientRect().toJSON()
      window.reviewPointerProof = {
        previous: Array.from(tracking.querySelectorAll('ul[aria-label="Tracked job changes"] article summary'), summary =>
          ({ label: rowLabel(summary), ...box(summary) })),
      }
      function freezeExpansion(framesLeft) {
        const animation = element.querySelector('.information-height').getAnimations()[0]
        if (!animation || !element.querySelector('.market-tracking__review-status button[aria-disabled="false"]')) {
          if (framesLeft > 0) requestAnimationFrame(() => freezeExpansion(framesLeft - 1))
          return
        }
        animation.pause()
        animation.currentTime = animation.effect.getTiming().duration * 0.76
        window.reviewPointerProof.transition = animation
      }
      requestAnimationFrame(() => freezeExpansion(40))
    })
    await page.keyboard.press('Enter')
    await expect(queue.getByRole('article')).toHaveCount(9)
    await expect.poll(() => page.evaluate(() => window.reviewPointerProof.transition?.playState)).toBe('paused')
    const hit = await review.evaluate(element => {
      const { previous, transition } = window.reviewPointerProof
      const main = element.closest('main').getBoundingClientRect()
      const targets = Array.from(element.querySelectorAll('.market-tracking__review-status button'))
        .filter(button => button.textContent === 'Mark handled' && button.getAttribute('aria-disabled') === 'false')
      const targetProof = []
      for (const button of targets) {
        const bounds = button.getBoundingClientRect().toJSON()
        const label = button.closest('article').getAttribute('aria-label')
        targetProof.push({ label, ...bounds })
        for (const old of previous) {
          const left = Math.max(old.left, bounds.left, main.left)
          const right = Math.min(old.right, bounds.right, main.right)
          const top = Math.max(old.top, bounds.top, main.top, 0)
          const bottom = Math.min(old.bottom, bounds.bottom, main.bottom, innerHeight)
          if (old.label === label || right - left < 4 || bottom - top < 4) continue
          const x = (left + right) / 2
          const y = (top + bottom) / 2
          if (document.elementFromPoint(x, y)?.closest('button') === button) {
            return { x, y, original: old.label, target: label, transition: transition?.playState }
          }
        }
      }
      return { previous, targetProof, transition: transition?.playState }
    })
    await writeFile(testInfo.outputPath('review-pointer-hit.json'), JSON.stringify(hit, null, 2))
    expect(hit).toMatchObject({ x: expect.any(Number), y: expect.any(Number), transition: 'paused' })
    await page.mouse.click(hit.x, hit.y)
    await expect(queue.getByRole('article', { name: hit.target, exact: true })).toContainText('Review status · Pending')
    expect(attempts).toEqual([])
    await page.mouse.down()
    await review.evaluate(() => window.reviewPointerProof.transition.finish())
    await page.mouse.up()
    const firstRow = queue.getByRole('article', { name: 'Observed job 0', exact: true })
    await firstRow.getByRole('button', { name: 'Mark handled', exact: true }).click()
    await expect(firstRow).toContainText('Review status · Handled')
    expect(attempts.map(body => [body.posting_id, body.status])).toEqual([['race-0', 'handled']])

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await summary.press('Enter')
    await summary.press('Enter')
    const secondRow = queue.getByRole('article', { name: 'Observed job 8', exact: true })
    await secondRow.getByRole('button', { name: 'Mark handled', exact: true }).click()
    await expect(secondRow).toContainText('Review status · Handled')
    expect(attempts.map(body => [body.posting_id, body.status])).toEqual([['race-0', 'handled'], ['race-8', 'handled']])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })

  test(`R055-04 opening changed fields in review cannot mark another row at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const { review, queue, attempts, unexpected, diagnostics } =
      await openPointerReview({ page, context, baseURL }, ['title', 'role', 'region', 'work_mode', 'source_url'])
    await expect.poll(() => review.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0)
    const first = queue.getByRole('article', { name: 'Observed job 0', exact: true })
    await review.evaluate(element => {
      element.closest('main').style.overflowAnchor = 'none'
      const rows = Array.from(element.querySelectorAll('li article'))
      rows[0].scrollIntoView({ block: 'start' })
      window.reviewNestedTargets = rows.map(row => ({
        name: row.getAttribute('aria-label'), box: row.querySelector('summary').getBoundingClientRect().toJSON(),
      }))
    })
    const cdp = await context.newCDPSession(page)
    await cdp.send('Animation.enable')
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.06 })
    try {
      await first.getByText('Compare changed fields', { exact: true }).press('Enter')
      const hit = await review.evaluate(async element => {
        const main = element.closest('main').getBoundingClientRect()
        const fieldDetails = element.querySelector('.market-tracking__field-comparison')
        const content = fieldDetails.querySelector('dl')
        for (let frame = 0; frame < 140; frame += 1) {
          const visibleHeight = Number.parseFloat(getComputedStyle(fieldDetails, '::details-content').blockSize)
          if (visibleHeight > 0 && content.getBoundingClientRect().height - visibleHeight > 4) {
            for (const button of element.querySelectorAll('.market-tracking__review-status button')) {
              if (button.textContent !== 'Mark handled') continue
              const target = button.closest('article').getAttribute('aria-label')
              const bounds = button.getBoundingClientRect()
              for (const { name, box } of window.reviewNestedTargets) {
                const left = Math.max(box.left, bounds.left, main.left)
                const right = Math.min(box.right, bounds.right, main.right)
                const top = Math.max(box.top, bounds.top, main.top, 0)
                const bottom = Math.min(box.bottom, bounds.bottom, main.bottom, innerHeight)
                if (target === name || right - left < 12 || bottom - top < 12) continue
                const x = (left + right) / 2, y = (top + bottom) / 2
                if (document.elementFromPoint(x, y)?.closest('button') === button) return { x, y, original: name, target, visibleHeight }
              }
            }
          }
          await new Promise(resolve => requestAnimationFrame(resolve))
        }
        return null
      })
      await writeFile(testInfo.outputPath('review-nested-pointer-hit.json'), JSON.stringify(hit, null, 2))
      expect(hit).toMatchObject({ original: 'Observed job 1', target: 'Observed job 0' })
      await page.mouse.click(hit.x, hit.y)
    } finally {
      await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 })
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const second = queue.getByRole('article', { name: 'Observed job 1', exact: true })
    await second.getByRole('button', { name: 'Mark handled', exact: true }).click()
    await expect(second).toContainText('Review status · Handled')
    await expect(first).toContainText('Review status · Pending')
    expect(attempts.map(body => [body.posting_id, body.status])).toEqual([['race-1', 'handled']])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  for (const expanded of ['outer', 'nested']) {
    test(`R058 ${expanded} review motion does not open another job's source at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 })
      const { review, summary, queue, attempts, unexpected, diagnostics } = await openPointerReview(
        { page, context, baseURL }, expanded === 'outer' ? ['employer'] : ['title', 'role', 'region', 'work_mode', 'source_url'], true,
      )
      const visits = []
      await context.route(`${source}/**`, route => {
        visits.push(route.request().url())
        return route.fulfill({ body: 'Synthetic source evidence' })
      })
      if (expanded === 'outer') {
        await summary.press('Enter')
        await expect(queue).toBeHidden()
      }
      await expect.poll(() => review.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0)
      await review.evaluate((element, expanded) => {
        const main = element.closest('main')
        main.style.overflowAnchor = 'none'
        const scope = expanded === 'outer'
          ? element.closest('.market-tracking').querySelector('ul[aria-label="Tracked job changes"]') : element
        if (expanded === 'outer') {
          element.querySelector('summary').focus({ preventScroll: true })
          scope.querySelectorAll('article')[2].scrollIntoView({ block: 'start' })
        } else element.querySelector('li article').scrollIntoView({ block: 'start' })
        const targetSelector = expanded === 'outer'
          ? 'article .market-tracking__field-comparison > summary, article .market-evidence__actions > a'
          : 'article .market-tracking__field-comparison > summary'
        window.reviewSourceTargets = [...scope.querySelectorAll(targetSelector)].map(summary => ({
          original: summary.closest('article').getAttribute('aria-label'), box: summary.getBoundingClientRect().toJSON(),
        }))
      }, expanded)
      const cdp = await context.newCDPSession(page)
      await cdp.send('Animation.enable')
      await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.06 })
      try {
        if (expanded === 'outer') await page.keyboard.press('Enter')
        else await queue.getByRole('article').first().getByText('Compare changed fields', { exact: true }).press('Enter')
        const hit = await review.evaluate(async (element, expanded) => {
          const disclosure = expanded === 'outer' ? element : element.querySelector('.market-tracking__field-comparison')
          const content = disclosure.querySelector(expanded === 'outer' ? '.information-height' : 'dl')
          const summary = disclosure.querySelector(':scope > summary')
          const viewport = element.closest('main').getBoundingClientRect()
          for (let frame = 0; frame < 180; frame += 1) {
            const visibleHeight = Number.parseFloat(getComputedStyle(disclosure, '::details-content').blockSize)
            if (visibleHeight > 0 && (content.getBoundingClientRect().height - visibleHeight > 4 ||
              (expanded === 'outer' && content.getAnimations().length > 0))) {
              for (const link of element.querySelectorAll('article a[href]')) {
                const target = link.closest('article').getAttribute('aria-label')
                const bounds = link.getBoundingClientRect()
                for (const { original, box } of window.reviewSourceTargets) {
                  const left = Math.max(box.left, bounds.left, viewport.left)
                  const right = Math.min(box.right, bounds.right, viewport.right)
                  const top = Math.max(box.top, bounds.top, viewport.top, 0)
                  const bottom = Math.min(box.bottom, bounds.bottom, viewport.bottom, innerHeight,
                    summary.getBoundingClientRect().bottom + visibleHeight - 4)
                  if (target === original || right - left < 12 || bottom - top < 4) continue
                  const x = (left + right) / 2, y = (top + bottom) / 2
                  if (document.elementFromPoint(x, y)?.closest('a') !== link) continue
                  const animations = element.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running')
                  for (const animation of animations) animation.pause()
                  await new Promise(resolve => requestAnimationFrame(resolve))
                  if (document.elementFromPoint(x, y)?.closest('a') === link) {
                    window.reviewSourceAnimations = animations
                    return { x, y, original, target, href: link.href, visibleHeight }
                  }
                  for (const animation of animations) animation.play()
                }
              }
            }
            await new Promise(resolve => requestAnimationFrame(resolve))
          }
          return {
            previous: window.reviewSourceTargets,
            current: [...element.querySelectorAll('article .market-evidence__actions > a[href]')].map(link => ({
              target: link.closest('article').getAttribute('aria-label'), box: link.getBoundingClientRect().toJSON(),
            })),
          }
        }, expanded)
        await writeFile(testInfo.outputPath('review-source-pointer-hit.json'), JSON.stringify(hit, null, 2))
        expect(hit).toMatchObject({ x: expect.any(Number), y: expect.any(Number), href: expect.stringContaining(source) })
        expect(hit.original).not.toBe(hit.target)
        await page.evaluate(() => {
          document.addEventListener('pointerdown', event => {
            window.reviewSourcePressed = event.target.closest('a')?.href
          }, { capture: true, once: true })
        })
        await page.mouse.click(hit.x, hit.y, { button: expanded === 'nested' ? 'middle' : 'left' })
        expect(await page.evaluate(() => window.reviewSourcePressed)).toBe(hit.href)
      } finally {
        await page.evaluate(() => {
          for (const animation of window.reviewSourceAnimations ?? []) animation.play()
        })
        await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 })
      }
      await expect.poll(() => review.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0)
      expect(visits).toEqual([])
      expect(context.pages()).toEqual([page])
      const first = queue.getByRole('article', { name: 'Observed job 0', exact: true })
      const original = await Promise.all([
        page.waitForEvent('popup'),
        first.getByRole('link', { name: 'Open original posting', exact: true }).click(),
      ])
      await expect(original[0]).toHaveURL(`${source}/jobs/race-0`)
      await original[0].close()
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const reducedOriginal = await Promise.all([
        page.waitForEvent('popup'),
        first.getByRole('link', { name: 'Open original posting', exact: true }).click(),
      ])
      await expect(reducedOriginal[0]).toHaveURL(`${source}/jobs/race-0`)
      await reducedOriginal[0].close()
      const record = await Promise.all([
        page.waitForEvent('popup'),
        first.getByRole('link', { name: 'View observation source', exact: true }).press('Enter'),
      ])
      await expect(record[0]).toHaveURL(`${source}/records/race-0`)
      await record[0].close()
      expect(visits).toEqual([`${source}/jobs/race-0`, `${source}/jobs/race-0`, `${source}/records/race-0`])
      expect(attempts).toEqual([])
      expect(unexpected).toEqual([])
      expect(diagnostics).toEqual([])
    })
  }
}

for (const width of [1440, 900]) {
  test(`R055 review identifies same-title rows and keeps keyboard focus and disclosure motion at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const workspace = '1'.repeat(64)
    const headers = { 'Tracer-Card-Edit-Workspace-File': workspace, 'Access-Control-Expose-Headers': 'Tracer-Card-Edit-Workspace-File' }
    const expected = 'tracer-expected-card-edit-workspace-file'
    const sharedTitle = 'Student planner at shared vacancy'
    const sharedSite = 'https://public-observations.example.test/shared'
    const duplicate = (id, address) => aJob(id, sharedTitle, { employer: 'Synthetic employer', source_url: sharedSite,
      ...(address ? { posted_workplace_address: address } : {}) })
    const jobs = [
      duplicate('berlin-east', 'Alexanderplatz 1, Berlin'),
      duplicate('berlin-west', 'Bismarckstraße 2, Berlin'),
      duplicate('berlin-neutral', null),
      ...Array.from({ length: 16 }, (_, index) => aJob(`job-${index}`, `Other observed job ${index}`)),
    ]
    const live = batch(latest, jobs)
    const changeRows = jobs.map(job => ({ kind: 'new', job, changed_fields: [], prior_observation: null,
      previous_published_on: null }))
    const tracked = { settings: settings(7, 'active'), latest, comparison: { ...comparison, changes: changeRows } }
    const items = changeRows.map(change => ({ snapshot: latest, change, status: 'pending', revision: 0 }))
    const writes = []
    const secondWrite = Promise.withResolvers()
    const releaseSecond = Promise.withResolvers()
    const { unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, { routes: {
      [`GET ${observationsPath}`]: route => route.fulfill({ headers, json: live }),
      [`GET ${trackingPath}`]: route => route.fulfill({ headers, json: tracked }),
      [`GET ${trackingPath}/review`]: (route, request) => {
        expect(request.headers()[expected]).toBe(workspace)
        return route.fulfill({ headers, json: { settings: tracked.settings, tracking: tracked, items } })
      },
      [`PUT ${trackingPath}/review`]: async (route, request) => {
        expect(request.headers()[expected]).toBe(workspace)
        const body = request.postDataJSON()
        writes.push(body)
        if (writes.length === 2) {
          secondWrite.resolve()
          await releaseSecond.promise
        }
        const index = items.findIndex(item => item.change.job.source_posting_id === body.posting_id)
        expect(index).toBeGreaterThanOrEqual(0)
        items[index] = { ...items[index], status: body.status, revision: 1 }
        return route.fulfill({ headers, json: items[index] })
      },
    } })
    await page.goto('/')
    const { panel } = await openTracking(page)
    const trackedRows = panel.getByRole('list', { name: 'Tracked job changes', exact: true })
    await expect(trackedRows.getByRole('article', { name: /Alexanderplatz 1, Berlin/ })).toBeVisible()
    await expect(trackedRows.getByRole('article', { name: /Bismarckstraße 2, Berlin/ })).toBeVisible()
    const review = panel.locator('.market-tracking__review')
    const summary = review.locator(':scope > summary')
    const openFrames = await sampleReviewDisclosure(page, summary, true)
    const checkMotion = ({ before, after, first, frames }) => {
      const delta = Math.abs(after - before)
      expect(delta).toBeGreaterThan(100)
      expect(Math.abs(frames[first].span - before)).toBeLessThan(delta * 0.48)
      expect(frames.slice(first).some(frame => Math.abs(frame.span - before) > delta * 0.14 && Math.abs(frame.span - after) > delta * 0.14)).toBe(true)
    }
    checkMotion(openFrames)
    expect(openFrames.frames.some(({ rowOpacity: [first, second] }) => first > second + 0.05)).toBe(true)
    const queue = review.getByRole('list', { name: 'Changes to review', exact: true })
    const firstRow = queue.getByRole('article', { name: /Alexanderplatz 1, Berlin/ })
    const neighbor = queue.getByRole('article', { name: /Bismarckstraße 2, Berlin/ })
    const fallback = queue.getByRole('article', { name: /Posting ID: berlin-neutral/ })
    await expect(firstRow.getByText('Alexanderplatz 1, Berlin', { exact: true })).toBeVisible()
    await expect(neighbor.getByRole('button', { name: /Mark handled.*Bismarckstraße 2, Berlin/ })).toBeVisible()
    await expect(fallback.getByText('Posting ID: berlin-neutral', { exact: true })).toBeVisible()

    const handle = firstRow.getByRole('button', { name: /Mark handled.*Alexanderplatz 1, Berlin/ })
    await firstRow.getByRole('button', { name: /Mark pending.*Alexanderplatz 1, Berlin/ }).focus()
    await page.keyboard.press('Tab')
    await expect(handle).toBeFocused()
    await handle.evaluate(button => new Promise(resolve => {
      const row = button.closest('li')
      const main = button.closest('main')
      const samples = []
      window.reviewFocusProof = new Promise(finish => {
        function sample(frameTime) {
          const viewport = main.getBoundingClientRect()
          const currentRow = row.getBoundingClientRect()
          const action = button.getBoundingClientRect()
          samples.push({ frameTime, status: row.querySelector('.market-tracking__review-status strong').textContent,
            focused: document.activeElement === button, top: Math.max(viewport.top, 0), bottom: Math.min(viewport.bottom, innerHeight),
            rowTop: currentRow.top, rowBottom: currentRow.bottom, actionTop: action.top, actionBottom: action.bottom })
          if (samples.length === 1) resolve()
          if (samples.length === 24) finish(samples)
          else requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      })
    }))
    await page.keyboard.press('Enter')
    await expect(firstRow.getByText('Review status · Handled', { exact: true })).toBeVisible()
    await expect(queue.getByRole('article').last()).toHaveAccessibleName(/Alexanderplatz 1, Berlin/)
    await expect(handle).toBeFocused()
    const bounds = () => handle.evaluate(button => {
      const visible = button.closest('main').getBoundingClientRect()
      const row = button.closest('li').getBoundingClientRect()
      const action = button.getBoundingClientRect()
      return { top: Math.max(visible.top, 0), bottom: Math.min(visible.bottom, window.innerHeight),
        rowTop: row.top, rowBottom: row.bottom, actionTop: action.top, actionBottom: action.bottom }
    })
    await expect.poll(async () => {
      const position = await bounds()
      return position.rowTop >= position.top - 1 && position.rowBottom <= position.bottom + 1
    }).toBe(true)
    const focusedBounds = await bounds()
    const focusFrames = await page.evaluate(() => window.reviewFocusProof)
    const movedFrames = focusFrames.filter(frame => frame.status === 'Handled')
    expect(movedFrames.length).toBeGreaterThan(1)
    expect(movedFrames.every(frame => frame.focused && frame.actionTop >= frame.top - 1 && frame.actionBottom <= frame.bottom + 1)).toBe(true)
    await page.keyboard.press('Tab')
    await expect(firstRow.getByRole('button', { name: /Review later.*Alexanderplatz 1, Berlin/ })).toBeFocused()
    expect(writes).toEqual([{ file_sha256: latest.file_sha256, posting_id: 'berlin-east', status: 'handled',
      expected_revision: 0, expected_tracking_revision: 7, expected_latest_file_sha256: latest.file_sha256 }])

    const neighborHandle = neighbor.getByRole('button', { name: /Mark handled.*Bismarckstraße 2, Berlin/ })
    const neighborLater = neighbor.getByRole('button', { name: /Review later.*Bismarckstraße 2, Berlin/ })
    try {
      await neighborHandle.press('Enter')
      await secondWrite.promise
      await page.keyboard.press('Tab')
      await expect(neighborLater).toBeFocused()
    } finally {
      releaseSecond.resolve()
    }
    await expect(neighbor.getByText('Review status · Handled', { exact: true })).toBeVisible()
    await expect(neighborLater).toBeFocused()
    await expect(neighborLater).toBeInViewport({ ratio: 1 })

    const firstNext = queue.getByRole('article', { name: 'Other observed job 14', exact: true })
    await expect(firstNext).toHaveCount(0)
    await review.getByRole('button', { name: 'Show more review items', exact: true }).press('Enter')
    await expect(firstNext.locator('..')).toBeFocused()
    const topVisibleAfterPaging = await firstNext.evaluate(article => {
      const main = article.closest('main').getBoundingClientRect()
      const hit = article.getBoundingClientRect()
      return hit.top >= Math.max(0, main.top) - 1 && hit.bottom <= Math.min(innerHeight, main.bottom) + 1
    })
    expect(topVisibleAfterPaging).toBe(true)
    await page.keyboard.press('Tab')
    await expect(firstNext.getByRole('link', { name: 'Open original posting', exact: true })).toBeFocused()

    const closeFrames = await sampleReviewDisclosure(page, summary, false)
    checkMotion(closeFrames)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await summary.press('Enter')
    await expect(queue).toBeVisible()
    expect(await queue.locator(':scope > li').first().evaluate(row => getComputedStyle(row).animationName)).toBe('none')
    const reduced = await sampleReviewDisclosure(page, summary, false)
    expect(Math.abs(reduced.frames[reduced.first].span - reduced.after)).toBeLessThan(2)
    const evidencePath = testInfo.outputPath('review-motion-and-focus.json')
    await writeFile(evidencePath, JSON.stringify({ width, focusedBounds, focusFrames, openFrames, closeFrames, reduced }, null, 2))
    await testInfo.attach('review-motion-and-focus.json', { contentType: 'application/json', path: evidencePath })
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R054-11 native Market retains the workspace and reviews a newer batch at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const workspace = '1'.repeat(64)
    const headers = { 'Tracer-Card-Edit-Workspace-File': workspace, 'Access-Control-Expose-Headers': 'Tracer-Card-Edit-Workspace-File' }
    const expectedFile = 'tracer-expected-card-edit-workspace-file'
    const bytes = Buffer.from('{"synthetic":true}')
    const digest = createHash('sha256').update(bytes).digest('hex')
    const replacement = batch({ ...latest, file_sha256: digest }, [aJob('candidate', 'Retained observation')])
    const importDigests = []
    const trackingWrites = []
    let copyActive = false
    let activeBatch = initial
    let tracking = { settings: settings(1, 'active'), latest: baseline, comparison: null }
    const conflict = (route, code) => route.fulfill({ status: 409, json: { detail: { code } } })
    const reply = (route, json) => route.fulfill({ json, headers })
    const { unexpected } = await mockMarket({ page, context, baseURL }, { routes: {
      [`GET ${observationsPath}`]: (route, request) => {
        const requested = request.headers()[expectedFile]
        if (requested) expect(requested).toBe(workspace)
        else expect(request.headers()['tracer-confirm-card-edit-workspace']).toBe('true')
        return copyActive ? conflict(route, 'market.observation_workspace_changed') : reply(route, activeBatch)
      },
      [`GET ${trackingPath}`]: (route, request) => {
        expect(request.headers()[expectedFile]).toBe(workspace)
        return copyActive ? conflict(route, 'market.tracking_workspace_changed') : reply(route, tracking)
      },
      [`PUT ${trackingPath}/workspace-save`]: (route, request) => {
        expect(request.headers()[expectedFile]).toBe(workspace)
        const body = request.postDataJSON()
        trackingWrites.push(body)
        if (copyActive) return conflict(route, 'market.tracking_workspace_changed')
        tracking = { ...tracking, settings: settings(2, body.state, body.conditions) }
        return reply(route, tracking)
      },
      [`PUT ${observationsPath}/workspace-import`]: (route, request, url) => {
        expect(request.headers()[expectedFile]).toBe(workspace)
        expect(request.postDataBuffer()).toEqual(bytes)
        const expectedDigest = url.searchParams.get('expected_file_sha256')
        importDigests.push(expectedDigest)
        if (copyActive) return conflict(route, 'market.observation_workspace_changed')
        if (activeBatch.file_sha256 !== expectedDigest) return conflict(route, 'market.observation_changed')
        activeBatch = replacement
        return reply(route, activeBatch)
      },
    } })
    await page.goto('/')
    const { explorer, panel } = await openTracking(page)
    const pause = panel.getByRole('button', { name: 'Pause tracking', exact: true })
    await expect(pause).toBeEnabled()
    copyActive = true
    await pause.press('Enter')
    await expect(panel.getByText(/Retained change.*paused/)).toBeVisible()
    const readTracking = panel.getByRole('button', { name: 'Read saved tracking', exact: true })
    await readTracking.press('Enter')
    await expect(panel.getByRole('alert').filter({ hasText: 'Open the original data file and reload tracking.' }).first()).toBeVisible()
    expect(trackingWrites).toHaveLength(1)
    copyActive = false
    await readTracking.press('Enter')
    await expect(panel.getByText(/Review it before applying your retained change/)).toBeVisible()
    await panel.getByRole('button', { name: 'Apply retained tracking change', exact: true }).press('Enter')
    await expect(panel.getByText('Tracking paused.', { exact: true })).toBeVisible()
    await expect(panel.getByText('Observation tracking', { exact: true })).toBeFocused()
    expect(trackingWrites).toEqual(Array.from({ length: 2 }, () => ({ expected_revision: 1, state: 'paused', conditions })))

    const file = explorer.getByLabel('Observation file', { exact: true })
    const submit = explorer.getByRole('button', { name: 'Import observations', exact: true })
    const refresh = explorer.getByRole('button', { name: 'Refresh observations', exact: true })
    await file.setInputFiles({ name: 'retained.json', mimeType: 'application/json', buffer: bytes })
    copyActive = true
    await submit.press('Enter')
    await expect(explorer.getByRole('alert').filter({ hasText: 'Open the original data file' })).toBeVisible()
    await expect(submit).toBeDisabled()
    await expect.poll(() => file.evaluate(input => input.files[0]?.name)).toBe('retained.json')
    copyActive = false
    await refresh.press('Enter')
    await expect(submit).toBeEnabled()
    activeBatch = update
    await submit.press('Enter')
    await expect(explorer.getByRole('alert').filter({ hasText: 'The saved observation changed' })).toBeVisible()
    await expect(submit).toBeDisabled()
    await refresh.press('Enter')
    await expect(explorer.getByRole('article', { name: title, exact: true })).toBeVisible()
    await expect.poll(() => file.evaluate(input => input.files[0]?.name)).toBe('retained.json')
    expect(importDigests).toEqual([baseline.file_sha256, baseline.file_sha256])
    await submit.press('Enter')
    await expect(explorer.getByText('Observation imported.', { exact: true })).toBeVisible()
    await expect.poll(() => file.evaluate(input => input.files.length)).toBe(0)
    expect(importDigests).toEqual([baseline.file_sha256, baseline.file_sha256, latest.file_sha256])
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R042-05 Market cancels an inner tracking Card on close and reopen at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const release = Promise.withResolvers()
    let cardReads = 0
    const { reads, writes, unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, {
      observation: update, tracking: { settings: settings(1, 'active'), latest, comparison },
      async readCard(route) {
        if (++cardReads === 1) await release.promise
        await route.fulfill({ json: card })
      },
    })
    await page.goto('/')
    const { explorer, panel } = await openTracking(page)
    const summary = panel.getByText('Observation tracking', { exact: true })
    const opener = panel.getByRole('article', { name: title, exact: true }).getByRole('button', { name: 'Open saved Card', exact: true })
    const dialog = page.getByRole('dialog')
    const readStarted = page.waitForRequest(request => request.url() === `${api}${cardPath}`)
    try {
      await opener.press('Enter')
      const pending = await readStarted
      await expect(opener).toBeDisabled()
      if (width === 1440) await summary.click()
      else await summary.press('Enter')
      await expect(explorer).toHaveAttribute('open', '')
      await expect(panel).not.toHaveAttribute('open', '')
      await expect(summary).toBeFocused()
      await summary.press('Enter')
      await expect(panel).toHaveAttribute('open', '')
      release.resolve()
      const response = await pending.response()
      if (response) await response.finished()
      await expect(opener).toBeEnabled()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await page.screenshot({ path: testInfo.outputPath('reopened-inner-tracking.png'), animations: 'disabled' })
      await expect(dialog).toHaveCount(0)
      await expect(summary).toBeFocused()
      expect(pending.failure()?.errorText).toBe('net::ERR_ABORTED')
    } finally {
      release.resolve()
    }
    await opener.press('Enter')
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
    expect(reads.filter(path => path === cardPath)).toEqual([cardPath, cardPath])
    expect(writes).toEqual([])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })

  test(`R042-05 closing tracking preserves a pending ${width === 1440 ? 'list' : 'map'} Card at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const release = Promise.withResolvers()
    const workplace = { latitude: 52.52, longitude: 13.41, label: 'Arbeitsstätte Berlin (DEMO)', precision: 'worksite', source_url: `${source}/workplace` }
    const observation = { ...update, jobs: [{ ...update.jobs[0], workplace }, ...update.jobs.slice(1)] }
    const { reads, writes, unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, {
      observation, tracking: { settings: settings(1, 'active'), latest, comparison },
      async readCard(route) {
        await release.promise
        await route.fulfill({ json: card })
      },
    })
    await page.goto('/')
    const { explorer, panel } = await openTracking(page)
    const summary = panel.getByText('Observation tracking', { exact: true })
    const list = explorer.getByRole('list', { name: 'Observed job results', exact: true })
    const listJob = list.getByRole('article', { name: title, exact: true })
    let origin = listJob
    if (width === 900) {
      await listJob.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
      const map = explorer.getByRole('region', { name: 'Map results', exact: true })
      await expect(map).toBeFocused()
      origin = map.getByRole('article', { name: title, exact: true })
    }
    const opener = origin.getByRole('button', { name: 'Open saved Card', exact: true })
    const dialog = page.getByRole('dialog')
    const readStarted = page.waitForRequest(request => request.url() === `${api}${cardPath}`)
    try {
      await opener.press('Enter')
      const pending = await readStarted
      await expect(opener).toBeDisabled()
      await summary.press('Enter')
      await expect(panel).not.toHaveAttribute('open', '')
      await expect(explorer).toHaveAttribute('open', '')
      await expect(opener).toBeDisabled()
      release.resolve()
      await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
      expect((await pending.response())?.status()).toBe(200)
    } finally {
      release.resolve()
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
    expect(reads.filter(path => path === cardPath)).toEqual([cardPath])
    expect(writes).toEqual([])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R042-05 Market cancels a nested tracking Card read when Observation closes at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const release = Promise.withResolvers()
    let cardReads = 0
    const options = {
      observation: update, tracking: { settings: settings(1, 'active'), latest, comparison },
      async readCard(route) {
        if (++cardReads === 1) await release.promise
        await route.fulfill({ json: card })
      },
    }
    const { reads, writes, unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, options)
    await page.goto('/')
    const { explorer, panel } = await openTracking(page)
    const summary = explorer.getByText('Explore observed jobs', { exact: true })
    const opener = panel.getByRole('article', { name: title, exact: true }).getByRole('button', { name: 'Open saved Card', exact: true })
    const dialog = page.getByRole('dialog')
    const readStarted = page.waitForRequest(request => request.url() === `${api}${cardPath}`)
    try {
      await opener.press('Enter')
      const pending = await readStarted
      await expect(opener).toBeDisabled()
      await summary.press('Enter')
      await expect(explorer).not.toHaveAttribute('open', '')
      await expect(panel).toHaveAttribute('open', '')
      await expect(summary).toBeFocused()
      release.resolve()
      const response = await pending.response()
      if (response) await response.finished()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await page.screenshot({ path: testInfo.outputPath('tracking-closed-after-stale-read.png'), animations: 'disabled' })
      await expect(dialog).toHaveCount(0)
      await expect(summary).toBeFocused()
      expect(pending.failure()?.errorText).toBe('net::ERR_ABORTED')
    } finally {
      release.resolve()
    }
    await summary.press('Enter')
    await expect(opener).toBeEnabled()
    await opener.press('Enter')
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
    expect(reads.filter(path => path === cardPath)).toEqual([cardPath, cardPath])
    expect(writes).toEqual([])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('saved observation tracking compares successive eligible imports at 1440×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const options = {
    observation: initial, tracking: empty,
    saveTracking(route, body) {
      this.tracking = { settings: settings(1, body.state, body.conditions), latest: baseline, comparison: null }
      return route.fulfill({ json: this.tracking })
    },
    importObservation() {
      this.observation = update
      this.tracking = { ...this.tracking, latest, comparison }
    },
  }
  const { reads, writes, unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, options)
  await page.goto('/')
  const { explorer, panel } = await openTracking(page, { enter: false })
  const filters = explorer.getByRole('group', { name: 'Observation filters' })
  await filters.getByRole('combobox', { name: 'Region', exact: true }).selectOption('DE-BE')
  await filters.getByRole('combobox', { name: 'Role', exact: true }).selectOption(role)
  expect(reads.filter(path => path === trackingPath)).toEqual([])
  expect(writes).toEqual([])
  await panel.getByText('Observation tracking', { exact: true }).press('Enter')
  await expect(panel.getByText(/Follow changes to jobs from the same source/)).toBeVisible()
  await panel.getByRole('button', { name: 'Save tracking conditions', exact: true }).press('Enter')
  await expect(panel.getByRole('heading', { name: `${role} · Berlin`, exact: true })).toBeVisible()
  await expect(panel.getByText('Tracking conditions saved.', { exact: true })).toBeVisible()
  expect(writes).toEqual([{ path: trackingPath, body: { expected_revision: 0, state: 'active', conditions, baseline_file_sha256: baseline.file_sha256 } }])

  await submitFile(explorer)
  const rows = panel.getByRole('list', { name: 'Tracked job changes', exact: true }).getByRole('listitem')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText('New')
  await expect(rows.nth(1)).toContainText('Changed fields · Employer')
  await expect(rows.nth(2)).toContainText('Previous publication 21 Nov 2026')
  await expect(rows.nth(0).getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', `${source}/jobs/new-job`)
  await expect(panel.getByRole('link', { name: 'Source reuse terms', exact: true })).toHaveAttribute('href', marketSource.license_url)
  const opener = rows.nth(0).getByRole('button', { name: 'Open saved Card', exact: true })
  await opener.press('Enter')
  await expect(page.getByRole('dialog').getByRole('heading', { name: title, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(opener).toBeFocused()
  await rows.nth(0).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('desktop-tracked-changes.png'), animations: 'disabled' })

  const language = page.locator('.app-shell__language')
  await language.selectOption('fr')
  const frenchTracking = page.locator('.market-tracking')
  await expect(frenchTracking.getByRole('list', { name: 'Modifications d’offres suivies', exact: true }).getByRole('listitem')).toHaveCount(3)
  await expect(frenchTracking.getByText('Informations modifiées · Employeur', { exact: true })).toBeVisible()
  await expect(frenchTracking.locator('time[datetime="2026-11-28"]').first()).toHaveText('28 nov. 2026')
  await expect(frenchTracking.getByRole('link', { name: 'Conditions de réutilisation de la source', exact: true })).toHaveAttribute('href', marketSource.license_url)
  expect(writes).toHaveLength(2)
  await language.selectOption('en')

  await page.reload()
  const returned = await openTracking(page)
  await expect(returned.panel.getByRole('heading', { name: `${role} · Berlin`, exact: true })).toBeVisible()
  await expect(returned.panel.getByRole('list', { name: 'Tracked job changes' }).getByRole('listitem')).toHaveCount(3)
  expect(writes).toHaveLength(2)
  expect(reads.filter(path => path === cardPath)).toEqual([cardPath])
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R049-01 shows employer-stated street changes from the exact tracked sources at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const middle = { file_sha256: 'c'.repeat(64), observed_on: '2026-11-27', imported_at: '2026-11-27T13:00:00Z' }
    const earlierStreet = 'Beispielstraße 12, 10997 Berlin'
    const currentStreet = 'Verkehrsplanungsallee 58, 10117 Berlin'
    const unrelatedStreet = 'Andere Beobachtung 3, 10243 Berlin'
    const currentJob = aJob('street-change', title, {
      employer: 'Synthetischer Verkehrsbetrieb (DEMO)',
      published_on: '2026-11-21',
      posted_workplace_address: currentStreet,
      source_record_url: `${source}/records/latest-street`,
    })
    const priorPosting = `${source}/jobs/prior-street`
    const priorRecord = `${source}/records/prior-street`
    const changed = { kind: 'changed', job: currentJob, changed_fields: ['posted_workplace_address'],
      prior_observation: baseline, previous_published_on: currentJob.published_on,
      previous_evidence: { posted_workplace_address: { value: earlierStreet, source_url: priorPosting,
        source_record_url: priorRecord, observation: baseline } } }
    const { writes, unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, {
      observation: batch(middle, [{ ...currentJob, posted_workplace_address: unrelatedStreet }]),
      tracking: { settings: settings(1, 'active'), latest, comparison: { previous: middle, current: latest, changes: [changed] } },
    })
    await page.goto('/')
    const { panel } = await openTracking(page)
    const row = panel.getByRole('article', { name: title, exact: true })
    await expect(row.getByText('Changed fields · Employer-stated address')).toBeVisible()
    const summary = row.getByText('Compare changed fields', { exact: true })
    await summary.press('Enter')
    const entry = summary.locator('..').locator('dl > div')
    await expect(entry).toHaveCount(1)
    const [prior, current] = [entry.locator('dd').nth(0), entry.locator('dd').nth(1)]
    await expect(prior).toContainText(earlierStreet)
    await expect(prior.locator('time')).toHaveAttribute('datetime', baseline.observed_on)
    await expect(prior.getByRole('link', { name: /^Prior source posting/ })).toHaveAttribute('href', priorPosting)
    await expect(prior.getByRole('link', { name: /^Prior observation source/ })).toHaveAttribute('href', priorRecord)
    await expect(current).toContainText(currentStreet)
    await expect(current.locator('time')).toHaveAttribute('datetime', latest.observed_on)
    await expect(current.getByRole('link', { name: /^Current source posting/ })).toHaveAttribute('href', currentJob.source_url)
    await expect(current.getByRole('link', { name: /^Current observation source/ })).toHaveAttribute('href', currentJob.source_record_url)
    await expect(entry).not.toContainText(unrelatedStreet)
    await expect(summary).toBeFocused()
    await entry.screenshot({ path: testInfo.outputPath('tracked-employer-address.png'), animations: 'disabled' })
    expect(writes).toEqual([])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R042 compares each changed Market field with its own dated sources at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const middle = { file_sha256: 'c'.repeat(64), observed_on: '2026-11-27', imported_at: '2026-11-27T13:00:00Z' }
    const olderEmployer = { file_sha256: 'd'.repeat(64), observed_on: '2026-11-25', imported_at: '2026-11-25T13:00:00Z' }
    const currentJob = aJob('returning', title, { employer: 'Verkehrsbetrieb für kommunale Schienenverkehrsplanung und regionale Fahrgastinformation (DEMO)', published_on: '2026-11-26',
      source_record_url: `${source}/records/latest-returning` })
    const oldEmployer = 'Verkehrsforschungsgesellschaft für nachhaltige Mobilität und Nahverkehr (DEMO)'
    const reposted = {
      kind: 'reposted', job: currentJob, changed_fields: ['published_on', 'employer'],
      prior_observation: baseline, previous_published_on: '2026-11-21',
      previous_evidence: {
        published_on: { value: '2026-11-21', source_url: `${source}/jobs/dated-returning`,
          source_record_url: `${source}/jobs/dated-returning`, observation: baseline },
        employer: { value: oldEmployer, source_url: `${source}/jobs/employer-returning`,
          source_record_url: `${source}/records/employer-returning`, observation: olderEmployer },
      },
    }
    const browsingJob = { ...currentJob, employer: 'Arbeitgeber aus dem Browsing-Batch (DEMO)', published_on: '2026-11-27',
      source_url: `${source}/jobs/browsing-returning`, source_record_url: `${source}/records/browsing-returning` }
    const newPosting = { ...changes[0], job: { ...changes[0].job, title: 'Neue Stelle im kommunalen Verkehr (DEMO)' } }
    const options = {
      observation: batch(middle, [browsingJob]),
      tracking: { settings: settings(1, 'active'), latest, comparison: { previous: middle, current: latest, changes: [reposted, newPosting] } },
      readFailed: false,
      readObservation(route) {
        if (this.readFailed) return route.fulfill({ status: 503, json: {} })
        return route.fulfill({ json: this.observation })
      },
    }
    const { writes, unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, options)
    await page.goto('/')
    const reveal = async (explorer, panel) => {
      const row = panel.getByRole('article', { name: title, exact: true }).filter({ hasText: 'Reposted' })
      const summary = row.getByText('Compare changed fields', { exact: true })
      const disclosure = summary.locator('..')
      await expect(panel.getByText(/is separate from this tracking comparison/)).toBeVisible()
      await expect(row.getByRole('button', { name: 'Show in observed postings', exact: true })).toHaveCount(0)
      await expect(row.getByText(currentJob.employer, { exact: true }).first()).toBeVisible()
      await expect(row.getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', currentJob.source_url)
      await expect(row.getByRole('link', { name: 'View observation source', exact: true })).toHaveAttribute('href', currentJob.source_record_url)
      const newRow = panel.getByRole('article', { name: newPosting.job.title, exact: true })
      await expect(newRow).toBeVisible()
      await expect(newRow.getByText('Compare changed fields', { exact: true })).toHaveCount(0)
      await expect(disclosure).toHaveJSProperty('open', false)
      await expect(disclosure.locator('dl')).toBeHidden()
      await summary.press('Enter')
      await expect(summary).toBeFocused()
      await expect(disclosure).toHaveJSProperty('open', true)
      const transition = await disclosure.evaluate(element => getComputedStyle(element, '::details-content').transitionProperty)
      if (width === 900) expect(transition).toBe('none')
      else expect(transition).toContain('block-size')

      const field = name => disclosure.locator('dl > div').filter({ has: page.locator('dt').filter({ hasText: new RegExp(`^${name}$`) }) })
      const links = []
      for (const [name, key, priorValue, currentValue] of [
        ['Publication date', 'published_on', '21 Nov 2026', '26 Nov 2026'],
        ['Employer', 'employer', oldEmployer, currentJob.employer],
      ]) {
        const fieldRow = field(name)
        const values = fieldRow.locator('dd')
        await expect(values).toHaveCount(2)
        const previousValue = values.nth(0)
        const latestValue = values.nth(1)
        const evidence = reposted.previous_evidence[key]
        await expect(previousValue).toContainText('Previous observation')
        await expect(previousValue).toContainText(priorValue)
        await expect(previousValue.locator(`time[datetime="${evidence.observation.observed_on}"]`)).toBeVisible()
        await expect(latestValue).toContainText('Current observation')
        await expect(latestValue).toContainText(currentValue)
        await expect(latestValue.locator(`time[datetime="${latest.observed_on}"]`)).toBeVisible()
        await expect(latestValue).not.toContainText(browsingJob.employer)
        const priorPosting = previousValue.getByRole('link', { name: `Prior source posting for ${name}`, exact: true })
        const priorRecord = previousValue.getByRole('link', { name: `Prior observation source for ${name}`, exact: true })
        const currentPosting = latestValue.getByRole('link', { name: `Current source posting for ${name}`, exact: true })
        const currentRecord = latestValue.getByRole('link', { name: `Current observation source for ${name}`, exact: true })
        await expect(priorPosting).toHaveAttribute('href', evidence.source_url)
        links.push(priorPosting)
        if (evidence.source_record_url === evidence.source_url) {
          await expect(priorRecord).toHaveCount(0)
        } else {
          await expect(priorRecord).toHaveAttribute('href', evidence.source_record_url)
          links.push(priorRecord)
        }
        await expect(currentPosting).toHaveAttribute('href', currentJob.source_url)
        await expect(currentRecord).toHaveAttribute('href', currentJob.source_record_url)
        links.push(currentPosting, currentRecord)
      }
      for (const link of links) {
        await page.keyboard.press('Tab')
        await expect(link).toBeFocused()
        expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      }
      expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
      const [previousBox, currentBox] = await field('Employer').locator('dd').evaluateAll(values =>
        values.map(value => value.getBoundingClientRect().toJSON()))
      if (width === 1440) {
        expect(currentBox.x).toBeGreaterThan(previousBox.x)
        expect(currentBox.y).toBe(previousBox.y)
      } else {
        expect(currentBox.x).toBe(previousBox.x)
        expect(currentBox.y).toBeGreaterThan(previousBox.y)
      }
      if (!options.readFailed) {
        options.readFailed = true
        await explorer.getByRole('button', { name: 'Refresh observations', exact: true }).press('Enter')
        await expect(explorer.getByRole('alert')).toContainText('The last loaded batch is still available.')
        await expect(disclosure).toHaveJSProperty('open', true)
        for (const link of links) await expect(link).toBeVisible()
        await expect(field('Employer').locator('dd').nth(1)).toContainText(currentJob.employer)
        options.readFailed = false
      }
      await summary.press('Enter')
      await expect(summary).toBeFocused()
      await expect(disclosure.locator('dl')).toBeHidden()
      await summary.press('Enter')
      return disclosure
    }
    const opened = await openTracking(page)
    const comparisonDisclosure = await reveal(opened.explorer, opened.panel)
    await comparisonDisclosure.screenshot({ path: testInfo.outputPath('tracked-field-comparison.png'), animations: 'disabled' })
    await page.reload()
    const reopened = await openTracking(page)
    await reveal(reopened.explorer, reopened.panel)
    expect(writes).toEqual([])
    expect(unexpected).toEqual([])
    expect(diagnostics.filter(message => !message.includes('status of 503'))).toEqual([])
  })
}

test('tracking preserves a retained condition conflict and ignores incomparable batches at 900×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const external = { settings: settings(3, 'paused', { region: 'DE-BE', role: null }), latest, comparison }
  const incompatible = batch({ ...latest, observed_on: '2026-11-29', file_sha256: 'f'.repeat(64) }, [aJob('uncomparable', 'Unvergleichbare Beobachtung (DEMO)')],
    { comparable: false, source: { ...marketSource, posting_id_namespace: undefined } })
  let reject = true
  const options = {
    observation: update, tracking: { settings: settings(2, 'active', { region: null, role: null }), latest, comparison },
    saveTracking(route, body) {
      if (reject) {
        reject = false
        this.tracking = external
        return route.fulfill({ status: 409, json: { detail: { code: 'market.tracking_revision_conflict' } } })
      }
      this.tracking = { ...this.tracking, settings: settings(body.expected_revision + 1, body.state, body.conditions) }
      return route.fulfill({ json: this.tracking })
    },
    importObservation() { this.observation = incompatible },
  }
  const { reads, writes, unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, options)
  await page.goto('/')
  const { explorer, panel } = await openTracking(page)
  await expect(panel.getByText(/Tracking active/)).toBeVisible()
  const filters = explorer.getByRole('group', { name: 'Observation filters' })
  await filters.getByRole('combobox', { name: 'Region', exact: true }).selectOption('DE-BE')
  await filters.getByRole('combobox', { name: 'Role', exact: true }).selectOption(role)
  await panel.getByRole('button', { name: 'Save tracking conditions', exact: true }).press('Enter')
  await expect(panel.getByRole('alert')).toContainText('Saved tracking changed')
  await expect(panel.getByText(`Retained change · ${role} · Berlin · active`, { exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Apply retained tracking change', exact: true })).toHaveCount(0)
  expect(writes).toHaveLength(1)

  await panel.getByRole('button', { name: 'Read saved tracking', exact: true }).press('Enter')
  await expect(panel.getByText(/Tracking paused/)).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Apply retained tracking change', exact: true })).toBeEnabled()
  expect(writes).toHaveLength(1)
  await panel.getByRole('button', { name: 'Apply retained tracking change', exact: true }).press('Enter')
  await expect(panel.getByRole('heading', { name: `${role} · Berlin`, exact: true })).toBeVisible()
  expect(writes.at(-1)).toEqual({ path: trackingPath, body: { expected_revision: 3, state: 'paused', conditions } })

  const resume = panel.getByRole('button', { name: 'Resume tracking', exact: true })
  await resume.press('Enter')
  await expect(panel.getByText('Tracking resumed.', { exact: true })).toBeVisible()
  expect(writes.at(-1)).toEqual({ path: trackingPath, body: { expected_revision: 4, state: 'active', conditions } })
  await panel.getByRole('button', { name: 'Pause tracking', exact: true }).press('Enter')
  await expect(panel.getByText('Tracking paused.', { exact: true })).toBeVisible()
  expect(writes.at(-1)).toEqual({ path: trackingPath, body: { expected_revision: 5, state: 'paused', conditions } })

  const trackedReads = reads.filter(path => path === trackingPath).length
  await submitFile(explorer)
  await expect.poll(() => reads.filter(path => path === trackingPath).length).toBeGreaterThan(trackedReads)
  await expect(panel.getByText(/The browsing batch observed.*is separate/)).toBeVisible()
  await expect(panel.getByText(/Latest tracked observation 28 Nov 2026/)).toBeVisible()
  await expect(panel.getByRole('list', { name: 'Tracked job changes' }).getByRole('listitem')).toHaveCount(3)
  await expect(panel.getByRole('button', { name: 'Show in observed postings', exact: true })).toHaveCount(0)
  await expect(panel.getByText(/Unvergleichbare Beobachtung/)).toHaveCount(0)
  await panel.getByRole('heading', { name: 'Tracked changes', exact: true }).scrollIntoViewIfNeeded()
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('tablet-tracked-changes.png'), animations: 'disabled' })
  expect(writes).toHaveLength(5)
  expect(unexpected).toEqual([])
  expect(diagnostics.filter(message => !message.includes('status of 409'))).toEqual([])
})

for (const width of [1440, 900]) {
  test(`opens the exact tracked posting and restores observation browsing at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const berlinSite = {
      label: 'Arbeitsstätte Berlin (DEMO)', latitude: 52.52, longitude: 13.41, precision: 'worksite',
      region: 'DE-BE', source_url: `${source}/locations/berlin`,
    }
    const hamburgSite = {
      label: 'Arbeitsstätte Hamburg (DEMO)', latitude: 53.55, longitude: 9.99, precision: 'worksite',
      region: 'DE-HH', source_url: `${source}/locations/hamburg`,
    }
    const industry = 'Verkehr (DEMO)'
    const earlier = {
      industry, period: 'previous', published_on: '2026-11-17',
    }
    const prior = aJob('prior-browsing', 'Vorherige Kartenauswahl (DEMO)', { ...earlier, workplace: berlinSite })
    const target = aJob('tracked-exact', title, {
      employer: 'Beobachteter Arbeitgeber (DEMO)', region: 'DE-HH', industry: 'Forschung (DEMO)', workplace: hamburgSite,
    })
    const sibling = { ...target, source_posting_id: 'same-title-and-url', employer: 'Anderer Arbeitgeber (DEMO)' }
    const missing = { ...target, source_posting_id: 'not-in-batch', employer: 'Fehlender Arbeitgeber (DEMO)' }
    const fill = (prefix, facts) => Array.from({ length: 16 }, (_, index) =>
      aJob(`${prefix}-${index}`, `${prefix} ${index + 1} (DEMO)`, facts))
    const current = fill('Aktuelle Beobachtung', { region: 'DE-HH', industry: target.industry })
    const previous = fill('Frühere Beobachtung', earlier)
    const displayedBatch = batch(latest, [sibling, ...current, target, prior, ...previous,
      aJob('industry-hotspot', 'Aktueller Berliner Verkehr (DEMO)', { industry })])
    const changed = { ...changes[1], job: target }
    const delayedRead = Promise.withResolvers()
    const options = {
      observation: displayedBatch,
      tracking: { settings: settings(1, 'active'), latest, comparison: { previous: baseline, current: latest,
        changes: [changed, { ...changed, job: missing }] } },
      readFailed: false,
      delayRead: false,
      async readObservation(route) {
        if (this.readFailed) return route.fulfill({ status: 503, json: {} })
        if (this.delayRead) await delayedRead.promise
        return route.fulfill({ json: this.observation })
      },
    }
    const { writes, unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, options)
    const localPreference = () => page.evaluate(() => localStorage.getItem('tracer.market.filters.v1'))
    const jumpLabel = 'Show in observed postings'
    const backLabel = 'Back to tracked changes'
    await page.goto('/')
    const { explorer, panel } = await openTracking(page)
    const list = explorer.getByRole('list', { name: 'Observed job results', exact: true })
    const posting = (scope, job) => scope.getByRole('article', { name: job.title, exact: true })
      .filter({ hasText: job.employer ?? job.title })
    const targetRow = posting(list, target)
    const targetSelection = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
    const map = explorer.getByRole('region', { name: 'Map results', exact: true })
    const region = explorer.getByRole('combobox', { name: 'Region', exact: true })
    const period = explorer.getByRole('combobox', { name: 'Publication period', exact: true })
    const roleFilter = explorer.getByRole('combobox', { name: 'Role', exact: true })
    const industryFilter = explorer.getByRole('button', { name: `Clear industry filter ${industry}`, exact: true })
    const back = explorer.getByRole('button', { name: backLabel, exact: true })
    const opener = posting(panel, target).getByRole('button', { name: jumpLabel, exact: true })
    const summary = panel.getByText('Observation tracking', { exact: true })
    const refresh = explorer.getByRole('button', { name: 'Refresh observations', exact: true })
    const resultsView = explorer.getByRole('group', { name: 'Results view', exact: true })
    const save = explorer.getByRole('button', { name: 'Save observation conditions', exact: true })
    await region.selectOption('DE-BE')
    await roleFilter.selectOption(role)
    await save.press('Enter')
    await explorer.getByRole('button', { name: `${industry} 1`, exact: true }).press('Enter')
    await expect(industryFilter).toBeVisible()
    await period.selectOption('previous')
    await expect(list.getByRole('listitem')).toHaveCount(15)
    await explorer.getByRole('button', { name: 'Show more postings', exact: true }).press('Enter')
    await expect(list.getByRole('listitem')).toHaveCount(17)
    await posting(list, prior).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
    await expect(posting(map, prior).getByRole('link', { name: berlinSite.label, exact: true })).toBeVisible()
    if (width === 1440) await posting(map, prior).getByRole('button', { name: 'Show in list', exact: true }).press('Enter')
    await expect(targetRow).toHaveCount(0)
    await expect(posting(panel, missing).getByRole('button', { name: jumpLabel, exact: true })).toHaveCount(0)
    await expect(panel.getByRole('button', { name: jumpLabel, exact: true })).toHaveCount(1)
    expect((await opener.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    const stored = await localPreference()

    await opener.press('Enter')
    await expect(targetRow.locator('..')).toBeFocused()
    await expect(posting(list, sibling).getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', target.source_url)
    await expect(targetRow.getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', target.source_url)
    await expect(roleFilter).toHaveValue(role)
    await expect(save).toHaveCount(0)
    expect((await back.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await page.screenshot({ path: testInfo.outputPath('tracked-posting-list.png'), animations: 'disabled' })
    await targetRow.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
    await expect(map).toBeFocused()
    const mapPosting = posting(map, target)
    await expect(mapPosting.getByRole('link', { name: hamburgSite.label, exact: true })).toHaveAttribute('href', hamburgSite.source_url)

    options.readFailed = true
    await refresh.press('Enter')
    await expect(explorer.getByRole('alert')).toContainText('The last loaded batch is still available.')
    await expect(mapPosting).toBeVisible()
    await expect(back).toBeVisible()
    options.readFailed = false

    if (width === 900) {
      await mapPosting.getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
      await expect(page.getByRole('region', { name: 'Market posting link', exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Back to Market', exact: true }).press('Enter')
      await expect(targetSelection).toBeFocused()
      await expect(mapPosting.getByRole('link', { name: hamburgSite.label, exact: true })).toBeVisible()
    }
    await mapPosting.getByRole('button', { name: 'Show in list', exact: true }).press('Enter')
    await expect(targetRow.locator('..')).toBeFocused()
    await back.press('Enter')
    await expect(width === 1440 ? opener : summary).toBeFocused()
    await expect(region).toHaveValue('DE-BE')
    await expect(roleFilter).toHaveValue(role)
    await expect(period).toHaveValue('previous')
    await expect(industryFilter).toBeVisible()
    await expect(list.getByRole('listitem')).toHaveCount(17)
    await expect(targetRow).toHaveCount(0)
    await expect(back).toHaveCount(0)
    if (width === 900) {
      await expect(posting(map, prior).getByRole('link', { name: berlinSite.label, exact: true })).toBeVisible()
    } else {
      await expect(resultsView.getByRole('button', { name: 'List', exact: true })).toHaveAttribute('aria-pressed', 'true')
    }
    expect(await localPreference()).toEqual(stored)

    options.observation = { ...displayedBatch, file_sha256: 'e'.repeat(64), observed_on: '2026-11-29' }
    options.delayRead = true
    const readStarted = page.waitForRequest(request => request.url() === `${api}${observationsPath}`)
    try {
      await explorer.getByRole('button', { name: /^(Refresh observations|Retry observation read)$/ }).press('Enter')
      await readStarted
      await opener.press('Enter')
      await expect(targetRow.locator('..')).toBeFocused()
      await targetRow.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
      await expect(map).toBeFocused()
      await expect(mapPosting).toBeVisible()
    } finally {
      delayedRead.resolve()
    }
    await expect(back).toHaveCount(0)
    await expect(panel.getByRole('button', { name: jumpLabel, exact: true })).toHaveCount(0)
    await expect(region).toHaveValue('DE-BE')
    await expect(roleFilter).toHaveValue(role)
    await expect(period).toHaveValue('previous')
    await expect(industryFilter).toBeVisible()
    await expect(resultsView.getByRole('button', { name: width === 1440 ? 'List' : 'Map', exact: true }))
      .toHaveAttribute('aria-pressed', 'true')
    await expect(width === 1440 ? explorer.getByRole('heading', { name: 'Observed postings', exact: true }) : map).toBeFocused()
    await expect(targetSelection).toHaveCount(0)
    expect(await localPreference()).toEqual(stored)
    expect(writes).toEqual([])
    expect(unexpected).toEqual([])
    expect(diagnostics.filter(message => !message.includes('status of 503'))).toEqual([])
  })
}

test('tracking refreshes when a batch browsed during pause is imported again after resume', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const options = {
    observation: update, tracking: { settings: settings(2, 'paused', conditions), latest: baseline, comparison: null },
    saveTracking(route, body) {
      this.tracking = { ...this.tracking, settings: settings(3, body.state, body.conditions) }
      return route.fulfill({ json: this.tracking })
    },
    importObservation() { this.tracking = { ...this.tracking, latest, comparison } },
  }
  const { reads, writes, unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, options)
  await page.goto('/')
  const { explorer, panel } = await openTracking(page)
  await expect(panel.getByText(/Tracking paused/)).toBeVisible()
  await panel.getByRole('button', { name: 'Resume tracking', exact: true }).press('Enter')
  await expect(panel.getByText('Tracking resumed.', { exact: true })).toBeVisible()
  const priorReads = reads.filter(path => path === trackingPath).length
  await submitFile(explorer)
  await expect(panel.getByRole('list', { name: 'Tracked job changes', exact: true }).getByRole('listitem')).toHaveCount(3)
  expect(reads.filter(path => path === trackingPath)).toHaveLength(priorReads + 1)
  expect(writes).toHaveLength(2)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R044-04 Market distinguishes captured workplaces with the same name at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const placeLabel = 'Zentrum für kommunale Schienenverkehrsentwicklung und barrierefreie Fahrgastinformation (DEMO)'
    const firstSite = {
      label: placeLabel, latitude: 52.52017, longitude: 13.40513, precision: 'worksite',
      region: 'DE-BE', source_url: `${source}/locations/earlier-first`,
    }
    const secondSite = {
      label: placeLabel, latitude: 52.53723, longitude: 13.42731, precision: 'city',
      source_url: `${source}/locations/earlier-second`,
    }
    const latestSite = { ...firstSite, latitude: 53.55, longitude: 9.99, source_url: `${source}/locations/latest` }
    const job = aJob('moved', title, { workplace: latestSite, source_record_url: `${source}/records/moved` })
    const legacy = aJob('legacy', 'Ältere Beobachtung ohne Standortbeleg (DEMO)')
    const changed = {
      kind: 'changed', job, changed_fields: ['workplaces'], prior_observation: baseline, previous_published_on: null,
      previous_evidence: {
        workplaces: { value: [firstSite, secondSite], source_url: `${source}/jobs/moved?edition=old`, observation: baseline },
      },
    }
    const oldResponse = { kind: 'changed', job: legacy, changed_fields: ['workplaces', 'work_mode'], prior_observation: baseline, previous_published_on: null }
    const { writes, unexpected, diagnostics } = await mockMarket({ page, context, baseURL }, {
      observation: batch(latest, [job, legacy]),
      tracking: { settings: settings(1, 'active'), latest, comparison: { previous: baseline, current: latest, changes: [changed, oldResponse] } },
    })
    await page.goto('/')
    const { panel } = await openTracking(page)
    const row = panel.getByRole('article', { name: title, exact: true })
    const summary = row.getByText('Compare changed fields', { exact: true })
    await summary.press('Enter')
    await expect(summary).toBeFocused()
    const evidenceOverflow = await summary.evaluate(element => getComputedStyle(element.parentElement, '::details-content').overflow)
    expect(evidenceOverflow).toBe('clip')
    const places = row.getByRole('list', { name: 'Prior workplaces', exact: true })
    const entries = places.getByRole('listitem')
    await expect(entries).toHaveCount(2)
    const first = entries.nth(0)
    const second = entries.nth(1)
    for (const [entry, site] of [[first, firstSite], [second, secondSite]]) {
      await expect(entry).toContainText(placeLabel)
      await expect(entry).toContainText(String(site.latitude))
      await expect(entry).toContainText(String(site.longitude))
      const link = entry.getByRole('link', { name: /^Prior workplace source for / })
      await expect(link).toHaveAttribute('href', site.source_url)
      await page.keyboard.press('Tab')
      await expect(link).toBeFocused()
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }
    await expect(first).toContainText('Berlin')
    await expect(second).toContainText('Approximate city')
    await expect(second).not.toContainText('Berlin')
    const posting = row.getByRole('link', { name: 'Prior source posting for Workplaces', exact: true })
    await expect(posting).toHaveAttribute('href', changed.previous_evidence.workplaces.source_url)
    await page.keyboard.press('Tab')
    await expect(posting).toBeFocused()
    const previousEvidence = places.locator('xpath=ancestor::dd')
    await expect(previousEvidence.locator('time')).toHaveAttribute('datetime', baseline.observed_on)
    const currentPlaces = row.getByRole('list', { name: 'Current workplaces', exact: true })
    const currentEvidence = currentPlaces.locator('xpath=ancestor::dd')
    await expect(currentEvidence.locator('time')).toHaveAttribute('datetime', latest.observed_on)
    const currentEntry = currentPlaces.getByRole('listitem')
    await expect(currentEntry).toHaveCount(1)
    await expect(currentEntry).toContainText(placeLabel)
    await expect(currentEntry).toContainText(String(latestSite.latitude))
    await expect(currentEntry).toContainText(String(latestSite.longitude))
    const currentSite = currentEntry.getByRole('link', { name: /^Current workplace source for / })
    const currentPosting = currentEvidence.getByRole('link', { name: 'Current source posting for Workplaces', exact: true })
    const currentRecord = currentEvidence.getByRole('link', { name: 'Current observation source for Workplaces', exact: true })
    for (const [link, url] of [[currentSite, latestSite.source_url], [currentPosting, job.source_url], [currentRecord, job.source_record_url]]) {
      await expect(link).toHaveAttribute('href', url)
      await page.keyboard.press('Tab')
      await expect(link).toBeFocused()
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }
    const legacyRow = panel.getByRole('article', { name: legacy.title, exact: true })
    await legacyRow.getByText('Compare changed fields', { exact: true }).press('Enter')
    const legacyFields = legacyRow.locator('dl > div')
    await expect(legacyFields).toHaveCount(2)
    for (const legacyField of await legacyFields.all()) {
      const legacyPrevious = legacyField.locator('dd').nth(0)
      const legacyCurrent = legacyField.locator('dd').nth(1)
      await expect(legacyPrevious).toContainText('Previous value unavailable')
      await expect(legacyPrevious.locator('time, a')).toHaveCount(0)
      await expect(legacyCurrent).toContainText('Value not stated')
      await expect(legacyCurrent.locator('time')).toHaveAttribute('datetime', latest.observed_on)
    }
    await expect(legacyRow.getByRole('list', { name: 'Current workplaces', exact: true })).toHaveCount(0)
    await summary.press('Enter')
    await expect(places).toBeHidden()
    await expect(summary).toBeFocused()
    expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    expect(writes).toEqual([])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}
