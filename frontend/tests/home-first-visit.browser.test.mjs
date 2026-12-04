import { expect, test } from '@playwright/test'
import { answerAppSettings } from './fixtures/app-settings.mjs'

const api = 'http://127.0.0.1:8000'
const importKey = '80000000-0000-4000-8000-000000000001'
const draft = 'Fiktive Stellenanzeige zur Auswertung von Fahrgastzahlen und zur Verkehrsplanung.'

for (const width of [1440, 900]) {
  test(`Home first visit shows a sample and preserves an unconfigured import at ${width}px`, async ({ page, context }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    await answerAppSettings(context, { emptyHome: true })
    const actions = []
    let postingNotFound = false
    const importRequest = { import_key: importKey, schema_version: 1, submitted_at: '2026-12-03T17:00:00Z' }
    await context.route(api + '/posting/import**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      actions.push([request.method(), path])
      if (path.endsWith('/parse-results')) {
        if (postingNotFound) return route.fulfill({ json: { status: 'not_found', postings: [], refinement_reason: null, refinement_suggestions: [] } })
        return route.fulfill({ status: 503, json: { detail: { code: 'settings.posting_parser_key_missing' } } })
      }
      if (request.method() === 'GET') {
        return route.fulfill({ json: [{ ...importRequest, parse_failed: true, source: { kind: 'text', text: draft } }] })
      }
      return route.fulfill({ status: 201, json: { ...importRequest, source: request.postDataJSON() } })
    })
    await page.goto('/')
    const nav = page.getByRole('navigation', { name: 'Main navigation' })
    const onboarding = page.locator('.home-introduction')
    await expect(nav.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page')
    const sample = onboarding.getByRole('button', { name: 'Try a sample posting' })
    const ownPosting = onboarding.getByRole('textbox', { name: 'Posting text' })
    await expect(ownPosting).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('first-use.png'), animations: 'disabled' })
    await sample.press('Enter')
    const posting = page.getByRole('dialog', { name: 'Sample posting' })
    await expect(posting.getByText('Fictional example')).toBeVisible()
    await expect(posting.getByText('€18 per hour')).toBeVisible()
    await expect(posting.locator('blockquote[lang=de]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sample).toBeFocused()
    expect(actions).toEqual([])

    await ownPosting.fill(draft)
    expect(actions).toEqual([])
    await onboarding.getByRole('button', { name: 'Import posting' }).click()
    const source = page.getByRole('textbox', { name: 'Posting text' })
    await expect(source).toHaveValue(draft)
    await page.getByRole('button', { name: 'Analyze' }).click()
    await expect(page.getByRole('alert')).toHaveText('Add an OpenAI API key to analyze your posting.')
    await page.getByRole('button', { name: 'Add API key' }).click()
    await expect(page.getByRole('button', { name: 'API', exact: true })).toHaveAttribute('aria-current', 'page')
    await page.getByRole('button', { name: 'Back to posting' }).click()
    await expect(source).toHaveValue(draft)
    await nav.getByRole('button', { name: 'Import history' }).click()
    await expect(page.getByText('Analysis unsuccessful')).toBeVisible()
    await page.getByRole('button', { name: /^Analyze again / }).click()
    await expect(page.getByRole('alert')).toHaveText('Add an OpenAI API key to analyze your posting.')
    postingNotFound = true
    const analyze = page.getByRole('button', { name: 'Analyze' })
    await analyze.click()
    await expect(page.getByText('No job posting found.', { exact: false })).toBeVisible()
    await analyze.click()
    await expect.poll(() => actions.filter(([method]) => method === 'POST')).toHaveLength(5)
    expect(actions.filter(([method]) => method === 'POST')).toEqual([
      ['POST', '/posting/import'],
      ['POST', '/posting/import/' + importKey + '/parse-results'],
      ['POST', '/posting/import/' + importKey + '/parse-results'],
      ['POST', '/posting/import/' + importKey + '/parse-results'],
      ['POST', '/posting/import/' + importKey + '/parse-results'],
    ])
  })
}

for (const width of [1440, 900]) {
  test(`Navigation and page headings use the selected language at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    await context.route(api + '/**', route => route.fulfill({ json: [] }))
    await answerAppSettings(context, { emptyHome: true })
    await page.goto('/')
    const language = page.locator('.app-shell__language')
    const expected = [
      ['en', 'Market', 'Card library', 'Activity', 'Settings', 'User information'],
      ['zh-CN', '就业市场', '岗位卡库', '求职记录', '设置', '个人信息'],
      ['de', 'Arbeitsmarkt', 'Stellenkarten', 'Aktivitäten', 'Einstellungen', 'Persönliche Angaben'],
      ['fr', 'Marché', 'Fiches de poste', 'Activité', 'Paramètres', 'Informations personnelles'],
    ]
    for (const [locale, market, library, activity, settings, profile] of expected) {
      await language.selectOption(locale)
      await expect(page.locator('html')).toHaveAttribute('lang', locale)
      await page.evaluate(() => document.fonts.ready)
      expect(await page.locator('.app-shell__navigation-button').evaluateAll(buttons =>
        buttons.every(button => button.scrollWidth <= button.clientWidth + 1))).toBe(true)
      await expect.poll(() => page.locator('.app-shell__navigation').evaluate(nav => nav.scrollWidth - nav.clientWidth)).toBeLessThanOrEqual(1)
      for (const title of [market, library, activity, settings]) {
        await page.locator('.app-shell__navigation').getByRole('button', { name: title, exact: true }).press('Enter')
        await expect(page.getByRole('main').getByRole('heading', { name: title, level: 1, exact: true })).toBeVisible()
      }
      await expect(page.getByRole('heading', { name: profile, level: 2, exact: true })).toBeVisible()
    }
  })
}
