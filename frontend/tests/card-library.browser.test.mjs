import { expect, test } from '@playwright/test'
import { answerAppSettings, openStartPage } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const API = 'http://127.0.0.1:8000'
const LIST_PATH = '/posting/card'
const A_KEY = 'a0000000-0000-4000-8000-000000000051'
const B_KEY = 'a0000000-0000-4000-8000-000000000052'
const A_IMPORT = 'a0000000-0000-4000-8000-000000000053'
const B_IMPORT = 'a0000000-0000-4000-8000-000000000054'
const A_CURRENT = 'Korrigiertes Praktikum in der barrierefreien Fahrgastinformation und Verkehrsplanung (DEMO)'
const B_CURRENT = 'Werkstudent (m/w/d) für Marktkommunikation und Netzentgeltabrechnung in der Energiewirtschaft (DEMO)'
const A_ORIGINAL = 'Ursprüngliches Praktikum für Fahrgastzählungen und regionale Nahverkehrsplanung (DEMO)'
const A_PATH = `${LIST_PATH}/${A_KEY}`
const B_PATH = `${LIST_PATH}/${B_KEY}`
const ORIGINAL_PATH = `${A_PATH}/original`
const SOURCE_URL = 'https://stellenbeispiel.invalid/stellen/praktikum-nahverkehr?quelle=campus'

function savedCard(cardKey, importKey, title) {
  const { details } = postingFixture(importKey, title, { kind: 'text', text: title, source_url: null })
  return {
    card_key: cardKey, import_key: importKey, schema_version: 1, revision: 0, created_at: '2026-11-27T10:00:00Z',
    posting: details, posting_alias: null, user_notes: null, tags: [],
  }
}

async function openCardLibrary({ page, context, baseURL }, routes, initialPage = 'Card library') {
  const calls = []
  const unexpected = []
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const key = `${request.method()} ${url.pathname}`
    if (url.origin === API && Object.hasOwn(routes, key)) {
      calls.push(key)
      await routes[key](route, request)
      return
    }
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
      await route.continue()
      return
    }
    unexpected.push(`${request.method()} ${request.url()}`)
    await route.abort('blockedbyclient')
  })
  await answerAppSettings(context)
  await context.routeWebSocket('**/*', (socket) => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') {
      socket.connectToServer()
      return
    }
    unexpected.push(`WebSocket ${socket.url()}`)
    socket.close()
  })
  if (initialPage === 'Home') await page.goto('/')
  else await openStartPage(page, initialPage)
  return { calls, unexpected }
}

for (const { width, locale, retry, failed, count, original, market, observe, related, nextLocale, nextObserved, labels } of [
  {
    width: 1440, locale: 'de', market: 'Arbeitsmarkt',
    retry: 'Gespeicherte Stellen erneut laden', failed: 'Gespeicherte Stellen konnten nicht geladen werden.',
    count: '1 gespeicherte Stelle', original: 'Erste Kartenversion anzeigen',
    observe: 'Beobachtete Stellen ansehen', related: 'Ähnliche gespeicherte Stellen',
    nextLocale: 'zh-CN', nextObserved: '浏览观察岗位',
    labels: { details: 'Details ansehen', at: 'bei', close: 'Schließen', edit: 'Stellenkarte bearbeiten',
      info: 'Angaben zur Anzeige', source: 'Quelle des Imports', application: 'Bewerbung', documents: 'Erforderliche Unterlagen',
      vacation: '30 Tage pro Jahr', originalObservation: 'Ursprüngliche Arbeitsmarktbeobachtung', sourceChecks: 'Quellenprüfungen' },
  },
  {
    width: 900, locale: 'fr', market: 'Marché',
    retry: 'Recharger les offres enregistrées', failed: 'Impossible de charger les offres enregistrées.',
    count: '1 offre enregistrée', original: 'Voir la première version de la fiche',
    observe: 'Explorer les offres observées', related: 'Offres enregistrées similaires',
    nextLocale: 'en', nextObserved: 'Explore observed jobs',
    labels: { details: 'Voir la fiche', at: 'chez', close: 'Fermer', edit: 'Modifier la fiche',
      info: 'Informations sur l’annonce', source: 'Source de l’import', application: 'Candidature', documents: 'Pièces à fournir',
      vacation: '30 jours par an', originalObservation: 'Observation initiale du marché', sourceChecks: 'Vérifications de la source' },
  },
]) {
  test(`Job pages localize saved card reading and Market navigation at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const company = 'Fiktives Verkehrsunternehmen'
    const card = savedCard(A_KEY, A_IMPORT, A_CURRENT)
    card.posting.identity.company_name = { origin: 'source', value: company }
    card.posting.compensation.vacation_days = { origin: 'source', value: 30 }
    const initialCard = structuredClone(card)
    initialCard.posting.identity.position_title.value = A_ORIGINAL
    let reads = 0
    const { unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => ++reads === 1 ? route.fulfill({ status: 503 }) : route.fulfill({ json: [card] }),
      [`GET ${A_PATH}`]: route => route.fulfill({ json: card }),
      [`GET ${A_PATH}/source-receipt`]: route => route.fulfill({ json: { kind: 'url', submitted_at: card.created_at, source_url: SOURCE_URL } }),
      [`GET ${ORIGINAL_PATH}`]: route => route.fulfill({ json: initialCard }),
    })
    const language = page.locator('.app-shell__language')
    await language.selectOption(locale)
    const main = page.getByRole('main')
    await expect(main.getByRole('alert')).toHaveText(failed)
    await main.getByRole('button', { name: retry, exact: true }).press('Enter')
    await expect(main.getByRole('status')).toHaveText(count)
    await expect(main.getByText(company, { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('localized-library.png'), animations: 'disabled' })

    const opener = main.getByRole('button', { name: `${labels.details}: ${A_CURRENT} ${labels.at} ${company}`, exact: true })
    await opener.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: A_CURRENT, exact: true })).toBeVisible()
    await expect(dialog.locator('.posting-card-details__company')).toHaveText(company)
    await expect(dialog.getByRole('button', { name: labels.close, exact: true })).toBeVisible()
    const edit = dialog.getByRole('button', { name: labels.edit, exact: true })
    await expect(edit).toBeVisible()
    await expect(dialog.getByRole('button', { name: labels.info, exact: true })).toBeVisible()
    await expect(dialog.getByRole('heading', { name: labels.application, exact: true })).toBeVisible()
    await expect(dialog.getByRole('heading', { name: labels.documents, exact: true })).toBeVisible()
    const vacation = dialog.locator('.posting-card-vacation')
    await expect(vacation).toHaveText(labels.vacation, { useInnerText: true })
    const sourceSummary = dialog.getByText(labels.source, { exact: true })
    const source = sourceSummary.locator('..')
    await sourceSummary.press('Enter')
    await expect(source.getByRole('link', { name: SOURCE_URL, exact: true })).toHaveAttribute('href', SOURCE_URL)
    await expect(source.getByText(labels.originalObservation, { exact: true })).toBeVisible()
    await expect(source.getByText(labels.sourceChecks, { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('localized-saved-card.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()

    const originalTrigger = main.getByRole('button', { name: `${original}: ${A_CURRENT}`, exact: true })
    await originalTrigger.press('Enter')
    await expect(dialog.getByRole('heading', { name: A_ORIGINAL, exact: true })).toBeVisible()
    await expect(vacation).toHaveText(labels.vacation, { useInnerText: true })
    await expect(edit).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(originalTrigger).toBeFocused()
    await page.locator('.app-shell__navigation').getByRole('button', { name: market, exact: true }).press('Enter')
    await expect(main.locator('summary').filter({ hasText: observe })).toBeVisible()
    await expect(main.getByRole('heading', { name: related, exact: true })).toBeVisible()
    await expect(main.locator('option').filter({ hasText: A_CURRENT })).toHaveCount(1)
    await page.screenshot({ path: testInfo.outputPath('localized-market.png'), animations: 'disabled' })
    await language.selectOption(nextLocale)
    await expect(main.locator('summary').filter({ hasText: nextObserved })).toBeVisible()
    expect(unexpected).toEqual([])
  })
}

for (const { width, locale, details, at, editLabel, titleLabel, dayLabel, saveLabel, dismiss, error, info, cancel } of [
  { width: 1440, locale: 'de', details: 'Details ansehen', at: 'bei', editLabel: 'Stellenkarte bearbeiten',
    titleLabel: 'Stellentitel', dayLabel: 'Tag der Bewerbungsfrist', saveLabel: 'Speichern',
    dismiss: 'Fehlermeldung schließen', error: 'Prüfe Jahr, Monat und Tag der Bewerbungsfrist.',
    info: 'Angaben zur Anzeige', cancel: 'Bearbeitung abbrechen' },
  { width: 900, locale: 'fr', details: 'Voir la fiche', at: 'chez', editLabel: 'Modifier la fiche',
    titleLabel: 'Intitulé du poste', dayLabel: 'Jour de la date limite de candidature', saveLabel: 'Enregistrer',
    dismiss: 'Fermer le message d’erreur', error: 'Vérifiez l’année, le mois et le jour de la date limite de candidature.',
    info: 'Informations sur l’annonce', cancel: 'Annuler la modification' },
]) {
  test(`Editing a saved job localizes deadline correction in ${locale} at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const company = 'Fiktive Mobilité GmbH'
    const notes = 'Rückfragen → 请保留原文'
    const correctedTitle = 'Verkehrsplanung · Mobilité · 公共交通 (DEMO)'
    const card = savedCard(A_KEY, A_IMPORT, A_CURRENT)
    card.posting.identity.company_name = { origin: 'source', value: company }
    card.posting.identity.canonical_posting_url = { origin: 'source', value: SOURCE_URL }
    card.posting.application_instructions.application_deadline = { origin: 'source', value: '2026-12-08' }
    card.user_notes = notes
    const patches = []
    const { unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [card] }),
      [`GET ${A_PATH}`]: route => route.fulfill({ json: card }),
      [`PATCH ${A_PATH}`]: (route, request) => {
        const submitted = request.postDataJSON()
        patches.push(submitted)
        card.revision += 1
        card.posting.identity.position_title = { origin: 'user_defined', value: submitted.position_title }
        card.posting.application_instructions.application_deadline = { origin: 'user_defined', value: submitted.application_deadline }
        return route.fulfill({ json: card })
      },
    })
    await page.locator('.app-shell__language').selectOption(locale)
    await page.getByRole('button', { name: `${details}: ${A_CURRENT} ${at} ${company}`, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    const edit = dialog.getByRole('button', { name: editLabel, exact: true })
    const title = dialog.getByRole('textbox', { name: titleLabel, exact: true })
    const day = dialog.getByRole('textbox', { name: dayLabel, exact: true })
    const save = dialog.getByRole('button', { name: saveLabel, exact: true })
    await edit.press('Enter')
    await title.fill(correctedTitle)
    await day.fill('99')
    await save.press('Enter')
    await expect(dialog.getByRole('alert')).toContainText(error)
    await expect(title).toHaveValue(correctedTitle)
    await expect(day).toHaveValue('99')
    expect(patches).toHaveLength(0)
    await dialog.getByRole('button', { name: dismiss, exact: true }).press('Enter')
    await day.fill('09')
    await save.press('Enter')
    await expect(edit).toBeVisible()
    await expect(dialog.getByRole('heading', { name: correctedTitle, exact: true })).toBeVisible()
    await expect(dialog.locator('.posting-card-details__company')).toHaveText(company)
    await expect(dialog.getByText(notes, { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: info, exact: true }).press('Enter')
    await expect(dialog.getByRole('link', { name: SOURCE_URL, exact: true })).toHaveAttribute('href', SOURCE_URL)
    await edit.press('Enter')
    await expect(day).toHaveValue('09')
    await title.fill('Ungespeichert')
    await dialog.getByRole('button', { name: cancel, exact: true }).press('Enter')
    await expect(edit).toBeFocused()
    await expect(dialog.getByRole('heading', { name: correctedTitle, exact: true })).toBeVisible()
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({ changed_fields: ['position_title', 'application_deadline'],
      position_title: correctedTitle, application_deadline: '2026-12-09', company_name: company,
      canonical_posting_url: SOURCE_URL, user_notes: notes })
    expect(unexpected).toEqual([])
  })
}

test('Keeping a company industry in French returns keyboard focus to its delete button', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const industry = 'ÖPNV · mobilité · 公共交通'
  const card = savedCard(A_KEY, A_IMPORT, 'Offre synthétique')
  card.posting.identity.company_name = { origin: 'source', value: 'Atelier 王' }
  card.posting.company.industry_tags = [{ origin: 'source', value: industry }]
  const { unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [card] }),
    [`GET ${A_PATH}`]: route => route.fulfill({ json: card }),
  })
  await page.locator('.app-shell__language').selectOption('fr')
  await page.getByRole('button', { name: 'Voir la fiche: Offre synthétique chez Atelier 王', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Modifier la fiche', exact: true }).press('Enter')
  const remove = dialog.getByRole('button', { name: 'Supprimer le secteur 1', exact: true })
  await remove.press('Enter')
  const confirmation = dialog.getByRole('group', { name: `Supprimer « ${industry} » ?`, exact: true })
  await page.keyboard.press('Tab')
  await expect(confirmation.getByRole('button', { name: 'Conserver', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(remove).toBeFocused()
  await expect(dialog.getByRole('textbox', { name: 'Secteur 1', exact: true })).toHaveValue(industry)
  expect(unexpected).toEqual([])
})

test('French application lists keep their original text and restore keyboard focus', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const listings = [
    ['required_documents', 'Zeugnis · attestation · 证书', 'Pièce à fournir 1', 'Supprimer la pièce à fournir 1', 'Supprimer cette pièce à fournir ?'],
    ['special_instructions', 'Betreff · mobilité · 公共交通', 'Consigne particulière 1', 'Supprimer la consigne particulière 1', 'Supprimer cette consigne particulière ?'],
  ]
  const card = savedCard(A_KEY, A_IMPORT, 'Offre synthétique')
  card.posting.identity.company_name = { origin: 'source', value: 'Atelier 王' }
  for (const [key, value] of listings) card.posting.application_instructions[key] = [{ origin: 'source', value }]
  const { unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [card] }),
    [`GET ${A_PATH}`]: route => route.fulfill({ json: card }),
  })
  await page.locator('.app-shell__language').selectOption('fr')
  await page.getByRole('button', { name: 'Voir la fiche: Offre synthétique chez Atelier 王', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Modifier la fiche', exact: true }).press('Enter')
  for (const [, value, label, deleteLabel, prompt] of listings) {
    const remove = dialog.getByRole('button', { name: deleteLabel, exact: true })
    await remove.press('Enter')
    const confirmation = dialog.getByRole('group', { name: prompt, exact: true })
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(confirmation.getByRole('button', { name: 'Conserver', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(remove).toBeFocused()
    await expect(confirmation).toHaveCount(0)
    await expect(dialog.getByRole('textbox', { name: label, exact: true })).toHaveValue(value)
  }
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R009-01 Card library uses visible saved titles at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.clock.setFixedTime(new Date('2026-12-03T12:00:00Z'))
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const aliases = [null, '', '  ', '\u200b', 'Meine Wahl für das Wintersemester (DEMO)', '\u200b']
    const company = 'Verkehrsverbund für nachhaltige Mobilität (DEMO)'
    const titles = [
      A_CURRENT, B_CURRENT, 'Werkstudentin für örtliche Fahrgastinformation (DEMO)',
      'Praktikum für die Nahverkehrsentwicklung im Rheinland (DEMO)',
      'Werkstudentin für kommunale Schienenverkehrsentwicklung (DEMO)', 'Unknown position',
    ]
    const locations = ['Berlin', 'Dresden', 'Köln', 'Bremen', 'Hamburg', 'Bonn']
    const key = id => `a0000000-0000-4000-8000-${String(id).padStart(12, '0')}`
    const cards = aliases.map((alias, i) => {
      const card = savedCard(key(71 + i), key(91 + i), titles[i])
      card.posting_alias = alias
      card.posting.identity.company_name = { origin: 'source', value: company }
      card.posting.work_conditions.primary_address = { origin: 'source', value: locations[i] }
      if (i === 5) card.posting.identity.position_title.value = '\u200b  '
      return card
    })
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', msg => { if (['warning', 'error'].includes(msg.type())) diagnostics.push(msg.text()) })
    const chosen = cards[3]
    const unknown = cards[5]
    chosen.posting.application_instructions.application_deadline = { origin: 'source', value: '2026-11-17' }
    chosen.posting.work_conditions.weekly_hours = { origin: 'source', minimum: 0, maximum: 0 }
    unknown.posting.application_instructions.application_deadline = { origin: 'source', value: '2026-12-03' }
    unknown.posting.work_conditions.weekly_hours = { origin: 'user_defined', minimum: 0, maximum: 0 }
    const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => route.fulfill({ json: cards }),
      [`GET ${LIST_PATH}/${chosen.card_key}`]: route => route.fulfill({ json: chosen }),
      [`GET ${LIST_PATH}/${unknown.card_key}`]: route => route.fulfill({ json: unknown }),
    })
    const rows = page.getByRole('main').getByRole('listitem')
    await expect(rows).toHaveCount(cards.length)
    await rows.nth(3).scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('saved-card-row-titles.png'), animations: 'disabled' })
    const expectedTitles = [...titles]
    expectedTitles[4] = aliases[4]
    await expect(rows.locator('.card-library__title')).toHaveText(expectedTitles)
    for (const [index, title] of expectedTitles.entries()) {
      const row = rows.nth(index)
      await expect(row.getByRole('button', { name: `View details: ${title} at ${company}`, exact: true })).toBeVisible()
      await expect(row.getByRole('button', { name: `View first card version: ${title}`, exact: true })).toBeVisible()
      await expect(row.getByText(locations[index], { exact: true })).toBeVisible()
    }
    const opener = rows.nth(3).getByRole('button', { name: `View details: ${titles[3]} at ${company}`, exact: true })
    await opener.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: titles[3], exact: true })).toBeVisible()
    const quickFacts = dialog.locator('.posting-card-quick-facts')
    const applicationDeadline = dialog.locator('.posting-card-application-facts__field--applicationDeadline')
    await expect(quickFacts.locator('time')).toHaveText('17 Nov 2026')
    await expect(dialog.locator('.posting-card-details__created-at time')).toHaveText(
      new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(chosen.created_at)))
    await expect(quickFacts).toContainText('Passed')
    await expect(applicationDeadline.locator('dd')).toHaveText('Passed · 17 Nov 2026')
    await expect(quickFacts.getByText('Weekly hours', { exact: true })).toHaveCount(0)
    await expect(dialog.getByText('Department', { exact: true }).locator('..').locator('dd')).toHaveText('—')
    await expect(dialog.getByText('Contract type', { exact: true }).locator('..').locator('dd')).toHaveText('—')
    await page.screenshot({ path: testInfo.outputPath('trustworthy-saved-card.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)
    await expect(opener).toBeFocused()
    await rows.nth(5).getByRole('button', { name: `View details: Unknown position at ${company}`, exact: true }).press('Enter')
    await expect(dialog.getByRole('heading', { name: 'Unknown Position', exact: true })).toBeVisible()
    await expect(quickFacts.getByText('0 hours/week', { exact: true })).toBeVisible()
    await expect(applicationDeadline.locator('dd')).toHaveText('3 Dec 2026')
    expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${LIST_PATH}/${chosen.card_key}`, `GET ${LIST_PATH}/${unknown.card_key}`])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R051-11 distinguishes identical saved job titles by confirmed address and Card ID at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const company = 'Verkehrsverbund für nachhaltige Mobilität (DEMO)'
    const berlin = 'Alexanderplatz 1, 10178 Berlin, Deutschland'
    const dresden = 'Wiener Platz 4, 01069 Dresden, Deutschland'
    const collocatedKey = 'a0000000-0000-4000-8000-000000000055'
    const matched = [
      [A_KEY, A_IMPORT, berlin, 'Erster Berliner Standort (DEMO)'],
      [B_KEY, B_IMPORT, dresden, 'Exakt diese Dresdner Stelle (DEMO)'],
      [collocatedKey, 'a0000000-0000-4000-8000-000000000056', berlin, 'Zweite Berliner Stelle (DEMO)'],
    ].map(([key, importKey, address, note]) => {
      const card = savedCard(key, importKey, A_CURRENT)
      card.posting.identity.company_name = { origin: 'source', value: company }
      card.posting.work_conditions.primary_address = { origin: 'source', value: address }
      card.user_notes = note
      return card
    })
    const unique = savedCard('a0000000-0000-4000-8000-000000000057', A_IMPORT, B_CURRENT)
    const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [...matched, unique] }),
      [`GET ${B_PATH}`]: route => route.fulfill({ json: matched[1] }),
    })
    const saved = page.getByRole('region', { name: 'Saved jobs' })
    const rows = saved.getByRole('listitem')
    await expect(rows).toHaveCount(4)
    const distinctions = [`${berlin} · Card ID: ${A_KEY.slice(-8)}`, dresden, `${berlin} · Card ID: ${collocatedKey.slice(-8)}`]
    for (const [index, distinction] of distinctions.entries()) {
      const row = rows.nth(index)
      for (const action of ['View details', 'View first card version', 'Delete']) {
        const name = `${action}: ${A_CURRENT} at ${company} · ${distinction}`
        await expect(row.getByRole('button', { name, exact: true })).toBeVisible()
      }
    }
    await expect(rows.nth(3).getByRole('button', { name: `View details: ${B_CURRENT} at Unknown company`, exact: true })).toBeVisible()
    await expect(rows.nth(3).getByRole('button', { name: `View first card version: ${B_CURRENT}`, exact: true })).toBeVisible()
    const opener = saved.getByRole('button', { name: `View details: ${A_CURRENT} at ${company} · ${dresden}`, exact: true })
    await opener.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText(matched[1].user_notes, { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
    expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${B_PATH}`])
    expect(unexpected).toEqual([])
  })
}

for (const { width, action, regionName, formName, field, cancel } of [
  { width: 1440, action: 'Plan follow-up', regionName: 'Upcoming', formName: 'Add event', field: 'Event title', cancel: 'Cancel editing' },
  { width: 900, action: 'Record application', regionName: 'Your search', formName: 'Record application', field: 'Application date', cancel: 'Cancel' },
]) {
  test(`Card library opens a linked Home draft through ${action} at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.clock.setFixedTime(new Date('2026-11-27T12:00:00Z'))
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const currentTitle = 'Aktualisiertes Praktikum für barrierefreie Verkehrsplanung im regionalen Schienenverkehr (DEMO)'
    const editedTitle = `${currentTitle} – überarbeitet`
    const savedTitle = editedTitle
    const savedCompany = 'Verkehrsforschungsgesellschaft für nachhaltige Mobilität im Rheinland (DEMO)'
    const listed = savedCard(A_KEY, A_IMPORT, A_CURRENT)
    const current = savedCard(A_KEY, A_IMPORT, currentTitle)
    const original = savedCard(A_KEY, A_IMPORT, A_ORIGINAL)
    const updated = savedCard(A_KEY, A_IMPORT, savedTitle)
    updated.revision = current.revision + 1
    updated.posting.identity.company_name = { value: savedCompany, origin: 'source' }
    const patches = []
    const diagnostics = []
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text()) })
    const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [listed] }),
      [`GET ${A_PATH}`]: route => route.fulfill({ json: current }),
      [`GET ${ORIGINAL_PATH}`]: route => route.fulfill({ json: original }),
      [`PATCH ${A_PATH}`]: (route, request) => {
        patches.push(request.postDataJSON())
        return route.fulfill({ json: updated })
      },
      'GET /settings': route => route.fulfill({ json: { user: { display_name: 'Demo Student' }, ai: { providers: [], tasks: [] } } }),
      'GET /home/overview': route => route.fulfill({ json: {
        today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
        upcoming: { tasks: [], events: [] }, your_search: { active: 0, awaiting_reply: 0, interviews: 0 },
        applications: [], recent_jobs: [], recent_activity: [],
        ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
      } }),
      'GET /home/activity': route => route.fulfill({ json: { events: [], recording_started_at: null } }),
    })

    const dialog = page.getByRole('dialog')
    const followUp = dialog.getByRole('button', { name: 'Plan follow-up', exact: true })
    const recordApplication = dialog.getByRole('button', { name: 'Record application', exact: true })
    await page.getByRole('button', { name: `View first card version: ${A_CURRENT}`, exact: true }).press('Enter')
    await expect(dialog.getByRole('heading', { name: A_ORIGINAL, exact: true })).toBeVisible()
    await expect(followUp).toHaveCount(0)
    await expect(recordApplication).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)

    await page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true }).press('Enter')
    await expect(dialog.getByRole('heading', { name: currentTitle, exact: true })).toBeVisible()
    await expect(followUp).toBeVisible()
    await expect(recordApplication).toBeVisible()
    await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    await expect(followUp).toHaveCount(0)
    await expect(recordApplication).toHaveCount(0)
    await dialog.getByRole('textbox', { name: 'Position title', exact: true }).fill(editedTitle)
    await dialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
    await expect(dialog.getByRole('heading', { name: savedTitle, exact: true })).toBeVisible()
    await expect(followUp).toBeVisible()
    await expect(recordApplication).toBeVisible()
    expect(patches).toEqual([expect.objectContaining({ position_title: editedTitle })])
    await page.screenshot({ path: testInfo.outputPath('current-card-actions.png'), animations: 'disabled' })

    await dialog.getByRole('button', { name: action, exact: true }).press('Enter')
    await expect(dialog).toHaveCount(0)
    const section = page.getByRole('region', { name: regionName, exact: true })
    const draft = section.getByRole('form', { name: formName, exact: true })
    await expect(draft.getByLabel(field, { exact: true })).toBeFocused()
    const selectedJob = draft.getByText(/Selected job:/)
    await expect(selectedJob).toContainText(savedTitle)
    await expect(selectedJob).toContainText(savedCompany)
    if (action === 'Plan follow-up') {
      await expect(draft.getByLabel('Event title', { exact: true })).toHaveValue('Follow up')
      await expect(draft.getByRole('combobox', { name: 'Event type', exact: true })).toHaveValue('other')
      await expect(draft.getByLabel('Starts (local time)', { exact: true })).toHaveValue('')
    } else {
      await expect(draft.getByLabel('Application date', { exact: true })).toHaveValue('')
      await expect(draft.getByRole('combobox', { name: 'Job', exact: true })).toHaveCount(0)
    }
    await draft.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('linked-home-draft.png'), animations: 'disabled' })
    await draft.getByRole('button', { name: cancel, exact: true }).press('Enter')
    await expect(draft).toHaveCount(0)
    await expect(section.getByRole('heading', { name: regionName, exact: true })).toBeFocused()
    expect(calls.filter(call => call.includes('/posting/'))).toEqual([
      `GET ${LIST_PATH}`, `GET ${ORIGINAL_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`,
    ])
    expect(calls.filter(call => !call.startsWith('GET '))).toEqual([`PATCH ${A_PATH}`])
    expect(unexpected).toEqual([])
    expect(diagnostics).toEqual([])
  })
}

test('Card library keeps saved Card actions unavailable after a Card save returns 404', async ({ page, context, baseURL }) => {
  const card = savedCard(A_KEY, A_IMPORT, A_CURRENT)
  const survivor = savedCard(B_KEY, B_IMPORT, B_CURRENT)
  const draftTitle = `${A_CURRENT} – Entwurf`
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [card, survivor] }),
    [`GET ${A_PATH}`]: route => route.fulfill({ json: card }),
    [`PATCH ${A_PATH}`]: route => route.fulfill({ status: 404, json: { detail: 'Posting card not found' } }),
  })

  const opener = page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true })
  const dialog = page.getByRole('dialog')
  const followUp = dialog.getByRole('button', { name: 'Plan follow-up', exact: true })
  const recordApplication = dialog.getByRole('button', { name: 'Record application', exact: true })
  const viewActivity = dialog.getByRole('button', { name: 'View activity', exact: true })
  await opener.press('Enter')
  await expect(followUp).toBeVisible()
  await expect(recordApplication).toBeVisible()
  await expect(viewActivity).toBeVisible()
  await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
  const title = dialog.getByRole('textbox', { name: 'Position title', exact: true })
  await title.fill(draftTitle)
  await dialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByRole('button', { name: 'Dismiss save error', exact: true }).press('Enter')
  await expect(title).toHaveValue(draftTitle)
  await expect(title).toBeEditable()
  await dialog.getByRole('button', { name: 'Cancel editing', exact: true }).press('Enter')
  await expect(dialog).toBeVisible()
  await expect(title).toHaveCount(0)
  await expect(followUp).toHaveCount(0)
  await expect(recordApplication).toHaveCount(0)
  await expect(viewActivity).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Saved jobs', exact: true })).toBeFocused()
  await expect(opener).toHaveCount(0)
  await expect(page.getByRole('button', { name: `View first card version: ${A_CURRENT}`, exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: `View details: ${B_CURRENT} at Unknown company`, exact: true })).toBeVisible()
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`])
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`Card library preserves the freshly saved title in a notes-only edit at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const freshTitle = 'Aktualisiertes Praktikum für barrierefreie Umsteigeinformationen im regionalen Schienenverkehr (DEMO)'
    const note = 'Bewerbungsunterlagen für das aktualisierte Praktikum zusammenstellen. (DEMO)'
    const staleCard = savedCard(A_KEY, A_IMPORT, A_CURRENT)
    const freshCard = savedCard(A_KEY, A_IMPORT, freshTitle)
    const patches = []
    const browserErrors = []
    page.on('pageerror', error => browserErrors.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error') browserErrors.push(message.text())
    })
    const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [staleCard] }),
      [`GET ${A_PATH}`]: route => route.fulfill({ json: freshCard }),
      [`PATCH ${A_PATH}`]: (route, request) => {
        const patch = request.postDataJSON()
        patches.push(patch)
        const saved = savedCard(A_KEY, A_IMPORT, patch.position_title)
        saved.user_notes = patch.user_notes
        return route.fulfill({ json: saved })
      },
    })

    await page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    const edit = dialog.getByRole('button', { name: 'Edit card', exact: true })
    await edit.press('Enter')
    const editorTitle = await dialog.getByRole('textbox', { name: 'Position title', exact: true }).inputValue()
    await dialog.getByRole('textbox', { name: 'Notes', exact: true }).fill(note)
    await page.screenshot({ path: testInfo.outputPath('fresh-title-notes-editor.png') })
    await dialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
    await expect(edit).toBeVisible()
    expect(patches).toEqual([expect.objectContaining({ position_title: freshTitle, user_notes: note })])
    expect(editorTitle).toBe(freshTitle)
    await expect(dialog.getByRole('heading', { name: freshTitle, exact: true })).toBeVisible()
    await expect(dialog.getByText(note, { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('button', { name: `View details: ${freshTitle} at Unknown company`, exact: true })).toBeVisible()
    expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`])
    expect(unexpected).toEqual([])
    expect(browserErrors).toEqual([])
  })
}

test('Card library opens only the latest requested current Card', async ({ page, context, baseURL }) => {
  const gate = Promise.withResolvers()
  const lateResponseSent = Promise.withResolvers()
  const cardA = savedCard(A_KEY, A_IMPORT, A_CURRENT)
  const cardB = savedCard(B_KEY, B_IMPORT, B_CURRENT)
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [cardA, cardB] }),
    [`GET ${A_PATH}`]: async (route) => {
      try {
        await gate.promise
        await route.fulfill({ json: cardA })
      } finally {
        lateResponseSent.resolve()
      }
    },
    [`GET ${B_PATH}`]: route => route.fulfill({ json: cardB }),
  })

  const openA = page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true })
  const openB = page.getByRole('button', { name: `View details: ${B_CURRENT} at Unknown company`, exact: true })
  const dialog = page.getByRole('dialog')
  try {
    await openA.press('Enter')
    await expect(page.getByText('Opening saved card…', { exact: true })).toBeVisible()
    await expect(openA).toBeFocused()
    await expect(openA).toBeDisabled()
    await expect(dialog).toHaveCount(0)
    await page.keyboard.press('Enter')
    await expect.poll(() => calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`])
    await openB.press('Enter')
    await expect(dialog.getByRole('heading', { name: B_CURRENT, exact: true })).toBeVisible()
  } finally {
    gate.resolve()
  }
  await lateResponseSent.promise
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(dialog.getByRole('heading', { name: B_CURRENT, exact: true })).toBeVisible()
  await expect(dialog.getByRole('heading', { name: A_CURRENT, exact: true })).toHaveCount(0)
  await expect(page.getByRole('alert', { includeHidden: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(openB).toBeFocused()
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `GET ${B_PATH}`])
  expect(unexpected).toEqual([])
})

test('Card library retries a transient current read failure without opening the cached row', async ({ page, context, baseURL }, testInfo) => {
  const card = savedCard(A_KEY, A_IMPORT, A_CURRENT)
  const freshTitle = 'Überarbeitetes Praktikum für Fahrgastinformation und regionale Nahverkehrsplanung (DEMO)'
  const freshCard = savedCard(A_KEY, A_IMPORT, freshTitle)
  let reads = 0
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [card] }),
    [`GET ${A_PATH}`]: route => ++reads === 1
      ? route.fulfill({ status: 503, json: { detail: 'Synthetic unavailable Card detail' } })
      : route.fulfill({ json: freshCard }),
  })

  const open = page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true })
  const dialog = page.getByRole('dialog')
  await open.press('Enter')
  await expect(page.getByRole('alert')).toHaveText('Could not open the saved card. Try again.')
  await expect(open).toBeFocused()
  await expect(dialog).toHaveCount(0)
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`])
  await page.screenshot({ path: testInfo.outputPath('current-read-failed.png') })
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('heading', { name: freshTitle, exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeEnabled()
  await expect(page.getByRole('alert', { includeHidden: true })).toHaveCount(0)
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `GET ${A_PATH}`])
  expect(unexpected).toEqual([])
})

test('Card library removes a missing current Card even if a stale refresh returns later', async ({ page, context, baseURL }) => {
  const cardA = savedCard(A_KEY, A_IMPORT, A_CURRENT)
  const cardB = savedCard(B_KEY, B_IMPORT, B_CURRENT)
  const refreshGate = Promise.withResolvers()
  let listReads = 0
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: async (route) => {
      listReads += 1
      if (listReads === 2) await refreshGate.promise
      await route.fulfill({ json: [cardA, cardB] })
    },
    [`GET ${A_PATH}`]: route => route.fulfill({ status: 404, json: { detail: 'Posting card not found' } }),
  })

  const openA = page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true })
  const openB = page.getByRole('button', { name: `View details: ${B_CURRENT} at Unknown company`, exact: true })
  try {
    await expect(openA).toBeVisible()
    await page.getByRole('button', { name: 'Refresh card library', exact: true }).press('Enter')
    await expect.poll(() => listReads).toBe(2)
    await openA.press('Enter')
    await expect(page.getByRole('alert')).toHaveText('This card is no longer available.')
    await expect(openA).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Saved jobs', exact: true })).toBeFocused()
  } finally {
    refreshGate.resolve()
  }
  await expect(page.getByRole('status')).toHaveText('1 saved job')
  await expect(openA).toHaveCount(0)
  await expect(openB).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Saved jobs', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(openB).toBeFocused()
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${LIST_PATH}`, `GET ${A_PATH}`])
  expect(unexpected).toEqual([])
})

for (const { outcome, status } of [{ outcome: 'success', status: 200 }, { outcome: 'failure', status: 503 }]) {
  test(`Card library ignores late original Card ${outcome} after opening a current Card`, async ({ page, context, baseURL }) => {
    const gate = Promise.withResolvers()
    const currentA = savedCard(A_KEY, A_IMPORT, A_CURRENT)
    const currentB = savedCard(B_KEY, B_IMPORT, B_CURRENT)
    const originalA = savedCard(A_KEY, A_IMPORT, A_ORIGINAL)
    let originalReads = 0

    const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [currentA, currentB] }),
      [`GET ${B_PATH}`]: route => route.fulfill({ json: currentB }),
      [`GET ${ORIGINAL_PATH}`]: async (route) => {
        originalReads += 1
        if (originalReads === 1) {
          await gate.promise
          if (status !== 200) {
            await route.fulfill({ status, json: { detail: 'Synthetic original read failed' } })
            return
          }
        }
        await route.fulfill({ json: originalA })
      },
    })

    const showOriginalA = page.getByRole('button', { name: `View first card version: ${A_CURRENT}`, exact: true })
    const openCurrentB = page.getByRole('button', { name: `View details: ${B_CURRENT} at Unknown company`, exact: true })
    const dialog = page.getByRole('dialog')
    const edit = dialog.getByRole('button', { name: 'Edit card', exact: true })
    const originalError = page.getByRole('alert', { includeHidden: true })

    let lateResponse
    try {
      await showOriginalA.click()
      await expect.poll(() => originalReads).toBe(1)
      await openCurrentB.click()
      await expect(dialog.getByRole('heading', { name: B_CURRENT, exact: true })).toBeVisible()
      await expect(edit).toBeEnabled()
      lateResponse = page.waitForResponse(`${API}${ORIGINAL_PATH}`)
    } finally {
      gate.resolve()
    }

    const response = await lateResponse
    expect(response.status()).toBe(status)
    expect(await response.finished()).toBeNull()
    // Let the response handler and React render before checking that neither replaced B nor raised an error.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(dialog.getByRole('heading', { name: B_CURRENT, exact: true })).toBeVisible()
    await expect(dialog.getByRole('heading', { name: A_ORIGINAL, exact: true })).toHaveCount(0)
    await expect(edit).toBeEnabled()
    await expect(originalError).toHaveCount(0)

    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await showOriginalA.click()
    await expect(dialog.getByRole('heading', { name: A_ORIGINAL, exact: true })).toBeVisible()
    await expect(edit).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Review match', exact: true })).toHaveCount(0)
    expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${ORIGINAL_PATH}`, `GET ${B_PATH}`, `GET ${ORIGINAL_PATH}`])
    expect(unexpected).toEqual([])
  })
}

for (const { originalKey, status, label } of [
  { originalKey: A_KEY, status: 200, label: 'ignores the deleted Card’s late original' },
  { originalKey: A_KEY, status: 503, label: 'ignores the deleted Card’s late original error' },
  { originalKey: B_KEY, status: 200, label: 'keeps the other Card’s pending original' },
]) {
  test(`Card library ${label} after a confirmed delete`, async ({ page, context, baseURL }) => {
    const gate = Promise.withResolvers()
    const cardA = savedCard(A_KEY, A_IMPORT, A_CURRENT)
    const cardB = savedCard(B_KEY, B_IMPORT, B_CURRENT)
    const originalPath = `${LIST_PATH}/${originalKey}/original`
    const isOriginalA = originalKey === A_KEY
    const headers = { 'Tracer-Card-Edit-Workspace-File': 'a'.repeat(64), 'Access-Control-Expose-Headers': 'Tracer-Card-Edit-Workspace-File' }
    const deletePath = A_PATH + '/workspace-delete'
    let originalReads = 0
    const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => route.fulfill({ headers, json: [cardA, cardB] }),
      [`GET ${originalPath}`]: async (route) => {
        originalReads += 1
        await gate.promise
        const original = isOriginalA ? savedCard(A_KEY, A_IMPORT, A_ORIGINAL) : cardB
        await route.fulfill({ status, headers, json: status === 200 ? original : { detail: 'Synthetic read failure' } })
      },
      [`DELETE ${deletePath}`]: route => route.fulfill({ status: 204, headers }),
    })

    const showOriginal = page.getByRole('button', { name: `View first card version: ${isOriginalA ? A_CURRENT : B_CURRENT}`, exact: true })
    const deleteA = page.getByRole('button', { name: `Delete: ${A_CURRENT}`, exact: true })
    let lateResponse
    try {
      await showOriginal.press('Enter')
      await expect.poll(() => originalReads).toBe(1)
      page.once('dialog', native => native.accept())
      await deleteA.press('Enter')
      await expect(page.getByRole('status')).toHaveText('1 saved job')
      lateResponse = page.waitForResponse(`${API}${originalPath}`)
    } finally {
      gate.resolve()
    }

    const response = await lateResponse
    expect(response.status()).toBe(status)
    expect(await response.finished()).toBeNull()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const dialog = page.getByRole('dialog')
    if (isOriginalA) {
      await expect(dialog).toHaveCount(0)
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.getByRole('button', { name: `View first card version: ${A_CURRENT}`, exact: true })).toHaveCount(0)
    } else {
      await expect(dialog.getByRole('heading', { name: B_CURRENT, exact: true })).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
    }
    expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${originalPath}`, `DELETE ${deletePath}`])
    expect(unexpected).toEqual([])
  })
}

const DRAFT_TITLE = 'Korrigiertes Praktikum für Fahrgastinformation und barrierefreie Verkehrsplanung im Rheinland (DEMO)'
const SERVER_NOTE = 'Serverbestätigte Notiz zur Einarbeitung und Abstimmung mit der Netzleitstelle (DEMO)'

async function submitCardDraft({ page, context, baseURL }, outcome) {
  let current = savedCard(A_KEY, A_IMPORT, A_CURRENT)
  const original = savedCard(A_KEY, A_IMPORT, A_ORIGINAL)
  const saved = savedCard(A_KEY, A_IMPORT, DRAFT_TITLE)
  saved.revision = 1
  saved.posting.identity.position_title.origin = 'user_defined'
  // A value absent from the draft distinguishes adopting the read from rebuilding it locally.
  saved.user_notes = SERVER_NOTE
  const patches = []
  await page.clock.install()
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [current] }),
    [`GET ${A_PATH}`]: route => route.fulfill({ json: current }),
    [`GET ${ORIGINAL_PATH}`]: route => route.fulfill({ json: original }),
    [`PATCH ${A_PATH}`]: async (route, request) => {
      const submitted = request.postDataJSON()
      patches.push(submitted)
      if (patches.length === 1) {
        if (outcome === 'rejected') {
          await route.fulfill({ status: 422, json: { detail: 'Synthetic rejection' } })
          return
        }
        if (outcome === 'committed') current = saved
        await route.abort('failed')
        return
      }
      current = outcome === 'committed'
        ? { ...saved, revision: saved.revision + 1, user_notes: submitted.user_notes }
        : saved
      await route.fulfill({ json: current })
    },
  })
  await page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Edit card', exact: true }).click()
  const title = dialog.getByRole('textbox', { name: 'Position title', exact: true })
  const save = dialog.getByRole('button', { name: 'Save', exact: true })
  await title.fill(DRAFT_TITLE)
  await save.click()
  return { dialog, title, save, calls, patches, unexpected }
}

for (const outcome of ['committed', 'uncommitted']) {
  test(`Card library recovers ${outcome === 'committed' ? 'a committed' : 'an uncommitted'} save after its response is lost`, async ({ page, context, baseURL }) => {
    const { dialog, title, save, calls, patches, unexpected } = await submitCardDraft({ page, context, baseURL }, outcome)
    const read = dialog.getByRole('button', { name: 'Read saved Card', exact: true })
    const useSaved = dialog.getByRole('button', { name: 'Use saved version', exact: true })

    await expect(read).toBeVisible()
    await expect(title).toHaveValue(DRAFT_TITLE)
    await expect(save).toBeDisabled()
    await expect(useSaved).toHaveCount(0)
    await page.clock.fastForward(10_000)
    expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`])
    expect(patches).toHaveLength(1)
    expect(patches[0].position_title).toBe(DRAFT_TITLE)

    await read.focus()
    await page.keyboard.press('Enter')
    if (outcome === 'committed') {
      await expect(useSaved).toBeVisible()
      await expect(title).toHaveValue(DRAFT_TITLE)
      await expect(save).toBeDisabled()
      expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`, `GET ${A_PATH}`])
      await useSaved.focus()
      await page.keyboard.press('Enter')
    } else {
      await expect(save).toBeEnabled()
      await expect(save).toBeFocused()
      await expect(title).toHaveValue(DRAFT_TITLE)
      await page.clock.fastForward(10_000)
      expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`, `GET ${A_PATH}`])
      await page.keyboard.press('Enter')
      await expect.poll(() => patches).toEqual([patches[0], patches[0]])
    }
    await expect(dialog.getByRole('heading', { name: DRAFT_TITLE, exact: true })).toBeVisible()
    await expect(dialog.getByText(SERVER_NOTE, { exact: true })).toBeVisible()
    await expect(title).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeEnabled()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: `View first card version: ${DRAFT_TITLE}`, exact: true }).click()
    await expect(dialog.getByRole('heading', { name: A_ORIGINAL, exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toHaveCount(0)
    const expectedCalls = [`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`, `GET ${A_PATH}`]
    if (outcome === 'uncommitted') expectedCalls.push(`PATCH ${A_PATH}`)
    expect(calls).toEqual([...expectedCalls, `GET ${ORIGINAL_PATH}`])
    expect(unexpected).toEqual([])
  })
}

test('Discarding recovery keeps the verified Card for the next edit', async ({ page, context, baseURL }) => {
  const { dialog, calls, patches, unexpected } = await submitCardDraft({ page, context, baseURL }, 'committed')
  await dialog.getByRole('button', { name: 'Read saved Card', exact: true }).press('Enter')
  await expect(dialog.getByRole('button', { name: 'Use saved version', exact: true })).toBeVisible()
  // Dismissal must update the owner even before the browser delivers its close event.
  await dialog.evaluate(element => {
    element.addEventListener('close', event => event.stopImmediatePropagation(), { capture: true, once: true })
  })
  await dialog.getByRole('button', { name: 'Discard draft and close', exact: true }).press('Enter')
  await expect(dialog).toHaveCount(0)
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`, `GET ${A_PATH}`])

  await page.getByRole('button', { name: `View details: ${DRAFT_TITLE} at Unknown company`, exact: true }).press('Enter')
  await expect(dialog.getByRole('heading', { name: DRAFT_TITLE, exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
  const note = 'Rückfrage für das Vorstellungsgespräch (DEMO)'
  await dialog.getByRole('textbox', { name: 'Notes', exact: true }).fill(note)
  await dialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
  await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
  expect(patches).toHaveLength(2)
  expect(patches[1]).toMatchObject({
    expected_revision: 1, changed_fields: ['user_notes'], position_title: DRAFT_TITLE, user_notes: note,
  })
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`, `GET ${A_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`])
  expect(unexpected).toEqual([])
})

test('Card library keeps a rejected Card draft available for correction', async ({ page, context, baseURL }) => {
  const { dialog, title, save, calls, unexpected } = await submitCardDraft({ page, context, baseURL }, 'rejected')
  await expect(dialog.getByRole('alert')).toContainText('Some card fields are invalid.')
  await expect(dialog.getByRole('button', { name: 'Read saved Card', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Dismiss save error', exact: true }).click()
  await expect(title).toHaveValue(DRAFT_TITLE)
  await title.fill(`${DRAFT_TITLE} – präzisiert`)
  await expect(save).toBeEnabled()
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`])
  expect(unexpected).toEqual([])
})

const LONG_DOMAIN = 'Barrierefreie Fahrgastinformation und regionale Verkehrsplanung für den öffentlichen Personennahverkehr mit digitaler Linienkommunikation (DEMO)'
const COMPOUND_DOMAIN = 'Schienenpersonennahverkehrsinfrastrukturmodernisierungsbedarfsermittlungskoordination'
  + 'verkehrsverbundübergreifenderfahrgastinformationsschnittstellenstandardisierung'
const SHORT_DOMAIN = 'Mobilität'

for (const width of [1440, 900]) {
  test(`Card library wraps long role domains without clipping at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const browserErrors = []
    page.on('pageerror', error => browserErrors.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error') browserErrors.push(message.text())
    })
    const card = savedCard(A_KEY, A_IMPORT, A_CURRENT)
    const domains = [LONG_DOMAIN, COMPOUND_DOMAIN, SHORT_DOMAIN]
    card.posting.role_content.domains = domains.map(value => ({ value, origin: 'source' }))
    const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [card] }),
      [`GET ${A_PATH}`]: route => route.fulfill({ json: card }),
    })
    await page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    const roleDomains = dialog.locator('.posting-card-role-domains')
    for (const domain of domains) {
      await expect(roleDomains.getByText(domain, { exact: true })).toBeVisible()
    }
    await page.evaluate(() => document.fonts.ready)
    await roleDomains.scrollIntoViewIfNeeded()

    const layout = await roleDomains.evaluate(root => {
      const dialog = root.closest('dialog')
      const field = root.closest('.posting-card-details__field').getBoundingClientRect()
      return {
        dialogOverflow: dialog.scrollWidth - dialog.clientWidth,
        labels: [...root.querySelectorAll('.posting-card-role-domains__value')].map(label => {
          const pill = label.closest('.posting-card-role-domains__pill').getBoundingClientRect()
          const range = document.createRange()
          range.selectNodeContents(label)
          const lines = [...range.getClientRects()]
          const overflow = Math.max(0, pill.right - field.right, field.left - pill.left,
            ...lines.map(line => Math.max(line.right - pill.right, pill.left - line.left)))
          return { overflow, lineCount: lines.length }
        }),
      }
    })
    await page.screenshot({ path: testInfo.outputPath('role-domains-read-view.png') })
    expect(layout.dialogOverflow, JSON.stringify(layout)).toBeLessThanOrEqual(1)
    expect(Math.max(...layout.labels.map(label => label.overflow))).toBeLessThanOrEqual(1)
    expect(layout.labels.map(label => label.lineCount > 1)).toEqual([true, true, false])

    await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    for (const [index, domain] of domains.entries()) {
      await expect(dialog.getByRole('textbox', { name: `Role domain ${index + 1}`, exact: true })).toHaveValue(domain)
    }
    const shortInput = dialog.getByRole('textbox', { name: 'Role domain 3', exact: true })
    const { width: initialWidth, height: initialHeight } = await shortInput.boundingBox()
    await shortInput.fill('Interdisziplinäre regionale Verkehrsplanung')
    await expect.poll(async () => (await shortInput.boundingBox()).width).toBeGreaterThan(initialWidth)
    expect((await shortInput.boundingBox()).height).toBe(initialHeight)
    expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`])
    expect(unexpected).toEqual([])
    expect(browserErrors).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`Card library protects drafts across two editing tabs at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const second = await context.newPage()
    await second.setViewportSize({ width, height: 1000 })
    const updates = []
    let current = savedCard(A_KEY, A_IMPORT, A_CURRENT)
    const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [current] }),
      [`GET ${A_PATH}`]: route => route.fulfill({ json: current }),
      [`PATCH ${A_PATH}`]: async (route, request) => {
        const submitted = request.postDataJSON()
        updates.push(submitted)
        if (submitted.expected_revision !== current.revision) {
          await route.fulfill({ status: 409, json: { detail: 'posting.card_revision_conflict' } })
          return
        }
        current = {
          ...savedCard(A_KEY, A_IMPORT, submitted.position_title),
          revision: current.revision + 1,
          user_notes: submitted.user_notes,
        }
        if (submitted.contact_email !== null) {
          current.posting.contact = {
            email: submitted.contact_email, name: null, role: null, phone: null,
            origin: 'user_defined', source: { excerpts: [], source_urls: [] },
          }
        }
        await route.fulfill({ json: current })
      },
    })
    await second.goto('/')
    await second.getByRole('button', { name: 'Card library', exact: true }).click()
    await Promise.all([page, second].map(async tab => {
      await tab.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true }).click()
      await tab.getByRole('button', { name: 'Edit card', exact: true }).click()
    }))

    const firstDialog = page.getByRole('dialog')
    const secondDialog = second.getByRole('dialog')
    const firstTitle = firstDialog.getByRole('textbox', { name: 'Position title', exact: true })
    const title = secondDialog.getByRole('textbox', { name: 'Position title', exact: true })
    const note = secondDialog.getByRole('textbox', { name: 'Notes', exact: true })
    const save = secondDialog.getByRole('button', { name: 'Save', exact: true })
    const read = secondDialog.getByRole('button', { name: 'Read latest Card', exact: true })
    const firstTitleValue = 'Fachpraktikum für barrierefreie Fahrgastinformation und ÖPNV-Planung (DEMO)'
    const secondTitleValue = 'Werkstudium für Verkehrsplanung mit Schwerpunkt Schienenverkehr (DEMO)'
    await firstTitle.fill(firstTitleValue)
    await firstDialog.getByRole('textbox', { name: 'Contact email', exact: true }).fill('student@example.test')
    await firstDialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
    await expect(firstDialog.getByRole('heading', { name: firstTitleValue, exact: true })).toBeVisible()
    await note.fill('Mit dem Prüfungsamt abstimmen (DEMO)')
    await save.press('Enter')
    await expect(read).toBeFocused()
    await expect(note).toHaveValue('Mit dem Prüfungsamt abstimmen (DEMO)')
    await expect(save).toBeDisabled()
    expect(updates.map(request => request.expected_revision)).toEqual([0, 0])
    expect(updates.map(request => request.changed_fields)).toEqual([['position_title', 'contact_email'], ['user_notes']])
    expect(calls.filter(call => call === `GET ${A_PATH}`)).toHaveLength(2)
    await read.press('Enter')
    await expect(title).toHaveValue(firstTitleValue)
    await expect(note).toHaveValue('Mit dem Prüfungsamt abstimmen (DEMO)')
    await expect(save).toBeFocused()
    expect(updates).toHaveLength(2)

    await title.fill(secondTitleValue)
    await firstDialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    await firstTitle.fill(DRAFT_TITLE)
    await firstDialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
    await expect(firstDialog.getByRole('heading', { name: DRAFT_TITLE, exact: true })).toBeVisible()
    await save.press('Enter')
    await read.press('Enter')
    const choices = secondDialog.getByRole('group', { name: 'Position title', exact: true })
    const apply = secondDialog.getByRole('button', { name: 'Apply choices to draft', exact: true })
    await expect(choices).toContainText(secondTitleValue)
    await expect(choices).toContainText(DRAFT_TITLE)
    await expect(apply).toBeDisabled()
    await expect(save).toBeDisabled()
    await expect(title).toHaveValue(secondTitleValue)
    await expect(note).toHaveValue('Mit dem Prüfungsamt abstimmen (DEMO)')
    await second.screenshot({ path: testInfo.outputPath('posting-card-conflict.png') })
    expect(updates.map(request => request.expected_revision)).toEqual([0, 0, 1, 1])

    const local = width === 1440
    await choices.getByRole('radio', { name: local ? /^Keep my draft/ : /^Keep the saved value/ }).press('Space')
    await apply.press('Enter')
    await expect(save).toBeFocused()
    const selectedTitle = local ? secondTitleValue : DRAFT_TITLE
    await expect(title).toHaveValue(selectedTitle)
    await expect(note).toHaveValue('Mit dem Prüfungsamt abstimmen (DEMO)')
    expect(updates).toHaveLength(4)
    await save.press('Enter')
    await expect(secondDialog.getByRole('heading', { name: selectedTitle, exact: true })).toBeVisible()
    expect(updates).toHaveLength(5)
    expect(updates.at(-1)).toMatchObject({
      expected_revision: 2, position_title: selectedTitle, contact_email: 'student@example.test',
      changed_fields: local ? ['position_title', 'user_notes'] : ['user_notes'],
      user_notes: 'Mit dem Prüfungsamt abstimmen (DEMO)',
    })
    expect(calls.filter(call => call === `GET ${A_PATH}`)).toHaveLength(4)
    expect(unexpected).toEqual([])
  })
}

test('Card library keeps a draft until a server provides a verifiable Card revision', async ({ page, context, baseURL }) => {
  const current = savedCard(A_KEY, A_IMPORT, A_CURRENT)
  const { revision, ...olderCard } = current
  let saved = olderCard
  const updates = []
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [olderCard] }),
    [`GET ${A_PATH}`]: route => route.fulfill({ json: saved }),
    [`PATCH ${A_PATH}`]: async (route, request) => {
      const submitted = request.postDataJSON()
      updates.push(submitted)
      await route.fulfill({ json: { ...current, revision: revision + 1, user_notes: submitted.user_notes } })
    },
  })
  await page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  const save = dialog.getByRole('button', { name: 'Save', exact: true })
  const read = dialog.getByRole('button', { name: 'Read latest Card', exact: true })
  const note = dialog.getByRole('textbox', { name: 'Notes', exact: true })
  await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
  await note.fill('Vor dem Absenden prüfen (DEMO)')
  await save.press('Enter')
  await expect(read).toBeFocused()
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`])
  await read.press('Enter')
  await expect(dialog.getByText(/The server did not provide a revision/)).toBeVisible()
  await expect(note).toHaveValue('Vor dem Absenden prüfen (DEMO)')
  await expect(save).toBeDisabled()

  saved = { ...current, revision: -1 }
  await read.press('Enter')
  await expect(dialog.getByText(/Could not read the saved Card/)).toBeVisible()
  await expect(note).toHaveValue('Vor dem Absenden prüfen (DEMO)')
  expect(updates).toEqual([])

  saved = current
  await read.press('Enter')
  await expect(save).toBeFocused()
  await expect(note).toHaveValue('Vor dem Absenden prüfen (DEMO)')
  expect(updates).toEqual([])
  await save.press('Enter')
  await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
  expect(updates).toHaveLength(1)
  expect(updates[0]).toMatchObject({ expected_revision: 0, user_notes: 'Vor dem Absenden prüfen (DEMO)' })
  expect(unexpected).toEqual([])
})

test('Card library recognizes a saved notes edit after another tab saves unrelated fields', async ({ page, context, baseURL }) => {
  const note = 'Vor der Bewerbung die Unterlagen prüfen (DEMO)'
  const updates = []
  let current = savedCard(A_KEY, A_IMPORT, A_CURRENT)
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [current] }),
    [`GET ${A_PATH}`]: route => route.fulfill({ json: current }),
    [`PATCH ${A_PATH}`]: async (route, request) => {
      const submitted = request.postDataJSON()
      updates.push(submitted)
      current = { ...current, revision: 1, user_notes: submitted.user_notes }
      await route.abort('failed')
    },
  })
  await page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
  await dialog.getByRole('textbox', { name: 'Notes', exact: true }).fill(note)
  await dialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
  const read = dialog.getByRole('button', { name: 'Read saved Card', exact: true })
  await expect(read).toBeFocused()
  expect(updates).toHaveLength(1)
  expect(updates[0]).toMatchObject({ expected_revision: 0, user_notes: note })
  current = {
    ...savedCard(A_KEY, A_IMPORT, DRAFT_TITLE), revision: 2, user_notes: note,
  }
  current.posting.contact = {
    name: null, email: 'updated@example.test', role: null, phone: null, origin: 'user_defined',
    source: { excerpts: [], source_urls: [] },
  }
  await read.press('Enter')
  await expect(dialog.getByText('The saved Card matches the submitted changes.', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Review changes', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Use saved version', exact: true }).press('Enter')
  await expect(dialog.getByRole('heading', { name: DRAFT_TITLE, exact: true })).toBeVisible()
  await expect(dialog.getByText(note, { exact: true })).toBeVisible()
  await expect(dialog.getByText('updated@example.test', { exact: true })).toBeVisible()
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`, `GET ${A_PATH}`])
  expect(updates).toHaveLength(1)
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`Card library confirms persisted canonical URLs after a lost save response at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const updates = []
    let current = savedCard(A_KEY, A_IMPORT, A_CURRENT)
    const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [current] }),
      [`GET ${A_PATH}`]: route => route.fulfill({ json: current }),
      [`PATCH ${A_PATH}`]: async (route, request) => {
        updates.push(request.postDataJSON())
        current = structuredClone(current)
        current.revision = 1
        current.posting.identity.canonical_posting_url = { value: 'https://example.test/', origin: 'user_defined' }
        current.posting.application_instructions.application_url = { value: 'https://apply.example.test/', origin: 'user_defined' }
        await route.abort('failed')
      },
    })
    await page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    await dialog.getByRole('button', { name: 'Posting info', exact: true }).press('Enter')
    const posting = dialog.getByRole('textbox', { name: 'Posting URL', exact: true })
    const application = dialog.getByRole('textbox', { name: 'Application URL', exact: true })
    await posting.fill('https://EXAMPLE.test')
    await application.fill('https://APPLY.example.test:443')
    await dialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
    const read = dialog.getByRole('button', { name: 'Read saved Card', exact: true })
    await expect(read).toBeFocused()
    await expect(posting).toHaveValue('https://EXAMPLE.test')
    await expect(application).toHaveValue('https://APPLY.example.test:443')
    await read.press('Enter')
    await expect(dialog.getByText('The saved Card matches the submitted changes.', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Review changes', exact: true })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Use saved version', exact: true }).press('Enter')
    await expect(dialog.getByRole('link', { name: 'https://example.test/', exact: true })).toHaveAttribute('href', 'https://example.test/')
    await expect(dialog.getByRole('link', { name: 'https://apply.example.test/', exact: true })).toHaveAttribute('href', 'https://apply.example.test/')
    expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}`, `GET ${A_PATH}`])
    expect(updates).toEqual([expect.objectContaining({
      expected_revision: 0, canonical_posting_url: 'https://EXAMPLE.test', application_url: 'https://APPLY.example.test:443',
      changed_fields: ['canonical_posting_url', 'application_url'],
    })])
    expect(unexpected).toEqual([])
  })
}

test('Card library accepts a higher revision from a pending list after opening older details', async ({ page, context, baseURL }) => {
  const earlier = { ...savedCard(A_KEY, A_IMPORT, A_CURRENT), revision: 1 }
  const latestTitle = 'Aktuelle Aufgabe in der regionalen Verkehrsplanung (DEMO)'
  const latest = { ...earlier, revision: 3, posting_alias: latestTitle }
  const releaseList = Promise.withResolvers()
  let listReads = 0
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: async route => {
      if (++listReads === 1) return route.fulfill({ json: [earlier] })
      await releaseList.promise
      return route.fulfill({ json: [latest] })
    },
    [`GET ${A_PATH}`]: route => route.fulfill({ json: earlier }),
  })
  const open = page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true })
  const dialog = page.getByRole('dialog')
  try {
    await expect(open).toBeVisible()
    await page.getByRole('button', { name: 'Refresh card library', exact: true }).press('Enter')
    await expect.poll(() => listReads).toBe(2)
    await open.press('Enter')
    await expect(dialog.getByRole('heading', { name: A_CURRENT, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(open).toBeFocused()
  } finally { releaseList.resolve() }
  await expect(page.getByRole('button', { name: `View details: ${latestTitle} at Unknown company`, exact: true })).toBeVisible()
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${LIST_PATH}`, `GET ${A_PATH}`])
  expect(unexpected).toEqual([])
})

test('Card library shows the accepted latest Card after a delayed valid save receipt', async ({ page, context, baseURL }) => {
  const file = '7'.repeat(64)
  const headers = { [WORKSPACE_RECEIPT]: file, 'Access-Control-Expose-Headers': WORKSPACE_RECEIPT }
  const earlier = { ...savedCard(A_KEY, A_IMPORT, A_CURRENT), revision: 1 }
  const note = 'Notiz zum Bewerbungsgespräch (DEMO)'
  const receipt = { ...earlier, revision: 2, user_notes: note }
  const latestTitle = 'Aktuelle Aufgabe in der regionalen Verkehrsplanung (DEMO)'
  const latest = { ...receipt, revision: 3, posting_alias: latestTitle }
  const releaseList = Promise.withResolvers()
  const releaseReceipt = Promise.withResolvers()
  const patchStarted = Promise.withResolvers()
  let listReads = 0
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: async route => {
      if (++listReads === 1) return route.fulfill({ json: [earlier], headers })
      await releaseList.promise
      return route.fulfill({ json: [latest], headers })
    },
    [`GET ${A_PATH}`]: route => route.fulfill({ json: earlier, headers }),
    [`PATCH ${A_PATH}/workspace-edit`]: async (route, request) => {
      expect(request.headers()[WORKSPACE_EXPECTED]).toBe(file)
      expect(request.postDataJSON()).toMatchObject({ expected_revision: 1, changed_fields: ['user_notes'], user_notes: note })
      patchStarted.resolve()
      await releaseReceipt.promise
      return route.fulfill({ json: receipt, headers })
    },
  })
  const open = page.getByRole('button', { name: `View details: ${A_CURRENT} at Unknown company`, exact: true })
  const dialog = page.getByRole('dialog')
  try {
    await expect(open).toBeVisible()
    await page.getByRole('button', { name: 'Refresh card library', exact: true }).press('Enter')
    await expect.poll(() => listReads).toBe(2)
    await open.press('Enter')
    await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    await dialog.getByRole('textbox', { name: 'Notes', exact: true }).fill(note)
    await dialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
    await patchStarted.promise
    releaseList.resolve()
    await expect(page.locator('.card-library-page__list-region')).toHaveAttribute('aria-busy', 'false')
  } finally {
    releaseList.resolve()
    releaseReceipt.resolve()
  }
  await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
  await expect(dialog.getByRole('heading', { name: latestTitle, exact: true })).toBeVisible()
  await expect(dialog.getByText(note, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: `View details: ${latestTitle} at Unknown company`, exact: true })).toBeVisible()
  expect(calls).toEqual([`GET ${LIST_PATH}`, `GET ${LIST_PATH}`, `GET ${A_PATH}`, `PATCH ${A_PATH}/workspace-edit`])
  expect(unexpected).toEqual([])
})

const WORKSPACE_CONFIRM = 'tracer-confirm-card-edit-workspace'
const WORKSPACE_EXPECTED = 'tracer-expected-card-edit-workspace-file'
const WORKSPACE_RECEIPT = 'Tracer-Card-Edit-Workspace-File'
const WORKSPACE_REVISION = 'tracer-expected-card-revision'
const PROTECTED_DELETE = A_PATH + '/workspace-delete'

for (const width of [1440, 900]) {
  test(`R052-21 Card library confirms the displayed workspace before deleting at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.emulateMedia({ reducedMotion: width === 900 ? 'reduce' : 'no-preference' })
    const receipt = file => ({ [WORKSPACE_RECEIPT]: file, 'Access-Control-Expose-Headers': WORKSPACE_RECEIPT })
    const originalFile = '1'.repeat(64)
    const replacementFile = '2'.repeat(64)
    const original = { ...savedCard(A_KEY, A_IMPORT, A_CURRENT), posting_alias: 'Original research draft (DEMO)', revision: 8 }
    const replacement = { ...savedCard(A_KEY, A_IMPORT, A_CURRENT), posting_alias: 'Replacement travel draft (DEMO)', revision: 1 }
    const workspaces = new Map([[originalFile, original], [replacementFile, replacement]])
    let active = originalFile
    let confirmedReads = 0
    const deletions = []
    const { unexpected } = await openCardLibrary({ page, context, baseURL }, {
      [`GET ${LIST_PATH}`]: (route, request) => {
        if (request.headers()[WORKSPACE_CONFIRM] === 'true') confirmedReads++
        return route.fulfill({ headers: receipt(active), json: workspaces.has(active) ? [workspaces.get(active)] : [] })
      },
      [`GET ${A_PATH}`]: (route, request) => {
        const expected = request.headers()[WORKSPACE_EXPECTED]
        if (expected && expected !== active) {
          return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
        }
        return route.fulfill({ headers: receipt(active), json: workspaces.get(active) })
      },
      [`DELETE ${A_PATH}`]: route => {
        deletions.push({ active, legacy: true })
        workspaces.delete(active)
        return route.fulfill({ status: 204 })
      },
      [`DELETE ${PROTECTED_DELETE}`]: (route, request) => {
        const file = request.headers()[WORKSPACE_EXPECTED]
        const revision = request.headers()[WORKSPACE_REVISION]
        deletions.push({ active, file, revision })
        if (file !== active) {
          return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
        }
        expect(revision).toBe(String(workspaces.get(active).revision))
        workspaces.delete(active)
        return route.fulfill({ status: 204, headers: receipt(active) })
      },
    })
    const refresh = page.getByRole('button', { name: 'Refresh card library', exact: true })
    const openOriginal = page.getByRole('button', { name: `View details: ${original.posting_alias} at Unknown company`, exact: true })
    const deleteOriginal = page.getByRole('button', { name: `Delete: ${original.posting_alias}`, exact: true })
    const deleteReplacement = page.getByRole('button', { name: `Delete: ${replacement.posting_alias}`, exact: true })

    await openOriginal.press('Enter')
    await expect(page.getByRole('dialog').getByRole('heading', { name: original.posting_alias })).toBeVisible()
    await page.keyboard.press('Escape')

    page.once('dialog', dialog => {
      expect(dialog.message()).toContain(original.posting_alias)
      return dialog.dismiss()
    })
    await deleteOriginal.press('Enter')
    expect(deletions).toEqual([])

    page.once('dialog', dialog => {
      active = replacementFile
      return dialog.accept()
    })
    await deleteOriginal.press('Enter')
    await expect.poll(() => ({ writes: deletions.length, keptBoth: workspaces.size === 2 })).toEqual({ writes: 1, keptBoth: true })
    expect(deletions[0]).toEqual({ active: replacementFile, file: originalFile, revision: String(original.revision) })
    await expect(page.getByRole('alert')).toContainText(/workspace/i)
    await refresh.press('Enter')
    await expect(deleteReplacement).toBeVisible()
    await expect(deleteOriginal).toHaveCount(0)

    page.once('dialog', dialog => {
      expect(dialog.message()).toContain(replacement.posting_alias)
      return dialog.accept()
    })
    await deleteReplacement.press('Enter')
    await expect(page.getByRole('status')).toHaveText('0 saved jobs')
    expect(deletions[1]).toEqual({ active: replacementFile, file: replacementFile, revision: String(replacement.revision) })
    expect(workspaces.get(originalFile)).toEqual(original)

    active = originalFile
    await refresh.press('Enter')
    await openOriginal.press('Enter')
    await expect(page.getByRole('dialog').getByRole('heading', { name: original.posting_alias })).toBeVisible()
    expect(confirmedReads).toBe(3)
    expect(unexpected).toEqual([])
  })
}

test('R052-21 Card library does not confirm deletion from a list without a workspace receipt', async ({ page, context, baseURL }) => {
  let openedConfirmation = false
  page.on('dialog', async dialog => {
    openedConfirmation = true
    await dialog.dismiss()
  })
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: route => route.fulfill({ json: [savedCard(A_KEY, A_IMPORT, A_CURRENT)] }),
  })
  await page.getByRole('button', { name: `Delete: ${A_CURRENT}`, exact: true }).press('Enter')
  await expect(page.getByRole('alert')).toContainText('Refresh Card library before deleting.')
  expect(openedConfirmation).toBe(false)
  expect(calls).toEqual([`GET ${LIST_PATH}`])
  expect(unexpected).toEqual([])
})

test('R052-21 a cached Card cannot authorize deletion from an unverified Library list', async ({ page, context, baseURL }) => {
  const file = '6'.repeat(64)
  const receipt = {
    'Tracer-Card-Edit-Workspace-File': file,
    'Access-Control-Expose-Headers': 'Tracer-Card-Edit-Workspace-File',
  }
  const cached = { ...savedCard(A_KEY, A_IMPORT, A_CURRENT), revision: 4 }
  const unverified = savedCard(A_KEY, A_IMPORT, B_CURRENT)
  let lists = 0
  let openedConfirmation = false
  page.on('dialog', async dialog => {
    openedConfirmation = true
    await dialog.dismiss()
  })
  const { calls, unexpected } = await openCardLibrary({ page, context, baseURL }, {
    [`GET ${LIST_PATH}`]: route => ++lists === 1
      ? route.fulfill({ json: [cached], headers: receipt })
      : route.fulfill({ json: [unverified] }),
    [`GET ${A_PATH}`]: route => route.fulfill({ json: cached, headers: receipt }),
  })
  const library = page.getByRole('region', { name: 'Saved jobs' })
  const cardDialog = page.locator('dialog.posting-card-details[open]')
  const view = title => library.getByRole('button', { name: `View details: ${title} at Unknown company`, exact: true })
  const remove = title => library.getByRole('button', { name: `Delete: ${title}`, exact: true })
  await view(A_CURRENT).press('Enter')
  await expect(cardDialog.getByRole('heading', { name: A_CURRENT, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(cardDialog).toHaveCount(0)
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  await nav.getByRole('button', { name: 'Import posting', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { name: 'Import posting', level: 1, exact: true })).toBeVisible()
  await nav.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
  await expect(view(B_CURRENT)).toBeVisible()
  await expect(view(A_CURRENT)).toHaveCount(0)
  await remove(B_CURRENT).press('Enter')
  await expect(library.getByRole('alert')).toContainText('Refresh Card library before deleting.')
  await view(B_CURRENT).press('Enter')
  await expect(cardDialog.getByRole('heading', { name: A_CURRENT, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(cardDialog).toHaveCount(0)
  await remove(A_CURRENT).press('Enter')
  await expect(library.getByRole('alert')).toContainText('Refresh Card library before deleting.')
  expect(openedConfirmation).toBe(false)
  expect(lists).toBe(2)
  expect(calls.every(call => call.startsWith('GET '))).toBe(true)
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`R052-12 Market opens its original compared Card and Match in the library at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.clock.setFixedTime(new Date('2026-11-29T12:00:00Z'))
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const file = 'a'.repeat(64)
    const copyFile = 'b'.repeat(64)
    const a = savedCard(A_KEY, A_IMPORT, A_CURRENT)
    let b = { ...savedCard(B_KEY, B_IMPORT, B_CURRENT), user_notes: 'Original file note (DEMO)' }
    const other = { ...b, posting_alias: 'Replacement file position (DEMO)', user_notes: 'Replacement file note (DEMO)' }
    const originalEdit = 'Original file updated note (DEMO)'
    const receiptHeaders = current => ({ [WORKSPACE_RECEIPT]: current, 'Access-Control-Expose-Headers': WORKSPACE_RECEIPT })
    let active = file
    const reads = []
    const updates = []
    const modified = []
    const source = 'https://observations.example.test'
    const observationPath = '/market/observation'
    const originPath = `${observationPath}/card-origin/${A_KEY}`
    const matchPath = key => `/matching/card/${key}`
    const body = {
      file_sha256: 'd'.repeat(64), schema_version: 1, observed_on: '2026-11-29', imported_at: '2026-11-29T10:00:00Z', comparable: true,
      source: { name: 'Market test source', url: `${source}/index`, reuse_basis: 'licensed',
        license_url: `${source}/license`, attribution: 'Test publisher (DEMO)' },
      cohort: { label: 'Test market sample (DEMO)', method_version: 'test-1', country_code: 'DE' },
      previous: { start_on: '2026-11-15', end_before: '2026-11-22', complete: true },
      current: { start_on: '2026-11-22', end_before: '2026-11-29', complete: true },
      jobs: [{
        source_posting_id: 'original-role', title: A_CURRENT, employer: 'Berlin test employer (DEMO)',
        role: 'Werkstudent', industry: 'Verkehr', source_url: `${source}/jobs/a`, source_record_url: `${source}/record/a`,
        work_mode: null, workplace: null, region: 'DE-BE', published_on: '2026-11-24', period: 'current', card_key: A_KEY,
      }],
    }
    const marketCard = { file_sha256: body.file_sha256, posting_id: body.jobs[0].source_posting_id, card_key: A_KEY }
    const match = { current_inputs: { fingerprint: 'current', posting_revision: 'current-card', profile_revision: 1,
      goal_revision: 1, rule_revision: 'confirmed' }, match: null, stale: false, stale_reasons: [] }
    function verify(route, select) {
      const request = route.request()
      const expected = request.headers()[WORKSPACE_EXPECTED]
      reads.push([new URL(request.url()).pathname, active, expected])
      if (expected && expected !== active) {
        return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
      }
      return route.fulfill({ headers: receiptHeaders(active), json: select() })
    }
    const { unexpected } = await openCardLibrary({ page, context, baseURL }, {
      ['GET /home/activity']: (route, request) => {
        const params = new URL(request.url()).searchParams
        const when = '2026-11-29T09:00:00Z'
        return route.fulfill({ headers: receiptHeaders(active), json: params.get('include_linked_jobs') === 'true'
          ? { recording_started_at: when, events: [{ event_id: A_IMPORT, occurred_at: when,
            kind: 'card_updated', subject_key: 'comparison-a', card_key: A_KEY }],
            linked_jobs: [{ card_key: A_KEY, card_title: A_CURRENT, card_missing: false }] }
          : { recording_started_at: null, events: [] } })
      },
      [`GET ${LIST_PATH}`]: route => verify(route, () => [a, active === file ? b : other]),
      [`GET ${A_PATH}`]: route => verify(route, () => a),
      [`GET ${B_PATH}`]: route => verify(route, () => active === file ? b : other),
      [`GET ${originPath}`]: route => verify(route, () => marketCard),
      [`GET ${observationPath}`]: route => verify(route, () => body),
      [`GET ${matchPath(A_KEY)}`]: route => verify(route, () => match),
      [`GET ${matchPath(B_KEY)}`]: route => verify(route, () => match),
      'GET /posting/watchlist': route => route.fulfill({ json: [] }),
      [`PATCH ${B_PATH}/workspace-edit`]: (route, request) => {
        const expected = request.headers()[WORKSPACE_EXPECTED]
        const submitted = request.postDataJSON()
        updates.push([active, expected, submitted.user_notes])
        if (expected !== active) return route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
        modified.push(active)
        b = { ...b, revision: b.revision + 1, user_notes: submitted.user_notes }
        return route.fulfill({ headers: receiptHeaders(active), json: b })
      },
    }, 'Activity')
    const dialog = page.getByRole('dialog')
    await page.getByRole('button', { name: 'Open job', exact: true }).press('Enter')
    await dialog.getByRole('button', { name: 'Open Market observation', exact: true }).press('Enter')
    const observed = page.getByRole('list', { name: 'Observed job results', exact: true })
    await observed.getByRole('button', { name: 'Open saved Card', exact: true }).press('Enter')
    await dialog.getByRole('button', { name: 'Compare with a saved job', exact: true }).press('Enter')
    await page.getByRole('combobox', { name: 'Other saved job', exact: true }).selectOption(B_KEY)
    await page.getByRole('button', { name: 'Compare selected jobs', exact: true }).press('Enter')
    const related = page.getByRole('region', { name: 'Saved match comparison', exact: true })
      .getByRole('article', { name: B_CURRENT, exact: true })
    const handoff = related.getByRole('button', { name: 'Open match in Card library', exact: true })
    await expect(handoff).toBeVisible()
    active = copyFile
    await handoff.press('Enter')
    const retry = page.getByRole('button', { name: 'Retry opening match', exact: true })
    await expect(retry).toBeVisible()
    await expect(page.getByRole('alert')).toContainText('Reopen the original workspace')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText(other.posting_alias)).toHaveCount(0)
    expect(reads.filter(([, used]) => used === copyFile)).toEqual([[LIST_PATH, copyFile, file], [B_PATH, copyFile, file]])

    active = file
    await retry.press('Enter')
    await expect(dialog.getByRole('heading', { name: B_CURRENT, exact: true })).toBeVisible()
    await expect(dialog.getByText(b.user_notes, { exact: true })).toBeVisible()
    await expect.poll(() => reads.filter(([path]) => path === matchPath(B_KEY))).toEqual([[matchPath(B_KEY), file, file], [matchPath(B_KEY), file, file]])

    await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    const note = dialog.getByRole('textbox', { name: 'Notes', exact: true })
    await note.fill(originalEdit)
    active = copyFile
    const save = dialog.getByRole('button', { name: 'Save', exact: true })
    await save.press('Enter')
    await expect(dialog.getByRole('alert')).toContainText('workspace changed')
    await expect(note).toHaveValue(originalEdit)
    expect(modified).toEqual([])
    active = file
    await dialog.getByRole('button', { name: 'Check original workspace', exact: true }).press('Enter')
    await expect(dialog.getByRole('status')).toContainText('Your draft includes the latest saved changes.')
    await save.press('Enter')
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
    await expect(dialog.getByText(originalEdit, { exact: true })).toBeVisible()
    expect(updates).toEqual([[copyFile, file, originalEdit], [file, file, originalEdit]])
    expect(modified).toEqual([file])
    expect(other.user_notes).toBe('Replacement file note (DEMO)')
    expect(unexpected).toEqual([])
  })
}
