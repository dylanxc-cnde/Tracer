import { expect, test } from '@playwright/test'
import { answerAppSettings } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const api = 'http://127.0.0.1:8000'
const cardsPath = '/posting/card'
const historyPath = card => `/market/observation/card-history/${card.card_key}`
const source = 'https://observations.example.test'
const submittedUrl = `${source}/jobs/gemeinsame-ausschreibung-fuer-barrierefreie-fahrgastinformation-und-kommunale-verkehrsplanung`
const submittedAt = '2026-11-29T12:30:00.000Z'
const publisher = 'Synthetisches Karriereportal für kommunale Schienenverkehrsentwicklung (DEMO)'
const earlier = '2026-11-27'
const firstTitle = 'Werkstudentin für barrierefreie Fahrgastinformation und Schienenverkehrsentwicklung (DEMO)'
const secondTitle = 'Praktikum für regionale Verkehrsdaten und kommunale Infrastruktur (DEMO)'
const ordinaryTitle = 'Werkstudent für regionale Klimaforschung (DEMO)'
const key = number => `a0000000-0000-4000-8000-${String(number).padStart(12, '0')}`

function savedCard(title, number) {
  const importKey = key(number + 10)
  const posting = postingFixture(importKey, title, { kind: 'url', url: submittedUrl }).details
  return { card_key: key(number), import_key: importKey, schema_version: 1, created_at: submittedAt,
    posting, posting_alias: null, user_notes: null, tags: [] }
}
const first = savedCard(firstTitle, 81)
const second = savedCard(secondTitle, 82)
const ordinary = savedCard(ordinaryTitle, 83)
const titles = new Map([[first, firstTitle], [second, secondTitle], [ordinary, ordinaryTitle]])

function history(card, id, publishedOn) {
  return {
    file_sha256: 'a'.repeat(64), posting_id: id, card_key: card.card_key,
    evidence: {
      observed_on: '2026-11-29', published_on: publishedOn, source_name: publisher,
      source_url: `${source}/bulletin/licensed-campus-postings`, source_record_url: `${source}/records/${id}`,
      posting_url: submittedUrl,
    },
  }
}
const firstHistory = history(first, 'berlin-2026-erstes-werkstudentenangebot', earlier)
const secondHistory = history(second, 'potsdam-2026-zweites-praktikumsangebot', null)

async function openLibrary({ page, context, baseURL }, handleHistory) {
  const requests = []
  const unexpected = []
  const diagnostics = []
  page.on('pageerror', error => diagnostics.push(error.message))
  page.on('console', entry => {
    if (!['warning', 'error'].includes(entry.type())) return
    if (entry.location().url === api + historyPath(first) && /status of 503/.test(entry.text())) return
    diagnostics.push(entry.text())
  })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === api && request.method() === 'GET') {
      requests.push(url.pathname)
      if (url.pathname === cardsPath) return route.fulfill({ json: [first, second, ordinary] })
      for (const card of titles.keys()) {
        const detail = `${cardsPath}/${card.card_key}`
        if ([detail, `${detail}/original`].includes(url.pathname)) return route.fulfill({ json: card })
        if (url.pathname === `${detail}/source-receipt`) return route.fulfill({ json: {
          kind: 'url', source_url: submittedUrl, submitted_at: submittedAt,
        } })
        if (url.pathname === historyPath(card)) {
          return handleHistory(route, card, requests.filter(path => path === url.pathname).length)
        }
      }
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
  await nav.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
  return { reads: path => requests.filter(request => request === path).length, requests, unexpected, diagnostics }
}

async function revealImportSource(page, card, original = false) {
  const title = titles.get(card)
  const opener = page.getByRole('button', { name: original ? `View first card version: ${title}` : `View details: ${title} at Unknown company`, exact: true })
  await opener.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible()
  const outerSummary = dialog.getByText('Import source', { exact: true })
  const outer = outerSummary.locator('..')
  await expect(outer).not.toHaveAttribute('open', '')
  await outerSummary.press('Enter')
  await expect(outer.getByRole('link', { name: submittedUrl, exact: true })).toHaveAttribute('href', submittedUrl)
  await expect(outer.locator(`time[datetime="${submittedAt}"]`)).toBeVisible()
  const summary = outer.getByText('Original Market observation', { exact: true })
  const inner = summary.locator('..')
  await expect(inner).not.toHaveAttribute('open', '')
  return { dialog, opener, outer, outerSummary, inner, summary }
}

async function expectHistory(inner, historyValue) {
  const reference = historyValue.evidence
  await expect(inner.getByText('Posting ID', { exact: true })).toBeVisible()
  await expect(inner.getByText('Observation reference', { exact: true })).toBeVisible()
  await expect(inner.getByText(historyValue.posting_id, { exact: true })).toBeVisible()
  await expect(inner.getByText(historyValue.file_sha256, { exact: true })).toBeVisible()
  await expect(inner.getByText('Observation date', { exact: true })).toBeVisible()
  await expect(inner.getByText('Publication date', { exact: true })).toBeVisible()
  await expect(inner.locator(`time[datetime="${reference.observed_on}"]`)).toBeVisible()
  if (reference.published_on) {
    await expect(inner.locator(`time[datetime="${reference.published_on}"]`)).toBeVisible()
  } else {
    await expect(inner.locator('time')).toHaveCount(1)
    await expect(inner.getByText('Unknown', { exact: true })).toBeVisible()
  }
  for (const [name, href] of [[reference.source_name, reference.source_url],
    ['Open source record', reference.source_record_url], ['Open original posting', reference.posting_url]]) {
    await expect(inner.getByRole('link', { name, exact: true })).toHaveAttribute('href', href)
  }
}

test('NS-08 reads exact observations for two Cards sharing a submitted URL at 1440×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const { reads, requests, unexpected, diagnostics } = await openLibrary({ page, context, baseURL }, (route, card, attempt) => {
    if (card === first && attempt === 1) return route.fulfill({ status: 503, json: { detail: 'Synthetic historical read failure' } })
    return route.fulfill({ json: card === first ? firstHistory : secondHistory })
  })
  const opened = await revealImportSource(page, first)
  expect(reads(historyPath(first))).toBe(0)
  expect((await opened.summary.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await opened.summary.press('Enter')
  await expect(opened.inner.getByRole('alert')).toHaveText('Could not load the original Market observation. Try again.')
  const retry = opened.inner.getByRole('button', { name: 'Retry original Market observation', exact: true })
  expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await retry.press('Enter')
  await expectHistory(opened.inner, firstHistory)
  await expect(opened.summary).toBeFocused()
  await expect(opened.inner.getByText(secondHistory.posting_id, { exact: true })).toHaveCount(0)
  await opened.inner.screenshot({ path: testInfo.outputPath('first-original-observation.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(opened.dialog).toHaveCount(0)

  const original = await revealImportSource(page, second, true)
  expect(reads(historyPath(second))).toBe(0)
  await original.summary.press('Enter')
  await expectHistory(original.inner, secondHistory)
  await expect(original.inner.getByText(firstHistory.posting_id, { exact: true })).toHaveCount(0)
  await expect(original.inner.locator(`a[href="${firstHistory.evidence.source_record_url}"]`)).toHaveCount(0)
  await original.inner.screenshot({ path: testInfo.outputPath('second-original-observation.png'), animations: 'disabled' })
  expect(reads(historyPath(first))).toBe(2)
  expect(reads(historyPath(second))).toBe(1)
  expect(requests).toContain(`${cardsPath}/${second.card_key}/original`)
  expect(requests).not.toContain('/market/observation')
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('NS-08 retires pending history on either disclosure closing and handles legacy and ordinary Cards at 900×1000', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const held = [0, 1].map(() => ({ release: Promise.withResolvers(), finished: Promise.withResolvers() }))
  const { reads, requests, unexpected, diagnostics } = await openLibrary({ page, context, baseURL }, async (route, card, attempt) => {
    if (card === ordinary) return route.fulfill({ json: null })
    if (attempt > held.length) return route.fulfill({ json: { ...firstHistory, evidence: null } })
    const pending = held[attempt - 1]
    await pending.release.promise
    try { return await route.fulfill({ json: firstHistory }) }
    finally { pending.finished.resolve() }
  })
  const { dialog, outer, outerSummary, inner, summary } = await revealImportSource(page, first)
  for (const [index, closing] of [summary, outerSummary].entries()) {
    const pending = held[index]
    const failed = page.waitForEvent('requestfailed', {
      timeout: 5000, predicate: request => request.url() === api + historyPath(first),
    })
    try {
      await summary.press('Enter')
      await expect.poll(() => reads(historyPath(first))).toBe(index + 1)
      await expect(inner.getByRole('status')).toHaveText('Reading original Market observation…')
      await closing.press('Enter')
      await expect(closing).toBeFocused()
      await expect(index === 0 ? inner : outer).not.toHaveAttribute('open', '')
    } finally {
      pending.release.resolve()
    }
    expect((await failed).failure()?.errorText).toBe('net::ERR_ABORTED')
    await pending.finished.promise
    await expect(dialog.getByText(publisher)).toHaveCount(0)
  }

  await outerSummary.press('Enter')
  await summary.press('Enter')
  await expect(inner.getByText(firstHistory.posting_id, { exact: true })).toBeVisible()
  await expect(inner.getByText('Original observation details are unavailable. Check the import source above.', { exact: true })).toBeVisible()
  await expect(inner.getByRole('link')).toHaveCount(0)
  await inner.screenshot({ path: testInfo.outputPath('legacy-original-observation.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  const normal = await revealImportSource(page, ordinary)
  expect(reads(historyPath(ordinary))).toBe(0)
  await normal.summary.press('Enter')
  await expect(normal.inner.getByText('No Market observation for this job yet.', { exact: true })).toBeVisible()
  await expect(normal.inner.getByRole('link')).toHaveCount(0)
  await expect(normal.outer.getByRole('link', { name: submittedUrl, exact: true })).toBeVisible()
  expect(reads(historyPath(first))).toBe(3)
  expect(reads(historyPath(ordinary))).toBe(1)
  expect(requests).not.toContain('/market/observation')
  expect(unexpected).toEqual([])
  expect(diagnostics).toEqual([])
})

test('A saved Market observation uses the selected date format and preserves original links', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const { unexpected } = await openLibrary({ page, context, baseURL }, route => route.fulfill({ json: firstHistory }))
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('fr')
  await page.getByRole('button', { name: `Voir la fiche: ${firstTitle} chez Entreprise non précisée`, exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Source de l’import', { exact: true }).press('Enter')
  await expect(dialog.getByRole('link', { name: submittedUrl, exact: true })).toBeVisible()
  const summary = dialog.getByText('Observation initiale du marché', { exact: true })
  await summary.press('Enter')
  const historyPanel = summary.locator('..')
  await expect(historyPanel.locator('time[datetime="2026-11-29"]')).toHaveText('29 nov. 2026')
  await expect(historyPanel.getByRole('link', { name: publisher, exact: true })).toHaveAttribute('href', firstHistory.evidence.source_url)
  await expect(historyPanel.getByRole('link', { name: 'Ouvrir l’annonce d’origine', exact: true })).toHaveAttribute('href', submittedUrl)
  expect(unexpected).toEqual([])
})

async function readHistoryMotion(inner, sample = false) {
  return inner.evaluate((element, sample) => {
    const summary = element.querySelector(':scope > summary')
    const sourceChecks = element.closest('.posting-card-import-source')
      .querySelector('.posting-card-import-source__checks > summary')
    const content = element.querySelector(':scope > .information-height')
    const offset = () => sourceChecks.getBoundingClientRect().top - summary.getBoundingClientRect().top
    const animations = element.getAnimations({ subtree: true }).filter(animation =>
      animation.effect?.getKeyframes().some(frame => ['blockSize', 'height', 'gridTemplateRows'].some(property => property in frame)))
    const frames = []
    if (sample && animations.length) {
      for (const animation of animations) animation.pause()
      for (const progress of [0, 0.5, 0.99]) {
        for (const animation of animations) animation.currentTime = Number(animation.effect.getTiming().duration) * progress
        frames.push(offset())
      }
      for (const animation of animations) animation.currentTime = Number(animation.effect.getTiming().duration) / 2
    }
    const openingGap = Math.abs(content.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom)
    return { count: animations.length, offset: offset(), frames, openingGap }
  }, sample)
}

async function finishHistoryMotion(inner) {
  await inner.evaluate(async element => {
    await new Promise(resolve => requestAnimationFrame(resolve))
    for (const animation of element.getAnimations({ subtree: true })) animation.finish()
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
}

for (const width of [1440, 900]) {
  test(`NS-08 moves later Card information as history changes at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const reduced = width === 900
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    const held = Promise.withResolvers()
    const { reads, unexpected, diagnostics } = await openLibrary({ page, context, baseURL }, async route => {
      await held.promise
      return route.fulfill({ json: firstHistory })
    })
    const { outer, inner, summary } = await revealImportSource(page, first)
    const sourceChecks = outer.getByText('Source checks', { exact: true })
    const closed = (await readHistoryMotion(inner)).offset
    try {
      await summary.press('Enter')
      await expect.poll(() => reads(historyPath(first))).toBe(1)
      await expect(inner.getByRole('status')).toHaveText('Reading original Market observation…')
      await expect.poll(async () => (await readHistoryMotion(inner)).offset - closed).toBeGreaterThan(10)
      // The native disclosure transition can still clip the loading row after the inner animation ends.
      await expect.poll(async () => {
        const { count, openingGap } = await readHistoryMotion(inner)
        return count === 0 && openingGap < 0.05
      }).toBe(true)
      const loading = (await readHistoryMotion(inner)).offset

      // Give the browser time to expose its real transitions before sampling their timeline.
      await page.addStyleTag({ content: '.posting-card-market-history { --motion-information-ms: 10000; }' })
      held.resolve()
      await expect(inner.getByText(firstHistory.posting_id, { exact: true })).toHaveCount(1)
      if (reduced) {
        const ready = await readHistoryMotion(inner)
        expect(ready.count).toBe(0)
        expect(ready.offset - loading).toBeGreaterThan(10)
      } else {
        await expect.poll(async () => (await readHistoryMotion(inner)).count).toBeGreaterThan(0)
        const { frames: [start, midpoint, end] } = await readHistoryMotion(inner, true)
        expect(start).toBeCloseTo(loading, 0)
        expect(midpoint - start).toBeGreaterThan(5)
        expect(end - midpoint).toBeGreaterThan(5)
        await expect(inner.locator('dl.information-reveal > div').first()).toHaveCSS('opacity', '1')
        await page.screenshot({ path: testInfo.outputPath('history-growth-midframe.png'), animations: 'allow' })
        await finishHistoryMotion(inner)
      }
      await expectHistory(inner, firstHistory)
      await expect(inner.locator('dl dt')).toHaveText([
        'Observation date', 'Publication date', 'Source', 'Source record',
        'Original posting', 'Posting ID', 'Observation reference',
      ])
      const rowMotion = await inner.locator('dl.information-reveal > div').evaluateAll(rows => rows.map(row => {
        const style = getComputedStyle(row)
        return { name: style.animationName, delay: Number.parseFloat(style.animationDelay) }
      }))
      expect(rowMotion.map(row => row.name)).toEqual(Array(7).fill(reduced ? 'none' : 'information-enter'))
      if (!reduced) {
        for (let index = 1; index < rowMotion.length; index += 1) {
          expect(rowMotion[index].delay).toBeGreaterThan(rowMotion[index - 1].delay)
        }
      }
      await summary.focus()
      for (const linkName of [publisher, 'Open source record', 'Open original posting']) {
        await page.keyboard.press('Tab')
        await expect(inner.getByRole('link', { name: linkName, exact: true })).toBeFocused()
      }
      await page.keyboard.press('Tab')
      await expect(sourceChecks).toBeFocused()

      const expanded = (await readHistoryMotion(inner)).offset
      await page.addStyleTag({ content: '.posting-card-market-history { --motion-information-duration: 1200ms; }' })
      await summary.press('Enter')
      await expect(inner).not.toHaveAttribute('open', '')
      if (reduced) {
        const settled = await readHistoryMotion(inner)
        expect(settled.count).toBe(0)
        expect(settled.offset).toBeCloseTo(closed, 0)
      } else {
        // Chromium's animation list omits native ::details-content transitions.
        const distance = expanded - closed
        expect(distance).toBeGreaterThan(20)
        await expect.poll(async () => {
          const { offset } = await readHistoryMotion(inner)
          const remaining = (offset - closed) / distance
          return remaining > 0.25 && remaining < 0.75
        }, { intervals: [16] }).toBe(true)
        await page.screenshot({ path: testInfo.outputPath('history-collapse-midframe.png'), animations: 'allow' })
        await expect.poll(async () => (await readHistoryMotion(inner)).offset).toBeCloseTo(closed, 0)
      }
      await expect(summary).toBeFocused()
      expect(reads(historyPath(first))).toBe(1)
      expect(unexpected).toEqual([])
      expect(diagnostics).toEqual([])
    } finally {
      held.resolve()
    }
  })
}
