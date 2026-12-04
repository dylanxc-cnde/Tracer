import { expect, test } from '@playwright/test'
import { answerAppSettings, openStartPage } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const API = 'http://127.0.0.1:8000'
const LIST = '/posting/card'
const REFERENCE = 'Werkstudentin für barrierefreie Stadt- und Regionalverkehrsplanung im Rheinland (DEMO)'
const NEAR = 'Praktikum für Auswertung von Fahrgastdaten und kommunale Verkehrsentwicklung (DEMO)'
const OLDER = 'Werkstudent für statistische Berichte im Umweltverbund (DEMO)'
const NO_MATCH = 'Werkstudentin für Unternehmenskommunikation und Veranstaltungsplanung (DEMO)'
const NO_DOMAINS = 'Praktikum mit noch unbekanntem Aufgabenbereich (DEMO)'

function savedCard(id, title, domains, options = {}) {
  const key = suffix => `a0000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`
  const importKey = key(id + 20)
  const posting = postingFixture(importKey, title, { kind: 'text', source_url: null, text: title }).details
  posting.identity.company_name = { value: 'Verkehrsforschungsgesellschaft für nachhaltige Mobilität (DEMO)', origin: 'source' }
  posting.role_content.domains = domains.map(value => ({ value, origin: 'source' }))
  posting.classification.role_families = { value: ['working_student'], origin: 'source' }
  return {
    card_key: key(id), import_key: importKey, created_at: `2026-11-${String(27 - id).padStart(2, '0')}T12:00:00Z`,
    schema_version: 1, posting, posting_alias: null, user_notes: null, tags: [], ...options,
  }
}

const cards = {
  reference: savedCard(1, REFERENCE, ['  Datenanalyse ', 'Öffentliche  Mobilität', 'DATENANALYSE']),
  near: savedCard(2, NEAR, ['datenanalyse', 'O\u0308ffentliche Mobilität']),
  unrelated: savedCard(3, NO_MATCH, ['Marketing']),
  older: savedCard(4, OLDER, ['DATENANALYSE'], { posting_alias: 'Mein älterer Vergleich (DEMO)' }),
  unknown: savedCard(5, NO_DOMAINS, []),
}

async function openMarket({ page, context, baseURL }, handlers = {}) {
  const calls = []
  const unexpected = []
  const routes = {
    [LIST]: route => route.fulfill({ json: Object.values(cards) }),
    ...handlers,
  }
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const requestKey = request.method() === 'GET' ? url.pathname : `${request.method()} ${url.pathname}`
    if (url.origin === API && Object.hasOwn(routes, requestKey)) {
      calls.push(requestKey)
      await routes[requestKey](route)
      return
    }
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
      await route.continue()
      return
    }
    unexpected.push(`${request.method()} ${request.url()}`)
    await route.abort('blockedbyclient')
  })
  await context.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') socket.connectToServer()
    else {
      unexpected.push(`WebSocket ${socket.url()}`)
      socket.close()
    }
  })
  await answerAppSettings(context)
  await openStartPage(page, 'Import posting')
  expect(calls).toEqual([])
  const market = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Market', exact: true })
  await market.press('Enter')
  await expect(market).toHaveAttribute('aria-current', 'page')
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { name: 'Market', exact: true })).toBeVisible()
  return { main, reference: main.getByRole('combobox', { name: 'Reference saved job', exact: true }), calls, unexpected }
}

const nearPath = `${LIST}/${cards.near.card_key}`
const olderPath = `${LIST}/${cards.older.card_key}`

for (const width of [1440, 900]) {
  test(`Market compares recorded role domains and opens fresh saved details at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const freshTitle = `${NEAR} – aktualisiert`
    const fresh = savedCard(2, freshTitle, ['Datenanalyse'])
    const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
      [nearPath]: route => route.fulfill({ json: fresh }),
    })
    const results = main.getByRole('list', { name: 'Related saved jobs', exact: true })
    await expect(reference).toBeVisible()
    await expect(main.getByText('Choose a reference saved job to see related saved jobs.', { exact: true })).toBeVisible()
    await expect(results).toHaveCount(0)
    await reference.selectOption(cards.reference.card_key)
    await expect(main.getByText(REFERENCE, { exact: true })).toBeVisible()
    const rows = results.getByRole('listitem')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText(NEAR)
    await expect(rows.nth(0)).toContainText('Öffentliche Mobilität')
    expect((await rows.nth(0).innerText()).match(/Datenanalyse/gi)).toHaveLength(1)
    await expect(rows.nth(1)).toContainText('Mein älterer Vergleich (DEMO)')
    await expect(results).not.toContainText(REFERENCE)
    await expect(results).not.toContainText(NO_MATCH)
    await expect(results).not.toContainText(NO_DOMAINS)
    expect(calls).toEqual([LIST])
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('related-saved-jobs.png') })

    const open = rows.nth(0).getByRole('button', { name: `View saved job: ${NEAR}`, exact: true })
    await open.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: freshTitle, exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(results.getByRole('button', { name: `View saved job: ${freshTitle}`, exact: true })).toBeFocused()
    expect(calls).toEqual([LIST, nearPath])
    expect(unexpected).toEqual([])
  })
}

test('Market retries library loading and distinguishes missing domains, no overlaps and a deleted result', async ({ page, context, baseURL }) => {
  let loads = 0
  const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
    [LIST]: route => ++loads === 1
      ? route.fulfill({ status: 503, json: { detail: 'Synthetic storage failure' } })
      : route.fulfill({ json: Object.values(cards) }),
    [nearPath]: route => route.fulfill({ status: 404, json: { detail: 'Posting card not found' } }),
  })
  await expect(main.getByRole('alert')).toBeVisible()
  await main.getByRole('button', { name: 'Retry loading saved jobs', exact: true }).press('Enter')
  await expect(reference).toBeVisible()
  await reference.selectOption(cards.unknown.card_key)
  await expect(main.getByText('This saved job has no work areas listed.', { exact: true })).toBeVisible()
  await reference.selectOption(cards.unrelated.card_key)
  await expect(main.getByText(/no other saved jobs share/i)).toBeVisible()
  await reference.selectOption(cards.reference.card_key)
  await main.getByRole('button', { name: `View saved job: ${NEAR}`, exact: true }).press('Enter')
  await expect(main.getByRole('alert')).toContainText('This saved job is no longer available.')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(calls).toEqual([LIST, LIST, nearPath])
  expect(unexpected).toEqual([])
})

test('Market has an empty state when the workspace has no saved jobs', async ({ page, context, baseURL }) => {
  const { main, calls, unexpected } = await openMarket({ page, context, baseURL }, {
    [LIST]: route => route.fulfill({ json: [] }),
  })
  await expect(main.getByText('No saved jobs yet.', { exact: true })).toBeVisible()
  await expect(main.getByRole('list', { name: 'Related saved jobs', exact: true })).toHaveCount(0)
  expect(calls).toEqual([LIST])
  expect(unexpected).toEqual([])
})

test('Market drops a pending job read when another related job is opened', async ({ page, context, baseURL }) => {
  const held = Promise.withResolvers()
  let firstStarted = false
  const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
    [nearPath]: async route => {
      firstStarted = true
      await held.promise
      await route.fulfill({ json: cards.near })
    },
    [olderPath]: route => route.fulfill({ json: cards.older }),
  })
  await reference.selectOption(cards.reference.card_key)
  try {
    await main.getByRole('button', { name: `View saved job: ${NEAR}`, exact: true }).press('Enter')
    await expect.poll(() => firstStarted).toBe(true)
    await main.getByRole('button', { name: 'View saved job: Mein älterer Vergleich (DEMO)', exact: true }).press('Enter')
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Mein älterer Vergleich (DEMO)', exact: true })).toBeVisible()
  } finally {
    held.resolve()
  }
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(page.getByRole('dialog').getByRole('heading', { name: NEAR, exact: true })).toHaveCount(0)
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Mein älterer Vergleich (DEMO)', exact: true })).toBeVisible()
  expect(calls).toEqual([LIST, nearPath, olderPath])
  expect(unexpected).toEqual([])
})

const MATCHING_TITLE = 'Werkstudentin für barrierefreie Fahrgastinformation und regionale Nahverkehrsentwicklung (DEMO)'
const BERLIN_ADDRESS = 'Karl-Liebknecht-Straße 17, 10178 Berlin'
const DRESDEN_ADDRESS = 'Wilsdruffer Straße 24, 01067 Dresden'
const CORRECTED_DRESDEN_ADDRESS = 'Lingnerallee 3, 01069 Dresden'

function savedLocationCard(id, address) {
  const result = savedCard(id, MATCHING_TITLE, ['Datenanalyse'])
  result.posting.work_conditions.primary_address = { origin: 'source', value: address }
  return result
}

for (const width of [1440, 900]) {
  test(`Market distinguishes same-name Related jobs by address at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const berlin = savedLocationCard(6, BERLIN_ADDRESS)
    const dresden = savedLocationCard(7, DRESDEN_ADDRESS)
    const corrected = savedLocationCard(7, CORRECTED_DRESDEN_ADDRESS)
    const dresdenPath = `${LIST}/${dresden.card_key}`
    const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
      [LIST]: route => route.fulfill({ json: [cards.reference, berlin, dresden] }),
      [dresdenPath]: route => route.fulfill({ json: corrected }),
    })
    const berlinOption = reference.locator(`option[value="${berlin.card_key}"]`)
    const dresdenOption = reference.locator(`option[value="${dresden.card_key}"]`)
    const related = main.getByRole('list', { name: 'Related saved jobs', exact: true })
    await reference.press('Home')
    await page.keyboard.press('ArrowDown')
    await expect(reference).toHaveValue(cards.reference.card_key)
    await expect(related.getByRole('listitem')).toHaveCount(2)
    await page.screenshot({ path: testInfo.outputPath('same-company-related-results.png'), animations: 'disabled' })
    const company = berlin.posting.identity.company_name.value
    await expect(berlinOption).toHaveText(`${MATCHING_TITLE} · ${BERLIN_ADDRESS} · ${company}`)
    await expect(dresdenOption).toHaveText(`${MATCHING_TITLE} · ${DRESDEN_ADDRESS} · ${company}`)

    await page.keyboard.press('ArrowDown')
    await expect(reference).toHaveValue(berlin.card_key)
    const selected = main.locator('.market-page__reference-title')
    await expect(selected).toHaveText(`${MATCHING_TITLE} · ${BERLIN_ADDRESS}`)
    await expect(selected).toBeVisible()
    await expect(reference).toBeFocused()
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('selected-same-company-reference.png'), animations: 'disabled' })

    await page.keyboard.press('ArrowUp')
    await expect(reference).toHaveValue(cards.reference.card_key)
    const openBerlin = related.getByRole('button', { name: `View saved job: ${MATCHING_TITLE} · ${BERLIN_ADDRESS}`, exact: true })
    const openDresden = related.getByRole('button', { name: `View saved job: ${MATCHING_TITLE} · ${DRESDEN_ADDRESS}`, exact: true })
    await expect(related.getByText(BERLIN_ADDRESS, { exact: true })).toBeVisible()
    await expect(related.getByText(DRESDEN_ADDRESS, { exact: true })).toBeVisible()
    await openBerlin.press('Tab')
    await expect(related.getByRole('listitem').filter({ hasText: BERLIN_ADDRESS })
      .getByRole('button', { name: 'Compare saved matches', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(openDresden).toBeFocused()
    expect(calls).toEqual([LIST])

    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: MATCHING_TITLE, exact: true })).toBeVisible()
    await expect(dialog.getByText(CORRECTED_DRESDEN_ADDRESS, { exact: true }).first()).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(related.getByRole('button', { name: `View saved job: ${MATCHING_TITLE} · ${CORRECTED_DRESDEN_ADDRESS}`, exact: true })).toBeFocused()
    await expect(dresdenOption).toHaveText(`${MATCHING_TITLE} · ${CORRECTED_DRESDEN_ADDRESS} · ${company}`)
    await expect(openBerlin).toBeEnabled()
    expect(calls).toEqual([LIST, dresdenPath])
    expect(unexpected).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('related-current-address-focus.png'), animations: 'disabled' })
  })
}

test('Market identifies same-address Related jobs by saved job ID and preserves missing details', async ({ page, context, baseURL }) => {
  const first = savedLocationCard(6, BERLIN_ADDRESS)
  const second = savedLocationCard(7, BERLIN_ADDRESS)
  const unidentified = savedCard(8, MATCHING_TITLE, ['Datenanalyse'])
  first.posting.identity.external_job_id = { origin: 'source', value: 'BE-DEMO-130' }
  second.posting.identity.external_job_id = { origin: 'source', value: 'BE-DEMO-131' }

  const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
    [LIST]: route => route.fulfill({ json: [cards.reference, first, second, unidentified] }),
  })
  await reference.selectOption(cards.reference.card_key)
  const related = main.getByRole('list', { name: 'Related saved jobs', exact: true })
  await expect(related.getByRole('listitem')).toHaveCount(3)
  const company = first.posting.identity.company_name.value
  for (const [saved, detail] of [
    [first, `${BERLIN_ADDRESS} · Job ID: BE-DEMO-130`],
    [second, `${BERLIN_ADDRESS} · Job ID: BE-DEMO-131`],
    [unidentified, 'No distinguishing details'],
  ]) {
    await expect(reference.locator(`option[value="${saved.card_key}"]`)).toHaveText(`${MATCHING_TITLE} · ${detail} · ${company}`)
    await expect(related.getByText(detail, { exact: true })).toBeVisible()
    await expect(related.getByRole('button', { name: `View saved job: ${MATCHING_TITLE} · ${detail}`, exact: true })).toBeEnabled()
  }
  expect(calls).toEqual([LIST])
  expect(unexpected).toEqual([])
})

const matchPath = card => `/matching/card/${card.card_key}`
const SAME_INPUTS = 'Both reviews use the same profile and preferences.'
const DIFFERENT_INPUTS = 'Update the saved reviews to compare them on the same basis.'
const MATCH_EVIDENCE = 'Auswertung barrierefreier Nahverkehrsdaten für eine interdisziplinäre kommunale Fahrgaststudie (DEMO)'
const MATCH_QUOTE = 'Erfahrung in der Aufbereitung und statistischen Auswertung regionaler Verkehrsdaten erforderlich (DEMO)'

function savedMatch(card, { profile = 2, version = 2, reason } = {}) {
  const inputs = { fingerprint: `inputs-${card.card_key}-${profile}`, posting_revision: `posting-${card.card_key}`,
    profile_revision: profile, goal_revision: 1, rule_revision: 'rules-1' }
  const source = structuredClone(card.posting)
  source.requirements.source.excerpts = [MATCH_QUOTE]
  const group = { group_id: 'transport-analysis', dimension: 'capability', importance: 'required' }
  return { stale: false, stale_reasons: [], current_inputs: inputs, match: {
    match_id: `b${card.card_key.slice(1)}`, card_key: card.card_key, version, revision: 3,
    created_at: card.created_at, updated_at: card.created_at, mode: 'local_review', inputs, posting_snapshot: source,
    goal_snapshot: { goal_id: 'a0000000-0000-4000-8000-000000000071', revision: 1, confirmed_at: card.created_at,
      objective: 'Kommunale Verkehrsdatenanalyse (DEMO)', constraints: [] },
    profile_snapshot: { profile_id: 'a0000000-0000-4000-8000-000000000070', revision: profile, confirmed_at: card.created_at,
      evidence: [{ evidence_id: 'demo-transit', kind: 'skill', label: 'Verkehrsdatenanalyse', description: MATCH_EVIDENCE }] },
    groups: [{ ...group, label: 'kommunale Datenanalyse', item_rule: 'all_of', targets: [
      { target_id: 'transit', label: 'Datenanalyse im Nahverkehr', is_example: false, posting_available: true, constraint_id: null, category: 'skill' },
    ] }],
    judgments: [{ judgment_id: 'demo-judgment', target_id: 'transit', status: 'met', reason, confirmed_at: card.created_at,
      evidence: [{ kind: 'profile', entry_id: 'demo-transit' }], confirmed_importance: null }],
    summary: { groups: [{ ...group, status: 'met' }], qualification_warnings: [], capability_gaps: [], preference_conflicts: [],
      evidence_coverage: { total: 1, linked: 1, unknown: 0, explicitly_not_applicable: 0 } },
  } }
}

const comparisonIn = main => main.getByRole('region', { name: 'Saved match comparison', exact: true })
const compareRow = (main, title) => main.getByRole('list', { name: 'Related saved jobs', exact: true })
  .getByRole('listitem').filter({ hasText: title }).getByRole('button', { name: 'Compare saved matches', exact: true })
const matchColumn = (page, panel, title) => panel.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) })

for (const width of [1440, 900]) {
  test(`Market preserves the confirmed comparison decision across tabs and original evaluations at ${width}×1000`, async ({ page: originalPage, context, baseURL }, testInfo) => {
    let page = originalPage
    await page.setViewportSize({ width, height: 1000 })
    const delayed = width === 900
    const workspace = 'c'.repeat(64)
    const receipt = 'Tracer-Card-Edit-Workspace-File'
    const expected = 'tracer-expected-card-edit-workspace-file'
    const decisionsPath = '/market/decisions'
    const originalSource = 'https://observations.example.test/jobs/original'
    const batchFile = 'e'.repeat(64)
    const postingId = 'synthetic-berlin-reference'
    const publisher = 'Synthetic Berlin source'
    const publisherUrl = 'https://observations.example.test/archive'
    const reason = delayed ? 'Wait for the original employer to confirm the worksite.' : 'Ask the original employer about the work schedule.'
    const date = delayed ? '2026-12-10' : '2026-12-05'
    const prior = savedMatch(cards.reference, { reason: 'Original reference judgment' })
    const compared = savedMatch(cards.near, { reason: 'Original compared judgment' })
    let goal = prior.match.goal_snapshot
    let activeWorkspace = workspace
    let revised = false
    let persisted
    let commitDelayed
    const attempts = []
    const rejectedAttempts = []
    const detailReads = []
    const verified = (route, json, status = 200, scope = workspace) => route.fulfill({
      status, json, headers: { [receipt]: scope, 'Access-Control-Expose-Headers': receipt },
    })
    const scoped = (route, json, status = 200) => {
      expect(route.request().headers()[expected]).toBe(workspace)
      return verified(route, json, status)
    }
    const stale = ({ match, current_inputs }) => ({
      match, current_inputs: { ...current_inputs, goal_revision: goal.revision }, stale: true, stale_reasons: ['goal'],
    })
    const savedReview = (route, view) => {
      expect(route.request().headers()[expected]).toBe(activeWorkspace)
      const current = revised ? { ...view, match: { ...view.match, revision: 4 } } : view
      return verified(route, goal.revision === 1 ? current : stale(current), 200, activeWorkspace)
    }
    const listReads = []
    const { main: initialMain, reference, unexpected } = await openMarket({ page, context, baseURL }, {
      [LIST]: route => verified(route, [cards.reference, cards.near], 200, activeWorkspace),
      [`${LIST}/${cards.reference.card_key}`]: route => scoped(route, cards.reference),
      '/market/observation': route => verified(route, {
        schema_version: 1, file_sha256: batchFile, imported_at: '2026-11-29T10:00:00Z', observed_on: '2026-11-29',
        source: { name: publisher, url: publisherUrl, reuse_basis: 'user-provided', license_url: null, attribution: null },
        cohort: { label: 'Synthetic Berlin study', method_version: '2026-11', country_code: 'DE' },
        previous: { start_on: '2026-11-15', end_before: '2026-11-22', complete: true },
        current: { start_on: '2026-11-22', end_before: '2026-11-29', complete: true },
        comparable: true,
        jobs: [{ source_posting_id: postingId, title: REFERENCE, employer: 'Original employer',
          industry: null, role: 'Werkstudent', source_url: originalSource, region: 'DE-BE', work_mode: 'onsite',
          published_on: '2026-11-24', period: 'current', card_key: cards.reference.card_key,
          workplace: { latitude: 52.5186, longitude: 13.4081, label: 'Synthetic Berlin workplace', precision: 'worksite',
            source_url: originalSource },
        }],
      }),
      [matchPath(cards.reference)]: route => savedReview(route, prior),
      [matchPath(cards.near)]: route => savedReview(route, compared),
      [`${matchPath(cards.reference)}/history`]: route => scoped(route, [stale(prior)]),
      [`${matchPath(cards.near)}/history`]: route => scoped(route, [stale(compared)]),
      '/profile': route => route.fulfill({ json: prior.match.profile_snapshot }),
      '/goal': route => route.fulfill({ json: goal }),
      'PUT /goal': route => {
        const body = route.request().postDataJSON()
        expect(body.expected_revision).toBe(1)
        goal = { ...goal, objective: body.objective, revision: 2 }
        return route.fulfill({ json: goal })
      },
      [`POST ${decisionsPath}`]: async route => {
        expect(route.request().headers()[expected]).toBe(workspace)
        const body = route.request().postDataJSON()
        if (activeWorkspace !== workspace) {
          rejectedAttempts.push(body)
          return route.fulfill({ status: 409, json: { detail: { code: 'market.decision_workspace_changed' } } })
        }
        attempts.push(body)
        const { observation, ...facts } = body
        const result = {
          ...facts, captured_at: '2026-12-02T10:30:00Z',
          reference: { ...body.reference, version: 2, title: REFERENCE, company: null },
          related: { ...body.related, version: 2, title: NEAR, company: null },
          basis: { profile_revision: 2, goal_revision: 1, rule_revision: 'rules-1' },
          source: { kind: observation ? 'observation' : 'card', source_urls: [originalSource], published_on: '2026-11-24',
            observed_on: observation ? '2026-11-29' : null, publisher: observation ? publisher : null,
            publisher_url: observation ? publisherUrl : null, file_sha256: observation?.file_sha256 ?? null,
            posting_id: observation?.posting_id ?? null },
          task: { task_id: body.decision_id, title: 'Confirm the original worksite', due_on: body.revisit_on,
            created_at: '2026-12-02T10:30:00Z', completed_at: null },
        }
        await context.route(`${API}/search/records/task/${body.decision_id}`, taskRoute => {
          expect(taskRoute.request().headers()[expected]).toBe(workspace)
          if (activeWorkspace !== workspace) {
            return taskRoute.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
          }
          return verified(taskRoute, {
            type: 'task', id: body.decision_id, title: persisted.task.title,
            source: 'Home', fields: [{ label: 'Due date', value: date }, { label: 'Status', value: 'Pending' }],
            card_missing: false, card_key: null,
          })
        })
        await context.route(`${API}${decisionsPath}/${body.decision_id}`, readExact)
        if (delayed) commitDelayed = () => { persisted = result }
        else persisted = result
        return route.abort('failed')
      },
      [decisionsPath]: route => {
        listReads.push(route.request().headers()[expected])
        return scoped(route, { items: persisted ? [persisted] : [] })
      },
    })
    function readExact(route) {
      const id = new URL(route.request().url()).pathname.split('/').at(-1)
      detailReads.push(id)
      return persisted ? scoped(route, persisted) : scoped(route, { detail: { code: 'market.decision_not_found' } }, 404)
    }

    let main = initialMain
    if (delayed) {
      const explorer = main.locator('.market-evidence')
      await expect(reference).toBeVisible()
      await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
      await explorer.getByRole('combobox', { name: 'Region', exact: true }).selectOption('DE-BE')
      const list = explorer.getByRole('list', { name: 'Observed job results', exact: true })
      await list.getByRole('button', { name: 'Show on map', exact: true }).press('Enter')
      const map = explorer.getByRole('region', { name: 'Map results', exact: true })
      await map.getByRole('button', { name: 'Open saved Card', exact: true }).press('Enter')
      await page.getByRole('dialog').getByRole('button', { name: 'Compare with a saved job', exact: true }).press('Enter')
      await main.getByRole('combobox', { name: 'Other saved job', exact: true }).selectOption(cards.near.card_key)
      await main.getByRole('button', { name: 'Compare selected jobs', exact: true }).press('Enter')
    } else {
      await reference.selectOption(cards.reference.card_key)
      await compareRow(main, NEAR).press('Enter')
    }
    let comparison = comparisonIn(main)
    await expect(comparison.getByText(SAME_INPUTS)).toBeVisible()
    await comparison.getByText('Save a comparison decision', { exact: true }).press('Enter')
    let form = comparison.getByRole('form', { name: 'Comparison decision', exact: true })
    await form.getByRole('radio', { name: delayed ? /Reference job/ : /Compared job/ }).check()
    if (delayed) await expect(form.locator('time[datetime="2026-11-29"]')).toBeVisible()
    await form.getByRole('combobox', { name: 'Decision', exact: true }).selectOption(delayed ? 'later' : 'follow_up')
    await form.getByLabel('Reason', { exact: true }).fill(reason)
    await form.getByLabel('Revisit date', { exact: true }).fill(date)
    let submit = form.getByRole('button', { name: 'Confirm decision and create task', exact: true })
    activeWorkspace = 'd'.repeat(64)
    if (delayed) {
      const languageControl = page.locator('.app-shell__language')
      await languageControl.selectOption('fr')
      const frenchForm = main.getByRole('form', { name: 'Décision après comparaison', exact: true })
      const frenchReason = frenchForm.getByLabel('Motif', { exact: true })
      await expect(frenchReason).toHaveValue(reason)
      const frenchDate = frenchForm.getByLabel('Date de suivi', { exact: true })
      await expect(frenchDate).toHaveValue(date)
      await expect(frenchDate).toHaveAccessibleDescription('10 déc. 2026')
      await expect(frenchForm.getByRole('radio', { name: /Offre de référence/ })).toBeChecked()
      await expect(frenchForm.getByRole('combobox', { name: 'Décision', exact: true })).toHaveValue('later')
      const frenchSubmit = frenchForm.getByRole('button', { name: 'Confirmer la décision et créer la tâche' })
      await frenchReason.fill('   ')
      await frenchSubmit.press('Enter')
      await expect(frenchForm.getByRole('alert')).toHaveText('Saisissez un motif avant de confirmer.')
      await expect(frenchReason).toBeFocused()
      expect(rejectedAttempts).toHaveLength(0)
      expect(attempts).toHaveLength(0)
      await frenchReason.fill(reason)
      await frenchSubmit.press('Enter')
      await expect(frenchForm.getByRole('alert')).toHaveText('Ouvrez le fichier de données d’origine pour enregistrer la décision.')
      await expect(frenchReason).toHaveValue(reason)
      await languageControl.selectOption('en')
    } else await submit.click()
    await expect(form.getByRole('alert')).toHaveText('Open the original data file to save this decision.')
    await expect(form.getByLabel('Reason', { exact: true })).toHaveValue(reason)
    expect(attempts).toHaveLength(0)
    activeWorkspace = workspace
    await submit.click()
    await expect(form.getByRole('alert')).toContainText('Save outcome unknown.')
    await expect(submit).toBeDisabled()
    const nav = () => page.getByRole('navigation', { name: 'Main navigation' })
    const enterMarket = () => nav().getByRole('button', { name: 'Market', exact: true }).press('Enter')
    const checkRestored = async (reverse = false) => {
      await expect(submit).toBeDisabled()
      await expect(form.getByLabel('Reason', { exact: true })).toHaveValue(reason)
      await expect(form.getByLabel('Revisit date', { exact: true })).toHaveValue(date)
      await expect(form.getByRole('combobox', { name: 'Decision', exact: true })).toHaveValue(delayed ? 'later' : 'follow_up')
      await expect(form.getByRole('radio', { name: delayed && !reverse ? /Reference job/ : /Compared job/ })).toBeChecked()
      if (delayed) await expect(form.locator('time[datetime="2026-11-29"]')).toBeVisible()
      await expect(form.getByRole('button', { name: 'Check saved decision', exact: true })).toBeVisible()
    }
    revised = true
    if (delayed) {
      await nav().getByRole('button', { name: 'Settings', exact: true }).press('Enter')
      await enterMarket()
      await reference.selectOption(cards.near.card_key)
      await compareRow(main, REFERENCE).press('Enter')
      await checkRestored(true)
      activeWorkspace = 'd'.repeat(64)
      await page.reload()
      await enterMarket()
      await reference.selectOption(cards.reference.card_key)
      await compareRow(main, NEAR).press('Enter')
      await expect(comparison.getByText(SAME_INPUTS)).toBeVisible()
      await comparison.getByText('Save a comparison decision', { exact: true }).press('Enter')
      await expect(form.getByLabel('Reason', { exact: true })).toHaveValue('')
      await expect(form.getByLabel('Revisit date', { exact: true })).toHaveValue('')
      await expect(form.getByRole('button', { name: 'Check saved decision', exact: true })).toHaveCount(0)
      await expect(form.locator('time[datetime="2026-11-29"]')).toHaveCount(0)
      activeWorkspace = workspace
      await page.reload()
      await enterMarket()
      await reference.selectOption(cards.reference.card_key)
      await compareRow(main, NEAR).press('Enter')
    } else {
      await comparison.getByRole('button', { name: 'Close comparison', exact: true }).press('Enter')
      await expect(comparison).toHaveCount(0)
      await compareRow(main, NEAR).press('Enter')
    }
    await checkRestored()
    await page.close()
    page = await context.newPage()
    await page.setViewportSize({ width, height: 1000 })
    await page.goto('/')
    await enterMarket()
    main = page.getByRole('main')
    await main.getByRole('combobox', { name: 'Reference saved job', exact: true }).selectOption(cards.reference.card_key)
    await compareRow(main, NEAR).press('Enter')
    comparison = comparisonIn(main)
    form = comparison.getByRole('form', { name: 'Comparison decision', exact: true })
    submit = form.getByRole('button', { name: 'Confirm decision and create task', exact: true })
    await checkRestored()
    await expect(comparison.getByText(/Review 2, saved revision 4/)).toHaveCount(2)
    await page.screenshot({ path: testInfo.outputPath('market-decision-reopened-confirmation.png'), animations: 'disabled' })
    await form.getByRole('button', { name: 'Check saved decision', exact: true }).press('Enter')
    if (delayed) {
      await expect(form.getByRole('alert')).toContainText('You can retry the same save.')
      activeWorkspace = 'd'.repeat(64)
      await form.getByRole('button', { name: 'Retry same save', exact: true }).press('Enter')
      await expect(form.getByRole('alert')).toHaveText('Open the original data file to save this decision.')
      await expect(submit).toBeDisabled()
      expect(rejectedAttempts).toHaveLength(2)
      expect(rejectedAttempts[1]).toEqual(attempts[0])
      commitDelayed()
      activeWorkspace = workspace
      await form.getByRole('button', { name: 'Check saved decision', exact: true }).press('Enter')
    }
    await expect(comparison.getByText('Decision and one Home task saved.')).toBeVisible()
    expect(attempts).toHaveLength(1)
    expect(detailReads).toEqual(Array(delayed ? 2 : 1).fill(persisted.decision_id))
    expect(attempts[0]).toEqual({
      decision_id: persisted.decision_id,
      reference: { card_key: cards.reference.card_key, match_id: prior.match.match_id, revision: prior.match.revision },
      related: { card_key: cards.near.card_key, match_id: compared.match.match_id, revision: compared.match.revision },
      chosen_side: delayed ? 'reference' : 'related', action: delayed ? 'later' : 'follow_up', reason, revisit_on: date,
      ...(delayed && { observation: { file_sha256: batchFile, posting_id: postingId } }),
    })
    await comparison.getByRole('button', { name: 'Make another decision', exact: true }).press('Enter')
    await expect(submit).toBeEnabled()
    await expect(form.getByLabel('Reason', { exact: true })).toHaveValue('')
    await expect(form.getByLabel('Revisit date', { exact: true })).toHaveValue('')

    await nav().getByRole('button', { name: 'Settings', exact: true }).click()
    const settingsGoal = page.getByRole('region', { name: 'Job preferences', exact: true })
    await settingsGoal.getByRole('button', { name: 'Edit', exact: true }).click()
    await settingsGoal.getByRole('textbox', { name: 'Objective (optional)', exact: true }).fill('A new Goal after the decision')
    await settingsGoal.getByRole('checkbox', { name: /I confirm these goals and preferences/ }).check()
    await settingsGoal.getByRole('button', { name: 'Save job preferences', exact: true }).click()
    await expect(settingsGoal.getByRole('status')).toHaveText('Job preferences saved and confirmed.')
    await expect(settingsGoal).toContainText('A new Goal after the decision')

    await enterMarket()
    await main.getByText('Saved decisions', { exact: true }).press('Enter')
    const history = main.locator('.market-decisions__history')
    await history.locator('.market-decisions__list summary').first().press('Enter')
    await expect(history.getByText(reason, { exact: true })).toBeVisible()
    await expect(history.getByText('Confirm the original worksite', { exact: false })).toBeVisible()
    await expect(history.locator(`time[datetime="${date}"]`)).toHaveCount(2)
    await expect(history.locator('time[datetime="2026-11-24"]')).toBeVisible()
    if (delayed) await expect(history.locator('time[datetime="2026-11-29"]')).toBeVisible()
    if (delayed) {
      await expect(history.getByRole('link', { name: 'Open original posting', exact: true })).toHaveAttribute('href', originalSource)
    } else {
      await expect(history.getByText('Open the job’s saved evaluation below to review its original posting and compensation evidence.')).toBeVisible()
    }
    await history.getByText(/^Reference job · .* · Review 2, saved revision 3/).press('Enter')
    await history.getByText(/^Compared job · .* · Review 2, saved revision 3/).press('Enter')
    await expect(history.getByText(/Saved Goal: Kommunale Verkehrsdatenanalyse/)).toHaveCount(2)
    const evidence = history.getByText(/Abilities · kommunale Datenanalyse/)
    await evidence.nth(0).press('Enter')
    await evidence.nth(1).press('Enter')
    await expect(history.getByText(/Original reference judgment/)).toBeVisible()
    await expect(history.getByText(/Original compared judgment/)).toBeVisible()
    const task = history.getByRole('button', { name: 'Open saved Home task', exact: true })
    activeWorkspace = 'd'.repeat(64)
    await task.press('Enter')
    const taskDialog = page.getByRole('dialog', { name: 'Search record', exact: true })
    await expect(taskDialog.getByRole('alert')).toHaveText('Could not open the task from the original data file.')
    await expect(taskDialog.getByText(persisted.task.title, { exact: true })).toHaveCount(0)
    activeWorkspace = workspace
    await taskDialog.getByRole('button', { name: 'Retry opening record', exact: true }).press('Enter')
    await expect(taskDialog.getByRole('heading', { name: persisted.task.title, exact: true })).toBeVisible()
    await taskDialog.getByRole('button', { name: 'Back to saved decision', exact: true }).press('Enter')
    await expect(task).toBeFocused()
    expect(listReads).toEqual([workspace])
    expect(unexpected).toEqual([])
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('market-decision-original-evidence.png'), animations: 'disabled' })
    if (width === 900) {
      await page.locator('.app-shell__language').selectOption('fr')
      await expect(history.getByText('Décisions enregistrées', { exact: true })).toBeVisible()
      await expect(history.getByText(reason, { exact: true })).toBeVisible()
      await expect(history.locator(`time[datetime="${date}"]`).first()).toHaveText(/^\d+ déc\. 2026$/)
      await expect(history.getByRole('heading', { name: 'Évaluation au moment de la décision' })).toHaveCount(2)
      const frenchTask = history.getByRole('button', { name: 'Ouvrir la tâche enregistrée', exact: true })
      await frenchTask.press('Enter')
      const frenchDialog = page.getByRole('dialog', { name: 'Résultat de recherche', exact: true })
      await expect(frenchDialog.getByRole('heading', { name: persisted.task.title, exact: true })).toBeVisible()
      await expect(frenchDialog.getByText('Date d’échéance', { exact: true })).toBeVisible()
      await expect(frenchDialog.locator(`time[datetime="${date}"]`)).toHaveText(/^\d+ déc\. 2026$/)
      await expect(frenchDialog.getByText('En attente', { exact: true })).toBeVisible()
      await frenchDialog.getByRole('button', { name: 'Revenir à la décision enregistrée', exact: true }).press('Enter')
      await expect(frenchTask).toBeFocused()
      expect(listReads).toEqual([workspace])
    }
  })
}

test('R053-11 does not carry an unverified missing Watchlist Card into the first verified Market list', async ({ page, context, baseURL }) => {
  const releaseList = Promise.withResolvers()
  const workspace = 'c'.repeat(64)
  const receipt = 'Tracer-Card-Edit-Workspace-File'
  const scopes = []
  const verified = json => ({ json, headers: { [receipt]: workspace, 'Access-Control-Expose-Headers': receipt } })
  const { main, reference, unexpected } = await openMarket({ page, context, baseURL }, {
    [LIST]: async route => {
      await releaseList.promise
      return route.fulfill(verified([cards.reference, cards.near]))
    },
    '/posting/watchlist': route => route.fulfill({ json: [{
      card_key: cards.near.card_key, watch_id: 'a0000000-0000-4000-8000-000000000071', watched_at: cards.near.created_at,
      card_identity: { posting_alias: null, position_title: NEAR, company_name: null },
    }] }),
    [nearPath]: route => {
      const expectedFile = route.request().headers()['tracer-expected-card-edit-workspace-file']
      scopes.push(expectedFile)
      return expectedFile === workspace ? route.fulfill(verified(cards.near))
        : route.fulfill({ status: 404, json: { detail: 'Posting card not found' } })
    },
  })
  try {
    await main.getByText('Watchlist', { exact: true }).press('Enter')
    const watchlist = main.getByRole('list', { name: 'Watched jobs', exact: true })
    await watchlist.getByRole('button', { name: `View saved job: ${NEAR}`, exact: true }).press('Enter')
    await expect(watchlist.getByRole('alert')).toHaveText('This saved job is no longer available.')
    expect(scopes).toEqual([undefined])
  } finally {
    releaseList.resolve()
  }
  await expect(reference.locator(`option[value="${cards.near.card_key}"]`)).toHaveCount(1)
  await reference.selectOption(cards.reference.card_key)
  const related = main.getByRole('list', { name: 'Related saved jobs', exact: true })
  await related.getByRole('button', { name: `View saved job: ${NEAR}`, exact: true }).press('Enter')
  await expect(page.getByRole('dialog').getByRole('heading', { name: NEAR, exact: true })).toBeVisible()
  expect(scopes).toEqual([undefined, workspace])
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R053-11 main Market keeps the first workspace through saved comparison at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const originalFile = 'c'.repeat(64)
    const copyFile = 'd'.repeat(64)
    const receipt = 'Tracer-Card-Edit-Workspace-File'
    const expected = 'tracer-expected-card-edit-workspace-file'
    const originalNote = 'Original Berlin planning notes (DEMO)'
    const copyNote = 'Notes from the wrong workspace (DEMO)'
    const near = { ...cards.near, user_notes: originalNote, revision: 1 }
    const copied = { ...near, posting_alias: `Replacement ${NEAR}`, user_notes: copyNote }
    let activeFile = originalFile
    const reads = []
    const observe = (route, data, replacement = data) => {
      const headers = route.request().headers()
      reads.push({ path: new URL(route.request().url()).pathname, expected: headers[expected],
        confirm: headers['tracer-confirm-card-edit-workspace'] })
      if (headers[expected] && headers[expected] !== activeFile) {
        return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
      }
      return route.fulfill({ json: activeFile === originalFile ? data : replacement,
        headers: { [receipt]: activeFile, 'Access-Control-Expose-Headers': receipt } })
    }
    const noReview = { stale: false, stale_reasons: [], current_inputs: null, match: null }
    const { main, reference, unexpected } = await openMarket({ page, context, baseURL }, {
      [LIST]: route => observe(route, [cards.reference, near], [cards.reference, copied]),
      [nearPath]: route => observe(route, near, copied),
      [matchPath(cards.reference)]: route => observe(route, savedMatch(cards.reference, { reason: 'Original fit (DEMO)' }),
        savedMatch(cards.reference, { version: 9, reason: 'Replacement fit (DEMO)' })),
      [matchPath(near)]: route => observe(route, noReview),
      [`${matchPath(near)}/history`]: route => observe(route, []),
      '/home/overview': route => observe(route, {
        today: { tasks: [], completed_tasks: [], completed_count: 0, events: [] }, upcoming: { tasks: [], events: [] },
        your_search: { active: 0, awaiting_reply: 0, interviews: 0 }, applications: [], recent_jobs: [], recent_activity: [],
        ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
      }),
      '/home/activity': route => observe(route, { events: [], recording_started_at: null }),
    })
    await reference.selectOption(cards.reference.card_key)
    activeFile = copyFile
    await compareRow(main, NEAR).press('Enter')
    const comparison = comparisonIn(main)
    const left = matchColumn(page, comparison, REFERENCE)
    const right = matchColumn(page, comparison, NEAR)
    await expect(left.getByRole('alert')).toContainText('the data file that contains this review')
    await expect(right.getByRole('alert')).toContainText('the data file that contains this review')
    await expect(comparison.getByText(/^Review 9,/)).toHaveCount(0)
    activeFile = originalFile
    await left.getByRole('button', { name: 'Retry saved match', exact: true }).press('Enter')
    await right.getByRole('button', { name: 'Retry saved match', exact: true }).press('Enter')
    await expect(left.getByText(/^Review 2,/)).toBeVisible()
    await expect(right.getByText('No saved match review for this job.', { exact: true })).toBeVisible()

    activeFile = copyFile
    if (tablet) {
      await right.getByRole('button', { name: 'Open match in Card library', exact: true }).press('Enter')
      await expect(main.getByText('The local workspace changed. Reopen the original workspace and try again.')).toBeVisible()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(main.getByText(`Replacement ${NEAR}`, { exact: true })).toHaveCount(0)
      activeFile = originalFile
      await main.getByRole('button', { name: 'Retry opening match', exact: true }).press('Enter')
      const opened = page.getByRole('dialog')
      await expect(opened.getByRole('heading', { name: NEAR, exact: true })).toBeVisible()
      await expect(opened.getByText(originalNote, { exact: true })).toBeVisible()
      await opened.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
      await expect(opened.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
      await opened.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
      await page.keyboard.press('Escape')
      await expect(main.getByRole('region', { name: 'Saved jobs', exact: true }).getByRole('listitem')).toHaveCount(2)
    } else {
      const plan = right.getByRole('button', { name: 'Plan follow-up', exact: true })
      const draft = page.getByRole('form', { name: 'Add event', exact: true })
      await plan.press('Enter')
      await expect(right.getByRole('alert')).toContainText('the data file that contains this job')
      await expect(draft).toHaveCount(0)
      activeFile = originalFile
      await plan.press('Enter')
      await expect(draft.getByText(/^Selected job:/)).toContainText(NEAR)
      await expect(draft.getByText(`Replacement ${NEAR}`, { exact: true })).toHaveCount(0)
      await draft.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
      await expect(draft).toHaveCount(0)
    }
    expect(reads[0]).toEqual({ path: LIST, expected: undefined, confirm: 'true' })
    expect(reads.slice(1).every(read => read.expected === originalFile)).toBe(true)
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`Market compares saved matches with isolated column recovery at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const referenceReason = 'Bestätigtes Hochschulprojekt zur Fahrgastinformation und regionalen Mobilitätsplanung (DEMO)'
    const nearReason = 'Nachgewiesene Erfahrung in der Auswertung kommunaler Mobilitäts- und Infrastrukturdaten (DEMO)'
    const freshTitle = `${NEAR} – aktuelle Aufgaben für den Verkehrsverbund Süd`
    const freshCard = savedCard(2, freshTitle, ['Datenanalyse', 'Öffentliche Mobilität'])
    let nearAttempts = 0
    let detailAttempts = 0
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
    })
    const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
      [matchPath(cards.reference)]: route => route.fulfill({ json: savedMatch(cards.reference, { reason: referenceReason }) }),
      [matchPath(cards.near)]: route => {
        if (++nearAttempts === 1 && tablet) return route.fulfill({ status: 503, json: { detail: 'Synthetic local match read failure' } })
        return route.fulfill({ json: savedMatch(cards.near, { profile: tablet ? 3 : 2, version: 4, reason: nearReason }) })
      },
      [nearPath]: route => ++detailAttempts === 1
        ? route.fulfill({ status: 503, json: { detail: 'Synthetic local Card read failure' } })
        : route.fulfill({ json: freshCard }),
      '/home/overview': route => route.fulfill({ json: {
        today: { tasks: [], completed_tasks: [], completed_count: 0, events: [] }, upcoming: { tasks: [], events: [] },
        your_search: { active: 0, awaiting_reply: 0, interviews: 0 }, applications: [], recent_jobs: [], recent_activity: [],
        ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
      } }),
      '/home/activity': route => route.fulfill({ json: { events: [], recording_started_at: null } }),
    })
    await reference.selectOption(cards.reference.card_key)
    const compare = compareRow(main, NEAR)
    await expect(compare).toBeEnabled()
    const comparison = comparisonIn(main)
    await expect(comparison).toHaveCount(0)
    expect(calls).toEqual([LIST])
    await compare.press('Enter')
    await expect(comparison.getByRole('heading', { name: 'Saved match comparison', exact: true })).toBeFocused()
    const referenceMatch = matchColumn(page, comparison, REFERENCE)
    const relatedMatch = matchColumn(page, comparison, NEAR)
    await expect(comparison.getByRole('article')).toHaveCount(2)
    await expect(referenceMatch).toContainText(/Review 2.*revision 3/i)
    await expect.poll(() => calls.slice(1).sort()).toEqual([matchPath(cards.reference), matchPath(cards.near)].sort())
    await referenceMatch.getByText('Review saved evidence', { exact: true }).press('Enter')
    const referenceGroup = referenceMatch.locator('summary').filter({ hasText: 'Abilities · kommunale Datenanalyse' })
    await referenceGroup.press('Enter')
    const referenceJudgment = referenceMatch.getByText(`User-confirmed judgment — ${referenceReason}`, { exact: true })
    await expect(referenceJudgment).toBeVisible()
    if (tablet) {
      await expect(relatedMatch.getByRole('alert')).toBeVisible()
      await expect(comparison.getByText(SAME_INPUTS, { exact: true })).toHaveCount(0)
      await relatedMatch.getByRole('button', { name: 'Retry saved match', exact: true }).press('Enter')
      await expect(relatedMatch.getByRole('heading', { name: NEAR, exact: true })).toBeFocused()
      await expect(referenceJudgment).toBeVisible()
      await expect(relatedMatch.getByRole('alert')).toHaveCount(0)
      await expect(comparison.getByText(DIFFERENT_INPUTS, { exact: true })).toBeVisible()
      expect(calls.slice(3)).toEqual([matchPath(cards.near)])
    } else {
      await expect(comparison.getByText(SAME_INPUTS, { exact: true })).toBeVisible()
      await expect(comparison.getByText(DIFFERENT_INPUTS, { exact: true })).toHaveCount(0)
    }
    await expect(relatedMatch).toContainText(/Review 4.*revision 3/i)
    await relatedMatch.getByText('Review saved evidence', { exact: true }).press('Enter')
    const relatedGroup = relatedMatch.locator('summary').filter({ hasText: 'Abilities · kommunale Datenanalyse' })
    await relatedGroup.press('Enter')
    await expect(relatedMatch.getByText(`User-confirmed judgment — ${nearReason}`, { exact: true })).toBeVisible()
    await expect(relatedMatch.getByText(`Verkehrsdatenanalyse — ${MATCH_EVIDENCE}`, { exact: true })).toBeVisible()
    await relatedMatch.getByText('Posting source context (snapshot)', { exact: true }).press('Enter')
    await expect(relatedMatch.getByText(MATCH_QUOTE, { exact: true })).toBeVisible()
    await expect(comparison.getByRole('button', { name: /^(Start local review|Review current inputs|Re-evaluate current inputs|Confirm or correct .+|Save judgment)$/ })).toHaveCount(0)
    if (tablet) {
      const language = page.locator('.app-shell__language')
      await language.selectOption('fr')
      const localized = main.getByRole('region', { name: 'Comparaison des évaluations enregistrées', exact: true })
      const localizedRelated = localized.getByRole('article', { name: NEAR, exact: true })
      await expect(localized.getByRole('button', { name: 'Prévoir un suivi', exact: true })).toHaveCount(2)
      await expect(localizedRelated.getByText(`Appréciation confirmée — ${nearReason}`, { exact: true })).toBeVisible()
      await expect(localizedRelated.getByText(MATCH_QUOTE, { exact: true })).toBeVisible()
      await language.selectOption('en')
    }
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await comparison.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('market-saved-match-comparison.png'), animations: 'disabled' })

    const beforeClosing = [...calls]
    if (tablet) {
      await expect(referenceMatch.getByRole('button', { name: 'Plan follow-up', exact: true })).toBeEnabled()
      const plan = relatedMatch.getByRole('button', { name: 'Plan follow-up', exact: true })
      await plan.press('Enter')
      await expect(relatedMatch.getByRole('alert')).toHaveText('Could not load this job. Try planning again.')
      await expect(plan).toBeFocused()
      expect(calls.slice(beforeClosing.length)).toEqual([nearPath])
      await plan.press('Enter')
      const draft = page.getByRole('form', { name: 'Add event', exact: true })
      await expect(draft.getByLabel('Event title', { exact: true })).toBeFocused()
      await expect(draft.getByLabel('Event title', { exact: true })).toHaveValue('Follow up')
      await expect(draft.getByLabel('Starts (local time)', { exact: true })).toHaveValue('')
      await expect(draft.getByText(/^Selected job:/)).toContainText(freshTitle)
      expect(calls.slice(beforeClosing.length, beforeClosing.length + 2)).toEqual([nearPath, nearPath])
      await expect.poll(() => [...new Set(calls.slice(beforeClosing.length + 2))].sort()).toEqual(['/home/activity', '/home/overview'])
    } else {
      await comparison.getByRole('button', { name: 'Close comparison', exact: true }).press('Enter')
      await expect(comparison).toHaveCount(0)
      await expect(compare).toBeFocused()
      expect(calls).toEqual(beforeClosing)
    }
    expect(unexpected).toEqual([])
    expect(diagnostics.length).toBeLessThanOrEqual(tablet ? 2 : 0)
    for (const diagnostic of diagnostics) {
      expect(diagnostic).toEqual({ type: 'error', url: expect.any(String), text: expect.stringContaining('503') })
      expect([`${API}${matchPath(cards.near)}`, `${API}${nearPath}`]).toContain(diagnostic.url)
    }
  })
}

for (const width of [1440, 900]) {
  test(`Market records a sent application from the saved comparison at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.clock.setFixedTime(new Date('2026-11-29T12:00:00Z'))
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const subject = tablet ? cards.reference : cards.near
    const detailPath = `${LIST}/${subject.card_key}`
    const matchOptions = { reason: 'Bestätigte Erfahrung mit kommunalen Verkehrsdaten (DEMO)' }
    const match = savedMatch(subject, matchOptions)
    const freshTitle = `${tablet ? REFERENCE : NEAR} – aktualisierte Ausschreibung für Regionalverkehr und Forschung`
    const fresh = { ...subject, posting_alias: freshTitle }
    const writePath = 'POST /home/applications'
    const historyPath = `${matchPath(subject)}/history`
    const cv = 'Lebenslauf für kommunale Verkehrsplanung, Version 3'
    let attempt = 0
    let recorded
    let submitted
    const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
      [matchPath(cards.reference)]: route => route.fulfill({ json: savedMatch(cards.reference, matchOptions) }),
      [matchPath(cards.near)]: route => route.fulfill({ json: savedMatch(cards.near, matchOptions) }),
      [detailPath]: route => ++attempt === 1 && tablet
        ? route.fulfill({ status: 503, json: { detail: 'Synthetic Card read failure' } })
        : route.fulfill({ json: fresh }),
      [historyPath]: route => route.fulfill({ json: [match] }),
      '/home/overview': route => route.fulfill({ json: {
        today: { tasks: [], completed_tasks: [], completed_count: 0, events: [] }, upcoming: { tasks: [], events: [] },
        your_search: { active: recorded ? 1 : 0, awaiting_reply: 0, interviews: 0 },
        applications: recorded ? [{ record: recorded, card_title: freshTitle, card_missing: false }] : [],
        recent_jobs: [], recent_activity: [],
        ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
      } }),
      '/home/activity': route => route.fulfill({ json: { events: [], recording_started_at: null } }),
      [writePath]: route => {
        submitted = route.request().postDataJSON()
        recorded = { ...submitted, status: 'applied', created_at: '2026-11-29T10:00:00Z', updated_at: '2026-11-29T10:00:00Z' }
        return route.fulfill({ status: 201, json: recorded })
      },
    })
    await reference.selectOption(cards.reference.card_key)
    await compareRow(main, NEAR).press('Enter')
    const comparison = comparisonIn(main)
    const choice = matchColumn(page, comparison, tablet ? REFERENCE : NEAR)
    const other = matchColumn(page, comparison, tablet ? NEAR : REFERENCE)
    const enter = choice.getByRole('button', { name: 'Record application', exact: true })
    const size = await enter.boundingBox()
    expect(size?.width).toBeGreaterThanOrEqual(44)
    expect(size?.height).toBeGreaterThanOrEqual(44)
    expect(await comparison.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await expect(other.getByText('Review saved evidence', { exact: true })).toBeVisible()
    if (tablet) {
      await enter.press('Enter')
      await expect(choice.getByRole('alert')).toHaveText('Could not load this job. Try recording again.')
      await expect(enter).toBeFocused()
      await expect(other.getByText('Review saved evidence', { exact: true })).toBeVisible()
      expect(calls).not.toContain(writePath)
      await enter.press('Enter')
    } else {
      await enter.click()
    }
    const form = main.getByRole('form', { name: 'Record application', exact: true })
    const date = form.getByLabel('Application date', { exact: true })
    await expect(date).toBeFocused()
    await expect(form.getByText(/^Selected job:/)).toContainText(freshTitle)
    expect(calls).not.toContain(historyPath)
    expect(calls).not.toContain(writePath)
    if (!tablet) {
      await form.getByRole('button', { name: 'Choose saved assessment (optional)', exact: true }).press('Enter')
      await form.getByRole('combobox', { name: 'Saved assessment version', exact: true })
        .selectOption(`${match.match.match_id}:${match.match.revision}`)
      await form.getByRole('button', { name: 'Attach selected assessment', exact: true }).press('Enter')
    }
    await date.fill('2026-11-28')
    await form.getByLabel('CV version used (optional)', { exact: true }).fill(cv)
    await page.screenshot({ path: testInfo.outputPath('record-application-from-market-comparison.png') })
    expect(calls).not.toContain(writePath)
    await form.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)
    await main.getByText('Applications (1)', { exact: true }).click()
    await expect(main.getByText(`CV version: ${cv}`, { exact: true })).toBeVisible()
    expect(calls.filter(call => call === detailPath)).toHaveLength(tablet ? 2 : 1)
    expect(calls.filter(call => call === writePath)).toHaveLength(1)
    expect(submitted.card_key).toBe(subject.card_key)
    expect(submitted.applied_on).toBe('2026-11-28')
    expect(submitted.assessment).toEqual(tablet ? undefined : {
      match_id: match.match.match_id, revision: match.match.revision,
    })
    expect(unexpected).toEqual([])
  })
}

test('Market ignores an older saved match response after a reference change', async ({ page, context, baseURL }) => {
  const releaseOld = Promise.withResolvers()
  const oldFinished = Promise.withResolvers()
  let nearAttempts = 0
  const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
    [matchPath(cards.reference)]: route => route.fulfill({ json: savedMatch(cards.reference, { reason: 'Erster Bezug (DEMO)' }) }),
    [matchPath(cards.older)]: route => route.fulfill({ json: { ...savedMatch(cards.older), match: null } }),
    [matchPath(cards.near)]: async route => {
      if (++nearAttempts !== 1) return route.fulfill({ json: savedMatch(cards.near, { version: 6, reason: 'Zuletzt bestätigter Vergleich (DEMO)' }) })
      await releaseOld.promise
      try {
        return await route.fulfill({ json: savedMatch(cards.near, { version: 2, reason: 'Überholter Vergleich (DEMO)' }) })
      } finally {
        oldFinished.resolve()
      }
    },
  })
  const comparison = comparisonIn(main)
  await reference.selectOption(cards.reference.card_key)
  try {
    await compareRow(main, NEAR).press('Enter')
    await expect.poll(() => calls.slice(1).sort()).toEqual([matchPath(cards.reference), matchPath(cards.near)].sort())
    await reference.focus()
    await reference.selectOption(cards.older.card_key)
    await expect(comparison).toHaveCount(0)
    await expect(reference).toBeFocused()
    await compareRow(main, NEAR).press('Enter')
    await expect(comparison.getByRole('heading', { name: 'Saved match comparison', exact: true })).toBeFocused()
    await expect(matchColumn(page, comparison, cards.older.posting_alias)).toBeVisible()
    await expect(matchColumn(page, comparison, cards.older.posting_alias).getByText('No saved match review for this job.', { exact: true })).toBeVisible()
    await expect(matchColumn(page, comparison, NEAR)).toContainText(/Review 6.*revision 3/i)
    await expect(comparison.locator('.market-comparison__basis')).toHaveCount(0)
  } finally {
    releaseOld.resolve()
  }
  await oldFinished.promise
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(comparison.getByRole('heading', { name: REFERENCE, exact: true })).toHaveCount(0)
  await expect(matchColumn(page, comparison, NEAR)).toContainText(/Review 6.*revision 3/i)
  expect(calls.slice(3).sort()).toEqual([matchPath(cards.older), matchPath(cards.near)].sort())
  expect(unexpected).toEqual([])
})

test('Market preserves saved match evidence and restores focus when the follow-up Card was deleted', async ({ page, context, baseURL }) => {
  const release = Promise.withResolvers()
  const stale = savedMatch(cards.near, { reason: 'Früheres bestätigtes Projekt (DEMO)' })
  stale.stale = true
  stale.stale_reasons = ['profile']
  stale.current_inputs = { ...stale.current_inputs, fingerprint: 'updated-profile', profile_revision: 3 }
  const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
    [matchPath(cards.reference)]: route => route.fulfill({ json: savedMatch(cards.reference, { reason: 'Referenzprojekt (DEMO)' }) }),
    [matchPath(cards.near)]: route => route.fulfill({ json: stale }),
    [nearPath]: async route => {
      await release.promise
      await route.fulfill({ status: 404, json: { detail: 'Posting card not found' } })
    },
  })
  await reference.selectOption(cards.reference.card_key)
  await compareRow(main, NEAR).press('Enter')
  const comparison = comparisonIn(main)
  const related = matchColumn(page, comparison, NEAR)
  const library = related.getByRole('button', { name: 'Open match in Card library', exact: true })
  const plan = related.getByRole('button', { name: 'Plan follow-up', exact: true })
  try {
    await expect(library).toBeVisible()
    await related.getByText('Review saved evidence', { exact: true }).press('Enter')
    await related.locator('summary').filter({ hasText: 'Abilities · kommunale Datenanalyse' }).press('Enter')
    await plan.press('Enter')
    await expect.poll(() => calls.at(-1)).toBe(nearPath)
    await library.focus()
  } finally {
    release.resolve()
  }
  await expect(related.getByRole('heading', { name: NEAR, exact: true })).toBeFocused()
  await expect(related.getByText('User-confirmed judgment — Früheres bestätigtes Projekt (DEMO)', { exact: true })).toBeVisible()
  await expect(plan).toBeDisabled()
  await expect(library).toHaveCount(0)
  await expect(reference.locator(`option[value="${cards.near.card_key}"]`)).toHaveCount(0)
  await expect(comparison.locator('.market-comparison__basis')).toHaveCount(0)
  expect(calls.slice(1, 3).sort()).toEqual([matchPath(cards.reference), matchPath(cards.near)].sort())
  expect(calls.slice(3)).toEqual([nearPath])
  expect(unexpected).toEqual([])
})

test('Market opening a comparison supersedes an earlier pending related Card', async ({ page, context, baseURL }) => {
  const releaseCard = Promise.withResolvers()
  const cardFinished = Promise.withResolvers()
  const referenceMatchPath = matchPath(cards.reference)
  const nearMatchPath = matchPath(cards.near)
  const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
    [nearPath]: async route => {
      await releaseCard.promise
      try { return await route.fulfill({ json: cards.near }) }
      finally { cardFinished.resolve() }
    },
    [referenceMatchPath]: route => route.fulfill({ json: savedMatch(cards.reference, { reason: 'Bestätigter Bezug (DEMO)' }) }),
    [nearMatchPath]: route => route.fulfill({ json: savedMatch(cards.near, { reason: 'Bestätigter Vergleich (DEMO)' }) }),
  })
  const comparison = comparisonIn(main)
  const title = comparison.getByRole('heading', { name: 'Saved match comparison', exact: true })
  await reference.selectOption(cards.reference.card_key)
  try {
    await main.getByRole('button', { name: `View saved job: ${NEAR}`, exact: true }).press('Enter')
    await expect.poll(() => calls).toEqual([LIST, nearPath])
    await compareRow(main, NEAR).press('Enter')
    await expect(title).toBeFocused()
    await expect(comparison.getByText(SAME_INPUTS, { exact: true })).toBeVisible()
  } finally {
    releaseCard.resolve()
  }
  await cardFinished.promise
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(comparison.getByText(SAME_INPUTS, { exact: true })).toBeVisible()
  await expect(title).toBeFocused()
  expect(calls.slice(0, 2)).toEqual([LIST, nearPath])
  expect(calls.slice(2).sort()).toEqual([referenceMatchPath, nearMatchPath].sort())
  expect(unexpected).toEqual([])
})

test('Market opening another Card supersedes a pending comparison follow-up', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const releasePlan = Promise.withResolvers()
  const planFinished = Promise.withResolvers()
  const nearMatchPath = matchPath(cards.near)
  const referenceMatchPath = matchPath(cards.reference)
  const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
    [nearPath]: async route => {
      await releasePlan.promise
      try { return await route.fulfill({ json: cards.near }) }
      finally { planFinished.resolve() }
    },
    [olderPath]: route => route.fulfill({ json: cards.older }),
    [referenceMatchPath]: route => route.fulfill({ json: savedMatch(cards.reference, { reason: 'Bestätigter Bezug (DEMO)' }) }),
    [nearMatchPath]: route => route.fulfill({ json: savedMatch(cards.near, { reason: 'Bestätigter Vergleich (DEMO)' }) }),
  })
  await reference.selectOption(cards.reference.card_key)
  await compareRow(main, NEAR).press('Enter')
  const comparison = comparisonIn(main)
  const plan = matchColumn(page, comparison, NEAR).getByRole('button', { name: 'Plan follow-up', exact: true })
  const openOlder = main.getByRole('button', { name: `View saved job: ${cards.older.posting_alias}`, exact: true })
  const dialog = page.getByRole('dialog')
  const currentTitle = dialog.getByRole('heading', { name: cards.older.posting_alias, exact: true })
  try {
    await expect(plan).toBeEnabled()
    await plan.press('Enter')
    await expect.poll(() => calls.at(-1)).toBe(nearPath)
    await expect(plan).toBeDisabled()
    await openOlder.press('Enter')
    await expect(currentTitle).toBeVisible()
  } finally {
    releasePlan.resolve()
  }
  await planFinished.promise
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(currentTitle).toBeVisible()
  await expect(page.getByRole('form', { name: 'Add event', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(openOlder).toBeFocused()
  expect(calls[0]).toBe(LIST)
  expect(calls.slice(1, 3).sort()).toEqual([referenceMatchPath, nearMatchPath].sort())
  expect(calls.slice(3)).toEqual([nearPath, olderPath])
  expect(unexpected).toEqual([])
})

test('Market preserves counterpart evidence when a saved match confirms its related job is deleted', async ({ page, context, baseURL }) => {
  const releaseMissing = Promise.withResolvers()
  const reason = 'Bestätigtes Hochschulprojekt zur regionalen Mobilitätsplanung (DEMO)'
  const referenceMatchPath = matchPath(cards.reference)
  const nearMatchPath = matchPath(cards.near)
  const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
    [referenceMatchPath]: route => route.fulfill({ json: savedMatch(cards.reference, { reason }) }),
    [nearMatchPath]: async route => {
      await releaseMissing.promise
      return route.fulfill({ status: 404, json: { detail: 'match.card_not_found' } })
    },
  })
  const comparison = comparisonIn(main)
  const referenceMatch = matchColumn(page, comparison, REFERENCE)
  const relatedMatch = matchColumn(page, comparison, NEAR)
  const judgment = referenceMatch.getByText(`User-confirmed judgment — ${reason}`, { exact: true })
  const removedOption = reference.locator(`option[value="${cards.near.card_key}"]`)
  await reference.selectOption(cards.reference.card_key)
  try {
    await compareRow(main, NEAR).press('Enter')
    await expect(removedOption).toHaveCount(1)
    await expect.poll(() => calls.slice(1).sort()).toEqual([referenceMatchPath, nearMatchPath].sort())
    await referenceMatch.getByText('Review saved evidence', { exact: true }).press('Enter')
    await referenceMatch.locator('summary').filter({ hasText: 'Abilities · kommunale Datenanalyse' }).press('Enter')
    await expect(judgment).toBeVisible()
  } finally {
    releaseMissing.resolve()
  }
  await expect(relatedMatch.getByText('This saved job is no longer available.', { exact: true })).toBeVisible()
  await expect(relatedMatch.getByRole('button', { name: 'Plan follow-up', exact: true })).toHaveCount(0)
  await expect(judgment).toBeVisible()
  await expect(removedOption).toHaveCount(0)
  await expect(compareRow(main, NEAR)).toHaveCount(0)
  await comparison.getByRole('button', { name: 'Close comparison', exact: true }).press('Enter')
  await expect(comparison).toHaveCount(0)
  await expect(reference).toBeFocused()
  expect(calls[0]).toBe(LIST)
  expect(calls.slice(1).sort()).toEqual([referenceMatchPath, nearMatchPath].sort())
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R043-07 Market retains the selected workplace before recording an application at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const title = 'Werkstudent (m/w/d) für barrierefreie Fahrgastinformation und regionale Schienenverkehrsentwicklung (DEMO)'
    const berlin = 'Invalidenstraße 1, 10115 Berlin, Deutschland'
    const dresden = 'Wiener Platz 4, 01069 Dresden, Deutschland'
    const freshWorkplace = 'Forschungszentrum für öffentliche Verkehrsplanung und barrierefreie Mobilitätsentwicklung, Dresden, Deutschland'
    const makeComparisonCard = (id, address, externalId) => {
      const card = savedCard(id, title, ['Datenanalyse'])
      card.posting.work_conditions.primary_address = { value: address, origin: 'source' }
      card.posting.identity.external_job_id = { value: externalId, origin: 'source' }
      return card
    }
    const first = makeComparisonCard(6, berlin, 'DE-61')
    const selected = makeComparisonCard(7, dresden, 'DE-72')
    const sameAddress = makeComparisonCard(8, dresden, 'DE-83')
    const fresh = structuredClone(selected)
    fresh.posting.work_conditions.primary_address = width === 1440
      ? { value: freshWorkplace, origin: 'user_defined' }
      : null
    const cardPath = `${LIST}/${selected.card_key}`
    let attempts = 0
    const { main, reference, calls, unexpected } = await openMarket({ page, context, baseURL }, {
      [LIST]: route => route.fulfill({ json: [first, selected, sameAddress] }),
      [matchPath(first)]: route => route.fulfill({ json: savedMatch(first, { reason: null }) }),
      [matchPath(selected)]: route => route.fulfill({ json: savedMatch(selected, { reason: null }) }),
      [cardPath]: route => ++attempts === 1 && width === 900
        ? route.fulfill({ status: 503, json: { detail: 'Synthetic Card read failure' } })
        : route.fulfill({ json: fresh }),
      '/home/overview': route => route.fulfill({ json: {
        today: { tasks: [], completed_tasks: [], completed_count: 0, events: [] }, upcoming: { tasks: [], events: [] },
        your_search: { active: 0, awaiting_reply: 0, interviews: 0 }, applications: [], recent_jobs: [], recent_activity: [],
        ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
      } }),
      '/home/activity': route => route.fulfill({ json: { events: [], recording_started_at: null } }),
    })
    await reference.selectOption(first.card_key)
    const row = main.getByRole('list', { name: 'Related saved jobs', exact: true })
      .getByRole('listitem').filter({ hasText: 'Job ID: DE-72' })
    await row.getByRole('button', { name: 'Compare saved matches', exact: true }).press('Enter')
    const comparison = comparisonIn(main)
    const side = comparison.getByRole('article').filter({ hasText: 'Job ID: DE-72' })
    await expect(side).toContainText(dresden)
    const record = side.getByRole('button', { name: 'Record application', exact: true })
    await record.press('Enter')
    if (width === 900) {
      await expect(side.getByRole('alert')).toHaveText('Could not load this job. Try recording again.')
      await expect(record).toBeFocused()
      await expect(main.getByRole('form', { name: 'Record application', exact: true })).toHaveCount(0)
      await record.press('Enter')
    }
    const form = main.getByRole('form', { name: 'Record application', exact: true })
    const date = form.getByLabel('Application date', { exact: true })
    await expect(date).toBeFocused()
    await expect(date).toHaveValue('')
    await expect(date).toHaveAccessibleDescription(new RegExp(`Workplace: ${width === 1440 ? 'Forschungszentrum' : 'Not specified'}`))
    const identity = form.getByText(/^Selected job:/)
    await expect(identity).toContainText(title)
    await expect(identity).toContainText(width === 1440 ? `Workplace: ${freshWorkplace}` : 'Workplace: Not specified')
    await expect(identity).toContainText('Job ID: DE-72')
    await expect(identity).not.toContainText(dresden)
    await expect(identity).not.toContainText(berlin)
    await expect(identity).not.toContainText('DE-83')
    await expect(form.getByRole('button', { name: 'Choose saved assessment (optional)', exact: true })).toBeVisible()
    expect(attempts).toBe(width === 900 ? 2 : 1)
    expect(calls.some(call => call.startsWith('POST '))).toBe(false)
    expect(unexpected).toEqual([])
    await form.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)
  })
}

for (const width of [1440, 900]) {
  test(`R056-12/13 compares dated evaluations and keeps each job’s source at ${width}×1000`,
    async ({ page, context, baseURL }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 })
      const workspace = 'c'.repeat(64)
      const receipt = 'Tracer-Card-Edit-Workspace-File'
      const expected = 'tracer-expected-card-edit-workspace-file'
      const timestamp = '2026-12-02T10:30:00Z'
      function evaluations(card, name, amount, origin) {
        const saved = savedMatch(card, { reason: `At decision: keep ${name} evidence` })
        const original = saved.match.posting_snapshot
        original.identity.canonical_posting_url = name === 'reference' ? null
          : { value: `https://${name}.example.test/original`, origin: 'source' }
        original.identity.source.excerpts = [`Original posting text for ${name}`]
        original.identity.source.source_urls = [`https://${name}.example.test/pay.pdf`]
        original.compensation.source = {
          excerpts: [`Original pay terms for ${name}`], source_urls: [`https://${name}.example.test/pay.pdf`],
        }
        original.compensation.entries = [{
          origin, compensation_type: 'base_salary', minimum_amount: amount, maximum_amount: amount,
          currency: 'EUR', period: 'hour', pay_basis: 'gross', applicable_groups: [], payment_conditions: null,
        }]
        const latest = structuredClone(saved)
        latest.match.version += 1
        latest.match.revision = 1
        latest.match.match_id = `c${card.card_key.slice(1)}`
        latest.current_inputs = { ...latest.current_inputs, fingerprint: `current-${name}`, goal_revision: 2 }
        latest.match.inputs = latest.current_inputs
        latest.match.goal_snapshot = { ...latest.match.goal_snapshot, revision: 2, objective: `New Goal for ${name}` }
        latest.match.judgments[0].reason = `Current: revise ${name} evidence`
        latest.match.posting_snapshot.identity.canonical_posting_url = {
          value: `https://${name}.example.test/replacement`, origin: 'user_defined',
        }
        latest.match.posting_snapshot.compensation.source.source_urls = [`https://${name}.example.test/replacement-pay.pdf`]
        return [latest, { ...saved, current_inputs: latest.current_inputs, stale: true, stale_reasons: ['goal'] }]
      }
      const referenceHistory = evaluations(cards.reference, 'reference', 19, 'user_defined')
      const relatedHistory = evaluations(cards.near, 'compared', 22, 'source')
      referenceHistory[0].card_evidence = {
        card_key: cards.reference.card_key, import_url: 'https://reference.example.test/original',
        compensation_entries: referenceHistory[0].match.posting_snapshot.compensation.entries.map(entry => ({
          ...entry, minimum_amount: 26, maximum_amount: 26,
        })),
      }
      referenceHistory[0].stale = true
      referenceHistory[0].stale_reasons = ['posting']
      relatedHistory[0].card_evidence = {
        card_key: cards.near.card_key, import_url: 'https://compared.example.test/imported-alternative',
        compensation_entries: relatedHistory[0].match.posting_snapshot.compensation.entries,
      }
      if (width === 900) {
        relatedHistory[0].stale = true
        relatedHistory[0].stale_reasons = ['goal']
        for (const entry of relatedHistory) entry.current_inputs = { ...entry.current_inputs, goal_revision: 3 }
      }
      const id = 'c0000000-0000-4000-8000-000000000831'
      function exactMatch(history, title) {
        const { match } = history[1]
        return { card_key: match.card_key, match_id: match.match_id, version: match.version, revision: match.revision, title, company: null }
      }
      const decision = {
        decision_id: id, reference: exactMatch(referenceHistory, REFERENCE), related: exactMatch(relatedHistory, NEAR),
        chosen_side: 'reference', action: 'follow_up', reason: 'Check the source after the Goal changed.',
        revisit_on: '2026-12-09', captured_at: timestamp,
        basis: { profile_revision: 2, goal_revision: 1, rule_revision: 'rules-1' },
        source: { kind: 'card', source_urls: ['https://reference.example.test/pay.pdf', 'https://reference.example.test/original'],
          published_on: null, observed_on: null, publisher: null, publisher_url: null, file_sha256: null, posting_id: null },
        task: { task_id: id, title: 'Check sources', due_on: '2026-12-09', created_at: timestamp, completed_at: null },
      }
      let referenceReads = 0
      let relatedReads = 0
      const verified = (route, json, file = workspace) => route.fulfill({
        json, headers: { [receipt]: file, 'Access-Control-Expose-Headers': receipt },
      })
      function historyRead(route, history, file = workspace) {
        expect(route.request().headers()[expected]).toBe(workspace)
        expect(new URL(route.request().url()).searchParams.get('include_revisions')).toBe('true')
        expect(new URL(route.request().url()).searchParams.get('include_card_evidence')).toBe('true')
        return verified(route, history, file)
      }
      const { main, unexpected } = await openMarket({ page, context, baseURL }, {
        [LIST]: route => verified(route, [cards.reference, cards.near]),
        '/market/decisions': route => {
          expect(route.request().headers()[expected]).toBe(workspace)
          return verified(route, { items: [decision] })
        },
        [`${matchPath(cards.reference)}/history`]: route => {
          referenceReads += 1
          return historyRead(route, referenceHistory, referenceReads === 1 ? 'e'.repeat(64) : workspace)
        },
        [`${matchPath(cards.near)}/history`]: route => {
          relatedReads += 1
          return historyRead(route, relatedHistory)
        },
      })
      const history = main.locator('.market-decisions__history')
      await history.getByText('Saved decisions', { exact: true }).press('Enter')
      await history.locator('.market-decisions__list > li > details > summary').press('Enter')
      await expect(history.getByRole('link', { name: 'Open original posting', exact: true })).toHaveCount(0)
      const reference = history.locator('.market-decisions__match').filter({ hasText: /^Reference job/ })
      const related = history.locator('.market-decisions__match').filter({ hasText: /^Compared job/ })
      await reference.locator(':scope > summary').press('Enter')
      await expect(reference.getByRole('alert')).toHaveText(/Could not read the saved evaluation/)
      await expect(reference.getByText('Original posting text for reference')).toHaveCount(0)
      await reference.getByRole('button', { name: 'Retry saved evaluation' }).press('Enter')
      await related.locator(':scope > summary').press('Enter')
      for (const [job, name, amount, origin] of [
        [reference, 'reference', 19, 'Entered or corrected by user'],
        [related, 'compared', 22, 'From source'],
      ]) {
        const saved = job.getByRole('region', { name: 'Evaluation at the decision' })
        const latest = job.getByRole('region', { name: 'Latest saved evaluation' })
        await expect(saved).toContainText('Goal 1')
        await expect(latest).toContainText('Goal 2')
        await expect(latest).toContainText(`New Goal for ${name}`)
        await saved.getByText(/^Abilities ·/).press('Enter')
        await latest.getByText('Review latest evidence', { exact: true }).press('Enter')
        await latest.getByText(/^Abilities ·/).press('Enter')
        await expect(saved.getByText(`At decision: keep ${name} evidence`, { exact: false })).toBeVisible()
        await expect(latest.getByText(`Current: revise ${name} evidence`, { exact: false })).toBeVisible()
        await expect(saved.getByRole('link', { name: 'Open original job posting' })).toHaveAttribute('href', `https://${name}.example.test/original`)
        if (name === 'reference') {
          await expect(latest.getByRole('heading', { name: 'Current Card compensation' })).toBeVisible()
          await expect(latest.getByText('26 EUR per hour gross · Entered or corrected by user', { exact: false })).toBeVisible()
          await expect(saved.getByText('26 EUR per hour gross', { exact: false })).toHaveCount(0)
        } else {
          await expect(latest.getByRole('heading', { name: 'Current Card compensation' })).toHaveCount(0)
        }
        await saved.getByText('Posting excerpts and sources', { exact: true }).press('Enter')
        await expect(saved.locator('blockquote').filter({ hasText: `Original posting text for ${name}` })).toBeVisible()
        await expect(saved.getByText(`${amount} EUR per hour gross · ${origin}`, { exact: false })).toBeVisible()
        await expect(saved.getByRole('link', { name: `https://${name}.example.test/pay.pdf` })).toHaveCount(0)
        await saved.getByText('Compensation excerpts and attachments', { exact: true }).press('Enter')
        await expect(saved.getByRole('link', { name: `https://${name}.example.test/pay.pdf` })).toBeVisible()
        await expect(saved.locator('blockquote').filter({ hasText: `Original pay terms for ${name}` })).toBeVisible()
        await expect(saved.locator('a[href*="replacement"]')).toHaveCount(0)
        const other = name === 'reference' ? 'compared' : 'reference'
        await expect(saved.locator(`a[href*="${other}.example.test"]`)).toHaveCount(0)
      }
      if (width === 900) await expect(related.getByText(/Needs re-evaluation · Current Profile 2 · Goal 3/)).toBeVisible()
      expect(referenceReads).toBe(2)
      expect(relatedReads).toBe(1)
      expect(unexpected).toEqual([])
      expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
      await page.screenshot({ path: testInfo.outputPath('r056-decision-evidence.png'), animations: 'disabled' })
    })
}
for (const width of [1440, 900]) {
  for (const legacy of [false, true]) {
    const scenario = legacy ? 'retains the pre-upgrade decision receipt after deferring the check' : 'keeps an unsent draft while checking another tab’s decision'
    test(`Market ${scenario} at ${width}×1000`, async ({ page, context, baseURL }) => {
      const workspace = 'c'.repeat(64)
      const receiptHeader = 'Tracer-Card-Edit-Workspace-File'
      const requestHeader = 'tracer-expected-card-edit-workspace-file'
      const decisionsPath = '/market/decisions'
      const firstReason = 'Ask the transit team about the original assignment.'
      const draftReason = 'Wait until the second employer posts its schedule.'
      const firstDate = '2026-12-04'
      const draftDate = '2026-12-08'
      const posts = []
      const reads = []
      let saved
      const scoped = (route, json, status = 200) => {
        if (route.request().url().includes(decisionsPath)) {
          expect(route.request().headers()[requestHeader]).toBe(workspace)
        }
        return route.fulfill({ status, json, headers: {
          [receiptHeader]: workspace, 'Access-Control-Expose-Headers': receiptHeader,
        } })
      }
      await page.setViewportSize({ width, height: 1000 })
      const { unexpected } = await openMarket({ page, context, baseURL }, {
        [LIST]: route => scoped(route, [cards.reference, cards.near]),
        [matchPath(cards.reference)]: route => scoped(route, savedMatch(cards.reference, { reason: 'Reference role evidence' })),
        [matchPath(cards.near)]: route => scoped(route, savedMatch(cards.near, { reason: 'Compared role evidence' })),
        [`POST ${decisionsPath}`]: async route => {
          expect(route.request().headers()[requestHeader]).toBe(workspace)
          const body = route.request().postDataJSON()
          posts.push(body)
          saved = {
            ...body, captured_at: '2026-12-02T10:30:00Z',
            reference: { ...body.reference, version: 2, title: REFERENCE, company: null },
            related: { ...body.related, version: 2, title: NEAR, company: null },
            basis: { profile_revision: 2, goal_revision: 1, rule_revision: 'rules-1' },
            source: { kind: 'card', source_urls: [], published_on: null, observed_on: null, publisher: null,
              publisher_url: null, file_sha256: null, posting_id: null },
            task: { task_id: body.decision_id, title: 'Ask about the original assignment', due_on: body.revisit_on,
              created_at: '2026-12-02T10:30:00Z', completed_at: null },
          }
          await context.route(`${API}${decisionsPath}/${body.decision_id}`, detailRoute => {
            reads.push(body.decision_id)
            return scoped(detailRoute, saved)
          })
          return route.abort('failed')
        },
        [decisionsPath]: route => scoped(route, { items: saved ? [saved] : [] }),
      })

      async function openPair(tab, navigate) {
        if (navigate) {
          await tab.setViewportSize({ width, height: 1000 })
          await tab.goto('/')
          await tab.getByRole('navigation', { name: 'Main navigation' })
            .getByRole('button', { name: 'Market', exact: true }).press('Enter')
        }
        const main = tab.getByRole('main')
        await main.getByRole('combobox', { name: 'Reference saved job', exact: true }).selectOption(cards.reference.card_key)
        await compareRow(main, NEAR).press('Enter')
        const comparison = comparisonIn(main)
        await expect(comparison.getByText(SAME_INPUTS)).toBeVisible()
        return { comparison, form: comparison.getByRole('form', { name: 'Comparison decision', exact: true }) }
      }

      async function enterDraft({ comparison, form }, choice, action, reason, date) {
        await comparison.getByText('Save a comparison decision', { exact: true }).press('Enter')
        await form.getByRole('radio', { name: choice }).check()
        await form.getByRole('combobox', { name: 'Decision', exact: true }).selectOption(action)
        await form.getByLabel('Reason', { exact: true }).fill(reason)
        await form.getByLabel('Revisit date', { exact: true }).fill(date)
      }

      const submit = form => form.getByRole('button', { name: 'Confirm decision and create task', exact: true })
      const check = form => form.getByRole('button', { name: 'Check saved decision', exact: true })
      const first = await openPair(page, false)
      const secondTab = await context.newPage()
      const second = await openPair(secondTab, true)
      await enterDraft(first, /Reference job/, 'follow_up', firstReason, firstDate)
      await enterDraft(second, /Compared job/, 'later', draftReason, draftDate)
      await submit(first.form).click()
      await expect(first.form.getByRole('alert')).toContainText('Save outcome unknown.')
      await expect(second.form.getByLabel('Reason', { exact: true })).toHaveValue(draftReason)
      expect(posts).toHaveLength(1)

      if (legacy) {
        const pair = [cards.reference.card_key, cards.near.card_key].sort().join(':')
        const key = `tracer:pending-market-decision:v1:${workspace}:${pair}`
        await page.evaluate(storageKey => {
          const oldReceipt = localStorage.getItem(storageKey)
          if (!oldReceipt) throw new Error('Confirmation request was not retained')
          sessionStorage.setItem(storageKey, oldReceipt)
          localStorage.removeItem(storageKey)
        }, key)
        const upgraded = await openPair(page, true)
        await expect(check(upgraded.form)).toBeVisible()
        await page.close()
        const reopenedTab = await context.newPage()
        const reopened = await openPair(reopenedTab, true)
        await expect(check(reopened.form)).toBeVisible()
        await expect(reopened.form.getByLabel('Reason', { exact: true })).toHaveValue(firstReason)
        await reopenedTab.close()
      }

      await submit(second.form).click()
      await expect(check(second.form)).toBeVisible()
      const earlier = second.form.getByRole('region', { name: 'Earlier confirmation', exact: true })
      await expect(earlier).toContainText(firstReason)
      await expect(second.form.getByLabel('Reason', { exact: true })).toHaveValue(draftReason)
      await second.form.getByRole('button', { name: 'Back to your draft', exact: true }).press('Enter')
      await expect(earlier).toHaveCount(0)
      await expect(second.form.getByLabel('Reason', { exact: true })).toBeFocused()
      await submit(second.form).click()
      await expect(earlier).toContainText(firstReason)
      await check(second.form).press('Enter')
      await expect(second.comparison.getByText('Decision and one Home task saved.')).toBeVisible()
      await second.comparison.getByRole('button', { name: 'Resume your draft', exact: true }).press('Enter')
      await expect(second.form.getByRole('radio', { name: /Compared job/ })).toBeChecked()
      await expect(second.form.getByRole('combobox', { name: 'Decision', exact: true })).toHaveValue('later')
      await expect(second.form.getByLabel('Reason', { exact: true })).toHaveValue(draftReason)
      await expect(second.form.getByLabel('Revisit date', { exact: true })).toHaveValue(draftDate)
      expect(posts).toHaveLength(1)
      expect(reads).toEqual([posts[0].decision_id])
      expect(saved.task.task_id).toBe(posts[0].decision_id)
      expect(unexpected).toEqual([])
    })
  }
}

for (const width of [1440, 900]) {
  for (const persistent of [false, true]) {
    test(`R058 keeps a legacy receipt through ${persistent ? 'continued' : 'one'} storage failure at ${width}×1000`, async ({ page, context, baseURL }) => {
      const workspace = 'c'.repeat(64)
      const decisionsPath = '/market/decisions'
      const receiptHeader = 'Tracer-Card-Edit-Workspace-File'
      const decisionId = 'b0000000-0000-4000-8000-000000000081'
      const ref = ({ card_key, match_id, revision }) => ({ card_key, match_id, revision })
      const referenceMatch = savedMatch(cards.reference, { reason: 'Reference role evidence' })
      const relatedMatch = savedMatch(cards.near, { reason: 'Compared role evidence' })
      const original = {
        decision_id: decisionId, reference: ref(referenceMatch.match), related: ref(relatedMatch.match),
        chosen_side: 'reference', action: 'follow_up', reason: 'Ask the first employer about the schedule.', revisit_on: '2026-12-07',
      }
      const date = '2026-12-02T10:30:00Z'
      const saved = {
        ...original, captured_at: date,
        reference: { ...original.reference, version: 2, title: REFERENCE, company: null },
        related: { ...original.related, version: 2, title: NEAR, company: null },
        basis: { profile_revision: 2, goal_revision: 1, rule_revision: 'rules-1' },
        source: { kind: 'card', source_urls: [], published_on: null, observed_on: null, publisher: null,
          publisher_url: null, file_sha256: null, posting_id: null },
        task: { task_id: decisionId, title: 'Ask about the schedule', due_on: original.revisit_on, created_at: date, completed_at: null },
      }
      const pair = [cards.reference.card_key, cards.near.card_key].sort().join(':')
      const key = `tracer:pending-market-decision:v1:${workspace}:${pair}`
      const retained = `${key}:receipt:${decisionId}`
      await page.setViewportSize({ width, height: 1000 })
      await page.addInitScript(({ key, retained, original, persistent }) => {
        sessionStorage.setItem(key, JSON.stringify({ request: original }))
        const set = Storage.prototype.setItem
        window.failLegacyStorage = true
        window.legacyStorageFailures = 0
        Storage.prototype.setItem = function (name, value) {
          if (this === localStorage && name === retained && window.failLegacyStorage) {
            window.legacyStorageFailures += 1
            if (!persistent) window.failLegacyStorage = false
            throw new DOMException('Synthetic storage write refused', 'QuotaExceededError')
          }
          return set.call(this, name, value)
        }
      }, { key, retained, original, persistent })
      const scoped = (route, json) => route.fulfill({ json, headers: {
        [receiptHeader]: workspace, 'Access-Control-Expose-Headers': receiptHeader,
      } })
      const { calls, unexpected } = await openMarket({ page, context, baseURL }, {
        [LIST]: route => scoped(route, [cards.reference, cards.near]),
        [matchPath(cards.reference)]: route => scoped(route, referenceMatch),
        [matchPath(cards.near)]: route => scoped(route, relatedMatch),
        [`${decisionsPath}/${decisionId}`]: route => {
          expect(route.request().headers()['tracer-expected-card-edit-workspace-file']).toBe(workspace)
          return scoped(route, saved)
        },
      })

      async function openComparison(tab) {
        const main = tab.getByRole('main')
        await main.getByRole('combobox', { name: 'Reference saved job', exact: true }).selectOption(cards.reference.card_key)
        await compareRow(main, NEAR).press('Enter')
        const comparison = comparisonIn(main)
        await expect(comparison.getByText(SAME_INPUTS)).toBeVisible()
        return comparison
      }
      const check = comparison => comparison.getByRole('button', { name: 'Check saved decision', exact: true })
      const upgraded = await openComparison(page)
      await expect(check(upgraded)).toBeVisible()
      expect(await page.evaluate(() => window.legacyStorageFailures)).toBe(persistent ? 2 : 1)

      if (persistent) {
        const warning = upgraded.getByRole('alert').filter({ hasText: 'An earlier confirmation is only in this tab.' })
        const retry = upgraded.getByRole('button', { name: 'Keep earlier confirmation', exact: true })
        await expect(warning).toBeVisible()
        await retry.press('Enter')
        await expect(warning).toBeVisible()
        expect(await page.evaluate(storageKey => Boolean(sessionStorage.getItem(storageKey)), key)).toBe(true)
        await page.evaluate(() => { window.failLegacyStorage = false })
        await retry.press('Enter')
        await expect(warning).toHaveCount(0)
        await expect(check(upgraded)).toBeFocused()
      }
      expect(await page.evaluate(storageKey => JSON.parse(localStorage.getItem(storageKey)).request, retained)).toEqual(original)
      expect(calls.filter(path => path.includes(decisionsPath))).toEqual([])
      await page.close()

      const reopenedTab = await context.newPage()
      await reopenedTab.setViewportSize({ width, height: 1000 })
      await reopenedTab.goto('/')
      await reopenedTab.getByRole('navigation', { name: 'Main navigation' })
        .getByRole('button', { name: 'Market', exact: true }).press('Enter')
      const reopened = await openComparison(reopenedTab)
      await expect(check(reopened)).toBeVisible()
      await expect(reopened.getByLabel('Reason', { exact: true })).toHaveValue(original.reason)
      await expect(reopened.getByRole('button', { name: 'Confirm decision and create task', exact: true })).toBeDisabled()
      await check(reopened).press('Enter')
      await expect(reopened.getByText('Decision and one Home task saved.')).toBeVisible()
      expect(calls.filter(path => path.includes(decisionsPath))).toEqual([`${decisionsPath}/${decisionId}`])
      expect(unexpected).toEqual([])
    })
  }
}
