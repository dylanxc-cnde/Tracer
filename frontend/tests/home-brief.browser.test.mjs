import { expect, test } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import { CARD } from './profile-matching.browser.test.mjs'
import { answerAppSettings } from './fixtures/app-settings.mjs'

const api = 'http://127.0.0.1:8000'
const today = new Date('2026-12-03T11:00:00Z')
const id = (n) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const titles = ['Werkstudent Fahrgastanalyse', 'Praktikum Verkehrsplanung', 'Datenanalyse und barrierefreie Umstiege',
  'Werkstudent Stadtentwicklung', 'Praktikum Radverkehr', 'Fallstudie & <strong data-probe>Nahverkehr</strong>']
const deadlines = ['2026-12-05', '2026-12-10', null, '2027-01-03', '2026-12-01', '2026-12-23']
const saved = titles.map((title, i) => ({ card_key: id(i), title, deadline: deadlines[i], hourly_eur: i < 2,
  suggested_task_id: deadlines[i] ? id(20 + i) : null }))
const cards = saved.map(({ card_key, title, deadline }, i) => ({ ...CARD, card_key, import_key: id(30 + i),
  posting: { ...CARD.posting, identity: { ...CARD.posting.identity, position_title: { value: title, origin: 'source' } },
    compensation: { ...CARD.posting.compensation, entries: i < 2 ? [{ origin: 'source', compensation_type: 'base_salary',
      minimum_amount: 18 + i, maximum_amount: 20 + i, currency: 'EUR', period: 'hour', pay_basis: 'gross',
      applicable_groups: [], payment_conditions: null }] : [] },
    application_instructions: { ...CARD.posting.application_instructions,
      application_deadline: deadline ? { value: deadline, origin: 'source' } : null } },
}))
cards[0].posting.requirements = {
  source: { excerpts: ['Erfahrung mit SQL'], source_urls: [] },
  groups: [{ origin: 'source', importance: 'required', item_rule: 'all_of', items: [{ name: 'SQL', category: 'skill', is_example: false }] }],
}
const applications = ['applied', 'interviewing', 'offer'].map((status, i) => ({
  record: { application_id: id(50 + i), card_key: cards[i + 2].card_key, status, applied_on: '2026-11-28',
    created_at: today.toISOString(), updated_at: today.toISOString() }, card_missing: false,
}))
const interview = { event_id: id(60), title: 'Gespräch zur Stadtentwicklung', kind: 'interview',
  starts_at: '2026-12-07T09:00:00+01:00', ends_at: null, card_key: cards[3].card_key,
  cancelled: false, revision: 0, created_at: today.toISOString() }
const locales = [
  ['zh-CN', '外观', '配色方案', ['跟随系统', '浅色', '深色']],
  ['de', 'Darstellung', 'Farbschema', ['Systemeinstellung', 'Hell', 'Dunkel']],
  ['fr', 'Apparence', 'Palette de couleurs', ['Thème du système', 'Clair', 'Sombre']],
]

for (const width of [1440, 900]) {
  test(`Home brief connects saved jobs to today's next steps at ${width}px`, async ({ page, context }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: width === 900 ? 'reduce' : 'no-preference' })
    await page.clock.setFixedTime(today)
    const reads = [], tasks = [], unexpected = []
    let nextInterview = interview
    let tasksAndEventsOnly = false
    const reminder = { task_id: id(70), title: 'Bewerbungsunterlagen prüfen', due_on: '2026-12-04', created_at: today.toISOString(), completed_at: null }
    const otherEvent = { ...interview, event_id: id(71), kind: 'other', title: 'Sprechstunde', card_key: null }
    await context.route(api + '/**', route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path === '/home/overview' && request.method() === 'GET') {
        const view = { event: nextInterview, card_missing: false }
        const end = new URL(request.url()).searchParams.get('upcoming_end')
        return route.fulfill({ json: {
          today: { tasks: [], completed_tasks: [], completed_count: 0, events: [] },
          upcoming: tasksAndEventsOnly ? { events: [{ event: otherEvent, card_missing: false }], tasks: [reminder] }
            : { events: Date.parse(nextInterview.starts_at) < Date.parse(end) ? [view] : [], tasks },
          brief_interviews: tasksAndEventsOnly ? [] : [view],
          your_search: { active: 2, awaiting_reply: 1, interviews: 1 }, applications,
          recent_jobs: cards.slice(0, 5).map(card => ({ card, application: applications.find(({ record }) => record.card_key === card.card_key)?.record ?? null })), recent_activity: [],
          saved_jobs: tasksAndEventsOnly ? saved.map(job => ({ ...job, deadline: null })) : saved.map(job => tasks.some(task => task.task_id === job.suggested_task_id)
            ? { ...job, suggested_task_id: null } : job),
          ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
        } })
      }
      if (path === '/home/activity' && request.method() === 'GET') return route.fulfill({ json: { events: [], recording_started_at: null } })
      if ((path === '/profile' || path === '/goal') && request.method() === 'GET') return route.fulfill({ json: null })
      const card = cards.find(card => path === '/posting/card/' + card.card_key)
      if (card && request.method() === 'GET') {
        reads.push(card.card_key)
        return route.fulfill({ json: card })
      }
      if (path === '/home/tasks' && request.method() === 'POST') {
        const task = { ...request.postDataJSON(), created_at: today.toISOString(), completed_at: null }
        tasks.push(task)
        return route.fulfill({ status: 201, json: task })
      }
      unexpected.push(request.method() + ' ' + path)
      return route.abort()
    })
    await answerAppSettings(context)
    await page.goto('/')
    const brief = page.getByRole('region', { name: 'Today’s brief' })
    const block = name => brief.locator(`[data-brief-block="${name}"]`)
    const mainAction = block('next').getByRole('button', { name: 'View job' })
    await expect(mainAction).toBeInViewport()
    await expect(block('next').getByRole('heading', { name: titles[0] })).toBeVisible()
    await expect(block('next').locator('time')).toHaveText(/in 2 days/)
    await expect(block('progress')).toContainText(/Saved\s*6|6\s*Saved/)
    await expect(block('progress')).toContainText(/Applied\s*3|3\s*Applied/)
    await expect(block('progress')).toContainText(/Interview\s*1|1\s*Interview/)
    await expect(block('progress')).toContainText(/Offers\s*1|1\s*Offers/)
    await expect(block('deadlines')).toBeInViewport()
    await expect(block('deadlines').getByRole('link', { name: interview.title })).toBeVisible()
    await expect(block('pay')).toBeInViewport()
    await expect(block('pay')).toContainText('2 / 6')
    await page.screenshot({ path: testInfo.outputPath('home-light.png'), animations: 'disabled' })
    const source = brief.getByText('View posting source', { exact: true })
    await source.press('Enter')
    await expect(brief.getByText('Erfahrung mit SQL', { exact: true })).toBeVisible()
    await source.press('Enter')

    const report = width === 900 ? await context.newPage() : undefined
    async function openExport(label, name) {
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: label }).press('Enter')])
      const path = testInfo.outputPath(name)
      await download.saveAs(path)
      await report.goto(pathToFileURL(path).href)
    }
    if (report) {
      await openExport('Download HTML', 'brief-system.html')
      await expect(report.locator('html')).toHaveAttribute('data-appearance', 'system')
      const deadlinesPanel = report.locator('.grid > article').nth(2)
      const neighbor = report.locator('.grid > article').nth(1)
      const canvas = () => report.locator('html').evaluate(node => getComputedStyle(node).backgroundColor)
      await expect(deadlinesPanel).toContainText(titles[5])
      await expect(report.locator('[data-probe]')).toHaveCount(0)
      await expect(report.locator('time.soon')).toHaveCount(1)
      const light = await canvas()
      await report.emulateMedia({ colorScheme: 'dark' })
      await expect.poll(canvas).not.toBe(light)
      await expect(deadlinesPanel).toHaveCSS('background-color', await neighbor.evaluate(node => getComputedStyle(node).backgroundColor))
      await expect(deadlinesPanel).toHaveCSS('border-top-color', await neighbor.evaluate(node => getComputedStyle(node).borderTopColor))
    }

    const open = async (section, title, label = title) => {
      const source = section.getByRole('button', { name: label, exact: true })
      await source.press('Enter')
      await expect(page.getByRole('dialog').getByRole('heading', { name: title })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(source).toBeFocused()
    }
    await open(block('next'), titles[0], 'View job')
    await expect(block('deadlines').getByRole('button', { name: titles[4] })).toHaveCount(0)
    await block('pay').getByText('See jobs', { exact: true }).press('Enter')
    await open(block('pay'), titles[1])
    expect(reads).toEqual([cards[0].card_key, cards[1].card_key])
    const upcoming = page.getByRole('region', { name: 'Upcoming', exact: true })
    await expect(upcoming).toContainText(titles[0])
    await expect(upcoming).toContainText(interview.title)
    await expect(upcoming.getByRole('button', { name: titles[5], exact: true })).toBeVisible()
    for (const title of titles.slice(2, 5)) {
      await expect(upcoming.getByText(title, { exact: true })).toHaveCount(0)
    }
    const add = block('task').getByRole('button', { name: 'Add task', exact: true })
    await add.press('Enter')
    await expect(block('task').getByText('Task added', { exact: true })).toBeVisible()
    await expect(block('task')).toContainText(titles[1])
    await expect(add).toBeFocused()
    expect(tasks.map(({ task_id, due_on }) => [task_id, due_on])).toEqual([[id(20), '2026-12-05']])

    const html = page.locator('html')
    const nav = page.getByRole('navigation', { name: 'Main navigation' })
    const canvas = () => html.evaluate(root => getComputedStyle(root).backgroundColor)
    await expect(html).toHaveAttribute('data-appearance', 'system')
    const light = await canvas()
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(canvas).not.toBe(light)
    await brief.locator('h1').scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('home-dark.png'), animations: 'disabled' })
    await nav.getByRole('button', { name: 'Settings', exact: true }).press('Enter')
    await page.getByRole('button', { name: 'Appearance', exact: true }).press('Enter')
    const scheme = page.getByRole('combobox', { name: 'Color scheme' })
    await expect(scheme).toHaveValue('system')
    await scheme.selectOption('light')
    await page.clock.setFixedTime(new Date('2026-12-04T11:00:00Z'))
    await page.reload()
    await expect(html).toHaveAttribute('data-appearance', 'light')
    await expect.poll(canvas).toBe(light)
    await expect(block('next').locator('time')).toHaveText(/tomorrow/)
    await expect(block('task')).toContainText(titles[1])
    await add.press('Enter')
    await expect(block('task')).toContainText(titles[5])
    nextInterview = { ...interview, starts_at: '2026-12-03T09:00:00+01:00' }
    await page.clock.setFixedTime(new Date('2026-11-18T11:00:00Z'))
    await page.reload()
    await block('next').getByRole('link', { name: 'View interview' }).press('Enter')
    const destination = page.locator(`#home-interview-${interview.event_id}`)
    await expect(destination).toBeFocused()
    await expect(destination.getByRole('button', { name: 'Adjust', exact: true })).toBeVisible()
    tasksAndEventsOnly = true
    await page.clock.setFixedTime(today)
    await page.reload()
    const plans = block('deadlines')
    await expect(plans.getByText('No other upcoming plans.')).toHaveCount(0)
    await plans.getByRole('link', { name: reminder.title }).press('Enter')
    await expect(page.locator(`#home-schedule-task-${reminder.task_id}`)).toBeFocused()
    await plans.getByRole('link', { name: otherEvent.title }).press('Enter')
    await expect(page.locator(`#home-schedule-event-${otherEvent.event_id}`)).toBeFocused()
    tasksAndEventsOnly = false
    await nav.getByRole('button', { name: 'Settings', exact: true }).press('Enter')
    await page.getByRole('button', { name: 'Appearance', exact: true }).press('Enter')
    for (const [locale, appearance, label, options] of locales) {
      await page.locator('.app-shell__language').selectOption(locale)
      await expect(page.getByRole('button', { name: appearance, exact: true })).toBeVisible()
      await expect(page.getByRole('combobox', { name: label }).getByRole('option')).toHaveText(options)
    }
    if (report) {
      await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Accueil', exact: true }).press('Enter')
      await openExport('Télécharger le HTML', 'brief-light-fr.html')
      await expect(report.locator('html')).toHaveAttribute('lang', 'fr')
      await expect(report.locator('html')).toHaveCSS('color-scheme', 'light')
      await expect(report.getByRole('heading', { name: 'Dates limites à venir' })).toBeVisible()
      await report.close()
    }
    expect(tasks.map(({ task_id, due_on }) => [task_id, due_on])).toEqual([[id(20), '2026-12-05'], [id(21), '2026-12-10']])
    expect(unexpected).toEqual([])
  })
}
