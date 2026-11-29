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
          requests.push(key)
          payloads.push(request.postDataJSON())
          await route.fulfill({ json: payloads.length === 1 ? contradictory : { ...card, revision: 4, user_notes: NOTE } })
          return
        }
      }
      unexpected.push(key)
      await route.abort('blockedbyclient')
    })
    await answerAppSettings(context)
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

async function openTitleCorrection({ page, context, baseURL }, width, initialTitle) {
  await page.setViewportSize({ width, height: 1000 })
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
  await answerAppSettings(context)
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
