import { expect, test } from '@playwright/test'
import { answerAppSettings } from './fixtures/app-settings.mjs'

const api = 'http://127.0.0.1:8000'
const sourceUrl = 'https://commute.example.test'
const observationPath = 'GET /market/observation'
const sourcePath = 'GET /market/commute/source'
const estimatePath = 'POST /market/commute/estimate'
const title = 'Werkstudentin für Schienenverkehrsplanung und datengestützte Fahrgastinformation (DEMO)'
const sites = [
  { latitude: 52.54, longitude: 13.4, label: 'Verkehrscampus (DEMO)', precision: 'worksite', source_url: `${sourceUrl}/site/one`, region: 'DE-BE' },
  { latitude: 52.56, longitude: 13.43, label: 'Verkehrscampus (DEMO)', precision: 'worksite', source_url: `${sourceUrl}/site/two`, region: 'DE-BE' },
]
const observed = {
  source_posting_id: 'transit-planning',
  title, employer: null, role: 'Werkstudent', industry: null,
  source_url: `${sourceUrl}/jobs/transit-planning`,
  published_on: '2026-11-22', region: 'DE-BE', work_mode: 'hybrid',
  workplace: null, workplaces: sites, card_key: null, period: 'current',
}
const observation = {
  schema_version: 1, file_sha256: 'a'.repeat(64), imported_at: '2026-11-29T10:10:00Z', observed_on: '2026-11-29',
  source: { name: 'Synthetic observations', url: `${sourceUrl}/jobs`, reuse_basis: 'user-provided', license_url: null, attribution: null },
  cohort: { label: 'Verkehrsplanung (DEMO)', method_version: '1', country_code: 'DE' },
  previous: { start_on: '2026-11-15', end_before: '2026-11-22', complete: true },
  current: { start_on: '2026-11-22', end_before: '2026-11-29', complete: true },
  comparable: true, jobs: [observed],
}
const routeSource = {
  id: 'synthetic-december', service_start: '2026-12-01', service_end: '2026-12-12',
  stations: [{ id: '1:demo-origin', label: 'Öffentlicher Startbahnhof (DEMO)' }],
  timetable: {
    name: 'Synthetic timetable', url: `${sourceUrl}/timetable`, license_url: `${sourceUrl}/license/timetable`,
    attribution: 'Synthetic timetable publisher', released_on: '2026-11-28',
  },
  street_graph: {
    name: 'Synthetic street graph', url: `${sourceUrl}/streets`, license_url: `${sourceUrl}/license/streets`,
    attribution: 'Synthetic street graph publisher', released_on: '2026-11-27',
  },
}
const planned = {
  status: 'planned', requested_at: '2026-12-01T09:00:00+01:00',
  departure_at: '2026-12-01T09:05:00+01:00', arrival_at: '2026-12-01T09:14:00+01:00',
  elapsed_seconds: 840, modes: ['BUS', 'WALK'],
}

async function openObservedMarket({ page, context, baseURL }, handlers = {}) {
  const requests = []
  const estimates = []
  const unexpected = []
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const routes = {
    'GET /posting/card': route => route.fulfill({ json: [] }),
    [observationPath]: route => route.fulfill({ json: observation }),
    [sourcePath]: route => route.fulfill({ json: routeSource }),
    [estimatePath]: route => route.fulfill({ json: planned }),
    ...handlers,
  }
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const key = `${request.method()} ${url.pathname}`
    if (url.origin === api && Object.hasOwn(routes, key)) {
      requests.push(key)
      if (key === estimatePath) estimates.push(request.postDataJSON())
      return routes[key](route)
    }
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) return route.continue()
    unexpected.push(`${request.method()} ${request.url()}`)
    return route.abort('blockedbyclient')
  })
  await answerAppSettings(context, { emptyHome: true })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Market', exact: true }).press('Enter')
  await page.getByText('Explore observed jobs', { exact: true }).press('Enter')
  const jobs = page.getByRole('list', { name: 'Observed job results' })
  const job = jobs.getByRole('article', { name: title })
  const map = page.getByRole('region', { name: 'Map results' })
  return { requests, estimates, unexpected, errors, job, map }
}

function commuteFields(map) {
  return {
    disclosure: map.getByText('Commute options', { exact: true }),
    confirm: map.getByLabel('Confirm this workplace', { exact: true }),
    origin: map.getByRole('combobox', { name: 'Starting station' }),
    date: map.getByLabel('Departure date', { exact: true }),
    time: map.getByLabel('Departure time', { exact: true }),
    check: map.getByRole('button', { name: 'Check commute', exact: true }),
  }
}

async function enterTrip(fields, date = '2026-12-01', time = '09:00') {
  await expect(fields.confirm).toBeEnabled()
  await fields.confirm.focus()
  await expect(fields.confirm).toBeFocused()
  await fields.confirm.press('Space')
  await expect(fields.confirm).toBeChecked()
  await fields.origin.selectOption(routeSource.stations[0].id)
  await fields.date.fill(date)
  await fields.time.fill(time)
}

for (const width of [1440, 900]) {
  test(`NS-11 uses the chosen same-name worksite and evaluates a sourced commute at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const { requests, estimates, unexpected, errors, job, map } = await openObservedMarket({ page, context, baseURL })
    await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.56.*on map$/ }).press('Enter')
    await expect(map.locator('.leaflet-container')).toBeVisible()
    await expect(map.getByRole('link', { name: 'Verkehrscampus (DEMO)', exact: true })).toHaveAttribute('href', sites[1].source_url)
    await expect(map.getByText('Hybrid', { exact: true })).toBeVisible()
    const fields = commuteFields(map)
    expect(requests).not.toContain(sourcePath)
    await fields.disclosure.press('Enter')
    await expect(fields.confirm).not.toBeChecked()
    await expect(fields.origin).toHaveValue('')
    await expect(fields.date).toHaveValue('')
    await expect(fields.time).toHaveValue('')
    expect(estimates).toEqual([])

    if (width === 900) {
      const language = page.locator('.app-shell__language')
      await language.selectOption('fr')
      const frenchMap = page.getByRole('region', { name: 'Résultats cartographiques', exact: true })
      await frenchMap.getByRole('button', { name: 'Rechercher un trajet', exact: true }).press('Enter')
      await expect(frenchMap.getByRole('alert')).toHaveText('Confirmez le lieu de travail et renseignez les informations de départ.')
      await expect(frenchMap.getByRole('checkbox', { name: 'Confirmer ce lieu de travail', exact: true })).toBeFocused()
      await expect(frenchMap.getByText(/Coordonnées du lieu de travail 52,56°/)).toBeVisible()
      expect(estimates).toEqual([])
      await language.selectOption('en')
    }
    await enterTrip(fields)
    for (const field of [fields.confirm.locator('..'), fields.origin, fields.date, fields.time, fields.check]) {
      const control = await field.boundingBox()
      expect(control.width).toBeGreaterThanOrEqual(44)
      expect(control.height).toBeGreaterThanOrEqual(44)
    }
    await fields.check.press('Enter')
    await expect(map.getByRole('heading', { name: 'Planned commute' })).toBeVisible()
    await expect(map.getByText(/14\s*(?:min|minutes)/i)).toBeVisible()
    await expect(map.getByText(/09:05/)).toBeVisible()
    await expect(map.getByText(/09:14/)).toBeVisible()
    await expect(map.getByRole('region', { name: 'Planned commute' })).not.toContainText('GMT')
    await expect(map.getByRole('link', { name: routeSource.timetable.name })).toHaveAttribute('href', routeSource.timetable.url)
    await expect(map.getByRole('link', { name: routeSource.street_graph.name })).toHaveAttribute('href', routeSource.street_graph.url)
    expect(estimates).toEqual([{
      observation_sha256: observation.file_sha256, source_posting_id: observed.source_posting_id, workplace_index: 1,
      route_source_id: routeSource.id, origin_stop_id: '1:demo-origin', departure_local: '2026-12-01T09:00', workplace_confirmed: true,
    }])
    await fields.check.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('market-commute-form.png'), animations: 'disabled' })
    await map.getByRole('region', { name: 'Planned commute' }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('market-commute-result.png'), animations: 'disabled' })
    if (width === 900) {
      const language = page.locator('.app-shell__language')
      await language.selectOption('fr')
      const frenchMap = page.getByRole('region', { name: 'Résultats cartographiques', exact: true })
      const journey = frenchMap.getByRole('region', { name: 'Trajet proposé', exact: true })
      await expect(journey.getByText('14 minutes', { exact: true })).toBeVisible()
      await expect(journey.getByText(/1 déc\. 2026.*09:05/)).toHaveAttribute('datetime', planned.departure_at)
      await expect(frenchMap.getByRole('combobox', { name: 'Arrêt ou gare de départ', exact: true })).toHaveValue(routeSource.stations[0].id)
      await expect(frenchMap.getByRole('link', { name: 'Conditions de réutilisation des horaires', exact: true })).toHaveAttribute('href', routeSource.timetable.license_url)
      expect(estimates).toHaveLength(1)
      await language.selectOption('en')
    }
    await fields.time.fill('09:01')
    await expect(map.getByRole('heading', { name: 'Planned commute' })).toHaveCount(0)
    expect(estimates).toHaveLength(1)
    await map.getByRole('button', { name: 'Show in list', exact: true }).press('Enter')
    await expect(job).toBeVisible()
    expect(unexpected).toEqual([])
    expect(errors).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R048-06 distinguishes repeated Berlin arrival and departure at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const source = { ...routeSource, id: 'synthetic-berlin-october', service_start: '2026-10-24', service_end: '2026-10-26',
      timetable: { ...routeSource.timetable, released_on: '2026-10-22' },
      street_graph: { ...routeSource.street_graph, released_on: '2026-10-20' } }
    const repeated = { status: 'planned', requested_at: '2026-10-25T01:58:00+02:00',
      departure_at: '2026-10-25T02:05:00+02:00', arrival_at: '2026-10-25T02:05:00+01:00', elapsed_seconds: 4020, modes: ['RAIL'] }
    const { job, map, estimates, unexpected, errors } = await openObservedMarket({ page, context, baseURL }, {
      [sourcePath]: route => route.fulfill({ json: source }),
      [estimatePath]: route => route.fulfill({ json: repeated }),
    })
    await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.56.*on map$/ }).press('Enter')
    const fields = commuteFields(map)
    await fields.disclosure.press('Enter')
    await enterTrip(fields, '2026-10-25', '01:58')
    await fields.check.press('Enter')

    const result = map.getByRole('region', { name: 'Planned commute' })
    await expect(result.getByText('67 minutes', { exact: true })).toBeVisible()
    const departure = result.getByRole('term').filter({ hasText: 'Planned departure' }).locator('..').locator('time')
    const arrival = result.getByRole('term').filter({ hasText: 'Planned arrival' }).locator('..').locator('time')
    await expect(departure).toHaveAttribute('datetime', repeated.departure_at)
    await expect(arrival).toHaveAttribute('datetime', repeated.arrival_at)
    await expect(departure).toHaveText('25 Oct 2026, 02:05 GMT+02:00')
    await expect(arrival).toHaveText('25 Oct 2026, 02:05 GMT+01:00')
    const accessibleResult = await result.ariaSnapshot()
    expect(accessibleResult).toContain('02:05 GMT+02:00')
    expect(accessibleResult).toContain('02:05 GMT+01:00')
    await expect(map.getByRole('link', { name: source.timetable.name })).toHaveAttribute('href', source.timetable.url)
    expect(estimates).toEqual([{
      observation_sha256: observation.file_sha256, source_posting_id: observed.source_posting_id, workplace_index: 1,
      route_source_id: source.id, origin_stop_id: '1:demo-origin', departure_local: '2026-10-25T01:58', workplace_confirmed: true,
    }])
    expect(unexpected).toEqual([])
    expect(errors).toEqual([])
    await result.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('berlin-clock-change.png'), animations: 'disabled' })
    if (width === 1440) {
      await page.locator('.app-shell__language').selectOption('de')
      const germanJourney = page.getByRole('region', { name: 'Geplanter Arbeitsweg', exact: true })
      const germanDeparture = germanJourney.locator('time').nth(0)
      const germanArrival = germanJourney.locator('time').nth(1)
      await expect(germanDeparture).toHaveText(/25\. Okt\. 2026, 02:05.*\+02:00$/)
      await expect(germanArrival).toHaveText(/25\. Okt\. 2026, 02:05.*\+01:00$/)
      await expect(germanDeparture).toHaveAttribute('datetime', repeated.departure_at)
      await expect(germanArrival).toHaveAttribute('datetime', repeated.arrival_at)
      expect(estimates).toHaveLength(1)
    }
  })
}

test('NS-11 cancels a replaced selection and preserves the current trip on retry', async ({ page, context, baseURL }) => {
  const held = Promise.withResolvers()
  const started = Promise.withResolvers()
  let estimateCount = 0
  const { estimates, unexpected, errors, job, map } = await openObservedMarket({ page, context, baseURL }, {
    [estimatePath]: async route => {
      const attempt = ++estimateCount
      if (attempt === 1) {
        started.resolve()
        await held.promise
      }
      if (attempt === 2) return route.fulfill({ status: 503, json: { detail: { code: 'market.commute_unavailable' } } })
      if (attempt === 3) return route.fulfill({ json: { status: 'outside_graph' } })
      return route.fulfill({ json: planned })
    },
  })
  try {
    await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.54.*on map$/ }).press('Enter')
    let fields = commuteFields(map)
    await fields.disclosure.press('Enter')
    await enterTrip(fields)
    const firstRequest = page.waitForRequest(request => request.method() === 'POST' && request.url() === `${api}/market/commute/estimate`)
    await fields.check.press('Enter')
    await started.promise
    const original = await firstRequest

    await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.56.*on map$/ }).press('Enter')
    fields = commuteFields(map)
    await fields.disclosure.press('Enter')
    await expect(fields.origin).toHaveValue('')
    held.resolve()
    await original.response()
    await expect.poll(() => original.failure()?.errorText).toBe('net::ERR_ABORTED')
    await expect(map.getByRole('heading', { name: 'Planned commute' })).toHaveCount(0)
    await enterTrip(fields)
    await fields.check.press('Enter')
    await expect(map.getByRole('alert')).toContainText(/try again/i)
    await expect(fields.origin).toHaveValue(routeSource.stations[0].id)
    await expect(fields.time).toHaveValue('09:00')
    await fields.check.press('Enter')
    await expect(map.getByText('The starting station or workplace is outside the covered route network.', { exact: true })).toBeVisible()
    await expect(map.getByRole('heading', { name: 'Planned commute' })).toHaveCount(0)
    expect(estimates.map(body => body.workplace_index)).toEqual([0, 1, 1])
    expect(unexpected).toEqual([])
    expect(errors).toEqual([])
  } finally {
    held.resolve()
  }
})

test('NS-11 checks for a configured source only on demand', async ({ page, context, baseURL }) => {
  const { requests, estimates, unexpected, errors, job, map } = await openObservedMarket({ page, context, baseURL }, {
    [sourcePath]: route => route.fulfill({ json: null }),
  })
  await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.54.*on map$/ }).press('Enter')
  expect(requests).not.toContain(sourcePath)
  const fields = commuteFields(map)
  await fields.disclosure.press('Enter')
  await expect(map.getByText('No route source is connected.', { exact: true })).toBeVisible()
  expect(requests.filter(request => request === sourcePath)).toHaveLength(1)
  expect(estimates).toEqual([])
  expect(unexpected).toEqual([])
  expect(errors).toEqual([])
})

test('NS-11 keeps a city-level location visible without requesting an estimate', async ({ page, context, baseURL }) => {
  const approximate = { ...observed, workplaces: [{ ...sites[0], precision: 'city' }] }
  const { requests, estimates, unexpected, errors, job, map } = await openObservedMarket({ page, context, baseURL }, {
    [observationPath]: route => route.fulfill({ json: { ...observation, jobs: [approximate] } }),
  })
  await job.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
  await expect(map.getByText(/Approximate city/)).toBeVisible()
  await expect(map.getByText('Choose an exact workplace to check the commute. This location is approximate.', { exact: true })).toBeVisible()
  await expect(commuteFields(map).confirm).toHaveCount(0)
  expect(requests).not.toContain(sourcePath)
  expect(estimates).toEqual([])
  expect(unexpected).toEqual([])
  expect(errors).toEqual([])
})

test('NS-11 cancels route source discovery when leaving the observed jobs panel', async ({ page, context, baseURL }) => {
  const release = Promise.withResolvers()
  let reads = 0
  const { requests, estimates, unexpected, errors, job, map } = await openObservedMarket({ page, context, baseURL }, {
    [sourcePath]: async route => {
      if (++reads === 1) {
        await release.promise
        return route.fulfill({ json: routeSource })
      }
      return route.fulfill({ json: null })
    },
  })
  const parent = page.getByText('Explore observed jobs', { exact: true })
  try {
    await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.54.*on map$/ }).press('Enter')
    const sourceRequest = page.waitForRequest(request => request.url() === `${api}/market/commute/source`)
    await commuteFields(map).disclosure.press('Enter')
    const pending = await sourceRequest
    await parent.press('Enter')
    await expect(map).not.toBeVisible()
    release.resolve()
    await pending.response()
    await expect.poll(() => pending.failure()?.errorText).toBe('net::ERR_ABORTED')

    await parent.press('Enter')
    await commuteFields(map).disclosure.press('Enter')
    await expect(map.getByText('No route source is connected.', { exact: true })).toBeVisible()
    expect(requests.filter(request => request === sourcePath)).toHaveLength(2)
    expect(estimates).toEqual([])
    expect(unexpected).toEqual([])
    expect(errors).toEqual([])
  } finally {
    release.resolve()
  }
})

test('NS-11 verifies the requested time and distinguishes unavailable transit outcomes', async ({ page, context, baseURL }) => {
  const replies = [
    { json: { ...planned, requested_at: '2026-12-01T08:00:00+01:00',
      departure_at: '2026-12-01T08:05:00+01:00', arrival_at: '2026-12-01T08:14:00+01:00' } },
    { json: { ...planned, elapsed_seconds: 3600 } },
    { status: 502, json: { detail: { code: 'market.commute_observation_changed' } } },
    { json: { status: 'no_stop_access' } },
    { json: { status: 'walking_preferred' } },
    { json: { status: 'no_transit' } },
    { json: planned },
    { json: { ...planned, arrival_at: '2026-12-01T09:14:00.000001+01:00', elapsed_seconds: 841 } },
  ]
  let attempt = 0
  const { estimates, unexpected, errors, job, map } = await openObservedMarket({ page, context, baseURL }, {
    [estimatePath]: route => route.fulfill(replies[attempt++]),
  })
  await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.54.*on map$/ }).press('Enter')
  const fields = commuteFields(map)
  await fields.disclosure.press('Enter')
  await enterTrip(fields)
  for (let index = 0; index < 3; index += 1) {
    await fields.check.press('Enter')
    await expect(map.getByRole('alert')).toHaveText('Could not check the commute. Try again.')
    await expect(fields.check).toBeEnabled()
    await expect(fields.time).toHaveValue('09:00')
    await expect(map.getByRole('heading', { name: 'Planned commute' })).toHaveCount(0)
  }
  for (const message of ['No public transport stop is reachable for this route.',
    'The planner preferred walking for this departure.',
    'No planned public transport journey was found for this departure.']) {
    await fields.check.press('Enter')
    await expect(map.getByRole('status').filter({ hasText: message })).toBeVisible()
    await expect(map.getByRole('heading', { name: 'Planned commute' })).toHaveCount(0)
  }
  await fields.check.press('Enter')
  await expect(map.getByRole('heading', { name: 'Planned commute' })).toBeVisible()
  await expect(map.getByText('14 minutes', { exact: true })).toBeVisible()
  await fields.check.press('Enter')
  await expect(map.getByText('15 minutes', { exact: true })).toBeVisible()
  expect(estimates).toHaveLength(replies.length)
  expect(unexpected).toEqual([])
  expect(errors).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R048-01/02 distinguishes unavailable search and network outcomes at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const outcomes = [
      [{ status: 'outside_service' }, 'The route source has no timetable coverage for this departure date.'],
      [{ status: 'outside_graph' }, 'The starting station or workplace is outside the covered route network.'],
      [{ status: 'location_not_found' }, 'The planner could not connect the starting station or workplace to the route network.'],
      [{ status: 'outside_search_window' }, 'No public transport journey was found in the two-hour departure search. Try a different departure time.'],
      [{ status: 'outside_search_window', later_connection_found: true }, 'A scheduled public transport connection was found after the two-hour departure window. Try a later departure time.'],
    ]
    let attempt = 0
    const { estimates, unexpected, errors, job, map } = await openObservedMarket({ page, context, baseURL }, {
      [estimatePath]: route => route.fulfill({ json: attempt < outcomes.length ? outcomes[attempt++][0] : planned }),
    })
    await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.54.*on map$/ }).press('Enter')
    const fields = commuteFields(map)
    await fields.disclosure.press('Enter')
    await enterTrip(fields)
    for (const [, message] of outcomes) {
      await fields.check.press('Enter')
      await expect(map.getByRole('status').filter({ hasText: message })).toBeVisible()
      await expect(fields.check).toBeFocused()
      await expect(fields.origin).toHaveValue(routeSource.stations[0].id)
      await expect(fields.time).toHaveValue('09:00')
      await expect(map.getByRole('link', { name: routeSource.timetable.name })).toBeVisible()
      await expect(map.getByRole('heading', { name: 'Planned commute' })).toHaveCount(0)
    }
    await fields.check.press('Enter')
    await expect(map.getByRole('heading', { name: 'Planned commute' })).toBeVisible()
    expect(estimates).toHaveLength(outcomes.length + 1)
    expect(unexpected).toEqual([])
    expect(errors).toEqual([])
  })

  test(`R048-03 explains excluded booking journeys and keeps the departure ready at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    let next = planned
    const { estimates, unexpected, errors, job, map } = await openObservedMarket({ page, context, baseURL }, {
      [estimatePath]: route => route.fulfill({ json: next }),
    })
    await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.54.*on map$/ }).press('Enter')
    const fields = commuteFields(map)
    await fields.disclosure.press('Enter')
    await enterTrip(fields)
    const result = map.getByRole('heading', { name: 'Planned commute' })
    await fields.check.press('Enter')
    await expect(result).toBeVisible()
    next = { status: 'booking_required' }
    await fields.check.press('Enter')
    await expect(map.getByRole('status').filter({ hasText: 'The journeys found require booking or special arrangements.' })).toBeVisible()
    await expect(result).toHaveCount(0)
    await expect(map.getByText('14 minutes', { exact: true })).toHaveCount(0)
    await expect(map.getByRole('link', { name: 'Synthetic timetable', exact: true })).toHaveAttribute('href', routeSource.timetable.url)
    await expect(fields.check).toBeFocused()
    await expect(fields.confirm).toBeChecked()
    await expect(fields.origin).toHaveValue(routeSource.stations[0].id)
    await expect(fields.time).toHaveValue('09:00')
    next = planned
    await fields.check.press('Enter')
    await expect(result).toBeVisible()
    expect(estimates).toHaveLength(3)
    expect(estimates[1]).toEqual(estimates[0])
    expect(estimates[2]).toEqual(estimates[0])
    expect(unexpected).toEqual([])
    expect(errors).toEqual([])
  })
}

test('NS-11 rejects malformed source calendar days and links before rendering them', async ({ page, context, baseURL }) => {
  const replies = [
    { ...routeSource, service_start: '2026-02-30' },
    { ...routeSource, timetable: { ...routeSource.timetable, url: 'https://demo:invalid@commute.example.test/timetable' } },
    { ...routeSource, street_graph: { ...routeSource.street_graph, released_on: '2026-11-31' } },
    routeSource,
  ]
  let reads = 0
  const { estimates, unexpected, errors, job, map } = await openObservedMarket({ page, context, baseURL }, {
    [sourcePath]: route => route.fulfill({ json: replies[reads++] }),
  })
  await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.54.*on map$/ }).press('Enter')
  const fields = commuteFields(map)
  await fields.disclosure.press('Enter')
  const retry = map.getByRole('button', { name: 'Retry route source' })
  for (let index = 0; index < 3; index += 1) {
    await expect(map.getByRole('alert')).toHaveText('Could not read the route source. Try again.')
    await expect(map.getByRole('link', { name: routeSource.timetable.name })).toHaveCount(0)
    await retry.press('Enter')
  }
  await expect(fields.confirm).toBeEnabled()
  await expect(map.getByRole('link', { name: routeSource.timetable.name })).toHaveAttribute('href', routeSource.timetable.url)
  expect(reads).toBe(4)
  expect(estimates).toEqual([])
  expect(unexpected).toEqual([])
  expect(errors).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R048-05 refreshes stale observations without stealing focus at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const nextObservation = { ...observation, file_sha256: 'b'.repeat(64) }
    const firstResponse = Promise.withResolvers()
    const laterResponse = Promise.withResolvers()
    let reads = 0
    let checks = 0
    const changed = { status: 409, json: { detail: { code: 'market.commute_observation_changed' } } }
    const { estimates, job, map, unexpected, errors } = await openObservedMarket({ page, context, baseURL }, {
      [observationPath]: route => {
        ++reads
        if (reads === 2) return route.fulfill({ status: 503, json: { detail: { code: 'market.storage_unavailable' } } })
        return route.fulfill({ json: reads === 1 ? observation : nextObservation })
      },
      [estimatePath]: async route => {
        const attempt = ++checks
        if (attempt === 1) await firstResponse.promise
        if (attempt === 2) return route.fulfill({ json: planned })
        if (attempt === 3) await laterResponse.promise
        return route.fulfill(changed)
      },
    })
    const show = job.getByRole('button', { name: /^Show Verkehrscampus.*52\.56.*on map$/ })
    const refresh = page.getByRole('button', { name: 'Refresh observations', exact: true })
    const retry = page.getByRole('button', { name: 'Retry observation read', exact: true })
    const fields = commuteFields(map)
    const stale = map.getByRole('alert').filter({ hasText: 'This workplace has changed.' })
    try {
      await show.press('Enter')
      await fields.disclosure.press('Enter')
      await enterTrip(fields)
      await fields.check.press('Enter')
      await expect.poll(() => checks).toBe(1)
      await page.keyboard.press('Shift+Tab')
      await expect(fields.time).toBeFocused()
      firstResponse.resolve()
      await expect(stale).toBeVisible()
      await expect(refresh).toBeFocused()
      await expect(refresh).toBeInViewport()

      await page.keyboard.press('Enter')
      await expect(retry).toBeFocused()
      await expect(retry).toBeEnabled()
      await expect(page.getByText(/The last loaded batch is still available/)).toBeVisible()
      expect(estimates).toHaveLength(1)
      await page.screenshot({ path: testInfo.outputPath('retry-observation-focus.png'), animations: 'disabled' })
      await page.keyboard.press('Enter')
      await expect(page.getByText('Saved observation loaded.', { exact: true })).toBeVisible()
      await expect(map.getByRole('heading', { name: 'Selected workplace' })).toHaveCount(0)

      await show.press('Enter')
      await expect(map.getByRole('link', { name: 'Verkehrscampus (DEMO)', exact: true })).toHaveAttribute('href', sites[1].source_url)
      await fields.disclosure.press('Enter')
      await expect(fields.confirm).toBeEnabled()
      await expect(fields.confirm).not.toBeChecked()
      await expect(fields.origin).toHaveValue('')
      await expect(fields.date).toHaveValue('')
      await expect(fields.time).toHaveValue('')
      expect(estimates).toHaveLength(1)
      await enterTrip(fields)
      await fields.check.press('Enter')
      await expect(map.getByRole('region', { name: 'Planned commute' })).toBeVisible()

      await fields.check.press('Enter')
      await expect.poll(() => checks).toBe(3)
      const link = map.getByRole('link', { name: 'Timetable reuse terms', exact: true })
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      await expect(link).toBeFocused()
      laterResponse.resolve()
      await expect(stale).toBeVisible()
      await expect(link).toBeFocused()
      expect(estimates.map(({ observation_sha256, workplace_index }) => [observation_sha256, workplace_index])).toEqual([
        [observation.file_sha256, 1], [nextObservation.file_sha256, 1], [nextObservation.file_sha256, 1],
      ])
      expect(unexpected).toEqual([])
      expect(errors).toEqual([])
    } finally {
      firstResponse.resolve()
      laterResponse.resolve()
    }
  })

  test(`R048-05 focuses route-source recovery for ${width === 900 ? 'an invalid station' : 'a changed source'} at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const changed = width === 900 ? { status: 422, code: 'market.commute_invalid_station' }
      : { status: 409, code: 'market.commute_source_changed' }
    let reads = 0
    let checks = 0
    const release = Promise.withResolvers()
    const { estimates, job, map, unexpected, errors } = await openObservedMarket({ page, context, baseURL }, {
      [sourcePath]: route => {
        ++reads
        if (reads === 2) return route.fulfill({ status: 503, json: { detail: { code: 'market.commute_unavailable' } } })
        return route.fulfill({ json: reads === 1 ? routeSource : { ...routeSource, id: 'synthetic-updated-routes' } })
      },
      [estimatePath]: async route => {
        checks += 1
        await release.promise
        return route.fulfill({ status: changed.status, json: { detail: { code: changed.code } } })
      },
    })
    try {
      await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.56.*on map$/ }).press('Enter')
      const fields = commuteFields(map)
      await fields.disclosure.press('Enter')
      await enterTrip(fields)
      await fields.check.press('Enter')
      await expect.poll(() => checks).toBe(1)
      await page.keyboard.press('Shift+Tab')
      await expect(fields.time).toBeFocused()
      release.resolve()
      await expect(map.getByText('The route source or station changed. Refresh the route source to continue.', { exact: true })).toBeVisible()
      const refresh = map.getByRole('button', { name: 'Refresh route source', exact: true })
      await expect(refresh).toBeFocused()
      await page.keyboard.press('Enter')
      const retry = map.getByRole('button', { name: 'Retry route source', exact: true })
      await expect(retry).toBeFocused()
      await expect(retry).toBeEnabled()
      await page.keyboard.press('Enter')
      await expect(fields.disclosure).toBeFocused()
      await expect(fields.confirm).toBeEnabled()
      await expect(fields.confirm).not.toBeChecked()
      expect(estimates).toHaveLength(1)
      expect(unexpected).toEqual([])
      expect(errors).toEqual([])
    } finally {
      release.resolve()
    }
  })

  test(`R048-05 recovers a stale commute from the same observation digest at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    let reads = 0
    let checks = 0
    const { estimates, job, map, unexpected, errors } = await openObservedMarket({ page, context, baseURL }, {
      [observationPath]: route => {
        ++reads
        if (reads === 3) return route.fulfill({ status: 503, json: { detail: { code: 'market.storage_unavailable' } } })
        return route.fulfill({ json: observation })
      },
      [estimatePath]: route => {
        if (++checks === 2) return route.fulfill({ status: 409, json: { detail: { code: 'market.commute_observation_changed' } } })
        return route.fulfill({ json: planned })
      },
    })
    await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.56.*on map$/ }).press('Enter')
    const fields = commuteFields(map)
    const refresh = page.getByRole('button', { name: 'Refresh observations', exact: true })
    const retry = page.getByRole('button', { name: 'Retry observation read', exact: true })
    const plan = map.getByRole('region', { name: 'Planned commute' })
    const stale = map.getByRole('alert').filter({ hasText: 'This workplace has changed.' })
    await fields.disclosure.press('Enter')
    await enterTrip(fields)
    await fields.check.press('Enter')
    await expect(plan).toBeVisible()

    await refresh.press('Enter')
    await expect.poll(() => reads).toBe(2)
    await expect(refresh).toBeEnabled()
    await expect(refresh).toBeFocused()
    await expect(plan).toBeVisible()
    await expect(fields.confirm).toBeChecked()
    await expect(fields.origin).toHaveValue(routeSource.stations[0].id)
    await expect(fields.date).toHaveValue('2026-12-01')
    await expect(fields.time).toHaveValue('09:00')

    await fields.check.press('Enter')
    await expect(stale).toBeVisible()
    await expect(refresh).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(retry).toBeFocused()
    await expect(retry).toBeEnabled()
    await expect(stale).toBeVisible()
    await expect(fields.confirm).toBeDisabled()
    await page.keyboard.press('Enter')
    await expect.poll(() => reads).toBe(4)
    await expect(refresh).toBeEnabled()
    await expect(refresh).toBeFocused()
    await expect(stale).toHaveCount(0)
    await expect(plan).toHaveCount(0)
    await expect(fields.confirm).toBeEnabled()
    await expect(fields.confirm).not.toBeChecked()
    await expect(fields.origin).toHaveValue(routeSource.stations[0].id)
    await expect(fields.date).toHaveValue('2026-12-01')
    await expect(fields.time).toHaveValue('09:00')
    await fields.confirm.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('same-observation-confirm-again.png'), animations: 'disabled' })
    await fields.check.press('Enter')
    await expect(fields.confirm).toBeFocused()
    expect(estimates).toHaveLength(2)
    await fields.confirm.press('Space')
    await fields.check.press('Enter')
    await expect(plan).toBeVisible()
    expect(estimates).toHaveLength(3)
    expect(estimates[2]).toEqual(estimates[0])
    expect(unexpected).toEqual([])
    expect(errors).toEqual([])
  })

}

for (const [width, motion] of [[1440, 'no-preference'], [900, 'no-preference'], [900, 'reduce']]) {
  test(`R048-07 keeps content below a commute result in flow at ${width}×1000 (${motion})`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.emulateMedia({ reducedMotion: motion })
    const release = Promise.withResolvers()
    const { job, map, unexpected, errors } = await openObservedMarket({ page, context, baseURL }, {
      [estimatePath]: async route => {
        await release.promise
        return route.fulfill({ json: planned })
      },
    })
    await job.getByRole('button', { name: /^Show Verkehrscampus.*52\.56.*on map$/ }).press('Enter')
    const fields = commuteFields(map)
    await fields.disclosure.press('Enter')
    await enterTrip(fields)
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => {
      const panel = document.querySelector('.market-commute')
      const form = panel.querySelector('form')
      const sources = panel.querySelector('.market-commute__sources')
      const next = Array.from(document.querySelectorAll('summary')).find(summary => summary.textContent === 'German labour market context')
      const state = { frames: [], recording: true }
      window.commuteMotion = state
      function capture() {
        if (!state.recording) return
        const anchor = form.getBoundingClientRect().bottom
        state.frames.push({ source: sources.getBoundingClientRect().top - anchor, next: next.getBoundingClientRect().top - anchor,
          ready: !!panel.querySelector('.market-commute__result'), pending: panel.textContent.includes('Checking planned commute') })
        requestAnimationFrame(capture)
      }
      requestAnimationFrame(capture)
    })
    const waitForStableFrames = stage => page.waitForFunction(stage => {
      const tail = window.commuteMotion.frames.slice(-5)
      return tail.length === 5 && tail.every(frame => frame[stage] && frame.source === tail[0].source && frame.next === tail[0].next)
    }, stage)
    try {
      await fields.check.press('Enter')
      await waitForStableFrames('pending')
      release.resolve()
      await expect(map.getByRole('region', { name: 'Planned commute' })).toBeVisible()
      await waitForStableFrames('ready')
      const frames = await page.evaluate(() => {
        window.commuteMotion.recording = false
        return window.commuteMotion.frames
      })
      const entry = frames.findIndex(frame => frame.ready)
      const before = frames[entry - 1], first = frames[entry], end = frames.at(-1)
      const sourceDistance = end.source - before.source
      const nextDistance = end.next - before.next
      expect(sourceDistance).toBeGreaterThan(50)
      expect(nextDistance).toBeGreaterThan(50)
      if (motion === 'reduce') {
        expect(first.source).toBe(end.source)
        expect(first.next).toBe(end.next)
      } else {
        expect(Math.abs(first.source - before.source)).toBeLessThan(sourceDistance / 2)
        expect(frames.slice(entry).some(frame =>
          frame.source > before.source + sourceDistance / 4 && frame.source < end.source - sourceDistance / 4 &&
          frame.next > before.next + nextDistance / 4 && frame.next < end.next - nextDistance / 4)).toBe(true)
      }
      expect(unexpected).toEqual([])
      expect(errors).toEqual([])
    } finally {
      release.resolve()
    }
  })
}
