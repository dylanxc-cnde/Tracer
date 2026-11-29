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
    await answerAppSettings(context)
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
