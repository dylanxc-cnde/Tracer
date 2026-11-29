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
