import { writeFile } from 'node:fs/promises'
import { expect, test as base } from '@playwright/test'
import { CARD, frameTargets, scrollOffsets, visibilityProblem } from './profile-matching.browser.test.mjs'

// Home shared-records behavior in the real App DOM, imported by
// settings-providers.browser.test.mjs (the only file Playwright discovers).
// Expected behavior comes from docs/home.md and decision D06397dc9, not from the
// placeholder screen. A small in-memory fake plays the SERVER: it keeps records and
// derives the projection the documented way, so these tests check what the real
// components send, refresh and display. Every other request fails closed. All content is
// synthetic DEMO data; a mocked browser run proves no real persistence or real backend.

const API = 'http://127.0.0.1:8000'
const SETTINGS = { user: { display_name: 'Demo Student' }, ai: { providers: [], tasks: [] } }
const VIEWPORTS = [{ width: 1440, height: 1000 }, { width: 900, height: 1000 }]
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const LONG_TITLE = 'Werkstudent (m/w/d) Datenanalyse, Reporting und Marktkommunikation für Netzentgeltabrechnung und Energiewirtschaft (DEMO)'
const LONG_COMPANY = 'Süddeutsche Energieversorgungs- und Netzinfrastrukturgesellschaft mit beschränkter Haftung (DEMO)'
const LONG_TASK = 'Bewerbungsunterlagen für die Werkstudentenstelle Netzentgeltabrechnung überarbeiten und Anschreiben abstimmen (DEMO)'
const LONG_EVENT = 'Vorstellungsgespräch Fachbereich Marktkommunikation und Regulierungsmanagement mit Geschäftsführung (DEMO)'
const SMALL_TITLE = 'Praktikum Softwareentwicklung (DEMO)'

// ------------------------------------------------------------------ local dates

const homeNow = new Date('2026-11-27T12:00:00.000Z')
const test = base.extend({
  timezoneId: 'UTC',
  page: async ({ page }, provide) => {
    await page.clock.setFixedTime(homeNow)
    await provide(page)
  },
})
const pad = (n) => String(n).padStart(2, '0')
const dayAt = (offset, hour = 12, minute = 0) => new Date(Date.UTC(
  homeNow.getUTCFullYear(), homeNow.getUTCMonth(), homeNow.getUTCDate() + offset, hour, minute,
))
const dateOf = (offset) => dayAt(offset).toISOString().slice(0, 10)
const localInput = (offset, hour, minute = 0) => `${dateOf(offset)}T${pad(hour)}:${pad(minute)}`
const iso = (offset, hour = 12, minute = 0) => dayAt(offset, hour, minute).toISOString()
const uuid = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function cardOf(n, title, company) {
  return {
    ...CARD, card_key: uuid(100 + n), import_key: uuid(200 + n), created_at: iso(-n, 9),
    posting: { ...CARD.posting, identity: { ...CARD.posting.identity,
      position_title: { value: title, origin: 'source' }, company_name: { value: company, origin: 'source' } } },
  }
}
const task = (n, title, extra = {}) => ({ task_id: uuid(n), title, due_on: null, created_at: iso(-3, 9), completed_at: null, ...extra })
const event = (n, title, kind, startsAt, extra = {}) => ({
  event_id: uuid(300 + n), title, kind, starts_at: startsAt, ends_at: null, card_key: null, cancelled: false, revision: 0, created_at: iso(-3, 9), ...extra,
})
const activity = (n, kind, at, subject, cardKey = null) => ({ event_id: uuid(400 + n), kind, occurred_at: at, subject_key: subject, card_key: cardKey })

// ------------------------------------------------------------ the fake server

// Rules follow docs/home.md "Overview and count definitions": today = undated/overdue/due-today
// open tasks, completed = completed inside the supplied day window, events are half-open
// windows, creation of a task is not an activity, completion/adjustment each count once.
function makeState(seed = {}) {
  const state = { calls: [], writes: [], unexpected: [], adjustments: 0, eventReceipts: new Map() }
  const now = () => homeNow.toISOString()
  state.load = ({ tasks = [], events = [], applications = [], activities = [], cards = [], providers = [] } = {}) => {
    Object.assign(state, {
      tasks: structuredClone(tasks), events: structuredClone(events), applications: structuredClone(applications),
      activities: structuredClone(activities), cards: structuredClone(cards), providers: structuredClone(providers),
    })
  }
  state.load(seed)
  const record = (kind, subject, cardKey = null) => {
    if (state.activities.some((a) => a.subject_key === subject)) return
    state.activities.push({ event_id: uuid(500 + state.activities.length), kind, occurred_at: now(), subject_key: subject, card_key: cardKey })
  }
  const missing = (key) => key !== null && !state.cards.some((c) => c.card_key === key)

  state.createTask = (body) => {
    const same = state.tasks.find((t) => t.task_id === body.task_id)
    if (same) return same.title === body.title && same.due_on === (body.due_on ?? null) ? { status: 200, json: same } : { status: 409, json: { detail: 'home.id_conflict' } }
    const created = { task_id: body.task_id, title: body.title, due_on: body.due_on ?? null, created_at: now(), completed_at: null }
    state.tasks.push(created)
    return { status: 201, json: created }
  }
  state.completeTask = (id) => {
    const found = state.tasks.find((t) => t.task_id === id)
    if (!found) return { status: 404, json: { detail: 'home.not_found' } }
    if (!found.completed_at) { found.completed_at = now(); record('task_completed', `task:${id}`) }
    return { status: 200, json: found }
  }
  state.createEvent = (body) => {
    const created = { event_id: body.event_id, title: body.title, kind: body.kind, starts_at: body.starts_at, ends_at: body.ends_at ?? null,
      card_key: body.card_key ?? null, cancelled: body.cancelled ?? false, revision: 0, created_at: now() }
    state.events.push(created)
    record('event_recorded', `event:${body.event_id}`, created.card_key)
    return { status: 201, json: created }
  }
  state.patchEvent = (id, { adjustment_id, expected_revision, ...changes }) => {
    const found = state.events.find((e) => e.event_id === id)
    if (!found) return { status: 404, json: { detail: 'home.not_found' } }
    if (expected_revision !== found.revision) return { status: 409, json: { detail: 'home.event_revision_conflict' } }
    Object.assign(found, changes, { revision: found.revision + 1 })
    state.eventReceipts.set(`${id}/${adjustment_id}`, { ...found })
    record('event_adjusted', `event:${id}:adjustment:${++state.adjustments}`, found.card_key)
    return { status: 200, json: found }
  }
  state.createApplication = (body) => {
    if (missing(body.card_key)) return { status: 404, json: { detail: 'home.card_not_found' } }
    if (state.applications.some((a) => a.card_key === body.card_key)) return { status: 409, json: { detail: 'home.application_exists' } }
    const created = { application_id: body.application_id, card_key: body.card_key, applied_on: body.applied_on,
      status: body.status ?? 'applied', created_at: now(), updated_at: now(),
      ...(body.cv_version === undefined ? {} : { cv_version: body.cv_version }),
      ...(body.cover_letter_version === undefined ? {} : { cover_letter_version: body.cover_letter_version }) }
    state.applications.push(created)
    record('application_recorded', `application:${body.application_id}`, body.card_key)
    return { status: 201, json: created }
  }
  state.patchApplication = (id, { status }) => {
    const found = state.applications.find((application) => application.application_id === id)
    if (!found) return { status: 404, json: { detail: 'home.not_found' } }
    if (found.status !== status) {
      Object.assign(found, { status, updated_at: now() })
      record('application_status_changed', `application_status_changed:${id}:${state.activities.length}`, found.card_key)
    }
    return { status: 200, json: found }
  }

  state.overview = (params) => {
    const today = params.get('today')
    const inside = (value, from, to) => Date.parse(value) >= Date.parse(params.get(from)) && Date.parse(value) < Date.parse(params.get(to))
    const view = (e) => ({ event: e, card_missing: missing(e.card_key) })
    const open = state.tasks.filter((t) => !t.completed_at)
    const live = state.events.filter((e) => !e.cancelled)
    const done = state.tasks.filter((t) => t.completed_at && inside(t.completed_at, 'day_start', 'day_end'))
    return {
      today: { tasks: open.filter((t) => !t.due_on || t.due_on <= today), completed_count: done.length, completed_tasks: done, events: live.filter((e) => inside(e.starts_at, 'day_start', 'day_end')).map(view) },
      upcoming: { events: live.filter((e) => inside(e.starts_at, 'day_start', 'upcoming_end')).map(view), tasks: open.filter((t) => t.due_on && t.due_on > today && t.due_on < dateOf(14)) },
      your_search: {
        active: state.applications.filter((a) => ['applied', 'interviewing'].includes(a.status)).length,
        awaiting_reply: state.applications.filter((a) => a.status === 'applied').length,
        interviews: live.filter((e) => e.kind === 'interview' && inside(e.starts_at, 'day_start', 'interviews_end')).length,
      },
      applications: [...state.applications].reverse().map((record_) => {
        const card = state.cards.find(({ card_key }) => card_key === record_.card_key)
        const title = card ? card.posting_alias || card.posting.identity.position_title?.value || 'Untitled job' : null
        return { record: record_, card_missing: !card, card_title: title }
      }),
      recent_jobs: [...state.cards].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5)
        .map((card) => ({ card, application: state.applications.find((a) => a.card_key === card.card_key) ?? null })),
      recent_activity: [...state.activities].reverse().slice(0, 10).map((e) => ({ event: e, card_missing: missing(e.card_key) })),
      ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: state.providers },
    }
  }
  state.activityData = () => ({
    events: state.activities,
    recording_started_at: state.activities.length ? state.activities.map((a) => a.occurred_at).sort()[0] : null,
  })
  return state
}

const respond = (route, result) => route.fulfill({ status: result.status, json: result.json })
const idOf = (request) => new URL(request.url()).pathname.split('/')[3]
const count = (state, key) => state.calls.filter((call) => call === key).length
const bodiesOf = (state, key) => state.writes.filter((write) => write.key === key).map((write) => write.body)

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

// `routes` replaces a default handler for one "METHOD /path" key; it receives `ok`, the
// default behavior, so a scenario can fail, delay or lose a response around a real write.
async function installHome({ context, baseURL, state, routes = {} }) {
  const defaults = {
    'GET /settings': (route) => route.fulfill({ json: SETTINGS }),
    'GET /profile': (route) => route.fulfill({ json: null }),
    'GET /goal': (route) => route.fulfill({ json: null }),
    'GET /posting/card': (route) => route.fulfill({ json: state.cards }),
    'GET /home/overview': (route, request) => route.fulfill({ json: state.overview(new URL(request.url()).searchParams) }),
    'GET /home/activity': (route) => route.fulfill({ json: state.activityData() }),
    'POST /home/tasks': (route, request) => respond(route, state.createTask(request.postDataJSON())),
    'POST /home/tasks/:id/complete': (route, request) => respond(route, state.completeTask(idOf(request))),
    'POST /home/events': (route, request) => respond(route, state.createEvent(request.postDataJSON())),
    'GET /home/events/:id': (route, request) => {
      const event = state.events.find(item => item.event_id === idOf(request))
      return respond(route, event ? { status: 200, json: event } : { status: 404, json: { detail: 'home.not_found' } })
    },
    'GET /home/events/:id/adjustments/:adjustment_id': (route, request) => {
      const adjustmentId = new URL(request.url()).pathname.split('/').at(-1)
      const receipt = state.eventReceipts.get(`${idOf(request)}/${adjustmentId}`)
      return respond(route, receipt ? { status: 200, json: receipt } : { status: 404, json: { detail: 'home.adjustment_not_found' } })
    },
    'PATCH /home/events/:id': (route, request) => respond(route, state.patchEvent(idOf(request), request.postDataJSON())),
    'POST /home/applications': (route, request) => respond(route, state.createApplication(request.postDataJSON())),
    'PATCH /home/applications/:id': (route, request) => respond(route, state.patchApplication(idOf(request), request.postDataJSON())),
  }
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === API) {
      const endpoint = url.pathname.replace(/^(\/home\/(?:tasks|events|applications))\/(?!workspace-create(?:\/|$))[^/]+/, '$1/:id')
        .replace(/^(\/home\/events\/:id\/adjustments)\/[^/]+$/, '$1/:adjustment_id')
        .replace(/^(\/home\/applications\/:id\/status-changes)\/[^/]+$/, '$1/:change_id')
      const key = `${request.method()} ${endpoint}`
      state.calls.push(key)
      if (request.method() !== 'GET') state.writes.push({ key, path: url.pathname, body: request.postDataJSON() })
      const handler = routes[key] ?? defaults[key]
      if (!handler) { state.unexpected.push(`${request.method()} ${url.pathname}`); await route.abort('blockedbyclient'); return }
      await handler(route, request, () => defaults[key](route, request))
    } else if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
      await route.continue()
    } else {
      state.unexpected.push(`${request.method()} ${request.url()}`)
      await route.abort('blockedbyclient')
    }
  })
  await context.routeWebSocket('**/*', (socket) => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') socket.connectToServer()
    else { state.unexpected.push(`WebSocket ${socket.url()}`); socket.close() }
  })
}

// ---------------------------------------------------------------- page helpers

const settle = (page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 250)))
const mainNavigation = (page) => page.getByRole('navigation', { name: 'Main navigation' })
const region = (page, name) => page.getByRole('region', { name, exact: true })
const heading = (page, name) => page.getByRole('heading', { name, level: 2, exact: true })
const overviewScroller = (page) => page.locator('.home-page__overview')
const taskForm = (page) => page.getByRole('form', { name: 'Add task' })
const taskList = (page) => page.getByRole('list', { name: "Today's tasks" })
const metric = (page, label) => page.locator('.home-page__metric').filter({ hasText: label }).locator('dd')
const completedSummary = (page) => page.locator('details.home-page__completed summary')
const heatDate = new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
const heatCell = (page, date, text) => page.locator(`rect[aria-label="${heatDate.format(new Date(date))}: ${text}"]`)

async function openHome(page, viewport) {
  if (viewport) await page.setViewportSize(viewport)
  // The App opens on Import posting; Home is reached through the main navigation.
  await page.goto('/')
  await mainNavigation(page).getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Demo Student')
}

// Anything in the personal overview that leaves its column, apart from the calendar's own
// intentionally scrollable strip. Why not a generic text-clipping engine: Home has no
// overflow:hidden text, so a box leaving the column is the real failure to catch.
function horizontalProblems(page) {
  return page.evaluate(() => {
    const root = document.querySelector('.home-page__overview')
    const box = root.getBoundingClientRect()
    const problems = []
    if (root.scrollWidth > root.clientWidth + 1) problems.push(`overview scrolls horizontally ${root.scrollWidth}>${root.clientWidth}`)
    for (const node of root.querySelectorAll('*')) {
      if (node.closest('.home-page__activity-scroll')) continue
      const rect = node.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      if (rect.right > box.right + 1 || rect.left < box.left - 1) {
        problems.push(`outside column: ${node.tagName.toLowerCase()}.${String(node.className).slice(0, 40)} "${(node.textContent ?? '').trim().slice(0, 40)}"`)
      }
    }
    return problems
  })
}

// Several records of every kind, long German text, one deleted Card reference. Expected counts
// in the tests derive from this table, not from the rendered page.
function seededRecords({ providers = [] } = {}) {
  const cardA = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const cardB = cardOf(2, SMALL_TITLE, 'Kleine Firma GmbH (DEMO)')
  const gone = uuid(999)
  return {
    cards: [cardA, cardB],
    tasks: [
      task(1, LONG_TASK, { due_on: dateOf(-1) }), task(2, 'Lebenslauf aktualisieren (DEMO)'), task(3, 'Referenzen sammeln (DEMO)'),
      task(4, 'Portfolio-Link prüfen (DEMO)', { due_on: dateOf(5) }),
      task(5, 'Erledigte Aufgabe (DEMO)', { completed_at: homeNow.toISOString() }),
    ],
    events: [
      event(1, LONG_EVENT, 'interview', iso(0, 23, 55)),
      event(2, 'Bewerbungsfrist Stadtwerke (DEMO)', 'deadline', iso(2, 10)),
      event(3, 'Abgesagter Termin (DEMO)', 'other', iso(1, 10), { cancelled: true }),
    ],
    applications: [
      { application_id: uuid(601), card_key: cardA.card_key, applied_on: dateOf(-1), status: 'applied', created_at: iso(-1, 9), updated_at: iso(-1, 9) },
      { application_id: uuid(602), card_key: gone, applied_on: dateOf(-1), status: 'interviewing', created_at: iso(-1, 10), updated_at: iso(-1, 10) },
    ],
    activities: [
      activity(1, 'card_saved', iso(-3, 9), 'card:1', cardA.card_key), activity(2, 'card_saved', iso(-2, 9), 'card:2', cardB.card_key),
      activity(3, 'application_recorded', iso(-1, 9), 'application:601', cardA.card_key),
      activity(4, 'application_recorded', iso(-1, 10), 'application:602', gone),
      activity(5, 'task_completed', homeNow.toISOString(), 'task:5'),
    ],
    providers,
  }
}

// ------------------------------------------------------------------- load states

test('Home keeps the verified Card when a newer projection has malformed compensation evidence', async ({ page, context, baseURL }) => {
  const [card] = seededRecords().cards
  const verified = { ...card, revision: 2, compensation_lineage: [] }
  const state = makeState({ cards: [verified] })
  const errors = []
  page.on('pageerror', failure => errors.push(failure.message))
  await installHome({ context, baseURL, state })
  await openHome(page)
  const recent = page.getByRole('list', { name: 'Recent saved jobs', exact: true })
  const savedTitle = verified.posting.identity.position_title.value
  await expect(recent.getByText(savedTitle, { exact: true })).toBeVisible()
  const refresh = page.getByRole('button', { name: 'Refresh UI', exact: true })
  for (const [index, malformed] of [{}, [null]].entries()) {
    const reads = count(state, 'GET /home/overview')
    state.cards[0] = { ...verified, revision: 3 + index, posting_alias: 'Unverified title', compensation_lineage: malformed }
    await refresh.press('Enter')
    await expect.poll(() => count(state, 'GET /home/overview')).toBe(reads + 1)
    await expect(refresh).toBeEnabled()
    await expect(recent.getByText(savedTitle, { exact: true })).toBeVisible()
    await expect(recent.getByText('Unverified title', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Could not load Home.', { exact: true })).toHaveCount(0)
  }
  expect(errors).toEqual([])
  expect(state.unexpected).toEqual([])
})

for (const viewport of VIEWPORTS) {
  test(`HF-TODAY Home reveals real records once and refreshes in place at ${viewport.width}x${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    const tablet = viewport.width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript(() => {
      window.homeArrivals = []
      window.homeExpansion = null
      window.homeRecordChanges = []
      const observeEntry = new MutationObserver(() => {
        const entry = document.querySelector('.home-page__records-entry')
        if (!entry) return
        observeEntry.disconnect()
        const expansion = entry.getAnimations().find(animation => animation.animationName === 'home-records-expand')
        if (!expansion) return
        // Sample the mounted CSS effect before the first paint, independent of animationstart delivery.
        const originalTime = expansion.currentTime
        const { duration } = expansion.effect.getComputedTiming()
        try {
          expansion.currentTime = 0
          const start = entry.getBoundingClientRect().height
          expansion.currentTime = duration / 2
          window.homeExpansion = { start, middle: entry.getBoundingClientRect().height }
        } finally {
          expansion.currentTime = originalTime
        }
      })
      observeEntry.observe(document, { childList: true, subtree: true })
      const animate = Element.prototype.animate
      Element.prototype.animate = function (frames, options) {
        const record = this.getAttribute('data-home-record')
        const section = this.matches('.information-height') ? this.closest('.home-page__schedule-columns > section')?.getAttribute('aria-labelledby') : undefined
        if (record || section || this.classList.contains('home-page__records-frame')) {
          window.homeRecordChanges.push({ record, section, delay: options.delay ?? 0, duration: options.duration, from: frames[0].height, to: frames[1].height })
        }
        return animate.call(this, frames, options)
      }
      document.addEventListener('animationstart', event => {
        if (!['home-records-expand', 'home-records-arrive'].includes(event.animationName)) return
        window.homeArrivals.push({ name: event.animationName, section: event.target.getAttribute('aria-labelledby') })
      })
    })
    const state = makeState(seededRecords())
    const releaseRefresh = deferred()
    let holdRefresh = false
    await installHome({ context, baseURL, state, routes: {
      'GET /home/overview': async (route, request, ok) => {
        if (holdRefresh) await releaseRefresh.promise
        return ok()
      },
    } })
    await openHome(page, viewport)
    const today = region(page, 'Today')
    const hero = today.locator('.home-page__featured-event')
    const overview = page.locator('.home-page__records-entry')
    const refresh = page.getByRole('button', { name: 'Refresh UI', exact: true })
    const gradient = 'linear-gradient(115deg, rgb(62, 62, 62), rgb(73, 73, 73))'
    await expect(hero).toContainText(LONG_EVENT)
    await expect(hero).toHaveCSS('background-image', gradient)
    await expect(overview).not.toHaveAttribute('data-arriving', 'true')
    await expect(refresh).toBeEnabled()
    await expect(refresh).toHaveText('')
    expect(await refresh.evaluate(element => element.getBoundingClientRect().left > element.closest('header').getBoundingClientRect().left)).toBe(true)
    const arrivals = await page.evaluate(() => window.homeArrivals)
    const expansion = await page.evaluate(() => window.homeExpansion)
    if (tablet) {
      expect(arrivals).toEqual([])
      expect(expansion).toBeNull()
    } else {
      expect(arrivals.filter(entry => entry.name === 'home-records-expand')).toHaveLength(1)
      expect(expansion).not.toBeNull()
      expect(expansion.start).toBeLessThan(expansion.middle)
      expect(expansion.middle).toBeLessThan((await overview.boundingBox()).height)
      expect(arrivals.filter(({ section }) => section).map(({ section }) => section)).toEqual([
        'home-today-title', 'home-upcoming-title', 'home-search-title', 'home-recent-jobs-title',
      ])
    }
    await page.screenshot({ path: testInfo.outputPath('home-today-occupied.png'), animations: 'disabled' })
    const title = taskForm(page).getByLabel('Task title', { exact: true })
    await title.fill('Termine für barrierefreie Verkehrsplanung abstimmen (DEMO)')
    const initialCalls = [...state.calls]
    holdRefresh = true
    try {
      await refresh.press('Enter')
      await expect(refresh).toHaveAttribute('aria-disabled', 'true')
      await expect(refresh).toBeFocused()
      await expect.poll(() => count(state, 'GET /home/overview')).toBe(initialCalls.filter(call => call === 'GET /home/overview').length + 1)
      await page.keyboard.press('Enter')
    } finally {
      holdRefresh = false
      releaseRefresh.resolve()
    }
    await expect(refresh).toBeEnabled()
    await expect(refresh).toBeFocused()
    await expect(title).toHaveValue('Termine für barrierefreie Verkehrsplanung abstimmen (DEMO)')
    await expect.poll(() => state.calls.slice(initialCalls.length).sort()).toEqual([
      'GET /home/activity', 'GET /home/overview', 'GET /settings',
    ])
    expect(await page.evaluate(() => window.homeArrivals)).toEqual(arrivals)
    expect(await page.evaluate(() => window.homeRecordChanges)).toEqual([])

    const newTask = task(9, 'Barrierefreie Nahverkehrsplanung nachbereiten (DEMO)')
    const newEvent = event(9, 'Fahrgastinformationssysteme besprechen (DEMO)', 'other', iso(3, 11))
    const previousRow = taskList(page).getByRole('listitem').filter({ hasText: LONG_TASK })
    const previousNode = await previousRow.elementHandle()
    state.tasks.push(newTask)
    state.events.push(newEvent)
    await page.keyboard.press('Enter')
    await expect(taskList(page)).toContainText(newTask.title)
    await expect(region(page, 'Upcoming')).toContainText(newEvent.title)
    await expect(refresh).toBeFocused()
    expect(await previousRow.evaluate((element, prior) => element === prior, previousNode)).toBe(true)
    await expect(title).toHaveValue('Termine für barrierefreie Verkehrsplanung abstimmen (DEMO)')
    const changes = () => page.evaluate(() => window.homeRecordChanges)
    if (tablet) expect(await changes()).toEqual([])
    else {
      await expect.poll(async () => (await changes()).length).toBe(4)
      const sampled = await changes()
      expect(sampled.map(({ duration }) => duration)).toEqual([150, 150, 150, 150])
      expect(sampled.filter(entry => entry.record).map(({ record, delay }) => ({ record, delay }))).toEqual([
        { record: `event:${newEvent.event_id}`, delay: 0 },
        { record: `task:${newTask.task_id}`, delay: 20 },
      ])
      const heights = sampled.filter(entry => !entry.record)
      expect(heights.map(entry => entry.section)).toEqual(['home-today-title', 'home-upcoming-title'])
      for (const height of heights) expect(Number.parseFloat(height.from)).toBeLessThan(Number.parseFloat(height.to))
    }
    const recordedChanges = await changes()
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    await history.locator(':scope > summary').press('Enter')
    await history.getByRole('combobox', { name: 'Application status', exact: true }).selectOption('interviewing')
    const beforeUnchangedRefresh = count(state, 'GET /home/overview')
    await refresh.press('Enter')
    await expect.poll(() => count(state, 'GET /home/overview')).toBe(beforeUnchangedRefresh + 1)
    await expect(refresh).toBeEnabled()
    await expect(history.getByRole('combobox', { name: 'Application status', exact: true })).toHaveValue('interviewing')
    expect(await changes()).toEqual(recordedChanges)

    state.load({})
    await page.keyboard.press('Enter')
    await expect(hero).toHaveText('No more events scheduled today. Add one in Upcoming.')
    await expect(hero).toHaveCSS('background-image', gradient)
    await expect(today.getByText('No pending tasks for today. Add your next step above.', { exact: true })).toBeVisible()
    await expect(taskForm(page).getByRole('button', { name: 'Add task', exact: true })).toBeEnabled()
    await expect(title).toHaveValue('Termine für barrierefreie Verkehrsplanung abstimmen (DEMO)')
    await expect(refresh).toBeFocused()
    expect(await horizontalProblems(page)).toEqual([])
    expect(await page.evaluate(() => window.homeArrivals)).toEqual(arrivals)
    const clearedChanges = await changes()
    expect(clearedChanges.slice(0, recordedChanges.length)).toEqual(recordedChanges)
    const exits = clearedChanges.slice(recordedChanges.length)
    if (tablet) expect(exits).toEqual([])
    else {
      expect(exits.map(({ record, section }) => ({ record, section }))).toEqual([
        { record: null, section: 'home-today-title' }, { record: null, section: 'home-upcoming-title' },
      ])
      for (const height of exits) expect(Number.parseFloat(height.from)).toBeGreaterThan(Number.parseFloat(height.to))
    }
    await page.screenshot({ path: testInfo.outputPath('home-today-empty.png'), animations: 'disabled' })
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
  })
}

for (const overviewFails of [false, true]) {
  test(`R045 Home blocks parallel manual refresh while Activity is outstanding (${overviewFails ? 'overview error' : 'overview loaded'})`, async ({ page, context, baseURL }) => {
    const state = makeState(seededRecords())
    let refreshGate
    const overviewRead = 'GET /home/overview'
    const activityRead = 'GET /home/activity'
    await installHome({ context, baseURL, state, routes: {
      [overviewRead]: (route, _request, ok) => overviewFails && refreshGate
        ? route.fulfill({ status: 500, json: { detail: 'DEMO outage' } }) : ok(),
      [activityRead]: async (_route, _request, ok) => {
        await refreshGate?.promise
        return ok()
      },
    } })
    await openHome(page, VIEWPORTS[0])
    const refresh = page.getByRole('button', { name: 'Refresh UI', exact: true })
    await expect(refresh).toBeEnabled()
    const initialReads = [count(state, overviewRead), count(state, activityRead)]
    const title = taskForm(page).getByLabel('Task title', { exact: true })
    await title.fill('Keep the synthetic Home draft')
    const gate = deferred()
    refreshGate = gate
    try {
      await refresh.press('Enter')
      await expect(page.getByText('Refreshing activity…', { exact: true })).toHaveCount(1)
      await expect.poll(() => count(state, activityRead)).toBe(initialReads[1] + 1)
      await expect(page.locator('.home-page__record-status')).toHaveAttribute('aria-busy', 'false')
      await expect(refresh).toBeDisabled()
      await expect(refresh).toBeFocused()
      await page.keyboard.press('Enter')
      if (overviewFails) {
        const retry = page.getByRole('button', { name: 'Retry Home', exact: true })
        await expect(retry).toBeDisabled()
        await retry.press('Enter')
        await expect(retry).toBeFocused()
      }
    } finally {
      refreshGate = undefined
      gate.resolve()
    }
    await expect(refresh).toBeEnabled()
    expect([count(state, overviewRead), count(state, activityRead)]).toEqual(initialReads.map(previous => previous + 1))
    await expect(title).toHaveValue('Keep the synthetic Home draft')
    const recover = overviewFails ? page.getByRole('button', { name: 'Retry Home', exact: true }) : refresh
    await recover.press('Enter')
    await expect(refresh).toBeEnabled()
    await expect(refresh).toBeFocused()
    await expect(page.locator('.home-page__load-error')).toHaveCount(0)
    expect([count(state, overviewRead), count(state, activityRead)]).toEqual(initialReads.map(previous => previous + 2))
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
  })
}

test('R045 Home keeps keyboard focus through a standalone Activity retry and focuses the recovered calendar', async ({ page, context, baseURL }) => {
  const state = makeState(seededRecords())
  const activityRead = 'GET /home/activity'
  let retryGate
  let fail = true
  await installHome({ context, baseURL, state, routes: {
    [activityRead]: async (route, _request, ok) => {
      await retryGate?.promise
      return fail ? route.fulfill({ status: 500, json: { detail: 'DEMO outage' } }) : ok()
    },
  } })
  await openHome(page, VIEWPORTS[1])
  const calendar = page.getByRole('region', { name: 'Activity calendar', exact: true }).locator('.home-page__activity-scroll')
  const retry = page.getByRole('button', { name: 'Retry activity', exact: true })
  const refresh = page.getByRole('button', { name: 'Refresh UI', exact: true })
  await expect(retry).toBeVisible()
  await expect(refresh).toBeEnabled()
  const initialReads = [count(state, 'GET /home/overview'), count(state, activityRead)]
  for (const retryFails of [true, false]) {
    fail = retryFails
    const gate = deferred()
    retryGate = gate
    try {
      await retry.press('Enter')
      await expect(retry).toBeDisabled()
      await expect(retry).toBeFocused()
      await expect(refresh).toBeDisabled()
      await expect(page.getByText('Refreshing activity…', { exact: true })).toHaveCount(1)
      await expect.poll(() => count(state, activityRead)).toBe(initialReads[1] + (retryFails ? 1 : 2))
      await page.keyboard.press('Enter')
    } finally {
      retryGate = undefined
      gate.resolve()
    }
    await expect(refresh).toBeEnabled()
    await expect(retryFails ? retry : calendar).toBeFocused()
  }
  await expect(calendar).toBeVisible()
  await expect(retry).toHaveCount(0)
  expect([count(state, 'GET /home/overview'), count(state, activityRead)]).toEqual([initialReads[0], initialReads[1] + 2])
  expect(state.writes).toEqual([])
  expect(state.unexpected).toEqual([])
})

test('HF-LOAD-ERR failed overview and activity reads show errors with Retry, never an empty state, then recover', async ({ page, context, baseURL }) => {
  const state = makeState()
  const firstRetry = deferred()
  const secondRetry = deferred()
  let retryGate
  let failing = true
  const outage = (route) => route.fulfill({ status: 500, json: { detail: 'DEMO outage' } })
  await installHome({ context, baseURL, state, routes: {
    'GET /home/overview': async (route, request, ok) => {
      if (failing) return outage(route)
      if (retryGate) await retryGate.promise
      return ok()
    },
    'GET /home/activity': (route, request, ok) => (failing ? outage(route) : ok()),
  } })
  await openHome(page, VIEWPORTS[0])

  const errors = page.locator('.home-page__load-error')
  await expect(errors).toHaveCount(2)
  await expect(errors.first()).toContainText('Could not load Home.')
  await expect(page.getByRole('button', { name: 'Retry Home', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry activity', exact: true })).toBeVisible()
  // A failed read is not "no records": no empty-state copy, no zero-valued cells, no entry form.
  for (const text of [/No pending tasks for today/, /No recent activity/, /No provider budget configured/, /No activity yet/, /No saved jobs yet/]) {
    await expect(page.getByText(text)).toHaveCount(0)
  }
  await expect(taskForm(page)).toHaveCount(0)
  await expect(page.locator('.home-page__summary')).toHaveCount(0)
  await expect(page.locator('rect[aria-label$="entries"]')).toHaveCount(0)

  failing = false
  retryGate = firstRetry
  const retry = page.getByRole('button', { name: 'Retry Home', exact: true })
  const refresh = page.getByRole('button', { name: 'Refresh UI', exact: true })
  try {
    await retry.press('Enter')
    await expect(retry).toHaveAttribute('aria-disabled', 'true')
    await expect(retry).toBeFocused()
  } finally {
    firstRetry.resolve()
  }
  await expect(taskForm(page)).toBeVisible()
  await expect(page.getByText(/No pending tasks for today/)).toBeVisible()
  await expect(errors).toHaveCount(0)
  await expect(refresh).toBeFocused()

  failing = true
  await page.keyboard.press('Enter')
  await expect(retry).toBeEnabled()
  failing = false
  retryGate = secondRetry
  const title = taskForm(page).getByLabel('Task title', { exact: true })
  try {
    await retry.press('Enter')
    await expect(retry).toHaveAttribute('aria-disabled', 'true')
    await title.fill(LONG_TASK)
    await expect(title).toBeFocused()
  } finally {
    secondRetry.resolve()
  }
  await expect(errors).toHaveCount(0)
  await expect(title).toBeFocused()
  await expect(title).toHaveValue(LONG_TASK)
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('HF-EMPTY a new user sees short explanations and entry points, unrecorded heatmap days and neutral zeros', async ({ page, context, baseURL }) => {
  const state = makeState()
  await installHome({ context, baseURL, state })
  await openHome(page, VIEWPORTS[0])

  await expect(page.getByRole('button', { name: 'Try a sample posting' })).toBeVisible()
  await expect(page.locator('.home-page__summary')).toHaveCount(0)
  await expect(taskForm(page).getByRole('button', { name: 'Add task', exact: true })).toBeVisible()
  await expect(region(page, 'Today').getByText(/No pending tasks for today/)).toBeVisible()
  await expect(completedSummary(page)).toHaveText('0 completed today')
  await expect(region(page, 'Upcoming').getByRole('button', { name: 'Add event' })).toBeVisible()
  await expect(region(page, 'Upcoming').getByText(/No events or deadlines/)).toBeVisible()
  await expect(region(page, 'Your search').getByRole('button', { name: 'Record application', exact: true })).toBeVisible()
  for (const label of ['Active applications', 'Awaiting reply', 'Interviews in next 7 days']) await expect(metric(page, label)).toHaveText('0')
  await expect(region(page, 'Recent jobs').getByText(/No saved jobs yet.*Import posting/)).toBeVisible()
  await expect(region(page, 'Recent activity').getByText(/No recent activity/)).toBeVisible()
  await expect(page.locator('section.home-page__usage').getByText('No provider budget configured.')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)

  // With no recorded operation there is no recording start: every elapsed day is "not recorded".
  await expect(page.getByText(/No activity yet/)).toBeVisible()
  await expect(heatCell(page, dateOf(0), 'No history')).toHaveCount(1)
  await expect(heatCell(page, `${homeNow.getUTCFullYear()}-01-01`, 'No history')).toHaveCount(1)
  await expect(page.locator('rect[aria-label$=": 0 entries"]')).toHaveCount(0)
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('HF-SEEDED many records with long German text render from server facts without overflow or covering', async ({ page, context, baseURL }) => {
  const state = makeState(seededRecords())
  await installHome({ context, baseURL, state })
  await openHome(page, VIEWPORTS[0])
  await expect(region(page, 'Today')).toBeVisible()

  // 3 open tasks today (overdue + 2 undated), 1 event today, 2 active applications.
  await expect(page.locator('.home-page__summary')).toHaveText(/\b3\b.*tasks?.*\b1\b.*events?.*\b2\b.*applications?/i)
  await expect(taskList(page).getByRole('listitem')).toContainText([LONG_TASK, 'Lebenslauf aktualisieren (DEMO)', 'Referenzen sammeln (DEMO)'])
  await expect(taskList(page).getByRole('listitem').first().getByText('Overdue · 26 Nov 2026')).toBeVisible()
  await expect(page.locator('.home-page__featured-event')).toContainText(LONG_EVENT)
  await expect(completedSummary(page)).toHaveText('1 completed today')
  await completedSummary(page).click()
  await expect(page.locator('details.home-page__completed li')).toHaveText('Erledigte Aufgabe (DEMO)')

  // Upcoming: today's event, the deadline in two days and the task due in five; cancelled event absent.
  await expect(page.getByRole('list', { name: 'Upcoming events and tasks' }).getByRole('listitem'))
    .toContainText([LONG_EVENT, 'Bewerbungsfrist Stadtwerke (DEMO)', 'Portfolio-Link prüfen (DEMO)'])
  await expect(page.getByText('Abgesagter Termin (DEMO)')).toHaveCount(0)

  await expect(metric(page, 'Active applications')).toHaveText('2')
  await expect(metric(page, 'Awaiting reply')).toHaveText('1')
  await expect(metric(page, 'Interviews in next 7 days')).toHaveText('1')

  const jobs = page.getByRole('list', { name: 'Recent saved jobs' }).getByRole('listitem')
  await expect(jobs).toHaveCount(2)
  await expect(jobs.nth(0)).toContainText(LONG_TITLE)
  await expect(jobs.nth(0)).toContainText('Application: applied')
  await expect(jobs.nth(0).getByRole('button', { name: 'Record application' })).toHaveCount(0)
  await expect(jobs.nth(1)).toContainText('Saved · No application')
  await expect(jobs.nth(1).getByRole('button', { name: 'Record application' })).toBeVisible()
  await page.locator('details.home-page__application-history > summary').click()
  await expect(page.locator('details.home-page__application-history > summary')).toHaveText('Applications (2)')
  await expect(page.locator('details.home-page__application-history li')).toContainText(['Job deleted · interviewing', `${LONG_TITLE} · applied`])

  await expect(region(page, 'Recent activity').getByRole('listitem'))
    .toContainText(['Task completed', 'Application recorded · Job deleted', 'Application recorded', 'Job saved', 'Job saved'])
  await expect(heatCell(page, dateOf(0), '1 entry')).toHaveCount(1)
  await expect(heatCell(page, `${homeNow.getUTCFullYear()}-01-01`, 'No history')).toHaveCount(1)

  // Long text wraps inside the column and stays uncovered at both required window sizes.
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport)
    await expect(region(page, 'Today')).toBeVisible()
    expect(await horizontalProblems(page), `${viewport.width}px: nothing may leave the column`).toEqual([])
    for (const [name, locator] of [
      ['long task row', taskList(page).getByRole('listitem').first()],
      ['long event card', page.locator('.home-page__featured-event')],
      ['long job row', jobs.first()],
    ]) {
      await locator.scrollIntoViewIfNeeded()
      expect(await visibilityProblem(locator), `${viewport.width}px ${name}`).toBeNull()
    }
  }
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

for (const viewport of VIEWPORTS) {
  test(`Home tasks and applications follow the selected language at ${viewport.width}px`, async ({ page, context, baseURL }) => {
    const state = makeState(seededRecords())
    await installHome({ context, baseURL, state })
    await openHome(page, viewport)
    await page.getByText('Applications (2)', { exact: true }).press('Enter')
    for (const [locale, addTask, taskTitle, search, applications, status, recent] of [
      ['en', 'Add task', 'Task title', 'Your search', 'Applications', 'Applied', 'Recent jobs'],
      ['zh-CN', '添加任务', '任务名称', '求职进度', '申请', '已投递', '近期岗位'],
      ['de', 'Aufgabe hinzufügen', 'Aufgabentitel', 'Deine Stellensuche', 'Bewerbungen', 'Beworben', 'Neueste Stellen'],
      ['fr', 'Ajouter la tâche', 'Intitulé de la tâche', 'Votre recherche', 'Candidatures', 'Envoyée', 'Offres récentes'],
    ]) {
      await page.locator('.app-shell__language').selectOption(locale)
      await expect(page.getByRole('form', { name: addTask }).getByLabel(taskTitle)).toBeVisible()
      const history = region(page, search)
      await expect(history.getByText(`${applications} (2)`, { exact: true })).toBeVisible()
      await expect(history.getByRole('search').locator('option[value="applied"]')).toHaveText(status)
      const date = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(dateOf(-1)))
      await expect(history.getByRole('listitem').filter({ hasText: LONG_TITLE }).locator('time')).toHaveText(date)
      await expect(region(page, recent).getByRole('button', { name: LONG_TITLE, exact: true })).toBeVisible()
    }
    expect(state.writes).toEqual([])
  })
}

// ------------------------------------------------------------------------ tasks

async function enterUncertainTask(page) {
  await openHome(page)
  const form = taskForm(page)
  const title = form.getByLabel('Task title')
  await title.fill(LONG_TASK)
  await form.getByRole('button', { name: 'Add task', exact: true }).press('Enter')
  await expect(form.getByRole('alert')).toContainText('Save outcome unknown')
  return {
    form, title,
    check: form.getByRole('button', { name: 'Refresh to check', exact: true }),
    retry: form.getByRole('button', { name: 'Retry same request', exact: true }),
  }
}

for (const action of ['Refresh to check', 'Refresh UI']) {
  test(`HF-RECOVERY a failed ${action} invalidates earlier retry permission`, async ({ page, context, baseURL }) => {
    const state = makeState()
    const readStarted = deferred()
    const release = deferred()
    let failRead = false
    await installHome({ context, baseURL, state, routes: {
      'POST /home/tasks': route => route.abort('failed'),
      'GET /home/overview': async (route, request, ok) => {
        if (!failRead) return ok()
        readStarted.resolve()
        await release.promise
        return route.fulfill({ status: 503, json: { detail: 'home.storage_unavailable' } })
      },
    } })
    const { form, title, check, retry } = await enterUncertainTask(page)
    const reads = count(state, 'GET /home/overview')
    await check.press('Enter')
    await expect(retry).toBeEnabled()
    await expect(form.getByRole('alert')).toContainText('does not confirm')
    failRead = true
    await page.getByRole('button', { name: action, exact: true }).press('Enter')
    await readStarted.promise
    try {
      await expect(form.getByText('does not confirm')).toHaveCount(0)
      if (action === 'Refresh UI') await expect(retry).toBeDisabled()
    } finally {
      release.resolve()
    }
    await expect(page.getByRole('button', { name: 'Retry Home', exact: true })).toBeEnabled()
    await expect(retry).toBeDisabled()
    await expect(check).toBeEnabled()
    await expect(title).toHaveValue(LONG_TASK)
    expect(count(state, 'GET /home/overview')).toBe(reads + 2)
    expect(state.writes).toHaveLength(1)
    expect(state.unexpected).toEqual([])
  })
}

test('HF-RECOVERY a superseded matching overview cannot clear the draft after midnight', async ({ page, context, baseURL }) => {
  const state = makeState()
  const oldReadStarted = deferred()
  const release = deferred()
  let failNewDay = true
  await installHome({ context, baseURL, state, routes: {
    'POST /home/tasks': (route, request) => {
      state.createTask(request.postDataJSON())
      return route.abort('failed')
    },
    'GET /home/overview': async (route, request, ok) => {
      if (!state.writes.length) return ok()
      const readDay = new URL(request.url()).searchParams.get('today')
      if (readDay === dateOf(0)) {
        oldReadStarted.resolve()
        await release.promise
      } else if (failNewDay) {
        return route.fulfill({ status: 503, json: { detail: 'home.storage_unavailable' } })
      }
      return ok()
    },
  } })
  const { form, title, check, retry } = await enterUncertainTask(page)
  await check.press('Enter')
  await oldReadStarted.promise
  try {
    await page.clock.setFixedTime(dayAt(1))
    await expect(page.getByRole('button', { name: 'Retry Home', exact: true })).toBeEnabled()
  } finally {
    release.resolve()
  }
  await expect(check).toBeEnabled()
  await expect(retry).toBeDisabled()
  await expect(title).toHaveValue(LONG_TASK)
  await expect(form.getByRole('status')).toHaveCount(0)
  await expect(form.getByRole('alert')).toContainText('A newer overview replaced this check')

  failNewDay = false
  await check.press('Enter')
  await expect(form.getByRole('status')).toHaveText('Saved record found after refresh.')
  await expect(title).toHaveValue('')
  expect(state.writes).toHaveLength(1)
  expect(state.unexpected).toEqual([])
})

test('HF-RECOVERY a newer overview revokes a readback waiting on Activity', async ({ page, context, baseURL }) => {
  const state = makeState()
  const activityStarted = deferred()
  const release = deferred()
  let overviewReads = 0
  let activityReads = 0
  await installHome({ context, baseURL, state, routes: {
    'POST /home/tasks': (route, request, ok) => state.writes.length === 1 ? route.abort('failed') : ok(),
    'GET /home/overview': (route, request, ok) => {
      if (state.writes.length && ++overviewReads === 2) {
        return route.fulfill({ status: 503, json: { detail: 'home.storage_unavailable' } })
      }
      return ok()
    },
    'GET /home/activity': async (route, request, ok) => {
      if (state.writes.length && ++activityReads === 1) {
        activityStarted.resolve()
        await release.promise
      }
      return ok()
    },
  } })
  const { form, title, check, retry } = await enterUncertainTask(page)
  await check.press('Enter')
  await activityStarted.promise
  try {
    await page.getByRole('button', { name: 'Refresh UI', exact: true }).press('Enter')
    await expect(page.getByRole('button', { name: 'Retry Home', exact: true })).toBeEnabled()
  } finally {
    release.resolve()
  }
  await expect(check).toBeEnabled()
  await expect(retry).toBeDisabled()
  await expect(title).toHaveValue(LONG_TASK)
  await expect(form.getByRole('alert')).toContainText('A newer overview replaced this check')
  expect(state.writes).toHaveLength(1)

  await check.press('Enter')
  await expect(retry).toBeEnabled()
  expect(state.writes).toHaveLength(1)
  await retry.press('Enter')
  await expect(taskList(page)).toContainText(LONG_TASK)
  const posted = bodiesOf(state, 'POST /home/tasks')
  expect(posted).toHaveLength(2)
  expect(posted[1]).toEqual(posted[0])
  expect(state.unexpected).toEqual([])
})

test('HF-TASK-ADD rejected, lost and duplicate task saves keep the draft, never auto-resend and leave the page still', async ({ page, context, baseURL }) => {
  const state = makeState({
    tasks: [task(1, 'Aufgabe eins (DEMO)'), task(2, 'Aufgabe zwei (DEMO)'), task(3, 'Aufgabe drei (DEMO)'), task(4, 'Aufgabe vier (DEMO)')],
    activities: [activity(1, 'card_saved', iso(-2, 9), 'card:1'), activity(2, 'task_completed', iso(-1, 9), 'task:9')],
  })
  const release = deferred()
  const SECOND = 'Zusätzliche Aufgabe (DEMO)'
  let attempts = 0
  await installHome({ context, baseURL, state, routes: {
    'POST /home/tasks': async (route, request, ok) => {
      const body = request.postDataJSON()
      if (body.title === SECOND) { await release.promise; return ok() }
      attempts += 1
      if (attempts === 1) return route.fulfill({ status: 422, json: { detail: 'DEMO rejection' } })
      if (attempts === 2) return route.abort('failed')
      return ok()
    },
  } })
  await openHome(page, { width: 900, height: 600 })
  const form = taskForm(page)
  const titleInput = form.getByLabel('Task title')
  const addButton = form.getByRole('button', { name: 'Add task', exact: true })
  const posts = () => bodiesOf(state, 'POST /home/tasks')
  await expect(taskList(page).getByRole('listitem')).toHaveCount(4)
  const activityRows = region(page, 'Recent activity').getByRole('listitem')
  await expect(activityRows).toHaveCount(2)

  // 1. A definitely rejected save keeps the draft next to the form and is not repeated.
  await titleInput.fill(LONG_TASK)
  await addButton.click()
  await expect(form.getByRole('alert')).toContainText('draft is still here')
  await expect(titleInput).toHaveValue(LONG_TASK)
  await expect(titleInput).toBeEnabled()
  await settle(page)
  expect(posts()).toHaveLength(1)
  expect(posts()[0]).toEqual({ task_id: expect.stringMatching(UUID_PATTERN), title: LONG_TASK, due_on: null })

  // 2. The identical retry reuses the record ID; its response is lost, so the outcome is unknown.
  await addButton.click()
  await expect(form.getByRole('alert')).toContainText('Save outcome unknown')
  await expect(titleInput).toBeDisabled()
  // While the outcome is unknown the submit control is relabelled and stays disabled until the user has checked.
  const retryButton = form.getByRole('button', { name: 'Retry same request', exact: true })
  await expect(retryButton).toBeDisabled()
  await settle(page)
  expect(posts(), 'a lost response is never resent automatically').toHaveLength(2)
  expect(posts()[1]).toEqual(posts()[0])
  const readsBeforeCheck = count(state, 'GET /home/overview')

  // 3. Checking is a read; the server has no such task, so only an explicit same-request retry may write.
  await form.getByRole('button', { name: 'Refresh to check', exact: true }).click()
  await expect(form.getByRole('alert')).toContainText('does not confirm')
  expect(count(state, 'GET /home/overview')).toBeGreaterThan(readsBeforeCheck)
  expect(posts()).toHaveLength(2)
  await form.getByRole('button', { name: 'Retry same request', exact: true }).click()
  await expect(taskList(page).getByRole('listitem')).toHaveCount(5)
  expect(posts()).toHaveLength(3)
  expect(posts()[2]).toEqual(posts()[0])
  await expect(taskList(page)).toContainText(LONG_TASK)
  await expect(titleInput).toHaveValue('')
  await expect(titleInput).toBeFocused()
  await expect(page.locator('.home-page__summary')).toHaveText(/\b5\b.*tasks/i)
  // Creating a task is not an activity kind: Recent activity does not grow.
  await expect(activityRows).toHaveCount(2)

  // 4. A double click while the save is in flight sends one request; adding keeps the page still.
  await titleInput.fill(SECOND)
  // At 900px the overview is not its own scroll pane (the shell content scrolls), so measure the
  // form's real nearest scrolling ancestor rather than assuming `.home-page__overview`.
  const scrollTopOfForm = () => form.evaluate((node) => {
    for (let el = node.parentElement; el; el = el.parentElement) {
      const overflowY = getComputedStyle(el).overflowY
      if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) return el.scrollTop
    }
    return 0
  })
  await form.evaluate((node) => {
    for (let el = node.parentElement; el; el = el.parentElement) {
      const overflowY = getComputedStyle(el).overflowY
      if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) { el.scrollTop = Math.min(80, el.scrollHeight - el.clientHeight); return }
    }
  })
  await addButton.scrollIntoViewIfNeeded()
  const stable = async () => ({ top: (await form.boundingBox()).y, scroll: await scrollTopOfForm() })
  const before = await stable()
  expect(before.scroll, 'the page must be scrolled for the stability check to mean anything').toBeGreaterThan(0)
  await addButton.dblclick()
  // The submit control is relabelled while saving, so the name-based locator no longer matches; use its stable class.
  await expect(form.locator('button.home-page__record-primary')).toHaveText('Saving…')
  await expect(titleInput).toBeDisabled()
  await settle(page)
  expect(posts().filter((body) => body.title === SECOND)).toHaveLength(1)
  release.resolve()
  await expect(taskList(page)).toContainText(SECOND)
  await expect(titleInput).toBeFocused()
  const after = await stable()
  expect(Math.abs(after.top - before.top), 'the form must not jump after Add').toBeLessThanOrEqual(1)
  expect(Math.abs(after.scroll - before.scroll), 'the scroll position must not jump after Add').toBeLessThanOrEqual(1)
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('HF-TASK-DONE completing a task updates every area once, even after a lost response or a double click', async ({ page, context, baseURL }) => {
  const A = 'Aufgabe A (DEMO)'
  const B = 'Aufgabe B (DEMO)'
  const state = makeState({ tasks: [task(1, A), task(2, B)], activities: [activity(1, 'card_saved', iso(-1, 9), 'card:1')] })
  const release = deferred()
  await installHome({ context, baseURL, state, routes: {
    'POST /home/tasks/:id/complete': async (route, request, ok) => {
      if (idOf(request) === uuid(1)) { state.completeTask(uuid(1)); return route.abort('failed') } // applied, response lost
      await release.promise
      return ok()
    },
  } })
  await openHome(page, VIEWPORTS[0])
  const completeCalls = () => count(state, 'POST /home/tasks/:id/complete')
  await expect(completedSummary(page)).toHaveText('0 completed today')
  await expect(heatCell(page, dateOf(0), '0 entries')).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Try a sample posting' })).toBeVisible()
  await expect(page.locator('.home-page__summary')).toHaveText(/\b2\b.*tasks/i)

  // The first response is lost although the server applied it: no resend, the refresh adopts it.
  const rowA = taskList(page).getByRole('listitem').filter({ hasText: A })
  await rowA.getByRole('button', { name: `Complete ${A}`, exact: true }).click()
  await expect(rowA.getByRole('alert')).toContainText('Save outcome unknown')
  await settle(page)
  expect(completeCalls()).toBe(1)
  await rowA.getByRole('button', { name: 'Refresh to check', exact: true }).click()
  await expect(taskList(page).getByRole('listitem')).toHaveCount(1)
  await expect(region(page, 'Today').getByText('1 task', { exact: true })).toBeVisible()
  expect(completeCalls(), 'checking must not write again').toBe(1)
  await expect(completedSummary(page)).toHaveText('1 completed today')
  await expect(heatCell(page, dateOf(0), '1 entry')).toHaveCount(1)
  await expect(page.locator('.home-page__summary')).toHaveText(/\b1\b.*task/i)

  // A double click on the other row sends exactly one completion.
  const buttonB = taskList(page).getByRole('button', { name: `Complete ${B}`, exact: true })
  await buttonB.dblclick()
  await expect(buttonB).toHaveText('Saving…')
  await settle(page)
  expect(completeCalls()).toBe(2)
  release.resolve()
  await expect(completedSummary(page)).toHaveText('2 completed today')
  await expect(taskList(page).getByRole('listitem')).toHaveCount(0)
  await expect(page.getByText(/No pending tasks for today/)).toBeVisible()
  await expect(heatCell(page, dateOf(0), '2 entries')).toHaveCount(1)
  await expect(region(page, 'Recent activity').getByRole('listitem')).toContainText(['Task completed', 'Task completed', 'Job saved'])
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

// ------------------------------------------------------------------ applications

for (const viewport of VIEWPORTS) {
  test(`Home filters recorded applications by saved document versions at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    if (viewport.width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const cvVersion = 'Lebenslauf – Überarbeitung für barrierefreie Fahrgastinformation und regionale Verkehrsplanung (DEMO)'
    const streetVersion = 'Anschreiben – Straße der Mobilität und barrierefreie Fahrgastinformation (DEMO)'
    const coverVersion = 'Anschreiben für Schienenpersonennahverkehr und Regulierungsmanagement an der STRAẞE der Mobilität (DEMO)'
    const deletedVersion = 'Ältere Fassung für nachhaltige Stadtentwicklung und Mobilitätsberatung (DEMO)'
    const otherTitle = 'Werkstudentin für kommunale Schieneninfrastruktur und Genehmigungsplanung (DEMO)'
    const titleOnly = 'Ausschreibung zur Überarbeitung regionaler Nahverkehrspläne (DEMO)'
    const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
    const other = cardOf(2, otherTitle, 'Synthetische Stadtwerke (DEMO)')
    const unknown = cardOf(3, titleOnly, 'Synthetischer Verkehrsverbund (DEMO)')
    const future = cardOf(4, 'Zukünftiges Praktikum Nahverkehr (DEMO)', LONG_COMPANY)
    const old = cardOf(5, 'Früheres Praktikum Nahverkehr (DEMO)', LONG_COMPANY)
    const applications = [
      { application_id: uuid(720), card_key: card.card_key, applied_on: dateOf(0), status: 'applied', cv_version: cvVersion, cover_letter_version: streetVersion },
      { application_id: uuid(721), card_key: other.card_key, applied_on: dateOf(-29), status: 'interviewing', cv_version: cvVersion, cover_letter_version: coverVersion },
      { application_id: uuid(722), card_key: unknown.card_key, applied_on: dateOf(-30), status: 'rejected' },
      { application_id: uuid(723), card_key: uuid(999), applied_on: dateOf(-89), status: 'withdrawn', cover_letter_version: deletedVersion },
      { application_id: uuid(724), card_key: future.card_key, applied_on: dateOf(1), status: 'applied' },
      { application_id: uuid(725), card_key: old.card_key, applied_on: dateOf(-90), status: 'applied' },
    ].map(record => ({ ...record, created_at: iso(-2, 9), updated_at: iso(-2, 9) }))
    const state = makeState({ cards: [card, other, unknown, future, old], applications })
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
    await installHome({ context, baseURL, state })
    await openHome(page, viewport)

    const history = region(page, 'Your search').locator('details.home-page__application-history')
    await history.getByText('Applications (6)', { exact: true }).press('Enter')
    const filter = history.getByRole('textbox', { name: 'Filter by CV or cover letter version', exact: true })
    const dateFilter = history.getByRole('combobox', { name: 'Application date range', exact: true })
    const statusFilter = history.getByRole('combobox', { name: 'Application status', exact: true })
    const clear = history.getByRole('button', { name: 'Clear version filter', exact: true })
    const status = history.getByRole('status')
    const rows = history.getByRole('listitem')
    const firstRow = rows.filter({ hasText: LONG_TITLE })
    const secondRow = rows.filter({ hasText: otherTitle })
    const unknownRow = rows.filter({ hasText: titleOnly })
    const deletedRow = rows.filter({ hasText: 'Job deleted' })
    await expect(dateFilter).toHaveValue('all')
    await expect(dateFilter.getByRole('option')).toHaveText(['All dates', 'Last 30 days', 'Last 90 days'])
    await expect(statusFilter).toHaveValue('all')
    await expect(statusFilter.getByRole('option')).toHaveText(['All statuses', 'Applied', 'Interviewing', 'Offer', 'Rejected', 'Withdrawn'])
    await expect(filter).toHaveValue('')
    await expect(clear).toHaveCount(0)
    await expect(rows).toHaveCount(6)
    await expect(unknownRow).toBeVisible()
    await expect(deletedRow).toBeVisible()
    const initialCalls = [...state.calls]

    await filter.fill('U\u0308BERARBEITUNG')
    await expect(status).toHaveText('2 matching applications')
    await expect(rows).toHaveCount(2)
    await expect(firstRow).toContainText('· applied')
    await expect(secondRow).toContainText('· interviewing')
    await expect(firstRow.getByText(`CV version: ${cvVersion}`, { exact: true })).toBeVisible()
    await expect(secondRow.getByText(`CV version: ${cvVersion}`, { exact: true })).toBeVisible()
    await expect(unknownRow).toHaveCount(0)
    await history.scrollIntoViewIfNeeded()
    expect(await horizontalProblems(page)).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('application-version-filter.png'), animations: 'disabled' })

    await filter.fill('STRASSE')
    await expect(status).toHaveText('2 matching applications')
    await expect(rows).toHaveCount(2)
    await expect(firstRow.getByText(`Cover letter version: ${streetVersion}`, { exact: true })).toBeVisible()
    await expect(secondRow.getByText(`Cover letter version: ${coverVersion}`, { exact: true })).toBeVisible()
    await filter.fill('REGULIERUNGSMANAGEMENT')
    await expect(status).toHaveText('1 matching application')
    await expect(rows).toHaveCount(1)
    await expect(secondRow.getByText(`Cover letter version: ${coverVersion}`, { exact: true })).toBeVisible()
    await filter.fill('a\u0308ltere fassung')
    await expect(status).toHaveText('1 matching application')
    await expect(rows).toHaveCount(1)
    await expect(deletedRow).toContainText('· withdrawn')
    await expect(deletedRow.getByText(`Cover letter version: ${deletedVersion}`, { exact: true })).toBeVisible()
    await expect(deletedRow.getByRole('button', { name: /View linked job/ })).toHaveCount(0)

    await filter.fill('ausschreibung')
    await expect(status).toHaveText('No applications match this version.')
    await expect(rows).toHaveCount(0)
    await clear.press('Enter')
    await expect(filter).toBeFocused()
    await expect(filter).toHaveValue('')
    await expect(rows).toHaveCount(6)
    await expect(unknownRow).toBeVisible()
    await expect(deletedRow).toBeVisible()
    await expect(clear).toHaveCount(0)
    await dateFilter.press('ArrowDown')
    await expect(dateFilter).toHaveValue('30')
    await expect(dateFilter).toBeFocused()
    await expect(status).toHaveText('2 matching applications')
    await expect(rows).toHaveCount(2)
    await expect(firstRow).toBeVisible()
    await expect(secondRow).toBeVisible()
    await dateFilter.press('ArrowDown')
    await expect(dateFilter).toHaveValue('90')
    await expect(status).toHaveText('4 matching applications')
    await expect(rows).toHaveCount(4)
    await expect(unknownRow).toBeVisible()
    await expect(deletedRow).toBeVisible()
    await expect(rows.filter({ hasText: /Zukünftiges Praktikum|Früheres Praktikum/ })).toHaveCount(0)
    await filter.fill('a\u0308ltere fassung')
    await expect(rows).toHaveCount(1)
    await expect(deletedRow).toBeVisible()
    await dateFilter.press('ArrowUp')
    await expect(dateFilter).toHaveValue('30')
    await expect(status).toHaveText('No applications match these filters.')
    await expect(rows).toHaveCount(0)
    await history.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('application-combined-filters.png'), animations: 'disabled' })
    await clear.press('Enter')
    await expect(filter).toBeFocused()
    await expect(filter).toHaveValue('')
    await expect(dateFilter).toHaveValue('30')
    await expect(rows).toHaveCount(2)
    if (viewport.width === 900) {
      await dateFilter.press('ArrowDown')
      const change = unknownRow.getByRole('button', { name: 'Change status', exact: true })
      const statusForm = unknownRow.getByRole('form', { name: 'Change application status', exact: true })
      const draftStatus = statusForm.getByRole('combobox', { name: 'Status', exact: true })
      await change.press('Enter')
      await draftStatus.selectOption('offer')
      await dateFilter.press('ArrowUp')
      await expect(unknownRow).toHaveCount(0)
      await dateFilter.press('ArrowDown')
      await expect(unknownRow).toBeVisible()
      await expect(draftStatus).toHaveValue('offer')
      await expect(statusForm.getByRole('button', { name: 'Save status', exact: true })).toBeEnabled()
      await statusForm.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
      await expect(unknownRow).toContainText('· rejected')
    }
    await dateFilter.selectOption('all')
    await statusFilter.selectOption('offer')
    await expect(status).toHaveText('No applications match this status.')
    await expect(rows).toHaveCount(0)
    await statusFilter.press('ArrowUp')
    await expect(statusFilter).toHaveValue('interviewing')
    await expect(statusFilter).toBeFocused()
    await expect(rows).toHaveCount(1)
    await expect(secondRow).toBeVisible()
    await dateFilter.selectOption('30')
    await filter.fill('STRASSE')
    await expect(status).toHaveText('1 matching application')
    await expect(secondRow).toBeVisible()
    await expect(firstRow).toHaveCount(0)
    await statusFilter.selectOption('withdrawn')
    await expect(status).toHaveText('No applications match these filters.')
    await expect(rows).toHaveCount(0)
    await dateFilter.selectOption('90')
    await filter.fill('a\u0308ltere fassung')
    await expect(status).toHaveText('1 matching application')
    await expect(deletedRow).toBeVisible()
    await history.scrollIntoViewIfNeeded()
    expect(await horizontalProblems(page)).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('application-status-date-and-version.png'), animations: 'disabled' })
    await clear.press('Enter')
    await expect(filter).toBeFocused()
    await expect(statusFilter).toHaveValue('withdrawn')
    await expect(dateFilter).toHaveValue('90')
    await expect(rows).toHaveCount(1)
    await expect(deletedRow).toBeVisible()
    expect(state.calls).toEqual(initialCalls)
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`Home filters applications by confirmed status before an overview refresh at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    if (viewport.width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
    const application = { application_id: uuid(728), card_key: card.card_key, status: 'applied',
      applied_on: dateOf(-3), created_at: iso(-3), updated_at: iso(-3) }
    const state = makeState({ cards: [card], applications: [application] })
    const releaseRefresh = deferred()
    let failRefresh = false
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) {
        diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
      }
    })
    await installHome({ context, baseURL, state, routes: {
      'GET /home/overview': async (route, request, ok) => {
        if (!failRefresh) return ok()
        await releaseRefresh.promise
        return route.fulfill({ status: 503, json: { detail: 'Synthetic overview unavailable' } })
      },
    } })
    await openHome(page, viewport)
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    await history.getByText('Applications (1)', { exact: true }).press('Enter')
    const statusFilter = history.getByRole('combobox', { name: 'Application status', exact: true })
    const row = history.getByRole('listitem')
    const draft = row.getByRole('form', { name: 'Change application status', exact: true })
    const draftStatus = draft.getByRole('combobox', { name: 'Status', exact: true })
    const overviewCalls = count(state, 'GET /home/overview')
    const annualCalls = count(state, 'GET /home/activity')

    await statusFilter.selectOption('applied')
    await row.getByRole('button', { name: 'Change status', exact: true }).press('Enter')
    await draftStatus.selectOption('interviewing')
    await expect(row).toContainText(`${LONG_TITLE} · applied`)
    await expect(history.getByText('1 matching application', { exact: true })).toBeVisible()
    expect(count(state, 'GET /home/overview')).toBe(overviewCalls)
    expect(count(state, 'GET /home/activity')).toBe(annualCalls)
    expect(state.writes).toEqual([])

    failRefresh = true
    try {
      await draft.getByRole('button', { name: 'Save status', exact: true }).press('Enter')
      await expect(page.getByText('Refreshing records…', { exact: true })).toBeVisible()
      await expect(row).toHaveCount(0)
      await expect(history.getByRole('status')).toHaveText('No applications match this status.')
      await expect(statusFilter).toBeFocused()
      await statusFilter.press('ArrowDown')
      await expect(statusFilter).toHaveValue('interviewing')
      await expect(row).toContainText(`${LONG_TITLE} · interviewing`)
      await expect(history.getByText('1 matching application', { exact: true })).toBeVisible()
      await expect(draft).toHaveCount(0)
    } finally {
      releaseRefresh.resolve()
    }
    await expect(page.getByRole('alert')).toHaveText('Refresh failed, so you’re seeing your last results.')
    await expect(row.getByRole('status')).toContainText('Saved, but the updated overview could not be loaded.')
    await expect(row).toContainText(`${LONG_TITLE} · interviewing`)
    await expect(statusFilter).toBeFocused()
    expect(state.writes).toEqual([{ key: 'PATCH /home/applications/:id', path: `/home/applications/${application.application_id}`,
      body: { status: 'interviewing' } }])
    expect(count(state, 'GET /home/overview')).toBe(overviewCalls + 1)
    expect(count(state, 'GET /home/activity')).toBe(annualCalls + 1)
    expect(state.calls.filter(call => call.startsWith('GET /posting/'))).toEqual([])
    expect(state.unexpected).toEqual([])
    expect(diagnostics.length).toBeLessThanOrEqual(1)
    for (const diagnostic of diagnostics) {
      expect(diagnostic).toEqual({ type: 'error', url: expect.stringContaining(`${API}/home/overview?`), text: expect.stringContaining('503') })
    }
    expect(await horizontalProblems(page)).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('application-confirmed-status-after-refresh-error.png'), animations: 'disabled' })
  })
}

test('Home keeps the newer application status when an older save receipt arrives last', async ({ page, context, baseURL }) => {
  const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const application = { application_id: uuid(729), card_key: card.card_key, status: 'applied',
    applied_on: dateOf(-3), created_at: iso(-3), updated_at: iso(-3), cv_version: 'Lebenslauf – Überarbeitung (DEMO)' }
  const state = makeState({ cards: [card], applications: [application] })
  const releaseReceipt = deferred()
  const olderTimestamp = '2026-11-27T12:00:00.123456Z'
  const newerTimestamp = '2026-11-27T12:00:00.123457Z'
  let failRefresh = false
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) {
      diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
    }
  })
  await installHome({ context, baseURL, state, routes: {
    'PATCH /home/applications/:id': async (route, request) => {
      const result = state.patchApplication(idOf(request), request.postDataJSON())
      result.json.updated_at = olderTimestamp
      const receipt = structuredClone(result)
      await releaseReceipt.promise
      return respond(route, receipt)
    },
    'GET /home/overview': (route, request, ok) => failRefresh
      ? route.fulfill({ status: 503, json: { detail: 'Synthetic overview unavailable' } }) : ok(),
  } })
  await openHome(page, VIEWPORTS[0])
  const history = region(page, 'Your search').locator('details.home-page__application-history')
  await history.getByText('Applications (1)', { exact: true }).press('Enter')
  const statusFilter = history.getByRole('combobox', { name: 'Application status', exact: true })
  const materialFilter = history.getByRole('textbox', { name: 'Filter by CV or cover letter version', exact: true })
  const row = history.getByRole('listitem')
  const editor = row.getByRole('form', { name: 'Change application status', exact: true })
  const overviewCalls = count(state, 'GET /home/overview')
  const annualCalls = count(state, 'GET /home/activity')
  await statusFilter.selectOption('applied')
  await row.getByRole('button', { name: 'Change status', exact: true }).press('Enter')
  await editor.getByRole('combobox', { name: 'Status', exact: true }).selectOption('interviewing')
  try {
    await editor.getByRole('button', { name: 'Save status', exact: true }).press('Enter')
    await expect(editor.getByRole('button', { name: 'Saving…', exact: true })).toBeVisible()
    await expect.poll(() => state.applications[0].updated_at).toBe(olderTimestamp)
    state.applications[0] = { ...state.applications[0], status: 'offer', updated_at: newerTimestamp }
    await page.getByRole('button', { name: 'Refresh UI', exact: true }).press('Enter')
    await expect(row).toHaveCount(0)
    await statusFilter.selectOption('offer')
    await expect(row).toContainText(`${LONG_TITLE} · offer`)
    await expect(editor.getByRole('button', { name: 'Saving…', exact: true })).toBeVisible()
    await materialFilter.focus()
    await expect(materialFilter).toBeFocused()
    failRefresh = true
  } finally {
    releaseReceipt.resolve()
  }
  await expect(page.getByRole('alert')).toHaveText('Refresh failed, so you’re seeing your last results.')
  await expect(row.getByRole('status')).toContainText('Saved, but the updated overview could not be loaded.')
  await expect(row).toContainText(`${LONG_TITLE} · offer`)
  await expect(editor).toHaveCount(0)
  await expect(materialFilter).toBeFocused()
  await statusFilter.selectOption('interviewing')
  await expect(history.getByRole('status')).toHaveText('No applications match this status.')
  await expect(row).toHaveCount(0)
  expect(state.writes).toEqual([{ key: 'PATCH /home/applications/:id', path: `/home/applications/${application.application_id}`,
    body: { status: 'interviewing' } }])
  expect(count(state, 'GET /home/overview')).toBe(overviewCalls + 2)
  expect(count(state, 'GET /home/activity')).toBe(annualCalls + 2)
  expect(state.calls.filter(call => call.startsWith('GET /posting/'))).toEqual([])
  expect(state.unexpected).toEqual([])
  expect(diagnostics.length).toBeLessThanOrEqual(1)
  for (const diagnostic of diagnostics) {
    expect(diagnostic).toEqual({ type: 'error', url: expect.stringContaining(`${API}/home/overview?`), text: expect.stringContaining('503') })
  }
})

test.describe('Home application filters in Europe/Berlin', () => {
  test.use({ timezoneId: 'Europe/Berlin' })

  test('Home date filter uses local midnight and works with legacy applications', async ({ page, context, baseURL }) => {
    await page.clock.setFixedTime(new Date('2026-11-27T22:59:00.000Z'))
    const past = cardOf(1, LONG_TITLE, LONG_COMPANY)
    const future = cardOf(2, 'Zukünftiges Praktikum Nahverkehr (DEMO)', LONG_COMPANY)
    const applications = [
      { application_id: uuid(726), card_key: past.card_key, applied_on: dateOf(-29) },
      { application_id: uuid(727), card_key: future.card_key, applied_on: dateOf(2) },
    ].map(record => ({ ...record, status: 'applied', created_at: iso(-2), updated_at: iso(-2) }))
    const state = makeState({ cards: [past, future], applications })
    await installHome({ context, baseURL, state })
    await openHome(page, VIEWPORTS[0])
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    await history.getByText('Applications (2)', { exact: true }).press('Enter')
    const dateFilter = history.getByRole('combobox', { name: 'Application date range', exact: true })
    await expect(history.getByRole('textbox', { name: 'Filter by CV or cover letter version', exact: true })).toHaveCount(0)
    await expect(dateFilter).toHaveValue('all')
    const reads = [...state.calls]
    await dateFilter.selectOption('30')
    await expect(history.getByRole('status')).toHaveText('1 matching application')
    const matchingRow = history.getByRole('listitem')
    await expect(matchingRow).toContainText(LONG_TITLE)
    await matchingRow.getByRole('button', { name: 'Change status', exact: true }).press('Enter')
    const draftStatus = matchingRow.getByRole('combobox', { name: 'Status', exact: true })
    await draftStatus.selectOption('interviewing')
    await expect(draftStatus).toBeFocused()
    expect(state.calls).toEqual(reads)

    await page.clock.setFixedTime(new Date('2026-11-27T23:10:00.000Z'))
    await expect(history.getByRole('status')).toHaveText('No applications match this date range.')
    await expect(history.getByRole('listitem')).toHaveCount(0)
    await expect(dateFilter).toBeFocused()
    await expect.poll(() => state.calls.slice(reads.length).sort()).toEqual(['GET /home/activity', 'GET /home/overview'])
    const rolloverReads = [...state.calls]
    await dateFilter.selectOption('all')
    const pastRow = history.getByRole('listitem').filter({ hasText: LONG_TITLE })
    await expect(pastRow.getByRole('combobox', { name: 'Status', exact: true })).toHaveValue('interviewing')
    await expect(pastRow.getByRole('button', { name: 'Save status', exact: true })).toBeEnabled()
    await pastRow.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
    await dateFilter.selectOption('90')
    await expect(history.getByRole('status')).toHaveText('1 matching application')
    await expect(history.getByRole('listitem')).toContainText(LONG_TITLE)
    expect(state.calls).toEqual(rolloverReads)
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
  })
})

async function openMarketApplication({ page, context, baseURL }, {
  alreadyRecorded = false, currentAlias = null, additionalCards = [], additionalApplications = [], overrideRoutes = () => ({}),
} = {}) {
  const card = { ...cardOf(1, LONG_TITLE, LONG_COMPANY), posting_alias: alreadyRecorded ? '\u200b' : null }
  const currentTitle = `${LONG_TITLE} – aktualisiert`
  const currentCompany = `${LONG_COMPANY} – Standort Nord`
  const current = { ...cardOf(1, currentTitle, currentCompany), posting_alias: currentAlias }
  const applications = alreadyRecorded ? [{
    application_id: uuid(700), card_key: card.card_key, status: 'applied', applied_on: dateOf(-1),
    created_at: iso(-1), updated_at: iso(-1),
  }] : []
  const state = makeState({ cards: [card, ...additionalCards], applications: [...applications, ...additionalApplications] })
  const detailRead = `GET /posting/card/${card.card_key}`
  const postingReads = () => state.calls.filter(call => call.startsWith('GET /posting/'))
  const expectedReads = ['GET /posting/card', 'GET /posting/watchlist', detailRead]
  await installHome({ context, baseURL, state, routes: {
    'GET /posting/watchlist': route => route.fulfill({ json: [{
      card_key: card.card_key, watch_id: uuid(701), watched_at: iso(-2),
      card_identity: { posting_alias: null, position_title: LONG_TITLE, company_name: LONG_COMPANY },
    }] }),
    [detailRead]: route => route.fulfill({ json: current }),
    ...overrideRoutes(state),
  } })
  await page.goto('/')
  await mainNavigation(page).getByRole('button', { name: 'Market', exact: true }).press('Enter')
  await expect(page.getByRole('combobox', { name: 'Reference saved job', exact: true })).toBeVisible()
  await page.getByText('Watchlist', { exact: true }).press('Enter')
  const watched = page.getByRole('list', { name: 'Watched jobs', exact: true })
  await watched.getByRole('button', { name: `View saved job: ${LONG_TITLE} at ${LONG_COMPANY}`, exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: currentTitle, exact: true })).toBeVisible()
  expect(postingReads()).toEqual(expectedReads)
  expect(state.writes).toEqual([])
  await dialog.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
  await expect(dialog).toHaveCount(0)
  const search = region(page, 'Your search')
  const form = search.getByRole('form', { name: 'Record application', exact: true })
  return { state, card, search, form, currentTitle, currentCompany, postingReads, expectedReads }
}

const assessmentChooserCopy = {
  en: ['Choose saved assessment (optional)', 'Saved assessments', 'No saved assessments for this job.', 'Close assessment chooser'],
  'zh-CN': ['选择已保存的评估（选填）', '已保存的评估', '这个岗位暂无已保存的评估。', '关闭评估选择'],
  de: ['Gespeicherte Einschätzung auswählen (optional)', 'Gespeicherte Einschätzungen', 'Für diese Stelle gibt es keine gespeicherte Einschätzung.', 'Auswahl der Einschätzung schließen'],
  fr: ['Choisir une évaluation enregistrée (facultatif)', 'Évaluations enregistrées', 'Aucune évaluation enregistrée pour cette offre.', 'Fermer le choix de l’évaluation'],
}

for (const viewport of VIEWPORTS) {
  for (const [locale, search, record, job, date, cv, applications, change, formName, status, save, applied, interviewing] of [
    ['en', 'Your search', 'Record application', 'Job', 'Application date', 'CV version used (optional)', 'Applications', 'Change status', 'Change application status', 'Status', 'Save status', 'applied', 'interviewing'],
    ['zh-CN', '求职进度', '登记已投递申请', '岗位', '申请日期', '投递时使用的简历版本（选填）', '申请', '修改状态', '修改申请状态', '状态', '保存状态', '已投递', '面试中'],
    ['de', 'Deine Stellensuche', 'Bewerbung hinzufügen', 'Stelle', 'Bewerbungsdatum', 'Verwendete Lebenslaufversion (optional)', 'Bewerbungen', 'Status ändern', 'Bewerbungsstatus ändern', 'Status', 'Status speichern', 'Beworben', 'Im Gespräch'],
    ['fr', 'Votre recherche', 'Ajouter une candidature', 'Offre', 'Date de candidature', 'Version du CV utilisée (facultatif)', 'Candidatures', 'Modifier le statut', 'Modifier le statut de la candidature', 'Statut', 'Enregistrer le statut', 'Envoyée', 'En entretien'],
  ]) {
    test(`Home registers an application and updates its status in ${locale} at ${viewport.width}×1000`, async ({ page, context, baseURL }, testInfo) => {
      const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
      const state = makeState({ cards: [card] })
      await installHome({ context, baseURL, state, routes: {
        [`GET /matching/card/${card.card_key}/history`]: route => route.fulfill({ json: [] }),
      } })
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
      await openHome(page, viewport)
      await page.locator('.app-shell__language').selectOption(locale)
      await expect(page.locator('.home-page__recent-list .home-page__job-title')).toHaveCSS('text-decoration-line', 'underline')
      const area = region(page, search)
      await area.getByRole('button', { name: record, exact: true }).press('Enter')
      const form = area.getByRole('form', { name: record, exact: true })
      const picker = form.getByRole('combobox', { name: job, exact: true })
      await expect(picker).toBeFocused()
      await picker.selectOption(card.card_key)
      await form.getByLabel(date, { exact: true }).fill(dateOf(-1))
      const displayed = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : locale, {
        year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
      }).format(new Date(dateOf(-1)))
      await expect(form.locator('time')).toHaveText(displayed)
      await expect(picker).toHaveAccessibleDescription(new RegExp(LONG_COMPANY.replace(/[()]/g, '\\$&')))
      const version = 'Lebenslauf – Version für Verkehrsplanung'
      await form.getByRole('textbox', { name: cv, exact: true }).fill(version)
      const [choose, saved, empty, close] = assessmentChooserCopy[locale]
      const chooser = form.getByRole('button', { name: choose, exact: true })
      await chooser.press('Enter')
      const panel = form.getByRole('region', { name: saved, exact: true })
      await expect(panel.getByRole('heading', { name: saved, exact: true })).toBeFocused()
      await expect(panel.getByText(empty)).toBeVisible()
      await expect(panel.getByRole('button', { name: close, exact: true })).toBeEnabled()
      await page.screenshot({ path: testInfo.outputPath('assessment-chooser.png'), animations: 'disabled' })
      await page.keyboard.press('Escape')
      await expect(chooser).toBeFocused()
      expect(state.writes).toEqual([])
      await form.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('registration.png'), animations: 'disabled' })
      await form.getByRole('button', { name: record, exact: true }).press('Enter')
      await expect(form).toHaveCount(0)
      await area.getByText(`${applications} (1)`, { exact: true }).press('Enter')
      const row = area.getByRole('listitem').filter({ hasText: LONG_TITLE })
      await expect(row).toContainText(applied)
      await expect(row).toContainText(version)
      await row.getByRole('button', { name: change, exact: true }).press('Enter')
      const editor = row.getByRole('form', { name: formName, exact: true })
      const option = editor.getByRole('combobox', { name: status, exact: true })
      await expect(option).toBeFocused()
      await option.selectOption('interviewing')
      expect(state.writes).toHaveLength(1)
      await editor.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('status.png'), animations: 'disabled' })
      await editor.getByRole('button', { name: save, exact: true }).press('Enter')
      await expect(editor).toHaveCount(0)
      await expect(row).toContainText(interviewing)
      const registration = state.writes[0]?.body
      expect(registration).toMatchObject({ card_key: card.card_key, applied_on: dateOf(-1), cv_version: version })
      expect(state.writes.slice(1)).toEqual([{
        key: 'PATCH /home/applications/:id', path: `/home/applications/${registration.application_id}`, body: { status: 'interviewing' },
      }])
      expect(state.unexpected).toEqual([])
    })
  }

  test(`Home records the user-entered document versions for the submitted application at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    const tablet = viewport.width === 900
    await page.setViewportSize(viewport)
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const cvVersion = 'Lebenslauf – Version 4 für Verkehrsplanung und Fahrgastinformation'
    const coverLetterVersion = 'Anschreiben – Fassung für die barrierefreie Fahrgastinformation und regionale Verkehrsentwicklungsplanung (DEMO)'
    const oldTitle = 'Früheres Praktikum in der kommunalen Verkehrsentwicklung (DEMO)'
    const oldCard = cardOf(7, oldTitle, 'Synthetische Stadtwerke (DEMO)')
    const olderApplication = {
      application_id: uuid(715), card_key: oldCard.card_key, status: 'applied', applied_on: dateOf(-4),
      created_at: iso(-4), updated_at: iso(-4),
    }
    const search = region(page, 'Your search')
    const form = search.getByRole('form', { name: 'Record application', exact: true })
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
    let state
    let card
    if (tablet) {
      ({ state, card } = await openMarketApplication({ page, context, baseURL }))
      state.cards.push(oldCard)
      state.applications.push(olderApplication)
    } else {
      card = cardOf(1, LONG_TITLE, LONG_COMPANY)
      state = makeState({ cards: [card, oldCard], applications: [olderApplication] })
      await installHome({ context, baseURL, state })
      await openHome(page, viewport)
      await search.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
      await form.getByRole('combobox', { name: 'Job', exact: true }).selectOption(card.card_key)
    }

    const cv = form.getByRole('textbox', { name: 'CV version used (optional)', exact: true })
    const coverLetter = form.getByRole('textbox', { name: 'Cover letter version used (optional)', exact: true })
    await expect(cv).toHaveValue('')
    await expect(coverLetter).toHaveValue('')
    await form.getByLabel('Application date', { exact: true }).fill(dateOf(-1))
    if (!tablet) await cv.fill(`  ${cvVersion}  `)
    await coverLetter.fill(`  ${coverLetterVersion}  `)
    await expect(form.getByText(/Selected job:/)).toContainText(LONG_TITLE)
    expect(state.writes).toEqual([])
    await form.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('application-document-versions-draft.png'), animations: 'disabled' })
    await form.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)

    const history = search.locator('details.home-page__application-history')
    await history.getByText('Applications (2)', { exact: true }).press('Enter')
    const records = history.getByRole('listitem')
    const savedRecord = records.filter({ hasText: LONG_TITLE })
    const olderRecord = records.filter({ hasText: oldTitle })
    if (tablet) await expect(savedRecord.getByText(/CV version:/)).toHaveCount(0)
    else await expect(savedRecord.getByText(`CV version: ${cvVersion}`, { exact: true })).toBeVisible()
    await expect(savedRecord.getByText(`Cover letter version: ${coverLetterVersion}`, { exact: true })).toBeVisible()
    await expect(olderRecord).toBeVisible()
    await expect(olderRecord.getByText(/CV version:/)).toHaveCount(0)
    await expect(olderRecord.getByText(/Cover letter version:/)).toHaveCount(0)
    const creation = { key: 'POST /home/applications', path: '/home/applications', body: {
      application_id: expect.stringMatching(UUID_PATTERN), card_key: card.card_key, applied_on: dateOf(-1),
      ...(tablet ? {} : { cv_version: cvVersion }), cover_letter_version: coverLetterVersion,
    } }
    expect(state.writes).toEqual([creation])

    await savedRecord.getByRole('button', { name: 'Change status', exact: true }).press('Enter')
    const statusForm = savedRecord.getByRole('form', { name: 'Change application status', exact: true })
    await statusForm.getByRole('combobox', { name: 'Status', exact: true }).selectOption('interviewing')
    expect(state.writes).toEqual([creation])
    await statusForm.getByRole('button', { name: 'Save status', exact: true }).press('Enter')
    await expect(statusForm).toHaveCount(0)
    await expect(savedRecord).toContainText('· interviewing')
    if (tablet) await expect(savedRecord.getByText(/CV version:/)).toHaveCount(0)
    else await expect(savedRecord.getByText(`CV version: ${cvVersion}`, { exact: true })).toBeVisible()
    await expect(savedRecord.getByText(`Cover letter version: ${coverLetterVersion}`, { exact: true })).toBeVisible()
    await savedRecord.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('recorded-application-document-versions.png'), animations: 'disabled' })
    const id = state.writes[0].body.application_id
    expect(state.writes).toEqual([creation, {
      key: 'PATCH /home/applications/:id', path: `/home/applications/${id}`, body: { status: 'interviewing' },
    }])
    expect(state.unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`Market opens an unsaved application record for the current Card at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize(viewport)
    if (viewport.width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
    const { state, card, form, currentTitle, currentCompany, postingReads, expectedReads } = await openMarketApplication(
      { page, context, baseURL }, { currentAlias: viewport.width === 900 ? '\u200b' : null },
    )
    const date = form.getByLabel('Application date', { exact: true })
    const submit = form.getByRole('button', { name: 'Record application', exact: true })
    await expect(date).toBeFocused()
    await expect(date).toHaveValue('')
    await expect(form.getByText(/Selected job:/)).toContainText(currentTitle)
    await expect(form.getByText(/Selected job:/)).toContainText(currentCompany)
    await expect(form.getByRole('combobox', { name: 'Job', exact: true })).toHaveCount(0)
    expect(state.writes).toEqual([])
    expect(postingReads()).toEqual(expectedReads)
    await form.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('application-record-draft.png'), animations: 'disabled' })

    await submit.press('Enter')
    await expect(date).toBeFocused()
    expect(state.writes).toEqual([])
    await date.fill(dateOf(-2))
    await submit.press('Enter')
    await expect(form).toHaveCount(0)
    await expect(metric(page, 'Active applications')).toHaveText('1')
    await expect(heading(page, 'Your search')).toBeFocused()
    expect(state.writes).toEqual([{ key: 'POST /home/applications', path: '/home/applications', body: {
      application_id: expect.stringMatching(UUID_PATTERN), card_key: card.card_key, applied_on: dateOf(-2),
    } }])
    expect(postingReads()).toEqual(expectedReads)
    expect(state.unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('Market application handoff shows the existing Home record without starting a duplicate', async ({ page, context, baseURL }) => {
  const { state, search, form, currentTitle, postingReads, expectedReads } = await openMarketApplication(
    { page, context, baseURL }, { alreadyRecorded: true },
  )
  await expect(search.getByText('You already have an application for this job.', { exact: true })).toBeVisible()
  await expect(form).toHaveCount(0)
  await expect(metric(page, 'Active applications')).toHaveText('1')
  const history = search.locator('details.home-page__application-history')
  await expect(history).toHaveAttribute('open', '')
  await expect(history.getByRole('listitem')).toContainText(`${currentTitle} · applied`)
  expect(state.writes).toEqual([])
  expect(postingReads()).toEqual(expectedReads)
  expect(state.unexpected).toEqual([])
})

test('Home refresh replaces a Market application draft when another client recorded this job', async ({ page, context, baseURL }) => {
  const olderTitle = 'Früheres Praktikum für kommunale Verkehrsplanung (DEMO)'
  const olderCard = cardOf(8, olderTitle, 'Synthetische Stadtwerke (DEMO)')
  const olderApplication = {
    application_id: uuid(703), card_key: olderCard.card_key, status: 'withdrawn', applied_on: dateOf(-4),
    created_at: iso(-4), updated_at: iso(-4), cv_version: 'Lebenslauf – Ältere Fassung (DEMO)',
  }
  const { state, card, search, form, postingReads, expectedReads } = await openMarketApplication({ page, context, baseURL }, {
    additionalCards: [olderCard], additionalApplications: [olderApplication],
  })
  await form.getByLabel('Application date', { exact: true }).fill(dateOf(-2))
  const history = search.locator('details.home-page__application-history')
  await history.getByText('Applications (1)', { exact: true }).press('Enter')
  const filter = history.getByRole('textbox', { name: 'Filter by CV or cover letter version', exact: true })
  const dateFilter = history.getByRole('combobox', { name: 'Application date range', exact: true })
  await dateFilter.selectOption('30')
  await filter.fill('ältere fassung')
  await expect(history.getByRole('status')).toHaveText('1 matching application')
  await expect(history.getByRole('listitem')).toContainText(`${olderTitle} · withdrawn`)
  await expect(form).toBeVisible()
  state.applications.push({
    application_id: uuid(702), card_key: card.card_key, status: 'interviewing', applied_on: dateOf(-45),
    created_at: iso(-1), updated_at: iso(-1), cv_version: 'Lebenslauf – Neue Fassung (DEMO)',
  })
  const overviewReads = count(state, 'GET /home/overview')
  await page.getByRole('button', { name: 'Refresh UI', exact: true }).press('Enter')
  await expect(search.getByText('You already have an application for this job.', { exact: true })).toBeVisible()
  await expect(form).toHaveCount(0)
  await expect(history).toHaveAttribute('open', '')
  await expect(filter).toHaveValue('')
  await expect(dateFilter).toHaveValue('all')
  await expect(history.getByRole('button', { name: 'Clear version filter', exact: true })).toHaveCount(0)
  const historyRows = history.getByRole('listitem')
  await expect(historyRows).toHaveCount(2)
  const newlyRecorded = historyRows.filter({ hasText: LONG_TITLE })
  await expect(newlyRecorded).toContainText(`${LONG_TITLE} · interviewing`)
  await expect(newlyRecorded.getByText('CV version: Lebenslauf – Neue Fassung (DEMO)', { exact: true })).toBeVisible()
  expect(count(state, 'GET /home/overview')).toBe(overviewReads + 1)
  expect(state.writes).toEqual([])
  expect(postingReads()).toEqual(expectedReads)
  expect(state.unexpected).toEqual([])
})

test('Home verifies its own Market application after losing the save response', async ({ page, context, baseURL }) => {
  const { state, card, search, form, postingReads, expectedReads } = await openMarketApplication({ page, context, baseURL }, {
    overrideRoutes: state => ({
      'POST /home/applications': async (route, request) => {
        state.createApplication(request.postDataJSON())
        await route.abort('failed')
      },
    }),
  })
  await form.getByLabel('Application date', { exact: true }).fill(dateOf(-2))
  const cvVersion = 'Lebenslauf Fassung 3 (DEMO)'
  await form.getByRole('textbox', { name: 'CV version used (optional)', exact: true }).fill(cvVersion)
  await form.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
  await expect(form.getByRole('alert')).toContainText('Save outcome unknown')
  await expect(form.getByRole('button', { name: 'Retry same request', exact: true })).toBeDisabled()
  const posts = bodiesOf(state, 'POST /home/applications')
  expect(posts).toEqual([{
    application_id: expect.stringMatching(UUID_PATTERN), card_key: card.card_key, applied_on: dateOf(-2), cv_version: cvVersion,
  }])
  expect(state.applications).toHaveLength(1)
  expect(state.applications[0].application_id).toBe(posts[0].application_id)
  await form.getByRole('button', { name: 'Refresh to check', exact: true }).press('Enter')
  await expect(form).toHaveCount(0)
  await expect(metric(page, 'Active applications')).toHaveText('1')
  await expect(search.getByText('You already have an application for this job.', { exact: true })).toHaveCount(0)
  const history = search.locator('details.home-page__application-history')
  await history.getByText('Applications (1)', { exact: true }).press('Enter')
  await expect(history.getByRole('listitem')).toContainText(`CV version: ${cvVersion}`)
  expect(state.writes).toHaveLength(1)
  expect(postingReads()).toEqual(expectedReads)
  expect(state.unexpected).toEqual([])
})

for (const { field, label, wrongVersion } of [
  { field: 'cv_version', label: 'CV version', wrongVersion: 'Lebenslauf Fassung 2 für Verkehrsplanung (DEMO)' },
  { field: 'cover_letter_version', label: 'cover letter version', wrongVersion: 'Anschreiben Fassung 2 für Verkehrsentwicklung (DEMO)' },
]) {
  test(`Home keeps an application draft locked when its ${label} is not confirmed`, async ({ page, context, baseURL }) => {
    await page.setViewportSize(VIEWPORTS[1])
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const cvVersion = 'Lebenslauf Fassung 3 für Verkehrsplanung (DEMO)'
    const coverLetterVersion = 'Anschreiben Fassung 3 für Verkehrsentwicklung (DEMO)'
    const create = 'POST /home/applications'
    const overview = 'GET /home/overview'
    const { state, card, search, form, postingReads, expectedReads } = await openMarketApplication({ page, context, baseURL }, {
      overrideRoutes: state => ({
        [create]: (route, request) => {
          if (count(state, create) !== 1) return route.fulfill({ status: 200, json: state.applications[0] })
          const saved = state.createApplication(request.postDataJSON())
          const responseVersion = field === 'cv_version' ? undefined : wrongVersion
          return respond(route, { ...saved, json: { ...saved.json, [field]: responseVersion } })
        },
        [overview]: (route, request, ok) => {
          if (count(state, create) !== 1) return ok()
          const data = state.overview(new URL(request.url()).searchParams)
          return route.fulfill({ json: { ...data, applications: data.applications.map(view => ({
            ...view, record: { ...view.record, [field]: wrongVersion },
          })) } })
        },
      }),
    })
    const cv = form.getByRole('textbox', { name: 'CV version used (optional)', exact: true })
    const coverLetter = form.getByRole('textbox', { name: 'Cover letter version used (optional)', exact: true })
    const date = form.getByLabel('Application date', { exact: true })
    const readback = form.getByRole('button', { name: 'Refresh to check', exact: true })
    const retry = form.getByRole('button', { name: 'Retry same request', exact: true })
    const alert = form.getByRole('alert')
    await date.fill(dateOf(-2))
    await cv.fill(cvVersion)
    await coverLetter.fill(coverLetterVersion)
    const overviewReads = count(state, overview)
    await form.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
    await expect(alert).toContainText('Refresh to check saved records before retrying.')
    await expect(retry).toBeDisabled()
    await expect(cv).toHaveValue(cvVersion)
    await expect(cv).toBeDisabled()
    await expect(coverLetter).toHaveValue(coverLetterVersion)
    await expect(coverLetter).toBeDisabled()
    expect(count(state, overview)).toBe(overviewReads)
    const [submitted] = bodiesOf(state, create)
    expect(submitted).toEqual({
      application_id: expect.stringMatching(UUID_PATTERN), card_key: card.card_key, applied_on: dateOf(-2),
      cv_version: cvVersion, cover_letter_version: coverLetterVersion,
    })

    await readback.press('Enter')
    await expect(alert).toContainText('does not confirm')
    await expect(retry).toBeEnabled()
    await expect(cv).toHaveValue(cvVersion)
    await expect(cv).toBeDisabled()
    await expect(coverLetter).toHaveValue(coverLetterVersion)
    await expect(coverLetter).toBeDisabled()
    await expect(date).toHaveValue(dateOf(-2))
    expect(count(state, overview)).toBe(overviewReads + 1)
    expect(bodiesOf(state, create)).toEqual([submitted])

    await retry.press('Enter')
    await expect(form).toHaveCount(0)
    const history = search.locator('details.home-page__application-history')
    await history.getByText('Applications (1)', { exact: true }).press('Enter')
    await expect(history.getByRole('listitem')).toContainText(`CV version: ${cvVersion}`)
    await expect(history.getByRole('listitem')).toContainText(`Cover letter version: ${coverLetterVersion}`)
    await expect(history.getByRole('listitem')).not.toContainText(wrongVersion)
    expect(bodiesOf(state, create)).toEqual([submitted, submitted])
    expect(state.writes.map(write => write.key)).toEqual([create, create])
    expect(state.applications).toHaveLength(1)
    expect(postingReads()).toEqual(expectedReads)
    expect(state.unexpected).toEqual([])
  })
}

test('HF-APP-REC an application is recorded only by an explicit submit and every related area follows', async ({ page, context, baseURL }) => {
  const cardA = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const cardB = cardOf(2, SMALL_TITLE, 'Kleine Firma GmbH (DEMO)')
  const state = makeState({ cards: [cardA, cardB] })
  await installHome({ context, baseURL, state })
  await openHome(page, VIEWPORTS[0])
  const posts = () => bodiesOf(state, 'POST /home/applications')
  const jobs = page.getByRole('list', { name: 'Recent saved jobs' }).getByRole('listitem')
  const search = region(page, 'Your search')

  // Saving a job is not applying: two saved Cards, no application, no POST.
  await expect(jobs).toHaveCount(2)
  await expect(jobs.nth(0)).toContainText('Saved · No application')
  await expect(jobs.nth(1)).toContainText('Saved · No application')
  await expect(metric(page, 'Active applications')).toHaveText('0')
  await expect(page.locator('details.home-page__application-history')).toHaveCount(0)
  expect(posts()).toHaveLength(0)

  // Cancel closes the form without a write and returns focus to the section heading.
  await jobs.nth(1).getByRole('button', { name: 'Record application' }).click()
  const form = page.getByRole('form', { name: 'Record application' })
  await expect(form).toBeVisible()
  await expect(form.getByLabel('Job')).toHaveValue(cardB.card_key)
  await form.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(form).toHaveCount(0)
  await expect(heading(page, 'Your search')).toBeFocused()
  expect(posts()).toHaveLength(0)

  // Opening from the section action leaves the select empty. Submitting it empty sends nothing.
  await search.getByRole('button', { name: 'Record application', exact: true }).click()
  await expect(form.getByLabel('Job')).toHaveValue('')
  await form.getByRole('button', { name: 'Record application', exact: true }).click()
  await settle(page)
  expect(posts(), 'an empty job selection is blocked in the browser and never posted').toHaveLength(0)
  await expect(form).toBeVisible()

  // The explicit submit sends exactly the chosen job and date.
  await form.getByLabel('Job').selectOption(cardA.card_key)
  await expect(form.getByText(/Selected job:/)).toContainText(LONG_COMPANY)
  await form.getByLabel('Application date').fill(dateOf(0))
  await form.getByRole('textbox', { name: 'CV version used (optional)', exact: true }).fill('   ')
  const coverLetter = form.getByRole('textbox', { name: 'Cover letter version used (optional)', exact: true })
  const invisibleVersion = '\u200b\u0085\u200b'
  await coverLetter.fill(invisibleVersion)
  await expect(coverLetter).toHaveValue(invisibleVersion)
  await form.getByRole('button', { name: 'Record application', exact: true }).click()
  await expect(form).toHaveCount(0)
  expect(posts()).toEqual([{ application_id: expect.stringMatching(UUID_PATTERN), card_key: cardA.card_key, applied_on: dateOf(0) }])

  // Every consumer of the same fact updates, and focus lands on the Your search heading.
  await expect(heading(page, 'Your search')).toBeFocused()
  await expect(metric(page, 'Active applications')).toHaveText('1')
  await expect(metric(page, 'Awaiting reply')).toHaveText('1')
  await expect(jobs.nth(0)).toContainText('Application: applied')
  await expect(jobs.nth(0).getByRole('button', { name: 'Record application' })).toHaveCount(0)
  await expect(jobs.nth(1).getByRole('button', { name: 'Record application' })).toBeVisible()
  await page.locator('details.home-page__application-history > summary').click()
  await expect(page.locator('details.home-page__application-history > summary')).toHaveText('Applications (1)')
  await expect(page.locator('details.home-page__application-history li')).toContainText(`${LONG_TITLE} · applied`)
  await expect(region(page, 'Recent activity').getByRole('listitem')).toHaveText([/Application recorded/])
  await expect(page.locator('.home-page__summary')).toHaveText(/\b1\b active application\b/)

  // Deleting the Card elsewhere does not cascade: the application and its activity remain,
  // and a refreshed Home names the missing job instead of dropping or inventing it.
  state.cards = state.cards.filter((card) => card.card_key !== cardA.card_key)
  await page.getByRole('button', { name: 'Refresh UI', exact: true }).click()
  await expect(page.locator('details.home-page__application-history li')).toContainText('Job deleted · applied')
  await expect(region(page, 'Recent activity').getByRole('listitem')).toContainText('Application recorded · Job deleted')
  await expect(metric(page, 'Active applications')).toHaveText('1')
  await expect(jobs).toHaveCount(1)
  expect(posts(), 'refreshing never writes').toHaveLength(1)
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('R004-03 old Home overviews still render recorded applications without extra reads', async ({ page, context, baseURL }) => {
  const state = makeState(seededRecords())
  await installHome({ context, baseURL, state, routes: {
    'GET /home/overview': (route, request) => {
      const overview = state.overview(new URL(request.url()).searchParams)
      return route.fulfill({ json: {
        ...overview,
        applications: overview.applications.map(({ record, card_missing }) => ({ record, card_missing })),
      } })
    },
  } })
  await openHome(page, VIEWPORTS[0])
  const history = page.locator('details.home-page__application-history')
  await history.locator(':scope > summary').press('Enter')
  await expect(history.getByRole('textbox', { name: 'Filter by CV or cover letter version', exact: true })).toHaveCount(0)
  await expect(history.getByRole('listitem').filter({ hasText: LONG_TITLE })).toContainText('· applied')
  await expect(history.getByRole('listitem').filter({ hasText: 'Job deleted' })).toContainText('· interviewing')
  expect(state.calls.filter(call => call.startsWith('GET /posting/card'))).toEqual([])
  expect(state.writes).toEqual([])
  expect(state.unexpected).toEqual([])
})

for (const viewport of VIEWPORTS) {
  test(`Home plans an application-history follow-up in place at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    const tablet = viewport.width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const saved = cardOf(1, LONG_TITLE, LONG_COMPANY)
    const currentTitle = `${LONG_TITLE} – aktualisiert`
    const currentCompany = `${LONG_COMPANY} – Standort Nord`
    const current = cardOf(1, currentTitle, currentCompany)
    const application = {
      application_id: uuid(660), card_key: saved.card_key, status: 'interviewing', applied_on: dateOf(-2),
      created_at: iso(-2), updated_at: iso(-2),
    }
    const linkedEvent = event(6, 'Termin zur Vorbereitung des Fachgesprächs (DEMO)', 'other', iso(3, 10), { card_key: saved.card_key })
    const state = makeState({ cards: [saved], applications: [application], events: [linkedEvent] })
    const detailRead = `GET /posting/card/${saved.card_key}`
    const postingReads = () => state.calls.filter(call => call.startsWith('GET /posting/'))
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
    await installHome({ context, baseURL, state, routes: { [detailRead]: route => route.fulfill({ json: current }) } })
    await openHome(page, viewport)

    const upcoming = region(page, 'Upcoming')
    const draft = upcoming.getByRole('form', { name: 'Add event', exact: true })
    const title = draft.getByLabel('Event title', { exact: true })
    const starts = draft.getByLabel('Starts (local time)', { exact: true })
    const upcomingHeading = heading(page, 'Upcoming')
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    await history.getByText('Applications (1)', { exact: true }).press('Enter')
    const fromApplication = history.getByRole('button', { name: `View linked job: ${LONG_TITLE}`, exact: true })
    const dialog = page.getByRole('dialog')
    const plan = dialog.getByRole('button', { name: 'Plan follow-up', exact: true })
    async function openLinkedJob(opener) {
      const priorReads = postingReads()
      await opener.press('Enter')
      await expect(dialog.getByRole('heading', { name: currentTitle, exact: true })).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: 'Record application', exact: true })).toHaveCount(0)
      expect(postingReads()).toEqual([...priorReads, detailRead])
    }
    async function startFollowUp() {
      await openLinkedJob(fromApplication)
      const priorReads = postingReads()
      const priorOverview = count(state, 'GET /home/overview')
      await plan.press('Enter')
      await expect(dialog).toHaveCount(0)
      await expect(title).toHaveValue('Follow up')
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(title).toBeFocused()
      await expect(draft.getByRole('combobox', { name: 'Event type', exact: true })).toHaveValue('other')
      await expect(starts).toHaveValue('')
      await expect(draft.getByLabel('Ends (optional)', { exact: true })).toHaveValue('')
      await expect(draft.getByText(/Selected job:/)).toContainText(currentTitle)
      await expect(draft.getByText(/Selected job:/)).toContainText(currentCompany)
      await expect(history).toHaveAttribute('open', '')
      expect(postingReads()).toEqual(priorReads)
      expect(count(state, 'GET /home/overview')).toBe(priorOverview)
      expect(state.writes).toEqual([])
    }

    expect(postingReads()).toEqual([])
    if (tablet) {
      await upcoming.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
      await title.fill(LONG_EVENT)
      await starts.fill(localInput(2, 9, 30))
      await openLinkedJob(fromApplication)
      await expect(plan).toHaveCount(0)
      await page.getByRole('form', { name: 'Add event', exact: true, includeHidden: true })
        .getByRole('button', { name: 'Cancel editing', exact: true, includeHidden: true }).evaluate(cancel => {
          const card = document.querySelector('dialog.posting-card-details[open]')
          const close = card.close
          const schedule = window.requestAnimationFrame
          const cancelFrame = window.cancelAnimationFrame
          const frameId = schedule.call(window, () => {})
          let pendingReturn
          // Delay the Card's focus callback until the editor has received the next keyboard action.
          card.close = (...args) => {
            close.apply(card, args)
            delete card.close
            window.requestAnimationFrame = callback => {
              window.requestAnimationFrame = schedule
              pendingReturn = callback
              return frameId
            }
          }
          window.cancelAnimationFrame = id => {
            if (id === frameId) pendingReturn = undefined
            cancelFrame.call(window, id)
          }
          cancel.addEventListener('click', () => {
            window.requestAnimationFrame = callback => {
              window.requestAnimationFrame = schedule
              window.cancelAnimationFrame = cancelFrame
              return schedule.call(window, time => { pendingReturn?.(time); callback(time) })
            }
          }, { once: true })
        })
      await page.keyboard.press('Escape')
      await expect(fromApplication).toBeFocused()
      await expect(title).toHaveValue(LONG_EVENT)
      await expect(starts).toHaveValue(localInput(2, 9, 30))
      await draft.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
      await expect(draft).toHaveCount(0)
      await expect(upcomingHeading).toBeFocused()
    } else {
      const fromEvent = upcoming.getByRole('button', { name: `View linked job: ${linkedEvent.title}`, exact: true })
      await openLinkedJob(fromEvent)
      await expect(plan).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(fromEvent).toBeFocused()
    }

    await startFollowUp()
    await draft.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('application-history-follow-up-draft.png'), animations: 'disabled' })
    if (tablet) {
      await draft.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
      await expect(draft).toHaveCount(0)
      await expect(upcomingHeading).toBeFocused()
      expect(state.writes).toEqual([])
      await startFollowUp()
    }

    const readsBeforeSave = postingReads()
    await starts.fill(localInput(4, 11, 30))
    await draft.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
    await expect(draft).toHaveCount(0)
    await expect(upcomingHeading).toBeFocused()
    await expect(upcoming.getByRole('button', { name: 'View linked job: Follow up', exact: true })).toBeVisible()
    await expect(history.getByRole('listitem')).toHaveCount(1)
    await expect(history.getByRole('listitem')).toContainText(`${LONG_TITLE} · interviewing`)
    expect(state.applications).toEqual([application])
    expect(state.writes).toEqual([{ key: 'POST /home/events', path: '/home/events', body: {
      event_id: expect.stringMatching(UUID_PATTERN), title: 'Follow up', kind: 'other',
      starts_at: iso(4, 11, 30), ends_at: null, cancelled: false, card_key: saved.card_key,
    } }])
    expect(postingReads()).toEqual(readsBeforeSave)
    expect(state.unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`Home opens application-scoped Activity from history at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    const tablet = viewport.width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const currentTitle = `${LONG_TITLE} – Schwerpunkt kommunale Verkehrsnetze`
    const projectedTitle = `${currentTitle} – Standort Nord`
    const older = cardOf(7, currentTitle, LONG_COMPANY)
    const duplicate = cardOf(8, currentTitle, LONG_COMPANY)
    const missingKey = uuid(998)
    const targetKey = tablet ? missingKey : older.card_key
    const version = 'Lebenslauf – Überarbeitung für Verkehrsplanung und barrierefreie Fahrgastinformation (DEMO)'
    const duplicateVersion = `${version} – Zweite Bewerbung`
    const versionQuery = 'U\u0308BERARBEITUNG'
    const dateRange = tablet ? '90' : '30'
    const applicationStatus = tablet ? 'withdrawn' : 'interviewing'
    const recentCards = Array.from({ length: 5 }, (_, index) => cardOf(index + 1, `Neuere gespeicherte Stelle ${index + 1} (DEMO)`, LONG_COMPANY))
    const applications = [
      { application_id: uuid(730), card_key: older.card_key, status: 'interviewing', cv_version: tablet ? undefined : version, applied_on: dateOf(-29) },
      { application_id: uuid(731), card_key: duplicate.card_key, status: applicationStatus, cv_version: duplicateVersion, applied_on: dateOf(-12) },
      { application_id: uuid(732), card_key: missingKey, status: 'withdrawn', cv_version: tablet ? version : undefined, applied_on: dateOf(-89) },
    ].map(record => ({ ...record, created_at: iso(-12, 9), updated_at: iso(-12, 9) }))
    const target = activity(41, tablet ? 'application_status_changed' : 'application_recorded', iso(-12, 9), 'application:target', targetKey)
    const other = activity(42, 'application_status_changed', iso(0, 9), 'application:other', duplicate.card_key)
    const saved = activity(43, 'card_saved', iso(-1, 9), 'card:target', targetKey)
    const state = makeState({ cards: [...recentCards, older, duplicate], applications, activities: [target, other, saved] })
    const period = {
      from: iso(-29, 0), to: iso(1, 0), include_linked_jobs: 'true',
      include_application_statuses: 'true', include_application_origins: 'true', include_interview_origins: 'true',
    }
    const scopedPeriod = { ...period, application_id: tablet ? applications[2].application_id : applications[0].application_id }
    const week = { ...scopedPeriod, from: iso(-6, 0) }
    const activityReads = []
    const overviewReads = []
    const annualActivityReads = []
    const releaseActivity = deferred()
    let heldHomeOverview
    let overviewUnavailable = false
    let failedOverviewReads = 0
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) {
        diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
      }
    })
    await installHome({ context, baseURL, state, routes: {
      'GET /home/overview': async (route, request, ok) => {
        overviewReads.push(Object.fromEntries(new URL(request.url()).searchParams))
        if (heldHomeOverview) await heldHomeOverview.promise
        if (overviewUnavailable) {
          failedOverviewReads += 1
          return route.fulfill({ status: 503, json: { detail: 'Synthetic overview unavailable' } })
        }
        return ok()
      },
      'GET /home/activity': async (route, request, ok) => {
        const query = Object.fromEntries(new URL(request.url()).searchParams)
        if (!query.include_linked_jobs) {
          annualActivityReads.push(query)
          return ok()
        }
        activityReads.push(query)
        if (activityReads.length === 1) {
          if (tablet) return route.fulfill({ status: 503, json: { detail: 'Synthetic activity unavailable' } })
          await releaseActivity.promise
        }
        const events = state.activities.filter(event => event.occurred_at >= query.from && event.occurred_at < query.to)
        return route.fulfill({ json: {
          events, recording_started_at: target.occurred_at,
          ...(tablet ? {} : { linked_jobs: [...new Set(events.map(event => event.card_key))].map(cardKey => ({
            card_key: cardKey, card_title: projectedTitle, card_missing: false,
          })) }),
          application_statuses: [
            { event_id: target.event_id, status: tablet ? 'withdrawn' : 'applied' },
            { event_id: other.event_id, status: 'rejected' },
          ].filter(item => events.some(event => event.event_id === item.event_id)),
        } })
      },
    } })
    await openHome(page, viewport)
    const recent = page.getByRole('list', { name: 'Recent saved jobs', exact: true })
    await expect(recent.getByRole('listitem')).toHaveCount(5)
    await expect(recent).not.toContainText(currentTitle)
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    await history.getByText('Applications (3)', { exact: true }).press('Enter')
    const targetRow = history.getByRole('listitem').filter({ has: page.getByText(`CV version: ${version}`, { exact: true }) })
    const open = targetRow.getByRole('button', { name: 'View application activity', exact: true })
    const duplicateOpen = history.getByRole('listitem').filter({ has: page.getByText(`CV version: ${duplicateVersion}`, { exact: true }) })
      .getByRole('button', { name: 'View application activity', exact: true })
    const versionFilter = history.getByRole('textbox', { name: 'Filter by CV or cover letter version', exact: true })
    const dateFilter = history.getByRole('combobox', { name: 'Application date range', exact: true })
    const statusFilter = history.getByRole('combobox', { name: 'Application status', exact: true })
    await dateFilter.selectOption(dateRange)
    await statusFilter.selectOption(applicationStatus)
    await versionFilter.fill(versionQuery)
    await expect(history.getByRole('status')).toHaveText('2 matching applications')
    await expect(open).toHaveAccessibleDescription(tablet ? 'Job deleted' : currentTitle)
    if (!tablet) {
      await expect(duplicateOpen).toHaveAccessibleDescription(currentTitle)
      const change = targetRow.getByRole('button', { name: 'Change status', exact: true })
      await change.press('Enter')
      const draft = targetRow.getByRole('form', { name: 'Change application status', exact: true })
      await draft.getByRole('combobox', { name: 'Status', exact: true }).selectOption('offer')
      await expect(open).toBeDisabled()
      await draft.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
      await expect(draft).toHaveCount(0)
      await expect(change).toBeFocused()
      await expect(open).toBeEnabled()
    }
    expect(activityReads).toEqual([])

    const main = page.getByRole('main')
    const heading = main.getByRole('heading', { name: 'Activity', level: 1, exact: true })
    const filter = main.getByRole('checkbox', { name: 'Application activity only', exact: true })
    const range = main.getByRole('combobox', { name: 'Time range', exact: true })
    const scope = main.getByText(/^Activity for /)
    const rows = main.getByRole('listitem')
    const back = main.getByRole('button', { name: 'Back to applications', exact: true })
    try {
      await open.press('Enter')
      await expect(heading).toBeFocused()
      await expect(filter).toBeChecked()
      await expect(range).toHaveValue('30')
      await expect(scope).toHaveText(tablet ? 'Activity for a deleted job' : `Activity for ${currentTitle}`)
      await expect(back).toBeVisible()
      if (!tablet) {
        await page.keyboard.press('Tab')
        await expect(back).toBeFocused()
      }
      await expect.poll(() => activityReads).toEqual([scopedPeriod])
      if (tablet) {
        await expect(main.getByRole('alert')).toHaveText('Activity could not be loaded. Please retry.')
        await main.getByRole('button', { name: 'Retry activity', exact: true }).press('Enter')
      } else await expect(main.getByRole('status')).toHaveText('Loading activity…')
    } finally {
      releaseActivity.resolve()
    }

    await expect(scope).toHaveText(tablet ? 'Activity for a deleted job' : `Activity for ${projectedTitle}`)
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText(tablet ? 'Application status changed · Withdrawn' : 'Application recorded · Applied')
    if (tablet) {
      await expect(rows.getByText('Job deleted', { exact: true })).toBeVisible()
      await expect(rows.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
    } else await expect(rows).toContainText(`Current job: ${projectedTitle}`)
    await page.screenshot({ path: testInfo.outputPath('home-application-activity-scope.png'), animations: 'disabled' })
    if (tablet) {
      await range.press('Home')
      await expect(range).toHaveValue('7')
      await expect(filter).toBeChecked()
      await expect(scope).toHaveText('Activity for a deleted job')
      await expect(main.getByText('No application activity recorded for this job in the last 7 days.', { exact: true })).toBeVisible()
      await expect(rows).toHaveCount(0)
    }

    await main.getByRole('button', { name: 'Clear job filter', exact: true }).press('Enter')
    await expect(scope).toHaveCount(0)
    await expect(heading).toBeFocused()
    await expect(back).toBeVisible()
    await expect(filter).toBeChecked()
    await expect(range).toHaveValue(tablet ? '7' : '30')
    await expect(rows).toHaveCount(tablet ? 1 : 2)
    const otherRow = rows.filter({ hasText: 'Application status changed · Rejected' })
    if (tablet) await expect(otherRow.getByRole('button', { name: 'Open job', exact: true })).toBeVisible()
    else await expect(otherRow).toContainText(`Current job: ${projectedTitle}`)
    expect(activityReads).toEqual(tablet ? [scopedPeriod, scopedPeriod, week] : [scopedPeriod])
    expect(state.calls.filter(call => call.startsWith('GET /posting/'))).toEqual([])
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
    if (tablet) {
      expect(diagnostics.length).toBeLessThanOrEqual(1)
      for (const diagnostic of diagnostics) {
        expect(diagnostic).toEqual({ type: 'error', url: expect.stringContaining(`${API}/home/activity?`), text: expect.stringContaining('503') })
      }
    } else expect(diagnostics).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('home-application-activity-cleared.png'), animations: 'disabled' })
    if (tablet) {
      await range.press('ArrowDown')
      await expect(range).toHaveValue('30')
      await expect(rows).toHaveCount(2)
      const deletedActivity = rows.filter({ hasText: 'Application status changed · Withdrawn' })
      await expect(deletedActivity.getByText('Job deleted', { exact: true })).toBeVisible()
      await expect(deletedActivity.getByRole('button', { name: 'Open job', exact: true })).toHaveCount(0)
      expect(activityReads).toEqual([scopedPeriod, scopedPeriod, week, period])
      expect(state.calls.filter(call => call.startsWith('GET /posting/'))).toEqual([])
      expect(state.writes).toEqual([])
      expect(state.unexpected).toEqual([])
    }

    const overviewBeforeBack = overviewReads.length
    const annualBeforeBack = annualActivityReads.length
    const activityBeforeBack = activityReads.length
    if (tablet) state.applications = state.applications.filter(record => record.card_key !== targetKey)
    else overviewUnavailable = true
    await back.press('Enter')
    if (!tablet) {
      const retryHome = main.getByRole('button', { name: 'Retry Home', exact: true })
      await expect(retryHome).toBeEnabled()
      await expect(retryHome).toBeFocused()
      await expect(history).toHaveCount(0)
      expect(failedOverviewReads).toBeGreaterThan(0)
      overviewUnavailable = false
      const overviewBeforeRetry = overviewReads.length
      await page.keyboard.press('Enter')
      await expect(history).toHaveAttribute('open', '')
      expect(overviewReads).toHaveLength(overviewBeforeRetry + 1)
    }
    await expect(history).toHaveAttribute('open', '')
    await expect(versionFilter).toHaveValue(versionQuery)
    await expect(dateFilter).toHaveValue(dateRange)
    await expect(statusFilter).toHaveValue(applicationStatus)
    await expect.poll(() => annualActivityReads.length).toBeGreaterThan(annualBeforeBack)
    expect(overviewReads.length).toBeGreaterThan(overviewBeforeBack)
    for (const query of overviewReads.slice(overviewBeforeBack)) expect(query).toEqual(overviewReads[0])
    for (const query of annualActivityReads.slice(annualBeforeBack)) expect(query).toEqual(annualActivityReads[0])
    expect(activityReads).toHaveLength(activityBeforeBack)
    if (tablet) {
      const summary = history.getByText('Applications (2)', { exact: true })
      await expect(summary).toBeFocused()
      await expect(summary).toBeInViewport()
      await expect(open).toHaveCount(0)
      await expect(history.getByRole('listitem')).toHaveCount(1)
      await expect(duplicateOpen).toBeVisible()
    } else {
      await expect(open).toBeFocused()
      await expect(open).toBeInViewport()
      await expect(duplicateOpen).not.toBeFocused()
      await expect(history.getByRole('listitem')).toHaveCount(2)
    }
    await page.screenshot({ path: testInfo.outputPath('home-return-to-recorded-applications.png'), animations: 'disabled' })

    if (tablet) {
      await duplicateOpen.press('Enter')
      await expect(back).toBeVisible()
      heldHomeOverview = deferred()
      const search = page.getByRole('combobox', { name: 'Search jobs and activity', exact: true })
      try {
        await back.press('Enter')
        await expect(main.getByText('Loading Home…', { exact: true })).toBeVisible()
        await page.keyboard.press('Control+k')
        await expect(search).toBeFocused()
      } finally {
        heldHomeOverview.resolve()
      }
      await expect(history).toHaveAttribute('open', '')
      await expect(versionFilter).toHaveValue(versionQuery)
      await expect(dateFilter).toHaveValue(dateRange)
      await expect(statusFilter).toHaveValue(applicationStatus)
      await expect(search).toBeFocused()
      await page.keyboard.press('Escape')
    } else {
      await mainNavigation(page).getByRole('button', { name: 'Activity', exact: true }).press('Enter')
      await expect(heading).toBeVisible()
      await expect(back).toHaveCount(0)
      await expect(scope).toHaveCount(0)
      await expect(filter).not.toBeChecked()
    }
    await expect.poll(() => activityReads.length).toBe(activityBeforeBack + 1)
    expect(activityReads.at(-1)).toEqual(tablet ? { ...period, application_id: applications[1].application_id } : period)
    expect(state.calls.filter(call => call.startsWith('GET /posting/'))).toEqual([])
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
    if (!tablet) {
      expect(diagnostics.length).toBeLessThanOrEqual(failedOverviewReads)
      for (const diagnostic of diagnostics) {
        expect(diagnostic).toEqual({ type: 'error', url: expect.stringContaining(`${API}/home/overview?`), text: expect.stringContaining('503') })
      }
    }
  })
}

test('Home application Activity waits for a verified title when older Home omitted it', async ({ page, context, baseURL }) => {
  const older = cardOf(7, LONG_TITLE, LONG_COMPANY)
  const recentCards = Array.from({ length: 5 }, (_, index) => cardOf(index + 1, `Neuere Stelle ${index + 1} (DEMO)`, LONG_COMPANY))
  const application = { application_id: uuid(733), card_key: older.card_key, status: 'applied',
    applied_on: dateOf(-4), created_at: iso(-4, 9), updated_at: iso(-4, 9) }
  const recorded = activity(49, 'application_recorded', iso(-4, 9), 'application:older', older.card_key)
  const state = makeState({ cards: [...recentCards, older], applications: [application], activities: [recorded] })
  const releaseActivity = deferred()
  const activityReads = []
  const detailPath = `/posting/card/${older.card_key}`
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) {
      diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
    }
  })
  await installHome({ context, baseURL, state, routes: {
    'GET /home/overview': (route, request) => {
      const data = state.overview(new URL(request.url()).searchParams)
      return route.fulfill({ json: { ...data, applications: data.applications.map(({ record, card_missing }) => ({ record, card_missing })) } })
    },
    'GET /home/activity': async (route, request, ok) => {
      const query = Object.fromEntries(new URL(request.url()).searchParams)
      if (!query.include_linked_jobs) return ok()
      activityReads.push(query)
      if (activityReads.length > 1) return ok()
      await releaseActivity.promise
      return route.fulfill({ json: { ...state.activityData(), linked_jobs: [{ card_key: older.card_key, card_title: null, card_missing: false }] } })
    },
    [`GET ${detailPath}`]: route => route.fulfill({ status: 404, json: { detail: 'Posting card not found' } }),
  } })
  await openHome(page, VIEWPORTS[0])
  const history = region(page, 'Your search').locator('details.home-page__application-history')
  await history.getByText('Applications (1)', { exact: true }).press('Enter')
  const row = history.getByRole('listitem')
  await expect(row.getByText('Saved job', { exact: true })).toBeVisible()
  const open = row.getByRole('button', { name: 'View application activity', exact: true })
  await expect(open).toHaveAccessibleDescription('Saved job')
  const main = page.getByRole('main')
  const scope = main.getByText(/^Activity for /)
  try {
    await open.press('Enter')
    await expect(scope).toHaveText('Activity for Saved job')
    await expect(main.getByRole('status')).toHaveText('Loading activity…')
  } finally {
    releaseActivity.resolve()
  }
  await expect(scope).toHaveText('Activity for Untitled job')
  const activityRow = main.getByRole('listitem')
  await expect(activityRow).toContainText('Current job: Untitled job')
  const period = {
    from: iso(-29, 0), to: iso(1, 0), include_linked_jobs: 'true',
    include_application_statuses: 'true', include_application_origins: 'true', include_interview_origins: 'true',
    application_id: application.application_id,
  }
  expect(activityReads).toEqual([period])
  expect(state.calls.filter(call => call.startsWith('GET /posting/'))).toEqual([])
  const refresh = main.getByRole('button', { name: 'Refresh activity', exact: true })
  await refresh.press('Enter')
  await expect.poll(() => activityReads).toEqual([period, period])
  await expect(refresh).toBeEnabled()
  await expect(scope).toHaveText('Activity for Untitled job')
  const openJob = activityRow.getByRole('button', { name: 'Open job', exact: true })
  await openJob.press('Enter')
  await expect(scope).toHaveText('Activity for a deleted job')
  await expect(activityRow.getByText('Job deleted', { exact: true })).toBeVisible()
  await expect(openJob).toHaveCount(0)
  await expect(refresh).toBeFocused()
  expect(activityReads).toEqual([period, period])
  expect(state.calls.filter(call => call.startsWith('GET /posting/'))).toEqual([`GET ${detailPath}`])
  expect(state.writes).toEqual([])
  expect(state.unexpected).toEqual([])
  expect(diagnostics.length).toBeLessThanOrEqual(1)
  for (const diagnostic of diagnostics) {
    expect(diagnostic).toEqual({ type: 'error', url: `${API}${detailPath}`, text: expect.stringContaining('404') })
  }
})

for (const viewport of VIEWPORTS) {
  test(`Home opens current jobs from older recorded applications at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    const tablet = viewport.width === 900
    if (tablet) await page.emulateMedia({ reducedMotion: 'reduce' })
    const older = cardOf(6, LONG_TITLE, LONG_COMPANY)
    const currentTitle = `${LONG_TITLE} – aktualisiert`
    const current = cardOf(6, currentTitle, `${LONG_COMPANY} – Standort Nord`)
    const recentCards = Array.from({ length: 5 }, (_, index) => cardOf(index + 1, `Neuere gespeicherte Stelle ${index + 1} (DEMO)`, LONG_COMPANY))
    const applications = [
      { application_id: uuid(650), card_key: older.card_key, status: 'interviewing' },
      { application_id: uuid(651), card_key: uuid(999), status: 'withdrawn' },
    ].map(record => ({ ...record, applied_on: dateOf(-2), created_at: iso(-2, 9), updated_at: iso(-2, 9) }))
    const state = makeState({ cards: [...recentCards, older], applications })
    const detailPath = `/posting/card/${older.card_key}`
    const detailRead = `GET ${detailPath}`
    const postingReads = () => state.calls.filter(call => call.startsWith('GET /posting/'))
    const held = deferred()
    const replied = deferred()
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) {
        diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
      }
    })
    await installHome({ context, baseURL, state, routes: {
      [detailRead]: async route => {
        const reads = count(state, detailRead)
        if (reads === 1 && tablet) {
          await held.promise
          try { await route.fulfill({ json: older }) } finally { replied.resolve() }
          return
        }
        if (reads === 1) return route.fulfill({ status: 503, json: { detail: 'Synthetic detail outage' } })
        if (!tablet && reads === 3) return route.fulfill({ status: 404, json: { detail: 'Posting card not found' } })
        return route.fulfill({ json: current })
      },
    } })
    await openHome(page, viewport)
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    const summary = history.getByText('Applications (2)', { exact: true })
    const row = history.getByRole('listitem').filter({ hasText: LONG_TITLE })
    const missingRow = history.getByRole('listitem').filter({ hasText: 'Job deleted · withdrawn' })
    const opener = row.getByRole('button', { name: `View linked job: ${LONG_TITLE}`, exact: true })
    const dialog = page.getByRole('dialog')
    await expect(page.getByRole('list', { name: 'Recent saved jobs', exact: true })).not.toContainText(LONG_TITLE)
    await summary.press('Enter')
    await expect(opener).toHaveText('View linked job')
    await expect(missingRow).toBeVisible()
    await expect(missingRow.getByRole('button', { name: /View linked job/ })).toHaveCount(0)
    expect(postingReads()).toEqual([])
    await history.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('older-application-actions.png'), animations: 'disabled' })

    try {
      await opener.press('Enter')
      await expect.poll(postingReads).toEqual([detailRead])
      if (tablet) {
        await summary.press('Enter')
        await expect(history).not.toHaveAttribute('open', '')
        await summary.press('Enter')
        await expect(history).toHaveAttribute('open', '')
        await expect(summary).toBeFocused()
        await expect(dialog).toHaveCount(0)
        expect(postingReads()).toEqual([detailRead])
        await expect(opener).toBeEnabled()
        await opener.press('Enter')
        await expect(dialog.getByRole('heading', { name: currentTitle, exact: true })).toBeVisible()
      } else {
        await expect(history.getByRole('alert')).toHaveText('Could not open the linked job. Try again.')
        await expect(opener).toBeFocused()
      }
    } finally {
      held.resolve()
    }
    if (tablet) {
      await replied.promise
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(dialog.getByRole('heading', { name: LONG_TITLE, exact: true })).toHaveCount(0)
    } else {
      await expect(dialog).toHaveCount(0)
      await page.keyboard.press('Enter')
    }

    await expect(dialog.getByRole('heading', { name: currentTitle, exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Review match', exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('older-application-current-card.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
    expect(postingReads()).toEqual([detailRead, detailRead])

    if (!tablet) {
      state.cards = state.cards.filter(card => card.card_key !== older.card_key)
      await page.keyboard.press('Enter')
      await expect(history.getByRole('alert')).toHaveText('This linked job is no longer available.')
      await expect(dialog).toHaveCount(0)
      await page.getByRole('button', { name: 'Refresh UI', exact: true }).press('Enter')
      await expect(history.getByRole('listitem').filter({ hasText: 'Job deleted · interviewing' })).toBeVisible()
      await expect(history.getByRole('button', { name: /View linked job/ })).toHaveCount(0)
      expect(postingReads()).toEqual([detailRead, detailRead, detailRead])
      expect(diagnostics.length).toBeLessThanOrEqual(2)
      for (const diagnostic of diagnostics) {
        expect(diagnostic).toEqual({ type: 'error', url: `${API}${detailPath}`, text: expect.stringMatching(/503|404/) })
      }
    } else {
      await page.keyboard.press('Enter')
      await expect(dialog.getByRole('heading', { name: currentTitle, exact: true })).toBeVisible()
      const plan = dialog.getByRole('button', { name: 'Plan follow-up', exact: true })
      await plan.focus()
      await expect(plan).toBeFocused()
      state.cards = state.cards.filter(card => card.card_key !== older.card_key)
      await page.clock.setFixedTime(dayAt(1, 0, 1))
      await expect(history.locator('li').filter({ hasText: 'Job deleted · interviewing' })).toHaveCount(1)
      await expect(plan).toHaveCount(0)
      await expect(dialog).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(summary).toBeFocused()
      expect(postingReads()).toEqual([detailRead, detailRead, detailRead])
      expect(diagnostics).toEqual([])
    }
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`R004-03 older applications have distinct job names at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    const oldAlias = 'Übersicht zur Werkstudentenstelle für datengestützte Fahrgastinformation und barrierefreie Verkehrsplanung (DEMO)'
    const oldTitle = 'Praktikum (m/w/d) für Planung kommunaler Energieversorgungsnetze und nachhaltige Infrastruktur in Berlin (DEMO)'
    const olderWithAlias = { ...cardOf(6, LONG_TITLE, LONG_COMPANY), posting_alias: oldAlias }
    const olderWithTitle = cardOf(7, oldTitle, LONG_COMPANY)
    const savedApplications = [
      { application_id: uuid(601), card_key: olderWithAlias.card_key, status: 'applied' },
      { application_id: uuid(602), card_key: olderWithTitle.card_key, status: 'interviewing' },
      { application_id: uuid(603), card_key: uuid(999), status: 'withdrawn' },
    ].map(record => ({ ...record, applied_on: dateOf(-1), created_at: iso(-1, 9), updated_at: iso(-1, 9) }))
    const recentCards = Array.from({ length: 5 }, (_, index) => cardOf(index + 1, `Neuere gespeicherte Stelle ${index + 1} (DEMO)`, LONG_COMPANY))
    const state = makeState({ cards: [...recentCards, olderWithAlias, olderWithTitle], applications: savedApplications })
    await installHome({ context, baseURL, state })
    await openHome(page, viewport)
    const history = page.locator('details.home-page__application-history')
    const recent = page.getByRole('list', { name: 'Recent saved jobs' })
    await expect(recent.getByRole('listitem')).toHaveCount(5)
    await expect(recent).not.toContainText(oldAlias)
    await expect(recent).not.toContainText(oldTitle)
    await history.locator(':scope > summary').press('Enter')
    await expect(history.getByRole('listitem')).toHaveCount(3)
    await expect(history.getByRole('listitem').filter({ hasText: 'Job deleted · withdrawn' })).toHaveCount(1)

    for (const [title, status] of [[oldAlias, 'applied'], [oldTitle, 'interviewing']]) {
      const row = history.getByRole('listitem').filter({ hasText: title })
      const change = row.getByRole('button', { name: 'Change status', exact: true })
      const form = row.getByRole('form', { name: 'Change application status', exact: true })
      await expect(row).toContainText(`${title} · ${status}`)
      await expect(change).toHaveAccessibleDescription(title)
      await change.press('Enter')
      await expect(form.getByRole('combobox', { name: 'Status', exact: true })).toHaveValue(status)
      await form.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
      await expect(change).toBeFocused()
    }

    expect(state.calls.filter(call => call.startsWith('GET /posting/card'))).toEqual([])
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
    expect(await horizontalProblems(page)).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('older-applications.png') })
  })

  test(`NS-05 application status saves explicitly and reconciles a lost response at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    const state = makeState(seededRecords())
    const applicationId = state.applications[0].application_id
    const key = 'PATCH /home/applications/:id'
    const path = `/home/applications/${applicationId}`
    const write = (status) => ({ key, path, body: { status } })
    const browserErrors = []
    page.on('pageerror', (error) => browserErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() !== 'error') return
      const expectedFailure = message.location().url === `${API}${path}`
        && /status of 503|net::ERR_FAILED/.test(message.text())
      if (!expectedFailure) browserErrors.push(message.text())
    })
    let attempts = 0
    await installHome({ context, baseURL, state, routes: {
      [key]: (route, request, ok) => {
        attempts += 1
        if (attempts === 1) return route.fulfill({ status: 503, json: { detail: 'home.storage_unavailable' } })
        if (attempts === 2) {
          state.patchApplication(idOf(request), request.postDataJSON())
          return route.abort('failed')
        }
        return ok()
      },
    } })
    await openHome(page, viewport)
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    const row = history.getByRole('listitem').filter({ hasText: LONG_TITLE })
    const change = row.getByRole('button', { name: 'Change status', exact: true })
    const form = row.getByRole('form', { name: 'Change application status', exact: true })
    const status = form.getByRole('combobox', { name: 'Status', exact: true })
    const save = form.getByRole('button', { name: 'Save status', exact: true })
    const alert = row.getByRole('alert')
    const recentJob = page.getByRole('list', { name: 'Recent saved jobs' }).getByRole('listitem').filter({ hasText: LONG_TITLE })
    const statusActivity = region(page, 'Recent activity').getByRole('listitem').filter({ hasText: 'Application status changed' })

    await history.locator(':scope > summary').press('Enter')
    await change.press('Enter')
    await expect(status).toBeFocused()
    await expect(status).toHaveValue('applied')
    await expect(save).toBeDisabled()
    await status.selectOption('rejected')
    await form.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)
    await expect(change).toBeFocused()
    expect(state.writes).toEqual([])

    await change.press('Enter')
    await status.selectOption('interviewing')
    await expect(save).toBeEnabled()
    await expect(recentJob).toContainText('Application: applied')
    await expect(metric(page, 'Active applications')).toHaveText('2')
    await expect(metric(page, 'Awaiting reply')).toHaveText('1')
    expect(state.writes).toEqual([])

    await save.press('Enter')
    await expect(alert).toContainText('draft is still here')
    await expect(status).toHaveValue('interviewing')
    await expect(status).toBeEnabled()
    await expect(recentJob).toContainText('Application: applied')
    expect(state.writes).toEqual([write('interviewing')])
    await frameTargets([['Status draft', status], ['Save rejection', alert]])
    expect(await horizontalProblems(page)).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('application-status-rejected.png') })

    await save.press('Enter')
    await expect(alert).toContainText('Save outcome unknown')
    await expect(status).toHaveValue('interviewing')
    await expect(status).toBeDisabled()
    await expect(form.getByRole('button', { name: 'Retry same request', exact: true })).toBeDisabled()
    expect(state.writes).toEqual([write('interviewing'), write('interviewing')])
    await expect(recentJob).toContainText('Application: applied')
    const overviewReads = count(state, 'GET /home/overview')
    const activityReads = count(state, 'GET /home/activity')
    const check = row.getByRole('button', { name: 'Refresh to check', exact: true })
    await frameTargets([['Pending outcome', alert], ['Readback action', check]])
    await page.screenshot({ path: testInfo.outputPath('application-status-unknown.png') })
    const statusFilter = history.getByRole('combobox', { name: 'Application status', exact: true })
    if (viewport.width === 900) {
      await statusFilter.selectOption('applied')
      await expect(check).toBeVisible()
    }
    await check.press('Enter')

    if (viewport.width === 900) {
      await expect(row).toHaveCount(0)
      await expect(statusFilter).toBeFocused()
      await statusFilter.press('ArrowDown')
      await expect(statusFilter).toHaveValue('interviewing')
      await expect(row).toContainText(`${LONG_TITLE} · interviewing`)
      await expect(form).toHaveCount(0)
      await statusFilter.selectOption('all')
    } else {
      await expect(form).toHaveCount(0)
      await expect(change).toBeFocused()
    }
    await expect(recentJob).toContainText('Application: interviewing')
    await expect(metric(page, 'Active applications')).toHaveText('2')
    await expect(metric(page, 'Awaiting reply')).toHaveText('0')
    await expect(metric(page, 'Interviews in next 7 days')).toHaveText('1')
    await expect(statusActivity).toHaveCount(1)
    expect(count(state, 'GET /home/overview')).toBe(overviewReads + 1)
    expect(count(state, 'GET /home/activity')).toBe(activityReads + 1)
    expect(state.writes).toEqual([write('interviewing'), write('interviewing')])

    await change.press('Enter')
    await expect(status).toHaveValue('interviewing')
    await status.selectOption('offer')
    await save.press('Enter')
    await expect(form).toHaveCount(0)
    await expect(change).toBeFocused()
    await expect(recentJob).toContainText('Application: offer')
    await expect(metric(page, 'Active applications')).toHaveText('1')
    await expect(metric(page, 'Awaiting reply')).toHaveText('0')
    await expect(metric(page, 'Interviews in next 7 days')).toHaveText('1')
    await expect(statusActivity).toHaveCount(2)
    expect(state.writes).toEqual([write('interviewing'), write('interviewing'), write('offer')])
    expect(state.unexpected).toEqual([])
    expect(browserErrors).toEqual([])
    await frameTargets([['Changed application', change], ['Recent job updated', recentJob]])
    expect(await horizontalProblems(page)).toEqual([])
    await page.screenshot({ path: testInfo.outputPath('application-status-saved.png') })
  })
}

const STATUS_PATCH = 'PATCH /home/applications/:id/workspace-status'
const STATUS_RECEIPT = 'GET /home/applications/:id/status-changes/:change_id'

async function verifiedApplicationStatusEditor({ page, context, baseURL, viewport }, {
  loseCommit = false, loseResponse = true, failFirstSavedOverview = false,
} = {}) {
  const file = '7'.repeat(64)
  const copyFile = '8'.repeat(64)
  const header = 'Tracer-Card-Edit-Workspace-File'
  const expectedFile = request => request.headers()['tracer-expected-card-edit-workspace-file']
  const proof = (workspaceFile = file) => ({ [header]: workspaceFile, 'Access-Control-Expose-Headers': header })
  const card = { ...cardOf(7, LONG_TITLE, LONG_COMPANY), revision: 1 }
  const application = { application_id: uuid(810), card_key: card.card_key, status: 'applied',
    applied_on: dateOf(-2), created_at: iso(-2, 9), updated_at: iso(-2, 9), cv_version: 'Original CV (DEMO)' }
  const creation = activity(90, 'application_recorded', iso(-2, 9), `application_recorded:${application.application_id}`, card.card_key)
  const state = makeState({ cards: [card], applications: [application], activities: [creation] })
  const copiedRow = { ...application, cv_version: 'Copied CV (DEMO)' }
  const receipts = new Map()
  const patchScopes = []
  const receiptReads = []
  const activityScopes = []
  let copyForWrite = false
  let copyForReceipt = false
  let responseLost = false
  let savedOverviewFailed = false

  function persist(body, occurredAt = homeNow.toISOString()) {
    const receipt = { change_id: body.change_id, application_id: application.application_id,
      card_key: card.card_key, status: body.status, occurred_at: occurredAt }
    Object.assign(state.applications[0], { status: body.status, updated_at: receipt.occurred_at })
    state.activities.push(activity(90 + state.activities.length, 'application_status_changed', receipt.occurred_at,
      `application_status_changed:${body.change_id}`, card.card_key))
    receipts.set(body.change_id, receipt)
    return receipt
  }

  await installHome({ context, baseURL, state, routes: {
    'GET /home/overview': (route, request) => {
      expect(expectedFile(request)).toBe(file)
      if (failFirstSavedOverview && receipts.size && !savedOverviewFailed) {
        savedOverviewFailed = true
        return route.fulfill({ status: 503, json: { detail: 'home.storage_unavailable' } })
      }
      return route.fulfill({ headers: proof(), json: state.overview(new URL(request.url()).searchParams) })
    },
    'GET /home/activity': (route, request) => {
      const inActivity = new URL(request.url()).searchParams.has('include_linked_jobs')
      if (inActivity) activityScopes.push(expectedFile(request))
      else expect(expectedFile(request)).toBe(file)
      return route.fulfill({ headers: proof(), json: { ...state.activityData(),
        linked_jobs: [{ card_key: card.card_key, card_title: LONG_TITLE, card_missing: false }],
        application_statuses: [{ ...application, event_id: creation.event_id }, ...state.activities.slice(1).map(entry => {
          const changeId = entry.subject_key.split(':').at(-1)
          return { event_id: entry.event_id, status: receipts.get(changeId).status,
            transition_origin: { application_id: application.application_id, transition_id: changeId } }
        })],
      } })
    },
    [STATUS_PATCH]: (route, request) => {
      patchScopes.push(expectedFile(request))
      expect(idOf(request)).toBe(application.application_id)
      const body = request.postDataJSON()
      if (copyForWrite && expectedFile(request) === file) {
        return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
      }
      if (body.expected_updated_at !== state.applications[0].updated_at) {
        return route.fulfill({ status: 409, headers: proof(), json: { detail: 'home.application_status_conflict' } })
      }
      if (loseResponse && !responseLost) {
        responseLost = true
        if (!loseCommit) persist(body)
        return route.abort('failed')
      }
      return route.fulfill({ headers: proof(), json: persist(body) })
    },
    'PATCH /home/applications/:id': (route, request) => {
      Object.assign(copiedRow, request.postDataJSON())
      return route.fulfill({ headers: proof(copyFile), json: copiedRow })
    },
    [STATUS_RECEIPT]: (route, request) => {
      const changeId = new URL(request.url()).pathname.split('/').at(-1)
      receiptReads.push({ file: expectedFile(request), changeId })
      const receipt = receipts.get(changeId)
      if (copyForReceipt && viewport.width === 1440) return route.fulfill({ headers: proof(copyFile), json: receipt })
      if (!receipt || copyForReceipt) return route.fulfill({ status: 404, headers: copyForReceipt ? undefined : proof(),
        json: { detail: 'home.application_status_change_not_found' } })
      return route.fulfill({ headers: proof(), json: receipt })
    },
  } })
  await page.setViewportSize(viewport)
  await page.goto('/')
  await mainNavigation(page).getByRole('button', { name: 'Activity', exact: true }).press('Enter')
  const main = page.getByRole('main')
  const recorded = main.getByRole('listitem').filter({ hasText: 'Application recorded · Applied' })
  await recorded.getByRole('button', { name: 'Open application', exact: true }).press('Enter')
  const row = main.locator(`[data-home-record="application:${application.application_id}"]`)
  const viewActivity = row.getByRole('button', { name: 'View application activity', exact: true })
  await expect(viewActivity).toBeFocused()
  const change = row.getByRole('button', { name: 'Change status', exact: true })
  await change.press('Enter')
  const form = row.getByRole('form', { name: 'Change application status', exact: true })
  const status = form.getByRole('combobox', { name: 'Status', exact: true })
  await expect(status).toHaveValue('applied')
  await status.selectOption('interviewing')
  expect(state.writes).toEqual([])
  return { state, main, row, form, status, change, viewActivity, file, application, copiedRow, patchScopes, receiptReads, activityScopes,
    save: form.getByRole('button', { name: 'Save status', exact: true }), alert: row.getByRole('alert'),
    retry: form.getByRole('button', { name: 'Retry same request', exact: true }),
    check: row.getByRole('button', { name: 'Refresh to check', exact: true }),
    setCopyForWrite(value) { copyForWrite = value }, setCopyForReceipt(value) { copyForReceipt = value },
    updateSavedStatus(statusName, updatedAt) { persist({ change_id: uuid(811), status: statusName }, updatedAt) } }
}

for (const viewport of VIEWPORTS) {
  test(`NS-06 application status keeps the original file and recovers a lost receipt at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }) => {
    const fixture = await verifiedApplicationStatusEditor({ page, context, baseURL, viewport })
    const { state, main, row, form, status, change, viewActivity, file, application, copiedRow, patchScopes, receiptReads, activityScopes,
      save, alert, retry, check } = fixture
    fixture.setCopyForWrite(true)
    await save.press('Enter')
    await expect(alert).toContainText('Reopen the original workspace')
    await expect(status).toHaveValue('interviewing')
    await expect(status).toBeEnabled()
    await expect(save).toBeEnabled()
    expect(state.applications[0].status).toBe('applied')
    expect(copiedRow.status).toBe('applied')
    expect(state.activities).toHaveLength(1)
    expect(state.writes).toHaveLength(1)

    fixture.setCopyForWrite(false)
    await save.press('Enter')
    await expect(alert).toContainText('Save outcome unknown')
    await expect(status).toHaveValue('interviewing')
    await expect(retry).toBeDisabled()
    expect(state.activities).toHaveLength(2)
    expect(state.applications[0].status).toBe('interviewing')
    expect(copiedRow.status).toBe('applied')
    expect(patchScopes).toEqual([file, file])
    const path = `/home/applications/${application.application_id}/workspace-status`
    expect(state.writes).toEqual(Array(2).fill({ key: STATUS_PATCH, path, body: {
      change_id: expect.stringMatching(UUID_PATTERN), expected_updated_at: application.updated_at, status: 'interviewing',
    } }))
    const changeId = state.writes[1].body.change_id
    expect(receiptReads).toEqual([])

    fixture.setCopyForReceipt(true)
    await check.press('Enter')
    await expect(alert).toContainText('Refresh failed')
    await expect(status).toBeDisabled()
    await expect(retry).toBeDisabled()
    await expect(check).toBeEnabled()
    expect(receiptReads).toEqual([{ file, changeId }])
    expect(state.writes).toHaveLength(2)

    fixture.setCopyForReceipt(false)
    await check.press('Enter')
    await expect(form).toHaveCount(0)
    await expect(change).toBeFocused()
    await expect(row).toContainText(`${LONG_TITLE} · interviewing`)
    await expect(row.getByRole('status')).toContainText('Saved record found after refresh.')
    expect(receiptReads).toEqual([{ file, changeId }, { file, changeId }])
    expect(state.writes).toHaveLength(2)
    expect(state.activities).toHaveLength(2)
    expect(state.unexpected).toEqual([])

    await viewActivity.press('Enter')
    const resultingActivity = main.getByRole('listitem').filter({ hasText: 'Application status changed · Interviewing' })
    await expect(resultingActivity).toHaveCount(1)
    await resultingActivity.getByRole('button', { name: 'Open application', exact: true }).press('Enter')
    await expect(viewActivity).toBeFocused()
    await expect(row).toContainText(`${LONG_TITLE} · interviewing`)
    await expect(row.getByText('CV version: Original CV (DEMO)', { exact: true })).toBeVisible()
    expect(state.writes).toHaveLength(2)
    expect(activityScopes).toEqual([undefined, file])
  })
}

for (const viewport of VIEWPORTS) {
  test(`R053-33 verified Offer receipt updates both status filters despite a failed overview at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }) => {
    const fixture = await verifiedApplicationStatusEditor({ page, context, baseURL, viewport }, {
      loseResponse: false, failFirstSavedOverview: true,
    })
    const { state, application, file, patchScopes, receiptReads, row, form, main, status, save } = fixture
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    const filter = history.getByRole('combobox', { name: 'Application status', exact: true })
    const recent = page.getByRole('list', { name: 'Recent saved jobs', exact: true }).getByRole('listitem')
    const retryHome = main.getByRole('button', { name: 'Retry Home', exact: true })

    await filter.selectOption('applied')
    await expect(row).toBeVisible()
    await status.selectOption('offer')
    await expect(row).toContainText(`${LONG_TITLE} · applied`)
    await expect(recent).toContainText('Application: applied')
    await save.press('Enter')
    await expect(form).toHaveCount(0)
    await expect(retryHome).toBeVisible()
    await expect(main.getByRole('alert')).toContainText('Refresh failed, so you’re seeing your last results.')
    expect(state.applications[0].status).toBe('offer')
    expect(state.writes).toEqual([{ key: STATUS_PATCH, path: `/home/applications/${application.application_id}/workspace-status`, body: {
      change_id: expect.stringMatching(UUID_PATTERN), expected_updated_at: application.updated_at, status: 'offer',
    } }])
    expect(patchScopes).toEqual([file])
    expect(receiptReads).toEqual([])
    await expect(row).toBeHidden()
    await expect(filter).toBeFocused()
    await expect(history.getByText('No applications match this status.', { exact: true })).toBeVisible()
    await filter.selectOption('offer')
    await expect(row).toBeVisible()
    await expect(row).toContainText(`${LONG_TITLE} · offer`)
    await expect(history.getByText('1 matching application', { exact: true })).toBeVisible()
    await expect(recent).toContainText('Application: offer')
    await expect(row.getByRole('status')).toContainText('Saved, but the updated overview could not be loaded.')

    fixture.updateSavedStatus('interviewing', '2026-11-27T12:00:00.000001Z')
    await retryHome.press('Enter')
    await expect(retryHome).toHaveCount(0)
    await expect(row).toBeHidden()
    await expect(history.getByText('No applications match this status.', { exact: true })).toBeVisible()
    await filter.selectOption('interviewing')
    await expect(row).toBeVisible()
    await expect(row).toContainText(`${LONG_TITLE} · interviewing`)
    await expect(recent).toContainText('Application: interviewing')
    expect(state.writes).toHaveLength(1)
    expect(state.unexpected).toEqual([])
  })

  test(`R053-33 a headerless Home refresh does not apply another workspace's Offer at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }) => {
    const card = cardOf(7, LONG_TITLE, LONG_COMPANY)
    const application = { application_id: uuid(812), card_key: card.card_key, status: 'applied',
      applied_on: dateOf(-5), created_at: iso(-5), updated_at: iso(-1), cv_version: 'Original CV (DEMO)' }
    const state = makeState({ cards: [card], applications: [application] })
    const copy = makeState({ cards: [card], applications: [
      { ...application, status: 'withdrawn', updated_at: iso(-3), cv_version: 'Copied CV (DEMO)' },
    ] })
    let useCopy = false
    let failOverview = false
    await installHome({ context, baseURL, state, routes: {
      'GET /home/overview': (route, request, ok) => {
        expect(request.headers()['tracer-expected-card-edit-workspace-file']).toBeUndefined()
        if (useCopy) return route.fulfill({ json: copy.overview(new URL(request.url()).searchParams) })
        return failOverview ? route.fulfill({ status: 503, json: { detail: 'home.storage_unavailable' } }) : ok()
      },
      'GET /home/activity': (route, _request, ok) => useCopy ? route.fulfill({ json: copy.activityData() }) : ok(),
    } })
    await openHome(page, viewport)
    const main = page.getByRole('main')
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    const filter = history.getByRole('combobox', { name: 'Application status', exact: true })
    const row = history.locator(`[data-home-record="application:${application.application_id}"]`)
    const recent = main.locator(`[data-home-record="card:${card.card_key}"]`)
    const retry = main.getByRole('button', { name: 'Retry Home', exact: true })
    await history.locator(':scope > summary').press('Enter')
    await row.getByRole('button', { name: 'Change status', exact: true }).press('Enter')
    const draft = row.getByRole('form', { name: 'Change application status', exact: true })
    await draft.getByRole('combobox', { name: 'Status', exact: true }).selectOption('offer')
    failOverview = true
    await draft.getByRole('button', { name: 'Save status', exact: true }).press('Enter')
    await expect(retry).toBeVisible()
    await filter.selectOption('offer')
    await expect(row).toBeVisible()
    await expect(row).toContainText(`${LONG_TITLE} · offer`)

    useCopy = true
    await retry.press('Enter')
    await expect(retry).toHaveCount(0)
    await expect(row).toBeHidden()
    await expect(history.getByText('No applications match this status.', { exact: true })).toBeVisible()
    await filter.selectOption('withdrawn')
    await expect(row).toBeVisible()
    await expect(row).toContainText(`${LONG_TITLE} · withdrawn`)
    await expect(row.getByText('CV version: Copied CV (DEMO)', { exact: true })).toBeVisible()
    await expect(recent).toContainText('Application: withdrawn')
    expect(state.writes).toHaveLength(1)
    expect(state.applications[0].status).toBe('offer')
    expect(copy.applications[0].status).toBe('withdrawn')
    expect(state.unexpected).toEqual([])
  })
}

test('NS-06 application status only retries the exact request after an original-file missing receipt', async ({ page, context, baseURL }) => {
  const { state, row, form, status, check, save, alert, retry, file, patchScopes, receiptReads } = await verifiedApplicationStatusEditor(
    { page, context, baseURL, viewport: VIEWPORTS[1] }, { loseCommit: true },
  )
  await save.press('Enter')
  await expect(alert).toContainText('Save outcome unknown')
  await expect(retry).toBeDisabled()
  expect(state.activities).toHaveLength(1)
  await check.press('Enter')
  await expect(retry).toBeEnabled()
  await expect(status).toHaveValue('interviewing')
  await expect(status).toBeDisabled()
  expect(receiptReads).toEqual([{ file, changeId: state.writes[0].body.change_id }])
  expect(state.writes).toHaveLength(1)
  await retry.press('Enter')
  await expect(form).toHaveCount(0)
  await expect(row).toContainText(`${LONG_TITLE} · interviewing`)
  expect(state.writes).toEqual([state.writes[0], state.writes[0]])
  expect(patchScopes).toEqual([file, file])
  expect(state.activities).toHaveLength(2)
  expect(state.unexpected).toEqual([])
})

test('NS-06 application status reloads a concurrent revision before saving the retained choice', async ({ page, context, baseURL }) => {
  const fixture = await verifiedApplicationStatusEditor({ page, context, baseURL, viewport: VIEWPORTS[1] }, { loseResponse: false })
  const { application, file, state, row, form, status, save, alert, change, copiedRow, patchScopes, receiptReads } = fixture
  const concurrentTime = iso(-1, 11)
  fixture.updateSavedStatus('offer', concurrentTime)

  await save.press('Enter')
  await expect(alert).toContainText('The saved application status changed.')
  await expect(status).toHaveValue('interviewing')
  await expect(save).toBeDisabled()
  expect(state.applications[0]).toMatchObject({ status: 'offer', updated_at: concurrentTime })
  expect(copiedRow.status).toBe('applied')
  expect(state.activities).toHaveLength(2)
  expect(state.writes).toHaveLength(1)

  const reload = form.getByRole('button', { name: 'Reload saved status', exact: true })
  await reload.press('Enter')
  await expect(form.getByRole('status')).toHaveText('Saved status is now Offer. Review your choice before saving.')
  await expect(row).toContainText(`${LONG_TITLE} · offer`)
  await expect(status).toHaveValue('interviewing')
  await expect(save).toBeEnabled()
  expect(state.writes).toHaveLength(1)
  expect(state.activities).toHaveLength(2)

  await save.press('Enter')
  await expect(form).toHaveCount(0)
  await expect(change).toBeFocused()
  await expect(row).toContainText(`${LONG_TITLE} · interviewing`)
  expect(state.writes).toHaveLength(2)
  const [stale, fresh] = state.writes.map(write => write.body)
  expect(stale).toEqual({ change_id: expect.stringMatching(UUID_PATTERN), expected_updated_at: application.updated_at, status: 'interviewing' })
  expect(fresh).toEqual({ change_id: expect.stringMatching(UUID_PATTERN), expected_updated_at: concurrentTime, status: 'interviewing' })
  expect(stale.change_id).not.toBe(fresh.change_id)
  expect(patchScopes).toEqual([file, file])
  expect(receiptReads).toEqual([])
  expect(state.activities).toHaveLength(3)
  expect(copiedRow.status).toBe('applied')
  expect(state.unexpected).toEqual([])
})

// ---------------------------------------------------------------------- events

test('A delayed Home follow-up draft preserves workspace-search focus', async ({ page, context, baseURL }) => {
  const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const state = makeState({ cards: [card] })
  const releaseOverview = deferred()
  const overviewStarted = deferred()
  await installHome({ context, baseURL, state, routes: {
    'GET /posting/watchlist': route => route.fulfill({ json: [{
      card_key: card.card_key, watch_id: uuid(700), watched_at: iso(-1),
      card_identity: { posting_alias: null, position_title: LONG_TITLE, company_name: LONG_COMPANY },
    }] }),
    [`GET /posting/card/${card.card_key}`]: route => route.fulfill({ json: card }),
    'GET /home/overview': async (route, request, ok) => {
      overviewStarted.resolve()
      await releaseOverview.promise
      return ok()
    },
  } })
  await page.goto('/')
  await mainNavigation(page).getByRole('button', { name: 'Market', exact: true }).press('Enter')
  await page.getByText('Watchlist', { exact: true }).press('Enter')
  const watched = page.getByRole('list', { name: 'Watched jobs', exact: true })
  await watched.getByRole('button', { name: `View saved job: ${LONG_TITLE} at ${LONG_COMPANY}`, exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  const search = page.getByRole('combobox', { name: 'Search jobs and activity', exact: true })
  const draft = region(page, 'Upcoming').getByRole('form', { name: 'Add event', exact: true })
  try {
    await dialog.getByRole('button', { name: 'Plan follow-up', exact: true }).press('Enter')
    await expect(dialog).toHaveCount(0)
    await overviewStarted.promise
    await expect(draft).toHaveCount(0)
    await page.keyboard.press('Control+k')
    await expect(search).toBeFocused()
  } finally {
    releaseOverview.resolve()
  }
  await expect(draft.getByLabel('Event title')).toHaveValue('Follow up')
  await expect(search).toBeFocused()
  expect(state.writes).toEqual([])
  expect(state.unexpected).toEqual([])
})

for (const viewport of VIEWPORTS) {
  test(`Market plans a follow-up in an unsaved linked Home event at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize(viewport)
    if (viewport.width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const reference = cardOf(1, SMALL_TITLE, 'Synthetische Stadtwerke (DEMO)')
    const linked = cardOf(2, LONG_TITLE, LONG_COMPANY)
    for (const card of [reference, linked]) {
      card.posting.role_content = { ...card.posting.role_content, domains: [{ value: 'Datenanalyse', origin: 'source' }] }
    }
    const currentTitle = `${LONG_TITLE} – aktualisiert`
    const current = cardOf(2, currentTitle, LONG_COMPANY)
    current.posting.role_content = linked.posting.role_content
    const listRead = 'GET /posting/card'
    const detailRead = `${listRead}/${linked.card_key}`
    const overviewRead = 'GET /home/overview'
    const state = makeState({ cards: [reference, linked] })
    const postingReads = () => state.calls.filter(call => call === listRead || call.startsWith(`${listRead}/`))
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push({ type: 'pageerror', text: error.message }))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) {
        diagnostics.push({ type: message.type(), url: message.location().url, text: message.text() })
      }
    })
    let failOverview = viewport.width === 900
    let failedOverviewReads = 0
    await installHome({ context, baseURL, state, routes: {
      [detailRead]: route => route.fulfill({ json: current }),
      [overviewRead]: (route, request, ok) => {
        if (!failOverview) return ok()
        failedOverviewReads += 1
        return route.fulfill({ status: 503, json: { detail: 'Synthetic Home overview failure' } })
      },
    } })
    await page.goto('/')

    const navigation = mainNavigation(page)
    const upcoming = region(page, 'Upcoming')
    const form = upcoming.getByRole('form', { name: 'Add event', exact: true })
    const title = form.getByLabel('Event title')
    let relatedTitle = LONG_TITLE
    async function planFollowUp({ retryOverview = false } = {}) {
      const previousReads = postingReads()
      await navigation.getByRole('button', { name: 'Market', exact: true }).press('Enter')
      await page.getByRole('combobox', { name: 'Reference saved job', exact: true }).selectOption(reference.card_key)
      const related = page.getByRole('list', { name: 'Related saved jobs', exact: true })
      await related.getByRole('button', { name: `View saved job: ${relatedTitle}`, exact: true }).press('Enter')
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByRole('heading', { name: currentTitle, exact: true })).toBeVisible()
      relatedTitle = currentTitle
      await dialog.getByRole('button', { name: 'Plan follow-up', exact: true }).press('Enter')
      await expect(dialog).toHaveCount(0)
      if (retryOverview) {
        const retry = page.getByRole('button', { name: 'Retry Home', exact: true })
        await expect(retry).toBeVisible()
        await expect(form).toHaveCount(0)
        expect(state.writes).toEqual([])
        const readsBeforeRetry = count(state, overviewRead)
        expect(readsBeforeRetry).toBeGreaterThan(0)
        expect(readsBeforeRetry).toBe(failedOverviewReads)
        failOverview = false
        await retry.press('Enter')
        await expect.poll(() => count(state, overviewRead)).toBe(readsBeforeRetry + 1)
      }
      await expect(title).toBeFocused()
      await expect(title).toHaveValue('Follow up')
      await expect(form.getByLabel('Event type')).toHaveValue('other')
      await expect(form.getByLabel('Starts (local time)')).toHaveValue('')
      await expect(form.getByLabel('Ends (optional)')).toHaveValue('')
      await expect(form.getByRole('button', { name: 'Change linked job', exact: true })).toBeVisible()
      await expect(form.getByText(`${currentTitle} · ${LONG_COMPANY}`, { exact: true })).toBeVisible()
      expect(postingReads()).toEqual([...previousReads, listRead, detailRead])
      expect(state.writes).toEqual([])
    }

    await planFollowUp({ retryOverview: viewport.width === 900 })
    if (viewport.width === 900) {
      await form.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
      await expect(form).toHaveCount(0)
      await expect(heading(page, 'Upcoming')).toBeFocused()
      expect(state.writes).toEqual([])
      await planFollowUp()
      const readsBeforeLeaving = postingReads()
      await navigation.getByRole('button', { name: 'Import posting', exact: true }).press('Enter')
      await navigation.getByRole('button', { name: 'Home', exact: true }).press('Enter')
      await expect(upcoming.getByRole('button', { name: 'Add event', exact: true })).toBeVisible()
      await expect(form).toHaveCount(0)
      expect(postingReads()).toEqual(readsBeforeLeaving)
      expect(state.writes).toEqual([])
      await planFollowUp()
    }
    await form.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('follow-up-event-draft.png'), animations: 'disabled' })

    const readsBeforeSave = postingReads()
    await form.getByLabel('Starts (local time)').fill(localInput(2, 11, 30))
    await form.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)
    await expect(upcoming.getByRole('button', { name: 'View linked job: Follow up', exact: true })).toBeVisible()
    expect(state.writes).toEqual([{ key: 'POST /home/events', path: '/home/events', body: {
      event_id: expect.stringMatching(UUID_PATTERN), title: 'Follow up', kind: 'other',
      starts_at: iso(2, 11, 30), ends_at: null, cancelled: false, card_key: linked.card_key,
    } }])
    expect(postingReads()).toEqual(readsBeforeSave)
    expect(state.calls.filter(call => call.includes('/home/applications'))).toEqual([])
    expect(state.unexpected).toEqual([])
    if (viewport.width === 900) {
      expect(diagnostics.length).toBeLessThanOrEqual(failedOverviewReads)
      for (const diagnostic of diagnostics) {
        expect(diagnostic).toEqual({ type: 'error', url: expect.stringContaining(`${API}/home/overview?`), text: expect.stringContaining('503') })
      }
    } else expect(diagnostics).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`Home explicitly links a saved job to an event and opens its current Card at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    if (viewport.width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const unrelated = cardOf(1, SMALL_TITLE, 'Synthetische Stadtwerke (DEMO)')
    const linked = cardOf(2, LONG_TITLE, LONG_COMPANY)
    const freshTitle = `${LONG_TITLE} – aktualisiert`
    const current = cardOf(2, freshTitle, LONG_COMPANY)
    const listRead = 'GET /posting/card'
    const detailRead = `${listRead}/${linked.card_key}`
    const unlinkedTitle = 'Bewerbungsfrist für ein anderes Praktikum (DEMO)'
    const state = makeState({ cards: [unrelated, linked], events: [event(1, unlinkedTitle, 'deadline', iso(3, 10))] })
    const postingReads = () => state.calls.filter(call => call === listRead || call.startsWith(`${listRead}/`))
    const browserErrors = []
    page.on('pageerror', error => browserErrors.push(error.message))
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) browserErrors.push(message.text()) })
    await installHome({ context, baseURL, state, routes: { [detailRead]: route => route.fulfill({ json: current }) } })
    await openHome(page, viewport)

    const upcoming = region(page, 'Upcoming')
    await upcoming.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
    const form = page.getByRole('form', { name: 'Add event', exact: true })
    await form.getByLabel('Event title').fill(LONG_EVENT)
    await form.getByLabel('Starts (local time)').fill(localInput(2, 11, 30))
    expect(postingReads()).toEqual([])
    expect(state.writes).toEqual([])

    await form.getByRole('button', { name: 'Link saved job', exact: true }).press('Enter')
    const picker = form.getByRole('combobox', { name: 'Saved job', exact: true })
    await expect(picker).toBeFocused()
    await expect(picker).toHaveValue('')
    await expect(picker.locator(`option[value="${linked.card_key}"]`)).toContainText(LONG_TITLE)
    await expect(picker.locator(`option[value="${linked.card_key}"]`)).toContainText(LONG_COMPANY)
    await picker.selectOption(linked.card_key)
    await expect(picker).toHaveValue(linked.card_key)
    await expect(picker).toHaveAccessibleDescription(`Selected job: ${LONG_TITLE} · ${LONG_COMPANY} · Workplace: München`)
    expect(postingReads()).toEqual([listRead])
    expect(state.writes).toEqual([])
    await picker.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('choose-linked-job.png'), animations: 'disabled' })
    await form.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)
    const savedEvent = {
      event_id: expect.stringMatching(UUID_PATTERN), title: LONG_EVENT, kind: 'interview',
      starts_at: iso(2, 11, 30), ends_at: null, cancelled: false, card_key: linked.card_key,
    }
    expect(state.writes).toEqual([{ key: 'POST /home/events', path: '/home/events', body: savedEvent }])

    const upcomingRows = upcoming.getByRole('list', { name: 'Upcoming events and tasks', exact: true }).getByRole('listitem')
    const opener = upcomingRows.filter({ hasText: LONG_EVENT }).getByRole('button', { name: `View linked job: ${LONG_EVENT}`, exact: true })
    await expect(opener).toBeVisible()
    const reads = count(state, 'GET /home/overview')
    await openHome(page)
    await expect(opener).toBeVisible()
    expect(count(state, 'GET /home/overview')).toBeGreaterThan(reads)
    await expect(upcomingRows.filter({ hasText: unlinkedTitle }).getByRole('button', { name: /View linked job/ })).toHaveCount(0)
    expect(postingReads()).toEqual([listRead])

    await opener.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: freshTitle, exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Review match', exact: true })).toHaveCount(0)
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('current-event-job.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
    expect(postingReads()).toEqual([listRead, detailRead])
    expect(state.writes).toEqual([{ key: 'POST /home/events', path: '/home/events', body: savedEvent }])
    if (viewport.width === 900) {
      const eventPath = `/home/events/${state.writes[0].body.event_id}`
      await upcomingRows.filter({ hasText: LONG_EVENT }).getByRole('button', { name: 'Adjust', exact: true }).press('Enter')
      const adjust = page.getByRole('form', { name: 'Adjust event', exact: true })
      await adjust.getByRole('button', { name: 'Change linked job', exact: true }).press('Enter')
      const linkedPicker = adjust.getByRole('combobox', { name: 'Saved job', exact: true })
      await expect(linkedPicker).toHaveValue(linked.card_key)
      await linkedPicker.selectOption('')
      await adjust.getByRole('button', { name: 'Save event', exact: true }).press('Enter')
      await expect(adjust).toHaveCount(0)
      await expect(opener).toHaveCount(0)
      await expect(upcomingRows.filter({ hasText: LONG_EVENT })).toBeVisible()
      expect(state.writes).toHaveLength(2)
      expect(state.writes[1]).toEqual({ key: 'PATCH /home/events/:id', path: eventPath, body: {
        card_key: null, expected_revision: 0, adjustment_id: expect.stringMatching(UUID_PATTERN),
      } })
      expect(postingReads()).toEqual([listRead, detailRead, listRead])
    }
    expect(state.calls.filter(call => call.includes('/home/applications'))).toEqual([])
    expect(state.unexpected).toEqual([])
    expect(browserErrors).toEqual([])
  })
}

test('Home retries unreadable saved jobs while keeping the event draft', async ({ page, context, baseURL }) => {
  const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const state = makeState({ cards: [card] })
  let reads = 0
  await installHome({ context, baseURL, state, routes: {
    'GET /posting/card': route => route.fulfill({ json: ++reads === 1 ? { cards: [card] } : [card] }),
  } })
  await openHome(page)
  await region(page, 'Upcoming').getByRole('button', { name: 'Add event', exact: true }).press('Enter')
  const form = page.getByRole('form', { name: 'Add event', exact: true })
  await form.getByLabel('Event title').fill(LONG_EVENT)
  await form.getByLabel('Starts (local time)').fill(localInput(2, 11, 30))
  await form.getByRole('button', { name: 'Link saved job', exact: true }).press('Enter')
  await expect(form.getByRole('alert')).toHaveText('Saved jobs could not be loaded.')
  const retry = form.getByRole('button', { name: 'Retry loading saved jobs', exact: true })
  await expect(retry).toBeFocused()
  await retry.press('Enter')
  await expect(form.getByRole('combobox', { name: 'Saved job', exact: true })).toBeFocused()
  await expect(form.getByLabel('Event title')).toHaveValue(LONG_EVENT)
  await expect(form.getByLabel('Starts (local time)')).toHaveValue(localInput(2, 11, 30))
  expect(reads).toBe(2)
  expect(state.writes).toEqual([])
  expect(state.unexpected).toEqual([])
})

test('Home confirms an event title save when another client changed its untouched link', async ({ page, context, baseURL }) => {
  const original = cardOf(1, SMALL_TITLE, LONG_COMPANY)
  const replacement = cardOf(2, LONG_TITLE, LONG_COMPANY)
  const saved = event(1, LONG_EVENT, 'interview', iso(2, 11), { card_key: original.card_key })
  const title = 'Aktualisierter Termin zur Vorbereitung (DEMO)'
  const state = makeState({ cards: [original, replacement], events: [saved] })
  await installHome({ context, baseURL, state, routes: {
    'PATCH /home/events/:id': async (route, request) => {
      const receipt = state.patchEvent(saved.event_id, request.postDataJSON())
      expect(receipt.status).toBe(200)
      state.events[0].card_key = replacement.card_key
      state.events[0].revision += 1
      await route.abort('failed')
    },
  } })
  await openHome(page)
  const upcoming = region(page, 'Upcoming')
  await upcoming.getByRole('button', { name: 'Adjust', exact: true }).press('Enter')
  const form = page.getByRole('form', { name: 'Adjust event', exact: true })
  await form.getByLabel('Event title').fill(title)
  await form.getByRole('button', { name: 'Save event', exact: true }).press('Enter')
  await form.getByRole('button', { name: 'Read saved event', exact: true }).press('Enter')
  await expect(form.getByText('Your change was saved. The event has a later saved version.', { exact: true })).toBeVisible()
  await form.getByRole('button', { name: 'Close editor', exact: true }).press('Enter')
  await expect(form).toHaveCount(0)
  await expect(upcoming.getByRole('button', { name: `View linked job: ${title}`, exact: true })).toHaveAttribute('value', replacement.card_key)
  expect(state.writes).toHaveLength(1)
  expect(state.writes[0].body).toEqual({ title, expected_revision: 0, adjustment_id: expect.stringMatching(UUID_PATTERN) })
  expect(count(state, 'GET /home/events/:id')).toBe(1)
  expect(count(state, 'GET /home/events/:id/adjustments/:adjustment_id')).toBe(1)
  expect(state.unexpected).toEqual([])
})

test('Home exposes the saved type and link before replacing the same fields after a conflict', async ({ page, context, baseURL }) => {
  const [original, replacement, draft] = [1, 2, 3].map(id => cardOf(id, `Verkehrsplanung ${id} (DEMO)`, LONG_COMPANY))
  const saved = event(1, LONG_EVENT, 'interview', iso(2, 11), { card_key: original.card_key })
  const state = makeState({ cards: [original, replacement, draft], events: [saved] })
  await installHome({ context, baseURL, state })
  await openHome(page, VIEWPORTS[0])
  await region(page, 'Upcoming').getByRole('button', { name: 'Adjust', exact: true }).press('Enter')
  const form = page.getByRole('form', { name: 'Adjust event', exact: true })
  const type = form.getByRole('combobox', { name: 'Event type' })
  await type.selectOption('other')
  await form.getByRole('button', { name: 'Change linked job' }).press('Enter')
  const picker = form.getByRole('combobox', { name: 'Saved job', exact: true })
  await picker.selectOption(draft.card_key)

  Object.assign(state.events[0], { kind: 'deadline', card_key: replacement.card_key, revision: 1 })
  const save = form.getByRole('button', { name: 'Save event', exact: true })
  await save.press('Enter')
  await form.getByRole('button', { name: 'Read saved event', exact: true }).press('Enter')
  const savedComparison = form.getByLabel('Saved event', { exact: true })
  await expect(savedComparison.getByText('Event type: Deadline', { exact: true })).toBeVisible()
  await expect(savedComparison.getByText(`Linked job key: ${replacement.card_key}`, { exact: true })).toBeVisible()
  await expect(type).toHaveValue('other')
  await expect(picker).toHaveValue(draft.card_key)
  expect(state.events[0].card_key).toBe(replacement.card_key)
  await form.getByRole('button', { name: 'Use saved event as base', exact: true }).press('Enter')
  await expect(picker).toHaveValue(draft.card_key)
  await save.press('Enter')
  await expect(form).toHaveCount(0)
  expect(state.events[0]).toMatchObject({ kind: 'other', card_key: draft.card_key, revision: 2 })
  expect(state.unexpected).toEqual([])
})

test('HF-EVENT-ADJ adjusting an event validates first, then moves Today, Upcoming, the interview count and activity together', async ({ page, context, baseURL }) => {
  const FAR = 'Spätere Frist (DEMO)'
  // The adjusted event is NOT seeded: it is first created through Upcoming > Add event, so the
  // creation entry point and its POST /home/events branch are exercised, not only the PATCH.
  const state = makeState({
    events: [event(2, FAR, 'deadline', iso(2, 10)), event(3, 'Zweites Gespräch (DEMO)', 'interview', iso(3, 14))],
    activities: [activity(1, 'card_saved', iso(-1, 9), 'card:1')],
  })
  await installHome({ context, baseURL, state })
  await openHome(page, VIEWPORTS[0])
  const posts = () => bodiesOf(state, 'POST /home/events')
  const patches = () => bodiesOf(state, 'PATCH /home/events/:id')
  const upcoming = page.getByRole('list', { name: 'Upcoming events and tasks' }).getByRole('listitem')
  const today = region(page, 'Today')
  const featured = today.getByRole('article')
  const adjustEvent = today.getByRole('button', { name: 'Adjust event', exact: true })
  async function expectEmptyToday() {
    const hero = today.locator('.home-page__featured-event')
    await expect(hero).toHaveText('No more events scheduled today. Add one in Upcoming.')
    await expect(hero).toHaveCSS('background-image', 'linear-gradient(115deg, rgb(62, 62, 62), rgb(73, 73, 73))')
    await expect(featured).toHaveCount(0)
    await expect(adjustEvent).toHaveCount(0)
  }

  // Before creating: one interview inside 7 days (+3), no event today, no recorded operation today.
  await expect(metric(page, 'Interviews in next 7 days')).toHaveText('1')
  await expectEmptyToday()
  await expect(upcoming).toContainText([FAR, 'Zweites Gespräch (DEMO)'])
  await expect(heatCell(page, dateOf(0), '0 entries')).toHaveCount(1)

  // Add event: nothing is sent until the explicit submit, then exactly one POST with a new UUID
  // and the typed local time converted to UTC; no end time stays null.
  await region(page, 'Upcoming').getByRole('button', { name: 'Add event' }).click()
  const addForm = page.getByRole('form', { name: 'Add event' })
  await expect(addForm).toBeVisible()
  await settle(page)
  expect(posts()).toHaveLength(0)
  await addForm.getByLabel('Event title').fill(LONG_EVENT)
  await addForm.getByLabel('Event type').selectOption('interview')
  await addForm.getByLabel('Starts (local time)').fill(localInput(0, 23, 55))
  await addForm.getByRole('button', { name: 'Add event', exact: true }).click()
  await expect(addForm).toHaveCount(0)
  expect(posts()).toEqual([{ event_id: expect.stringMatching(UUID_PATTERN), title: LONG_EVENT, kind: 'interview', starts_at: iso(0, 23, 55), ends_at: null, cancelled: false }])
  expect(patches(), 'creating must not use the adjust endpoint').toHaveLength(0)

  // Every consumer of the new fact follows: Today, Upcoming, the interview count, activity and heatmap.
  await expect(heading(page, 'Upcoming')).toBeFocused()
  await expect(metric(page, 'Interviews in next 7 days')).toHaveText('2')
  await expect(featured).toContainText(LONG_EVENT)
  await expect(upcoming).toContainText([LONG_EVENT, FAR, 'Zweites Gespräch (DEMO)'])
  await expect(region(page, 'Recent activity').getByRole('listitem').first()).toContainText('Event recorded')
  await expect(heatCell(page, dateOf(0), '1 entry')).toHaveCount(1)

  await adjustEvent.click()
  const form = page.getByRole('form', { name: 'Adjust event' })
  await expect(form.getByLabel('Event title')).toHaveValue(LONG_EVENT)

  // An end before the start is rejected locally with an alert and no request.
  await form.getByLabel('Starts (local time)').fill(localInput(9, 10))
  await form.getByLabel('Ends (optional)').fill(localInput(9, 9))
  await form.getByRole('button', { name: 'Save event', exact: true }).click()
  await expect(form.getByRole('alert')).toContainText('End time must not precede start time')
  await settle(page)
  expect(patches()).toHaveLength(0)

  // A valid move to +9 days sends the exact ISO fields and nothing else.
  await form.getByLabel('Ends (optional)').fill('')
  await form.getByRole('button', { name: 'Save event', exact: true }).click()
  await expect(form).toHaveCount(0)
  expect(patches()).toEqual([{ starts_at: iso(9, 10), expected_revision: 0, adjustment_id: expect.stringMatching(UUID_PATTERN) }])

  // Interview count drops (outside 7 days), nothing is left to show as "Next up", Upcoming re-orders.
  await expect(metric(page, 'Interviews in next 7 days')).toHaveText('1')
  await expectEmptyToday()
  await expect(upcoming).toContainText([FAR, 'Zweites Gespräch (DEMO)', LONG_EVENT])
  await expect(region(page, 'Recent activity').getByRole('listitem').first()).toContainText('Event adjusted')
  await expect(heatCell(page, dateOf(0), '2 entries')).toHaveCount(1)
  expect(posts(), 'adjusting must not create a second event').toHaveLength(1)
  await expect(upcoming.filter({ hasText: LONG_EVENT }).getByRole('button', { name: 'Adjust', exact: true })).toBeFocused()
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

for (const viewport of VIEWPORTS) {
  test(`R051-03 restores focus to the same interview after it moves from Today at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }, testInfo) => {
    const recover = viewport.width === 900
    const first = event(35, LONG_EVENT, 'interview', iso(0, 13))
    const second = event(36, LONG_EVENT, 'interview', iso(0, 15))
    const upcomingPeer = event(37, LONG_EVENT, 'interview', iso(2, 10))
    const state = makeState({ events: [first, second, upcomingPeer] })
    const releaseOverview = deferred()
    const overviewPending = deferred()
    await installHome({ context, baseURL, state, routes: {
      'GET /home/overview': async (_route, _request, ok) => {
        if (state.adjustments) {
          overviewPending.resolve()
          await releaseOverview.promise
        }
        return ok()
      },
      'PATCH /home/events/:id': async (route, request, ok) => {
        if (!recover) return ok()
        const receipt = state.patchEvent(idOf(request), request.postDataJSON())
        expect(receipt.status).toBe(200)
        await route.abort('failed')
      },
    } })
    if (recover) await page.emulateMedia({ reducedMotion: 'reduce' })
    await openHome(page, viewport)
    const today = region(page, 'Today')
    const upcoming = region(page, 'Upcoming')
    const eventRow = (section, saved) => section.locator(`[data-home-record="event:${saved.event_id}"]`)
    const originalAction = eventRow(today, first).getByRole('button', { name: 'Adjust event', exact: true })
    const currentAction = eventRow(upcoming, first).getByRole('button', { name: 'Adjust', exact: true })
    const form = upcoming.getByRole('form', { name: 'Adjust event', exact: true })
    await originalAction.press('Enter')
    await expect(form.getByLabel('Event title')).toBeFocused()
    await form.getByLabel('Starts (local time)').fill(localInput(3, 13, 30))
    try {
      await form.getByRole('button', { name: 'Save event', exact: true }).press('Enter')
      if (recover) {
        await form.getByRole('button', { name: 'Read saved event', exact: true }).press('Enter')
      }
      await overviewPending.promise
      await expect(form).toHaveCount(0)
      await expect(originalAction).not.toBeFocused()
    } finally {
      releaseOverview.resolve()
    }
    await expect(eventRow(today, second)).toBeVisible()
    await expect(eventRow(upcoming, first).getByRole('time')).toHaveAttribute('datetime', iso(3, 13, 30))
    await expect(currentAction).toBeFocused()
    await expect(currentAction).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('adjusted-today-interview-focus.png'), animations: 'disabled' })
    expect(state.writes).toEqual([{ key: 'PATCH /home/events/:id', path: `/home/events/${first.event_id}`, body: {
      starts_at: iso(3, 13, 30), expected_revision: 0, adjustment_id: expect.stringMatching(UUID_PATTERN),
    } }])
    expect(count(state, 'GET /home/events/:id')).toBe(recover ? 1 : 0)
    expect(count(state, 'GET /home/events/:id/adjustments/:adjustment_id')).toBe(recover ? 1 : 0)
    expect(state.events.find(item => item.event_id === second.event_id)).toEqual(second)
    expect(state.events.find(item => item.event_id === upcomingPeer.event_id)).toEqual(upcomingPeer)
    expect(state.unexpected).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`NS-06/15 verified Home keeps an interview adjustment and its receipts in the original workspace at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }) => {
    const todayEntry = viewport.width === 1440
    const file = '5'.repeat(64)
    const copyFile = '6'.repeat(64)
    const header = 'Tracer-Card-Edit-Workspace-File'
    const scope = request => request.headers()['tracer-expected-card-edit-workspace-file']
    const proof = (workspaceFile = file) => ({ [header]: workspaceFile, 'Access-Control-Expose-Headers': header })
    const patch = 'PATCH /home/events/:id/workspace-adjust'
    const card = cardOf(6, SMALL_TITLE, LONG_COMPANY)
    const applicationId = uuid(913)
    const application = { application_id: applicationId, card_key: card.card_key, status: 'interviewing',
      applied_on: dateOf(-2), created_at: iso(-2), updated_at: iso(-2) }
    const original = event(81, LONG_EVENT, 'interview', todayEntry ? iso(0, 13) : iso(2, 11),
      { card_key: card.card_key, application_id: applicationId })
    const peer = event(82, LONG_EVENT, 'interview', iso(2, 14), { card_key: card.card_key, application_id: applicationId })
    const copied = { ...original, title: 'Unrelated interview from the copied workspace (DEMO)' }
    const registered = activity(80, 'application_recorded', iso(-2), `application_recorded:${applicationId}`, card.card_key)
    const state = makeState({ cards: [card], applications: [application], events: [original, peer], activities: [registered] })
    const patchScopes = []
    const receiptReads = []
    const eventReads = []
    const activityScopes = []
    const interviewReads = []
    let replaceWrite = true
    let replaceReceipt = false
    let replaceEvent = false
    const eventPath = `/home/events/${original.event_id}`
    const searchPath = `/search/records/event/${original.event_id}`

    await installHome({ context, baseURL, state, routes: {
      'GET /home/overview': (route, request) => {
        expect(scope(request)).toBe(file)
        return route.fulfill({ headers: proof(), json: state.overview(new URL(request.url()).searchParams) })
      },
      'GET /home/activity': (route, request) => {
        const inActivity = new URL(request.url()).searchParams.has('include_linked_jobs')
        if (inActivity) activityScopes.push(scope(request))
        else expect(scope(request)).toBe(file)
        const adjustments = state.activities.slice(1).map((entry, index) => ({ ...entry,
          subject_key: `event_adjusted:${original.event_id}:${index + 1}` }))
        const current = state.events[0]
        return route.fulfill({ headers: proof(), json: { ...state.activityData(), events: [registered, ...adjustments],
          linked_jobs: [{ card_key: card.card_key, card_title: SMALL_TITLE, card_missing: false }],
          application_statuses: [{ ...application, event_id: registered.event_id }],
          interview_origins: adjustments.map((entry, index) => ({ activity_id: entry.event_id, event_id: current.event_id,
            application_id: current.application_id, title: current.title, starts_at: current.starts_at,
            cancelled: current.cancelled, adjusted_revision: index + 1 })),
        } })
      },
      [patch]: (route, request) => {
        patchScopes.push(scope(request))
        expect(idOf(request)).toBe(original.event_id)
        if (replaceWrite && scope(request) === file) {
          return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
        }
        const result = state.patchEvent(idOf(request), request.postDataJSON())
        expect(result.status).toBe(200)
        return state.adjustments === 1 ? route.abort('failed') : route.fulfill({ ...result, headers: proof() })
      },
      'PATCH /home/events/:id': (route, request) => {
        Object.assign(copied, request.postDataJSON())
        return route.fulfill({ headers: proof(copyFile), json: copied })
      },
      'GET /home/events/:id/adjustments/:adjustment_id': (route, request) => {
        const id = new URL(request.url()).pathname.split('/').at(-1)
        receiptReads.push({ path: new URL(request.url()).pathname, file: scope(request) })
        const receipt = state.eventReceipts.get(`${idOf(request)}/${id}`)
        expect(receipt).toBeDefined()
        return route.fulfill({ headers: replaceReceipt && !todayEntry ? undefined : proof(replaceReceipt ? copyFile : file), json: receipt })
      },
      'GET /home/events/:id': (route, request) => {
        eventReads.push({ path: new URL(request.url()).pathname, file: scope(request) })
        return route.fulfill({ headers: proof(replaceEvent ? copyFile : file), json: replaceEvent ? copied : state.events[0] })
      },
      [`GET ${searchPath}`]: (route, request) => {
        interviewReads.push({ path: new URL(request.url()).pathname, file: scope(request) })
        const current = state.events[0]
        return route.fulfill({ headers: proof(), json: { type: 'event', id: current.event_id, card_key: current.card_key,
          card_missing: false, source: 'Home', title: current.title,
          fields: [{ label: 'Status', value: current.cancelled ? 'cancelled' : 'scheduled' }],
          interview: { application_id: current.application_id, has_saved_reflection: false },
        } })
      },
    } })
    await page.setViewportSize(viewport)
    await page.goto('/')
    await mainNavigation(page).getByRole('button', { name: 'Activity', exact: true }).press('Enter')
    const main = page.getByRole('main')
    await main.getByRole('button', { name: 'Open application', exact: true }).press('Enter')
    const applicationRow = main.locator(`[data-home-record="application:${applicationId}"]`)
    const viewActivity = applicationRow.getByRole('button', { name: 'View application activity', exact: true })
    await expect(viewActivity).toBeFocused()
    const upcoming = region(page, 'Upcoming')
    const row = section => section.locator(`[data-home-record="event:${original.event_id}"]`)
    const originalAction = row(todayEntry ? region(page, 'Today') : upcoming)
      .getByRole('button', { name: todayEntry ? 'Adjust event' : 'Adjust', exact: true })
    const returnedAction = row(upcoming).getByRole('button', { name: 'Adjust', exact: true })
    await originalAction.press('Enter')
    const form = upcoming.getByRole('form', { name: 'Adjust event', exact: true })
    const start = form.getByLabel('Starts (local time)', { exact: true })
    const nextTime = localInput(3, 13, 30)
    const save = form.getByRole('button', { name: 'Save event', exact: true })
    const readSaved = form.getByRole('button', { name: 'Read saved event', exact: true })
    const alert = form.getByRole('alert')
    await expect(form.getByText('Interview · Original application', { exact: true })).toBeVisible()
    await start.fill(nextTime)
    await save.press('Enter')
    await expect(alert).toContainText('Reopen the original workspace')
    await expect(start).toHaveValue(nextTime)
    await expect(start).toBeEnabled()
    expect(state.events[0]).toEqual(original)
    expect(state.adjustments).toBe(0)
    expect(state.writes).toHaveLength(1)

    replaceWrite = false
    await save.press('Enter')
    await expect(alert).toContainText('Save outcome unknown')
    await expect(start).toHaveValue(nextTime)
    await expect(save).toHaveAttribute('aria-disabled', 'true')
    const reschedule = { starts_at: iso(3, 13, 30), expected_revision: 0, adjustment_id: expect.stringMatching(UUID_PATTERN) }
    expect(state.writes).toEqual(Array(2).fill({ key: patch, path: `${eventPath}/workspace-adjust`, body: reschedule }))
    expect(state.adjustments).toBe(1)
    const receiptRead = { path: `${eventPath}/adjustments/${state.writes[1].body.adjustment_id}`, file }

    replaceReceipt = true
    await readSaved.press('Enter')
    await expect(alert).toContainText('Your draft is still here.')
    await expect(start).toHaveValue(nextTime)
    await expect(save).toHaveAttribute('aria-disabled', 'true')
    expect(receiptReads).toEqual([receiptRead])
    expect(eventReads).toEqual([])
    replaceReceipt = false
    replaceEvent = true
    await readSaved.press('Enter')
    await expect(alert).toContainText('Your draft is still here.')
    await expect(start).toHaveValue(nextTime)
    await expect(save).toHaveAttribute('aria-disabled', 'true')
    await expect(main.getByText(copied.title, { exact: true })).toHaveCount(0)
    expect(receiptReads).toEqual([receiptRead, receiptRead])
    expect(eventReads).toEqual([{ path: eventPath, file }])
    expect(state.writes).toHaveLength(2)

    replaceEvent = false
    await readSaved.press('Enter')
    await expect(form).toHaveCount(0)
    await expect(returnedAction).toBeFocused()
    await expect(row(upcoming).locator(`time[datetime="${iso(3, 13, 30)}"]`)).toBeVisible()
    expect(receiptReads).toEqual(Array(3).fill(receiptRead))
    expect(eventReads).toEqual(Array(2).fill({ path: eventPath, file }))
    expect(patchScopes).toEqual([file, file])
    expect(state.writes).toHaveLength(2)
    expect(state.adjustments).toBe(1)
    expect(state.events[0]).toMatchObject({ event_id: original.event_id, revision: 1, starts_at: iso(3, 13, 30), application_id: applicationId })

    if (!todayEntry) {
      await returnedAction.press('Enter')
      await form.getByLabel('Cancel this event').check()
      await save.press('Enter')
      await expect(form).toHaveCount(0)
      await expect(row(upcoming)).toHaveCount(0)
      expect(state.writes[2]).toEqual({ key: patch, path: `${eventPath}/workspace-adjust`, body: {
        cancelled: true, expected_revision: 1, adjustment_id: expect.stringMatching(UUID_PATTERN),
      } })
      expect(patchScopes).toEqual([file, file, file])
      expect(state.events[0]).toMatchObject({ revision: 2, cancelled: true, application_id: applicationId })
    }
    expect(state.events[1]).toEqual(peer)
    expect(copied).toEqual({ ...original, title: 'Unrelated interview from the copied workspace (DEMO)' })

    await viewActivity.press('Enter')
    await main.getByRole('checkbox', { name: 'Application activity only', exact: true }).uncheck()
    const adjusted = main.getByRole('listitem').filter({ hasText: 'Event adjusted' })
    await expect(adjusted).toHaveCount(todayEntry ? 1 : 2)
    await adjusted.getByRole('button', { name: /^Open saved interview:/ }).first().press('Enter')
    const session = page.getByRole('dialog', { name: 'Saved interview' })
    await expect(session.getByRole('heading', { name: LONG_EVENT, exact: true })).toBeVisible()
    await expect(session.getByText(todayEntry ? 'scheduled' : 'cancelled', { exact: true })).toBeVisible()
    expect(interviewReads).toEqual([{ path: searchPath, file }])
    expect(activityScopes).toEqual([undefined, file])
    expect(state.unexpected).toEqual([])
  })
}

test('R051-03 keeps a rejected draft, finds an earlier-today row and falls back outside the Home schedule', async ({ page, context, baseURL }) => {
  const first = event(38, LONG_EVENT, 'interview', iso(0, 13))
  const second = event(39, LONG_EVENT, 'interview', iso(0, 15))
  const state = makeState({ events: [first, second] })
  let failOverview = false
  let rejectSave = false
  await installHome({ context, baseURL, state, routes: {
    'PATCH /home/events/:id': (route, _request, ok) => rejectSave
      ? route.fulfill({ status: 422, json: { detail: 'home.invalid_request' } }) : ok(),
    'GET /home/overview': (route, _request, ok) => failOverview
      ? route.fulfill({ status: 503, json: { detail: 'home.storage_unavailable' } }) : ok(),
  } })
  await openHome(page, VIEWPORTS[0])
  const today = region(page, 'Today')
  const upcoming = region(page, 'Upcoming')
  const firstToday = today.locator(`[data-home-record="event:${first.event_id}"]`).getByRole('button', { name: 'Adjust event', exact: true })
  const firstUpcoming = upcoming.locator(`[data-home-record="event:${first.event_id}"]`)
  const secondUpcoming = upcoming.locator(`[data-home-record="event:${second.event_id}"]`)
  const form = upcoming.getByRole('form', { name: 'Adjust event', exact: true })
  const save = form.getByRole('button', { name: 'Save event', exact: true })
  const start = form.getByLabel('Starts (local time)')

  await firstToday.press('Enter')
  await form.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
  await expect(firstToday).toBeFocused()
  await firstToday.press('Enter')
  await start.fill(localInput(0, 13, 30))
  await save.press('Enter')
  await expect(firstToday).toBeFocused()
  await expect(firstUpcoming.getByRole('time')).toHaveAttribute('datetime', iso(0, 13, 30))

  await firstToday.press('Enter')
  await start.fill(localInput(0, 10))
  rejectSave = true
  await save.press('Enter')
  await expect(form.getByRole('alert')).toHaveText('Check the title, dates and selected job. Your draft is still here.')
  await expect(start).toHaveValue(localInput(0, 10))
  await expect(save).toBeFocused()
  expect(state.adjustments).toBe(1)
  rejectSave = false
  await save.press('Enter')
  await expect(firstUpcoming.getByRole('time')).toHaveAttribute('datetime', iso(0, 10))
  await expect(firstUpcoming.getByRole('button', { name: 'Adjust', exact: true })).toBeFocused()

  await today.locator(`[data-home-record="event:${second.event_id}"]`).getByRole('button', { name: 'Adjust event', exact: true }).press('Enter')
  failOverview = true
  await start.fill(localInput(-1, 15))
  await save.press('Enter')
  const retryHome = page.getByRole('button', { name: 'Retry Home', exact: true })
  await expect(retryHome).toBeEnabled()
  await expect(heading(page, 'Upcoming')).toBeFocused()
  await expect(secondUpcoming).toBeVisible()
  failOverview = false
  await retryHome.press('Enter')
  await expect(secondUpcoming).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Refresh UI', exact: true })).toBeFocused()
  expect(state.writes.map(write => write.path)).toEqual([
    `/home/events/${first.event_id}`, `/home/events/${first.event_id}`, `/home/events/${first.event_id}`, `/home/events/${second.event_id}`,
  ])
  expect(state.adjustments).toBe(3)
  expect(state.unexpected).toEqual([])
})

test('R051-03 does not take focus after the user moves during the overview refresh', async ({ page, context, baseURL }) => {
  const first = event(40, LONG_EVENT, 'interview', iso(0, 13))
  const state = makeState({ events: [first] })
  const releaseOverview = deferred()
  const overviewPending = deferred()
  await installHome({ context, baseURL, state, routes: {
    'GET /home/overview': async (_route, _request, ok) => {
      if (state.adjustments) {
        overviewPending.resolve()
        await releaseOverview.promise
      }
      return ok()
    },
  } })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openHome(page, VIEWPORTS[1])
  const upcoming = region(page, 'Upcoming')
  await region(page, 'Today').getByRole('button', { name: 'Adjust event', exact: true }).press('Enter')
  const form = upcoming.getByRole('form', { name: 'Adjust event', exact: true })
  await form.getByLabel('Starts (local time)').fill(localInput(2, 10))
  const taskTitle = taskForm(page).getByLabel('Task title')
  try {
    await form.getByRole('button', { name: 'Save event', exact: true }).press('Enter')
    await overviewPending.promise
    await expect(form).toHaveCount(0)
    await taskTitle.focus()
    await page.keyboard.type('Nächster Schritt')
  } finally {
    releaseOverview.resolve()
  }
  await expect(upcoming.getByRole('time')).toHaveAttribute('datetime', iso(2, 10))
  await expect(taskTitle).toBeFocused()
  await expect(taskTitle).toHaveValue('Nächster Schritt')
  expect(state.writes).toHaveLength(1)
  expect(state.unexpected).toEqual([])
})

// -------------------------------------------------------------------- in flight

test('HF-INFLIGHT leaving Home while a task save is in flight neither updates the dead view nor revokes the request', async ({ page, context, baseURL }) => {
  const state = makeState()
  const release = deferred()
  const LEAVING = 'Aufgabe beim Seitenwechsel (DEMO)'
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installHome({ context, baseURL, state, routes: {
    'POST /home/tasks': async (route, request, ok) => { await release.promise; return ok() },
  } })
  await openHome(page, VIEWPORTS[0])

  await taskForm(page).getByLabel('Task title').fill(LEAVING)
  await taskForm(page).getByRole('button', { name: 'Add task', exact: true }).click()
  await expect(taskForm(page).getByRole('button', { name: 'Saving…' })).toBeVisible()
  expect(bodiesOf(state, 'POST /home/tasks')).toHaveLength(1)

  await mainNavigation(page).getByRole('button', { name: 'Settings', exact: true }).click()
  // Settings has its own h1; Home is gone when its greeting and task form are unmounted.
  await expect(page.getByRole('heading', { level: 1, name: 'Settings', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: /Demo Student/ })).toHaveCount(0)
  await expect(taskForm(page)).toHaveCount(0)
  const overviewReads = count(state, 'GET /home/overview')
  const activityReads = count(state, 'GET /home/activity')
  release.resolve()
  await expect.poll(() => state.tasks.map((t) => t.title)).toEqual([LEAVING])
  await settle(page)

  // The late response must not trigger a refresh for the unmounted page, and must not throw.
  expect(count(state, 'GET /home/overview'), 'no overview read after leaving Home').toBe(overviewReads)
  expect(count(state, 'GET /home/activity'), 'no activity read after leaving Home').toBe(activityReads)
  expect(bodiesOf(state, 'POST /home/tasks'), 'navigating away neither resends nor cancels the write').toHaveLength(1)
  expect(pageErrors).toEqual([])

  // Coming back reads the server fact; the old draft is gone with the unmounted form.
  await mainNavigation(page).getByRole('button', { name: 'Home', exact: true }).click()
  await expect(taskList(page).getByRole('listitem')).toHaveCount(1)
  await expect(taskList(page)).toContainText(LEAVING)
  await expect(taskForm(page).getByLabel('Task title')).toHaveValue('')
  expect(bodiesOf(state, 'POST /home/tasks')).toHaveLength(1)
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

// ---------------------------------------------------------------------- AI usage

test('Home shows calendar labels and recent events in the selected language', async ({ page, context, baseURL }) => {
  const state = makeState(seededRecords())
  await installHome({ context, baseURL, state })
  await openHome(page, VIEWPORTS[1])
  await page.locator('.app-shell__language').selectOption('fr')
  const calendar = page.locator('section.home-page__activity')
  await expect(calendar.getByRole('heading', { name: 'Calendrier des activités', exact: true })).toBeVisible()
  await expect(calendar.getByText('janv.', { exact: true })).toHaveCount(1)
  await expect(calendar.getByText('lun.', { exact: true })).toHaveCount(1)
  await expect(calendar.getByText('Moins', { exact: true })).toBeVisible()
  await expect(calendar.getByText('Plus', { exact: true })).toBeVisible()
  const latest = region(page, 'Activités récentes').getByRole('listitem')
  await expect(latest.first()).toContainText('Tâche terminée')
  await expect(latest.nth(1)).toContainText('Candidature enregistrée · Offre supprimée')
  expect(state.unexpected).toEqual([])
})

test('HF-USAGE localizes USD budgets and distinguishes unset, zero, and unavailable usage', async ({ page, context, baseURL }) => {
  const providers = [
    { provider_key: uuid(701), display_name: 'Anbieter ohne Budget (DEMO)', provider: 'openai', monthly_budget_usd: null, budget_status: 'not_set' },
    { provider_key: uuid(702), display_name: 'Anbieter Null (DEMO)', provider: 'openai', monthly_budget_usd: 0, budget_status: 'zero' },
    { provider_key: uuid(703), display_name: 'Anbieter Zwölf (DEMO)', provider: 'openai', monthly_budget_usd: 12.5, budget_status: 'set' },
  ]
  const state = makeState({ providers })
  await installHome({ context, baseURL, state })
  await openHome(page, VIEWPORTS[0])
  const usage = page.locator('section.home-page__usage')
  await expect(usage).toBeVisible()

  const budget = (name) => usage.locator('.home-page__provider-budgets > div').filter({ hasText: name }).locator('dd')
  await expect(budget('Anbieter ohne Budget')).toHaveText('No monthly budget')
  await expect(budget('Anbieter Null')).toHaveText('$0.00')
  await expect(budget('Anbieter Zwölf')).toHaveText('$12.50')

  // No usage record exists: cost and tokens are unknown, never rendered as zero.
  await expect(usage.locator('.home-page__usage-metrics > div').filter({ hasText: 'Estimated cost this month' }).locator('dd')).toHaveText('Not available')
  await expect(usage.locator('.home-page__usage-metrics > div').filter({ hasText: 'Tokens this month' }).locator('dd')).toHaveText('Not available')
  await expect(usage.locator('.home-page__usage-metrics')).not.toContainText('$0')
  await expect(usage.getByText('No provider budget configured.')).toHaveCount(0)
  await page.locator('.app-shell__language').selectOption('fr')
  await expect(usage.getByRole('heading', { name: 'Utilisation de l’IA', exact: true })).toBeVisible()
  await expect(usage.getByRole('heading', { name: 'Budgets mensuels', exact: true })).toBeVisible()
  await expect(budget('Anbieter ohne Budget')).toHaveText('Aucun budget mensuel')
  await expect(budget('Anbieter Null')).toHaveText('0,00 $US')
  await expect(budget('Anbieter Zwölf')).toHaveText('12,50 $US')
  await expect(usage.getByText('Indisponible', { exact: true })).toHaveCount(2)
  await expect(usage.getByText('Anbieter Zwölf (DEMO) · openai', { exact: true })).toBeVisible()
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

// ---------------------------------------------------------------------- keyboard

test('HF-KEYBOARD a task can be added and completed and an application recorded from the keyboard alone', async ({ page, context, baseURL }) => {
  await page.addInitScript(() => {
    window.homeKeyboardErrors = []
    window.addEventListener('error', event => window.homeKeyboardErrors.push(event.message))
  })
  const card = cardOf(1, SMALL_TITLE, 'Kleine Firma GmbH (DEMO)')
  const state = makeState({ cards: [card] })
  await installHome({ context, baseURL, state })
  await openHome(page, VIEWPORTS[0])
  const KEY_TASK = 'Per Tastatur erledigen (DEMO)'

  // Add: type in the focused field and press Enter. Focus stays in the field for the next entry.
  await taskForm(page).getByLabel('Task title').focus()
  await page.keyboard.type(KEY_TASK)
  await page.keyboard.press('Enter')
  await expect(taskList(page)).toContainText(KEY_TASK)
  await expect(taskForm(page).getByLabel('Task title')).toBeFocused()
  expect(bodiesOf(state, 'POST /home/tasks')).toHaveLength(1)

  // Complete: the row action is reachable by focus and activated with Enter.
  const completeButton = taskList(page).getByRole('button', { name: `Complete ${KEY_TASK}`, exact: true })
  await completeButton.focus()
  await expect(completeButton).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(completedSummary(page)).toHaveText('1 completed today')
  await expect(taskList(page).getByRole('listitem')).toHaveCount(0)
  expect(count(state, 'POST /home/tasks/:id/complete')).toBe(1)

  // Record an application: open with Enter, focus lands on the Job select, choose with ArrowDown,
  // Tab to the date and the submit button, submit with Enter, and focus returns to the heading.
  const opener = region(page, 'Your search').getByRole('button', { name: 'Record application', exact: true })
  await opener.focus()
  await page.keyboard.press('Enter')
  const form = page.getByRole('form', { name: 'Record application' })
  await expect(form.getByLabel('Job')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(form.getByLabel('Job')).toHaveValue(card.card_key)
  await page.keyboard.press('Tab')
  await expect(form.getByLabel('Application date')).toBeFocused()
  // The browser can tab through several segments inside a native date input.
  const cvVersion = form.getByLabel('CV version used (optional)', { exact: true })
  for (let presses = 0; presses < 4; presses += 1) {
    await page.keyboard.press('Tab')
    if (await cvVersion.evaluate(node => node === document.activeElement)) break
  }
  await expect(cvVersion).toBeFocused()
  for (const control of [
    form.getByLabel('Cover letter version used (optional)', { exact: true }),
    form.getByText('Add material text (optional)', { exact: true }),
    form.getByRole('button', { name: 'Choose saved assessment (optional)', exact: true }),
    form.getByRole('button', { name: 'Record application', exact: true }),
  ]) {
    await page.keyboard.press('Tab')
    await expect(control).toBeFocused()
  }
  await page.keyboard.press('Enter')
  await expect(form).toHaveCount(0)
  await expect(heading(page, 'Your search')).toBeFocused()
  expect(bodiesOf(state, 'POST /home/applications')).toEqual([{ application_id: expect.stringMatching(UUID_PATTERN), card_key: card.card_key, applied_on: dateOf(0) }])
  await expect(metric(page, 'Active applications')).toHaveText('1')
  expect(await page.evaluate(() => window.homeKeyboardErrors)).toEqual([])
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

for (const viewport of VIEWPORTS) for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`HF-TODAY-LAYOUT keeps schedule movement and reading position at ${viewport.width}×1000 (${reducedMotion})`, async ({ page, context, baseURL }) => {
    const reduced = reducedMotion === 'reduce'
    await page.emulateMedia({ reducedMotion })
    const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
    const state = makeState({ cards: [card], tasks: Array.from({ length: 5 }, (_, index) => task(index + 1, `${LONG_TASK} ${index + 1}`)) })
    let gate
    async function deferRefresh(_route, _request, ok) {
      await gate?.promise
      return ok()
    }
    await installHome({ context, baseURL, state, routes: { 'GET /home/overview': deferRefresh, 'GET /home/activity': deferRefresh } })
    await openHome(page, viewport)
    await expect(page.locator('.home-page__records-entry')).not.toHaveAttribute('data-arriving', 'true')
    const refresh = page.getByRole('button', { name: 'Refresh UI', exact: true })
    const today = region(page, 'Today')
    const empty = today.getByText(/No more events scheduled today/)
    const upcoming = today.getByText(LONG_EVENT, { exact: true })
    const scroller = viewport.width === 900 ? '.app-shell__content--home' : '.home-page__overview'
    const newTask = task(72, 'Neue Aufgabe zur langfristigen Verkehrsplanung (DEMO)')
    await expect(empty).toBeVisible()
    await expect(page.locator('.home-page__activity-scroll')).toBeVisible()
    expect(await refresh.boundingBox()).toMatchObject({ width: 44, height: 44 })

    async function startFrames() {
      return page.evaluateHandle(({ selector, newTaskId }) => {
        const surface = document.querySelector('.home-page__today .home-page__featured-event')
        const form = document.querySelector('.home-page__task-form')
        const calendar = document.querySelector('.home-page__activity-scroll')
        const scrollRoot = document.querySelector(selector)
        const upcoming = document.querySelector('.home-page__upcoming')
        const search = document.querySelector('.home-page__search')
        const taskList = document.querySelector('.home-page__task-list')
        const originalTask = taskList.querySelector('li')
        const taskShift = row => {
          const transform = getComputedStyle(row).transform
          return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42
        }
        const frames = []
        let finishAt = Infinity
        const finished = new Promise(resolve => {
          function frame() {
            const currentSurface = document.querySelector('.home-page__today .home-page__featured-event')
            const addedTask = taskList.querySelector(`[data-home-record="task:${newTaskId}"]`)
            frames.push({ sameSurface: currentSurface === surface, height: currentSurface.getBoundingClientRect().height,
              opacity: Number(getComputedStyle(currentSurface).opacity), top: form.getBoundingClientRect().top,
              calendar: calendar.getBoundingClientRect().top, scroll: scrollRoot.scrollTop,
              upcomingHeight: upcoming.getBoundingClientRect().height, searchTop: search.getBoundingClientRect().top,
              originalTaskOffset: originalTask.getBoundingClientRect().top - taskList.getBoundingClientRect().top,
              originalTaskShift: taskShift(originalTask), addedTaskShift: addedTask ? taskShift(addedTask) : null })
            if (performance.now() < finishAt) requestAnimationFrame(frame)
            else resolve()
          }
          frame()
        })
        return { frames, finished, finish: () => { finishAt = performance.now() + 300 } }
      }, { selector: scroller, newTaskId: newTask.task_id })
    }
    async function endFrames(capture) {
      const frames = await capture.evaluate(async run => { run.finish(); await run.finished; return run.frames })
      await capture.dispose()
      return frames
    }

    for (const [addEvent, visible] of [[true, upcoming], [false, empty]]) {
      const capture = await startFrames()
      if (addEvent) state.events.push(event(71, LONG_EVENT, 'interview', iso(0, 23, 55), { card_key: card.card_key }))
      else state.events[0].cancelled = true
      await refresh.press('Enter')
      await expect(visible).toBeVisible()
      const frames = await endFrames(capture)
      expect(frames.every(frame => frame.sameSurface && frame.opacity === 1)).toBe(true)
      const heights = [...new Set(frames.map(frame => frame.height))]
      const formTops = [...new Set(frames.map(frame => frame.top))]
      const upcomingHeights = [...new Set(frames.map(frame => frame.upcomingHeight))]
      const searchTops = [...new Set(frames.map(frame => frame.searchTop))]
      expect(addEvent ? heights.at(-1) > heights[0] : heights.at(-1) < heights[0]).toBe(true)
      if (reduced) {
        expect(heights).toHaveLength(2)
        expect(formTops).toHaveLength(2)
        expect(upcomingHeights).toHaveLength(2)
        expect(searchTops).toHaveLength(2)
      } else {
        expect(heights.length).toBeGreaterThan(2)
        expect(formTops.length).toBeGreaterThan(2)
        expect(upcomingHeights.length).toBeGreaterThan(2)
        expect(searchTops.length).toBeGreaterThan(2)
        if (viewport.width === 900) {
          const upcomingChange = Math.abs(upcomingHeights.at(-1) - upcomingHeights[0])
          const largestStep = Math.max(...frames.slice(1).map((frame, index) => Math.abs(frame.upcomingHeight - frames[index].upcomingHeight)))
          expect(largestStep).toBeLessThan(upcomingChange)
        }
      }
    }

    await refresh.focus()
    await page.locator(scroller).evaluate(node => { node.scrollTop = 200 })
    const held = deferred()
    gate = held
    const capture = await startFrames()
    try {
      await page.keyboard.press('Enter')
      await expect(page.getByText('Refreshing records…', { exact: true })).toBeVisible()
      await expect(page.getByText('Refreshing activity…', { exact: true })).toBeVisible()
      await expect(refresh).toBeFocused()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    } finally { held.resolve() }
    const frames = await endFrames(capture)
    expect(frames[0].scroll).toBe(200)
    for (const property of ['scroll', 'top', 'calendar', 'upcomingHeight', 'searchTop']) {
      expect([...new Set(frames.map(frame => frame[property]))]).toEqual([frames[0][property]])
    }
    await expect(refresh).toBeFocused()

    await page.locator(scroller).evaluate(node => { node.scrollTop = 0 })
    const insertion = await startFrames()
    state.tasks.push(newTask)
    await refresh.press('Enter')
    await expect(today.getByText(newTask.title, { exact: true })).toBeVisible()
    const taskFrames = await endFrames(insertion)
    const addedShifts = taskFrames.map(frame => frame.addedTaskShift).filter(shift => shift !== null)
    expect([...new Set(taskFrames.map(frame => frame.originalTaskOffset))]).toEqual([0])
    expect([...new Set(taskFrames.map(frame => frame.originalTaskShift))]).toEqual([0])
    expect(addedShifts.at(-1)).toBe(0)
    if (reduced) expect([...new Set(addedShifts)]).toEqual([0])
    else {
      expect(Math.min(...addedShifts)).toBeLessThan(0)
      expect(Math.max(...addedShifts)).toBe(0)
    }
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
  })
}

test('Home attaches an explicitly chosen saved assessment and reads only that recorded revision', async ({ page, context, baseURL }) => {
  const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const state = makeState({ cards: [card] })
  const snapshot = (version, matchId, revision) => ({
    match_id: matchId, card_key: card.card_key, version, revision, created_at: iso(-4), updated_at: iso(-3),
    mode: 'local_review', posting_snapshot: card.posting, profile_snapshot: null, goal_snapshot: null,
    inputs: { fingerprint: `inputs-${version}`, posting_revision: 'saved-card', profile_revision: version, goal_revision: 1, rule_revision: 'local-review-v1' },
    groups: [], judgments: [], summary: { groups: [], qualification_warnings: [], capability_gaps: [], preference_conflicts: [],
      evidence_coverage: { total: 0, linked: 0, unknown: 0, explicitly_not_applicable: 0 } },
  })
  const older = snapshot(1, uuid(951), 2)
  const newerRevision = snapshot(1, older.match_id, 3)
  const current = snapshot(2, uuid(952), 4)
  const reference = { match_id: older.match_id, revision: older.revision }
  const historyRead = `GET /matching/card/${card.card_key}/history`
  await installHome({ context, baseURL, state, routes: {
    [historyRead]: (route, request) => {
      expect(new URL(request.url()).searchParams.get('include_revisions')).toBe('true')
      return route.fulfill({ json: [
        { match: current, current_inputs: current.inputs, stale: false, stale_reasons: [] },
        { match: newerRevision, current_inputs: current.inputs, stale: true, stale_reasons: ['profile'] },
        { match: older, current_inputs: current.inputs, stale: true, stale_reasons: ['profile'] },
      ] })
    },
    'POST /home/applications': (route, request) => {
      const body = request.postDataJSON()
      const created = state.createApplication(body)
      created.json.assessment = body.assessment
      return respond(route, created)
    },
    'GET /home/applications/:id/assessment': (route, request) => {
      expect(idOf(request)).toBe(state.applications[0].application_id)
      return route.fulfill({ json: older })
    },
  } })
  await openHome(page, VIEWPORTS[0])
  const search = region(page, 'Your search')
  await search.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
  const form = search.getByRole('form', { name: 'Record application', exact: true })
  await form.getByRole('combobox', { name: 'Job', exact: true }).selectOption(card.card_key)
  await form.getByLabel('CV version used (optional)', { exact: true }).fill('Lebenslauf für Energieversorgung, Fassung 3')
  expect(count(state, historyRead)).toBe(0)
  const choose = form.getByRole('button', { name: 'Choose saved assessment (optional)', exact: true })
  await choose.press('Enter')
  const chooser = form.getByRole('region', { name: 'Saved assessments', exact: true })
  await expect(chooser.getByRole('heading', { name: 'Saved assessments', exact: true })).toBeFocused()
  const attach = chooser.getByRole('button', { name: 'Attach selected assessment', exact: true })
  await expect(attach).toBeDisabled()
  const versions = chooser.getByRole('combobox', { name: 'Saved assessment version', exact: true })
  for (const control of [choose, versions, attach]) {
    const box = await control.boundingBox()
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
  }
  await versions.selectOption(`${older.match_id}:${older.revision}`)
  await expect(chooser.getByText('This saved review uses earlier inputs.', { exact: true })).toBeVisible()
  await expect(form.getByText(/Assessment attached to this draft/)).toHaveCount(0)
  await attach.press('Enter')
  await expect(form.getByRole('button', { name: 'Change saved assessment', exact: true })).toBeFocused()
  await expect(form.getByText(/Assessment attached to this draft.*Review 1, saved revision 2/)).toBeVisible()
  expect(count(state, historyRead)).toBe(1)
  expect(state.writes).toEqual([])
  await form.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
  await expect(form).toHaveCount(0)
  expect(bodiesOf(state, 'POST /home/applications')).toEqual([{
    application_id: expect.stringMatching(UUID_PATTERN), card_key: card.card_key, applied_on: dateOf(0),
    cv_version: 'Lebenslauf für Energieversorgung, Fassung 3', assessment: reference,
  }])
  expect(count(state, 'GET /home/applications/:id/assessment')).toBe(0)
  await search.getByText('Applications (1)', { exact: true }).press('Enter')
  const open = search.getByRole('button', { name: 'View attached assessment', exact: true })
  await open.press('Enter')
  const recorded = search.getByRole('region', { name: 'Assessment attached to this application', exact: true })
  await expect(recorded).toContainText('Review 1, saved revision 2')
  await expect(recorded).toContainText('Confirmed evidence for 0 items out of 0')
  await expect(recorded.getByRole('heading')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  expect(count(state, 'GET /home/applications/:id/assessment')).toBe(1)
  expect(state.writes).toHaveLength(1)
  expect(state.unexpected).toEqual([])
})

test('Home can record without an assessment after a failed and empty history read', async ({ page, context, baseURL }) => {
  const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const state = makeState({ cards: [card] })
  const historyRead = `GET /matching/card/${card.card_key}/history`
  await installHome({ context, baseURL, state, routes: {
    [historyRead]: route => count(state, historyRead) === 1
      ? route.fulfill({ status: 503, json: { detail: 'Synthetic local read failure' } })
      : route.fulfill({ json: [] }),
  } })
  await openHome(page, VIEWPORTS[1])
  const search = region(page, 'Your search')
  await search.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
  const form = search.getByRole('form', { name: 'Record application', exact: true })
  await form.getByRole('combobox', { name: 'Job', exact: true }).selectOption(card.card_key)
  await form.getByLabel('Cover letter version used (optional)', { exact: true }).fill('Anschreiben für kommunale Infrastruktur, Fassung B')
  await form.getByRole('button', { name: 'Choose saved assessment (optional)', exact: true }).press('Enter')
  await expect(form.getByRole('alert')).toBeVisible()
  await form.getByRole('button', { name: 'Retry saved assessments', exact: true }).press('Enter')
  await expect(form.getByText(/No saved assessments for this job/)).toBeVisible()
  expect(count(state, historyRead)).toBe(2)
  expect(state.writes).toEqual([])
  await form.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
  await expect(form).toHaveCount(0)
  expect(bodiesOf(state, 'POST /home/applications')).toEqual([{
    application_id: expect.stringMatching(UUID_PATTERN), card_key: card.card_key, applied_on: dateOf(0),
    cover_letter_version: 'Anschreiben für kommunale Infrastruktur, Fassung B',
  }])
  await expect(search.getByRole('button', { name: 'View attached assessment', exact: true })).not.toBeVisible()
  expect(state.unexpected).toEqual([])
})

// ------------------------------------------------------------------ visual evidence

// Named states per viewport; the unchanged "before" Home pictures are archived from the earlier
// checkpoint and are not recaptured here. A passing geometry check is not visual approval: the
// host archives the images and a person judges them.
async function captureHomeEvidence({ page, context, baseURL }, testInfo, viewport) {
  testInfo.setTimeout(90_000)
  const label = `${viewport.width}x${viewport.height}`
  const geometry = {
    source: 'Synthetic public DEMO fixtures under closed mocks; no real backend, database, keyring or supplier',
    viewport, states: {},
  }
  const providers = [
    { provider_key: uuid(701), display_name: 'Anbieter ohne Budget (DEMO)', provider: 'openai', monthly_budget_usd: null, budget_status: 'not_set' },
    { provider_key: uuid(703), display_name: 'Anbieter Zwölf (DEMO)', provider: 'openai', monthly_budget_usd: 12.5, budget_status: 'set' },
  ]
  const state = makeState(seededRecords({ providers }))
  let outage = false
  let rejectTasks = false
  const fail = (route) => route.fulfill({ status: 500, json: { detail: 'DEMO outage' } })
  await installHome({ context, baseURL, state, routes: {
    'GET /home/overview': (route, request, ok) => (outage ? fail(route) : ok()),
    'GET /home/activity': (route, request, ok) => (outage ? fail(route) : ok()),
    'POST /home/tasks': (route, request, ok) => (rejectTasks ? route.fulfill({ status: 422, json: { detail: 'DEMO rejection' } }) : ok()),
  } })

  // `targets` are [name, locator] pairs naming what the picture must show. A first-screen frame is
  // the untouched arrival view: every scroll offset must be zero and every target already inside
  // the window. Other frames scroll the real content container to the first target.
  async function capture(stateName, targets, { firstScreen = false } = {}) {
    const problems = await horizontalProblems(page)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    geometry.states[stateName] = { documentOverflow: overflow, layoutProblems: problems, shown: targets.map(([name]) => name), firstScreen }
    expect(overflow, `${stateName}: the page must not scroll horizontally`).toBeLessThanOrEqual(1)
    expect(problems, `${stateName}: nothing may leave the overview column`).toEqual([])
    if (firstScreen) {
      const scrolled = await scrollOffsets(page)
      geometry.states[stateName].scrollOffsets = scrolled
      expect(scrolled, `${stateName}: the first screen must be captured unscrolled`).toEqual([])
      const hidden = []
      for (const [name, locator] of targets) {
        const problem = await visibilityProblem(locator)
        if (problem) hidden.push(`${name}: ${problem}`)
      }
      expect(hidden, `${stateName}: every named target must be visible without scrolling`).toEqual([])
    } else await frameTargets(targets)
    geometry.states[stateName].boxes = Object.fromEntries(await Promise.all(targets.map(async ([name, locator]) => [name, await locator.boundingBox()])))
    // Run artifacts on disk, not committed baselines, and never a visual approval.
    const file = testInfo.outputPath(`home-${label}-${stateName}.png`)
    await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' })
    await testInfo.attach(`home-${label}-${stateName}`, { path: file, contentType: 'image/png' })
  }

  // 1. Seeded first screen, straight from the real entry: greeting, summary, Today and its form.
  await openHome(page, viewport)
  await expect(region(page, 'Today')).toBeVisible()
  await expect(page.locator('.home-page__records-entry')).not.toHaveAttribute('data-arriving', 'true')
  await capture('first-screen-seeded', [
    ['Greeting heading', page.getByRole('heading', { level: 1 })],
    ['Summary', page.locator('.home-page__summary')],
    ['Today heading', heading(page, 'Today')],
    ['Add task form', taskForm(page)],
  ], { firstScreen: true })

  // 2. Lower half: heatmap and recent activity, scrolled inside the real overview container.
  await capture('lower-activity', [
    ['Activity calendar heading', heading(page, 'Activity calendar')],
    ['Recent activity heading', heading(page, 'Recent activity')],
    ['First recent activity row', region(page, 'Recent activity').getByRole('listitem').first()],
  ])

  // 3. Lower half: AI usage with the budget preferences.
  await capture('lower-usage', [
    ['AI usage heading', page.getByRole('heading', { name: 'AI usage', level: 2, exact: true })],
    ['Estimated cost', page.locator('.home-page__usage-metrics > div').first()],
    ['Provider budgets', page.locator('.home-page__provider-budgets')],
  ])

  // 4. Record-application form opened from the section action.
  await overviewScroller(page).evaluate((el) => { el.scrollTop = 0 })
  await region(page, 'Your search').getByRole('button', { name: 'Record application', exact: true }).click()
  const form = page.getByRole('form', { name: 'Record application' })
  await expect(form.getByLabel('Job')).toBeVisible()
  await form.getByLabel('Job').selectOption({ index: 1 })
  await capture('application-form', [
    ['Your search heading', heading(page, 'Your search')],
    ['Job select', form.getByLabel('Job')],
    ['Application date', form.getByLabel('Application date')],
    ['Submit', form.getByRole('button', { name: 'Record application', exact: true })],
  ])
  await form.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(form).toHaveCount(0)

  // 5. A rejected task save keeps the long draft next to the form with a plain explanation.
  rejectTasks = true
  await overviewScroller(page).evaluate((el) => { el.scrollTop = 0 })
  await taskForm(page).getByLabel('Task title').fill(LONG_TASK)
  await taskForm(page).getByRole('button', { name: 'Add task', exact: true }).click()
  await expect(taskForm(page).getByRole('alert')).toContainText('draft is still here')
  await capture('task-save-failure', [
    ['Today heading', heading(page, 'Today')],
    ['Task title draft', taskForm(page).getByLabel('Task title')],
    ['Save failure message', taskForm(page).getByRole('alert')],
  ])
  rejectTasks = false

  // 6. Load error: both reads fail, so errors and Retry replace the content (not an empty state).
  outage = true
  await page.getByRole('button', { name: 'Refresh UI', exact: true }).click()
  await expect(page.locator('.home-page__load-error').first()).toBeVisible()
  await overviewScroller(page).evaluate((el) => { el.scrollTop = 0 })
  await capture('load-error', [
    ['Home error message', page.locator('.home-page__load-error').first().getByRole('alert')],
    ['Retry Home', page.getByRole('button', { name: 'Retry Home', exact: true })],
  ])

  // 7. A new user's empty Home, entered from the real entry after the server has no records.
  outage = false
  state.load({})
  await page.reload()
  await mainNavigation(page).getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Demo Student')
  await expect(page.getByText(/No pending tasks for today/)).toBeVisible()
  await expect(page.locator('.home-page__records-entry')).not.toHaveAttribute('data-arriving', 'true')
  await capture('empty', [
    ['Sample posting', page.getByRole('button', { name: 'Try a sample posting' })],
    ['Paste a posting', page.locator('.home-introduction').getByRole('button', { name: 'Import posting' })],
    ['Posting draft', page.locator('.home-introduction').getByRole('textbox', { name: 'Posting text' })],
  ], { firstScreen: true })
  await capture('empty-search', [['Your search heading', heading(page, 'Your search')]])

  const geometryFile = testInfo.outputPath(`home-${label}-geometry.json`)
  await writeFile(geometryFile, JSON.stringify(geometry, null, 2), 'utf8')
  await testInfo.attach(`home-${label}-geometry.json`, { path: geometryFile, contentType: 'application/json' })
  expect(state.unexpected, 'All non-Vite requests must be explicitly mocked').toEqual([])
}

test('HF-VISUAL home evidence at 1440x1000 captures seeded, lower, form, save-failure, load-error and empty states', async ({ page, context, baseURL }, testInfo) => {
  await captureHomeEvidence({ page, context, baseURL }, testInfo, VIEWPORTS[0])
})

test('HF-VISUAL home evidence at 900x1000 captures seeded, lower, form, save-failure, load-error and empty states', async ({ page, context, baseURL }, testInfo) => {
  await captureHomeEvidence({ page, context, baseURL }, testInfo, VIEWPORTS[1])
})

function assessmentSnapshot(card, version, timestamp, revision = 1) {
  return {
    match_id: uuid(980 + version), card_key: card.card_key, version, revision,
    created_at: timestamp, updated_at: timestamp, mode: 'local_review',
    posting_snapshot: structuredClone(card.posting), profile_snapshot: null, goal_snapshot: null,
    inputs: { fingerprint: `inputs-${version}`, posting_revision: 'saved-card', profile_revision: version, goal_revision: 1, rule_revision: 'local-review-v1' },
    groups: [], judgments: [], summary: {
      groups: [], qualification_warnings: [], capability_gaps: [], preference_conflicts: [],
      evidence_coverage: { total: 0, linked: 0, unknown: 0, explicitly_not_applicable: 0 },
    },
  }
}

function eligibleHistory(records) {
  return records.map((match, index) => ({
    match, current_inputs: records[0].inputs, stale: index > 0, stale_reasons: index > 0 ? ['profile'] : [],
  }))
}

async function openAssessmentDraft(page, viewport, card) {
  await openHome(page, viewport)
  const search = region(page, 'Your search')
  await search.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
  const form = search.getByRole('form', { name: 'Record application', exact: true })
  await form.getByRole('combobox', { name: 'Job', exact: true }).selectOption(card.card_key)
  return { search, form,
    date: form.getByLabel('Application date', { exact: true }),
    cv: form.getByLabel('CV version used (optional)', { exact: true }),
    letter: form.getByLabel('Cover letter version used (optional)', { exact: true }),
    submit: form.getByRole('button', { name: 'Record application', exact: true }),
    chooser: form.getByRole('region', { name: 'Saved assessments', exact: true }),
  }
}

test('R042-02 Home keeps an attached later assessment visible while changing the application date', async ({ page, context, baseURL }, testInfo) => {
  const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const state = makeState({ cards: [card] })
  const older = assessmentSnapshot(card, 1, '2026-08-22T21:59:59Z', 2)
  const afterBerlinMidnight = assessmentSnapshot(card, 2, '2026-08-22T22:00:00Z')
  afterBerlinMidnight.created_at = '2026-08-19T19:00:00Z'
  const newer = assessmentSnapshot(card, 3, '2026-11-29T10:00:00Z')
  const unverified = assessmentSnapshot(card, 4, '2026-08-12T11:00:00')
  const reference = { match_id: older.match_id, revision: older.revision }
  const historyRead = `GET /matching/card/${card.card_key}/history`
  await installHome({ context, baseURL, state, routes: {
    [historyRead]: route => route.fulfill({ json: eligibleHistory([unverified, newer, afterBerlinMidnight, older]) }),
    'POST /home/applications': (route, request) => {
      const body = request.postDataJSON()
      const created = state.createApplication(body)
      created.json.assessment = body.assessment
      return respond(route, created)
    },
    'GET /home/applications/:id/assessment': (route, request) => {
      expect(idOf(request)).toBe(state.applications[0].application_id)
      return route.fulfill({ json: older })
    },
  } })
  const { search, form, date, cv, letter, submit, chooser } = await openAssessmentDraft(page, VIEWPORTS[0], card)
  const cvName = 'Lebenslauf für den regionalen Schienenverkehr – Fassung 3'
  const letterName = 'Anschreiben für barrierefreie Fahrgastinformation – Fassung B'
  await cv.fill(cvName)
  await letter.fill(letterName)
  await date.fill('')
  await form.getByRole('button', { name: 'Choose saved assessment (optional)', exact: true }).press('Enter')
  const versions = chooser.getByRole('combobox', { name: 'Saved assessment version', exact: true })
  const attach = chooser.getByRole('button', { name: 'Attach selected assessment', exact: true })
  await versions.selectOption(`${newer.match_id}:${newer.revision}`)
  await attach.press('Enter')
  await expect(form.getByText(/Assessment attached to this draft.*Review 3, saved revision 1/)).toBeVisible()
  await expect(date).toHaveValue('')
  await date.fill('2026-11-29')
  await expect(submit).toBeEnabled()

  await date.fill('2026-08-22')
  await expect(form.getByText(/The attached assessment was saved after the application date/)).toBeVisible()
  await expect(form.getByText(/Assessment attached to this draft.*Review 3, saved revision 1/)).toBeVisible()
  await expect(submit).toBeDisabled()
  await expect(cv).toHaveValue(cvName)
  await expect(letter).toHaveValue(letterName)
  expect(count(state, historyRead)).toBe(1)
  expect(state.writes).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('retained-later-assessment.png') })

  await form.getByRole('button', { name: 'Change saved assessment', exact: true }).press('Enter')
  await expect(chooser.getByRole('heading')).toBeFocused()
  await expect(versions.locator('option')).toHaveCount(2)
  await expect(versions.locator(`option[value="${afterBerlinMidnight.match_id}:1"]`)).toHaveCount(0)
  await expect(versions.locator(`option[value="${newer.match_id}:1"]`)).toHaveCount(0)
  await expect(versions.locator(`option[value="${unverified.match_id}:1"]`)).toHaveCount(0)
  await versions.selectOption(`${older.match_id}:${older.revision}`)
  await attach.press('Enter')
  await expect(form.getByRole('button', { name: 'Change saved assessment', exact: true })).toBeFocused()
  await expect(submit).toBeEnabled()
  expect(state.writes).toEqual([])
  await submit.press('Enter')
  await expect(form).toHaveCount(0)
  expect(bodiesOf(state, 'POST /home/applications')).toEqual([{
    application_id: expect.stringMatching(UUID_PATTERN), card_key: card.card_key, applied_on: '2026-08-22',
    cv_version: cvName, cover_letter_version: letterName, assessment: reference,
  }])
  await search.getByText('Applications (1)', { exact: true }).press('Enter')
  await search.getByRole('button', { name: 'View attached assessment', exact: true }).press('Enter')
  await expect(region(page, 'Assessment attached to this application')).toContainText('Review 1, saved revision 2')
  expect(state.unexpected).toEqual([])
})

test('R042-02 Home preserves the draft after the server rejects the assessment date', async ({ page, context, baseURL }, testInfo) => {
  const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const state = makeState({ cards: [card] })
  const record = assessmentSnapshot(card, 2, '2026-08-22T10:00:00Z', 3)
  const historyRead = `GET /matching/card/${card.card_key}/history`
  await installHome({ context, baseURL, state, routes: {
    [historyRead]: route => route.fulfill({ json: eligibleHistory([record]) }),
    'POST /home/applications': (route, request, accept) => request.postDataJSON().assessment
      ? route.fulfill({ status: 409, json: { detail: 'home.assessment_after_application' } })
      : accept(),
  } })
  const { form, date, letter, submit, chooser } = await openAssessmentDraft(page, VIEWPORTS[1], card)
  const letterName = 'Anschreiben für kommunale Infrastruktur – Fassung B'
  await date.fill('2026-08-22')
  await letter.fill(letterName)
  await form.getByRole('button', { name: 'Choose saved assessment (optional)', exact: true }).press('Enter')
  await chooser.getByRole('combobox', { name: 'Saved assessment version', exact: true }).selectOption(`${record.match_id}:${record.revision}`)
  await chooser.getByRole('button', { name: 'Attach selected assessment', exact: true }).press('Enter')
  await submit.press('Enter')
  await expect(form.getByText(/saved after the application date/i)).toBeVisible()
  await expect(submit).toBeDisabled()
  await expect(date).toHaveValue('2026-08-22')
  await expect(letter).toHaveValue(letterName)
  expect(state.writes).toHaveLength(1)
  await page.screenshot({ path: testInfo.outputPath('rejected-assessment-date.png') })
  await form.getByRole('button', { name: 'Remove attached assessment', exact: true }).press('Enter')
  await expect(form.getByRole('button', { name: 'Choose saved assessment (optional)', exact: true })).toBeFocused()
  await expect(letter).toHaveValue(letterName)
  await expect(submit).toBeEnabled()
  await submit.press('Enter')
  await expect(form).toHaveCount(0)
  const [rejected, accepted] = bodiesOf(state, 'POST /home/applications')
  expect(accepted.application_id).not.toBe(rejected.application_id)
  expect(accepted).toEqual({
    application_id: expect.stringMatching(UUID_PATTERN), card_key: card.card_key, applied_on: '2026-08-22',
    cover_letter_version: letterName,
  })
  expect(count(state, historyRead)).toBe(1)
  expect(state.unexpected).toEqual([])
})

test('R035-03 Home reads an exact legacy assessment with unavailable and empty eligibility', async ({ page, context, baseURL }) => {
  const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const state = makeState({ cards: [card] })
  const legacy = assessmentSnapshot(card, 1, iso(-4))
  const current = assessmentSnapshot(card, 2, iso(-2))
  legacy.posting_snapshot.classification.eligibility = { value: '', origin: 'source' }
  legacy.groups.push({
    group_id: uuid(990), dimension: 'qualification', label: 'Applicant eligibility', importance: 'unknown', item_rule: 'all_of',
    targets: [{ target_id: uuid(991), label: '', is_example: false, posting_available: false, constraint_id: null, category: null }],
  }, {
    group_id: uuid(992), dimension: 'preference', label: 'Search constraints', importance: 'unknown', item_rule: 'all_of',
    targets: [{ target_id: uuid(993), label: 'No search constraints confirmed', is_example: false, posting_available: false, constraint_id: null, category: null }],
  })
  legacy.summary.groups.push(
    { group_id: uuid(990), dimension: 'qualification', importance: 'unknown', status: 'unknown' },
    { group_id: uuid(992), dimension: 'preference', importance: 'unknown', status: 'unknown' },
  )
  legacy.summary.evidence_coverage = { total: 2, linked: 0, unknown: 2, explicitly_not_applicable: 0 }
  const historyRead = `GET /matching/card/${card.card_key}/history`
  await installHome({ context, baseURL, state, routes: {
    [historyRead]: route => route.fulfill({ json: eligibleHistory([current, legacy]) }),
    'POST /home/applications': (route, request) => {
      const body = request.postDataJSON()
      const created = state.createApplication(body)
      created.json.assessment = body.assessment
      return respond(route, created)
    },
    'GET /home/applications/:id/assessment': (route, request) => {
      expect(idOf(request)).toBe(state.applications[0].application_id)
      return route.fulfill({ json: legacy })
    },
  } })
  const { search, form, date, submit, chooser } = await openAssessmentDraft(page, VIEWPORTS[1], card)
  await date.fill(dateOf(-3))
  await form.getByRole('button', { name: 'Choose saved assessment (optional)', exact: true }).press('Enter')
  const versions = chooser.getByRole('combobox', { name: 'Saved assessment version', exact: true })
  await versions.selectOption(`${legacy.match_id}:${legacy.revision}`)
  await chooser.getByRole('button', { name: 'Attach selected assessment', exact: true }).press('Enter')
  await submit.press('Enter')
  await expect(form).toHaveCount(0)
  expect(bodiesOf(state, 'POST /home/applications')[0].assessment).toEqual({ match_id: legacy.match_id, revision: legacy.revision })
  expect(count(state, 'GET /home/applications/:id/assessment')).toBe(0)
  await search.getByText('Applications (1)', { exact: true }).press('Enter')
  const open = search.getByRole('button', { name: 'View attached assessment', exact: true })
  await open.press('Enter')
  const recorded = region(page, 'Assessment attached to this application')
  await expect(recorded).toContainText('Review 1, saved revision 1')
  await recorded.getByText('Review saved evidence', { exact: true }).press('Enter')
  const eligibility = recorded.locator('.posting-match__group').filter({ hasText: 'Applicant eligibility' })
  await eligibility.locator('summary').press('Enter')
  await expect(eligibility.getByText('Eligibility not stated', { exact: true })).toBeVisible()
  await expect(eligibility.getByText(/Posting information missing/)).toBeVisible()
  await page.locator('.app-shell__language').selectOption('fr')
  const inFrench = region(page, 'Évaluation jointe à cette candidature')
  await expect(inFrench.getByText('Conditions d’admissibilité non précisées', { exact: true })).toBeVisible()
  await expect(inFrench.getByText(`Offre enregistrée · ${LONG_TITLE}`, { exact: true })).toBeVisible()
  await inFrench.getByText(/Critères de recherche/).press('Enter')
  await expect(inFrench.getByText('Aucun critère de recherche confirmé', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Voir l’évaluation jointe', exact: true })).toBeFocused()
  expect(count(state, 'GET /home/applications/:id/assessment')).toBe(1)
  expect(state.unexpected).toEqual([])
})

function recordMaterials(state, body) {
  const created = state.createApplication(body)
  if (body.cv_text) created.json.has_cv_text = true
  if (body.cover_letter_text) created.json.has_cover_letter_text = true
  return created
}

function materialCopy(body) {
  return {
    application_id: body.application_id, cv_version: body.cv_version ?? null,
    cover_letter_version: body.cover_letter_version ?? null,
    cv_text: body.cv_text ?? null, cover_letter_text: body.cover_letter_text ?? null,
  }
}

test('NS14 Home records and reads exact optional material text from one application at 1440×1000', async ({ page, context, baseURL }, testInfo) => {
  const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const legacyCard = cardOf(2, SMALL_TITLE, LONG_COMPANY)
  const legacy = {
    application_id: uuid(997), card_key: legacyCard.card_key, status: 'applied',
    applied_on: dateOf(-5), created_at: iso(-5), updated_at: iso(-5), cv_version: 'Legacy labels only',
  }
  const state = makeState({ cards: [card, legacyCard], applications: [legacy] })
  const readMaterials = 'GET /home/applications/:id/materials'
  const writeApplication = 'POST /home/applications'
  const cvBody = '  Lebenslauf – Nahverkehr 😀\n<script>keine Aktion</script>\n  '
  const letterBody = '  Anschreiben für nachhaltige Mobilität\nZweite Zeile\n'
  const cvVersion = 'Lebenslauf für barrierefreie Fahrgastinformation, Fassung 3'
  const letterVersion = 'Anschreiben für kommunalen Schienenverkehr, Fassung B'
  let exact
  await installHome({ context, baseURL, state, routes: {
    [writeApplication]: (route, request) => {
      if (count(state, writeApplication) === 1) return respond(route, { status: 422, json: { detail: 'Synthetic rejection' } })
      const body = request.postDataJSON()
      exact = materialCopy(body)
      return respond(route, recordMaterials(state, body))
    },
    [readMaterials]: (route, request) => {
      expect(idOf(request)).toBe(exact.application_id)
      return count(state, readMaterials) === 1
        ? respond(route, { status: 503, json: { detail: 'Synthetic material read failure' } })
        : route.fulfill({ json: exact })
    },
  } })

  const { search, form, cv, letter, submit } = await openAssessmentDraft(page, VIEWPORTS[0], card)
  const addText = form.getByText('Add material text (optional)', { exact: true })
  const cvText = form.getByRole('textbox', { name: 'CV text (optional)', exact: true })
  const letterText = form.getByRole('textbox', { name: 'Cover letter text (optional)', exact: true })
  await expect(cvText).toBeHidden()
  await addText.press('Enter')
  for (const control of [addText, cvText, letterText]) {
    const box = await control.boundingBox()
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.width).toBeGreaterThanOrEqual(44)
  }
  await cvText.fill('\u200b\u2060\ufeff')
  await submit.press('Enter')
  await expect(cvText).toBeFocused()
  await expect(form.getByText('Enter visible CV text or leave this field blank.', { exact: true })).toBeVisible()
  expect(state.writes).toEqual([])

  await cvText.fill(cvBody)
  await submit.press('Enter')
  await expect(cv).toBeFocused()
  await expect(form.getByText('Enter the CV version for this text.', { exact: true })).toBeVisible()
  expect(state.writes).toEqual([])
  await cv.fill(cvVersion)
  await letter.fill(letterVersion)
  await letterText.fill(letterBody)
  await addText.press('Enter')
  await expect(cvText).toBeHidden()

  await submit.press('Enter')
  await expect(form.getByRole('alert')).toBeVisible()
  await addText.press('Enter')
  await expect(cvText).toHaveValue(cvBody)
  await expect(letterText).toHaveValue(letterBody)
  await page.screenshot({ path: testInfo.outputPath('draft-material-text.png') })
  await submit.press('Enter')
  await expect(form).toHaveCount(0)
  expect(count(state, readMaterials)).toBe(0)
  const requests = bodiesOf(state, writeApplication)
  expect(requests).toEqual([0, 1].map(() => expect.objectContaining({
    application_id: requests[0].application_id, card_key: card.card_key, applied_on: dateOf(0),
    cv_version: cvVersion, cover_letter_version: letterVersion, cv_text: cvBody, cover_letter_text: letterBody,
  })))
  const recorded = state.applications.find(record => record.card_key === card.card_key)
  expect(recorded).toMatchObject({ has_cv_text: true, has_cover_letter_text: true })
  expect(recorded).not.toHaveProperty('cv_text')
  expect(recorded).not.toHaveProperty('cover_letter_text')

  await search.getByText('Applications (2)', { exact: true }).press('Enter')
  const open = search.getByRole('button', { name: 'View material versions', exact: true })
  await expect(open).toHaveCount(1)
  await open.press('Enter')
  const panel = region(page, 'Saved material versions')
  await expect(panel.getByRole('heading', { name: 'Saved material versions', exact: true })).toBeFocused()
  await expect(panel.getByRole('alert')).toBeVisible()
  await panel.getByRole('button', { name: 'Retry material versions', exact: true }).press('Enter')
  await expect(panel.getByText(cvVersion, { exact: true })).toBeVisible()
  await expect(panel.getByText(letterVersion, { exact: true })).toBeVisible()
  expect(await panel.locator('pre').allTextContents()).toEqual([cvBody, letterBody])
  await expect(panel.locator('script')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('saved-material-versions.png') })
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  expect(count(state, readMaterials)).toBe(2)
  expect(state.writes).toHaveLength(2)
  expect(state.unexpected).toEqual([])
})

test('NS14 Home confirms exact saved text before resolving a lost response at 900×1000', async ({ page, context, baseURL }, testInfo) => {
  const card = cardOf(1, LONG_TITLE, LONG_COMPANY)
  const state = makeState({ cards: [card] })
  const writeApplication = 'POST /home/applications'
  const readMaterials = 'GET /home/applications/:id/materials'
  const version = 'Anschreiben zur Mobilitätsplanung mit langem Titel, Fassung B'
  const body = '😀'.repeat(20_000)
  let exact
  await installHome({ context, baseURL, state, routes: {
    [writeApplication]: async (route, request) => {
      const submitted = request.postDataJSON()
      exact = materialCopy(submitted)
      recordMaterials(state, submitted)
      await route.abort('failed')
    },
    [readMaterials]: (route, request) => {
      expect(idOf(request)).toBe(exact.application_id)
      return route.fulfill({ json: count(state, readMaterials) === 1 ? { ...exact, cover_letter_text: 'Wrong saved text' } : exact })
    },
  } })

  const { form, letter, submit } = await openAssessmentDraft(page, VIEWPORTS[1], card)
  await letter.fill(version)
  await form.getByText('Add material text (optional)', { exact: true }).press('Enter')
  const bodyField = form.getByRole('textbox', { name: 'Cover letter text (optional)', exact: true })
  await form.getByRole('textbox', { name: 'CV text (optional)', exact: true }).fill(' \n\t\u0085')
  await bodyField.fill(`${body}x`)
  await submit.press('Enter')
  await expect(bodyField).toBeFocused()
  await expect(form.getByText('Cover letter text must be 20,000 characters or fewer.', { exact: true })).toBeVisible()
  expect(state.writes).toEqual([])
  await bodyField.fill(body)
  await submit.press('Enter')
  const check = form.getByRole('button', { name: 'Refresh to check', exact: true })
  await expect(check).toBeVisible()
  await expect(bodyField).toBeDisabled()
  expect((await bodyField.inputValue()).length).toBe(40_000)
  expect(count(state, readMaterials)).toBe(0)
  expect(state.writes).toHaveLength(1)

  await check.press('Enter')
  await expect(form.getByText(/Refresh failed.*Keep this draft/)).toBeVisible()
  await expect(form.getByRole('button', { name: 'Retry same request', exact: true })).toBeDisabled()
  expect(await bodyField.inputValue()).toBe(body)
  await page.screenshot({ path: testInfo.outputPath('unconfirmed-material-text.png') })
  expect(count(state, readMaterials)).toBe(1)
  await check.press('Enter')
  await expect(form).toHaveCount(0)
  expect(count(state, readMaterials)).toBe(2)
  const [sent] = bodiesOf(state, writeApplication)
  expect(sent).toEqual({
    application_id: expect.stringMatching(UUID_PATTERN), applied_on: dateOf(0), card_key: card.card_key,
    cover_letter_version: version, cover_letter_text: body,
  })
  expect(state.writes).toHaveLength(1)
  expect(state.unexpected).toEqual([])
})

for (const viewport of VIEWPORTS) {
  test(`R043 Home refresh stays in the top bar while the records pane scrolls at ${viewport.width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    const state = makeState({ tasks: Array.from({ length: 12 }, (_, index) => task(index + 1, `${LONG_TASK} ${index + 1}`)) })
    await installHome({ context, baseURL, state })
    await openHome(page, viewport)
    const refresh = page.getByRole('button', { name: 'Refresh UI', exact: true })
    const title = region(page, 'Today').getByLabel('Task title')
    await expect(refresh).toBeEnabled()
    await title.fill('Mein ungespeicherter nächster Schritt')
    const scroller = page.locator(viewport.width === 900 ? '.app-shell__content--home' : '.home-page__overview')
    await scroller.evaluate(node => { node.scrollTop = 360 })
    expect(await scroller.evaluate(node => node.scrollTop)).toBe(360)
    await expect(page.locator('.app-shell__topbar').getByRole('button', { name: 'Refresh UI', exact: true })).toBeVisible()
    const bounds = await refresh.boundingBox()
    expect(bounds).toMatchObject({ width: 44, height: 44 })
    expect(bounds?.y).toBeGreaterThanOrEqual(0)
    expect((bounds?.y ?? 1000) + 44).toBeLessThanOrEqual(56)
    const readsBeforeRefresh = state.calls.filter(call => call === 'GET /home/overview').length
    await refresh.press('Enter')
    await expect(refresh).toHaveAttribute('aria-disabled', 'false')
    await expect(refresh).toBeFocused()
    expect(await scroller.evaluate(node => node.scrollTop)).toBe(360)
    await expect(title).toHaveValue('Mein ungespeicherter nächster Schritt')
    await page.screenshot({ path: testInfo.outputPath('home-refresh-with-scrolled-records.png'), animations: 'disabled' })
    expect(state.calls.filter(call => call === 'GET /home/overview')).toHaveLength(readsBeforeRefresh + 1)
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
  })

  for (const motion of ['no-preference', 'reduce']) test(`R043 Home moves sections when a job and event arrive together at ${viewport.width}×1000 (${motion})`, async ({ page, context, baseURL }, testInfo) => {
    await page.emulateMedia({ reducedMotion: motion })
    const state = makeState({ tasks: Array.from({ length: 12 }, (_, index) => task(index + 1, `${LONG_TASK} ${index + 1}`)) })
    await installHome({ context, baseURL, state })
    await openHome(page, viewport)
    await expect(page.locator('.home-page__records-entry')).not.toHaveAttribute('data-arriving', 'true')
    const refresh = page.getByRole('button', { name: 'Refresh UI', exact: true })
    await expect(refresh).toHaveAttribute('aria-disabled', 'false')
    const probe = await page.evaluateHandle(() => {
      const records = document.querySelector('.home-page__records-entry')
      const upcoming = document.querySelector('.home-page__upcoming')
      const recent = document.querySelector('.home-page__recent-jobs')
      const activity = document.querySelector('.home-page__activity-scroll')
      const measure = () => ({
        recordsTop: records.getBoundingClientRect().top,
        upcoming: upcoming.getBoundingClientRect().height,
        recentTop: recent.getBoundingClientRect().top,
        activityTop: activity.getBoundingClientRect().top,
      })
      const play = Element.prototype.animate
      const heights = []
      Element.prototype.animate = function (keyframes, options) {
        const animation = play.call(this, keyframes, options)
        if (this.matches('.home-page__featured-event, .home-page__upcoming .information-height, .home-page__recent-jobs .information-height')
          && Array.isArray(keyframes) && keyframes.some(keyframe => keyframe.height)) {
          animation.pause()
          animation.currentTime = 0
          heights.push(animation)
        }
        return animation
      }
      return {
        before: measure(), heights,
        sample: progress => {
          for (const animation of heights) animation.currentTime = Number(animation.effect.getTiming().duration) * progress
          return measure()
        },
        release: () => {
          Element.prototype.animate = play
          for (const animation of heights) animation.finish()
        },
      }
    })
    const before = await probe.evaluate(motionProbe => motionProbe.before)
    try {
      state.cards.push(cardOf(2, LONG_TITLE, LONG_COMPANY))
      state.events.push(event(71, LONG_EVENT, 'interview', iso(0, 23, 55), { card_key: state.cards[0].card_key }))
      await refresh.press('Enter')
      await expect(region(page, 'Upcoming').getByText(LONG_EVENT, { exact: true })).toBeVisible()
      await expect(region(page, 'Recent jobs').getByRole('button', { name: LONG_TITLE, exact: true })).toBeVisible()
      const count = await probe.evaluate(motionProbe => motionProbe.heights.length)
      const beginning = await probe.evaluate(motionProbe => motionProbe.sample(0))
      const middle = await probe.evaluate(motionProbe => motionProbe.sample(0.5))
      const end = await probe.evaluate(motionProbe => motionProbe.sample(1))
      const gap = frame => frame.activityTop - frame.recentTop
      // The first saved job dismisses onboarding above the records being measured.
      const activityOffset = frame => frame.activityTop - frame.recordsTop
      expect(activityOffset(end) - activityOffset(before)).toBeGreaterThan(10)
      if (motion === 'reduce') {
        expect(count).toBe(0)
        expect(beginning).toEqual(end)
      } else {
        expect(count).toBe(3)
        expect(middle.upcoming).toBeGreaterThan(beginning.upcoming)
        expect(middle.upcoming).toBeLessThan(end.upcoming)
        expect(gap(middle)).toBeGreaterThan(gap(beginning))
        expect(gap(middle)).toBeLessThan(gap(end))
        await probe.evaluate(motionProbe => motionProbe.sample(0.5))
        await page.screenshot({ path: testInfo.outputPath('home-combined-arrival-midframe.png') })
      }
      const frameFile = testInfo.outputPath('combined-arrival-frames.json')
      await writeFile(frameFile, JSON.stringify({ before, beginning, middle, end }))
      await testInfo.attach('combined-arrival-frames.json', { path: frameFile, contentType: 'application/json' })
    } finally {
      await probe.evaluate(motionProbe => motionProbe.release())
      await probe.dispose()
    }
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
  })
}

for (const viewport of VIEWPORTS) for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`R045 Home reveals an expanded application, events and recent jobs together at ${viewport.width}×1000 (${reducedMotion})`, async ({ page, context, baseURL }, testInfo) => {
    await page.emulateMedia({ reducedMotion })
    const saved = cardOf(1, SMALL_TITLE, 'Existing DEMO company')
    const applications = [{ application_id: uuid(651), card_key: saved.card_key, applied_on: dateOf(-1),
      status: 'applied', created_at: iso(-1), updated_at: iso(-1) }]
    const state = makeState({ cards: [saved], applications,
      tasks: Array.from({ length: 5 }, (_, index) => task(index + 1, `${LONG_TASK} ${index + 1}`)) })
    await installHome({ context, baseURL, state })
    await openHome(page, viewport)
    await expect(page.locator('.home-page__records-entry')).not.toHaveAttribute('data-arriving', 'true')
    const refresh = page.getByRole('button', { name: 'Refresh UI', exact: true })
    await expect(refresh).toBeEnabled()
    const history = region(page, 'Your search').locator('.home-page__application-history')
    await history.locator(':scope > summary').press('Enter')
    await expect(history).toHaveJSProperty('open', true)
    await expect(history.getByText(SMALL_TITLE, { exact: true })).toBeVisible()
    const cards = Array.from({ length: 4 }, (_, index) => cardOf(index + 2, `${LONG_TITLE} ${index + 1}`, LONG_COMPANY))
    const ids = { application: uuid(652), today: uuid(373), upcoming: uuid(374) }
    const probe = await page.evaluateHandle(({ scroller, ids, jobKeys }) => {
      const scrollRoot = document.querySelector(scroller)
      const activity = document.querySelector('.home-page__activity')
      const records = document.querySelector('.home-page__records-entry')
      const search = document.querySelector('.home-page__search')
      const recent = document.querySelector('.home-page__recent-jobs')
      const selected = new Set([`application:${ids.application}`, `event:${ids.today}`, `event:${ids.upcoming}`, ...jobKeys.map(key => `card:${key}`)])
      const measure = () => {
        const arrivalRows = [...records.querySelectorAll('[data-home-record]')].filter(row => selected.has(row.dataset.homeRecord))
        return { activity: activity.getBoundingClientRect().top + scrollRoot.scrollTop,
          search: search.getBoundingClientRect().height,
          recent: recent.getBoundingClientRect().height,
          rows: arrivalRows.map(row => {
            const style = getComputedStyle(row)
            return { opacity: Number(style.opacity), shift: style.transform === 'none' ? 0 : new DOMMatrixReadOnly(style.transform).m42 }
          }) }
      }
      const arrivals = []
      const heightChanges = []
      const heightAnimations = []
      const play = Element.prototype.animate
      Element.prototype.animate = function (frames, options) {
        if (selected.has(this.dataset?.homeRecord)) {
          arrivals.push({ key: this.dataset.homeRecord, top: this.getBoundingClientRect().top,
            lag: options.delay, from: frames[0], to: frames[1] })
        }
        const animation = play.call(this, frames, options)
        if (records.contains(this) && frames[0]?.height) {
          heightChanges.push({ from: frames[0].height, to: frames[1].height })
          // Sample the layout on the animations' timelines so a slow CI frame cannot skip the transition.
          animation.pause()
          animation.currentTime = 0
          heightAnimations.push(animation)
        }
        return animation
      }
      const frames = [measure()]
      let stopAt = Infinity
      const finished = new Promise(resolve => {
        function frame() {
          frames.push(measure())
          if (performance.now() < stopAt) requestAnimationFrame(frame)
          else resolve()
        }
        requestAnimationFrame(frame)
      })
      const sampleHeights = () => [0, 1 / 3, 2 / 3, 1].map(progress => {
        for (const animation of heightAnimations) animation.currentTime = animation.effect.getTiming().duration * progress
        return measure()
      })
      return { arrivals, heightChanges, frames, finished, sampleHeights, stop: () => { stopAt = performance.now() + 400 },
        restore: () => {
          Element.prototype.animate = play
          for (const animation of heightAnimations) animation.finish()
        } }
    }, { scroller: viewport.width === 900 ? '.app-shell__content--home' : '.home-page__overview', ids, jobKeys: cards.map(card => card.card_key) })
    try {
      state.cards.push(...cards)
      state.applications.push({ application_id: ids.application, card_key: cards[0].card_key, applied_on: dateOf(0),
        status: 'interviewing', created_at: iso(0), updated_at: iso(0) })
      state.events.push(event(73, LONG_EVENT, 'interview', iso(0, 23, 55), { card_key: cards[0].card_key }),
        event(74, `${LONG_EVENT} – zweites Gespräch`, 'interview', iso(3, 16), { card_key: cards[0].card_key }))
      await refresh.press('Enter')
      await expect(history.getByText(cards[0].posting.identity.position_title.value, { exact: true })).toBeVisible()
      await expect(refresh).toBeEnabled()
      const { frames, arrivals, heightChanges, layoutFrames } = await probe.evaluate(async run => {
        run.stop()
        await run.finished
        return { frames: run.frames, arrivals: run.arrivals, heightChanges: run.heightChanges,
          layoutFrames: run.heightChanges.length ? run.sampleHeights() : run.frames }
      })
      const frameFile = testInfo.outputPath('home-simultaneous-refresh-frames.json')
      await writeFile(frameFile, JSON.stringify({ frames, arrivals, heightChanges, layoutFrames }))
      const first = frames[0]
      const last = layoutFrames.at(-1)
      expect(last.rows).toHaveLength(8)
      for (const key of ['activity', 'search', 'recent']) {
        expect(last[key] - first[key]).toBeGreaterThan(10)
        const middle = layoutFrames.filter(frame => frame[key] > first[key] + 1 && frame[key] < last[key] - 1)
        if (reducedMotion === 'reduce') expect.soft(middle, key).toHaveLength(0)
        else expect.soft(middle.length, key).toBeGreaterThan(1)
      }
      if (reducedMotion === 'reduce') {
        expect(arrivals).toEqual([])
        expect(heightChanges).toEqual([])
        expect(frames.filter(frame => frame.rows.some(row => row.shift < 0 || row.opacity < 1))).toEqual([])
      } else {
        expect(arrivals).toHaveLength(last.rows.length)
        const topDown = [...arrivals].sort((first, second) => first.top - second.top)
        expect.soft(arrivals).toEqual(topDown)
        expect.soft(new Set(arrivals.map(row => row.lag)).size).toBe(arrivals.length)
        expect.soft(arrivals.every(row => row.from.opacity === 0 && row.from.transform === 'translateY(-4px)'
          && row.to.opacity === 1 && row.to.transform === 'translateY(0)')).toBe(true)
        expect.soft(frames.some(frame => frame.rows.some(row => row.opacity > 0 && row.opacity < 1 && row.shift < 0))).toBe(true)
      }
      const readCount = count(state, 'GET /home/overview')
      await refresh.press('Enter')
      await expect.poll(() => count(state, 'GET /home/overview')).toBe(readCount + 1)
      await expect(refresh).toBeEnabled()
      await expect(history).toHaveJSProperty('open', true)
      expect(await probe.evaluate(run => ({ arrivals: run.arrivals, heightChanges: run.heightChanges }))).toEqual({ arrivals, heightChanges })
      expect(state.writes).toEqual([])
      expect(state.unexpected).toEqual([])
    } finally {
      await probe.evaluate(run => run.restore())
      await probe.dispose()
    }
  })
}

for (const viewport of VIEWPORTS) {
  test(`R044-01 Home keeps material drafts with the exact selected job at ${viewport.width}×1000`, async ({ page, context, baseURL }) => {
    const berlin = cardOf(31, LONG_TITLE, LONG_COMPANY)
    const dresden = cardOf(32, LONG_TITLE, LONG_COMPANY)
    berlin.posting.work_conditions = { ...berlin.posting.work_conditions, primary_address: { value: 'Berlin', origin: 'source' } }
    dresden.posting.work_conditions = { ...dresden.posting.work_conditions, primary_address: { value: 'Dresden', origin: 'source' } }
    const state = makeState({ cards: [berlin, dresden] })
    await installHome({ context, baseURL, state, routes: {
      'POST /home/applications': (route, request) => respond(route, recordMaterials(state, request.postDataJSON())),
    } })
    const { form, cv, letter, submit } = await openAssessmentDraft(page, viewport, berlin)
    const job = form.getByRole('combobox', { name: 'Job', exact: true })
    const disclosure = form.getByText('Add material text (optional)', { exact: true })
    const cvText = form.getByRole('textbox', { name: 'CV text (optional)', exact: true })
    const letterText = form.getByRole('textbox', { name: 'Cover letter text (optional)', exact: true })
    await cv.fill('Berlin Lebenslauf 4')
    await letter.fill('Berlin Anschreiben 2')
    await disclosure.press('Enter')
    await cvText.fill('  Berliner Werkstudentin\nFassung 4')
    await letterText.fill('Nur für den Standort Berlin.')
    await disclosure.press('Enter')
    await job.selectOption(dresden.card_key)

    if (viewport.width === 900) {
      await expect(cv).toHaveValue('')
      await expect(letter).toHaveValue('')
      await disclosure.press('Enter')
      await expect(cvText).toHaveValue('')
      await expect(letterText).toHaveValue('')
      await job.selectOption(berlin.card_key)
      await expect(cv).toHaveValue('Berlin Lebenslauf 4')
      await expect(letter).toHaveValue('Berlin Anschreiben 2')
      if (!(await cvText.isVisible())) await disclosure.press('Enter')
      await expect(cvText).toHaveValue('  Berliner Werkstudentin\nFassung 4')
      await expect(letterText).toHaveValue('Nur für den Standort Berlin.')
      await job.selectOption(dresden.card_key)
      await expect(cv).toHaveValue('')
      await expect(letter).toHaveValue('')
    }

    await submit.press('Enter')
    await expect(form).toHaveCount(0)
    expect(bodiesOf(state, 'POST /home/applications')).toEqual([{
      application_id: expect.stringMatching(UUID_PATTERN), card_key: dresden.card_key, applied_on: dateOf(0),
    }])
    expect(state.writes).toHaveLength(1)
    expect(state.unexpected).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`R044 reuses only an explicitly selected saved material version at ${viewport.width}×1000`, async ({ page, context, baseURL }) => {
    const berlin = cardOf(31, LONG_TITLE, LONG_COMPANY)
    const dresden = cardOf(32, LONG_TITLE, LONG_COMPANY)
    const cvSource = cardOf(33, 'Frühere Stelle im Verkehrsverbund', LONG_COMPANY)
    const letterSource = cardOf(34, 'Frühere Bewerbung für den Nahverkehr', LONG_COMPANY)
    const savedCV = {
      application_id: uuid(890), card_key: cvSource.card_key, status: 'applied',
      applied_on: dateOf(-6), created_at: iso(-6), updated_at: iso(-6),
      cv_version: 'Lebenslauf Mobilität 3', has_cv_text: true,
    }
    const savedLetter = {
      application_id: uuid(891), card_key: letterSource.card_key, status: 'applied',
      applied_on: dateOf(-4), created_at: iso(-4), updated_at: iso(-4),
      cover_letter_version: 'Anschreiben Regionalverkehr 5',
    }
    const body = '  Historischer Lebenslauf\nVerkehrswissenschaften'
    const state = makeState({ cards: [berlin, dresden, cvSource, letterSource], applications: [savedCV, savedLetter] })
    const readIDs = []
    const requested = deferred()
    const release = deferred()
    let recorded
    await installHome({ context, baseURL, state, routes: {
      'POST /home/applications': (route, request) => {
        recorded = request.postDataJSON()
        return respond(route, recordMaterials(state, recorded))
      },
      'GET /home/applications/:id/materials': async (route, request) => {
        const id = idOf(request)
        readIDs.push(id)
        if (id === savedCV.application_id) {
          if (viewport.width === 900) {
            requested.resolve()
            await release.promise
          }
          const value = materialCopy({ ...savedCV, cv_text: body })
          if (viewport.width === 1440 && readIDs.length === 1) value.application_id = savedLetter.application_id
          return route.fulfill({ json: value })
        }
        if (id === savedLetter.application_id) return route.fulfill({ json: materialCopy(savedLetter) })
        expect(id).toBe(recorded?.application_id)
        return route.fulfill({ json: materialCopy(recorded) })
      },
    } })

    const { search, form, cv, letter, submit } = await openAssessmentDraft(page, viewport, berlin)
    const job = form.getByRole('combobox', { name: 'Job', exact: true })
    const version = form.getByRole('combobox', { name: 'Saved material version (optional)', exact: true })
    const read = form.getByRole('button', { name: 'Read saved version', exact: true })
    const preview = form.getByRole('region', { name: 'Saved material to reuse', exact: true })
    await cv.fill('Mein lokaler Entwurf')
    await version.selectOption(`${savedCV.application_id}:cv_version`)
    await expect(version.locator('option:checked')).toContainText('Frühere Stelle im Verkehrsverbund')
    await read.press('Enter')

    if (viewport.width === 1440) {
      await expect(preview.getByRole('alert')).toHaveText('Could not verify this application’s material. Try again.')
      await expect(cv).toHaveValue('Mein lokaler Entwurf')
      await expect(preview.getByRole('button', { name: 'Replace draft CV', exact: true })).toHaveCount(0)
      await read.press('Enter')
      await expect(preview.getByText(savedCV.cv_version, { exact: false })).toBeVisible()
      await expect(cv).toHaveValue('Mein lokaler Entwurf')
      await expect.soft(preview.getByText(`Application ${savedCV.application_id}`, { exact: false })).toBeVisible()
      await expect.soft(preview.locator('pre')).toBeVisible()
      if (await preview.locator('pre').count()) expect(await preview.locator('pre').textContent()).toBe(body)
      await preview.getByRole('button', { name: 'Replace draft CV', exact: true }).press('Enter')
      await expect(cv).toHaveValue(savedCV.cv_version)
      await expect(cv).toBeFocused()
      await expect(letter).toHaveValue('')
      expect(readIDs).toEqual([savedCV.application_id, savedCV.application_id])
    } else {
      try {
        await requested.promise
        await job.selectOption(dresden.card_key)
        await expect(version).toHaveValue('')
        await expect(preview).toHaveCount(0)
      } finally { release.resolve() }
      await expect(cv).toHaveValue('')
      await version.selectOption(`${savedLetter.application_id}:cover_letter_version`)
      await read.press('Enter')
      await expect(preview.getByText('Only the version name will be copied.', { exact: true })).toBeVisible()
      await expect.soft(preview.getByText(`Application ${savedLetter.application_id}`, { exact: false })).toBeVisible()
      await expect(preview.locator('pre')).toHaveCount(0)
      await preview.getByRole('button', { name: 'Use saved cover letter version', exact: true }).press('Enter')
      await expect(letter).toHaveValue(savedLetter.cover_letter_version)
      await expect(letter).toBeFocused()
      await expect(cv).toHaveValue('')
      expect(readIDs).toEqual([savedCV.application_id, savedLetter.application_id])
    }

    expect(state.writes).toEqual([])
    await submit.press('Enter')
    await expect(form).toHaveCount(0)
    const [sent] = bodiesOf(state, 'POST /home/applications')
    if (viewport.width === 1440) {
      expect(sent).toEqual({
        application_id: expect.stringMatching(UUID_PATTERN), card_key: berlin.card_key, applied_on: dateOf(0),
        cv_version: savedCV.cv_version, cv_text: body,
      })
      await search.getByText('Applications (3)', { exact: true }).press('Enter')
      await search.getByRole('listitem').filter({ hasText: LONG_TITLE }).getByRole('button', { name: 'View material versions', exact: true }).press('Enter')
      await expect(region(page, 'Saved material versions').locator('pre')).toHaveText(body, { useInnerText: false })
      expect(readIDs.at(-1)).toBe(sent.application_id)
    } else {
      expect(sent).toEqual({
        application_id: expect.stringMatching(UUID_PATTERN), card_key: dresden.card_key, applied_on: dateOf(0),
        cover_letter_version: savedLetter.cover_letter_version,
      })
    }
    expect(state.writes).toHaveLength(1)
    expect(state.unexpected).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`R046-01/02 distinguishes visually identical saved material sources at ${viewport.width}×1000`, async ({ page, context, baseURL }) => {
    const titles = viewport.width === 1440
      ? ['Trainee Berlin', 'Trainee  Ber\u200Blin']
      : ['Trainee für Köln', 'Trainee fu\u0308r  Ko\u2060\u0308ln']
    const first = cardOf(41, titles[0], LONG_COMPANY)
    const second = cardOf(42, titles[1], LONG_COMPANY)
    const target = cardOf(43, LONG_TITLE, LONG_COMPANY)
    const bodies = ['  Erster Lebenslauf\nBetriebsplanung  ', 'Zweiter Lebenslauf\nNahverkehr 🙂\n']
    const sources = [first, second].map((card, index) => ({
      application_id: uuid(895 + index), card_key: card.card_key, status: 'applied',
      applied_on: dateOf(-6), created_at: iso(-6), updated_at: iso(-6),
      cv_version: index === 0 ? 'Lebenslauf 3' : 'Lebenslauf \u200D3', has_cv_text: true,
    }))
    const state = makeState({ cards: [first, second, target], applications: sources })
    const readIDs = []
    await installHome({ context, baseURL, state, routes: {
      'GET /home/applications/:id/materials': (route, request) => {
        const id = idOf(request)
        readIDs.push(id)
        const index = sources.findIndex(item => item.application_id === id)
        if (index < 0) throw Error(`Unexpected material source ${id}`)
        return route.fulfill({ json: materialCopy({ ...sources[index], cv_text: bodies[index] }) })
      },
    } })

    const { form, cv } = await openAssessmentDraft(page, viewport, target)
    const version = form.getByRole('combobox', { name: 'Saved material version (optional)', exact: true })
    const cvText = form.getByRole('textbox', { name: 'CV text (optional)', exact: true })
    await form.getByText('Add material text (optional)', { exact: true }).press('Enter')

    for (const [index, source] of sources.entries()) {
      const option = version.locator(`option[value="${source.application_id}:cv_version"]`)
      await expect(option).toHaveAccessibleName(new RegExp(`^Application ${source.application_id} ·`))
      expect(await option.textContent()).toContain(titles[index])
      expect(await option.textContent()).toContain(source.cv_version)
      await version.selectOption({ label: await option.evaluate(node => node.label) })
      await form.getByRole('button', { name: 'Read saved version', exact: true }).press('Enter')
      const preview = form.getByRole('region', { name: 'Saved material to reuse', exact: true })
      await expect(preview).toContainText(`Application ${source.application_id}`)
      expect(await preview.textContent()).toContain(titles[index])
      expect(await preview.locator('pre').textContent()).toBe(bodies[index])
      await expect(cv).toHaveValue(index === 0 ? '' : sources[0].cv_version)
      await expect(cvText).toHaveValue(index === 0 ? '' : bodies[0])
      await preview.getByRole('button', { name: index === 0 ? 'Use saved CV version' : 'Replace draft CV', exact: true }).press('Enter')
      await expect(cv).toHaveValue(source.cv_version)
      await expect(cvText).toHaveValue(bodies[index])
    }
    expect(readIDs).toEqual(sources.map(source => source.application_id))
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`R046-03 Home retains the exact unsent material after another job saves at ${viewport.width}×1000`, async ({ page, context, baseURL }) => {
    const [ankara, berlin, dresden] = ['Ankara', 'Berlin', 'Dresden'].map((place, index) => {
      const card = cardOf(47 + index, LONG_TITLE, LONG_COMPANY)
      card.posting.work_conditions = { ...card.posting.work_conditions, primary_address: { value: place, origin: 'source' } }
      return card
    })
    const state = makeState({ cards: [ankara, berlin, dresden] })
    const create = 'POST /home/applications'
    const read = 'GET /home/applications/:id/materials'
    const readIDs = []
    await installHome({ context, baseURL, state, routes: {
      [create]: (route, request) => respond(route, recordMaterials(state, request.postDataJSON())),
      [read]: (route, request) => {
        readIDs.push(idOf(request))
        const [saved] = bodiesOf(state, create).filter(body => body.application_id === readIDs.at(-1))
        expect(saved?.card_key).toBe(berlin.card_key)
        return route.fulfill({ json: materialCopy(saved) })
      },
    } })
    const { search, form, cv, letter, submit } = await openAssessmentDraft(page, viewport, ankara)
    const job = form.getByRole('combobox', { name: 'Job', exact: true })
    const disclosure = form.getByText('Add material text (optional)', { exact: true })
    const editor = [cv, letter, form.getByRole('textbox', { name: 'CV text (optional)', exact: true }),
      form.getByRole('textbox', { name: 'Cover letter text (optional)', exact: true })]
    const values = [
      ['Ankara CV', 'Ankara Anschreiben', '  Erstes Dokument\nAnkara\n', 'Deutschland und Ankara 🌍'],
      ['Berlin CV', 'Berlin Anschreiben', 'Berliner Lebenslauf\nFassung 2', '  Für Berlin\n'],
    ]
    async function openText() {
      if (!(await editor[2].isVisible())) await disclosure.press('Enter')
    }
    async function fill(fields) {
      await openText()
      for (const [index, field] of editor.entries()) await field.fill(fields[index])
    }
    async function expectFields(fields = ['', '', '', '']) {
      await openText()
      for (const [index, field] of editor.entries()) await expect(field).toHaveValue(fields[index])
    }
    async function reopen() {
      await search.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
    }

    await fill(values[0])
    await disclosure.press('Enter')
    await job.selectOption(berlin.card_key)
    await expectFields()
    await fill(values[1])
    await job.selectOption(dresden.card_key)
    await expectFields()
    await job.selectOption(ankara.card_key)
    await expectFields(values[0])
    await job.selectOption(berlin.card_key)
    await expectFields(values[1])
    expect(state.writes).toEqual([])
    await submit.press('Enter')
    await expect(form).toHaveCount(0)
    const [saved] = bodiesOf(state, create)
    expect(saved).toEqual({
      application_id: expect.stringMatching(UUID_PATTERN), card_key: berlin.card_key, applied_on: dateOf(0),
      cv_version: values[1][0], cover_letter_version: values[1][1], cv_text: values[1][2], cover_letter_text: values[1][3],
    })
    await search.getByText('Applications (1)', { exact: true }).press('Enter')
    await search.getByRole('button', { name: 'View material versions', exact: true }).press('Enter')
    const recorded = region(page, 'Saved material versions')
    await expect(recorded.locator('pre')).toHaveCount(2)
    expect(await recorded.locator('pre').allTextContents()).toEqual(values[1].slice(2))
    await recorded.getByRole('button', { name: 'Close material versions', exact: true }).press('Enter')
    expect(readIDs).toEqual([saved.application_id])

    await reopen()
    await job.selectOption(ankara.card_key)
    await expectFields(values[0])
    await job.selectOption(berlin.card_key)
    await expectFields()
    await job.selectOption(dresden.card_key)
    await expectFields()
    await job.selectOption(ankara.card_key)

    // Let the close frame run after the reader moves focus, before their Enter.
    await page.clock.install({ time: homeNow })
    await page.clock.pauseAt(new Date(homeNow.getTime() + 1_000))
    await form.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
    const opener = search.getByRole('button', { name: 'Record application', exact: true })
    await opener.focus()
    await page.clock.runFor(32)
    await expect(opener).toBeFocused()
    await page.keyboard.press('Enter')
    await job.selectOption(ankara.card_key)
    await expectFields()

    await form.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
    await page.clock.runFor(32)
    await expect(search.getByRole('heading', { name: 'Your search', exact: true })).toBeFocused()
    expect(state.writes).toHaveLength(1)
    expect(state.unexpected).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  for (const exit of ['empty chooser', 'failed jobs read', 'empty jobs read', 'other job']) {
    test(`R047-01 cancelling the ${exit} after recording another job retains the exact draft at ${viewport.width}×1000`,
      async ({ page, context, baseURL }) => {
        const [ankara, berlin, dresden] = ['Ankara', 'Berlin', 'Dresden'].map((place, index) => {
          const card = cardOf(57 + index, LONG_TITLE, LONG_COMPANY)
          card.posting.work_conditions = { ...card.posting.work_conditions, primary_address: { value: place, origin: 'source' } }
          return card
        })
        const state = makeState({ cards: [ankara, berlin, dresden] })
        const create = 'POST /home/applications'
        let jobsResponse = 'available'
        await installHome({ context, baseURL, state, routes: {
          'GET /posting/card': (route, _request, ok) => {
            if (jobsResponse === 'failed jobs read') return route.fulfill({ status: 503, json: { detail: 'DEMO job list unavailable' } })
            if (jobsResponse === 'empty jobs read') return route.fulfill({ json: [] })
            return ok()
          },
          [create]: (route, request) => respond(route, recordMaterials(state, request.postDataJSON())),
        } })
        const { search, form, cv, letter, submit } = await openAssessmentDraft(page, viewport, ankara)
        const open = () => search.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
        const job = form.getByRole('combobox', { name: 'Job', exact: true })
        const fields = [cv, letter, form.getByRole('textbox', { name: 'CV text (optional)', exact: true }),
          form.getByRole('textbox', { name: 'Cover letter text (optional)', exact: true })]
        const drafts = [
          ['Ankara CV', 'Ankara Anschreiben', '  Ankara Lebenslauf\nFassung 1\n', 'Ankara 🌍\n'],
          ['Berlin CV', 'Berlin Anschreiben', 'Berlin Lebenslauf\nFassung 2', '  Für Berlin\n'],
          ['Dresden CV', 'Dresden Anschreiben', 'Dresdner Lebenslauf', 'Dresdner Anschreiben'],
        ]
        async function showTextFields() {
          if (!(await fields[2].isVisible())) await form.getByText('Add material text (optional)', { exact: true }).press('Enter')
        }
        async function fillMaterials(values) {
          await showTextFields()
          for (const [index, field] of fields.entries()) await field.fill(values[index])
        }
        async function expectMaterials(values) {
          await showTextFields()
          for (const [index, field] of fields.entries()) await expect(field).toHaveValue(values[index])
        }

        await fillMaterials(drafts[0])
        await job.selectOption(berlin.card_key)
        await fillMaterials(drafts[1])
        await submit.press('Enter')
        await expect(form).toHaveCount(0)
        const saved = {
          application_id: expect.stringMatching(UUID_PATTERN), card_key: berlin.card_key, applied_on: dateOf(0),
          cv_version: drafts[1][0], cover_letter_version: drafts[1][1], cv_text: drafts[1][2], cover_letter_text: drafts[1][3],
        }
        expect(bodiesOf(state, create)).toEqual([saved])

        jobsResponse = exit
        await open()
        if (exit === 'failed jobs read') {
          await expect(search.getByRole('alert')).toHaveText('Saved jobs could not be loaded. Please retry.')
        } else if (exit === 'empty jobs read') {
          await expect(search.getByText(/Save a job in Import posting first/)).toBeVisible()
        } else {
          await expect(job).toHaveValue('')
          if (exit === 'other job') {
            await job.selectOption(dresden.card_key)
            await fillMaterials(drafts[2])
          }
        }
        await search.getByRole('button', { name: exit === 'empty jobs read' ? 'Close' : 'Cancel', exact: true }).press('Enter')
        await expect(heading(page, 'Your search')).toBeFocused()

        jobsResponse = 'available'
        await open()
        await job.selectOption(ankara.card_key)
        await expectMaterials(drafts[0])
        await job.selectOption(berlin.card_key)
        await expectMaterials(['', '', '', ''])
        await job.selectOption(dresden.card_key)
        await expectMaterials(['', '', '', ''])
        await job.selectOption(ankara.card_key)
        await form.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
        await expect(heading(page, 'Your search')).toBeFocused()
        await open()
        await job.selectOption(ankara.card_key)
        await expectMaterials(['', '', '', ''])
        expect(bodiesOf(state, create)).toEqual([saved])
        expect(state.writes).toHaveLength(1)
        expect(state.unexpected).toEqual([])
      })
  }
}

for (const viewport of VIEWPORTS) {
  test(`R046 frozen application retry unlocks a confirmed missing Card at ${viewport.width}×1000`, async ({ page, context, baseURL }) => {
    const other = cardOf(51, 'Werkstudentin für Verkehrsplanung (DEMO)', LONG_COMPANY)
    const gone = cardOf(52, 'Koordination der regionalen Buslinien (DEMO)', LONG_COMPANY)
    const state = makeState({ cards: [other, gone] })
    const create = 'POST /home/applications'
    const cardRead = `GET /posting/card/${gone.card_key}`
    await installHome({ context, baseURL, state, routes: {
      [create]: (route, _request, ok) => count(state, create) === 1 ? route.abort('failed') : ok(),
      'GET /search': route => route.fulfill({ json: {
        results: [{ type: 'job', source: 'Card library', title: gone.posting.identity.position_title.value,
          snippet: 'Regionale Buslinien (DEMO)', target: { kind: 'card', id: gone.card_key }, card_missing: false }],
        has_more: false,
      } }),
      [cardRead]: route => route.fulfill({ status: 404, json: { detail: 'Posting card not found' } }),
    } })

    const { form, date, cv, letter, submit } = await openAssessmentDraft(page, viewport, other)
    const job = form.getByRole('combobox', { name: 'Job', exact: true })
    const disclosure = form.getByText('Add material text (optional)', { exact: true })
    const cvText = form.getByRole('textbox', { name: 'CV text (optional)', exact: true })
    const letterText = form.getByRole('textbox', { name: 'Cover letter text (optional)', exact: true })
    const cancel = form.getByRole('button', { name: 'Cancel', exact: true })
    const check = form.getByRole('button', { name: 'Refresh to check', exact: true })
    const retry = form.getByRole('button', { name: 'Retry same request', exact: true })
    const otherDraft = ['Verkehrsplanung Lebenslauf', 'Verkehrsplanung Anschreiben', 'Berliner Entwurf\n', '  Anschreiben für Berlin']
    const deletedDraft = ['Buslinien Lebenslauf', 'Buslinien Anschreiben', '  Lebenslauf für Ankara\n', 'Anschreiben Ankara 🙂\n']
    async function fillMaterialDraft([cvName, letterName, cvBody, letterBody]) {
      await cv.fill(cvName)
      await letter.fill(letterName)
      await disclosure.press('Enter')
      await cvText.fill(cvBody)
      await letterText.fill(letterBody)
    }

    await fillMaterialDraft(otherDraft)
    await job.selectOption(gone.card_key)
    await fillMaterialDraft(deletedDraft)
    await date.fill(dateOf(-2))
    await submit.press('Enter')
    await expect(form.getByText(/Save outcome unknown/)).toBeVisible()
    await expect(retry).toBeDisabled()
    await expect(cancel).toBeDisabled()
    expect(state.applications).toEqual([])
    const [original] = bodiesOf(state, create)
    expect(original).toEqual({
      application_id: expect.stringMatching(UUID_PATTERN), card_key: gone.card_key, applied_on: dateOf(-2),
      cv_version: deletedDraft[0], cover_letter_version: deletedDraft[1], cv_text: deletedDraft[2], cover_letter_text: deletedDraft[3],
    })
    state.cards = state.cards.filter(card => card.card_key !== gone.card_key)

    const input = page.getByRole('combobox', { name: 'Search jobs and activity', exact: true })
    const results = page.getByRole('listbox', { name: 'Search results', exact: true })
    await input.fill('buslinien')
    await expect(results.getByRole('option')).toHaveCount(1)
    await input.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Search record', exact: true })
    await expect(dialog.getByRole('alert')).toContainText('This record is no longer available')
    expect(count(state, cardRead)).toBeGreaterThan(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(form.getByText('This saved job is no longer available. Your draft is still here.', { exact: true })).toBeVisible()
    await expect(job).toBeDisabled()
    await expect(retry).toBeDisabled()

    await check.press('Enter')
    await expect(form.getByText(/This view does not confirm the change/)).toBeVisible()
    expect(bodiesOf(state, create)).toEqual([original])
    await expect(retry).toBeEnabled()
    await expect(cancel).toBeDisabled()
    await retry.press('Enter')
    await expect(form.getByText(/This record or job is no longer available/)).toBeVisible()
    await expect(check).toHaveCount(0)
    await expect(cancel).toBeEnabled()
    await expect(job).toBeEnabled()
    await expect(submit).toBeDisabled()
    await form.dispatchEvent('submit')

    await job.selectOption(other.card_key)
    await disclosure.press('Enter')
    for (const [index, field] of [cv, letter, cvText, letterText].entries()) await expect(field).toHaveValue(otherDraft[index])
    await expect(submit).toBeEnabled()
    expect(bodiesOf(state, create)).toEqual([original, original])
    expect(state.applications).toEqual([])
    expect(state.unexpected).toEqual([])
  })
}

test('R044 returns focus when Escape cancels a pending saved material read', async ({ page, context, baseURL }) => {
  const sourceCard = cardOf(44, SMALL_TITLE, LONG_COMPANY)
  const target = cardOf(45, LONG_TITLE, LONG_COMPANY)
  const source = {
    application_id: uuid(897), card_key: sourceCard.card_key, status: 'applied',
    applied_on: dateOf(-6), created_at: iso(-6), updated_at: iso(-6),
    cv_version: 'Frühere Fassung', has_cv_text: true,
  }
  const state = makeState({ cards: [sourceCard, target], applications: [source] })
  const requested = deferred()
  const release = deferred()
  const materials = 'GET /home/applications/:id/materials'
  await installHome({ context, baseURL, state, routes: {
    [materials]: async (route, request) => {
      expect(idOf(request)).toBe(source.application_id)
      if (count(state, materials) === 1) {
        requested.resolve()
        await release.promise
      }
      return route.fulfill({ json: materialCopy({ ...source, cv_text: 'Gespeicherter Lebenslauf' }) })
    },
  } })

  const { form, cv } = await openAssessmentDraft(page, VIEWPORTS[0], target)
  const read = form.getByRole('button', { name: 'Read saved version', exact: true })
  const preview = form.getByRole('region', { name: 'Saved material to reuse', exact: true })
  await cv.fill('Unveränderter eigener Entwurf')
  await form.getByRole('combobox', { name: 'Saved material version (optional)', exact: true })
    .selectOption(`${source.application_id}:cv_version`)
  try {
    await read.press('Enter')
    await requested.promise
    await expect(preview.getByRole('heading')).toBeFocused()
    await expect(read).toBeDisabled()
    await read.dispatchEvent('click')
    const canceled = page.waitForEvent('requestfailed', request => (
      new URL(request.url()).pathname === `/home/applications/${source.application_id}/materials`
    ))
    await page.keyboard.press('Escape')
    await canceled
    await expect(preview).toHaveCount(0)
    await expect(read).toBeFocused()
    expect(count(state, materials)).toBe(1)
    await expect(cv).toHaveValue('Unveränderter eigener Entwurf')
  } finally { release.resolve() }
  await read.press('Enter')
  await expect(preview.getByRole('button', { name: 'Replace draft CV', exact: true })).toBeVisible()
  expect(count(state, materials)).toBe(2)
  expect(state.writes).toEqual([])
  expect(state.unexpected).toEqual([])
})

function workplaceCard(card, revision, address, externalId) {
  return {
    ...card, revision, posting: { ...card.posting,
      work_conditions: { ...card.posting.work_conditions, primary_address: { value: address, origin: revision ? 'user_defined' : 'source' } },
      identity: { ...card.posting.identity, external_job_id: { value: externalId, origin: 'source' } },
    },
  }
}

for (const viewport of VIEWPORTS) {
  const dimensions = `${viewport.width}×${viewport.height}`
  const oldAddress = 'Altmarkt 12, 28195 Bremen'
  const correctedAddress = 'Invalidenstraße 44, 10115 Berlin'
  const newestAddress = 'Alexanderplatz 2, 10178 Berlin'
  const peerAddress = 'Markt 1, 01067 Dresden'
  const old = workplaceCard(cardOf(1, SMALL_TITLE, LONG_COMPANY), 0, oldAddress, 'DEMO-BE-42')
  const corrected = workplaceCard(old, 1, correctedAddress, 'DEMO-BE-42')
  const newest = workplaceCard(old, 2, newestAddress, 'DEMO-BE-42')
  const peer = workplaceCard(cardOf(2, SMALL_TITLE, LONG_COMPANY), 0, peerAddress, 'DEMO-DD-73')
  const byKey = (picker, card) => picker.locator(`option[value="${card.card_key}"]`)
  const listPath = 'GET /posting/card'
  const detailPath = `${listPath}/${old.card_key}`

  test(`R045 current workplace survives Card correction, cancel and add at ${dimensions}`, async ({ page, context, baseURL }, testInfo) => {
    const file = 'a'.repeat(64)
    const receipt = {
      'Tracer-Card-Edit-Workspace-File': file,
      'Access-Control-Expose-Headers': 'Tracer-Card-Edit-Workspace-File',
    }
    const patch = `PATCH /posting/card/${old.card_key}/workspace-edit`
    const state = makeState({ cards: [old, peer] })
    const verifyHome = (route, request, data) => {
      expect(request.headers()['tracer-expected-card-edit-workspace-file']).toBe(file)
      return route.fulfill({ json: data, headers: receipt })
    }
    await page.setViewportSize(viewport)
    if (viewport.width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    await installHome({ context, baseURL, state, routes: {
      [listPath]: (route, request) => route.fulfill({
        json: [old, peer],
        headers: (request.headers()['tracer-confirm-card-edit-workspace'] === 'true' ||
          request.headers()['tracer-expected-card-edit-workspace-file'] === file) ? receipt : undefined,
      }),
      [detailPath]: route => route.fulfill({ json: state.cards[0], headers: receipt }),
      'GET /home/overview': (route, request) => verifyHome(route, request, state.overview(new URL(request.url()).searchParams)),
      'GET /home/activity': (route, request) => verifyHome(route, request, state.activityData()),
      [patch]: async (route, request) => {
        expect(request.headers()['tracer-expected-card-edit-workspace-file']).toBe(file)
        expect(request.postDataJSON()).toMatchObject({ expected_revision: 0, changed_fields: ['primary_address'], primary_address: correctedAddress })
        state.cards[0] = corrected
        await route.fulfill({ json: corrected, headers: receipt })
      },
    } })
    await page.goto('/')
    await mainNavigation(page).getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${SMALL_TITLE} at ${LONG_COMPANY} · ${oldAddress}`, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    await dialog.getByRole('textbox', { name: 'Primary address', exact: true }).fill(correctedAddress)
    await dialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
    const search = region(page, 'Your search')
    const form = search.getByRole('form', { name: 'Record application', exact: true })
    const selected = form.getByText(/Selected job:/)
    await expect(selected).toContainText(correctedAddress)
    await form.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)
    await expect(heading(page, 'Your search')).toBeFocused()
    await search.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
    const picker = form.getByRole('combobox', { name: 'Job', exact: true })
    await picker.selectOption(old.card_key)
    await expect(selected).toContainText(`${correctedAddress} · Job ID: DEMO-BE-42`)
    await expect(byKey(picker, old)).toContainText(correctedAddress)
    await expect(byKey(picker, peer)).toContainText(peerAddress)
    await form.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('corrected-application-workplace.png'), animations: 'disabled' })

    await mainNavigation(page).getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${SMALL_TITLE} at ${LONG_COMPANY} · ${correctedAddress}`, exact: true }).press('Enter')
    await dialog.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
    const date = form.getByLabel('Application date')
    await date.fill(dateOf(-2))
    state.cards[0] = newest
    await page.getByRole('button', { name: 'Refresh UI', exact: true }).press('Enter')
    await expect(selected).toContainText(newestAddress)
    await expect(date).toHaveValue(dateOf(-2))
    state.cards[0] = old
    await page.getByRole('button', { name: 'Refresh UI', exact: true }).press('Enter')
    await expect(page.getByRole('button', { name: 'Refresh UI', exact: true })).toBeEnabled()
    await expect(selected).toContainText(newestAddress)
    expect(state.writes.map(write => write.key)).toEqual([patch])
    expect(state.unexpected).toEqual([])
  })

  test(`R052 Home preserves a verified Library Card when saving at ${dimensions}`, async ({ page, context, baseURL }) => {
    const file = 'e'.repeat(64)
    const header = 'Tracer-Card-Edit-Workspace-File'
    const receipt = { [header]: file, 'Access-Control-Expose-Headers': header }
    const state = makeState({ cards: [corrected] })
    const application = viewport.width === 1440
    const create = application ? 'POST /home/applications/workspace-create' : 'POST /home/events/workspace-create'
    let useCopy = false
    const assertFile = request => expect(request.headers()['tracer-expected-card-edit-workspace-file']).toBe(file)
    const scopedResponse = (route, request, data) => {
      assertFile(request)
      return route.fulfill({ headers: receipt, json: data })
    }
    await installHome({ context, baseURL, state, routes: {
      [listPath]: route => route.fulfill({ headers: receipt, json: state.cards }),
      [detailPath]: (route, request) => scopedResponse(route, request, corrected),
      'GET /home/overview': (route, request) => scopedResponse(route, request, state.overview(new URL(request.url()).searchParams)),
      'GET /home/activity': (route, request) => scopedResponse(route, request, state.activityData()),
      [create]: (route, request) => {
        assertFile(request)
        const body = request.postDataJSON()
        expect(body.card_key).toBe(corrected.card_key)
        if (useCopy) return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
        const result = application ? state.createApplication(body) : state.createEvent(body)
        return route.fulfill({ ...result, headers: receipt })
      },
    } })
    await page.setViewportSize(viewport)
    await page.goto('/')
    await mainNavigation(page).getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${SMALL_TITLE} at ${LONG_COMPANY}`, exact: true }).press('Enter')
    const formName = application ? 'Record application' : 'Add event'
    await page.getByRole('dialog').getByRole('button', {
      name: application ? 'Record application' : 'Plan follow-up', exact: true,
    }).press('Enter')
    const form = page.getByRole('form', { name: formName, exact: true })
    const field = form.getByLabel(application ? 'CV version used (optional)' : 'Event title', { exact: true })
    const draft = 'Fachlicher Entwurf (DEMO)'
    await field.fill(draft)
    if (application) await form.getByLabel('Application date', { exact: true }).fill(dateOf(0))
    else await form.getByLabel('Starts (local time)', { exact: true }).fill(localInput(1, 10))
    const submit = form.getByRole('button', { name: formName, exact: true })
    useCopy = true
    await submit.press('Enter')
    await expect(form.getByRole('alert')).toContainText('Reopen the original workspace')
    await expect(field).toHaveValue(draft)
    expect(state.activities).toHaveLength(0)
    useCopy = false
    await submit.press('Enter')
    await expect(form).toHaveCount(0)
    expect(state.activities).toHaveLength(1)
    expect(state.writes.map(write => write.key)).toEqual([create, create])
    expect(state.unexpected).toEqual([])
  })

  test(`R052 verified application activity and its Home return reject a same-key copy at ${dimensions}`, async ({ page, context, baseURL }) => {
    const file = '8'.repeat(64)
    const copyFile = '9'.repeat(64)
    const header = 'Tracer-Card-Edit-Workspace-File'
    const expectedFile = (request) => request.headers()['tracer-expected-card-edit-workspace-file']
    const receipt = (resource) => ({ [header]: resource, 'Access-Control-Expose-Headers': header })
    const copyVersion = 'Material belonging only to the copied workspace (DEMO)'
    const savedVersion = 'Berlin rail application draft (DEMO)'
    const peerApplication = { application_id: uuid(895), card_key: peer.card_key, status: 'applied',
      applied_on: dateOf(-5), created_at: iso(-5), updated_at: iso(-5), cv_version: 'Another CV (DEMO)' }
    const peerActivity = activity(55, 'application_recorded', iso(-5), `application_recorded:${peerApplication.application_id}`, peer.card_key)
    const state = makeState({ cards: [corrected, { ...peer, posting_alias: 'Another archived role (DEMO)' }],
      applications: [peerApplication], activities: [peerActivity] })
    const activityScopes = []
    const overviewScopes = []
    const annualScopes = []
    let useCopy = false
    const respondInWorkspace = (route, request, data) => {
      if (useCopy && viewport.width === 1440 && expectedFile(request) === file) {
        return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
      }
      return route.fulfill({ headers: receipt(useCopy ? copyFile : file), json: data })
    }
    await installHome({ context, baseURL, state, routes: {
      [listPath]: route => route.fulfill({ headers: receipt(file), json: state.cards }),
      [detailPath]: (route, request) => respondInWorkspace(route, request, corrected),
      'POST /home/applications/workspace-create': (route, request) => {
        const result = state.createApplication(request.postDataJSON())
        return route.fulfill({ ...result, headers: receipt(file) })
      },
      'GET /home/overview': (route, request) => {
        overviewScopes.push(expectedFile(request))
        const data = state.overview(new URL(request.url()).searchParams)
        if (useCopy) data.applications = data.applications.map(({ record, ...view }) => ({ ...view,
          record: { ...record, cv_version: copyVersion, status: 'rejected' },
        }))
        return respondInWorkspace(route, request, data)
      },
      'GET /home/activity': (route, request) => {
        const query = new URL(request.url()).searchParams
        if (!query.has('include_linked_jobs')) {
          annualScopes.push(expectedFile(request))
          return respondInWorkspace(route, request, state.activityData())
        }
        activityScopes.push(expectedFile(request))
        const events = state.activities.map(entry => {
          const application = state.applications.find(record => record.card_key === entry.card_key)
          return { ...entry, subject_key: `application_recorded:${application.application_id}` }
        })
        const statuses = events.map(entry => {
          const application = state.applications.find(record => record.card_key === entry.card_key)
          return { event_id: entry.event_id, application_id: application.application_id, applied_on: application.applied_on,
            status: useCopy ? 'rejected' : application.status, cv_version: useCopy ? copyVersion : application.cv_version }
        })
        return respondInWorkspace(route, request, { events, recording_started_at: iso(-5), application_statuses: statuses })
      },
    } })
    await page.setViewportSize(viewport)
    await page.goto('/')
    await mainNavigation(page).getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${SMALL_TITLE} at ${LONG_COMPANY}`, exact: true }).press('Enter')
    await page.getByRole('dialog').getByRole('button', { name: 'Record application', exact: true }).press('Enter')
    const form = page.getByRole('form', { name: 'Record application', exact: true })
    await form.getByLabel('CV version used (optional)', { exact: true }).fill(savedVersion)
    await form.getByLabel('Application date', { exact: true }).fill(dateOf(-2))
    await form.getByRole('button', { name: 'Record application', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)
    const main = page.getByRole('main')
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    const version = history.getByRole('textbox', { name: 'Filter by CV or cover letter version', exact: true })
    const date = history.getByRole('combobox', { name: 'Application date range', exact: true })
    const status = history.getByRole('combobox', { name: 'Application status', exact: true })
    const open = history.getByRole('listitem').filter({ hasText: `CV version: ${savedVersion}` })
      .getByRole('button', { name: 'View application activity', exact: true })
    const summary = history.getByText('Applications (2)', { exact: true })
    if (await history.getAttribute('open') === null) await summary.press('Enter')
    await version.fill('Berlin rail')
    await date.selectOption('30')
    await status.selectOption('applied')
    await expect(history.getByRole('status')).toHaveText('1 matching application')

    useCopy = true
    await open.press('Enter')
    const retryActivity = main.getByRole('button', { name: 'Retry activity', exact: true })
    await expect(retryActivity).toBeVisible()
    await expect(main.getByRole('alert')).toContainText(/original workspace/i)
    expect(activityScopes).toEqual([file])
    await expect(main.getByText(`CV version: ${copyVersion}`, { exact: true })).toHaveCount(0)
    useCopy = false
    await retryActivity.press('Enter')
    await expect(main.getByRole('checkbox', { name: 'Application activity only', exact: true })).toBeChecked()
    await expect(main.getByText(`Activity for ${SMALL_TITLE}`, { exact: true })).toBeVisible()
    const activityRows = main.getByRole('listitem')
    await expect(activityRows).toHaveCount(1)
    await expect(activityRows).toContainText(`CV version: ${savedVersion}`)
    await expect(activityRows.getByRole('button', { name: 'Open application', exact: true })).toBeVisible()
    expect(activityScopes).toEqual([file, file])

    const beforeBackOverview = overviewScopes.length
    const beforeBackAnnual = annualScopes.length
    useCopy = true
    await main.getByRole('button', { name: 'Back to applications', exact: true }).press('Enter')
    const retryHome = main.getByRole('button', { name: 'Retry Home', exact: true })
    await expect(retryHome).toBeFocused()
    await expect(history).toHaveCount(0)
    await expect(main.getByText(`CV version: ${copyVersion}`, { exact: true })).toHaveCount(0)
    useCopy = false
    await page.keyboard.press('Enter')
    await expect(history).toHaveAttribute('open', '')
    await expect(version).toHaveValue('Berlin rail')
    await expect(date).toHaveValue('30')
    await expect(status).toHaveValue('applied')
    await expect(open).toBeFocused()
    await expect(open).toBeInViewport()
    expect(new Set(overviewScopes.slice(beforeBackOverview))).toEqual(new Set([file]))
    await expect.poll(() => new Set(annualScopes.slice(beforeBackAnnual))).toEqual(new Set([file]))
    if (viewport.width === 900) {
      await open.press('Enter')
      const direct = activityRows.getByRole('button', { name: 'Open application', exact: true })
      await expect(direct).toBeVisible()
      const beforeDirectOverview = overviewScopes.length
      useCopy = true
      await direct.press('Enter')
      await expect(retryHome).toBeFocused()
      await expect(history).toHaveCount(0)
      useCopy = false
      await page.keyboard.press('Enter')
      await expect(open).toBeFocused()
      await expect(version).toHaveValue('')
      await expect(date).toHaveValue('all')
      await expect(status).toHaveValue('all')
      expect(new Set(overviewScopes.slice(beforeDirectOverview))).toEqual(new Set([file]))
      expect(activityScopes).toEqual([file, file, file])
    }
    expect(state.writes.map(write => write.key)).toEqual(['POST /home/applications/workspace-create'])
    expect(state.unexpected).toEqual([])
  })

  test(`R045 current workplace survives a held list during an open follow-up at ${dimensions}`, async ({ page, context, baseURL }, testInfo) => {
    const application = { application_id: uuid(890), card_key: old.card_key, status: 'applied', applied_on: dateOf(-2), created_at: iso(-2), updated_at: iso(-2) }
    const state = makeState({ cards: [old, peer], applications: [application] })
    const requested = deferred()
    const release = deferred()
    let detail = corrected
    await installHome({ context, baseURL, state, routes: {
      [listPath]: async route => {
        requested.resolve()
        await release.promise
        await route.fulfill({ json: [old, peer] })
      },
      [detailPath]: route => route.fulfill(detail ? { json: detail } : { status: 404, json: { detail: 'Posting card not found' } }),
    } })
    if (viewport.width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    await openHome(page, viewport)
    const history = region(page, 'Your search').locator('details.home-page__application-history')
    await history.getByText('Applications (1)', { exact: true }).press('Enter')
    const view = history.getByRole('button', { name: `View linked job: ${SMALL_TITLE}`, exact: true })
    await view.press('Enter')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Plan follow-up', exact: true }).press('Enter')
    const upcoming = region(page, 'Upcoming')
    const form = upcoming.getByRole('form', { name: 'Add event', exact: true })
    const selected = form.getByText(/Selected job:/)
    await form.getByLabel('Event title').fill(LONG_EVENT)
    await form.getByLabel('Starts (local time)').fill(localInput(2, 11, 30))
    await form.getByRole('button', { name: 'Change linked job', exact: true }).press('Enter')
    try {
      await requested.promise
      detail = newest
      await view.press('Enter')
      await expect(dialog.getByText(newestAddress, { exact: true }).first()).toBeVisible()
      await dialog.getByRole('button', { name: 'Close', exact: true }).press('Enter')
      await expect(dialog).toHaveCount(0)
    } finally { release.resolve() }
    const picker = form.getByRole('combobox', { name: 'Saved job', exact: true })
    await expect(picker).toHaveValue(old.card_key)
    await expect(selected).toContainText(`${newestAddress} · Job ID: DEMO-BE-42`)
    await expect(byKey(picker, old)).toContainText(newestAddress)
    await expect(byKey(picker, peer)).toContainText(peerAddress)
    await expect(form.getByLabel('Event title')).toHaveValue(LONG_EVENT)
    await form.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)
    await expect(heading(page, 'Upcoming')).toBeFocused()
    await upcoming.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
    await form.getByRole('button', { name: 'Link saved job', exact: true }).press('Enter')
    await expect(byKey(picker, old)).toContainText(newestAddress)
    await picker.selectOption(old.card_key)
    await expect(selected).toContainText(newestAddress)
    await form.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('corrected-event-workplace.png'), animations: 'disabled' })
    detail = null
    await view.press('Enter')
    await expect(form.getByRole('alert')).toHaveText('This linked job is no longer available. Remove or change the link before saving.')
    await expect(byKey(picker, old)).toHaveJSProperty('disabled', true)
    await expect(form.getByRole('button', { name: 'Add event', exact: true })).toBeDisabled()
    await expect(byKey(picker, old)).not.toContainText(newestAddress)
    const recent = page.getByRole('list', { name: 'Recent saved jobs', exact: true })
    await expect(recent.getByRole('listitem')).toHaveCount(1)
    await expect(recent.getByRole('listitem')).toContainText('No application')
    await form.getByRole('button', { name: 'Remove link', exact: true }).press('Enter')
    await form.getByRole('button', { name: 'Hide saved jobs', exact: true }).press('Enter')
    await form.getByRole('button', { name: 'Link saved job', exact: true }).press('Enter')
    await expect(byKey(picker, old)).toHaveCount(0)
    await expect(byKey(picker, peer)).toContainText(SMALL_TITLE)
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`Home adjusts an existing interview after confirming its Card deletion at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }) => {
    const lostResponse = viewport.width === 900
    const card = cardOf(1, SMALL_TITLE, LONG_COMPANY)
    const applicationId = uuid(950)
    const saved = event(56, LONG_EVENT, 'interview', iso(2, 11), { card_key: card.card_key, application_id: applicationId })
    const state = makeState({
      cards: [card], events: [saved],
      applications: [{ application_id: applicationId, card_key: card.card_key, status: 'interviewing',
        applied_on: dateOf(-2), created_at: iso(-2), updated_at: iso(-2) }],
    })
    const detail = `GET /posting/card/${card.card_key}`
    const patch = 'PATCH /home/events/:id'
    await installHome({ context, baseURL, state, routes: {
      [detail]: route => {
        state.cards = []
        return route.fulfill({ status: 404, json: { detail: 'Posting card not found' } })
      },
      [patch]: (route, request, ok) => lostResponse && count(state, patch) === 1 ? route.abort() : ok(),
    } })
    if (lostResponse) await page.emulateMedia({ reducedMotion: 'reduce' })
    await openHome(page, viewport)
    const upcoming = region(page, 'Upcoming')
    await upcoming.getByRole('button', { name: `View linked job: ${LONG_EVENT}`, exact: true }).press('Enter')
    await expect(upcoming.getByRole('alert')).toHaveText('This linked job is no longer available.')
    await upcoming.getByRole('button', { name: 'Adjust', exact: true }).press('Enter')
    const form = upcoming.getByRole('form', { name: 'Adjust event', exact: true })
    await expect(form.getByText('Interview · Original application', { exact: true })).toBeVisible()
    const title = 'Verschobenes und abgesagtes Gespräch (DEMO)'
    await form.getByLabel('Event title').fill(title)
    await form.getByLabel('Starts (local time)').fill(localInput(3, 12, 30))
    await form.getByLabel('Cancel this event').check()
    const save = form.getByRole('button', { name: 'Save event', exact: true })
    await expect(save).toBeEnabled()
    await save.press('Enter')
    if (lostResponse) {
      await form.getByRole('button', { name: 'Read saved event', exact: true }).press('Enter')
      const retry = form.getByRole('button', { name: 'Retry same request', exact: true })
      await expect(retry).toBeEnabled()
      await retry.press('Enter')
      expect(count(state, 'GET /home/events/:id')).toBe(1)
      expect(count(state, 'GET /home/events/:id/adjustments/:adjustment_id')).toBe(1)
    }
    await expect(form).toHaveCount(0)
    await expect(upcoming.getByRole('button', { name: 'Adjust', exact: true })).toHaveCount(0)
    const adjustment = {
      title, starts_at: iso(3, 12, 30), cancelled: true,
      expected_revision: 0, adjustment_id: expect.stringMatching(UUID_PATTERN),
    }
    const requests = bodiesOf(state, patch)
    expect(requests).toEqual(lostResponse ? [adjustment, adjustment] : [adjustment])
    if (lostResponse) expect(requests[1]).toEqual(requests[0])
    expect(state.events[0]).toMatchObject({
      event_id: saved.event_id, title, starts_at: iso(3, 12, 30), cancelled: true, revision: 1,
      card_key: card.card_key, application_id: applicationId,
    })
    expect(state.adjustments).toBe(1)
    expect(state.unexpected).toEqual([])
  })
}

for (const viewport of VIEWPORTS) {
  test(`Home retries an unclassified Card GET 404 without discarding its link at ${viewport.width}×${viewport.height}`, async ({ page, context, baseURL }) => {
    const card = { ...cardOf(1, SMALL_TITLE, LONG_COMPANY), revision: 1 }
    const currentTitle = `${SMALL_TITLE} – aktualisiert`
    const current = { ...card, revision: 2, posting_alias: currentTitle }
    const savedEvent = event(55, LONG_EVENT, 'interview', iso(2, 10), { card_key: card.card_key })
    const state = makeState({ cards: [card], events: [savedEvent] })
    const path = `/posting/card/${card.card_key}`
    const detail = `GET ${path}`
    await installHome({ context, baseURL, state, routes: {
      [detail]: route => count(state, detail) === 1
        ? route.fulfill(viewport.width === 1440
          ? { status: 404, json: { detail: 'Not Found' } }
          : { status: 404, contentType: 'text/html', body: '<h1>Not Found</h1>' })
        : route.fulfill({ json: current }),
    } })
    if (viewport.width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    await openHome(page, viewport)
    const upcoming = region(page, 'Upcoming')
    const open = upcoming.getByRole('button', { name: `View linked job: ${LONG_EVENT}`, exact: true })
    await open.press('Enter')
    const alert = upcoming.getByRole('alert')
    await expect(alert).toBeVisible()
    const firstAlert = await alert.textContent()
    await expect(open).toBeFocused()
    const retry = page.waitForResponse(response => new URL(response.url()).pathname === path && response.status() === 200)
    await open.press('Enter')
    await retry
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: currentTitle, exact: true })).toBeVisible()
    expect(firstAlert).toBe('Could not open the linked job. Try again.')
    await page.keyboard.press('Escape')
    await expect(open).toBeFocused()
    await upcoming.getByRole('button', { name: 'Add event', exact: true }).press('Enter')
    const form = upcoming.getByRole('form', { name: 'Add event', exact: true })
    await form.getByRole('button', { name: 'Link saved job', exact: true }).press('Enter')
    const picker = form.getByRole('combobox', { name: 'Saved job', exact: true })
    await expect(picker.locator(`option[value="${card.card_key}"]`)).toContainText(currentTitle)
    expect(count(state, detail)).toBe(2)
    expect(state.writes).toEqual([])
    expect(state.unexpected).toEqual([])
  })
}
