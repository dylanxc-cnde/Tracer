import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { answerAppSettings } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const API = 'http://127.0.0.1:8000'
const OBSERVATION = '/market/observation'
const LIST = '/posting/card'
const READ = `GET ${OBSERVATION}`
const WRITE = `PUT ${OBSERVATION}`
const CARD_KEY = 'a0000000-0000-4000-8000-000000000041'
const CARD_READ = `GET ${LIST}/${CARD_KEY}`
const SOURCE = 'https://observations.example.test'
const COHORT = 'Beobachtete studentische Verkehrs- und Mobilitätsstellen (DEMO)'
const INDUSTRY = 'Verkehrsforschung und nachhaltige Schienenverkehrsentwicklung'
const BERLIN = 'Werkstudent für barrierefreie Fahrgastinformation und kommunale Verkehrsplanung in Berlin (DEMO)'
const HAMBURG = 'Praktikum zur regionalen Infrastrukturentwicklung in Hamburg (DEMO)'
const REMOTE = 'Werkstudent für digitale Fahrgastbefragung im Homeoffice (DEMO)'
const HYBRID = 'Werkstudentin für hybride Verkehrsplanung mit noch unbekanntem Arbeitsort (DEMO)'
const UNKNOWN = 'Werkstudent für Erreichbarkeitsanalysen mit unbekanntem Veröffentlichungsdatum (DEMO)'
const OUTSIDE = 'Werkstudentin für Projektberichte nach dem Beobachtungsfenster (DEMO)'
const AFTER_OBSERVATION = 'Werkstudent für eine erst nach dem Beobachtungsdatum veröffentlichte Verkehrsplanung (DEMO)'
const FUTURE_INDUSTRY = 'Digitale Verkehrsleitsysteme und Mobilitätsdaten'
const SAVED_TITLE = `${BERLIN} – aktuelle gespeicherte Fassung`
const fixture = postingFixture('a0000000-0000-4000-8000-000000000042', SAVED_TITLE, { kind: 'text', text: SAVED_TITLE, source_url: null })
const saved = { card_key: CARD_KEY, import_key: fixture.importKey, schema_version: 1, created_at: '2026-11-28T10:00:00Z',
  posting: fixture.details, posting_alias: null, user_notes: null, tags: [] }

function observedJob(id, title, period, facts = {}) {
  return { source_posting_id: id, title, period, employer: null, role: 'Werkstudent', industry: null,
    source_url: `${SOURCE}/jobs/${id}`, published_on: null, region: null, work_mode: null, workplace: null, card_key: null, ...facts }
}

const berlinSite = { latitude: 52.5186, longitude: 13.4081, label: 'Arbeitsstätte Berlin-Mitte (DEMO)', precision: 'worksite',
  source_url: `${SOURCE}/workplaces/berlin` }
const batch = {
  schema_version: 1, observed_on: '2026-11-29', file_sha256: 'a'.repeat(64), imported_at: '2026-11-29T10:10:00Z', comparable: true,
  source: { name: 'Synthetic licensed bulletin', url: `${SOURCE}/bulletin`, reuse_basis: 'licensed',
    license_url: `${SOURCE}/license`, attribution: 'Synthetic publisher (DEMO)' },
  cohort: { label: COHORT, method_version: 'Method-2026-11', country_code: 'DE' },
  previous: { start_on: '2026-11-15', end_before: '2026-11-22', complete: true },
  current: { start_on: '2026-11-22', end_before: '2026-11-29', complete: true },
  jobs: [
    observedJob('older-berlin', 'Werkstudent für ältere Verkehrsdaten in Berlin (DEMO)', 'previous', {
      published_on: '2026-11-15', region: 'DE-BE', industry: INDUSTRY }),
    observedJob('older-hamburg', 'Praktikum für ältere Verkehrsdaten in Hamburg (DEMO)', 'previous', {
      published_on: '2026-11-21', role: 'Praktikum', region: 'DE-HH' }),
    observedJob('berlin', BERLIN, 'current', { published_on: '2026-11-22', region: 'DE-BE', industry: INDUSTRY,
      employer: 'Verkehrsplanungsgesellschaft im öffentlichen Nahverkehr (DEMO)', work_mode: 'onsite', workplace: berlinSite, card_key: CARD_KEY }),
    observedJob('hamburg', HAMBURG, 'current', { published_on: '2026-11-24', role: 'Praktikum', region: 'DE-HH', industry: INDUSTRY,
      work_mode: 'hybrid', workplace: { latitude: 53.5511, longitude: 9.9937, label: 'Hamburg (DEMO)', precision: 'city',
        source_url: `${SOURCE}/workplaces/hamburg` } }),
    observedJob('remote', REMOTE, 'current', { published_on: '2026-11-27', region: 'DE-BE', work_mode: 'remote', workplace: berlinSite }),
    observedJob('hybrid', HYBRID, 'current', { published_on: '2026-11-28', region: 'DE-BE', work_mode: 'hybrid' }),
    observedJob('unknown', UNKNOWN, 'unknown', { region: 'DE-BE' }),
    observedJob('outside', OUTSIDE, 'outside', { published_on: '2026-11-29', region: 'DE-BE' }),
    observedJob('future', AFTER_OBSERVATION, 'after_observation', { published_on: '2026-11-30', region: 'DE-BE', industry: FUTURE_INDUSTRY,
      work_mode: 'onsite', workplace: berlinSite }),
  ],
}

function observationFile(observation = batch) {
  const raw = structuredClone(observation)
  delete raw.file_sha256
  delete raw.imported_at
  delete raw.comparable
  for (const job of raw.jobs) delete job.period
  return raw
}

async function openMarket({ page, context, baseURL }, handlers) {
  const requests = []
  const unexpected = []
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
  })
  const routes = { [`GET ${LIST}`]: route => route.fulfill({ json: [saved] }), ...handlers }
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const key = `${request.method()} ${url.pathname}${url.search}`
    if (url.origin === API && Object.hasOwn(routes, key)) {
      requests.push(key)
      return routes[key](route, request)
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
  await answerAppSettings(context, { emptyHome: true })
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  const marketNav = nav.getByRole('button', { name: 'Market', exact: true })
  await marketNav.press('Enter')
  const main = page.getByRole('main')
  const explorer = main.locator('details').filter({ has: page.getByText('Explore observed jobs', { exact: true }) })
  return { nav, marketNav, main, explorer, requests, unexpected, diagnostics }
}

const resultsIn = explorer => explorer.getByRole('list', { name: 'Observed job results', exact: true })
const postingIn = (container, name) => container.getByRole('article', { name, exact: true })

test('French Market review opens the original card and refreshes a changed observation', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const job = { ...batch.jobs[2], card_key: null }
  const observation = { ...batch, jobs: [job] }
  const params = new URLSearchParams({ file_sha256: observation.file_sha256, posting_id: job.source_posting_id })
  const lookup = `GET ${OBSERVATION}/relink?${params}`
  const candidate = { file_sha256: observation.file_sha256, posting_id: job.source_posting_id,
    original_file_sha256: 'b'.repeat(64), card_key: CARD_KEY, observed_on: observation.observed_on,
    original_observed_on: '2026-11-26', card_title: SAVED_TITLE, equivalence: 'same_accepted_facts' }
  let lookups = 0
  const { main, requests, unexpected } = await openMarket({ page, context, baseURL }, {
    [READ]: route => route.fulfill({ json: observation }),
    [CARD_READ]: route => route.fulfill({ json: saved }),
    [lookup]: route => {
      lookups++
      if (lookups === 1) return route.fulfill({ status: 503 })
      if (lookups === 2) return route.fulfill({ json: candidate })
      return route.fulfill({ status: 409, json: { detail: { code: 'market.relink_stale' } } })
    },
  })
  await page.locator('.app-shell__language').selectOption('fr')
  const explorer = main.locator('details.market-evidence')
  await explorer.locator(':scope > summary').press('Enter')
  const row = postingIn(explorer, job.title)
  const opener = row.getByRole('button', { name: 'Vérifier la fiche existante', exact: true })
  const panel = row.getByRole('region', { name: 'Vérifier la fiche existante', exact: true })
  const heading = panel.getByRole('heading')
  await opener.press('Enter')
  await expect(panel.getByRole('alert')).toHaveText('Impossible de charger la fiche existante.')
  await expect(heading).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('button', { name: 'Relancer la recherche' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(panel.locator('time[datetime="2026-11-26"]')).toHaveText('26 nov. 2026')
  await expect(panel.locator('time[datetime="2026-11-29"]')).toHaveText('29 nov. 2026')
  const original = panel.getByRole('button', { name: 'Ouvrir la fiche d’origine', exact: true })
  await original.press('Enter')
  await expect(page.getByRole('dialog').getByRole('heading', { name: SAVED_TITLE, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(original).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(opener).toBeFocused()
  await opener.press('Enter')
  await expect(panel.getByRole('alert')).toHaveText('Cette observation a changé.')
  await panel.getByRole('button', { name: 'Actualiser les observations', exact: true }).press('Enter')
  await expect(explorer.locator('form.market-evidence__import').getByRole('button', { name: 'Actualiser les observations', exact: true })).toBeFocused()
  await expect.poll(() => requests.filter(request => request === READ)).toHaveLength(2)
  expect(lookups).toBe(3)
  expect(requests.every(request => request.startsWith('GET '))).toBe(true)
  expect(unexpected).toEqual([])
})

async function relinkLayout(row, sample = false) {
  return row.evaluate((article, sampleFrames) => {
    const opener = article.querySelector('.market-evidence__relink-content > button')
    const next = article.parentElement.nextElementSibling
    const offset = () => next.getBoundingClientRect().top - opener.getBoundingClientRect().bottom
    const layoutAnimations = article.getAnimations({ subtree: true }).filter(animation =>
      animation.transitionProperty === 'grid-template-rows' || animation.effect?.getKeyframes().some(frame => 'height' in frame))
    if (!sampleFrames) return { offset: offset(), count: layoutAnimations.length }
    for (const animation of layoutAnimations) animation.pause()
    function frame(progress) {
      for (const animation of layoutAnimations) animation.currentTime = animation.effect.getComputedTiming().activeDuration * progress
      return offset()
    }
    const frames = [frame(0), frame(0.5), frame(0.999)]
    frame(0.5)
    return { frames }
  }, sample)
}

async function finishRelinkMotion(row) {
  await row.evaluate(async article => {
    await new Promise(requestAnimationFrame)
    for (const animation of article.getAnimations({ subtree: true })) animation.finish()
    await new Promise(requestAnimationFrame)
  })
}

for (const { width, reduced } of [{ width: 1440, reduced: false }, { width: 900, reduced: false }, { width: 900, reduced: true }]) {
  test(`R050-02 relink review moves later postings at ${width}×1000 (${reduced ? 'reduced motion' : 'standard motion'})`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    const first = { ...batch.jobs[2], card_key: null }
    const sibling = batch.jobs[3]
    const observation = { ...batch, jobs: [first, sibling] }
    const query = new URLSearchParams({ file_sha256: observation.file_sha256, posting_id: first.source_posting_id })
    const lookup = `${OBSERVATION}/relink?${query}`
    const candidate = {
      file_sha256: observation.file_sha256, posting_id: first.source_posting_id, original_file_sha256: 'b'.repeat(64),
      card_key: CARD_KEY, observed_on: observation.observed_on, original_observed_on: observation.observed_on,
      card_title: SAVED_TITLE, equivalence: 'same_accepted_facts',
    }
    const confirmationQuery = new URLSearchParams(query)
    confirmationQuery.set('original_file_sha256', candidate.original_file_sha256)
    confirmationQuery.set('card_key', CARD_KEY)
    const confirmation = `PUT ${OBSERVATION}/relink?${confirmationQuery}`
    const responses = Array.from({ length: 4 }, () => Promise.withResolvers())
    const observedOffsets = {}
    let reads = 0
    const { explorer, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
      [READ]: route => route.fulfill({ json: observation }),
      [`GET ${lookup}`]: async route => {
        const attempt = reads++
        const response = await responses[attempt].promise
        return route.fulfill(response)
      },
      [confirmation]: route => route.fulfill({ json: candidate }),
    })
    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    const list = resultsIn(explorer)
    const row = postingIn(list, first.title)
    const opener = row.getByRole('button', { name: 'Review existing Card', exact: true })
    const heading = row.getByRole('heading', { name: 'Review existing Card', exact: true })
    const review = row.getByRole('region', { name: 'Review existing Card', exact: true })
    const disclosure = row.locator('.market-evidence__relink-content > .information-disclosure')
    await expect(postingIn(list, sibling.title)).toBeVisible()
    await list.evaluate(element => Promise.allSettled(element.getAnimations({ subtree: true }).map(animation => animation.finished)))
    // Give the test time to pause the browser's actual in-flow motion for sampling.
    await page.addStyleTag({ content: '.market-evidence__relink { --motion-information-duration: 1600ms; --motion-information-ms: 1600; }' })
    const closed = (await relinkLayout(row)).offset

    async function checkMove(name, previous, direction) {
      if (reduced) {
        const position = await relinkLayout(row)
        expect(position.count).toBe(0)
        expect(direction * (position.offset - previous)).toBeGreaterThan(10)
        observedOffsets[name] = { start: previous, end: position.offset }
      } else {
        await expect.poll(async () => (await relinkLayout(row)).count).toBeGreaterThan(0)
        const { frames: [start, middle, end] } = await relinkLayout(row, true)
        expect(start).toBeCloseTo(previous, 0)
        expect(direction * (middle - start)).toBeGreaterThan(4)
        expect(direction * (end - middle)).toBeGreaterThan(4)
        observedOffsets[name] = { start, middle, end }
        if (name === 'ready' || name === 'close' || name === 'confirmed') {
          await page.screenshot({ path: testInfo.outputPath(`${name}-midframe.png`), animations: 'allow' })
        }
        await finishRelinkMotion(row)
      }
      return (await relinkLayout(row)).offset
    }

    try {
      await opener.press('Enter')
      await expect(heading).toBeFocused()
      await expect(review.getByRole('status')).toHaveText('Checking for the original Card…')
      const loading = await checkMove('open', closed, 1)

      responses[0].resolve({ status: 503, json: { detail: 'Synthetic review unavailable.' } })
      await expect(review.getByRole('alert')).toHaveText('Could not read the existing Card.')
      const failed = await checkMove('error', loading, 1)
      await review.getByRole('button', { name: 'Try again', exact: true }).press('Enter')
      await expect(heading).toBeFocused()
      await expect(review.getByRole('status')).toHaveText('Checking for the original Card…')
      const retrying = await checkMove('retry', failed, -1)

      responses[1].resolve({ json: candidate })
      await expect(review.getByRole('button', { name: 'Link existing Card', exact: true })).toBeEnabled()
      const ready = await checkMove('ready', retrying, 1)
      await expect(review.getByText('The accepted observation facts match.', { exact: true })).toBeVisible()
      await expect(review).toContainText(candidate.original_file_sha256)

      await heading.press('Escape')
      await expect(opener).toBeFocused()
      await expect(opener).toHaveAttribute('aria-expanded', 'false')
      await expect(disclosure).toHaveAttribute('inert', '')
      expect(await checkMove('close', ready, -1)).toBeCloseTo(closed, 0)
      await page.keyboard.press('Tab')
      await expect(postingIn(list, sibling.title).getByRole('link').first()).toBeFocused()

      await opener.press('Enter')
      await expect.poll(() => reads).toBe(3)
      const canceled = page.waitForEvent('requestfailed', request => request.url() === API + lookup)
      await heading.press('Escape')
      expect((await canceled).failure()?.errorText).toMatch(/ERR_ABORTED/)
      responses[2].resolve({ json: candidate })
      await expect(opener).toBeFocused()
      await expect(disclosure).toHaveAttribute('inert', '')
      expect(requests.filter(request => request.includes('/relink?'))).toEqual(Array(3).fill(`GET ${lookup}`))

      await opener.press('Enter')
      responses[3].resolve({ json: candidate })
      const confirm = review.getByRole('button', { name: 'Link existing Card', exact: true })
      await expect(confirm).toBeEnabled()
      await finishRelinkMotion(row)
      const beforeConfirmation = (await relinkLayout(row)).offset
      await confirm.press('Enter')
      const savedAction = row.getByRole('button', { name: 'Open saved Card', exact: true })
      await expect(savedAction).toBeFocused()
      await expect(savedAction).toHaveAttribute('data-card-key', CARD_KEY)
      await expect(opener).toHaveCount(0)
      expect(await checkMove('confirmed', beforeConfirmation, -1)).toBeLessThan(closed - 30)
      expect(requests.filter(request => request.includes('/relink?'))).toEqual([...Array(4).fill(`GET ${lookup}`), confirmation])
      expect(unexpected).toEqual([])
      expect(diagnostics.filter(item => !(item.url === API + lookup && item.text.includes('503')))).toEqual([])
      await writeFile(testInfo.outputPath('relink-offsets.json'), `${JSON.stringify(observedOffsets, null, 2)}\n`)
    } finally {
      for (const response of responses) response.resolve({ json: null })
    }
  })
}

for (const { width, loseReceipt } of [{ width: 1440 }, { width: 900 }, { width: 900, loseReceipt: true }]) {
  const scenario = loseReceipt ? 'retries a lost relink receipt for' : 'reviews and explicitly relinks'
  test(`R049-41 ${scenario} an exact existing Card at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const legacy = width === 900
    const sharedUrl = `${SOURCE}/jobs/shared-street-project`
    const job = observedJob('relink-street', 'Werkstudentin für barrierefreie Marktbeobachtung (DEMO)', 'current', {
      source_url: sharedUrl, region: 'DE-BE', published_on: '2026-11-26', workplace: berlinSite,
    })
    const sibling = observedJob('relink-sibling', 'Praktikum für regionale Verkehrsbeobachtung (DEMO)', 'current', {
      source_url: sharedUrl, region: 'DE-BE', published_on: '2026-11-26',
      workplace: { ...berlinSite, longitude: 13.6, label: 'Betriebsstätte Berlin-Ost (DEMO)' },
    })
    const observation = { ...batch, jobs: [job, sibling] }
    const original = observationFile(observation)
    const originalJson = JSON.stringify(original)
    const currentJson = JSON.stringify(original, null, 2)
    const digest = raw => createHash('sha256').update(raw).digest('hex')
    const oldDigest = digest(originalJson)
    const newDigest = digest(currentJson)
    const current = { ...observation, file_sha256: newDigest }
    const candidate = {
      file_sha256: newDigest, posting_id: job.source_posting_id, original_file_sha256: oldDigest, card_key: CARD_KEY,
      observed_on: current.observed_on, original_observed_on: observation.observed_on,
      card_title: SAVED_TITLE, equivalence: 'formatting_only',
    }
    const pathFor = (postingId, link = false) => {
      const params = new URLSearchParams({ file_sha256: newDigest, posting_id: postingId })
      if (link) {
        params.set('original_file_sha256', oldDigest)
        params.set('card_key', CARD_KEY)
      }
      return `${OBSERVATION}/relink?${params}`
    }
    const lookup = `GET ${pathFor(job.source_posting_id)}`
    const originalLookup = `POST ${pathFor(job.source_posting_id)}`
    const siblingLookup = `GET ${pathFor(sibling.source_posting_id)}`
    const relink = `PUT ${pathFor(job.source_posting_id, true)}`
    const candidateGate = Promise.withResolvers()
    const bodies = []
    const imports = []
    let reformatted = legacy
    let linked = false
    const linkedRows = [{ ...job, card_key: CARD_KEY }, sibling]
    const { explorer, main, nav, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
      [READ]: route => route.fulfill({ json: reformatted
        ? { ...current, jobs: linked ? linkedRows : current.jobs }
        : { ...observation, file_sha256: oldDigest, jobs: linkedRows } }),
      [WRITE]: (route, request) => {
        imports.push(request.postData())
        reformatted = true
        return route.fulfill({ json: current })
      },
      [lookup]: async route => {
        await candidateGate.promise
        return route.fulfill({ json: legacy ? null : candidate })
      },
      [originalLookup]: (route, request) => {
        bodies.push({ method: request.method(), raw: request.postData() })
        return route.fulfill({ json: candidate })
      },
      [siblingLookup]: route => route.fulfill({ json: null }),
      [relink]: (route, request) => {
        bodies.push({ method: request.method(), raw: request.postData() ?? '' })
        const firstLink = !linked
        linked = true
        if (loseReceipt && firstLink) return route.abort('connectionreset')
        return route.fulfill({ json: candidate })
      },
      [CARD_READ]: route => route.fulfill({ json: saved }),
    })

    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    const list = resultsIn(explorer)
    const listRow = postingIn(list, job.title)
    const siblingRow = postingIn(list, sibling.title)
    if (!legacy) {
      await expect(listRow.getByRole('button', { name: 'Open saved Card', exact: true })).toBeVisible()
      await explorer.getByLabel('Observation file', { exact: true }).setInputFiles({
        name: 'reformatted-market-observation.json', mimeType: 'application/json', buffer: Buffer.from(currentJson),
      })
      await explorer.getByRole('button', { name: 'Import observations', exact: true }).press('Enter')
      await expect(explorer.getByText('Observation imported.', { exact: true })).toBeVisible()
      await expect(listRow.getByRole('button', { name: 'Open saved Card', exact: true })).toHaveCount(0)
      expect(requests).not.toContain(relink)
    }
    await expect(siblingRow.getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', sharedUrl)
    let row = listRow
    if (legacy) {
      await explorer.getByRole('button', { name: 'Map', exact: true }).press('Enter')
      await explorer.getByRole('group', { name: 'Map viewport', exact: true })
        .getByRole('button', { name: `${job.title} · Worksite`, exact: true }).press('Enter')
      row = postingIn(explorer.getByRole('heading', { name: 'Selected workplace', exact: true }).locator('..'), job.title)
    }
    const opener = row.getByRole('button', { name: 'Review existing Card', exact: true })
    const reviewHeading = main.getByRole('heading', { name: 'Review existing Card', exact: true })
    const review = reviewHeading.locator('xpath=ancestor::section[1]')
    const linkCard = review.getByRole('button', { name: 'Link existing Card', exact: true })
    try {
      await opener.press('Enter')
      await expect.poll(() => requests.includes(lookup)).toBe(true)
      await expect(reviewHeading).toBeFocused()
      await expect(review.getByRole('status')).toBeVisible()
      expect(requests).not.toContain(relink)
    } finally {
      candidateGate.resolve()
    }
    if (legacy) {
      await review.getByLabel('Original observation file', { exact: true }).setInputFiles({
        name: 'original-market-observation.json', mimeType: 'application/json', buffer: Buffer.from(originalJson),
      })
    }
    await expect(linkCard).toBeEnabled()
    await expect(review.getByText('Only JSON formatting changed.', { exact: true })).toBeVisible()
    await expect(review).toContainText(SAVED_TITLE)
    await expect(review).toContainText(job.source_posting_id)
    await expect(review).toContainText(oldDigest)
    await expect(review).toContainText(newDigest)
    await expect(review.locator(`time[datetime="${observation.observed_on}"]`)).toHaveCount(2)
    await expect(row.getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', sharedUrl)
    await expect(row.getByRole('button', { name: 'Open saved Card', exact: true })).toHaveCount(0)
    expect(requests).not.toContain(relink)
    expect(bodies).toEqual(legacy ? [{ method: 'POST', raw: originalJson }] : [])
    await review.screenshot({ path: testInfo.outputPath('review-existing-card.png'), animations: 'disabled' })

    const dialog = page.getByRole('dialog')
    const originalCard = review.getByRole('button', { name: 'Open original Card', exact: true })
    await originalCard.press('Enter')
    await expect(dialog.getByRole('heading', { name: SAVED_TITLE, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(originalCard).toBeFocused()
    expect(requests).not.toContain(relink)

    await linkCard.press('Enter')
    const savedAction = row.getByRole('button', { name: 'Open saved Card', exact: true })
    if (loseReceipt) {
      const retry = review.getByRole('button', { name: 'Retry link', exact: true })
      await expect(retry).toBeEnabled()
      await expect(savedAction).toHaveCount(0)
      expect(requests.filter(request => request.startsWith(`PUT ${OBSERVATION}/relink?`))).toEqual([relink])
      await retry.press('Enter')
    }
    await expect(savedAction).toBeVisible()
    await expect(savedAction).toBeFocused()
    await savedAction.press('Enter')
    await expect(dialog.getByRole('heading', { name: SAVED_TITLE, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(savedAction).toBeFocused()
    if (legacy) await row.getByRole('button', { name: 'Show in list', exact: true }).press('Enter')
    await expect(listRow.getByRole('button', { name: 'Open saved Card', exact: true })).toBeVisible()
    await expect(siblingRow.getByRole('button', { name: 'Open saved Card', exact: true })).toHaveCount(0)
    await siblingRow.getByRole('button', { name: 'Review existing Card', exact: true }).press('Enter')
    await expect.poll(() => requests.includes(siblingLookup)).toBe(true)
    await expect(review.getByText(/No matching original Card was found/)).toBeVisible()
    await expect(linkCard).toHaveCount(0)
    expect(requests.filter(request => request.startsWith(`PUT ${OBSERVATION}/relink?`))).toEqual(loseReceipt ? [relink, relink] : [relink])
    expect(imports).toEqual(legacy ? [] : [currentJson])
    const putBody = { method: 'PUT', raw: legacy ? originalJson : '' }
    expect(bodies).toEqual([
      ...(legacy ? [{ method: 'POST', raw: originalJson }] : []),
      putBody,
      ...(loseReceipt ? [putBody] : []),
    ])
    await page.reload()
    await nav.getByRole('button', { name: 'Market', exact: true }).press('Enter')
    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    await expect(listRow.getByRole('button', { name: 'Open saved Card', exact: true })).toBeVisible()
    await expect(siblingRow.getByRole('button', { name: 'Open saved Card', exact: true })).toHaveCount(0)
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    expect(unexpected).toEqual([])
    expect(diagnostics.filter(diagnostic => !(loseReceipt && diagnostic.text.includes('ERR_CONNECTION_RESET')))).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R042-05 Market does not resume a pending Observation Card after reopening at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const release = Promise.withResolvers()
    let cardReads = 0
    const { explorer, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
      [READ]: route => route.fulfill({ json: batch }),
      [CARD_READ]: async route => {
        if (++cardReads === 1) await release.promise
        await route.fulfill({ json: saved })
      },
    })
    const summary = explorer.getByText('Explore observed jobs', { exact: true })
    const dialog = page.getByRole('dialog')
    await summary.press('Enter')
    const listJob = postingIn(resultsIn(explorer), BERLIN)
    let origin = listJob
    if (width === 900) {
      await listJob.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
      const map = explorer.getByRole('region', { name: 'Map results', exact: true })
      await expect(map).toBeFocused()
      origin = postingIn(map, BERLIN)
    }
    const opener = origin.getByRole('button', { name: 'Open saved Card', exact: true })
    const readStarted = page.waitForRequest(request => request.url() === `${API}${LIST}/${CARD_KEY}`)
    try {
      await opener.press('Enter')
      const pending = await readStarted
      await expect(opener).toBeDisabled()
      await summary.press('Enter')
      await expect(explorer).not.toHaveAttribute('open', '')
      await expect(summary).toBeFocused()
      await summary.press('Enter')
      await expect(explorer).toHaveAttribute('open', '')
      release.resolve()
      const response = await pending.response()
      if (response) await response.finished()
      await expect(opener).toBeEnabled()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await page.screenshot({ path: testInfo.outputPath('observation-reopened-after-stale-read.png'), animations: 'disabled' })
      await expect(dialog).toHaveCount(0)
      await expect(summary).toBeFocused()
      expect(pending.failure()?.errorText).toBe('net::ERR_ABORTED')
    } finally {
      release.resolve()
    }
    await opener.press('Enter')
    await expect(dialog.getByRole('heading', { name: SAVED_TITLE, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath('observation-explicit-card-return.png'), animations: 'disabled' })
    expect(requests).toEqual([`GET ${LIST}`, READ, CARD_READ, CARD_READ])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('Market observation drills into dates and shows only eligible workplaces at 1440×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const { main, explorer, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
    [READ]: route => route.fulfill({ json: batch }),
    [CARD_READ]: route => route.fulfill({ json: saved }),
  })
  const summary = explorer.getByText('Explore observed jobs', { exact: true })
  await expect(summary).toBeVisible()
  await expect.poll(() => requests).toEqual([`GET ${LIST}`])
  await summary.press('Enter')
  const trends = explorer.getByRole('region', { name: 'New postings by period', exact: true })
  const previous = trends.getByRole('button', { name: /^Previous period 2 15 Nov 2026/ })
  const current = trends.getByRole('button', { name: /^Current period 4 22 Nov 2026/ })
  const period = explorer.getByRole('combobox', { name: 'Publication period', exact: true })
  const heading = explorer.getByRole('heading', { name: 'Observed postings', exact: true })
  const results = resultsIn(explorer)
  await expect(trends.getByText('2 more new postings in the current period.', { exact: true })).toBeVisible()
  await expect(trends.getByRole('link', { name: 'Synthetic licensed bulletin', exact: true })).toHaveAttribute('href', `${SOURCE}/bulletin`)
  await expect(trends.getByRole('link', { name: 'Source license', exact: true })).toHaveAttribute('href', `${SOURCE}/license`)
  await expect(results.getByRole('article')).toHaveCount(4)
  await expect(previous).toBeVisible()
  await expect(current).toBeVisible()
  await trends.getByRole('button', { name: 'Publication date unknown (1)', exact: true }).press('Enter')
  await expect(period).toHaveValue('unknown')
  await expect(heading).toBeFocused()
  await expect(results.getByRole('article')).toHaveCount(1)
  await expect(postingIn(results, UNKNOWN)).toBeVisible()
  await trends.getByRole('button', { name: 'Outside these periods (1)', exact: true }).press('Enter')
  await expect(period).toHaveValue('outside')
  await expect(postingIn(results, OUTSIDE)).toBeVisible()
  await expect(period.getByRole('option', { name: 'After observation date', exact: true })).toHaveCount(1)
  await trends.getByRole('button', { name: 'After observation date (1)', exact: true }).press('Enter')
  await expect(period).toHaveValue('after_observation')
  await expect(heading).toBeFocused()
  await expect(results.getByRole('article')).toHaveCount(1)
  await expect(postingIn(results, AFTER_OBSERVATION)).toBeVisible()
  await expect(trends.getByRole('button', { name: new RegExp(FUTURE_INDUSTRY) })).toHaveCount(0)
  await previous.press('Enter')
  await expect(period).toHaveValue('previous')
  await expect(results.getByRole('article')).toHaveCount(2)
  await current.press('Enter')
  await expect(period).toHaveValue('current')
  await expect(results.getByRole('article')).toHaveCount(4)
  await expect(postingIn(results, AFTER_OBSERVATION)).toHaveCount(0)
  await trends.getByRole('button', { name: `${INDUSTRY} 2`, exact: true }).press('Enter')
  await expect(results.getByRole('article')).toHaveCount(2)
  await expect(postingIn(results, BERLIN)).toBeVisible()
  await expect(postingIn(results, HAMBURG)).toBeVisible()
  await explorer.getByRole('button', { name: `Clear industry filter ${INDUSTRY}`, exact: true }).press('Enter')

  const berlin = postingIn(results, BERLIN)
  await expect(berlin.getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', `${SOURCE}/jobs/berlin`)
  await expect(berlin.getByRole('link', { name: berlinSite.label, exact: true })).toHaveAttribute('href', berlinSite.source_url)
  await expect(postingIn(results, REMOTE).getByText('Remote work', { exact: true })).toBeVisible()
  await expect(postingIn(results, HYBRID).getByText('Coordinates unavailable', { exact: true })).toBeVisible()
  for (const title of [REMOTE, HYBRID]) await expect(postingIn(results, title).getByRole('button', { name: 'Show on map', exact: true })).toHaveCount(0)

  await berlin.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
  const map = explorer.getByRole('region', { name: 'Map results', exact: true })
  const viewport = map.getByRole('group', { name: 'Map viewport', exact: true })
  const berlinMarker = viewport.getByRole('button', { name: `${BERLIN} · Worksite`, exact: true })
  const hamburgMarker = viewport.getByRole('button', { name: `${HAMBURG} · Approximate city location`, exact: true })
  const selection = map.getByRole('heading', { name: 'Selected workplace', exact: true })
  await expect(map).toBeFocused()
  await expect(viewport.getByRole('button')).toHaveCount(2)
  await expect(berlinMarker).toHaveAttribute('aria-pressed', 'true')
  await hamburgMarker.press('Enter')
  await expect(selection).toBeFocused()
  await expect(hamburgMarker).toHaveAttribute('aria-pressed', 'true')
  await expect(postingIn(map, HAMBURG).getByRole('button', { name: 'Review source for a Card', exact: true })).toBeEnabled()
  await expect(postingIn(map, HAMBURG).getByRole('button', { name: 'Open saved Card', exact: true })).toHaveCount(0)
  await berlinMarker.press('Enter')
  await expect(selection).toBeFocused()
  const savedTrigger = postingIn(map, BERLIN).getByRole('button', { name: 'Open saved Card', exact: true })
  expect(requests).toEqual([`GET ${LIST}`, READ])
  await savedTrigger.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: SAVED_TITLE, exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(savedTrigger).toBeFocused()

  const filters = explorer.getByRole('group', { name: 'Observation filters', exact: true })
  await filters.getByRole('combobox', { name: 'Region', exact: true }).selectOption('DE-BE')
  await filters.getByRole('combobox', { name: 'Role', exact: true }).selectOption('Werkstudent')
  await expect(results.getByRole('article')).toHaveCount(3)
  await expect(viewport.getByRole('button')).toHaveCount(1)
  await expect(berlinMarker).toBeVisible()
  await expect(hamburgMarker).toHaveCount(0)
  expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await viewport.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('market-observation-map-desktop.png'), animations: 'disabled' })

  await page.locator('.app-shell__language').selectOption('fr')
  const localizedExplorer = main.locator('.market-evidence')
  const localizedMap = localizedExplorer.getByRole('region', { name: 'Résultats cartographiques', exact: true })
  await localizedMap.getByRole('button', { name: `${BERLIN} · Lieu de travail précis`, exact: true }).press('Enter')
  await expect(localizedMap.getByRole('heading', { name: 'Lieu de travail sélectionné', exact: true })).toBeFocused()
  const localizedJob = postingIn(localizedMap, BERLIN)
  await expect(localizedJob.getByRole('link', { name: 'Ouvrir l’annonce d’origine', exact: true })).toHaveAttribute('href', `${SOURCE}/jobs/berlin`)
  await expect(localizedJob.locator('time')).toHaveText('22 nov. 2026')
  await localizedJob.getByRole('button', { name: 'Afficher dans la liste', exact: true }).press('Enter')
  const localizedList = localizedExplorer.getByRole('list', { name: 'Résultats des offres observées', exact: true })
  await expect(postingIn(localizedList, BERLIN).locator('..')).toBeFocused()

  expect(requests).toEqual([`GET ${LIST}`, READ, CARD_READ])
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('Market observation clears a reused map selection and preserves the next file during an import', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const replacementTitle = 'Werkstudent für kommunale Bahnanlagen beim zweiten Beobachtungsanbieter (DEMO)'
  const laterTitle = 'Werkstudent für Fahrgastdaten im dritten Beobachtungsbestand (DEMO)'
  function replacement(id, title) {
    const origin = `https://observations-${id}.example.test`
    const place = { ...berlinSite, source_url: `${origin}/workplace` }
    return { ...batch, file_sha256: id.repeat(64), source: { ...batch.source, name: `Synthetic publisher ${id} (DEMO)`,
      url: `${origin}/bulletin`, license_url: `${origin}/license` },
      jobs: [observedJob('berlin', title, 'current', { published_on: '2026-11-22', region: 'DE-BE',
        work_mode: 'onsite', workplace: place, source_url: `${origin}/jobs/berlin`, card_key: CARD_KEY })] }
  }
  const replacementBatch = replacement('b', replacementTitle)
  const laterBatch = replacement('c', laterTitle)
  const replacementBytes = Buffer.from(JSON.stringify(observationFile(replacementBatch)))
  const laterBytes = Buffer.from(JSON.stringify(observationFile(laterBatch)))
  const releaseImport = Promise.withResolvers()
  const releaseCard = Promise.withResolvers()
  const uploads = []
  const { explorer, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
    [READ]: route => route.fulfill({ json: batch }),
    [CARD_READ]: async route => {
      await releaseCard.promise
      return route.fulfill({ json: saved })
    },
    [WRITE]: async (route, request) => {
      uploads.push(request.postDataBuffer())
      if (uploads.length === 1) {
        await releaseImport.promise
        return route.fulfill({ json: replacementBatch })
      }
      return route.fulfill({ json: laterBatch })
    },
  })
  await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
  const region = explorer.getByRole('combobox', { name: 'Region', exact: true })
  const role = explorer.getByRole('combobox', { name: 'Role', exact: true })
  const period = explorer.getByRole('combobox', { name: 'Publication period', exact: true })
  await region.selectOption('DE-BE')
  await role.selectOption('Werkstudent')
  await period.selectOption('all')
  const results = resultsIn(explorer)
  const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
  const viewport = explorer.getByRole('group', { name: 'Map viewport', exact: true })
  await postingIn(results, BERLIN).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
  await expect(selected).toBeVisible()
  await expect(viewport.getByRole('button', { name: '2 workplaces at the same location', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(postingIn(selected.locator('..'), BERLIN)).toBeVisible()

  const file = explorer.getByLabel('Observation file', { exact: true })
  const importButton = explorer.getByRole('button', { name: 'Import observations', exact: true })
  const replacementMarker = viewport.getByRole('button', { name: `${replacementTitle} · Worksite`, exact: true })
  const replacementOpener = postingIn(results, replacementTitle).getByRole('button', { name: 'Open saved Card', exact: true })
  const originalOpener = postingIn(results, BERLIN).getByRole('button', { name: 'Open saved Card', exact: true })
  try {
    await originalOpener.press('Enter')
    await expect(originalOpener).toBeDisabled()
    await expect.poll(() => requests).toEqual([`GET ${LIST}`, READ, CARD_READ])
    await file.setInputFiles({ name: 'replacement-observations.json', mimeType: 'application/json', buffer: replacementBytes })
    await importButton.press('Enter')
    await expect(explorer.getByText('Checking observation file…', { exact: true })).toBeVisible()
    await expect.poll(() => uploads).toEqual([replacementBytes])
    await file.setInputFiles({ name: 'next-observations.json', mimeType: 'application/json', buffer: laterBytes })
    await expect(importButton).toBeDisabled()
    await expect(selected).toBeVisible()
    expect(requests).toEqual([`GET ${LIST}`, READ, CARD_READ, WRITE])
    releaseImport.resolve()
    await expect(replacementMarker).toHaveAttribute('aria-pressed', 'false')
    await expect(selected).toHaveCount(0)
  } finally {
    releaseImport.resolve()
    releaseCard.resolve()
  }
  await expect(replacementOpener).toBeEnabled()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(postingIn(results, BERLIN)).toHaveCount(0)
  await expect(region).toHaveValue('DE-BE')
  await expect(role).toHaveValue('Werkstudent')
  await expect(period).toHaveValue('all')
  expect(await file.evaluate(input => Array.from(input.files, selectedFile => selectedFile.name))).toEqual(['next-observations.json'])
  await expect(importButton).toBeEnabled()
  expect(uploads).toEqual([replacementBytes])

  await importButton.press('Enter')
  await expect(postingIn(results, laterTitle)).toBeVisible()
  await expect(importButton).toBeDisabled()
  expect(uploads).toEqual([replacementBytes, laterBytes])
  expect(requests).toEqual([`GET ${LIST}`, READ, CARD_READ, WRITE, WRITE])
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('Market observation preserves the accepted batch and conditions across failed reads and uploads at 900×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const validPayload = Buffer.from(JSON.stringify(observationFile(), null, 2))
  const invalidFile = observationFile()
  invalidFile.jobs[0].title = ''
  const invalidPayload = Buffer.from(JSON.stringify(invalidFile, null, 2))
  const releaseInitial = Promise.withResolvers()
  const releaseRefresh = Promise.withResolvers()
  const uploads = []
  let reads = 0
  const { nav, marketNav, main, explorer, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
    [READ]: async route => {
      const attempt = ++reads
      if (attempt === 1) {
        await releaseInitial.promise
        return route.fulfill({ json: null })
      }
      if (attempt === 2) {
        await releaseRefresh.promise
        return route.fulfill({ status: 503, json: { detail: 'Synthetic observation read failure' } })
      }
      return route.fulfill({ json: batch })
    },
    [WRITE]: (route, request) => {
      uploads.push({ contentType: request.headers()['content-type'], raw: request.postDataBuffer() })
      if (uploads.length === 1) return route.fulfill({ json: batch })
      return route.fulfill({ status: 422, json: { detail: { code: 'market.invalid_observation',
        issues: [{ path: ['jobs', 0, 'title'], code: 'string_too_short' }] } } })
    },
  })
  const summary = explorer.getByText('Explore observed jobs', { exact: true })
  const importFile = explorer.getByLabel('Observation file', { exact: true })
  const importButton = explorer.getByRole('button', { name: 'Import observations', exact: true })
  const results = resultsIn(explorer)
  const filters = explorer.getByRole('group', { name: 'Observation filters', exact: true })
  const region = filters.getByRole('combobox', { name: 'Region', exact: true })
  const role = filters.getByRole('combobox', { name: 'Role', exact: true })
  await expect(summary).toBeVisible()
  await expect.poll(() => requests).toEqual([`GET ${LIST}`])
  const empty = explorer.getByText('Import a dated batch of job observations with its source and reuse terms.', { exact: true })
  try {
    await summary.press('Enter')
    await expect.poll(() => requests).toEqual([`GET ${LIST}`, READ])
    await expect(explorer.getByText('Reading saved observations…', { exact: true })).toBeVisible()
    await expect(empty).toHaveCount(0)
  } finally {
    releaseInitial.resolve()
  }
  await expect(empty).toBeVisible()
  await expect(explorer.getByRole('region', { name: 'New postings by period', exact: true })).toHaveCount(0)
  await expect(importButton).toBeDisabled()
  expect(requests).toEqual([`GET ${LIST}`, READ])
  await importFile.setInputFiles({ name: 'observations.json', mimeType: 'application/json', buffer: validPayload })
  await expect(importButton).toBeEnabled()
  expect(uploads).toEqual([])
  await importButton.press('Enter')
  await expect(explorer.getByText('Observation imported.', { exact: true })).toBeVisible()
  expect(uploads).toEqual([{ contentType: 'application/json', raw: validPayload }])

  await region.selectOption('DE-BE')
  await role.selectOption('Werkstudent')
  await expect(results.getByRole('article')).toHaveCount(3)
  await filters.getByRole('button', { name: 'Save observation conditions', exact: true }).press('Enter')
  await expect(explorer.getByText('Observation conditions saved on this device.', { exact: true })).toBeVisible()
  expect(requests).toEqual([`GET ${LIST}`, READ, WRITE])
  const refresh = explorer.getByRole('button', { name: 'Refresh observations', exact: true })
  try {
    await refresh.press('Enter')
    await expect(explorer.getByText('Reading saved observations…', { exact: true })).toBeVisible()
    await expect(refresh).toBeDisabled()
    await expect(postingIn(results, BERLIN)).toBeVisible()
    await expect(results.getByRole('article')).toHaveCount(3)
  } finally {
    releaseRefresh.resolve()
  }
  await expect(explorer.getByRole('alert')).toHaveText('The observation batch could not be read. Try again. The last loaded batch is still available.')
  await expect(results.getByRole('article')).toHaveCount(3)
  const language = page.locator('.app-shell__language')
  await language.selectOption('fr')
  const localizedExplorer = main.locator('.market-evidence')
  await expect(localizedExplorer.getByLabel('Fichier d’observations', { exact: true })).toBeVisible()
  await expect(localizedExplorer.getByText('Choisir un fichier', { exact: true })).toBeVisible()
  await expect(localizedExplorer.getByText('Aucun fichier sélectionné', { exact: true })).toBeVisible()
  await expect(localizedExplorer.getByRole('alert')).toHaveText('Impossible de charger les observations. Réessayez. Les dernières observations chargées restent disponibles.')
  await expect(localizedExplorer.getByRole('region', { name: 'Nouvelles offres par période', exact: true })).toBeVisible()
  await localizedExplorer.getByRole('button', { name: 'Recharger les observations', exact: true }).press('Enter')
  await expect(localizedExplorer.getByText('Observations enregistrées chargées.', { exact: true })).toBeVisible()
  await language.selectOption('en')
  await expect(explorer.getByText('Saved observation loaded.', { exact: true })).toBeVisible()
  await expect(region).toHaveValue('DE-BE')
  await expect(role).toHaveValue('Werkstudent')

  await importFile.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: invalidPayload })
  await importButton.press('Enter')
  await expect(explorer.getByRole('alert')).toHaveText('Correct the observation file at jobs.0.title. The last loaded batch is still available.')
  await expect(postingIn(results, BERLIN)).toBeVisible()
  await expect(results.getByRole('article')).toHaveCount(3)
  expect(uploads).toEqual([{ contentType: 'application/json', raw: validPayload }, { contentType: 'application/json', raw: invalidPayload }])

  await nav.getByRole('button', { name: 'Import posting', exact: true }).press('Enter')
  await marketNav.press('Enter')
  await expect(summary).toBeVisible()
  await expect.poll(() => requests).toEqual([`GET ${LIST}`, READ, WRITE, READ, READ, WRITE, `GET ${LIST}`])
  await summary.press('Enter')
  await expect(region).toHaveValue('DE-BE')
  await expect(role).toHaveValue('Werkstudent')
  await expect(results.getByRole('article')).toHaveCount(3)
  await explorer.getByRole('group', { name: 'Results view', exact: true }).getByRole('button', { name: 'Map', exact: true }).press('Enter')
  const viewport = explorer.getByRole('group', { name: 'Map viewport', exact: true })
  await expect(viewport.getByRole('button')).toHaveCount(1)
  await expect(viewport.getByRole('button', { name: `${BERLIN} · Worksite`, exact: true })).toBeVisible()
  expect(await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
  expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await viewport.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('market-observation-map-tablet.png'), animations: 'disabled' })
  expect(requests).toEqual([`GET ${LIST}`, READ, WRITE, READ, READ, WRITE, `GET ${LIST}`, READ])
  expect(unexpected).toEqual([])
  expect(diagnostics.length).toBeLessThanOrEqual(2)
  for (const diagnostic of diagnostics) {
    expect(diagnostic).toEqual({ type: 'error', url: `${API}${OBSERVATION}`, text: expect.stringMatching(/503|422/) })
  }
})

for (const width of [1440, 900]) {
  test(`R040 map counts each posting once and filters its actual workplaces at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const twoSites = structuredClone(batch)
    const berlin = twoSites.jobs.find(job => job.source_posting_id === 'berlin')
    berlin.workplace = null
    berlin.workplaces = [{ ...berlinSite, region: 'DE-BE' }, {
      latitude: 53.541, longitude: 9.975, label: 'Arbeitsstätte Hamburg-Hafen (DEMO)', precision: 'worksite',
      source_url: `${SOURCE}/workplaces/harbor`, region: 'DE-HH',
    }]
    const { explorer, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, { [READ]: route => route.fulfill({ json: twoSites }) })
    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    const results = resultsIn(explorer)
    const trends = explorer.getByRole('region', { name: 'New postings by period', exact: true })
    await expect(trends.getByRole('button', { name: /^Current period 4 22 Nov 2026/ })).toBeVisible()
    await expect(results.getByRole('article')).toHaveCount(4)
    const region = explorer.getByRole('combobox', { name: 'Region', exact: true })
    await region.selectOption('DE-HH')
    await expect(results.getByRole('article')).toHaveCount(2)
    await expect(trends.getByRole('button', { name: /^Current period 2 22 Nov 2026/ })).toBeVisible()
    const berlinPosting = postingIn(results, BERLIN)
    await expect(berlinPosting.getByRole('link', { name: 'Arbeitsstätte Hamburg-Hafen (DEMO)' })).toHaveAttribute('href', `${SOURCE}/workplaces/harbor`)
    await berlinPosting.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
    const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true }).locator('..')
    await expect(selected.getByRole('link', { name: 'Arbeitsstätte Hamburg-Hafen (DEMO)' })).toBeVisible()
    await expect(selected.getByRole('link', { name: berlinSite.label })).toHaveCount(0)
    const viewport = explorer.getByRole('group', { name: 'Map viewport', exact: true })
    await expect(viewport.getByRole('button')).toHaveCount(2)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })

  test(`R040 map lets shared coordinates return to the chosen posting beyond the first page at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const names = Array.from({ length: 18 }, (_, index) => `Werkstudent für strategische Schienenverkehrsplanung und kommunale Infrastruktur ${index + 1} (DEMO)`)
    const manyJobs = { ...batch, jobs: names.map((name, index) => observedJob(`job-${index}`, name, 'current', {
      published_on: '2026-11-26', region: 'DE-BE', work_mode: 'onsite', workplace: { ...berlinSite, label: `Arbeitsstätte ${index + 1} (DEMO)` },
    })) }
    const { main, explorer, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, { [READ]: route => route.fulfill({ json: manyJobs }) })
    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    const results = resultsIn(explorer)
    await expect(results.getByRole('article')).toHaveCount(15)
    await explorer.getByRole('button', { name: 'Map', exact: true }).press('Enter')
    const viewport = explorer.getByRole('group', { name: 'Map viewport', exact: true })
    const marker = viewport.getByRole('button', { name: '18 workplaces at the same location', exact: true })
    if (width === 900) await marker.click()
    else await marker.press('Enter')
    const choices = explorer.getByRole('region', { name: 'Workplaces at this location', exact: true })
    const first = choices.getByRole('button').filter({ hasText: names[0] })
    if (width === 1440) await expect(first).toBeFocused()
    await choices.getByRole('button').filter({ hasText: names[17] }).press('Enter')
    const selection = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
    await expect(selection).toBeFocused()
    await expect(selection.locator('..').getByRole('heading', { name: names[17], exact: true })).toBeVisible()
    await expect(postingIn(results, names[17])).toHaveCount(0)
    await selection.locator('..').getByRole('button', { name: 'Show in list', exact: true }).press('Enter')
    await expect(viewport).toHaveCount(0)
    const row = postingIn(results, names[17]).locator('..')
    await expect(row).toBeFocused()
    await expect(row).toBeInViewport()
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('market-shared-pin-to-posting.png'), animations: 'disabled' })
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`Market follows the observation record separately from the original posting at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const employerUrl = 'https://employer.example.test/jobs/transport-research'
    const observationUrl = `${SOURCE}/record/transport-research`
    const latest = { ...batch, jobs: batch.jobs.map(job => {
      if (job.title === HAMBURG) return { ...job, source_url: employerUrl, source_record_url: observationUrl }
      if (job.title === REMOTE) return { ...job, source_record_url: job.source_url }
      return job
    }) }
    const { explorer, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
      [READ]: route => route.fulfill({ json: latest }),
    })
    for (const [url, title] of [[observationUrl, 'Synthetic observation record'], [employerUrl, 'Synthetic employer posting']]) {
      await context.route(url, route => route.fulfill({ contentType: 'text/html', body: `<h1>${title}</h1>` }))
    }
    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    const results = resultsIn(explorer)
    const sourceLink = row => row.getByRole('link', { name: 'View observation source', exact: true })
    const originalLink = row => row.getByRole('link', { name: 'Open original posting', exact: true })
    await expect(sourceLink(postingIn(results, BERLIN))).toHaveCount(0)
    await expect(sourceLink(postingIn(results, REMOTE))).toHaveCount(0)
    await expect(originalLink(postingIn(results, REMOTE))).toHaveCount(1)
    const job = postingIn(results, HAMBURG)
    await expect(sourceLink(job)).toHaveAttribute('href', observationUrl)
    await expect(originalLink(job)).toHaveAttribute('href', employerUrl)
    await Promise.all([
      page.waitForEvent('popup').then(async popup => {
        await expect(popup.getByRole('heading', { name: 'Synthetic observation record', exact: true })).toBeVisible()
        await popup.close()
      }),
      sourceLink(job).press('Enter'),
    ])
    await job.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
    const map = explorer.getByRole('region', { name: 'Map results', exact: true })
    const selected = map.getByRole('heading', { name: 'Selected workplace', exact: true })
    const mappedJob = postingIn(map, HAMBURG)
    const pin = map.getByRole('button', { name: `${HAMBURG} · Approximate city location`, exact: true })
    await expect(pin).toHaveAttribute('aria-pressed', 'true')
    await expect(sourceLink(mappedJob)).toHaveAttribute('href', observationUrl)
    await expect(originalLink(mappedJob)).toHaveAttribute('href', employerUrl)
    await expect(mappedJob.getByRole('link', { name: 'Hamburg (DEMO)', exact: true })).toHaveAttribute('href', `${SOURCE}/workplaces/hamburg`)
    await expect(mappedJob.getByText('Hybrid', { exact: true })).toBeVisible()
    expect((await sourceLink(mappedJob).boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await originalLink(mappedJob).focus()
    await page.keyboard.press('Tab')
    await expect(sourceLink(mappedJob)).toBeFocused()
    expect(await mappedJob.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('market-observation-record-and-original.png'), animations: 'disabled' })
    await Promise.all([
      page.waitForEvent('popup').then(async popup => {
        await expect(popup.getByRole('heading', { name: 'Synthetic employer posting', exact: true })).toBeVisible()
        await popup.close()
      }),
      originalLink(mappedJob).press('Enter'),
    ])
    await mappedJob.getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
    const handoff = page.getByRole('region', { name: 'Market posting link', exact: true })
    await expect(handoff).toContainText(employerUrl)
    await expect(handoff).not.toContainText(observationUrl)
    await handoff.getByRole('button', { name: 'Use Market link', exact: true }).press('Enter')
    await expect(page.getByRole('textbox', { name: 'Posting link', exact: true })).toHaveValue(employerUrl)
    await page.getByRole('button', { name: 'Back to Market', exact: true }).press('Enter')
    await expect(selected).toBeFocused()
    await expect(sourceLink(mappedJob)).toHaveAttribute('href', observationUrl)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R054-11 native Market source return keeps the verified workspace at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const file = '1'.repeat(64)
    const scope = 'tracer-expected-card-edit-workspace-file'
    const headers = { 'Tracer-Card-Edit-Workspace-File': file, 'Access-Control-Expose-Headers': 'Tracer-Card-Edit-Workspace-File' }
    const bytes = Buffer.from(JSON.stringify({ ...observationFile(), observed_on: '2026-11-30' }))
    const received = { ...batch, observed_on: '2026-11-30', file_sha256: createHash('sha256').update(bytes).digest('hex') }
    const rechecks = []
    const writes = []
    let unavailable = false
    const retryStatus = route => route.fulfill({ status: 503, json: { detail: 'Synthetic temporary read failure' } })
    const { explorer, unexpected } = await openMarket({ page, context, baseURL }, {
      [`GET ${LIST}`]: (route, request) => {
        if (unavailable) {
          rechecks.push(['cards', request.headers()[scope]])
          return retryStatus(route)
        }
        return route.fulfill({ headers, json: [saved] })
      },
      [READ]: (route, request) => {
        if (unavailable) {
          rechecks.push(['observations', request.headers()[scope]])
          return retryStatus(route)
        }
        return route.fulfill({ headers, json: batch })
      },
      [WRITE]: route => {
        writes.push({ legacy: true })
        return route.fulfill({ json: received })
      },
      [`PUT ${OBSERVATION}/workspace-import?expected_file_sha256=${batch.file_sha256}`]: (route, request) => {
        writes.push({ file: request.headers()[scope], bytes: request.postDataBuffer() })
        return route.fulfill({ headers, json: received })
      },
    })
    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    await postingIn(resultsIn(explorer), HAMBURG).getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
    unavailable = true
    await page.getByRole('button', { name: 'Back to Market', exact: true }).press('Enter')
    await expect(explorer.getByRole('alert').filter({ hasText: 'The last loaded batch is still available.' })).toBeVisible()
    await expect(postingIn(resultsIn(explorer), HAMBURG)).toBeVisible()
    await expect.poll(() => rechecks.length).toBe(2)
    const input = explorer.getByLabel('Observation file', { exact: true })
    await input.setInputFiles({ name: 'retained-observation.json', mimeType: 'application/json', buffer: bytes })
    const importButton = explorer.getByRole('button', { name: 'Import observations', exact: true })
    await expect(importButton).toBeDisabled()
    await importButton.press('Enter')
    expect(writes).toEqual([])
    expect(rechecks).toEqual(expect.arrayContaining([['cards', file], ['observations', file]]))

    unavailable = false
    await explorer.getByRole('button', { name: 'Refresh observations', exact: true }).press('Enter')
    await expect(input).toHaveValue(/retained-observation\.json$/)
    await expect(importButton).toBeEnabled()
    await importButton.press('Enter')
    await expect(explorer.getByText('Observation imported.', { exact: true })).toBeVisible()
    expect(writes).toEqual([{ file, bytes }])
    expect(unexpected).toEqual([])
  })
}

test('R040 map restores Market filters and selected workplace after keeping the posting draft', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const { nav, marketNav, explorer, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, { [READ]: route => route.fulfill({ json: batch }) })
  const importNav = nav.getByRole('button', { name: 'Import posting', exact: true })
  const existingDraft = 'Vorhandener Entwurf zur barrierefreien Fahrgastinformation (DEMO)'
  await importNav.press('Enter')
  await page.getByRole('textbox', { name: 'Posting text', exact: true }).fill(existingDraft)
  await marketNav.press('Enter')
  await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
  const region = explorer.getByRole('combobox', { name: 'Region', exact: true })
  const role = explorer.getByRole('combobox', { name: 'Role', exact: true })
  const period = explorer.getByRole('combobox', { name: 'Publication period', exact: true })
  await region.selectOption('DE-HH')
  await role.selectOption('Praktikum')
  await period.selectOption('all')
  await postingIn(resultsIn(explorer), HAMBURG).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
  const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
  await selected.locator('..').getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
  await page.getByRole('button', { name: 'Keep current draft', exact: true }).press('Enter')
  await expect(page.getByRole('textbox', { name: 'Posting text', exact: true })).toHaveValue(existingDraft)
  await marketNav.press('Enter')
  await expect(region).toHaveValue('DE-HH')
  await expect(role).toHaveValue('Praktikum')
  await expect(period).toHaveValue('all')
  await expect(selected).toBeFocused()
  await expect(selected.locator('..').getByRole('heading', { name: HAMBURG, exact: true })).toBeVisible()
  await expect(explorer.getByRole('group', { name: 'Map viewport', exact: true }).getByRole('button', { name: `${HAMBURG} · Approximate city location`, exact: true })).toHaveAttribute('aria-pressed', 'true')
  await selected.locator('..').getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
  await page.getByRole('button', { name: 'Keep current draft', exact: true }).press('Enter')
  await page.getByRole('button', { name: 'Back to Market', exact: true }).press('Enter')
  await expect(region).toHaveValue('DE-HH')
  await expect(role).toHaveValue('Praktikum')
  await expect(period).toHaveValue('all')
  await expect(selected).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('market-return-from-import.png'), animations: 'disabled' })
  await importNav.press('Enter')
  await expect(page.getByRole('textbox', { name: 'Posting text', exact: true })).toHaveValue(existingDraft)
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('Market retains a confirmed missing Card when returning from its original posting', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const { explorer, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
    [READ]: route => route.fulfill({ json: batch }),
    [CARD_READ]: route => route.fulfill({ status: 404, json: { detail: 'Posting card not found' } }),
  })
  await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
  await postingIn(resultsIn(explorer), BERLIN).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
  const heading = explorer.getByRole('heading', { name: 'Selected workplace' })
  const selected = postingIn(heading.locator('..'), BERLIN)
  const openCard = selected.getByRole('button', { name: 'Open saved Card', exact: true })
  const reviewSource = selected.getByRole('button', { name: 'Review source for a Card', exact: true })
  await openCard.press('Enter')
  await expect(explorer.getByRole('alert')).toHaveText('This saved job is no longer available.')
  await reviewSource.press('Enter')
  await page.getByRole('button', { name: 'Back to Market', exact: true }).press('Enter')
  await expect(explorer.getByText('Saved observation loaded.', { exact: true })).toBeVisible()
  await expect(heading).toBeFocused()
  await expect(reviewSource).toBeEnabled()
  await expect(openCard).toHaveCount(0)
  expect(requests.filter(request => request === CARD_READ)).toHaveLength(1)
  expect(unexpected).toEqual([])
  for (const diagnostic of diagnostics) {
    expect(diagnostic).toEqual({ type: 'error', url: `${API}${LIST}/${CARD_KEY}`, text: expect.stringMatching(/404/) })
  }
})

test('Market hands focus back to the map when the return refresh replaces a focused workplace', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const refresh = Promise.withResolvers()
  let reads = 0
  const replacement = { ...batch, file_sha256: 'd'.repeat(64), jobs: batch.jobs.filter(job => job.title !== HAMBURG) }
  const { explorer, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
    [READ]: async route => {
      if (++reads === 1) return route.fulfill({ json: batch })
      await refresh.promise
      return route.fulfill({ json: replacement })
    },
  })
  await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
  await postingIn(resultsIn(explorer), HAMBURG).getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
  const map = explorer.getByRole('region', { name: 'Map results', exact: true })
  const heading = map.getByRole('heading', { name: 'Selected workplace' })
  await postingIn(heading.locator('..'), HAMBURG).getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
  await page.getByRole('button', { name: 'Back to Market', exact: true }).press('Enter')
  try {
    await expect.poll(() => reads).toBe(2)
    await expect(heading).toBeFocused()
  } finally {
    refresh.resolve()
  }
  await expect(heading).toHaveCount(0)
  await expect(map).toBeFocused()
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R041 neighboring marker centers select their own geographic locations at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const first = 'Werkstudent Fahrgastinformation (DEMO)'
    const second = 'Werkstudent Mobilitätsmodellierung (DEMO)'
    const nearby = 'Werkstudent Barrierefreie Verkehrsplanung (DEMO)'
    const jobs = [first, second, nearby].map((title, index) => observedJob(`near-${index}`, title, 'current', {
      published_on: '2026-11-26', region: 'DE-BE', work_mode: 'onsite',
      workplace: index === 2 ? { ...berlinSite, longitude: berlinSite.longitude + 0.25, label: 'Arbeitsstätte Berlin-Ost (DEMO)' } : berlinSite,
    }))
    const { explorer, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
      [READ]: route => route.fulfill({ json: { ...batch, jobs } }),
    })
    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    await expect(resultsIn(explorer).getByRole('article')).toHaveCount(3)
    await explorer.getByRole('button', { name: 'Map', exact: true }).press('Enter')
    const viewport = explorer.getByRole('group', { name: 'Map viewport', exact: true })
    const shared = viewport.getByRole('button', { name: '2 workplaces at the same location', exact: true })
    const adjacent = viewport.getByRole('button', { name: `${nearby} · Worksite`, exact: true })
    await viewport.screenshot({ path: testInfo.outputPath('neighboring-marker-map.png'), animations: 'disabled' })
    await shared.scrollIntoViewIfNeeded()
    const center = async marker => {
      const box = await marker.boundingBox()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    const sharedCenter = await center(shared)
    const adjacentCenter = await center(adjacent)
    expect(Math.abs(sharedCenter.x - adjacentCenter.x)).toBeGreaterThan(1)
    expect(Math.abs(sharedCenter.x - adjacentCenter.x)).toBeLessThan(22)
    await page.mouse.click(sharedCenter.x, sharedCenter.y)
    const choices = explorer.getByRole('region', { name: 'Workplaces at this location', exact: true })
    await expect(choices.getByRole('button')).toHaveCount(2)
    await expect(choices.getByRole('button', { name: new RegExp(first.replace(' (DEMO)', '')) })).toBeFocused()
    await expect(explorer.getByText('2 locations shown. Dashed markers are approximate.', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('neighboring-marker-choices.png'), animations: 'disabled' })

    await page.keyboard.press('Escape')
    await expect(shared).toBeFocused()
    const nextCenter = await center(adjacent)
    await page.mouse.click(nextCenter.x, nextCenter.y)
    const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
    await expect(postingIn(selected.locator('..'), nearby)).toBeVisible()
    await expect(choices).toHaveCount(0)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R047-05 co-located jobs show observed employers before a Card opens at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })

    const title = 'Werkstudent Verkehrsplanung (DEMO)'
    const employers = ['Berliner Stadtverkehr AG (DEMO)', 'Forschungsgruppe für barrierefreie Verkehrsinfrastruktur Berlin (DEMO)']
    const savedTitles = ['Saved tram planning Card (DEMO)', 'Saved accessibility research Card (DEMO)']
    const otherKey = 'a0000000-0000-4000-8000-000000000043'
    const jobs = [...employers, null].map((employer, index) => observedJob(`same-site-${index}`, title, 'current', {
      employer, workplace: berlinSite, region: 'DE-BE', work_mode: 'onsite', published_on: '2026-11-26',
      card_key: [CARD_KEY, otherKey, null][index],
    }))
    const cards = [CARD_KEY, otherKey].map((card_key, index) => ({
      ...saved, card_key, posting: postingFixture(fixture.importKey, savedTitles[index], fixture.importSource).details,
    }))
    const { main, explorer, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
      [READ]: route => route.fulfill({ json: { ...batch, jobs } }),
      [`GET ${LIST}`]: route => route.fulfill({ json: cards }),
      [CARD_READ]: route => route.fulfill({ json: cards[0] }),
      [`GET ${LIST}/${otherKey}`]: route => route.fulfill({ json: cards[1] }),
    })

    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    await expect(resultsIn(explorer).getByRole('article')).toHaveCount(3)
    await explorer.getByRole('button', { name: 'Map', exact: true }).press('Enter')
    const map = explorer.getByRole('region', { name: 'Map results', exact: true })
    const marker = map.getByRole('button', { name: '3 workplaces at the same location', exact: true })
    const choices = map.getByRole('region', { name: 'Workplaces at this location', exact: true })
    const selection = map.getByRole('heading', { name: 'Selected workplace', exact: true })
    const options = employers.map(employer => choices.getByRole('button', { name: new RegExp(employer.replace(' (DEMO)', '')) }))

    await marker.press('Enter')
    await expect(choices.getByRole('button')).toHaveCount(3)
    await expect(options[0]).toBeFocused()
    await expect(options[1]).toBeVisible()
    await expect(choices.getByRole('button', { name: /Employer unknown/ })).toBeVisible()
    await expect(selection).toHaveCount(0)
    expect(requests).toEqual([`GET ${LIST}`, READ])
    await choices.screenshot({ path: testInfo.outputPath('co-located-employers.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(marker).toBeFocused()
    await expect(choices).toHaveCount(0)

    const dialog = page.getByRole('dialog')
    for (const [index, option] of options.entries()) {
      await marker.press('Enter')
      await option.press('Enter')
      await expect(selection).toBeFocused()
      const job = postingIn(selection.locator('..'), title)
      await expect(job.getByText(employers[index], { exact: true })).toBeVisible()
      await expect(job.getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', jobs[index].source_url)
      const opener = job.getByRole('button', { name: 'Open saved Card', exact: true })
      await opener.press('Enter')
      await expect(dialog.getByRole('heading', { name: savedTitles[index], exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(opener).toBeFocused()
    }
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    expect(requests).toEqual([`GET ${LIST}`, READ, CARD_READ, `GET ${LIST}/${otherKey}`])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R049-02 distinguishes same-city Market choices by employer-stated street at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const title = 'Werkstudentin für barrierefreie Fahrgastinformation (DEMO)'
    const employer = 'Berliner Stadtverkehr AG (DEMO)'
    const addresses = [
      'Beispielstraße 12, 10178 Berlin (DEMO)',
      'Musterallee 78, Haus für kommunale Schienenverkehrsplanung und barrierefreie Fahrgastinformation, 10178 Berlin (DEMO)',
      'Teststraße 26, 10243 Berlin (DEMO)',
    ]
    const jobs = addresses.map((address, index) => observedJob(`street-${index}`, title, 'current', {
      employer, region: 'DE-BE', work_mode: 'onsite', published_on: '2026-11-26',
      posted_workplace_address: address, source_record_url: `${SOURCE}/observations/street-${index}`,
      workplace: { ...berlinSite, longitude: berlinSite.longitude + (index === 2 ? 0.12 : 0),
        source_url: `${SOURCE}/workplaces/street-${index}` },
    }))
    const multiAddress = 'Anzeigenstraße 5, 10178 Berlin (DEMO)'
    const berlinAlternative = { ...berlinSite, label: 'Standort für Mobilitätsmessungen (DEMO)', longitude: 13.2,
      region: 'DE-BE', source_url: `${SOURCE}/workplaces/multi-berlin` }
    const multi = observedJob('multi-street', title, 'current', {
      employer, region: 'DE-BE', work_mode: 'hybrid', published_on: '2026-11-26', posted_workplace_address: multiAddress,
      workplaces: [berlinAlternative, { ...berlinAlternative, latitude: 53.55, longitude: 9.99, region: 'DE-HH' }],
    })
    const { main, explorer, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
      [READ]: route => route.fulfill({ json: { ...batch, jobs: [...jobs, multi] } }),
    })
    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    await explorer.getByRole('combobox', { name: 'Region', exact: true }).selectOption('DE-BE')
    await explorer.getByRole('button', { name: 'Map', exact: true }).press('Enter')
    const map = explorer.getByRole('region', { name: 'Map results', exact: true })
    const viewport = map.getByRole('group', { name: 'Map viewport', exact: true })
    const groupMarker = viewport.getByRole('button', { name: /^2 workplaces at the same location/ })
    const selected = map.getByRole('heading', { name: 'Selected workplace', exact: true })
    const choiceRegion = map.getByRole('region', { name: 'Workplaces at this location', exact: true })
    await groupMarker.press('Enter')
    const first = choiceRegion.getByRole('button', { name: /Beispielstraße 12/ })
    const second = choiceRegion.getByRole('button', { name: /Musterallee 78/ })
    await expect(first).toBeFocused()
    for (const [option, street] of [[first, addresses[0]], [second, addresses[1]]]) {
      await expect(option).toContainText(title)
      await expect(option).toContainText(employer)
      await expect(option).toContainText(`Employer-stated address: ${street}`)
      expect((await option.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }
    await expect(selected).toHaveCount(0)
    await choiceRegion.screenshot({ path: testInfo.outputPath('same-city-street-choices.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(groupMarker).toBeFocused()
    await groupMarker.press('Enter')
    await page.keyboard.press('Tab')
    await expect(second).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(selected).toBeFocused()
    const selectedJob = postingIn(selected.locator('..'), title)
    await expect(selectedJob.getByRole('link', { name: `${addresses[1]} in the original posting`, exact: true })).toHaveAttribute('href', jobs[1].source_url)
    await expect(selectedJob.getByRole('link', { name: berlinSite.label, exact: true })).toHaveAttribute('href', jobs[1].workplace.source_url)
    await expect(selectedJob.getByRole('link', { name: 'View observation source', exact: true })).toHaveAttribute('href', jobs[1].source_record_url)
    const mapGeometry = () => map.evaluate(element => {
      const top = element.getBoundingClientRect().top
      const viewport = element.querySelector('[aria-label="Map viewport"]').getBoundingClientRect()
      const selection = element.querySelector('.market-evidence__map-selection').getBoundingClientRect()
      return { viewportTop: viewport.top - top, viewportHeight: viewport.height, selectionTop: selection.top - top }
    })
    const geometryBeforeFocus = await mapGeometry()
    const streetMarker = viewport.getByRole('button', { name: /Worksite.*Employer-stated address: Teststraße 26/ })
    await streetMarker.focus()
    await expect(streetMarker).toHaveAttribute('aria-pressed', 'false')
    const focusedAddress = map.getByText(`Employer-stated address: ${addresses[2]}`, { exact: true })
    await expect(focusedAddress).toBeVisible()
    await expect(focusedAddress).toHaveCSS('pointer-events', 'none')
    expect(await mapGeometry()).toEqual(geometryBeforeFocus)
    const multiMarker = viewport.getByRole('button', { name: /Standort für Mobilitätsmessungen/ })
    await page.keyboard.press('Tab')
    await expect(multiMarker).toBeFocused()
    await expect(multiMarker).not.toHaveAccessibleName(/Employer-stated address/)
    await expect(focusedAddress).toHaveCount(0)
    expect(await mapGeometry()).toEqual(geometryBeforeFocus)
    await multiMarker.press('Enter')
    await expect(selected).toBeFocused()
    await expect(selectedJob.getByRole('link', { name: `${multiAddress} in the original posting`, exact: true })).toHaveAttribute('href', multi.source_url)
    await expect(selectedJob.getByRole('link', { name: berlinAlternative.label, exact: true })).toHaveAttribute('href', berlinAlternative.source_url)
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    expect(requests).toEqual([`GET ${LIST}`, READ])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('R041 overlapping projected centers keep their distinct observed locations selectable', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const jobs = ['Bahnhofsplanung (DEMO)', 'Mobilitätsdaten (DEMO)'].map((title, index) => observedJob(`projected-${index}`, title, 'current', {
    published_on: '2026-11-26', region: 'DE-BE', work_mode: 'onsite',
    workplace: { ...berlinSite, longitude: berlinSite.longitude + index * 0.000001, label: `Betriebsstätte ${index + 1} (DEMO)` },
  }))
  const { explorer, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
    [READ]: route => route.fulfill({ json: { ...batch, jobs } }),
  })
  await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
  await expect(resultsIn(explorer).getByRole('article')).toHaveCount(2)
  await explorer.getByRole('button', { name: 'Map', exact: true }).press('Enter')
  const viewport = explorer.getByRole('group', { name: 'Map viewport', exact: true })
  const first = viewport.getByRole('button', { name: `${jobs[0].title} · Worksite`, exact: true })
  const second = viewport.getByRole('button', { name: `${jobs[1].title} · Worksite`, exact: true })
  // Scroll the React-owned viewport and measure the live Leaflet markers together.
  await viewport.scrollIntoViewIfNeeded()
  await expect(first).toBeVisible()
  await expect(second).toBeVisible()
  const boxes = await first.or(second).evaluateAll(markers => markers.map(marker => {
    const { x, y, width, height } = marker.getBoundingClientRect()
    return { x, y, width, height }
  }))
  expect(boxes).toHaveLength(2)
  const [box, otherBox] = boxes
  expect(otherBox).toEqual(box)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  const choices = explorer.getByRole('region', { name: 'Workplaces at nearby locations', exact: true })
  await expect(choices.getByRole('button')).toHaveCount(2)
  await expect(choices.getByRole('button').first()).toBeFocused()
  await expect(choices.getByRole('button', { name: /Mobilitätsdaten.*Betriebsstätte 2/ })).toBeVisible()
  await choices.getByRole('button', { name: /Bahnhofsplanung.*Betriebsstätte 1/ }).press('Enter')
  const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
  await expect(selected).toBeFocused()
  await expect(postingIn(selected.locator('..'), jobs[0].title).getByRole('link', { name: 'Betriebsstätte 1 (DEMO)', exact: true })).toBeVisible()
  await expect(explorer.getByText('2 locations shown. Dashed markers are approximate.', { exact: true })).toBeVisible()
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('R041 opening the Market map reveals it from the 900-wide results overview', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { explorer } = await openMarket({ page, context, baseURL }, { [READ]: route => route.fulfill({ json: batch }) })
  await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
  await explorer.getByRole('combobox', { name: 'Publication period', exact: true }).selectOption('all')
  await explorer.getByRole('button', { name: 'Map', exact: true }).press('Enter')
  const viewport = explorer.getByRole('group', { name: 'Map viewport', exact: true })
  await expect(viewport).toBeInViewport({ ratio: 0.75 })
  await expect(explorer.getByRole('region', { name: 'Map results', exact: true })).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('map-overview-revealed.png'), animations: 'disabled' })
})

test('R041 returning from a list posting restores that row with an older map selection present', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const jobs = Array.from({ length: 18 }, (_, index) => observedJob(`source-${index + 1}`, `Fahrgastinformation P${String(index + 1).padStart(2, '0')} (DEMO)`, 'current', {
    published_on: '2026-11-26', region: 'DE-BE', work_mode: 'onsite', workplace: berlinSite,
  }))
  const { explorer, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
    [READ]: route => route.fulfill({ json: { ...batch, jobs } }),
  })
  await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
  await explorer.getByRole('button', { name: 'Map', exact: true }).press('Enter')
  const markers = explorer.getByRole('group', { name: 'Map viewport', exact: true })
  await markers.getByRole('button', { name: '18 workplaces at the same location', exact: true }).press('Enter')
  await explorer.getByRole('region', { name: 'Workplaces at this location', exact: true }).getByRole('button', { name: /P18/ }).press('Enter')
  const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
  await expect(postingIn(selected.locator('..'), jobs[17].title)).toBeVisible()
  const first = postingIn(resultsIn(explorer), jobs[0].title)
  await first.getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
  await page.getByRole('button', { name: 'Back to Market', exact: true }).press('Enter')
  await expect(first.locator('..')).toBeFocused()
  await expect(first).toBeInViewport()
  await expect(postingIn(selected.locator('..'), jobs[17].title)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('return-to-import-origin.png'), animations: 'disabled' })
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R046-05 Market distinguishes same-label precise workplaces in list and map at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const title = 'Werkstudent für Infrastrukturplanung (DEMO)'
    const label = 'Projektbüro am Campus (DEMO)'
    const berlin = { label, precision: 'worksite', latitude: 52.5186, longitude: 13.4081,
      region: 'DE-BE', source_url: `${SOURCE}/evidence/berlin-campus` }
    const hamburg = { label, precision: 'worksite', latitude: 53.5511, longitude: 9.9937,
      region: 'DE-HH', source_url: `${SOURCE}/evidence/hamburg-campus` }
    const job = observedJob('same-workplaces', title, 'current', {
      workplace: null, workplaces: [berlin, hamburg], work_mode: 'hybrid', published_on: '2026-11-25',
    })
    const singularTitle = 'Praktikum für Bürologistik im Hochschulumfeld (DEMO)'
    const colocated = observedJob('separate-cologne', singularTitle, 'current', {
      workplace: { ...berlin, latitude: 50.94, longitude: 6.96, region: 'DE-NW', source_url: `${SOURCE}/evidence/cologne` },
      work_mode: 'onsite', published_on: '2026-11-24',
    })
    const other = observedJob('separate-stuttgart', singularTitle.normalize('NFD').replace(' im ', '  im '), 'current', {
      workplace: { ...hamburg, label: label.normalize('NFD'), latitude: 48.78, longitude: 9.18,
        region: 'DE-BW', source_url: `${SOURCE}/evidence/stuttgart` },
      work_mode: 'onsite', published_on: '2026-11-24',
    })
    const { main, explorer, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
      [READ]: route => route.fulfill({ json: { ...batch, jobs: [job, colocated, other] } }),
    })
    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    const row = resultsIn(explorer).getByRole('article', { name: title })
    await expect(explorer.getByRole('combobox', { name: 'Region', exact: true })).toHaveValue('')
    for (const [workplace, region] of [[berlin, 'Berlin'], [hamburg, 'Hamburg']]) {
      const location = row.getByRole('listitem').filter({ hasText: String(workplace.latitude) })
      await expect(location).toContainText(region)
      await expect(location.getByRole('link', { name: label })).toHaveAttribute('href', workplace.source_url)
      await expect(location.getByRole('button', { name: new RegExp(`Show .* ${region}.*${workplace.latitude}.* on map`) })).toBeVisible()
    }
    await expect(resultsIn(explorer).getByRole('button', { name: /Show .* Nordrhein-Westfalen.*50\.94.* on map/ })).toBeVisible()
    await expect(resultsIn(explorer).getByRole('button', { name: /Show .* Baden-Württemberg.*48\.78.* on map/ })).toBeVisible()
    await row.getByRole('button', { name: /Show .* Berlin.*52\.5186.* on map/ }).press('Enter')
    const map = explorer.getByRole('group', { name: 'Map viewport' })
    const berlinPin = map.getByRole('button', { name: /Projektbüro.*Berlin.*52\.5186/ })
    const hamburgPin = map.getByRole('button', { name: /Projektbüro.*Hamburg.*53\.5511/ })
    await expect(map.getByRole('button', { name: /Praktikum.*Nordrhein-Westfalen.*50\.94/ })).toBeVisible()
    await expect(map.getByRole('button', { name: /Praktikum.*Baden-Württemberg.*48\.78/ })).toBeVisible()
    await expect(berlinPin).toHaveAttribute('aria-pressed', 'true')
    await expect(hamburgPin).toHaveAttribute('aria-pressed', 'false')
    await hamburgPin.press('Enter')
    const selectedHeading = explorer.getByRole('heading', { name: 'Selected workplace' })
    await expect(selectedHeading).toBeFocused()
    const selected = selectedHeading.locator('..')
    await expect(selected).toContainText('53.5511')
    await expect(selected.getByRole('link', { name: label })).toHaveAttribute('href', hamburg.source_url)
    await expect(berlinPin).toHaveAttribute('aria-pressed', 'false')
    await expect(hamburgPin).toHaveAttribute('aria-pressed', 'true')
    await expect(explorer.getByRole('combobox', { name: 'Region', exact: true })).toHaveValue('')
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('same-place-labels.png'), animations: 'disabled' })
  })
}

for (const width of [1440, 900]) {
  test(`NS-01/13 reviews and links the exact Market posting without Analyze at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const job = { ...batch.jobs.find(item => item.source_posting_id === 'hamburg'),
      employer: 'Kommunale Werkstatt für Verkehrsplanung (DEMO)', source_posting_id: 'Hamburg · row/1',
      posted_workplace_address: 'Beispielstraße 26, Gebäude für Stadtverkehrsplanung, 20095 Hamburg (DEMO)',
      ...(width === 900 ? { source_record_url: `${SOURCE}/evidence/hamburg` }
        : { employer: null, published_on: null, work_mode: null, period: 'unknown' }) }
    const sibling = { ...job, source_posting_id: 'Hamburg · row/2', source_record_url: `${SOURCE}/evidence/sibling`,
      title: 'Werkstudentin für den barrierefreien Verkehrsplanungsdienst (DEMO)', employer: 'Institut für Verkehrsplanung (DEMO)',
      published_on: '2026-11-25', work_mode: 'onsite', period: 'current' }
    const { importKey, details } = postingFixture('a0000000-0000-4000-8000-000000000051', job.title, { kind: 'url', url: job.source_url })
    const cardKey = 'a0000000-0000-4000-8000-000000000052'
    const newImportKey = 'a0000000-0000-4000-8000-000000000053'
    const fact = value => ({ origin: 'source', value })
    const expectedSources = [job.source_record_url ?? batch.source.url, job.source_url]
    details.identity = { ...details.identity,
      company_name: job.employer ? fact(job.employer) : null, canonical_posting_url: fact(job.source_url),
      published_on: job.published_on ? fact(job.published_on) : null, source: { excerpts: [], source_urls: expectedSources },
    }
    details.work_conditions = { ...details.work_conditions,
      primary_address: fact(job.posted_workplace_address), work_modes: job.work_mode ? fact([job.work_mode]) : null,
      source: { excerpts: [], source_urls: job.work_mode ? expectedSources : [job.source_url] },
    }
    const siblingEvidence = { excerpts: [], source_urls: [sibling.source_record_url, sibling.source_url] }
    const withEvidence = { ...details, identity: { ...details.identity, source: siblingEvidence },
      work_conditions: { ...details.work_conditions, source: job.work_mode ? siblingEvidence : details.work_conditions.source } }
    const siblingDetails = { ...withEvidence,
      identity: { ...withEvidence.identity, position_title: fact(sibling.title), company_name: fact(sibling.employer), published_on: fact(sibling.published_on) },
      work_conditions: { ...withEvidence.work_conditions, source: siblingEvidence, work_modes: fact([sibling.work_mode]) },
    }
    const receipt = posting => ({ file_sha256: batch.file_sha256, posting_id: job.source_posting_id, source_url: job.source_url,
      draft: { status: 'complete', refinement_reason: null, refinement_suggestions: [], postings: [{ details: posting, parse_ambiguities: [] }] } })
    const response = receipt(details)
    const stale = 'These observed facts are no longer available'
    const unverified = 'Could not verify the observed facts'
    const unavailable = 'Could not read the observed facts'
    const crossedReceipts = [
      { json: receipt(siblingDetails), error: unverified, case: 'same URL with sibling facts and evidence' },
      { json: receipt(withEvidence), error: unverified, case: 'same URL and facts with sibling evidence' },
      { json: receipt({ ...details, work_conditions: { ...details.work_conditions, primary_address: fact('Beispielstraße 25 (DEMO)') } }),
        error: unverified, case: 'substituted street address' },
      { json: receipt({ ...details, work_conditions: { ...details.work_conditions, primary_address: null } }),
        error: unverified, case: 'omitted observed street address' },
      { json: receipt({ ...details, compensation: { ...details.compensation, entries: [{ origin: 'source',
        compensation_type: 'base_salary', minimum_amount: 30, maximum_amount: 30, currency: 'EUR', period: 'hour',
        pay_basis: 'gross', applicable_groups: [], payment_conditions: null }] } }), error: unverified, case: 'unobserved pay' },
      { json: receipt({ ...details, classification: { ...details.classification, eligibility: fact('Enrollment required (DEMO)') } }),
        error: unverified, case: 'unobserved eligibility' },
      { json: receipt({ ...details, identity: { ...details.identity, position_title: { origin: 'user_defined', value: job.title } } }),
        error: unverified, case: 'unexpected title origin' },
    ]
    const invalidReceipts = width === 900 ? [
      ...crossedReceipts,
      { status: 409, json: { detail: { code: 'market.card_draft_stale' } }, error: stale, case: 'stale batch' },
      { json: { ...response, source_url: `${SOURCE}/unrelated` }, error: unverified, case: 'wrong receipt URL' },
      { json: { ...response, posting_id: sibling.source_posting_id }, error: unverified, case: 'wrong receipt posting ID' },
      { json: { ...response, file_sha256: 'b'.repeat(64) }, error: unverified, case: 'wrong receipt file digest' },
      { status: 503, json: { detail: { code: 'market.storage_unavailable' } }, error: unavailable, case: 'storage unavailable' },
    ] : [
      ...crossedReceipts.slice(0, 4),
      { json: receipt({ ...details, identity: { ...details.identity, company_name: fact(sibling.employer) } }),
        error: unverified, case: 'substituted unobserved employer' },
    ]
    const params = new URLSearchParams({ file_sha256: batch.file_sha256, posting_id: job.source_posting_id })
    const draftPath = `${OBSERVATION}/card-draft?${params}`
    const draftRequest = `GET ${draftPath}`
    const imports = [], cards = []
    const saveErrors = width === 1440 ? [
      { status: 409, code: 'market.observed_posting_stale', message: 'These observed facts are no longer current.' },
      { status: 409, code: 'market.observed_posting_already_linked', message: 'This observed posting already has a saved Card.' },
      { status: 422, code: 'market.observed_posting_mismatch', message: 'Could not match this draft to the observed posting.' },
      { status: 404, code: 'Posting import not found', message: 'Confirm and save again to recreate it.' },
    ] : []
    let observedReads = 0
    let returnReadFailed = false
    let linkedPostingId = null
    let createdCard = null
    const { nav, marketNav, explorer, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
      [READ]: route => {
        if (width === 1440 && createdCard && !returnReadFailed) {
          returnReadFailed = true
          return route.fulfill({ status: 503, json: { detail: { code: 'market.storage_unavailable' } } })
        }
        return route.fulfill({ json: { ...batch, jobs: [
          linkedPostingId === job.source_posting_id ? { ...job, card_key: cardKey } : job, sibling,
        ] } })
      },
      [draftRequest]: route => {
        const invalid = invalidReceipts[observedReads++]
        return route.fulfill(invalid ? { status: invalid.status ?? 200, json: invalid.json } : { json: response })
      },
      'POST /posting/import': (route, request) => {
        const source = request.postDataJSON()
        imports.push(source)
        const key = imports.length === 1 ? importKey : newImportKey
        return route.fulfill({ status: 201, json: { import_key: key, schema_version: 1, submitted_at: batch.imported_at, source } })
      },
      [`POST ${LIST}`]: (route, request) => {
        const body = request.postDataJSON()
        cards.push(body)
        const rejected = saveErrors[cards.length - 1]
        if (rejected) return route.fulfill({ status: rejected.status, json: { detail: rejected.code }, headers: {
          'Tracer-Card-Creation-Id': body.creation_id, 'Access-Control-Expose-Headers': 'Tracer-Card-Creation-Id',
        } })
        createdCard = { card_key: cardKey, import_key: body.import_key, posting: body.posting, schema_version: 1,
          created_at: batch.imported_at, posting_alias: null, user_notes: null, tags: [], revision: 0 }
        if (body.observed_posting?.file_sha256 === batch.file_sha256) linkedPostingId = body.observed_posting.posting_id
        if (width === 900 && cards.length === 1) return route.abort('failed')
        return route.fulfill({ status: width === 900 ? 200 : 201, json: createdCard, headers: {
          'Tracer-Card-Creation-Id': body.creation_id, 'Tracer-Card-Creation-Key': cardKey,
          'Access-Control-Expose-Headers': 'Tracer-Card-Creation-Id, Tracer-Card-Creation-Key',
        } })
      },
      [`GET ${LIST}`]: route => route.fulfill({ json: createdCard ? [createdCard] : [] }),
      [`GET ${LIST}/${cardKey}`]: route => route.fulfill({ json: createdCard }),
    })

    await nav.getByRole('button', { name: 'Import posting', exact: true }).press('Enter')
    const originalDraft = 'Unveröffentlichter Entwurf für die Stellenprüfung (DEMO)'
    const text = page.getByRole('textbox', { name: 'Posting text', exact: true })
    await text.fill(originalDraft)
    await marketNav.press('Enter')
    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    const region = explorer.getByRole('combobox', { name: 'Region', exact: true })
    await region.selectOption('DE-HH')
    await explorer.getByRole('combobox', { name: 'Publication period', exact: true }).selectOption('all')
    const listJob = postingIn(resultsIn(explorer), job.title)
    const selected = explorer.getByRole('heading', { name: 'Selected workplace', exact: true })
    let origin = listJob
    if (width === 900) {
      await listJob.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
      origin = postingIn(selected.locator('..'), job.title)
    }
    const workplaceAddress = origin.getByRole('link', { name: `${job.posted_workplace_address} in the original posting`, exact: true })
    await expect(workplaceAddress).toHaveAttribute('href', job.source_url)
    const addressBox = await workplaceAddress.boundingBox()
    expect(addressBox?.height).toBeGreaterThanOrEqual(44)
    expect(addressBox?.width).toBeGreaterThanOrEqual(44)
    await origin.getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
    const handoff = page.getByRole('region', { name: 'Market posting link', exact: true })
    const review = handoff.getByRole('button', { name: 'Review observed facts', exact: true })
    await expect(handoff.getByRole('button', { name: 'Use Market link', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(review).toBeFocused()
    expect((await review.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    for (const [index, invalid] of invalidReceipts.entries()) {
      await review.press('Enter')
      await expect.poll(() => observedReads).toBe(index + 1)
      await expect(review).toBeEnabled()
      await expect(handoff.getByRole('alert'), invalid.case).toContainText(invalid.error)
      await expect(review).toBeFocused()
      await expect(text).toHaveValue(originalDraft)
      await expect(page.getByRole('heading', { name: 'Choose a posting', exact: true })).toHaveCount(0)
      expect(imports).toEqual([])
    }
    await review.press('Enter')
    await expect(page.getByRole('heading', { name: 'Choose a posting', exact: true })).toBeFocused()
    await expect(page.getByText('Review the facts from the Market observation. Unrecorded details remain unknown.')).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Posting link', exact: true })).toHaveValue(job.source_url)
    const proposal = postingIn(page, job.title)
    await expect(proposal.getByText(job.posted_workplace_address, { exact: true }).first()).toBeVisible()
    await expect(proposal.getByText(job.work_mode ?? 'Unknown work mode', { exact: true })).toBeVisible()
    if (job.published_on) await expect(proposal.locator('time')).toHaveAttribute('datetime', job.published_on)
    else await expect(proposal.getByText('Published date unknown', { exact: true })).toBeVisible()
    const sources = proposal.getByText('View observation sources', { exact: true })
    await sources.press('Enter')
    expect((await sources.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    expect((await proposal.getByText('Review proposal', { exact: true }).boundingBox())?.height).toBeGreaterThanOrEqual(44)
    for (const href of expectedSources) {
      const link = proposal.getByRole('link', { name: href, exact: true })
      await expect(link).toHaveAttribute('href', href)
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }
    await page.screenshot({ path: testInfo.outputPath('reviewed-market-facts.png'), animations: 'disabled' })
    const confirm = page.getByRole('button', { name: 'Confirm and save', exact: true })
    await expect(confirm).toBeDisabled()
    await proposal.getByRole('button', { name: 'Select', exact: true }).press('Enter')
    await expect(confirm).toBeEnabled()
    expect(imports).toEqual([])
    expect(cards).toEqual([])
    if (width === 1440) {
      await page.getByRole('button', { name: 'Back to Market', exact: true }).press('Enter')
      await postingIn(resultsIn(explorer), sibling.title).getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
      await handoff.getByRole('button', { name: 'Use Market link', exact: true }).press('Enter')
      await expect(page.getByRole('textbox', { name: 'Posting link', exact: true })).toHaveValue(sibling.source_url)
      await expect(page.getByRole('button', { name: 'Analyze', exact: true })).toBeEnabled()
      await expect(page.getByRole('heading', { name: 'Choose a posting', exact: true })).toHaveCount(0)
      await expect(confirm).toHaveCount(0)
      await page.getByRole('button', { name: 'Back to Market', exact: true }).press('Enter')
      await listJob.getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
      await review.press('Enter')
      await proposal.getByRole('button', { name: 'Select', exact: true }).press('Enter')
      expect(imports).toEqual([])
      expect(cards).toEqual([])
    }
    for (const rejected of saveErrors) {
      await confirm.press('Enter')
      await expect(page.getByRole('alert')).toContainText(rejected.message)
      await expect(proposal.getByText(job.posted_workplace_address, { exact: true }).first()).toBeVisible()
      await expect(confirm).toBeEnabled()
      await expect(page.getByRole('button', { name: 'Back to Market', exact: true })).toBeEnabled()
      expect(createdCard).toBeNull()
    }
    await confirm.press('Enter')
    if (width === 900) await page.getByRole('button', { name: 'Retry same request', exact: true }).press('Enter')
    const summary = page.getByRole('article').filter({ has: page.getByRole('heading', { name: job.title, exact: true, level: 2 }) })
    await expect(summary.getByRole('button', { name: 'View details', exact: true })).toBeVisible()
    expect(imports).toEqual(Array.from({ length: width === 1440 ? 2 : 1 }, () => ({ kind: 'url', url: job.source_url })))
    if (width === 900) expect(cards).toEqual([cards[0], cards[0]])
    else expect(new Set(cards.map(card => card.creation_id)).size).toBe(saveErrors.length + 1)
    for (const [index, card] of cards.entries()) {
      const expectedImport = width === 1440 && index === cards.length - 1 ? newImportKey : importKey
      expect(card).toEqual({ creation_id: expect.stringMatching(/^[0-9a-f-]{36}$/), import_key: expectedImport, posting: details,
        posting_alias: null, user_notes: null, tags: [], observed_posting: { file_sha256: batch.file_sha256, posting_id: job.source_posting_id } })
    }
    await page.getByRole('button', { name: 'Back to Market', exact: true }).press('Enter')
    await expect(region).toHaveValue('DE-HH')
    await expect(width === 900 ? selected : listJob.locator('..')).toBeFocused()
    const returnedPosting = width === 900 ? postingIn(selected.locator('..'), job.title) : listJob
    if (width === 1440) {
      await expect(explorer.getByRole('alert')).toContainText('The last loaded batch is still available.')
      await expect(returnedPosting.getByRole('button', { name: 'Open saved Card', exact: true })).toHaveCount(0)
      await expect(listJob.locator('..')).toBeFocused()
      await explorer.getByRole('button', { name: 'Retry observation read', exact: true }).press('Enter')
    }
    const savedAction = returnedPosting.getByRole('button', { name: 'Open saved Card', exact: true })
    await expect(savedAction).toBeVisible()
    const sameUrlSibling = postingIn(resultsIn(explorer), sibling.title)
    await expect(sameUrlSibling.getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', job.source_url)
    await expect(sameUrlSibling.getByRole('button', { name: 'Review source for a Card', exact: true })).toBeVisible()
    await expect(sameUrlSibling.getByRole('button', { name: 'Open saved Card', exact: true })).toHaveCount(0)
    await savedAction.press('Enter')
    const savedDialog = page.getByRole('dialog')
    await expect(savedDialog.getByRole('heading', { name: job.title, exact: true })).toBeVisible()
    expect(requests.filter(request => request === `GET ${LIST}/${cardKey}`)).toHaveLength(1)
    await page.keyboard.press('Escape')
    await expect(savedDialog).toHaveCount(0)
    await nav.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${job.title} at ${job.employer ?? 'Unknown company'}`, exact: true }).press('Enter')
    await expect(page.getByRole('dialog').getByRole('heading', { name: job.title, exact: true })).toBeVisible()
    expect(requests.filter(request => request === draftRequest)).toHaveLength(invalidReceipts.length + (width === 1440 ? 2 : 1))
    expect(unexpected).toEqual([])
    expect(diagnostics.filter(({ url, text }) => !(
      width === 900 && ((url === `${API}${draftPath}` && /409|503/.test(text)) || (url === `${API}${LIST}` && /net::ERR_FAILED/.test(text))) ||
      width === 1440 && ((url === `${API}${OBSERVATION}` && /503/.test(text)) || (url === `${API}${LIST}` && /404|409|422/.test(text)))
    ))).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`NS-13 compares an exact observed Card without recorded domains at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    const tablet = width === 900
    await page.setViewportSize({ width, height: 1000 })
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })

    const observed = batch.jobs.find(job => job.source_posting_id === 'berlin')
    const referenceCard = structuredClone(saved)
    referenceCard.posting.identity.canonical_posting_url = { value: observed.source_url, origin: 'source' }
    const other = { ...structuredClone(referenceCard), card_key: 'a0000000-0000-4000-8000-000000000061' }
    const referenceMatchRead = `GET /matching/card/${CARD_KEY}`
    const otherMatchRead = `GET /matching/card/${other.card_key}`
    const noReview = { current_inputs: null, match: null, stale: false, stale_reasons: [] }
    let listReads = 0
    let otherMatchReads = 0
    const { main, explorer, requests, unexpected, diagnostics } = await openMarket({ page, context, baseURL }, {
      [READ]: route => route.fulfill({ json: batch }),
      [CARD_READ]: route => route.fulfill({ json: referenceCard }),
      [`GET ${LIST}`]: route => {
        listReads += 1
        if (!tablet && listReads === 1) return route.fulfill({ status: 503, json: { detail: 'Synthetic card list failure' } })
        // Re-reading the list can still omit the Card that was just read directly.
        return route.fulfill({ json: [other] })
      },
      [referenceMatchRead]: route => route.fulfill({ json: noReview }),
      [otherMatchRead]: route => {
        otherMatchReads += 1
        if (tablet && otherMatchReads === 1) return route.fulfill({ status: 503, json: { detail: 'Synthetic match read failure' } })
        return route.fulfill({ json: noReview })
      },
    })

    await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
    const region = explorer.getByRole('combobox', { name: 'Region', exact: true })
    const role = explorer.getByRole('combobox', { name: 'Role', exact: true })
    await region.selectOption('DE-BE')
    await role.selectOption('Werkstudent')
    const listJob = postingIn(resultsIn(explorer), BERLIN)
    const map = explorer.getByRole('region', { name: 'Map results', exact: true })
    const selectedMarker = map.getByRole('button', { name: `${BERLIN} · Worksite`, exact: true })
    let origin = listJob
    if (tablet) {
      await listJob.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
      await expect(selectedMarker).toHaveAttribute('aria-pressed', 'true')
      origin = postingIn(map, BERLIN)
    }
    const opener = origin.getByRole('button', { name: 'Open saved Card', exact: true })
    await opener.evaluate(button => button.scrollIntoView({ block: 'center' }))
    await opener.focus()
    const originalOpenerTop = await opener.evaluate(element => element.getBoundingClientRect().top)
    await opener.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: SAVED_TITLE, exact: true })).toBeVisible()
    const handoff = dialog.getByRole('button', { name: 'Compare with a saved job', exact: true })
    await expect(handoff).toBeVisible()
    expect((await handoff.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    expect(requests.filter(path => path.startsWith('GET /matching/card/'))).toEqual([])
    await handoff.press('Enter')

    const related = main.getByRole('region', { name: 'Related saved jobs', exact: true })
    const relatedHeading = related.getByRole('heading', { name: 'Related saved jobs', exact: true })
    await expect(dialog).toHaveCount(0)
    await expect(relatedHeading).toBeFocused()
    if (!tablet) {
      await expect(related.getByRole('alert')).toHaveText('Could not load saved jobs.')
      await related.getByRole('button', { name: 'Retry loading saved jobs', exact: true }).press('Enter')
    }
    await expect(related.getByRole('combobox', { name: 'Reference saved job', exact: true })).toHaveValue(CARD_KEY)
    await expect(related.getByRole('status')).toContainText('This saved job has no work areas listed.')
    const otherChoice = related.getByRole('combobox', { name: 'Other saved job', exact: true })
    await expect(otherChoice.locator(`option[value="${CARD_KEY}"]`)).toHaveCount(0)
    const compare = related.getByRole('button', { name: 'Compare selected jobs', exact: true })
    await expect(compare).toBeDisabled()
    await otherChoice.selectOption(other.card_key)
    await expect(compare).toBeEnabled()
    await compare.press('Enter')

    const comparison = related.getByRole('region', { name: 'Saved match comparison', exact: true })
    await expect(comparison.getByRole('heading', { name: 'Saved match comparison', exact: true })).toBeFocused()
    const columns = comparison.getByRole('article')
    await expect(columns).toHaveCount(2)
    await expect(columns.first()).toBeInViewport()
    await expect(columns.nth(1).getByText('Selected job', { exact: true })).toBeVisible()
    await expect(columns.first()).toContainText('No saved match review for this job.')
    if (tablet) {
      const otherColumn = columns.nth(1)
      await expect(otherColumn.getByRole('alert')).toHaveText('Could not load this saved match.')
      await otherColumn.getByRole('button', { name: 'Retry saved match', exact: true }).press('Enter')
      await expect(otherColumn.getByRole('heading', { name: SAVED_TITLE, exact: true })).toBeFocused()
      await expect(columns.first()).toContainText('No saved match review for this job.')
    }
    await expect(columns.nth(1)).toContainText('No saved match review for this job.')
    await expect(comparison.locator('.market-comparison__basis')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('observed-saved-comparison.png'), animations: 'disabled' })
    await comparison.getByRole('button', { name: 'Close comparison', exact: true }).press('Enter')
    await expect(comparison).toHaveCount(0)
    await expect(compare).toBeFocused()

    await related.getByRole('button', { name: 'Back to observed posting', exact: true }).press('Enter')
    await expect(opener).toBeFocused()
    await expect(opener).toBeInViewport()
    await expect.poll(() => opener.evaluate((element, top) => Math.abs(element.getBoundingClientRect().top - top), originalOpenerTop)).toBeLessThanOrEqual(2)
    await expect(region).toHaveValue('DE-BE')
    await expect(role).toHaveValue('Werkstudent')
    await expect(explorer.getByRole('button', { name: tablet ? 'Map' : 'List', exact: true })).toHaveAttribute('aria-pressed', 'true')
    if (tablet) await expect(selectedMarker).toHaveAttribute('aria-pressed', 'true')
    await page.screenshot({ path: testInfo.outputPath('original-observed-posting-restored.png'), animations: 'disabled' })

    expect(requests.filter(path => path === `GET ${LIST}`)).toHaveLength(tablet ? 1 : 2)
    expect(requests.filter(path => path.startsWith(`GET ${LIST}/`))).toEqual([CARD_READ])
    expect(requests.filter(path => path === referenceMatchRead)).toHaveLength(1)
    expect(requests.filter(path => path === otherMatchRead)).toHaveLength(tablet ? 2 : 1)
    expect(requests.filter(path => path.startsWith('GET /matching/card/'))).toHaveLength(tablet ? 3 : 2)
    expect(unexpected).toEqual([])
    expect(diagnostics.filter(({ url, text }) => !(
      /503/.test(text) && url === `${API}${tablet ? otherMatchRead.slice(4) : LIST}`
    ))).toEqual([])
  })
}
