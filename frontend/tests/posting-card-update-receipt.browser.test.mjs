import { expect, test } from '@playwright/test'
import { answerAppSettings } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const API = 'http://127.0.0.1:8000'
const LIST = '/posting/card'
const CARD_KEY = 'a0000000-0000-4000-8000-000000000621'
const IMPORT_KEY = 'a0000000-0000-4000-8000-000000000622'
const CARD = `${LIST}/${CARD_KEY}`
const TITLE = 'Werkstudententätigkeit für barrierefreie Fahrgastinformation im regionalen Schienenverkehr (DEMO)'
const NOTE = 'Vor dem Absenden Unterlagen für das Auswahlgespräch prüfen (DEMO)'

for (const { width, returnedRevision } of [{ width: 1440, returnedRevision: 3 }, { width: 900, returnedRevision: 4 }]) {
  test(`Card library rejects a contradictory save receipt at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const { details } = postingFixture(IMPORT_KEY, TITLE, { kind: 'text', text: TITLE, source_url: null })
    const card = {
      card_key: CARD_KEY, import_key: IMPORT_KEY, schema_version: 1, revision: 3,
      created_at: '2026-11-29T10:00:00Z', posting: details, posting_alias: null,
      user_notes: null, tags: [],
    }
    const contradictory = {
      ...card, revision: returnedRevision, posting_alias: returnedRevision === 4 ? 'Unrelated Card alias (DEMO)' : null,
    }
    const requests = []
    const payloads = []
    const unexpected = []
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      const key = `${request.method()} ${url.pathname}`
      if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
        await route.continue()
        return
      }
      if (url.origin === API) {
        if (key === `GET ${LIST}` || key === `GET ${CARD}`) {
          requests.push(key)
          await route.fulfill({ json: key === `GET ${LIST}` ? [card] : card })
          return
        }
        if (key === `PATCH ${CARD}`) {
          expect(request.headers()[EDIT_WORKSPACE_EXPECTED_HEADER]).toBe('legacy-unscoped')
          requests.push(key)
          payloads.push(request.postDataJSON())
          await route.fulfill({ json: payloads.length === 1 ? contradictory : { ...card, revision: 4, user_notes: NOTE } })
          return
        }
      }
      unexpected.push(key)
      await route.abort('blockedbyclient')
    })
    await answerAppSettings(context, { emptyHome: true })
    await page.goto('/')
    await page.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${TITLE} at Unknown company`, exact: true }).press('Enter')

    const dialog = page.getByRole('dialog')
    const note = dialog.getByRole('textbox', { name: 'Notes', exact: true })
    const save = dialog.getByRole('button', { name: 'Save', exact: true })
    await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    await note.fill(NOTE)
    await save.press('Enter')

    const read = dialog.getByRole('button', { name: 'Read saved Card', exact: true })
    await expect(read).toBeFocused()
    await expect(dialog.getByText('Save outcome unknown.', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('heading', { name: TITLE, exact: true })).toBeVisible()
    await expect(note).toHaveValue(NOTE)
    await expect(save).toBeDisabled()
    expect(payloads[0]).toMatchObject({ expected_revision: 3, changed_fields: ['user_notes'], user_notes: NOTE })
    expect(requests).toEqual([`GET ${LIST}`, `GET ${CARD}`, `PATCH ${CARD}`])
    await page.screenshot({ path: testInfo.outputPath('retained-draft.png') })

    await read.press('Enter')
    await expect(save).toBeFocused()
    await expect(note).toHaveValue(NOTE)
    expect(requests).toEqual([`GET ${LIST}`, `GET ${CARD}`, `PATCH ${CARD}`, `GET ${CARD}`])
    await save.press('Enter')
    await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
    await expect(dialog.getByText(NOTE, { exact: true })).toBeVisible()
    expect(payloads).toEqual([payloads[0], payloads[0]])
    expect(requests).toEqual([`GET ${LIST}`, `GET ${CARD}`, `PATCH ${CARD}`, `GET ${CARD}`, `PATCH ${CARD}`])
    expect(unexpected).toEqual([])
  })
}

const TRIMMED_TITLE = 'Standortleitung'
const PADDED_TITLE = '  Standortleitung  '
const ORIGINAL_CARD = `${CARD}/original`

async function openTitleCorrection({ page, context, baseURL }, width, initialTitle, firstPatchMissing = false) {
  await page.setViewportSize({ width, height: 1000 })
  if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
  const { details } = postingFixture(IMPORT_KEY, PADDED_TITLE, { kind: 'text', text: PADDED_TITLE, source_url: null })
  const original = {
    card_key: CARD_KEY, import_key: IMPORT_KEY, schema_version: 1, revision: 0,
    created_at: '2026-11-29T10:00:00Z', posting: details, posting_alias: null,
    user_notes: null, tags: [],
  }
  let current = structuredClone(original)
  current.revision = 3
  if (initialTitle !== PADDED_TITLE) {
    current.posting.identity.position_title = { value: initialTitle, origin: 'user_defined' }
  }
  const requests = []
  const payloads = []
  const unexpected = []
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const key = `${request.method()} ${url.pathname}`
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
      await route.continue()
      return
    }
    if (url.origin === API) {
      if (key === `GET ${LIST}` || key === `GET ${CARD}` || key === `GET ${ORIGINAL_CARD}`) {
        requests.push(key)
        const result = key === `GET ${LIST}` ? [current] : key === `GET ${ORIGINAL_CARD}` ? original : current
        await route.fulfill({ json: result })
        return
      }
      if (key === `PATCH ${CARD}`) {
        requests.push(key)
        const update = request.postDataJSON()
        payloads.push(update)
        if (firstPatchMissing && payloads.length === 1) {
          await route.fulfill({ status: 404, contentType: 'text/html', body: '<h1>Not Found</h1>' })
          return
        }
        if (update.expected_revision !== current.revision) {
          await route.fulfill({ status: 409, json: { detail: 'posting.card_revision_conflict' } })
          return
        }
        if (update.changed_fields.includes('position_title') &&
          update.position_title !== current.posting.identity.position_title.value) {
          current.revision += 1
          current.posting.identity.position_title = { value: update.position_title, origin: 'user_defined' }
        }
        await route.fulfill({ json: current })
        return
      }
    }
    unexpected.push(key)
    await route.abort('blockedbyclient')
  })
  await answerAppSettings(context, { emptyHome: true })
  await page.goto('/')
  await page.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
  await page.getByRole('button', { name: `View details: ${initialTitle.trim()} at Unknown company`, exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')

  return {
    dialog, payloads, requests, unexpected,
    title: dialog.getByRole('textbox', { name: 'Position title', exact: true }),
    save: dialog.getByRole('button', { name: 'Save', exact: true }),
    restoreSourceTitle() {
      current = { ...structuredClone(original), revision: 4 }
    },
    savedTitle: () => current.posting.identity.position_title,
  }
}

async function verifyTrimmedSavedTitle(page, editor) {
  const { dialog, title, savedTitle, unexpected } = editor
  await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
  await expect(dialog.getByRole('heading', { name: TRIMMED_TITLE, exact: true })).toBeVisible()
  expect(savedTitle()).toEqual({ value: TRIMMED_TITLE, origin: 'user_defined' })
  await dialog.getByRole('button', { name: 'Close', exact: true }).press('Enter')
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)
  await page.getByRole('button', { name: `View details: ${TRIMMED_TITLE} at Unknown company`, exact: true }).press('Enter')
  await dialog.getByRole('checkbox', { name: 'Show sources', exact: true }).check()
  const jobDetails = dialog.locator('section').filter({ has: page.getByRole('heading', { name: 'Job details', exact: true }) })
  await expect(jobDetails.getByText('Modified by user.', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
  await expect(title).toHaveValue(TRIMMED_TITLE)
  expect(unexpected).toEqual([])
}

test('Card library keeps a pending edit after an unclassified Card PATCH 404', async ({ page, context, baseURL }) => {
  const editor = await openTitleCorrection({ page, context, baseURL }, 1440, PADDED_TITLE, true)
  const corrected = 'Standortplanung und Einsatzkoordination (DEMO)'
  const { dialog, payloads, requests, save, title, unexpected } = editor
  await title.fill(corrected)
  await save.press('Enter')
  const read = dialog.getByRole('button', { name: 'Read saved Card', exact: true })
  await expect(read).toBeFocused()
  await expect(title).toHaveValue(corrected)
  await read.press('Enter')
  await expect(save).toBeFocused()
  await save.press('Enter')
  await expect(dialog.getByRole('heading', { name: corrected, exact: true })).toBeVisible()
  expect(requests).toEqual([`GET ${LIST}`, `GET ${CARD}`, `PATCH ${CARD}`, `GET ${CARD}`, `PATCH ${CARD}`])
  expect(payloads).toEqual([payloads[0], payloads[0]])
  expect(unexpected).toEqual([])
})

test('Card library saves an explicit whitespace-only title correction at 1440×1000', async ({ page, context, baseURL }) => {
  const editor = await openTitleCorrection({ page, context, baseURL }, 1440, PADDED_TITLE)
  const { title, save, payloads, requests } = editor
  await expect(title).toHaveValue(PADDED_TITLE)
  await expect(save).toBeDisabled()
  await title.fill(TRIMMED_TITLE)
  await expect(save).toBeEnabled()
  expect(requests).toEqual([`GET ${LIST}`, `GET ${CARD}`])
  await save.press('Enter')
  await verifyTrimmedSavedTitle(page, editor)
  expect(payloads).toEqual([expect.objectContaining({
    expected_revision: 3, changed_fields: ['position_title'], position_title: TRIMMED_TITLE,
  })])
  expect(requests).toEqual([`GET ${LIST}`, `GET ${CARD}`, `PATCH ${CARD}`, `GET ${CARD}`, `GET ${ORIGINAL_CARD}`])
})

for (const { width, typedTitle } of [{ width: 900, typedTitle: TRIMMED_TITLE }, { width: 1440, typedTitle: PADDED_TITLE }]) {
  test(`Card library keeps the chosen title correction after a padded conflict at ${width}×1000`, async ({ page, context, baseURL }) => {
    const editor = await openTitleCorrection({ page, context, baseURL }, width, 'Coordinator')
    const { dialog, title, save, payloads, requests, restoreSourceTitle } = editor
    await title.fill(typedTitle)
    restoreSourceTitle()
    await save.press('Enter')
    const read = dialog.getByRole('button', { name: 'Read latest Card', exact: true })
    await expect(read).toBeFocused()
    await expect(title).toHaveValue(typedTitle)
    await read.press('Enter')
    const titleChoices = dialog.getByRole('group', { name: 'Position title', exact: true })
    const applyChoices = dialog.getByRole('button', { name: 'Apply choices to draft', exact: true })
    await expect(applyChoices).toBeDisabled()
    await titleChoices.getByRole('radio', { name: /^Keep my draft/ }).press('Space')
    await applyChoices.press('Enter')

    await expect(save).toBeEnabled()
    await expect(save).toBeFocused()
    expect(requests).toEqual([`GET ${LIST}`, `GET ${CARD}`, `PATCH ${CARD}`, `GET ${CARD}`])
    await save.press('Enter')
    await verifyTrimmedSavedTitle(page, editor)
    expect(payloads).toEqual([3, 4].map(expected_revision => expect.objectContaining({
      expected_revision, changed_fields: ['position_title'], position_title: TRIMMED_TITLE,
    })))
    expect(requests).toEqual([
      `GET ${LIST}`, `GET ${CARD}`, `PATCH ${CARD}`, `GET ${CARD}`, `PATCH ${CARD}`, `GET ${CARD}`, `GET ${ORIGINAL_CARD}`,
    ])
  })
}

for (const width of [1440, 900]) {
  test(`R043-03 shows distinct exact whitespace conflict options at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    const editor = await openTitleCorrection({ page, context, baseURL }, width, 'Coordinator')
    const { dialog, title, save, payloads, restoreSourceTitle, savedTitle, unexpected } = editor
    await title.fill(TRIMMED_TITLE)
    restoreSourceTitle()
    await save.press('Enter')
    await dialog.getByRole('button', { name: 'Read latest Card', exact: true }).press('Enter')
    const choices = dialog.getByRole('group', { name: 'Position title', exact: true })
    const mine = choices.getByRole('radio', { name: /^Keep my draft/ })
    const saved = choices.getByRole('radio', { name: /^Keep the saved value/ })
    await choices.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('exact-whitespace-options.png'), animations: 'disabled' })
    await expect(mine).toHaveAccessibleName(`Keep my draft ${TRIMMED_TITLE}`)
    await expect(saved).toHaveAccessibleName(`Keep the saved value ␠␠${TRIMMED_TITLE}␠␠`)
    await expect(choices.getByText('Spaces are shown as ␠. Tabs and line breaks are marked.', { exact: true })).toBeVisible()
    await (width === 1440 ? mine : saved).press('Space')
    await dialog.getByRole('button', { name: 'Apply choices to draft', exact: true }).press('Enter')
    if (width === 1440) {
      await expect(title).toHaveValue(TRIMMED_TITLE)
      await expect(save).toBeFocused()
      await save.press('Enter')
      await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
      expect(savedTitle()).toEqual({ value: TRIMMED_TITLE, origin: 'user_defined' })
      expect(payloads.at(-1)).toMatchObject({ expected_revision: 4, position_title: TRIMMED_TITLE })
    } else {
      await expect(title).toHaveValue(PADDED_TITLE)
      await expect(save).toBeDisabled()
      expect(savedTitle()).toEqual({ value: PADDED_TITLE, origin: 'source' })
      expect(payloads).toHaveLength(1)
    }
    expect(unexpected).toEqual([])
  })
}

const responsibilityFacts = [
  { value: '  Fahrgastdaten  für den Regionalverkehr prüfen  ', origin: 'source' },
  { value: 'Verkehrsberichte schreiben', origin: 'source' },
  { value: 'Haltestellen erfassen', origin: 'user_defined' },
  { value: 'Haltestellen erfassen', origin: 'source' },
]
const correctedResponsibility = 'Barrierefreie Verkehrsberichte erarbeiten'

test('R045-04 editing a bonus preserves the other compensation entry exactly', async ({ page, context, baseURL }) => {
  const { details } = postingFixture(IMPORT_KEY, TITLE, { kind: 'text', text: TITLE, source_url: null })
  const salary = {
    compensation_type: 'base_salary', minimum_amount: 18, maximum_amount: 24, currency: '  EUR  ',
    period: 'hour', pay_basis: 'gross', applicable_groups: ['  Tarif A  ', ''], payment_conditions: '  Bei Teilzeit\n  ',
  }
  const bonus = { ...salary, compensation_type: 'bonus', minimum_amount: null, maximum_amount: 100, applicable_groups: [], payment_conditions: '' }
  const corrected = { ...bonus, maximum_amount: 150 }
  details.compensation = {
    ...details.compensation, source: { excerpts: ['Tarif plus Bonus'], source_urls: [] },
    entries: [{ ...salary, origin: 'source' }, { ...bonus, origin: 'source' }],
  }
  const original = {
    card_key: CARD_KEY, import_key: IMPORT_KEY, schema_version: 1, revision: 3,
    created_at: '2026-11-29T10:00:00Z', posting: details, posting_alias: null, user_notes: null, tags: [],
  }
  const submissions = []
  await context.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) return route.continue()
    if (url.origin === API && request.method() === 'GET' && [LIST, CARD].includes(url.pathname)) {
      return route.fulfill({ json: url.pathname === LIST ? [original] : original })
    }
    if (url.origin === API && request.method() === 'PATCH' && url.pathname === CARD) {
      submissions.push(request.postDataJSON())
      return route.fulfill({ json: { ...original, revision: 4, posting: { ...details, compensation: {
        ...details.compensation, entries: [details.compensation.entries[0], { ...corrected, origin: 'user_defined' }],
      } } } })
    }
    return route.abort('blockedbyclient')
  })
  await answerAppSettings(context, { emptyHome: true })
  await page.goto('/')
  await page.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
  await page.getByRole('button', { name: `View details: ${TITLE} at Unknown company`, exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  const edit = dialog.getByRole('button', { name: 'Edit card', exact: true })
  await edit.press('Enter')
  const save = dialog.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeDisabled()
  await dialog.getByRole('textbox', { name: 'Salary entry 2 maximum amount', exact: true }).fill('150')
  await save.press('Enter')
  await expect(edit).toBeVisible()
  expect(submissions).toHaveLength(1)
  expect(submissions[0]).toMatchObject({ changed_fields: ['compensation_entries'], compensation_entries: [salary, corrected] })
})

for (const { width, outcome } of [
  { width: 1440, outcome: 'a wrong-origin receipt' },
  { width: 900, outcome: 'a stale revision' },
  { width: 900, outcome: 'a lost receipt and an opposite saved origin' },
]) {
  test(`R045-04 recovers the intended duplicate salary deletion after ${outcome}`, async ({ page, context, baseURL }) => {
    const stale = outcome === 'a stale revision'
    const lost = outcome === 'a lost receipt and an opposite saved origin'
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const { details } = postingFixture(IMPORT_KEY, TITLE, { kind: 'text', text: TITLE, source_url: null })
    const salary = {
      compensation_type: 'base_salary', minimum_amount: 18, maximum_amount: 24, currency: '  EUR  ',
      period: 'hour', pay_basis: 'gross', applicable_groups: ['  Tarif A  ', ''], payment_conditions: '  Bei Teilzeit\n  ',
    }
    const sourced = { ...salary, origin: 'source' }
    const entered = { ...salary, origin: 'user_defined' }
    details.compensation = {
      ...details.compensation, source: { excerpts: ['Tarif plus Bonus'], source_urls: [] }, entries: [sourced, entered],
    }
    const initial = {
      card_key: CARD_KEY, import_key: IMPORT_KEY, schema_version: 1, revision: 3,
      created_at: '2026-11-29T10:00:00Z', posting: details, posting_alias: null, user_notes: null, tags: [],
    }
    const withEntries = (card, revision, entries) => ({
      ...card, revision, posting: { ...card.posting, compensation: { ...card.posting.compensation, entries } },
    })
    const added = { ...sourced, compensation_type: 'allowance', minimum_amount: null, maximum_amount: 100 }
    const revised = withEntries({ ...initial, user_notes: NOTE }, 4, [added, sourced, entered])
    let current = initial
    const calls = []
    const submissions = []
    const unexpected = []
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      const key = `${request.method()} ${url.pathname}`
      if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) return route.continue()
      if (url.origin === API) {
        if (key === `GET ${LIST}` || key === `GET ${CARD}`) {
          calls.push(key)
          return route.fulfill({ json: key === `GET ${LIST}` ? [current] : current })
        }
        if (key === `PATCH ${CARD}`) {
          calls.push(key)
          submissions.push(request.postDataJSON())
          if (submissions.length === 1) {
            if (stale) {
              current = revised
              return route.fulfill({ status: 409, json: { detail: 'posting.card_revision_conflict' } })
            }
            const contradictory = withEntries(initial, 4, [sourced])
            if (lost) {
              current = contradictory
              return route.abort('connectionreset')
            }
            return route.fulfill({ json: contradictory })
          }
          current = withEntries(current, current.revision + 1, [entered])
          return route.fulfill({ json: current })
        }
      }
      unexpected.push(key)
      return route.abort('blockedbyclient')
    })
    await answerAppSettings(context, { emptyHome: true })
    await page.goto('/')
    await page.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${TITLE} at Unknown company`, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    const edit = dialog.getByRole('button', { name: 'Edit card', exact: true })
    await edit.press('Enter')
    await dialog.getByRole('button', { name: 'Delete salary entry 1', exact: true }).press('Enter')
    await dialog.getByRole('group', { name: 'Delete Base Salary entry 1?', exact: true })
      .getByRole('button', { name: 'Delete', exact: true }).press('Enter')
    const save = dialog.getByRole('button', { name: 'Save', exact: true })
    await save.press('Enter')
    const read = dialog.getByRole('button', { name: stale ? 'Read latest Card' : 'Read saved Card', exact: true })
    await expect(read).toBeFocused()
    await expect(save).toBeDisabled()
    expect(submissions[0]).toMatchObject({
      expected_revision: 3, changed_fields: ['compensation_entries'], compensation_entries: [salary], compensation_indices: [1],
    })
    await read.press('Enter')
    if (lost) {
      await expect(dialog.getByText('The saved Card has different changes.', { exact: true })).toBeVisible()
      await dialog.getByRole('button', { name: 'Review changes', exact: true }).press('Enter')
    }
    if (stale || lost) {
      const conflict = dialog.getByRole('group', { name: 'Compensation', exact: true })
      const keepMine = conflict.getByRole('radio', { name: /^Keep my draft/ })
      await expect(keepMine).toHaveAccessibleName(/User-entered$/)
      await expect(conflict.getByRole('radio', { name: /^Keep the saved value/ })).toHaveAccessibleName(/From source/)
      await keepMine.press('Space')
      await dialog.getByRole('button', { name: 'Apply choices to draft', exact: true }).press('Enter')
      if (stale) await expect(dialog.getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue(NOTE)
    }
    await expect(save).toBeFocused()
    await expect(dialog.getByRole('textbox', { name: 'Salary entry 2 maximum amount', exact: true })).toHaveCount(0)
    expect(calls).toEqual([`GET ${LIST}`, `GET ${CARD}`, `PATCH ${CARD}`, `GET ${CARD}`])
    await save.press('Enter')
    await expect(edit).toBeVisible()
    expect(submissions[1]).toMatchObject({
      expected_revision: stale || lost ? 4 : 3, changed_fields: ['compensation_entries'],
      compensation_entries: [salary], compensation_indices: [stale ? 2 : lost ? null : 1],
    })
    expect(current.posting.compensation.entries).toEqual([entered])
    expect(calls).toEqual([`GET ${LIST}`, `GET ${CARD}`, `PATCH ${CARD}`, `GET ${CARD}`, `PATCH ${CARD}`])
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  for (const outcome of ['wrong receipt', 'lost receipt']) {
    test(`R043 provenance detects ${outcome} for an opposite duplicate deletion at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 })
      if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
      const text = 'Haltestellen im Regionalverkehr erfassen'
      const sourced = { value: text, origin: 'source' }
      const entered = { value: text, origin: 'user_defined' }
      const { details } = postingFixture(IMPORT_KEY, TITLE, { kind: 'text', text: TITLE, source_url: null })
      details.role_content.responsibilities = [sourced, entered]
      let card = { card_key: CARD_KEY, import_key: IMPORT_KEY, created_at: '2026-11-29T10:00:00Z', schema_version: 1,
        revision: 3, posting: details, posting_alias: null, user_notes: null, tags: [] }
      const calls = []
      const submitted = []
      const unexpected = []
      await context.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        const key = `${request.method()} ${url.pathname}`
        if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) return route.continue()
        if (url.origin === API) {
          if (key === `GET ${LIST}` || key === `GET ${CARD}`) {
            calls.push(key)
            return route.fulfill({ json: key === `GET ${LIST}` ? [card] : card })
          }
          if (key === `PATCH ${CARD}`) {
            calls.push(key)
            submitted.push(request.postDataJSON())
            card = { ...card, revision: 4, posting: { ...card.posting,
              role_content: { ...card.posting.role_content, responsibilities: [entered] } } }
            return outcome === 'lost receipt' ? route.abort('connectionreset') : route.fulfill({ json: card })
          }
        }
        unexpected.push(key)
        return route.abort('blockedbyclient')
      })
      await answerAppSettings(context, { emptyHome: true })
      await page.goto('/')
      await page.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
      await page.getByRole('button', { name: `View details: ${TITLE} at Unknown company`, exact: true }).press('Enter')
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
      await dialog.getByRole('button', { name: 'Delete responsibility 2', exact: true }).press('Enter')
      await dialog.getByRole('group', { name: 'Delete this responsibility?', exact: true })
        .getByRole('button', { name: 'Delete', exact: true }).press('Enter')
      const save = dialog.getByRole('button', { name: 'Save', exact: true })
      await save.press('Enter')
      const read = dialog.getByRole('button', { name: 'Read saved Card', exact: true })
      await expect(read).toBeFocused()
      await expect(save).toBeDisabled()
      await expect(dialog.getByRole('textbox', { name: 'Responsibility 1', exact: true })).toHaveValue(text)
      expect(submitted[0]).toMatchObject({ expected_revision: 3, responsibilities: [text], responsibility_indices: [0] })
      await read.press('Enter')
      await expect(dialog.getByText('The saved Card has different changes.', { exact: true })).toBeVisible()
      await expect(dialog.getByText('The saved Card matches the submitted changes.', { exact: true })).toHaveCount(0)
      await dialog.getByRole('button', { name: 'Review changes', exact: true }).press('Enter')
      const conflict = dialog.getByRole('group', { name: 'Responsibilities', exact: true })
      const keepWording = conflict.getByRole('radio', { name: /^Keep my draft with missing sources as user-entered/ })
      const keepSaved = conflict.getByRole('radio', { name: /^Keep the saved value/ })
      await expect(keepWording).toHaveAccessibleName(`Keep my draft with missing sources as user-entered ${text} · User-entered`)
      await expect(keepSaved).toHaveAccessibleName(`Keep the saved value ${text} · User-entered`)
      await expect(conflict.getByText('Keeping your draft marks entries whose source is unavailable as user-entered.', { exact: true })).toBeVisible()
      await conflict.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('exact-source-conflict.png'), animations: 'disabled' })
      await (width === 1440 ? keepWording : keepSaved).press('Space')
      await dialog.getByRole('button', { name: 'Apply choices to draft', exact: true }).press('Enter')
      await expect(save).toBeDisabled()
      await expect(dialog.getByRole('textbox', { name: 'Responsibility 1', exact: true })).toHaveValue(text)
      expect(card.posting.role_content.responsibilities).toEqual([entered])
      expect(calls).toEqual([`GET ${LIST}`, `GET ${CARD}`, `PATCH ${CARD}`, `GET ${CARD}`])
      expect(unexpected).toEqual([])
    })
  }
}

for (const width of [1440, 900]) {
  test(`R043-01 Card edits and removes responsibilities without rewriting untouched facts at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const { details } = postingFixture(IMPORT_KEY, TITLE, { kind: 'text', text: TITLE, source_url: null })
    details.role_content.responsibilities = responsibilityFacts
    const original = { card_key: CARD_KEY, import_key: IMPORT_KEY, schema_version: 1, revision: 0,
      created_at: '2026-11-29T10:00:00Z', posting: details, posting_alias: null, user_notes: null, tags: [] }
    let current = { ...structuredClone(original), revision: 3 }
    const requests = []
    const unexpected = []
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      const key = `${request.method()} ${url.pathname}`
      if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
        return route.continue()
      }
      if (url.origin === API) {
        if (key === `GET ${LIST}`) return route.fulfill({ json: [current] })
        if (key === `GET ${CARD}`) return route.fulfill({ json: current })
        if (key === `GET ${ORIGINAL_CARD}`) return route.fulfill({ json: original })
        if (key === `PATCH ${CARD}`) {
          const body = request.postDataJSON()
          requests.push(body)
          if (body.expected_revision !== current.revision) {
            return route.fulfill({ status: 409, json: { detail: 'posting.card_revision_conflict' } })
          }
          const prior = current.posting.role_content.responsibilities
          const updated = body.responsibilities.map((value, pos) => {
            const retained = body.responsibility_indices?.[pos]
            if (Number.isInteger(retained)) {
              expect(prior[retained].value).toBe(value)
              return prior[retained]
            }
            return { value, origin: body.responsibility_indices
              ? 'user_defined' : responsibilityFacts.find(fact => fact.value === value)?.origin ?? 'user_defined' }
          })
          current = { ...current, revision: current.revision + 1,
            posting: { ...current.posting, role_content: { ...current.posting.role_content, responsibilities: updated } } }
          return route.fulfill({ json: current })
        }
      }
      unexpected.push(key)
      return route.abort('blockedbyclient')
    })
    await answerAppSettings(context, { emptyHome: true })
    await page.goto('/')
    await page.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${TITLE} at Unknown company`, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    const edit = dialog.getByRole('button', { name: 'Edit card', exact: true })
    const save = dialog.getByRole('button', { name: 'Save', exact: true })
    await edit.press('Enter')
    const first = dialog.getByRole('textbox', { name: 'Responsibility 1', exact: true })
    const second = dialog.getByRole('textbox', { name: 'Responsibility 2', exact: true })
    await expect(first).toHaveValue(responsibilityFacts[0].value)
    await second.fill(`  ${correctedResponsibility}  `)
    await second.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('responsibility-edit.png'), animations: 'disabled' })
    await save.press('Enter')
    await expect(edit).toBeVisible()
    expect(requests[0].responsibilities).toEqual([responsibilityFacts[0].value, correctedResponsibility,
      responsibilityFacts[2].value, responsibilityFacts[3].value])
    expect(requests[0]).toMatchObject({ changed_fields: ['responsibilities'], responsibility_indices: [0, null, 2, 3] })
    const corrected = { value: correctedResponsibility, origin: 'user_defined' }
    expect(current.posting.role_content.responsibilities).toEqual([responsibilityFacts[0], corrected, ...responsibilityFacts.slice(2)])

    await edit.press('Enter')
    const remove = width === 1440 ? 3 : 4
    const retained = remove === 3 ? 3 : 2
    await dialog.getByRole('button', { name: `Delete responsibility ${remove}`, exact: true }).press('Enter')
    await dialog.getByRole('button', { name: 'Delete', exact: true }).press('Enter')
    if (width === 900) {
      const prior = current.posting.role_content.responsibilities
      current = { ...current, revision: 5,
        posting: { ...current.posting, role_content: { ...current.posting.role_content,
          responsibilities: [prior[3], ...prior.slice(0, 3)] } } }
    }
    await save.press('Enter')
    if (width === 900) {
      await dialog.getByRole('button', { name: 'Read latest Card', exact: true }).press('Enter')
      await dialog.getByRole('group', { name: 'Responsibilities', exact: true })
        .getByRole('radio', { name: /^Keep my draft/ }).press('Space')
      await dialog.getByRole('button', { name: 'Apply choices to draft', exact: true }).press('Enter')
      await expect(save).toBeFocused()
      await save.press('Enter')
      expect(requests[1].responsibility_indices).toEqual([0, 1, 2])
    }
    await expect(edit).toBeVisible()
    expect(requests.at(-1)).toMatchObject({ expected_revision: width === 900 ? 5 : 4, changed_fields: ['responsibilities'],
      responsibility_indices: width === 900 ? [1, 2, 3] : [0, 1, retained] })
    expect(current.posting.role_content.responsibilities).toEqual([responsibilityFacts[0], corrected, responsibilityFacts[retained]])
    expect(original.posting.role_content.responsibilities).toEqual(responsibilityFacts)
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R047-10 an equal salary replacement needs a newly saved occurrence at ${width}×1000`, async ({ page, context, baseURL }) => {
    const { details } = postingFixture(IMPORT_KEY, TITLE, { kind: 'text', text: TITLE, source_url: null })
    const values = { compensation_type: 'base_salary', minimum_amount: null, maximum_amount: 25,
      currency: null, period: null, pay_basis: 'unknown', applicable_groups: [], payment_conditions: null }
    details.compensation.entries = [{ ...values, origin: 'user_defined' }]
    let saved = { card_key: CARD_KEY, import_key: IMPORT_KEY, schema_version: 1, revision: 3,
      created_at: '2026-11-29T10:00:00Z', posting: details, posting_alias: null, user_notes: null, tags: [],
      compensation_lineage: [{ key: 'row:0', original: { ...values, origin: 'source', maximum_amount: 20 } }] }
    const requests = []
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
        return route.continue()
      }
      if (url.origin === API && request.method() === 'GET' && [LIST, CARD].includes(url.pathname)) {
        return route.fulfill({ json: url.pathname === LIST ? [saved] : saved })
      }
      if (url.origin !== API || request.method() !== 'PATCH' || url.pathname !== CARD) return route.abort('blockedbyclient')
      requests.push(request.postDataJSON())
      if (requests.length === 1) return width === 1440 ? route.abort('failed') : route.fulfill({ json: saved })
      saved = { ...saved, revision: 4, compensation_lineage: [{ key: 'added:verified-replacement', original: null }] }
      return route.fulfill({ json: saved })
    })
    await answerAppSettings(context, { emptyHome: true })
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')
    await page.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${TITLE} at Unknown company`, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    const edit = dialog.getByRole('button', { name: 'Edit card', exact: true })
    await edit.press('Enter')
    await dialog.getByRole('button', { name: 'Delete salary entry 1', exact: true }).press('Enter')
    await dialog.getByRole('group', { name: 'Delete Base Salary entry 1?', exact: true })
      .getByRole('button', { name: 'Delete', exact: true }).press('Enter')
    await dialog.getByRole('button', { name: 'Add salary entry', exact: true }).press('Enter')
    await dialog.getByRole('group', { name: 'Add salary entry', exact: true }).getByRole('button', { name: 'Base salary', exact: true }).press('Enter')
    await dialog.getByRole('textbox', { name: 'Salary entry 1 maximum amount', exact: true }).fill('25')
    const save = dialog.getByRole('button', { name: 'Save', exact: true })
    await save.press('Enter')
    const read = dialog.getByRole('button', { name: 'Read saved Card', exact: true })
    await expect(read).toBeFocused()
    await read.press('Enter')
    await expect(dialog.getByText('The saved Card is unchanged.', { exact: true })).toBeVisible()
    await expect(dialog.getByText('The saved Card matches the submitted changes.', { exact: true })).toHaveCount(0)
    await expect(save).toBeEnabled()
    await save.press('Enter')
    await expect(edit).toBeVisible()
    expect(requests).toHaveLength(2)
    expect(requests[0]).toMatchObject({ compensation_indices: [null], compensation_entries: [values] })
    expect(requests[1]).toEqual(requests[0])
    expect(saved.compensation_lineage).toEqual([{ key: 'added:verified-replacement', original: null }])
  })
}

for (const [width, receiptIssue] of [[1440, null], [900, 'swapped'], [900, 'missing'], [1440, 'changed evidence']]) {
  test(`R047-10 keeps source on a stable salary row at ${width}×1000 (${receiptIssue ?? 'confirmed'})`, async ({ page, context, baseURL }, testInfo) => {
    const otherTab = await context.newPage()
    const { details } = postingFixture(IMPORT_KEY, TITLE, { kind: 'text', text: TITLE, source_url: null })
    const salary = {
      compensation_type: 'base_salary', minimum_amount: 18, maximum_amount: 24, currency: 'EUR',
      period: 'hour', pay_basis: 'gross', applicable_groups: [], payment_conditions: null,
    }
    const originalLineage = [
      { key: 'row:0', original: { ...salary, origin: 'source' } },
      { key: 'row:1', original: null },
    ]
    let current = {
      card_key: CARD_KEY, import_key: IMPORT_KEY, schema_version: 1, revision: 3,
      created_at: '2026-11-29T10:00:00Z', posting: {
        ...details, compensation: {
          ...details.compensation,
          source: { excerpts: ['Tarif plus Bonus'], source_urls: [] },
          entries: [{ ...salary, origin: 'source' }, { ...salary, origin: 'user_defined' }],
        },
      },
      posting_alias: null, user_notes: null, tags: [],
      ...(width === 900 && { compensation_lineage: originalLineage }),
    }
    const submissions = []
    const pageErrors = []
    let missingLineageRead = receiptIssue === 'missing'
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
        return route.continue()
      }
      if (url.origin === API && request.method() === 'GET' && [LIST, CARD].includes(url.pathname)) {
        if (url.pathname === CARD && submissions.length === 3 && missingLineageRead) {
          missingLineageRead = false
          return route.fulfill({ json: { ...current, compensation_lineage: undefined } })
        }
        return route.fulfill({ json: url.pathname === LIST ? [current] : current })
      }
      if (url.origin !== API || request.method() !== 'PATCH' || url.pathname !== CARD) {
        return route.abort('blockedbyclient')
      }
      const submission = request.postDataJSON()
      submissions.push(submission)
      if (submission.expected_revision !== current.revision) {
        return route.fulfill({ status: 409, json: { detail: 'posting.card_revision_conflict' } })
      }
      const priorLineage = current.compensation_lineage ?? originalLineage
      const lineage = submission.compensation_indices.map((index, position) =>
        index === null ? { key: `added:fixture-${position}`, original: null } : priorLineage[index])
      const entries = submission.compensation_entries.map((entry, index) => ({
        ...entry, origin: lineage[index].original?.maximum_amount === entry.maximum_amount
          ? lineage[index].original.origin : 'user_defined',
      }))
      current = { ...current, revision: current.revision + 1, compensation_lineage: lineage, posting: {
        ...current.posting, compensation: { ...current.posting.compensation, entries },
      } }
      let receipt = current
      if (submissions.length === 3 && receiptIssue === 'swapped') {
        receipt = { ...current, compensation_lineage: lineage.toReversed() }
      }
      if (submissions.length === 3 && receiptIssue === 'missing') {
        receipt = { ...current, compensation_lineage: undefined }
      }
      if (submissions.length === 3 && receiptIssue === 'changed evidence') {
        receipt = { ...current, compensation_lineage: lineage.map(row => ({
          ...row, original: row.original ? { ...row.original, origin: 'user_defined' } : null,
        })) }
      }
      return route.fulfill({ json: receipt })
    })
    await answerAppSettings(context, { emptyHome: true })
    for (const tab of [page, otherTab]) {
      tab.on('pageerror', error => pageErrors.push(error.message))
      await tab.setViewportSize({ width, height: 1000 })
      if (width === 900) await tab.emulateMedia({ reducedMotion: 'reduce' })
      await tab.goto('/')
      await tab.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
      await tab.getByRole('button', { name: `View details: ${TITLE} at Unknown company`, exact: true }).press('Enter')
      if (tab === page) {
        const dialog = tab.getByRole('dialog')
        const first = dialog.getByRole('listitem', { name: 'Salary entry 1', exact: true })
        const second = dialog.getByRole('listitem', { name: 'Salary entry 2', exact: true })
        await expect(first.getByText('From source', { exact: true })).toBeVisible()
        await expect(second.getByText('User-entered', { exact: true })).toBeVisible()
      }
      await tab.getByRole('dialog').getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    }
    const mine = page.getByRole('dialog')
    const other = otherTab.getByRole('dialog')
    await mine.getByRole('textbox', { name: 'Salary entry 2 maximum amount', exact: true }).fill('30')
    await other.getByRole('textbox', { name: 'Salary entry 1 maximum amount', exact: true }).fill('25')
    await other.getByRole('button', { name: 'Save', exact: true }).press('Enter')
    await expect(other.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
    const save = mine.getByRole('button', { name: 'Save', exact: true })
    await save.press('Enter')
    await mine.getByRole('button', { name: 'Read latest Card', exact: true }).press('Enter')
    const keep = mine.getByRole('group', { name: 'Compensation', exact: true }).getByRole('radio', { name: /^Keep my draft/ })
    await expect(keep).toHaveAccessibleName(/maximum 24.*From source.*maximum 30.*User-entered/)
    await expect(mine.getByText('Keeping your draft marks entries whose source is unavailable as user-entered.')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('compensation-conflict.png') })
    await keep.press('Space')
    await mine.getByRole('button', { name: 'Apply choices to draft', exact: true }).press('Enter')
    await save.press('Enter')
    if (receiptIssue) {
      const read = mine.getByRole('button', { name: 'Read saved Card', exact: true })
      await expect(read).toBeFocused()
      await read.press('Enter')
      if (receiptIssue === 'missing') {
        await expect(mine.getByText('Could not read the saved Card. Your draft is still here. Try reading it again.', { exact: true })).toBeVisible()
        await expect(mine.getByRole('button', { name: 'Use saved version', exact: true })).toHaveCount(0)
        await read.press('Enter')
      }
      await expect(mine.getByText('The saved Card matches the submitted changes.', { exact: true })).toBeVisible()
      await mine.getByRole('button', { name: 'Use saved version', exact: true }).press('Enter')
    }
    await expect(mine.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
    expect(submissions).toHaveLength(3)
    expect(submissions[2]).toMatchObject({ expected_revision: 4, compensation_indices: [0, 1] })
    expect(current.posting.compensation.entries.map(({ maximum_amount, origin }) => [maximum_amount, origin]))
      .toEqual([[24, 'source'], [30, 'user_defined']])
    expect(pageErrors).toEqual([])
  })
}

const EDIT_WORKSPACE_FILE_A = 'a'.repeat(64)
const EDIT_WORKSPACE_FILE_B = 'b'.repeat(64)
const EDIT_WORKSPACE_HEADER = 'tracer-card-edit-workspace-file'
const EDIT_WORKSPACE_EXPECTED_HEADER = 'tracer-expected-card-edit-workspace-file'
const EDIT_CARD = CARD + '/workspace-edit'

for (const { width, lostReceipt } of [{ width: 1440, lostReceipt: false }, { width: 900, lostReceipt: true }]) {
  test(`Card editing keeps the original workspace at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (lostReceipt) await page.emulateMedia({ reducedMotion: 'reduce' })
    const { details } = postingFixture(IMPORT_KEY, TITLE, { kind: 'text', text: TITLE, source_url: null })
    let original = {
      card_key: CARD_KEY, import_key: IMPORT_KEY, schema_version: 1, revision: 3,
      created_at: '2026-11-29T10:00:00Z', posting: details, posting_alias: null,
      user_notes: null, tags: [],
    }
    const foreignAlias = 'Identical key in different workspace (DEMO)'
    const foreign = { ...original, posting_alias: foreignAlias, user_notes: NOTE }
    const requests = []
    const unexpected = []
    let workspace = EDIT_WORKSPACE_FILE_A
    let omitScope = false
    let legacyService = false
    let conflictingReceipt = false
    let originalWrites = 0
    let foreignWrites = 0

    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      const key = `${request.method()} ${url.pathname}`
      if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
        await route.continue()
        return
      }
      if (url.origin === API && key === `GET ${LIST}`) {
        await route.fulfill({ json: [original] })
        return
      }
      if (url.origin === API && key === `GET ${CARD}`) {
        requests.push({ key, expected: request.headers()[EDIT_WORKSPACE_EXPECTED_HEADER] })
        await route.fulfill({
          headers: omitScope ? {} : {
            'access-control-expose-headers': EDIT_WORKSPACE_HEADER,
            [EDIT_WORKSPACE_HEADER]: workspace,
          },
          json: workspace === EDIT_WORKSPACE_FILE_A ? original : foreign,
        })
        return
      }
      if (url.origin === API && [`PATCH ${CARD}`, `PATCH ${EDIT_CARD}`].includes(key)) {
        const expected = request.headers()[EDIT_WORKSPACE_EXPECTED_HEADER]
        const body = request.postDataJSON()
        requests.push({ key, expected, body })
        if (legacyService && key === `PATCH ${EDIT_CARD}`) {
          await route.fulfill({ status: 404, json: { detail: 'Posting card not found' } })
          return
        }
        if (key === `PATCH ${EDIT_CARD}` && expected !== workspace) {
          await route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
          return
        }
        if (workspace === EDIT_WORKSPACE_FILE_B) {
          foreignWrites += 1
          await route.fulfill({ json: { ...foreign, revision: original.revision + 1 } })
          return
        }
        originalWrites += 1
        original = { ...original, revision: 4, user_notes: body.user_notes }
        if (lostReceipt && originalWrites === 1) {
          await route.abort('failed')
          return
        }
        await route.fulfill({
          headers: {
            'access-control-expose-headers': EDIT_WORKSPACE_HEADER,
            [EDIT_WORKSPACE_HEADER]: conflictingReceipt ? EDIT_WORKSPACE_FILE_B : workspace,
          },
          json: original,
        })
        return
      }
      unexpected.push(key)
      await route.abort('blockedbyclient')
    })
    await answerAppSettings(context, { emptyHome: true })
    await page.goto('/')
    await page.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${TITLE} at Unknown company`, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
    const note = dialog.getByRole('textbox', { name: 'Notes', exact: true })
    const save = dialog.getByRole('button', { name: 'Save', exact: true })
    const verify = dialog.getByRole('button', { name: 'Check original workspace', exact: true })
    const read = dialog.getByRole('button', { name: 'Read saved Card', exact: true })
    await note.fill(NOTE)

    if (!lostReceipt) workspace = EDIT_WORKSPACE_FILE_B
    await save.press('Enter')
    if (lostReceipt) {
      await expect(read).toBeFocused()
      workspace = EDIT_WORKSPACE_FILE_B
      await read.press('Enter')
    }
    await expect(verify).toBeFocused()
    await expect(dialog.getByText('The local workspace changed.', { exact: true })).toBeVisible()
    await expect(note).toHaveValue(NOTE)
    await expect(save).toBeDisabled()
    await expect(dialog.getByText(foreignAlias, { exact: true })).toHaveCount(0)
    expect(requests[1]).toMatchObject({
      key: `PATCH ${EDIT_CARD}`, expected: EDIT_WORKSPACE_FILE_A,
      body: { expected_revision: 3, changed_fields: ['user_notes'], user_notes: NOTE },
    })
    expect(foreignWrites).toBe(0)
    await page.screenshot({ path: testInfo.outputPath('workspace-changed.png') })

    omitScope = true
    await verify.press('Enter')
    await expect(verify).toBeFocused()
    await expect(verify).toBeEnabled()
    await expect(dialog.getByText('The original workspace could not be verified.', { exact: true })).toBeVisible()
    await expect(note).toHaveValue(NOTE)
    await expect(dialog.getByText(foreignAlias, { exact: true })).toHaveCount(0)

    workspace = EDIT_WORKSPACE_FILE_A
    omitScope = false
    await verify.press('Enter')
    if (lostReceipt) {
      const useSaved = dialog.getByRole('button', { name: 'Use saved version', exact: true })
      await expect(useSaved).toBeFocused()
      await useSaved.press('Enter')
    } else {
      await expect(save).toBeFocused()
      await expect(note).toHaveValue(NOTE)
      legacyService = true
      await save.press('Enter')
      await expect(verify).toBeFocused()
      await expect(dialog.getByText('The original workspace could not be verified.', { exact: true })).toBeVisible()
      await expect(note).toHaveValue(NOTE)
      expect(originalWrites).toBe(0)

      legacyService = false
      await verify.press('Enter')
      await expect(save).toBeFocused()
      conflictingReceipt = true
      await save.press('Enter')
      await expect(read).toBeFocused()
      await read.press('Enter')
      await dialog.getByRole('button', { name: 'Use saved version', exact: true }).press('Enter')
    }
    await expect(dialog.getByText(NOTE, { exact: true })).toBeVisible()
    expect(originalWrites).toBe(1)
    expect(foreignWrites).toBe(0)
    expect(requests.filter(step => step.key === `PATCH ${CARD}`)).toEqual([])
    expect(requests.slice(1).every(step => step.expected === EDIT_WORKSPACE_FILE_A)).toBe(true)
    expect(unexpected).toEqual([])
  })
}
