import { expect, test } from '@playwright/test'
import { postingFixture } from './fixtures/posting.mjs'
import { answerAppSettings, openStartPage } from './fixtures/app-settings.mjs'

const API = 'http://127.0.0.1:8000'
const TASK_ID = 'a0000000-0000-4000-8000-000000000001'
const EVENT_ID = 'a0000000-0000-4000-8000-000000000002'
const TASK_TITLE = 'Bewerbungsunterlagen für die Werkstudentenstelle Netzentgeltabrechnung überarbeiten'
const EVENT_TITLE = 'Bewerbungsgespräch mit der Süddeutschen Energieversorgungs- und Netzinfrastrukturgesellschaft'
const RESULTS = [
  { type: 'task', source: 'Home', title: TASK_TITLE, snippet: 'Anschreiben abstimmen', target: { kind: 'task', id: TASK_ID }, card_missing: false },
  { type: 'event', source: 'Home', title: EVENT_TITLE, snippet: 'Rückfragen zur Tarifbindung vorbereiten', target: { kind: 'event', id: EVENT_ID }, card_missing: false },
]
const EVENT_PATH = `/search/records/event/${EVENT_ID}`
const TASK_PATH = `/search/records/task/${TASK_ID}`
const CARD_KEY = 'c0000000-0000-4000-8000-0000000000c1'
const CARD_PATH = `/posting/card/${CARD_KEY}`
const MATCH_PATH = `/matching/card/${CARD_KEY}`
const SEARCH_FILE = 'a'.repeat(64)
const SEARCH_RECEIPT = {
  'Tracer-Card-Edit-Workspace-File': SEARCH_FILE,
  'Access-Control-Expose-Headers': 'Tracer-Card-Edit-Workspace-File',
}
const JOB_TITLE = 'Werkstudent (m/w/d) Datenanalyse, Reporting und Marktkommunikation für Netzentgeltabrechnung und Energiewirtschaft (DEMO)'
const job = postingFixture('c0000000-0000-4000-8000-0000000000a1', JOB_TITLE, { kind: 'text', text: JOB_TITLE, source_url: null })
const CARD = {
  card_key: CARD_KEY, import_key: job.importKey, schema_version: 1, created_at: '2026-10-14T10:00:00Z',
  posting: job.details, posting_alias: null, user_notes: null, tags: [],
}

async function openSearch({ page, context, baseURL }, {
  failFirstSearch = false, results = RESULTS, linkedCard = null, card = linkedCard, readMatch,
  eventFields = [{ label: 'Kind', value: 'Interview' }],
  eventDetail, taskDetail, applicationPath, reflectionPath, readApplication, readReflection,
  readCard, readHome, legacySearch = false, nativeHomeWorkspace = false,
} = {}) {
  const searches = []
  const searchScopes = []
  const recordReads = []
  const matchReads = []
  const unexpected = []
  let resultWorkspace = false

  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const scoped = { fulfill: options => route.fulfill({ ...options,
      headers: { ...((resultWorkspace || (nativeHomeWorkspace && url.pathname.startsWith('/home/'))) ? SEARCH_RECEIPT : {}), ...options.headers },
    }) }
    if (url.origin === API && request.method() === 'GET') {
      if (url.pathname === '/search') {
        searches.push(url.searchParams.get('q'))
        searchScopes.push(request.headers()['tracer-expected-card-edit-workspace-file'])
        if (failFirstSearch && searches.length === 1) {
          await route.fulfill({ status: 503, json: { detail: 'synthetic failure' } })
          return
        }
        const rows = typeof results === 'function' ? results(url.searchParams.get('q')) : results
        resultWorkspace = !legacySearch && (resultWorkspace || rows.some(row => ['event', 'application'].includes(row.type)))
        await scoped.fulfill({ json: { results: rows, has_more: false } })
        return
      }
      if (url.pathname === EVENT_PATH) {
        recordReads.push(url.pathname)
        await scoped.fulfill({ json: {
          id: EVENT_ID, type: 'event', title: EVENT_TITLE, source: 'Home', card_missing: false,
          card_key: linkedCard?.card_key ?? null, fields: eventFields, ...eventDetail,
        } })
        return
      }
      if (url.pathname === TASK_PATH && taskDetail) {
        recordReads.push(url.pathname)
        await scoped.fulfill({ json: taskDetail })
        return
      }
      if (url.pathname === applicationPath && readApplication) {
        recordReads.push(url.pathname)
        await readApplication(scoped)
        return
      }
      if (url.pathname === reflectionPath && readReflection) {
        recordReads.push(url.pathname)
        await readReflection(scoped)
        return
      }
      if (card && url.pathname === `/posting/card/${card.card_key}`) {
        recordReads.push(url.pathname)
        if (readCard) await readCard(scoped)
        else await scoped.fulfill({ json: card })
        return
      }
      if (readHome && url.pathname.startsWith('/home/')) {
        if (await readHome(scoped, url.pathname)) return
      }
      if (card && readMatch && url.pathname === `/matching/card/${card.card_key}`) {
        matchReads.push(`${url.pathname}${url.search}`)
        await readMatch(route, matchReads.length)
        return
      }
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
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') {
      socket.connectToServer()
      return
    }
    unexpected.push(`WebSocket ${socket.url()}`)
    socket.close()
  })
  await answerAppSettings(context)

  await openStartPage(page, 'Import posting')
  const input = page.getByRole('combobox', { name: 'Search jobs and activity' })
  await input.focus()
  await expect(input).toBeFocused()
  return { input, searches, searchScopes, recordReads, matchReads, unexpected }
}

test('Legacy Search keeps readable results but requires the workspace before opening an interview', async ({ page, context, baseURL }) => {
  const { input, searches, recordReads, unexpected } = await openSearch({ page, context, baseURL }, {
    results: [RESULTS[1]], legacySearch: true,
  })
  await input.fill('gespräch')
  await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toContainText(EVENT_TITLE)
  await input.press('Enter')
  await expect(page.getByRole('alert')).toContainText('original data file')
  await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toContainText(EVENT_TITLE)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(searches).toEqual(['gespräch'])
  expect(recordReads).toEqual([])
  expect(unexpected).toEqual([])
})

test('An existing headerless Home does not adopt proof for a later overview', async ({ page, context, baseURL }) => {
  const originalTitle = 'Original legacy job'
  const copiedTitle = 'Replacement job'
  const overview = {
    today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] }, upcoming: { tasks: [], events: [] },
    your_search: { active: 0, awaiting_reply: 0, interviews: 0 }, applications: [],
    recent_jobs: [{ card: { ...CARD, posting_alias: originalTitle, revision: 1 }, application: null }], recent_activity: [],
    ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
  }
  let confirmed = false
  const { unexpected } = await openSearch({ page, context, baseURL }, {
    readHome: async (route, path) => {
      if (path === '/home/overview') await route.fulfill({
        json: confirmed ? { ...overview, recent_jobs: [{ card: { ...CARD, posting_alias: copiedTitle, revision: 2 }, application: null }] } : overview,
        headers: confirmed ? SEARCH_RECEIPT : {},
      })
      else if (path === '/home/activity') await route.fulfill({ json: { events: [], recording_started_at: null } })
      else return false
      return true
    },
  })
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Home', exact: true }).press('Enter')
  const draft = page.getByRole('textbox', { name: 'Task title', exact: true })
  const recent = page.getByRole('region', { name: 'Recent jobs', exact: true })
  await expect(recent.getByRole('button', { name: originalTitle, exact: true })).toBeVisible()
  await draft.fill('Unsaved legacy task')
  confirmed = true
  await page.getByRole('button', { name: 'Refresh UI', exact: true }).press('Enter')
  await expect(page.getByRole('alert').filter({ hasText: 'Refresh failed, so you’re seeing your last results.' })).toBeVisible()
  await expect(draft).toHaveValue('Unsaved legacy task')
  await expect(recent.getByRole('button', { name: originalTitle, exact: true })).toBeVisible()
  await expect(recent.getByRole('button', { name: copiedTitle, exact: true })).toHaveCount(0)
  expect(unexpected).toEqual([])
})

test('Workspace search clears a dismissed query from the keyboard without restarting it', async ({ page, context, baseURL }) => {
  await page.clock.install()
  const { input, searches, recordReads, unexpected } = await openSearch({ page, context, baseURL })
  await page.keyboard.type('tarif')
  await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(2)

  await page.keyboard.press('Escape')
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Clear search' })).toBeFocused()
  await page.keyboard.press('Enter')

  await expect(input).toBeFocused()
  await expect(input).toHaveValue('')
  await expect(page.getByText('Search saved jobs, companies, notes, tasks, events and applications.')).toBeVisible()
  await page.clock.runFor(300)
  await expect(page.getByText('Searching saved records…')).toHaveCount(0)
  expect(searches).toEqual(['tarif'])
  expect(recordReads).toEqual([])
  expect(unexpected).toEqual([])
})

test('Workspace search keeps keyboard navigation available after retry', async ({ page, context, baseURL }) => {
  const { input, searches, recordReads, unexpected } = await openSearch({ page, context, baseURL }, { failFirstSearch: true })
  const panel = page.getByRole('region', { name: 'Local search' })
  await page.keyboard.type('gespräch')
  await expect(panel.getByRole('alert')).toBeVisible()

  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Clear search' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('button', { name: 'Retry search' })).toBeFocused()
  await page.keyboard.press('Enter')

  const options = panel.getByRole('option')
  await expect(options).toHaveCount(2)
  await expect(input).toBeFocused()
  await expect(options.first()).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Search record' })
  await expect(dialog.getByRole('heading', { name: EVENT_TITLE })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  expect(searches).toEqual(['gespräch', 'gespräch'])
  // StrictMode can replay the detail viewer's effect in development.
  expect([...new Set(recordReads)]).toEqual([EVENT_PATH])
  expect(unexpected).toEqual([])
})

test('French search retries, formats saved dates and returns to the same query', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const task = { ...RESULTS[0], snippet: '2026-12-09 · Pending' }
  const job = { type: 'job', source: 'Card library', title: JOB_TITLE, snippet: 'Energie & réseaux AG',
    target: { kind: 'card', id: CARD_KEY }, card_missing: false }
  const event = { ...RESULTS[1], snippet: 'interview · 2026-12-10T14:05:00+00:00 · Cancelled' }
  const application = { ...job, type: 'application', source: 'Home', snippet: 'Applied 2026-12-08 · interviewing',
    target: { kind: 'application', id: EVENT_ID } }
  const { searches, recordReads, unexpected } = await openSearch({ page, context, baseURL }, {
    failFirstSearch: true,
    results: query => query === 'tâche' ? [task] : [task, job, event, application],
    taskDetail: { type: 'task', id: TASK_ID, title: TASK_TITLE, source: 'Home', card_key: null, card_missing: false,
      fields: [{ label: 'Due date', value: '2026-12-09' }, { label: 'Status', value: 'Pending' }] },
  })
  await page.locator('.app-shell__language').selectOption('fr')
  const input = page.getByRole('combobox', { name: 'Rechercher des offres et activités', exact: true })
  await page.keyboard.press('Control+k')
  await expect(input).toBeFocused()
  const panel = page.getByRole('region', { name: 'Recherche locale', exact: true })
  await expect(panel).toContainText('Recherchez des offres, entreprises, notes, tâches, événements et candidatures enregistrés.')
  await input.fill('recherche')
  await expect(panel.getByRole('alert')).toHaveText('Impossible de rechercher les éléments enregistrés.')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Effacer la recherche' })).toBeFocused()
  await page.keyboard.press('Tab')
  const retry = panel.getByRole('button', { name: 'Relancer la recherche' })
  await expect(retry).toBeFocused()
  await page.keyboard.press('Enter')
  const options = panel.getByRole('listbox', { name: 'Résultats de recherche' }).getByRole('option')
  await expect(options).toHaveCount(4)
  await expect(options.nth(0)).toContainText('9 déc. 2026 · En attente')
  await expect(options.nth(1)).toContainText('Energie & réseaux AG')
  await expect(options.nth(2)).toContainText(/Entretien · 10 déc\. 2026.* · Annulé/)
  await expect(options.nth(3)).toContainText('Envoyée le 8 déc. 2026 · En entretien')
  await expect(panel.getByRole('status')).toHaveText('4 résultats')
  await expect(input).toBeFocused()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Résultat de recherche', exact: true })
  await expect(dialog.getByRole('heading', { name: TASK_TITLE, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('recherche')
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  expect(searches).toEqual(['recherche', 'recherche'])
  await input.fill('tâche')
  await expect(panel.getByRole('status')).toHaveText('1 résultat')
  expect(recordReads).toEqual([TASK_PATH])
  expect(unexpected).toEqual([])
})

test('French search reads an interview and its original application without changing either record', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const applicationId = 'a0000000-0000-4000-8000-000000000077'
  const applicationPath = `/search/records/application/${applicationId}`
  const reflectionPath = `/home/applications/${applicationId}/interviews/${EVENT_ID}/reflection`
  const start = '2026-12-10T14:05:00+00:00'
  const note = 'Nachfrage zum Dienstplan · préciser le lieu · 保留原文'
  const { recordReads, unexpected } = await openSearch({ page, context, baseURL }, {
    results: [RESULTS[1]], linkedCard: CARD, applicationPath, reflectionPath,
    eventFields: [{ label: 'Kind', value: 'interview' }, { label: 'Starts at', value: start },
      { label: 'Ends at', value: 'Not set' }, { label: 'Status', value: 'Scheduled' }, { label: 'Job', value: JOB_TITLE }],
    eventDetail: { interview: { application_id: applicationId, has_saved_reflection: true } },
    readReflection: scoped => scoped.fulfill({ json: { application_id: applicationId, event_id: EVENT_ID, text: note, revision: 1 } }),
    readApplication: scoped => scoped.fulfill({ json: {
      type: 'application', id: applicationId, title: JOB_TITLE, source: 'Home', card_key: CARD_KEY, card_missing: false,
      fields: [{ label: 'Applied on', value: '2026-11-18' }, { label: 'Status', value: 'interviewing' }],
    } }),
  })
  await page.locator('.app-shell__language').selectOption('fr')
  const input = page.getByRole('combobox', { name: 'Rechercher des offres et activités', exact: true })
  await page.keyboard.press('Control+k')
  await input.fill('entretien')
  await expect(page.getByRole('listbox', { name: 'Résultats de recherche' }).getByRole('option')).toHaveCount(1)
  await input.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Résultat de recherche', exact: true })
  await expect(dialog.getByRole('heading', { name: EVENT_TITLE, exact: true })).toBeVisible()
  await expect(dialog.getByText('Type d’événement', { exact: true })).toBeVisible()
  await expect(dialog.locator(`time[datetime="${start}"]`)).toHaveText(/10 déc\. 2026/)
  await expect(dialog.getByText('Non définie', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Prévu', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Consulter le bilan enregistré' }).press('Enter')
  const reflection = dialog.getByRole('region', { name: 'Bilan d’entretien enregistré' })
  await expect(reflection.getByText(note, { exact: true })).toBeVisible()
  const original = reflection.getByRole('button', { name: 'Ouvrir la candidature d’origine', exact: true })
  await original.press('Enter')
  await expect(dialog.getByRole('heading', { name: JOB_TITLE, exact: true })).toBeVisible()
  await expect(dialog.locator('time[datetime="2026-11-18"]')).toHaveText('18 nov. 2026')
  await expect(dialog.getByText('En entretien', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Revenir à l’entretien', exact: true }).press('Enter')
  await expect(original).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('button', { name: 'Consulter le bilan enregistré' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('entretien')
  expect(recordReads).toEqual([EVENT_PATH, reflectionPath, applicationPath])
  expect(unexpected).toEqual([])
})

test('Workspace search reverses a close without leaving the hidden panel interactive', async ({ page, context, baseURL }) => {
  const { input, searches, unexpected } = await openSearch({ page, context, baseURL })
  const panel = page.locator('.global-search__panel')
  const region = page.getByRole('region', { name: 'Local search' })
  await expect(region).toBeVisible()
  await expect(panel).toHaveCSS('opacity', '1')
  expect(await panel.evaluate(element => parseFloat(getComputedStyle(element).transitionDuration))).toBeGreaterThan(0)

  await page.keyboard.press('Escape')
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  await expect(panel).toHaveAttribute('inert', '')
  await expect(region).toHaveCount(0)
  await page.keyboard.press('ArrowDown')
  await expect(input).toHaveAttribute('aria-expanded', 'true')
  await expect(region).toBeVisible()
  await expect(input).toBeFocused()
  await expect(panel).toHaveCSS('opacity', '1')

  await page.keyboard.press('Escape')
  await expect(panel).toHaveCSS('visibility', 'hidden')
  expect(searches).toEqual([])
  expect(unexpected).toEqual([])
})

test('Workspace search opens and closes immediately with reduced motion', async ({ page, context, baseURL }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { input, searches, unexpected } = await openSearch({ page, context, baseURL })
  const panel = page.locator('.global-search__panel')
  await expect(panel).toHaveCSS('transition-property', 'none')
  await expect(panel).toHaveCSS('opacity', '1')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCSS('visibility', 'hidden')
  await expect(input).toBeFocused()
  expect(searches).toEqual([])
  expect(unexpected).toEqual([])
})

test('Workspace search reveals only new or changed results when more results arrive', async ({ page, context, baseURL }) => {
  const added = { ...RESULTS[0], title: 'Weitere Stelle mit Schwerpunkt Verkehrsplanung',
    target: { kind: 'task', id: 'a0000000-0000-4000-8000-000000000003' } }
  const changedSnippet = 'Aktualisierte Rückfragen zur Tarifbindung'
  const { input, searches, unexpected } = await openSearch({ page, context, baseURL }, {
    results: query => query === 'first' ? RESULTS : query === 'expanded' ? [...RESULTS, added] :
      [{ ...RESULTS[0], snippet: changedSnippet }, RESULTS[1], added],
  })
  await page.evaluate(() => {
    window.resultArrivals = []
    document.addEventListener('animationstart', event => {
      if (event.animationName === 'information-enter' && event.target.matches('.global-search__panel li')) {
        window.resultArrivals.push(event.target.querySelector('strong')?.textContent)
      }
    })
  })
  const readArrivals = () => page.evaluate(() => window.resultArrivals.splice(0))
  const list = page.getByRole('listbox', { name: 'Search results' })
  await input.fill('first')
  await expect(list.getByRole('option')).toHaveCount(2)
  await expect.poll(() => page.evaluate(() => [...window.resultArrivals])).toEqual([TASK_TITLE, EVENT_TITLE])
  await readArrivals()

  await input.fill('expanded')
  await expect(list.getByRole('option')).toHaveCount(3)
  await expect(list.locator('[data-result-arrival]')).toHaveText(new RegExp(added.title))
  await expect.poll(() => page.evaluate(() => [...window.resultArrivals])).toEqual([added.title])
  await readArrivals()

  await input.fill('updated')
  await expect(list.getByText(changedSnippet, { exact: true })).toBeVisible()
  await expect(list.locator('[data-result-arrival]')).toHaveText(new RegExp(TASK_TITLE))
  await expect.poll(() => page.evaluate(() => [...window.resultArrivals])).toEqual([TASK_TITLE])
  expect(searches).toEqual(['first', 'expanded', 'updated'])
  expect(unexpected).toEqual([])
})

async function openEventResult(page) {
  await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(2)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
}

async function observeRecordTransitions(page) {
  await page.evaluate(() => {
    const transitions = []
    window.recordTransitions = transitions
    document.addEventListener('transitionrun', event => {
      if (event.target instanceof HTMLDialogElement && event.target.matches('.search-record') && event.propertyName === 'opacity') {
        transitions.push({ pseudoElement: event.pseudoElement, open: event.target.open })
      }
    })
  })
  return () => page.evaluate(() => window.recordTransitions.splice(0))
}

test('Workspace search record dialog animates its panel and backdrop in both directions', async ({ page, context, baseURL }) => {
  const { input, searches, unexpected } = await openSearch({ page, context, baseURL })
  const readTransitions = await observeRecordTransitions(page)
  const dialog = page.locator('dialog.search-record')
  const transitions = [
    { pseudoElement: '', open: true },
    { pseudoElement: '::backdrop', open: true },
  ]

  await page.keyboard.type('gespräch')
  await openEventResult(page)
  await expect(dialog.getByRole('heading', { name: EVENT_TITLE })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Close record' })).toBeFocused()
  await expect(dialog).toHaveCSS('opacity', '1')
  expect(await readTransitions()).toEqual(expect.arrayContaining(transitions))

  await dialog.getByRole('button', { name: 'Close record' }).click()
  await expect(dialog).toHaveCount(0)
  expect(await readTransitions()).toEqual(expect.arrayContaining(transitions))
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  expect(searches).toEqual(['gespräch'])
  expect(unexpected).toEqual([])
})

test('Workspace search record dialog tolerates repeated early Escape and reopens on request', async ({ page, context, baseURL }) => {
  const { input, searches, unexpected } = await openSearch({ page, context, baseURL })
  const dialog = page.locator('dialog.search-record')
  await page.keyboard.type('gespräch')
  await openEventResult(page)
  await expect(dialog).toHaveAttribute('open', '')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('aria-expanded', 'false')

  // Advance past the query debounce to detect an accidental request on focus restoration.
  await page.waitForTimeout(300)
  expect(searches).toEqual(['gespräch'])
  await page.keyboard.press('ArrowDown')
  await openEventResult(page)
  await expect(dialog.getByRole('heading', { name: EVENT_TITLE })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  expect(searches).toEqual(['gespräch', 'gespräch'])
  expect(unexpected).toEqual([])
})

test('Workspace search record dialog opens and closes without transitions with reduced motion', async ({ page, context, baseURL }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { input, searches, unexpected } = await openSearch({ page, context, baseURL })
  const readTransitions = await observeRecordTransitions(page)
  const dialog = page.locator('dialog.search-record')
  await page.keyboard.type('gespräch')
  await openEventResult(page)
  await expect(dialog.getByRole('heading', { name: EVENT_TITLE })).toBeVisible()
  await expect(dialog).toHaveCSS('opacity', '1')
  expect(await readTransitions()).toEqual([])

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await readTransitions()).toEqual([])
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  expect(searches).toEqual(['gespräch'])
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`Workspace search Card and posting info share interruptible motion at ${width}×1000`, async ({ page, context, baseURL }) => {
    const reduced = width === 900
    await page.setViewportSize({ width, height: 1000 })
    if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' })
    const result = { type: 'job', source: 'Card library', title: JOB_TITLE, snippet: 'Datenanalyse',
      target: { kind: 'card', id: CARD_KEY }, card_missing: false }
    const { input, searches, recordReads, unexpected } = await openSearch({ page, context, baseURL }, { card: CARD, results: [result] })
    await page.evaluate(() => {
      window.cardMotionEvents = []
      document.addEventListener('transitionrun', event => {
        if (event.target instanceof HTMLDialogElement && event.target.matches('.posting-card-details') && event.propertyName === 'opacity') {
          window.cardMotionEvents.push(event.pseudoElement || 'surface')
        }
        if (event.target.id === 'posting-card-details-posting-info' && event.propertyName === 'grid-template-rows') {
          window.cardMotionEvents.push('height')
        }
      })
      document.addEventListener('animationstart', event => {
        if (event.animationName === 'information-enter' && event.target.closest('#posting-card-details-posting-info')) {
          window.cardMotionEvents.push('field')
        }
      })
    })
    const readMotion = () => page.evaluate(() => [...window.cardMotionEvents])
    const card = page.locator('dialog.posting-card-details')
    const info = card.getByRole('button', { name: 'Posting info', exact: true })
    const fields = card.locator('#posting-card-details-posting-info')
    const list = page.getByRole('listbox', { name: 'Search results' })
    await page.keyboard.type('werkstudent')
    await expect(list.getByRole('option')).toHaveCount(1)
    await expect(list).toHaveClass('information-reveal')
    await page.keyboard.press('Enter')
    await expect(card).toBeFocused()
    await expect(card).toHaveCSS('opacity', '1')
    if (reduced) await expect(card).toHaveCSS('transition-property', 'none')
    else await expect.poll(readMotion).toEqual(expect.arrayContaining(['surface', '::backdrop']))
    const entered = (await readMotion()).filter(event => event === 'surface').length

    await info.press('Enter')
    await expect(info).toHaveAttribute('aria-expanded', 'true')
    await expect(fields).not.toHaveAttribute('inert', '')
    const readHeight = () => fields.evaluate(element => element.getBoundingClientRect().height)
    await expect.poll(readHeight).toBeGreaterThan(100)
    if (!reduced) await expect.poll(async () => (await readMotion()).filter(event => event === 'field')).toHaveLength(4)
    await info.press('Enter')
    await expect(fields).toHaveAttribute('inert', '')
    await info.press('Enter')
    await expect(info).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(readHeight).toBeGreaterThan(100)
    await info.press('Enter')
    await expect.poll(readHeight).toBe(0)
    if (reduced) expect(await readMotion()).toEqual([])
    else {
      expect(await readMotion()).toContain('height')
      expect((await readMotion()).filter(event => event === 'field')).toHaveLength(4)
    }

    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    await expect(input).toBeFocused()
    if (!reduced) await expect.poll(async () => (await readMotion()).filter(event => event === 'surface').length).toBeGreaterThan(entered)
    await page.keyboard.press('ArrowDown')
    await expect(list.getByRole('option')).toHaveCount(1)
    await expect(list).not.toHaveClass('information-reveal')
    await page.keyboard.press('Enter')
    await expect(card).toBeFocused()
    await expect(card).toHaveCSS('opacity', '1')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    await expect(input).toBeFocused()
    expect(searches).toEqual(['werkstudent', 'werkstudent'])
    expect([...new Set(recordReads)]).toEqual([CARD_PATH])
    expect(unexpected).toEqual([])
  })
}

test('Workspace search returns focus through the linked job and record dialogs', async ({ page, context, baseURL }) => {
  const { input, searches, recordReads, unexpected } = await openSearch(
    { page, context, baseURL }, { linkedCard: CARD },
  )
  const record = page.getByRole('dialog', { name: 'Search record' })
  const linkedJob = record.getByRole('button', { name: 'Open linked job' })
  const card = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: CARD.posting.identity.position_title.value }) })

  await page.keyboard.type('gespräch')
  await openEventResult(page)
  await expect(record.getByRole('heading', { name: EVENT_TITLE })).toBeVisible()
  await expect(record.getByRole('button', { name: 'Close record' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(linkedJob).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(card).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(card).toHaveCount(0)
  await expect(record.getByRole('heading', { name: EVENT_TITLE })).toBeVisible()
  await expect(linkedJob).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(record).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  // Wait past the debounce so a focus-triggered search would have been sent.
  await page.waitForTimeout(300)
  expect(searches).toEqual(['gespräch'])
  expect([...new Set(recordReads)]).toEqual([EVENT_PATH, `/posting/card/${CARD.card_key}`])
  expect(unexpected).toEqual([])
})

function syntheticSavedMatch(reason, evidence, quote) {
  const inputs = { fingerprint: 'demo-saved-match-inputs', posting_revision: 'demo-posting-revision', profile_revision: 2, goal_revision: 0, rule_revision: 'rules-1' }
  const savedAt = '2026-10-14T10:20:00Z'
  const posting = structuredClone(CARD.posting)
  posting.requirements.source.excerpts = [quote]
  const group = { group_id: 'demo-analytics', dimension: 'capability', importance: 'required' }
  return {
    stale: false, stale_reasons: [], current_inputs: inputs,
    match: {
      match_id: 'a0000000-0000-4000-8000-000000000081', card_key: CARD_KEY, version: 1, revision: 2,
      created_at: savedAt, updated_at: savedAt, mode: 'local_review', inputs, posting_snapshot: posting, goal_snapshot: null,
      profile_snapshot: { profile_id: 'a0000000-0000-4000-8000-000000000082', revision: 2, confirmed_at: savedAt,
        evidence: [{ evidence_id: 'demo-profile-evidence', kind: 'experience', label: 'Verkehrsdatenanalyse', description: evidence }] },
      groups: [{ ...group, label: 'kommunale Datenanalyse', item_rule: 'all_of', targets: [
        { target_id: 'demo-target', label: 'Datenanalyse im Nahverkehr', is_example: false, posting_available: true, constraint_id: null, category: 'experience' },
      ] }],
      judgments: [{ judgment_id: 'demo-judgment', target_id: 'demo-target', status: 'met', reason,
        evidence: [{ kind: 'profile', entry_id: 'demo-profile-evidence' }], confirmed_importance: null, confirmed_at: savedAt }],
      summary: { groups: [{ ...group, status: 'met' }], qualification_warnings: [], capability_gaps: [], preference_conflicts: [],
        evidence_coverage: { total: 1, linked: 1, unknown: 0, explicitly_not_applicable: 0 } },
    },
  }
}

for (const width of [1440, 900]) {
  test(`Workspace search reads a saved match from a ${width === 900 ? 'linked record' : 'direct Card'} at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const reason = 'Bestätigte Erfahrungen in der Schienenverkehrsentwicklung und fachbereichsübergreifenden Fahrplananalyse (DEMO)'
    const evidence = 'Projektbericht zur Auswertung barrierefreier Fahrgastinformationssysteme für regionale Verkehrsverbünde und kommunale Mobilitätsdienstleister (DEMO)'
    const quote = 'Erfahrung mit regionaler Fahrplananalyse und verständlicher Aufbereitung kommunaler Verkehrsdaten erforderlich (DEMO)'
    const company = 'Kommunaler Verkehrsverbund mit beschränkter Haftung (DEMO)'
    const match = syntheticSavedMatch(reason, evidence, quote)
    const query = tablet ? 'gespräch' : 'werkstudent'
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) {
        diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
      }
    })
    const { input, searches, recordReads, matchReads, unexpected } = await openSearch({ page, context, baseURL }, {
      card: CARD,
      linkedCard: tablet ? CARD : null,
      eventFields: [{ label: 'Kind', value: 'Interview' }, { label: 'Job', value: JOB_TITLE }, { label: 'Company', value: company }],
      results: tablet ? RESULTS : [{ type: 'job', source: 'Card library', title: 'Werkstudent für Verkehrsplanung (DEMO)',
        snippet: 'Kommunale Verkehrsdatenanalyse', target: { kind: 'card', id: CARD_KEY }, card_missing: false }],
      readMatch: (route, attempt) => {
        if (tablet && attempt === 1) return route.fulfill({ status: 503, json: { detail: 'Synthetic review read unavailable' } })
        if (tablet && attempt === 3) return route.fulfill({ status: 404, json: { detail: 'match.card_not_found' } })
        return route.fulfill({ json: match })
      },
    })
    await page.keyboard.type(query)
    const record = page.getByRole('dialog', { name: 'Search record', exact: true })
    const retainedHeading = record.getByRole('heading', { name: EVENT_TITLE, exact: true })
    const linked = record.getByRole('button', { name: 'Open linked job', exact: true })
    if (tablet) {
      await openEventResult(page)
      await expect(retainedHeading).toBeVisible()
      await expect(record.getByText(JOB_TITLE, { exact: true })).toBeVisible()
      await expect(record.getByText(company, { exact: true })).toBeVisible()
      await expect(record.getByRole('button', { name: 'Close record', exact: true })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(linked).toBeFocused()
      await page.keyboard.press('Enter')
    } else {
      await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
      await page.keyboard.press('Enter')
    }
    const cardTitle = page.getByRole('heading', { name: JOB_TITLE, exact: true })
    const card = page.getByRole('dialog').filter({ has: cardTitle })
    const trigger = card.getByRole('button', { name: 'View saved match', exact: true })
    await expect(trigger).toBeEnabled()
    await expect(cardTitle).toBeVisible()
    expect([...new Set(recordReads)]).toEqual(tablet ? [EVENT_PATH, CARD_PATH] : [CARD_PATH])
    const openingReads = [...recordReads]
    expect(matchReads).toEqual([])

    await trigger.press('Enter')
    const panel = card.getByRole('region', { name: 'Saved match review', exact: true })
    const read = panel.getByRole('button', { name: 'Read saved review', exact: true })
    await expect(panel.getByRole('heading', { name: 'Saved match review', exact: true })).toBeFocused()
    if (tablet) {
      await expect(panel.getByRole('alert')).toHaveText('Could not load this local review. Try reading again or close to continue with the Card.')
      await expect(read).toBeEnabled()
      expect(matchReads).toEqual([MATCH_PATH])
      await read.press('Enter')
    }
    await expect(panel.getByText(/^Inputs current at last read\./)).toBeVisible()
    const group = panel.locator('summary').filter({ hasText: 'Abilities · kommunale Datenanalyse' })
    await group.press('Enter')
    const historicallyConfirmed = panel.getByText(`Verkehrsdatenanalyse — ${evidence}`, { exact: true })
    await expect(historicallyConfirmed).toBeVisible()
    await expect(panel.getByText(`User-confirmed judgment — ${reason}`, { exact: true })).toBeVisible()
    await panel.getByText('Posting source context (snapshot)', { exact: true }).press('Enter')
    await expect(panel.getByText(quote, { exact: true })).toBeVisible()
    await expect(card.getByRole('button', { name: /^(Edit card|Plan follow-up|Record application|Start local review|Review current inputs|Re-evaluate current inputs|Confirm or correct .+|Save judgment)$/ })).toHaveCount(0)
    if (tablet) {
      await read.press('Enter')
      await expect(panel.getByText(/^This job was deleted\. The saved review reflects earlier inputs\./)).toBeVisible()
      await expect(historicallyConfirmed).toBeVisible()
      await expect(read).toHaveAttribute('aria-disabled', 'true')
      await expect(panel.getByText(/^Inputs current at last read\./)).toHaveCount(0)
    }
    await historicallyConfirmed.scrollIntoViewIfNeeded()
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('search-saved-match-evidence.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(trigger).toBeFocused()
    if (tablet) await expect(trigger).toHaveAttribute('aria-disabled', 'true')
    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    if (tablet) {
      await expect(retainedHeading).toBeFocused()
      await expect(record.getByText('Linked job deleted. The saved record is still available.', { exact: true })).toBeVisible()
      await expect(record.getByText('Interview', { exact: true })).toBeVisible()
      for (const field of ['Job', JOB_TITLE, 'Company', company]) {
        await expect(record.getByText(field, { exact: true })).toHaveCount(0)
      }
      await expect(linked).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('search-retained-record.png'), animations: 'disabled' })
      await page.keyboard.press('Escape')
      await expect(record).toHaveCount(0)
    }
    await expect(input).toBeFocused()
    await expect(input).toHaveValue(query)
    await expect(input).toHaveAttribute('aria-expanded', 'false')
    await page.waitForTimeout(300)
    expect(searches).toEqual([query])
    expect(recordReads).toEqual(openingReads)
    expect(matchReads).toEqual(Array(tablet ? 3 : 1).fill(MATCH_PATH))
    expect(unexpected).toEqual([])
    expect(diagnostics.length).toBeLessThanOrEqual(tablet ? 2 : 0)
    for (const diagnostic of diagnostics) {
      expect(diagnostic).toEqual({ type: 'error', url: `${API}${MATCH_PATH}`, text: expect.stringMatching(/404|503/) })
    }
  })
}

test('NS-15 Search reopens the exact saved interview preparation on demand', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const applicationId = 'a0000000-0000-4000-8000-000000000041'
  const preparationPath = `/home/applications/${applicationId}/interviews/${EVENT_ID}/preparation`
  const preparationText = '  Rückfragen zur Arbeitszeit (DEMO).\nMögliche Lösungen aus der zweiten Runde.  '
  const refreshed = 'Neue Fragen zum Vertragsumfang (DEMO).'
  const reads = []
  let finishThirdRead
  const thirdRead = new Promise(resolve => { finishThirdRead = resolve })
  const { input, unexpected } = await openSearch({ page, context, baseURL }, {
    results: [RESULTS[1]], linkedCard: CARD, eventDetail: {
      card_missing: true, interview: { application_id: applicationId, has_saved_reflection: true, has_saved_preparation: true },
    },
    readHome: async (route, path) => {
      if (path !== preparationPath) return false
      reads.push(path)
      const attempt = reads.length
      if (attempt === 3) await thirdRead
      await route.fulfill({ json: {
        application_id: applicationId, event_id: attempt === 1 ? TASK_ID : EVENT_ID,
        text: attempt === 1 ? 'Wrong event preparation' : attempt === 4 ? refreshed : preparationText,
        revision: attempt === 4 ? 3 : 2,
      } }).catch(error => { if (attempt !== 3) throw error })
      return true
    },
  })
  await input.fill('gespräch')
  await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
  await input.press('Enter')
  const record = page.getByRole('dialog', { name: 'Search record', exact: true })
  const view = record.getByRole('button', { name: 'View saved preparation', exact: true })
  await expect(view).toBeVisible()
  expect(reads).toEqual([])
  await view.press('Enter')
  const preparation = record.getByRole('region', { name: 'Saved interview preparation', exact: true })
  await expect(preparation.getByRole('alert')).toHaveText('Could not read the saved preparation.')
  await expect(preparation.getByText('Wrong event preparation')).toHaveCount(0)
  await preparation.getByRole('button', { name: 'Retry preparation', exact: true }).press('Enter')
  await expect(preparation.getByText(/Rückfragen zur Arbeitszeit/)).toBeVisible()
  expect(await preparation.locator('p').textContent()).toBe(preparationText)
  await expect(record.getByRole('button', { name: 'View saved reflection', exact: true })).toBeVisible()
  await expect(record.getByRole('button', { name: 'Open original application', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(view).toBeFocused()
  await view.press('Enter')
  try {
    await expect.poll(() => reads.length).toBe(3)
    await expect(preparation.getByRole('status')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(view).toBeFocused()
  } finally {
    finishThirdRead()
  }
  await expect(preparation).toHaveCount(0)
  await view.press('Enter')
  await expect(preparation.getByText(refreshed)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(view).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(input).toBeFocused()
  expect(reads).toEqual(Array(4).fill(preparationPath))
  expect(unexpected).toEqual([])
})

test('NS-15 saved preparation moves following controls through intermediate heights', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const applicationId = 'a0000000-0000-4000-8000-000000000041'
  const preparationPath = `/home/applications/${applicationId}/interviews/${EVENT_ID}/preparation`
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push(error.message))
  let release
  const heldRead = new Promise(resolve => { release = resolve })
  const { input, unexpected } = await openSearch({ page, context, baseURL }, {
    results: [RESULTS[1]], linkedCard: CARD, eventDetail: {
      interview: { application_id: applicationId, has_saved_reflection: true, has_saved_preparation: true },
    },
    readHome: async (route, path) => {
      if (path !== preparationPath) return false
      await heldRead
      await route.fulfill({ json: { application_id: applicationId, event_id: EVENT_ID, text: 'Saved preparation', revision: 1 } })
      return true
    },
  })
  await input.fill('gespräch')
  await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
  await input.press('Enter')
  const record = page.getByRole('dialog', { name: 'Search record', exact: true })
  await expect(record.getByRole('button', { name: 'View saved preparation', exact: true })).toBeVisible()
  try {
    const gap = await record.evaluate(async dialog => {
      const buttons = [...dialog.querySelectorAll('button')]
      const preparation = buttons.find(button => button.textContent === 'View saved preparation')
      const reflection = buttons.find(button => button.textContent === 'View saved reflection')
      const distance = () => reflection.getBoundingClientRect().top - preparation.getBoundingClientRect().bottom
      const closed = distance()
      preparation.click()
      for (let frame = 0; frame < 20; frame++) {
        await new Promise(resolve => requestAnimationFrame(resolve))
        const animation = preparation.nextElementSibling?.getAnimations().find(value => value.playState === 'running')
        if (!animation) continue
        const duration = Number(animation.effect.getTiming().duration)
        animation.pause()
        animation.currentTime = duration / 2
        const middle = distance()
        animation.currentTime = duration - 1
        const open = distance()
        animation.finish()
        return { closed, middle, open }
      }
      return null
    })
    expect(gap).not.toBeNull()
    expect(gap.middle).toBeGreaterThan(gap.closed + 5)
    expect(gap.open).toBeGreaterThan(gap.middle + 5)
  } finally {
    release()
  }
  await expect(record.getByText('Saved preparation', { exact: true })).toBeVisible()
  expect(diagnostics).toEqual([])
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`Search opens the exact original application from an interview and its saved reflection at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const applicationId = 'a0000000-0000-4000-8000-000000000041'
    const unrelatedCard = 'c0000000-0000-4000-8000-0000000000c2'
    const applicationPath = `/search/records/application/${applicationId}`
    const reflectionPath = `/home/applications/${applicationId}/interviews/${EVENT_ID}/reflection`
    const reflectionText = '  Rückfragen für die nächste Runde vorbereiten (DEMO).\nPrüfung von Arbeitsort und Vertragsumfang.  '
    let applicationReady = false
    let reflectionAttempts = 0
    const { input, searches, recordReads, unexpected } = await openSearch({ page, context, baseURL }, {
      results: [RESULTS[1]], linkedCard: CARD, eventDetail: {
        card_missing: width === 900, interview: { application_id: applicationId, has_saved_reflection: true },
      },
      applicationPath, reflectionPath,
      readApplication: route => {
        if (!applicationReady && width === 900) {
          return route.fulfill({ status: 404, json: { detail: 'search.not_found' } })
        }
        return route.fulfill({ json: {
          type: 'application', id: applicationId, title: width === 900 ? 'Deleted job' : JOB_TITLE,
          source: 'Home', card_key: applicationReady ? CARD_KEY : unrelatedCard, card_missing: width === 900,
          fields: [{ label: 'Applied on', value: '2026-11-18' }, { label: 'Status', value: 'interviewing' }],
        } })
      },
      readReflection: route => {
        reflectionAttempts++
        if (reflectionAttempts === 1) {
          return route.fulfill({ json: { application_id: applicationId, event_id: unrelatedCard, text: 'Wrong scope', revision: 3 } })
        }
        return route.fulfill({ json: { application_id: applicationId, event_id: EVENT_ID, text: reflectionText, revision: 3 } })
      },
    })

    await input.fill('gespräch')
    await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
    await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).not.toContainText('Rückfragen für die nächste Runde')
    await input.press('Enter')
    const record = page.getByRole('dialog', { name: 'Search record', exact: true })
    await expect(record.getByRole('heading', { name: EVENT_TITLE, exact: true })).toBeVisible()
    expect([...new Set(recordReads)]).toEqual([EVENT_PATH])
    const original = record.getByRole('button', { name: 'Open original application', exact: true })
    await original.press('Enter')
    const back = record.getByRole('button', { name: 'Back to interview', exact: true })
    await expect(record.getByRole('alert')).toContainText(width === 900
      ? 'The original application is no longer available'
      : 'Could not open the original application')
    await expect(record.locator('time[datetime="2026-11-18"]')).toHaveCount(0)
    applicationReady = true
    const retry = record.getByRole('button', { name: 'Retry opening record', exact: true })
    await retry.focus()
    await page.keyboard.press('Enter')
    await expect(record.locator('time[datetime="2026-11-18"]')).toHaveText('18 Nov 2026')
    await expect(back).toBeFocused()
    await expect(record.getByText('Interviewing', { exact: true })).toBeVisible()
    await back.press('Enter')
    await expect(original).toBeFocused()

    const viewReflection = record.getByRole('button', { name: 'View saved reflection', exact: true })
    await viewReflection.press('Enter')
    const reflection = record.getByRole('region', { name: 'Saved interview reflection', exact: true })
    await expect(reflection.getByRole('heading')).toBeFocused()
    await expect(reflection.getByRole('alert')).toHaveText('Could not read the saved reflection.')
    await expect(reflection.getByText('Wrong scope', { exact: true })).toHaveCount(0)
    await reflection.getByRole('button', { name: 'Retry reflection', exact: true }).press('Enter')
    await expect(reflection.getByText(/Prüfung von Arbeitsort/)).toBeVisible()
    expect(await reflection.locator('.search-record__reflection-text').textContent()).toBe(reflectionText)

    const reflectionOriginal = reflection.getByRole('button', { name: 'Open original application', exact: true })
    await reflectionOriginal.press('Enter')
    await expect(record.locator('time[datetime="2026-11-18"]')).toHaveText('18 Nov 2026')
    await expect(back).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(reflectionOriginal).toBeFocused()
    await expect(reflection.getByText(/Prüfung von Arbeitsort/)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(reflection).toHaveCount(0)
    await expect(viewReflection).toBeFocused()
    await expect(record.getByRole('heading', { name: EVENT_TITLE, exact: true })).toBeVisible()
    if (width === 900) {
      await expect(record.getByText(/Linked job deleted/)).toBeVisible()
      await expect(record.getByRole('button', { name: 'Open linked job', exact: true })).toHaveCount(0)
    }
    await page.keyboard.press('Escape')
    await expect(record).toHaveCount(0)
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('gespräch')
    expect(searches).toEqual(['gespräch'])
    expect(recordReads.filter((path, index) => path !== recordReads[index - 1])).toEqual([EVENT_PATH, applicationPath, reflectionPath, applicationPath])
    expect(reflectionAttempts).toBe(2)
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`Search retains the interview after its linked job disappears below it at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const tablet = width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const applicationId = 'a0000000-0000-4000-8000-000000000042'
    const wrongCard = 'c0000000-0000-4000-8000-0000000000c2'
    const company = 'Verkehrsverbund für klimafreundliche Regionalentwicklung (DEMO)'
    const note = 'Aufgaben zur regionalen Fahrgastinformation und Verkehrsentwicklung (DEMO)'
    const applicationPath = `/search/records/application/${applicationId}`
    const reflectionPath = `/home/applications/${applicationId}/interviews/${EVENT_ID}/reflection`
    const currentJobFields = [{ label: 'Job', value: JOB_TITLE }, { label: 'Company', value: company }]
    let exactApplication = tablet
    const { input, searches, recordReads, matchReads, unexpected } = await openSearch({ page, context, baseURL }, {
      results: [RESULTS[1]], linkedCard: CARD, eventFields: [{ label: 'Kind', value: 'interview' }, ...currentJobFields],
      eventDetail: { interview: { application_id: applicationId, has_saved_reflection: true } },
      applicationPath, reflectionPath,
      readApplication: route => route.fulfill({ json: {
        id: applicationId, type: 'application', title: tablet ? JOB_TITLE : 'Deleted job', source: 'Home',
        card_key: exactApplication ? CARD_KEY : wrongCard, card_missing: !tablet,
        fields: [{ label: 'Applied on', value: '2026-11-18' }, ...(tablet ? currentJobFields : [])],
      } }),
      readReflection: route => route.fulfill({ json: { application_id: applicationId, event_id: EVENT_ID, text: note, revision: 3 } }),
      readMatch: route => route.fulfill({ status: 404, json: { detail: 'match.card_not_found' } }),
    })
    await input.fill('gespräch')
    await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
    await input.press('Enter')
    const record = page.getByRole('dialog', { name: 'Search record', exact: true })
    const interviewHeading = record.getByRole('heading', { name: EVENT_TITLE, exact: true })
    const linkedJob = record.getByRole('button', { name: 'Open linked job', exact: true })
    await expect(interviewHeading).toBeVisible()
    await expect(record.getByText(company, { exact: true })).toBeVisible()
    await expect(linkedJob).toBeVisible()
    await record.getByRole('button', { name: 'View saved reflection', exact: true }).press('Enter')
    const reflection = record.getByRole('region', { name: 'Saved interview reflection', exact: true })
    await expect(reflection.getByText(note, { exact: true })).toBeVisible()
    const original = reflection.getByRole('button', { name: 'Open original application', exact: true })
    const back = record.getByRole('button', { name: 'Back to interview', exact: true })
    const missing = record.getByText(/^Linked job deleted\./)
    if (!tablet) {
      await original.press('Enter')
      await expect(record.getByRole('alert')).toHaveText('Could not open the original application.')
      await back.press('Enter')
      await expect(original).toBeFocused()
      await expect(linkedJob).toBeVisible()
      await expect(record.getByText(company, { exact: true })).toBeVisible()
      await expect(missing).toHaveCount(0)
      exactApplication = true
    }

    await original.press('Enter')
    await expect(record.locator('time[datetime="2026-11-18"]')).toHaveText('18 Nov 2026')
    if (tablet) {
      await linkedJob.press('Enter')
      const card = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: JOB_TITLE, exact: true }) })
      await card.getByRole('button', { name: 'View saved match', exact: true }).press('Enter')
      await expect(card.getByText('This job is no longer available.', { exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await expect(record.getByRole('heading', { name: 'Deleted job', exact: true })).toBeFocused()
      await expect(linkedJob).toHaveCount(0)
    }
    await expect(missing).toBeVisible()
    const beforeReturn = [...recordReads]
    await back.press('Enter')
    await expect(interviewHeading).toBeVisible()
    await expect(original).toBeFocused()
    await expect(reflection.getByText(note, { exact: true })).toBeVisible()
    await expect(missing).toBeVisible()
    for (const stale of ['Job', JOB_TITLE, 'Company', company]) {
      await expect(record.getByText(stale, { exact: true })).toHaveCount(0)
    }
    await expect(linkedJob).toHaveCount(0)
    expect(recordReads).toEqual(beforeReturn)
    expect(matchReads).toEqual(tablet ? [MATCH_PATH] : [])
    expect(searches).toEqual(['gespräch'])
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`Search continues into the exact Home application materials and assessment at ${width}×1000`, async ({ page, context, baseURL }) => {
    const tablet = width === 900
    await page.setViewportSize({ width, height: 1000 })
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.clock.setFixedTime(new Date('2026-11-29T18:00:00Z'))
    const applicationId = 'a0000000-0000-4000-8000-000000000042'
    const decoyId = 'a0000000-0000-4000-8000-000000000043'
    const decoyCard = 'c0000000-0000-4000-8000-0000000000c2'
    const applicationPath = `/search/records/application/${applicationId}`
    const materialPath = `/home/applications/${applicationId}/materials`
    const assessmentPath = `/home/applications/${applicationId}/assessment`
    const cv = 'Lebenslauf für Eisenbahnentwicklung · Original (DEMO)'
    const materialText = 'Eingereichte Fassung für die Bewerbung im Regionalverkehr (DEMO)'
    const match = syntheticSavedMatch('Auswertung bestätigt (DEMO)', 'Beleg (DEMO)', 'Fahrplandaten prüfen (DEMO)').match
    const record = {
      application_id: applicationId, card_key: CARD_KEY, status: 'applied', applied_on: '2026-10-18',
      created_at: '2026-10-20T10:00:00Z', updated_at: '2026-10-20T10:00:00Z', cv_version: cv, has_cv_text: true,
      assessment: { match_id: match.match_id, revision: match.revision },
    }
    const overview = {
      today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
      upcoming: { tasks: [], events: [] },
      your_search: { active: 2, awaiting_reply: 2, interviews: 0 },
      applications: [
        { record: { ...record, application_id: decoyId, card_key: decoyCard, applied_on: '2026-11-28' }, card_title: JOB_TITLE, card_missing: false },
        { record, card_title: tablet ? null : JOB_TITLE, card_missing: tablet },
      ],
      recent_jobs: [], recent_activity: [],
      ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
    }
    let appReply = 'normal'
    let overviewReply = 'normal'
    const homeReads = []
    let unblockApplication
    let unblockHome
    let holdApplication
    let holdHome
    const { input, searches, searchScopes, unexpected } = await openSearch({ page, context, baseURL }, {
      results: [RESULTS[1]], linkedCard: CARD,
      eventDetail: { interview: { application_id: applicationId, has_saved_reflection: false }, card_missing: tablet },
      nativeHomeWorkspace: !tablet,
      applicationPath,
      readApplication: async route => {
        const reply = appReply
        if (reply === 'hold') await holdApplication
        await route.fulfill({ json: {
          id: reply === 'wrong' ? decoyId : applicationId, type: 'application', title: tablet ? 'Deleted job' : JOB_TITLE, source: 'Home',
          card_key: CARD_KEY, card_missing: tablet,
          fields: [{ label: 'Applied on', value: record.applied_on }, { label: 'Status', value: record.status }],
        } }).catch(() => {})
      },
      readHome: async (route, path) => {
        homeReads.push(path)
        if (path === '/home/activity') await route.fulfill({ json: { events: [], recording_started_at: null } })
        else if (path === '/home/overview') {
          if (overviewReply === 'error') await route.fulfill({ status: 503, json: { detail: 'Temporary Home failure (DEMO)' } })
          else {
            if (overviewReply === 'hold') await holdHome
            await route.fulfill({ json: overview })
          }
        } else if (path === materialPath) await route.fulfill({ json: {
          application_id: applicationId, cv_version: cv, cv_text: materialText, cover_letter_version: null, cover_letter_text: null,
        } })
        else if (path === assessmentPath) await route.fulfill({ json: match })
        else return false
        return true
      },
    })
    const homeButton = page.getByRole('navigation', { name: 'Main navigation', exact: true }).getByRole('button', { name: 'Home', exact: true })
    const main = page.getByRole('main')
    const target = main.locator(`[data-home-record="application:${applicationId}"]`)
    const task = main.getByRole('textbox', { name: 'Task title', exact: true })
    if (!tablet) {
      await homeButton.press('Enter')
      await main.getByText('Applications (2)', { exact: true }).press('Enter')
      await main.getByRole('combobox', { name: 'Application date range', exact: true }).selectOption('30')
      await expect(target).toBeHidden()
      await task.fill('Ungespeicherte Erinnerung (DEMO)')
    }
    await input.fill('gespräch')
    await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
    await input.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Search record', exact: true })
    const original = dialog.getByRole('button', { name: 'Open original application', exact: true })
    await original.press('Enter')
    await expect(dialog.locator(`time[datetime="${record.applied_on}"]`)).toBeVisible()
    const openHomeApplication = dialog.getByRole('button', { name: 'Open application in Home', exact: true })
    if (tablet) {
      holdApplication = new Promise(resolve => { unblockApplication = resolve })
      appReply = 'hold'
      await openHomeApplication.press('Enter')
      await expect(dialog.getByText('Checking original application…', { exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(original).toBeFocused()
      appReply = 'normal'
      unblockApplication()
      await expect(main.getByRole('heading', { name: 'Import posting', exact: true })).toBeVisible()
      await original.press('Enter')
      await expect(dialog.locator(`time[datetime="${record.applied_on}"]`)).toBeVisible()
    } else {
      appReply = 'wrong'
      await openHomeApplication.press('Enter')
      await expect(dialog.getByRole('alert')).toHaveText('Could not open the original application in Home.')
      await expect(openHomeApplication).toBeFocused()
      await expect(target).toBeHidden()
    }

    holdApplication = new Promise(resolve => { unblockApplication = resolve })
    holdHome = new Promise(resolve => { unblockHome = resolve })
    appReply = 'hold'
    overviewReply = tablet ? 'error' : 'hold'
    await openHomeApplication.press('Enter')
    await expect(dialog.getByText('Checking original application…', { exact: true })).toBeVisible()
    await expect(openHomeApplication).toBeFocused()
    expect(homeReads).not.toContain(materialPath)
    expect(homeReads).not.toContain(assessmentPath)
    appReply = 'normal'
    unblockApplication()
    await expect(dialog).toHaveCount(0)
    if (tablet) {
      const retry = main.getByRole('button', { name: 'Retry Home', exact: true })
      await expect(retry).toBeFocused()
      await expect(retry).toBeEnabled()
      overviewReply = 'hold'
      await page.keyboard.press('Enter')
      await expect(retry).toHaveAttribute('aria-disabled', 'true')
      await homeButton.focus()
    } else {
      await expect(page.getByRole('button', { name: 'Refresh UI', exact: true })).toHaveAttribute('aria-disabled', 'true')
      await expect(target).toBeHidden()
    }
    overviewReply = 'normal'
    unblockHome()
    await expect(target).toBeVisible()
    if (tablet) await expect(homeButton).toBeFocused()
    else {
      await expect(target.getByRole('button', { name: 'View application activity', exact: true })).toBeFocused()
      await expect(task).toHaveValue('Ungespeicherte Erinnerung (DEMO)')
    }
    await target.getByRole('button', { name: 'View material versions', exact: true }).press('Enter')
    await expect(target.getByRole('region', { name: 'Saved material versions', exact: true })).toContainText(materialText)
    await target.getByRole('button', { name: 'View attached assessment', exact: true }).press('Enter')
    await expect(target.getByRole('region', { name: 'Assessment attached to this application', exact: true })).toContainText('Review 1, saved revision 2')
    expect(homeReads.filter(path => path.endsWith('/materials') || path.endsWith('/assessment'))).toEqual([materialPath, assessmentPath])
    expect(searches).toEqual(['gespräch'])
    expect(searchScopes).toEqual([tablet ? undefined : SEARCH_FILE])
    expect(unexpected).toEqual([])
  })

  for (const editTarget of [true, false]) {
    test(`R047-02 Search focuses the exact Home application with ${editTarget ? 'its own' : 'another'} status draft at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 })
      if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
      const applicationId = 'a0000000-0000-4000-8000-000000000072'
      const otherId = 'a0000000-0000-4000-8000-000000000073'
      const applicationPath = `/search/records/application/${applicationId}`
      const record = {
        application_id: applicationId, card_key: CARD_KEY, status: 'applied', applied_on: '2026-10-18',
        created_at: '2026-10-20T10:00:00Z', updated_at: '2026-10-20T10:00:00Z',
      }
      const overview = {
        today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
        upcoming: { tasks: [], events: [] },
        your_search: { active: 2, awaiting_reply: 2, interviews: 0 },
        applications: [
          { record: { ...record, application_id: otherId, card_key: 'c0000000-0000-4000-8000-0000000000c2' },
            card_title: JOB_TITLE, card_missing: false },
          { record, card_title: JOB_TITLE, card_missing: false },
        ],
        recent_jobs: [], recent_activity: [],
        ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
      }
      const homeReads = []
      const diagnostics = []
      page.on('pageerror', error => diagnostics.push(error.message))
      page.on('console', message => { if (['warning', 'error'].includes(message.type())) diagnostics.push(message.text()) })
      const { input, searches, searchScopes, recordReads, unexpected } = await openSearch({ page, context, baseURL }, {
        results: [RESULTS[1]], linkedCard: CARD,
        eventDetail: { interview: { application_id: applicationId, has_saved_reflection: false } },
        nativeHomeWorkspace: true,
        applicationPath, readApplication: route => route.fulfill({ json: {
          id: applicationId, type: 'application', title: JOB_TITLE, source: 'Home', card_key: CARD_KEY,
          card_missing: false, fields: [{ label: 'Applied on', value: record.applied_on }],
        } }),
        readHome: async (route, path) => {
          if (path === '/home/overview') await route.fulfill({ json: overview })
          else if (path === '/home/activity') await route.fulfill({ json: { events: [], recording_started_at: null } })
          else return false
          homeReads.push(path)
          return true
        },
      })
      await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Home', exact: true }).press('Enter')
      const main = page.getByRole('main')
      await main.getByText('Applications (2)', { exact: true }).press('Enter')
      const target = main.locator(`[data-home-record="application:${applicationId}"]`)
      const other = main.locator(`[data-home-record="application:${otherId}"]`)
      const editing = editTarget ? target : other
      await editing.getByRole('button', { name: 'Change status', exact: true }).press('Enter')
      const status = editing.getByRole('combobox', { name: 'Status', exact: true })
      await status.selectOption('offer')
      const save = editing.getByRole('button', { name: 'Save status', exact: true })
      await expect(save).toBeEnabled()
      const beforeOverviewReads = homeReads.filter(path => path === '/home/overview').length

      await input.fill('gespräch')
      await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
      await input.press('Enter')
      const dialog = page.getByRole('dialog', { name: 'Search record', exact: true })
      await dialog.getByRole('button', { name: 'Open original application', exact: true }).press('Enter')
      await expect(dialog.locator(`time[datetime="${record.applied_on}"]`)).toBeVisible()
      await dialog.getByRole('button', { name: 'Open application in Home', exact: true }).press('Enter')
      await expect(dialog).toHaveCount(0)
      await expect.poll(() => homeReads.filter(path => path === '/home/overview').length).toBe(beforeOverviewReads + 1)
      await expect(status).toHaveValue('offer')
      await expect(save).toBeEnabled()
      const destination = editTarget ? target.getByText(JOB_TITLE, { exact: true })
        : target.getByRole('button', { name: 'View application activity', exact: true })
      await testInfo.attach('destination focus', {
        body: await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ''), contentType: 'text/plain',
      })
      await expect(destination).toBeFocused()
      await expect(destination).toBeInViewport()
      await page.screenshot({ path: testInfo.outputPath('home-application-return.png'), animations: 'disabled' })
      expect(searches).toEqual(['gespräch'])
      expect(searchScopes).toEqual([SEARCH_FILE])
      expect([...new Set(recordReads)]).toEqual([EVENT_PATH, applicationPath])
      expect(unexpected).toEqual([])
      expect(diagnostics).toEqual([])
    })
  }

  test(`Search removes a confirmed missing job after Back at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const company = 'Regionalverkehrsverbund (DEMO)'
    let missing = width === 900
    let heldCardRead
    let notifyCardReadStarted
    const { input, searches, recordReads, unexpected } = await openSearch({ page, context, baseURL }, {
      results: [RESULTS[1]], linkedCard: CARD,
      eventFields: [{ label: 'Kind', value: 'interview' }, { label: 'Job', value: JOB_TITLE }, { label: 'Company', value: company }],
      readCard: async route => {
        const held = heldCardRead
        if (held) {
          notifyCardReadStarted()
          await held
        }
        await route.fulfill({ status: missing ? 404 : 503, json: { detail: missing ? 'Posting card not found' : 'Synthetic linked job read' } })
          .catch(error => { if (!held) throw error })
      },
    })
    await input.fill('gespräch')
    await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
    await input.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Search record', exact: true })
    const job = dialog.getByRole('button', { name: 'Open linked job', exact: true })
    const event = dialog.getByRole('heading', { name: EVENT_TITLE, exact: true })
    if (!missing) {
      await job.press('Enter')
      await expect(dialog.getByRole('alert')).toContainText('could not be opened')
      await page.keyboard.press('Escape')
      await expect(job).toBeFocused()
      await expect(dialog.getByText(company, { exact: true })).toBeVisible()
      missing = true
      let releaseCardRead
      heldCardRead = new Promise(resolve => { releaseCardRead = resolve })
      const cardReadStarted = new Promise(resolve => { notifyCardReadStarted = resolve })
      await job.press('Enter')
      await cardReadStarted
      await page.keyboard.press('Escape')
      heldCardRead = undefined
      releaseCardRead()
      await expect(job).toBeFocused()
      await expect(dialog.getByText(company, { exact: true })).toBeVisible()
    }
    await job.press('Enter')
    await expect(dialog.getByRole('alert')).toContainText('no longer available')
    const readsBeforeReturn = [...recordReads]
    await page.keyboard.press('Escape')
    await expect(event).toBeFocused()
    await expect(dialog.getByText(/^Linked job deleted/)).toBeVisible()
    await expect(job).toHaveCount(0)
    await expect(dialog.getByText(company, { exact: true })).toHaveCount(0)
    await expect(dialog.getByText(JOB_TITLE, { exact: true })).toHaveCount(0)
    expect(recordReads).toEqual(readsBeforeReturn)
    expect(searches).toEqual(['gespräch'])
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`Search can retry Home after backing out of a linked Card at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const applicationId = 'a0000000-0000-4000-8000-000000000044'
    const applicationPath = `/search/records/application/${applicationId}`
    const record = {
      application_id: applicationId, card_key: CARD_KEY, status: 'applied', applied_on: '2026-11-18',
      created_at: '2026-11-18T10:00:00Z', updated_at: '2026-11-18T10:00:00Z',
    }
    const overview = {
      today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
      upcoming: { tasks: [], events: [] },
      your_search: { active: 1, awaiting_reply: 1, interviews: 0 },
      applications: [{ record, card_title: JOB_TITLE, card_missing: false }],
      recent_jobs: [], recent_activity: [],
      ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
    }
    let releaseRetired
    let releaseCurrent
    let finishRetired
    const retired = new Promise(resolve => { releaseRetired = resolve })
    const current = new Promise(resolve => { releaseCurrent = resolve })
    const retiredFinished = new Promise(resolve => { finishRetired = resolve })
    let verification
    const verifications = []
    const homeReads = []
    const { input, searches, unexpected } = await openSearch({ page, context, baseURL }, {
      results: [RESULTS[1]], linkedCard: CARD, applicationPath,
      eventDetail: { interview: { application_id: applicationId, has_saved_reflection: false } },
      readApplication: async route => {
        const pending = verification
        if (pending) {
          verifications.push(pending)
          await pending
        }
        await route.fulfill({ json: {
          id: applicationId, type: 'application', title: JOB_TITLE, source: 'Home', card_key: CARD_KEY, card_missing: false,
          fields: [{ label: 'Applied on', value: record.applied_on }],
        } }).catch(error => { if (pending !== retired) throw error })
        if (pending === retired) finishRetired()
      },
      readHome: async (route, path) => {
        if (path !== '/home/activity' && path !== '/home/overview') return false
        homeReads.push(path)
        await route.fulfill({ json: path === '/home/overview' ? overview : { events: [], recording_started_at: null } })
        return true
      },
    })
    await input.fill('gespräch')
    await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
    await input.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Search record', exact: true })
    await dialog.getByRole('button', { name: 'Open original application', exact: true }).press('Enter')
    await expect(dialog.locator(`time[datetime="${record.applied_on}"]`)).toBeVisible()
    const openHome = dialog.getByRole('button', { name: 'Open application in Home', exact: true })
    const linkedJob = dialog.getByRole('button', { name: 'Open linked job', exact: true })
    const checking = dialog.getByText('Checking original application…', { exact: true })
    verification = retired
    await openHome.press('Enter')
    await expect(checking).toBeVisible()
    await expect.poll(() => verifications.length).toBe(1)
    await linkedJob.press('Enter')
    await expect(page.getByRole('button', { name: 'View saved match', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(linkedJob).toBeFocused()
    await expect(checking).toHaveCount(0)
    await expect(openHome).toBeEnabled()
    verification = current
    await openHome.press('Enter')
    await expect.poll(() => verifications.length).toBe(2)
    releaseRetired()
    await retiredFinished
    await expect(checking).toBeVisible()
    await expect(openHome).toBeFocused()
    expect(homeReads).toEqual([])
    releaseCurrent()
    await expect(dialog).toHaveCount(0)
    const row = page.locator(`[data-home-record="application:${applicationId}"]`)
    await expect(row.getByRole('button', { name: 'View application activity', exact: true })).toBeFocused()
    expect(searches).toEqual(['gespräch'])
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R051-02 keeps a visible return in long saved interview notes at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const applicationId = 'a0000000-0000-4000-8000-000000000041'
    const noteRoute = `/home/applications/${applicationId}/interviews/${EVENT_ID}`
    const applicationPath = `/search/records/application/${applicationId}`
    const kinds = ['preparation', 'reflection']
    const reads = []
    const { input, recordReads, unexpected } = await openSearch({ page, context, baseURL }, {
      results: [RESULTS[1]], linkedCard: CARD, eventDetail: {
        interview: { application_id: applicationId, has_saved_reflection: true, has_saved_preparation: true },
      },
      applicationPath,
      readApplication: route => route.fulfill({ json: {
        type: 'application', id: applicationId, source: 'Home', title: 'Exact interview application',
        card_key: CARD_KEY, card_missing: false, fields: [{ label: 'Status', value: 'applied' }],
      } }),
      readHome: async (route, path) => {
        if (!kinds.some(kind => path === `${noteRoute}/${kind}`)) return false
        reads.push(path)
        if (reads.length === 1) {
          await route.fulfill({ status: 503, json: { detail: 'Synthetic temporary preparation failure' } })
          return true
        }
        const text = Array.from({ length: 84 }, (_, index) =>
          `Abschnitt ${index + 1}: Rückfragen zur praktischen Arbeitszeit und Zuständigkeit klären.`).join('\n')
        await route.fulfill({ json: { application_id: applicationId, event_id: EVENT_ID, text, revision: 1 } })
        return true
      },
    })
    await input.fill('gespräch')
    await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option')).toHaveCount(1)
    await input.press('Enter')
    const record = page.getByRole('dialog', { name: 'Search record', exact: true })
    expect(reads).toEqual([])
    for (const kind of kinds) {
      const view = record.getByRole('button', { name: `View saved ${kind}`, exact: true })
      await view.press('Enter')
      const panel = record.getByRole('region', { name: `Saved interview ${kind}`, exact: true })
      const returnAction = record.getByRole('button', { name: `Back from ${kind} to interview`, exact: true })
      await expect(returnAction).toBeInViewport()
      if (kind === 'preparation') {
        await expect(panel.getByRole('alert')).toBeVisible()
        const retry = panel.getByRole('button', { name: 'Retry preparation', exact: true })
        if (width === 1440) {
          const sample = record.evaluate(async dialog => {
            for (let frame = 0; frame < 120; frame++) {
              await new Promise(resolve => requestAnimationFrame(resolve))
              const body = dialog.querySelector('.search-record__preparation-text')
              const animation = body?.closest('.information-height')?.getAnimations()
                .find(value => value.playState === 'running')
              if (!animation) continue
              animation.pause()
              animation.currentTime = Number(animation.effect.getTiming().duration) * 0.65
              dialog.scrollTop = dialog.scrollHeight
              const buttons = [...dialog.querySelectorAll('.search-record__header button')]
              const visible = buttons.every(button => {
                const rect = button.getBoundingClientRect()
                return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button') === button
              })
              const scroll = dialog.scrollTop
              animation.finish()
              return { visible, scroll }
            }
            return null
          })
          await retry.press('Enter')
          const duringReveal = await sample
          expect(duringReveal).not.toBeNull()
          expect(duringReveal.scroll).toBeGreaterThan(450)
          expect(duringReveal.visible).toBe(true)
        } else {
          await retry.press('Enter')
        }
      }
      await expect(panel.locator(`.search-record__${kind}-text`)).toContainText('Abschnitt 84')
      await record.evaluate(dialog => { dialog.scrollTop = dialog.scrollHeight })
      await expect(returnAction).toBeInViewport()
      const bounds = await returnAction.evaluate(button => {
        const rect = button.getBoundingClientRect()
        const modal = button.closest('dialog').getBoundingClientRect()
        const x = rect.x + rect.width / 2
        const y = rect.y + rect.height / 2
        return { x, y, height: rect.height, width: rect.width,
          withinDialog: rect.top >= modal.top && rect.bottom <= modal.bottom,
          hittable: document.elementFromPoint(x, y)?.closest('button') === button }
      })
      expect(bounds).toMatchObject({ withinDialog: true, hittable: true })
      await expect(record.getByRole('button', { name: 'Close record', exact: true })).toBeInViewport()
      expect(bounds.height).toBeGreaterThanOrEqual(44)
      expect(bounds.width).toBeGreaterThanOrEqual(44)
      await page.screenshot({ path: testInfo.outputPath(`long-${kind}-return.png`) })
      if (kind === 'reflection') {
        const original = panel.getByRole('button', { name: 'Open original application', exact: true })
        await original.press('Enter')
        await expect(record.getByRole('heading', { name: 'Exact interview application', exact: true })).toBeVisible()
        await record.getByRole('button', { name: 'Back to interview', exact: true }).press('Enter')
        await expect(original).toBeFocused()
        await expect(original).toBeInViewport()
        await expect(returnAction).toBeInViewport()
      }
      if (kind === 'preparation') await page.mouse.click(bounds.x, bounds.y)
      else await returnAction.press('Enter')
      await expect(view).toBeFocused()
      await expect(view).toBeInViewport()
      await expect(panel).toHaveCount(0)
      if (kind === 'reflection') {
        await view.press('Enter')
        await expect(panel.locator('.search-record__reflection-text')).toContainText('Abschnitt 84')
        await page.keyboard.press('Escape')
        await expect(view).toBeFocused()
        await expect(panel).toHaveCount(0)
      }
    }
    const preparationView = record.getByRole('button', { name: 'View saved preparation', exact: true })
    const reflectionView = record.getByRole('button', { name: 'View saved reflection', exact: true })
    await preparationView.press('Enter')
    await reflectionView.press('Enter')
    await expect(record.locator('.search-record__reflection-text')).toContainText('Abschnitt 84')
    await record.evaluate(dialog => { dialog.scrollTop = dialog.scrollHeight })
    const backFromPreparation = record.getByRole('button', { name: 'Back from preparation to interview', exact: true })
    const backFromReflection = record.getByRole('button', { name: 'Back from reflection to interview', exact: true })
    await expect(backFromPreparation).toBeInViewport()
    await expect(backFromReflection).toBeInViewport()
    await backFromPreparation.press('Escape')
    await expect(preparationView).toBeFocused()
    await expect(preparationView).toBeInViewport()
    await expect(record.locator('.search-record__reflection-text')).toContainText('Abschnitt 84')
    await backFromReflection.press('Enter')
    await expect(reflectionView).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(input).toBeFocused()
    expect(recordReads).toEqual([EVENT_PATH, applicationPath])
    expect(reads).toEqual(['preparation', ...kinds, 'reflection', ...kinds].map(kind => `${noteRoute}/${kind}`))
    expect(unexpected).toEqual([])
  })
}
