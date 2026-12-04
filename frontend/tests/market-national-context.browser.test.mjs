import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { answerAppSettings } from './fixtures/app-settings.mjs'

const api = 'http://127.0.0.1:8000'
const snapshotPath = '/market-national-context.json'
const syntheticSource = 'https://national-context.example.test'
const snapshot = {
  schema_version: 1,
  kind: 'manual_reference_extract_from_official_web_table',
  publisher: 'Synthetic statistics publisher (DEMO)',
  attribution: '© Synthetic statistics publisher (DEMO)',
  statistical_origin: 'Synthetic data authority (DEMO)',
  extraction_note: 'Tracer selected these months and reformatted their labels and counts. The source marker “...” appears as “Unavailable.” Published counts are unchanged.',
  source_url: `${syntheticSource}/table`,
  table_code: 'DEMO-0001',
  source_measure_label: 'Gemeldete Arbeitsstellen',
  scope_label: 'Insgesamt',
  unit: 'Anzahl',
  source_snapshot_date: '2026-11-20',
  source_snapshot_time: '06:19:26',
  licence: 'dl-de/by-2-0',
  licence_url: `${syntheticSource}/licence`,
  methodology_url: `${syntheticSource}/methodology`,
  rows: [
    { period: '2026-08', value: 1234 },
    { period: '2026-09', value: 0 },
    { period: '2026-10', value: 1000 },
    { period: '2026-11', value: null },
    { period: '2026-12', value: null },
  ],
}

for (const width of [1440, 900]) {
  test(`NS10 national context is independent, opt-in and keyboard recoverable at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    let reads = 0
    let observationReads = 0
    const unexpected = []
    const diagnostics = []
    const releaseMalformed = Promise.withResolvers()
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text())
    })
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (request.method() === 'GET') {
        if (url.origin === baseURL && url.pathname === snapshotPath) {
          reads++
          if (reads === 1) return route.fulfill({ status: 503 })
          if (reads === 2) {
            await releaseMalformed.promise
            return route.fulfill({ json: { ...snapshot, rows: [...snapshot.rows, snapshot.rows[0]] } })
          }
          return route.fulfill({ json: snapshot })
        }
        if (url.origin === api && url.pathname === '/posting/card') return route.fulfill({ json: [] })
        if (url.origin === api && url.pathname === '/market/observation') {
          observationReads++
          return route.fulfill({ body: 'null', contentType: 'application/json' })
        }
        if (url.origin === baseURL && !['fetch', 'xhr'].includes(request.resourceType())) return route.continue()
      }
      unexpected.push(`${request.method()} ${request.url()}`)
      return route.abort('blockedbyclient')
    })
    await answerAppSettings(context, { emptyHome: true })
    await page.goto('/')
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Market', exact: true }).press('Enter')
    const main = page.getByRole('main')
    await expect(main.getByText('No saved jobs yet.', { exact: true })).toBeVisible()
    const trigger = main.getByText('German labour market context', { exact: true })
    const panel = trigger.locator('..')
    await expect(trigger).toBeVisible()
    await expect(panel).not.toHaveAttribute('open')
    expect((await trigger.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    expect(reads).toBe(0)

    await trigger.press('Enter')
    await expect(panel.getByRole('alert')).toContainText('Could not load the national snapshot.')
    await expect(trigger).toBeFocused()
    const retry = panel.getByRole('button', { name: 'Retry loading national snapshot' })
    expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await page.keyboard.press('Tab')
    await expect(retry).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(panel.getByRole('status')).toHaveText('Loading national snapshot…')
    await expect(retry).toBeFocused()
    releaseMalformed.resolve()
    await expect(panel.getByRole('alert')).toBeVisible()
    await expect(retry).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(trigger).toBeFocused()

    const table = panel.getByRole('table', { name: 'Monthly stock of registered vacant positions' })
    await expect(table).toBeVisible()
    await expect(table.getByRole('row')).toHaveCount(6)
    await expect(table.getByRole('row', { name: 'August 2026 1,234' })).toBeVisible()
    await expect(table.getByRole('row', { name: 'September 2026 0' })).toBeVisible()
    await expect(table.getByRole('row', { name: 'November 2026 Unavailable' })).toBeVisible()
    await expect(table.getByRole('row', { name: 'December 2026 Unavailable' })).toBeVisible()
    await expect(panel.getByText('20 Nov 2026 06:19:26', { exact: true })).toBeVisible()
    await expect(panel.getByText('Synthetic data authority (DEMO)', { exact: false })).toBeVisible()
    const adaptation = panel.getByText(/Tracer selected these months/)
    await expect(adaptation).toContainText('Published counts are unchanged.')
    await expect(adaptation).toContainText('Tracer added the bars')
    await expect(panel.getByText(/student jobs/)).toBeVisible()
    const source = panel.getByRole('link', { name: 'Open GENESIS table DEMO-0001' })
    const licence = panel.getByRole('link', { name: 'Datenlizenz Deutschland – Namensnennung – Version 2.0' })
    await expect(source).toHaveAttribute('href', snapshot.source_url)
    await expect(licence).toHaveAttribute('href', snapshot.licence_url)
    const method = panel.getByRole('link', { name: 'BA methodology' })
    await expect(method).toHaveAttribute('href', snapshot.methodology_url)
    for (const action of [source, licence, method]) {
      expect((await action.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      await page.keyboard.press('Tab')
      await expect(action).toBeFocused()
    }

    if (width === 900) {
      const language = page.locator('.app-shell__language')
      await language.selectOption('fr')
      const frenchContext = main.locator('.market-national-context')
      const frenchTable = frenchContext.getByRole('table', { name: 'Nombre mensuel de postes vacants déclarés', exact: true })
      const august = frenchTable.getByRole('row').filter({ has: page.locator('time[datetime="2026-08"]') })
      await expect(august.getByRole('rowheader')).toHaveText('août 2026')
      await expect(august.getByRole('cell')).toHaveText('1\u202f234')
      await expect(frenchTable.getByRole('row', { name: 'septembre 2026 0', exact: true })).toBeVisible()
      await expect(frenchTable.getByRole('row', { name: 'novembre 2026 Indisponible', exact: true })).toBeVisible()
      await expect(frenchContext.locator('time[datetime="2026-11-20T06:19:26"]')).toHaveText('20 nov. 2026 06:19:26')
      await expect(frenchContext.getByRole('link', { name: 'Ouvrir le tableau GENESIS DEMO-0001', exact: true })).toHaveAttribute('href', snapshot.source_url)
      expect(reads).toBe(3)
      await language.selectOption('en')
    }

    await trigger.press('Enter')
    await expect(table).toBeHidden()
    await trigger.press('Enter')
    await expect(table).toBeVisible()
    await expect(trigger).toBeFocused()
    expect(reads).toBe(3)
    const observation = main.getByText('Explore observed jobs', { exact: true })
    await observation.press('Enter')
    await expect.poll(() => observationReads).toBe(1)
    await expect(main.getByText('No saved jobs yet.', { exact: true })).toBeVisible()
    expect(await main.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    expect(diagnostics.filter(text => !text.includes('503'))).toEqual([])
    expect(unexpected).toEqual([])
    await trigger.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('national-context.png'), animations: 'allow' })
  })
}

async function mountNationalMarket({ page, context, baseURL }, onSnapshot) {
  const unexpected = []
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type()) && !message.text().includes('503')) diagnostics.push(message.text())
  })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === 'GET') {
      if (url.origin === baseURL && url.pathname === snapshotPath) return onSnapshot(route)
      if (url.origin === api && url.pathname === '/posting/card') return route.fulfill({ json: [] })
      if (url.origin === baseURL && !['fetch', 'xhr'].includes(request.resourceType())) return route.continue()
    }
    unexpected.push(`${request.method()} ${request.url()}`)
    return route.abort('blockedbyclient')
  })
  await answerAppSettings(context, { emptyHome: true })
  await page.goto('/')
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  const market = navigation.getByRole('button', { name: 'Market', exact: true })
  await market.press('Enter')
  const trigger = page.getByRole('main').getByText('German labour market context', { exact: true })
  const panel = trigger.locator('..')
  return { navigation, market, trigger, panel, unexpected, diagnostics }
}

async function recordNationalGeometry(panel) {
  await panel.evaluate(element => {
    const after = element.nextElementSibling
    const frames = []
    let sampling = true
    function record() {
      const { height } = element.getBoundingClientRect()
      frames.push({ height, following: after.getBoundingClientRect().top + window.scrollY })
    }
    function sample() {
      if (!sampling) return
      record()
      requestAnimationFrame(sample)
    }
    window.finishMarketNationalGeometry = () => {
      sampling = false
      // Reduced motion can settle before the next animation frame.
      record()
      return frames
    }
    sample()
  })
}

for (const width of [1440, 900]) {
  test(`R046-04 Market retains the accepted national edition across navigation and a failed refresh at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const releaseFailedRefresh = Promise.withResolvers()
    const edition = { ...snapshot, source_snapshot_date: '2026-12-10', source_snapshot_time: '09:04:51',
      rows: snapshot.rows.map(row => row.period === '2026-11' ? { ...row, value: 2345 } : row) }
    let reads = 0
    const { navigation, market, trigger, panel, unexpected, diagnostics } = await mountNationalMarket({ page, context, baseURL }, async route => {
      if (++reads === 1) return route.fulfill({ json: snapshot })
      if (reads === 2) {
        await releaseFailedRefresh.promise
        return route.fulfill({ status: 503 })
      }
      return route.fulfill({ json: edition })
    })
    const table = panel.getByRole('table', { name: 'Monthly stock of registered vacant positions' })
    const previousEdition = panel.locator('time[datetime="2026-11-20T06:19:26"]')
    await trigger.press('Enter')
    await expect(previousEdition).toHaveText('20 Nov 2026 06:19:26')
    await expect(table.getByRole('row', { name: 'November 2026 Unavailable' })).toBeVisible()
    await navigation.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await expect(trigger).toHaveCount(0)
    await market.press('Enter')
    await expect(trigger).toBeVisible()
    expect(reads).toBe(1)
    await trigger.press('Enter')
    await expect.poll(() => reads).toBe(2)
    await expect(panel.getByRole('status')).toHaveText('Refreshing national snapshot…')
    await expect(previousEdition).toBeVisible()
    releaseFailedRefresh.resolve()
    await expect(panel.getByRole('alert')).toBeVisible()
    await expect(previousEdition).toBeVisible()
    await expect(table.getByRole('row', { name: 'November 2026 Unavailable' })).toBeVisible()
    await expect(panel.getByRole('alert')).toContainText('The last loaded snapshot is still available.')
    await expect(trigger).toBeFocused()
    const retry = panel.getByRole('button', { name: 'Retry loading national snapshot' })
    await page.keyboard.press('Tab')
    await expect(retry).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(panel.locator('time[datetime="2026-12-10T09:04:51"]')).toHaveText('10 Dec 2026 09:04:51')
    await expect(table.getByRole('row', { name: 'November 2026 2,345' })).toBeVisible()
    await expect(previousEdition).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath('national-edition.png'), animations: 'disabled' })
    expect(reads).toBe(3)
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })

  for (const reducedMotion of ['no-preference', 'reduce']) {
    test(`R046-06 a delayed Market table and the following content resize together at ${width}×1000 with ${reducedMotion === 'reduce' ? 'reduced' : 'normal'} motion`, async ({ page, context, baseURL }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 })
      await page.emulateMedia({ reducedMotion })
      const delayedEdition = {
        ...snapshot,
        rows: [
          ...Array.from({ length: 9 }, (_, index) => {
            const month = new Date(Date.UTC(2025, 10 + index, 1)).toISOString().slice(0, 7)
            return { period: month, value: 1300 + index * 24 }
          }),
          ...snapshot.rows,
        ],
      }
      const releaseRead = Promise.withResolvers()
      let reads = 0
      const { trigger, panel, unexpected, diagnostics } = await mountNationalMarket({ page, context, baseURL }, async route => {
        reads++
        await releaseRead.promise
        return route.fulfill({ json: delayedEdition })
      })
      await trigger.press('Enter')
      await expect(panel.getByRole('status')).toHaveText('Loading national snapshot…')
      await trigger.press('Enter')
      await expect(panel).not.toHaveAttribute('open')
      await trigger.press('Enter')
      await expect(panel.getByRole('status')).toHaveText('Loading national snapshot…')
      await expect.poll(() => panel.evaluate(element => element.getAnimations({ subtree: true }).some(animation => animation.playState === 'running'))).toBe(false)
      await recordNationalGeometry(panel)
      releaseRead.resolve()
      const table = panel.getByRole('table', { name: 'Monthly stock of registered vacant positions' })
      await expect(table).toBeVisible()
      if (reducedMotion === 'no-preference') {
        await page.screenshot({ path: testInfo.outputPath('national-in-flight.png'), animations: 'allow' })
      }
      await expect.poll(() => panel.evaluate(element => element.getAnimations({ subtree: true }).some(animation => animation.playState === 'running'))).toBe(false)
      const frames = await panel.evaluate(() => window.finishMarketNationalGeometry())
      await writeFile(testInfo.outputPath('national-height-frames.json'), JSON.stringify(frames, null, 2))
      const start = frames[0]
      const finish = frames.at(-1)
      expect(finish.height - start.height).toBeGreaterThan(120)
      expect(finish.following - start.following).toBeCloseTo(finish.height - start.height)
      const intermediate = frames.filter(({ height, following }) =>
        start.height + 5 < height && height < finish.height - 5 && start.following + 5 < following && following < finish.following - 5)
      if (reducedMotion === 'no-preference') {
        expect(intermediate.length).toBeGreaterThanOrEqual(2)
        for (let i = 1; i < frames.length; i++) {
          expect(frames[i].following).toBeGreaterThanOrEqual(frames[i - 1].following - 1)
        }
      } else expect(intermediate).toHaveLength(0)
      await expect(trigger).toBeFocused()
      await trigger.press('Enter')
      await trigger.press('Enter')
      await expect(table).toBeVisible()
      expect(reads).toBe(1)
      expect(unexpected).toEqual([])
      expect(diagnostics).toEqual([])
      await page.screenshot({ path: testInfo.outputPath('national-motion.png'), animations: 'disabled' })
    })
  }
}
