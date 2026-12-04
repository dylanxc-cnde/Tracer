import { expect, test } from '@playwright/test'
import { answerAppSettings } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const API = 'http://127.0.0.1:8000'
const LIST_PATH = '/posting/card'
const CARD_KEY = 'a0000000-0000-4000-8000-000000000071'
const IMPORT_KEY = 'a0000000-0000-4000-8000-000000000072'
const CURRENT_PATH = `${LIST_PATH}/${CARD_KEY}`
const ORIGINAL_PATH = `${CURRENT_PATH}/original`
const RECEIPT_PATH = `${CURRENT_PATH}/source-receipt`
const CHECKS_PATH = `${CURRENT_PATH}/source-checks`
const HISTORY_PATH = `/market/observation/card-history/${CARD_KEY}`
const FILE_HEADER = 'Tracer-Card-Edit-Workspace-File'
const EXPECTED_FILE_HEADER = 'tracer-expected-card-edit-workspace-file'
const ORIGINAL_FILE = 'a'.repeat(64)
const COPIED_FILE = 'b'.repeat(64)
const workspaceHeaders = file => ({ [FILE_HEADER]: file, 'Access-Control-Expose-Headers': FILE_HEADER })
const TITLE = 'Werkstudent (m/w/d) für barrierefreie Fahrgastinformation und regionale Nahverkehrsplanung (DEMO)'
const SUBMITTED_AT = '2026-11-24T09:10:00.000Z'
const SOURCE_URL = 'https://stellenbeispiel.invalid/jobs/werkstudent-fahrgastinformationssysteme-und-nahverkehrsplanung?quelle=campus&sprache=de'
const CURRENT_URL = 'https://stellenbeispiel.invalid/aktuell/werkstudent-verkehrsplanung'
const CARD_LABELS = {
  en: { nav: 'Main navigation', library: 'Card library', view: 'View details', at: 'at', company: 'Unknown company', source: 'Import source' },
  fr: { nav: 'Navigation principale', library: 'Fiches de poste', view: 'Voir la fiche', at: 'chez', company: 'Entreprise non précisée', source: 'Source de l’import' },
}

async function openCard({ page, context, baseURL }, { receipt, failFirst = false, original = false, source, onSourceChecks, workspaceFile, locale = 'en', userNotes = null }) {
  const posting = postingFixture(IMPORT_KEY, TITLE, source).details
  posting.identity.canonical_posting_url = { origin: 'user_defined', value: CURRENT_URL }
  const card = {
    card_key: CARD_KEY, import_key: IMPORT_KEY, schema_version: 1, created_at: '2026-11-27T10:00:00Z',
    posting, posting_alias: null, user_notes: userNotes, tags: [],
  }
  const calls = []
  const checkCalls = []
  const unexpected = []
  let receiptReads = 0

  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === API && url.pathname === CHECKS_PATH && onSourceChecks) {
      checkCalls.push(request.method())
      await onSourceChecks(route, request)
      return
    }
    if (url.origin === API && request.method() === 'GET') {
      calls.push(url.pathname)
      if (url.pathname === LIST_PATH) {
        await route.fulfill({ json: [card], headers: workspaceFile ? workspaceHeaders(workspaceFile) : {} })
        return
      }
      if (url.pathname === (original ? ORIGINAL_PATH : CURRENT_PATH)) {
        await route.fulfill({ json: card, headers: workspaceFile ? workspaceHeaders(workspaceFile) : {} })
        return
      }
      if (url.pathname === RECEIPT_PATH) {
        receiptReads += 1
        if (failFirst && receiptReads === 1) {
          await route.fulfill({ status: 503, json: { detail: 'Synthetic receipt storage error' } })
          return
        }
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify(receipt) })
        return
      }
    }
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
      await route.continue()
      return
    }
    unexpected.push(`${request.method()} ${request.url()}`)
    await route.abort('blockedbyclient')
  })
  await answerAppSettings(context, { emptyHome: true })
  await context.routeWebSocket('**/*', (socket) => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') {
      socket.connectToServer()
      return
    }
    unexpected.push(`WebSocket ${socket.url()}`)
    socket.close()
  })

  await page.goto('/')
  if (locale !== 'en') await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption(locale)
  const labels = CARD_LABELS[locale]
  await page.getByRole('navigation', { name: labels.nav }).getByRole('button', { name: labels.library, exact: true }).click()
  const buttonName = original ? `View first card version: ${TITLE}` : `${labels.view}: ${TITLE} ${labels.at} ${labels.company}`
  const opener = page.getByRole('button', { name: buttonName, exact: true })
  await opener.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: TITLE, exact: true })).toBeVisible()
  const summary = dialog.getByText(labels.source, { exact: true })
  const disclosure = summary.locator('..')
  await expect(summary).toBeVisible()
  await expect(disclosure).not.toHaveAttribute('open', '')
  expect(calls).toEqual([LIST_PATH, original ? ORIGINAL_PATH : CURRENT_PATH])
  return { dialog, opener, summary, disclosure, calls, checkCalls, unexpected }
}

const TEXT_SOURCE = { kind: 'text', text: 'Synthetischer Ausschreibungstext für den Browser-Test.', source_url: null }
const CASES = [
  { source: { kind: 'url', url: SOURCE_URL }, label: 'Submitted link', url: SOURCE_URL, original: false },
  { source: TEXT_SOURCE, label: 'Pasted text', url: null, original: true },
]

for (const { source, label, url, original } of CASES) {
  test(`Card import source lazily reads the receipt for ${label.toLowerCase()} in the Card viewer`, async ({ page, context, baseURL }) => {
    const receipt = { kind: source.kind, submitted_at: SUBMITTED_AT, source_url: url }
    const { dialog, summary, disclosure, calls, unexpected } = await openCard({ page, context, baseURL }, { source, receipt, original })
    await summary.focus()
    await page.keyboard.press('Enter')
    await expect(summary).toBeFocused()
    await expect(disclosure.getByText(label, { exact: true })).toBeVisible()
    await expect(disclosure.getByText('Submitted', { exact: true })).toBeVisible()
    await expect(disclosure.locator('time')).toHaveAttribute('datetime', SUBMITTED_AT)
    if (url) {
      const link = disclosure.getByRole('link', { name: url, exact: true })
      await expect(link).toBeVisible()
      await expect(link).toHaveAttribute('href', url)
      await expect(disclosure.getByRole('link')).toHaveCount(1)
      await expect(disclosure).not.toContainText(CURRENT_URL)
    } else {
      await expect(disclosure.getByRole('link')).toHaveCount(0)
      await expect(disclosure).not.toContainText(TEXT_SOURCE.text)
      await expect(dialog.getByRole('button', { name: 'Edit card' })).toHaveCount(0)
    }
    await expect(dialog.getByRole('checkbox', { name: 'Show sources' })).not.toBeChecked()
    expect(calls).toEqual([LIST_PATH, original ? ORIGINAL_PATH : CURRENT_PATH, RECEIPT_PATH])
    expect(unexpected).toEqual([])
  })
}

test('Card import source retries a failed read and reports an unavailable receipt', async ({ page, context, baseURL }) => {
  const { summary, disclosure, calls, unexpected } = await openCard(
    { page, context, baseURL }, { source: TEXT_SOURCE, receipt: null, failFirst: true },
  )
  const unavailable = disclosure.getByText('No source available', { exact: true })
  const error = disclosure.getByText('Could not load the import source.', { exact: true })
  const retry = disclosure.getByRole('button', { name: 'Retry', exact: true })
  await summary.focus()
  await page.keyboard.press('Enter')
  await expect(error).toBeVisible()
  await expect(unavailable).toBeHidden()
  expect(calls).toEqual([LIST_PATH, CURRENT_PATH, RECEIPT_PATH])

  await retry.focus()
  await page.keyboard.press('Enter')
  await expect(unavailable).toBeVisible()
  await expect(summary).toBeFocused()
  await expect(error).toBeHidden()
  await expect(retry).toHaveCount(0)
  await expect(disclosure.getByRole('link')).toHaveCount(0)
  await expect(disclosure.getByText('Submitted', { exact: true })).toHaveCount(0)
  expect(calls).toEqual([LIST_PATH, CURRENT_PATH, RECEIPT_PATH, RECEIPT_PATH])
  expect(unexpected).toEqual([])
})

const LINK_SOURCE = { kind: 'url', url: SOURCE_URL }
const LINK_RECEIPT = { kind: 'url', submitted_at: SUBMITTED_AT, source_url: SOURCE_URL }
const RECORDED_AT = '2026-11-27T12:34:56Z'

test('Card rechecks the import receipt when a quick close and reopen share one browser event', async ({ page, context, baseURL }) => {
  const { summary, disclosure, calls, unexpected } = await openCard({ page, context, baseURL }, {
    source: LINK_SOURCE, receipt: LINK_RECEIPT,
  })
  await summary.press('Enter')
  const sourceLink = disclosure.getByRole('link', { name: SOURCE_URL, exact: true })
  await expect(sourceLink).toBeVisible()
  expect(calls).toEqual([LIST_PATH, CURRENT_PATH, RECEIPT_PATH])

  let refreshed = 0
  await context.route(`${API}${RECEIPT_PATH}`, async route => {
    refreshed += 1
    await route.fulfill({ contentType: 'application/json', body: 'null' })
  })
  await disclosure.evaluate(element => {
    element.open = false
    element.open = true
  })
  await expect(disclosure.getByText('No source available', { exact: true })).toBeVisible()
  await expect(sourceLink).toHaveCount(0)
  expect(refreshed).toBe(1)
  expect(unexpected).toEqual([])
})

async function expandChecks(summary, disclosure, checkCalls) {
  await summary.press('Enter')
  const checkSummary = disclosure.getByText('Source checks', { exact: true })
  await expect(checkSummary).toBeVisible()
  expect(checkCalls).toEqual([])
  await checkSummary.press('Enter')
  return checkSummary.locator('..')
}

test('Saved jobs localize source checks in French at 900×1000', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const userNotes = 'Rückfrage — vérifier les horaires · 笔记 (DEMO)'
  let reads = 0
  let saved
  const { dialog, opener, summary, disclosure, checkCalls, unexpected } = await openCard({ page, context, baseURL }, {
    locale: 'fr', userNotes, source: LINK_SOURCE, receipt: LINK_RECEIPT,
    onSourceChecks: async (route, request) => {
      if (request.method() === 'GET') {
        if (++reads === 1) return route.fulfill({ status: 503, json: { detail: 'Synthetic read failure' } })
        return route.fulfill({ json: [] })
      }
      saved = request.postDataJSON()
      return route.fulfill({ status: 201, json: { ...saved, recorded_at: RECORDED_AT } })
    },
  })
  await summary.press('Enter')
  await expect(disclosure.getByRole('link', { name: SOURCE_URL, exact: true })).toBeVisible()
  const checkSummary = disclosure.getByText('Vérifications de la source', { exact: true })
  await checkSummary.press('Enter')
  const checks = checkSummary.locator('..')
  const select = checks.getByRole('combobox', { name: 'Résultat de la vérification', exact: true })
  const save = checks.getByRole('button', { name: 'Enregistrer la vérification', exact: true })
  await expect(checks.getByRole('alert')).toHaveText('Impossible de charger les vérifications de la source.')
  await checks.getByRole('button', { name: 'Recharger les vérifications de la source' }).press('Enter')
  await expect(checks.getByText('Aucune vérification de la source pour le moment.', { exact: true })).toBeVisible()
  await expect(select.getByRole('option')).toHaveText(['Choisir un résultat', 'Annonce toujours en ligne', 'Annonce retirée', 'Impossible à confirmer'])
  await expect(save).toBeDisabled()
  await select.selectOption('listed')
  await expect(save).toBeEnabled()
  expect(checkCalls).toEqual(['GET', 'GET'])
  await save.press('Enter')
  await expect(checks.getByText('Vérification enregistrée.', { exact: true })).toBeVisible()
  await expect(checks.getByRole('listitem')).toContainText('Annonce toujours en ligne')
  await expect(checks.locator('time')).toHaveAttribute('datetime', RECORDED_AT)
  await expect(checkSummary).toBeFocused()
  await expect(disclosure.getByRole('link', { name: SOURCE_URL, exact: true })).toHaveAttribute('href', SOURCE_URL)
  await expect(dialog.getByText(userNotes, { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(opener).toBeFocused()
  expect(saved).toEqual({ check_id: expect.stringMatching(/^[0-9a-f-]{36}$/), result: 'listed' })
  expect(checkCalls).toEqual(['GET', 'GET', 'POST'])
  expect(unexpected).toEqual([])
})

for (const width of [1440, 900]) {
  test(`Card records a user-confirmed source check at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const rows = []
    const drafts = []
    const { summary, disclosure, calls, checkCalls, unexpected } = await openCard({ page, context, baseURL }, {
      source: LINK_SOURCE, receipt: LINK_RECEIPT,
      onSourceChecks: async (route, request) => {
        if (request.method() === 'GET') {
          await route.fulfill({ json: rows })
          return
        }
        const body = request.postDataJSON()
        drafts.push(body)
        const row = { ...body, recorded_at: RECORDED_AT }
        rows.unshift(row)
        await route.fulfill({ status: 201, json: row })
      },
    })
    const checks = await expandChecks(summary, disclosure, checkCalls)
    const result = checks.getByRole('combobox')
    const record = checks.getByRole('button', { name: 'Save check', exact: true })
    await expect(record).toBeDisabled()
    await result.focus()
    await result.selectOption('listed')
    await expect(record).toBeEnabled()
    expect(checkCalls).toEqual(['GET'])
    expect(drafts).toEqual([])
    await record.press('Enter')
    await expect(checks.locator(`time[datetime="${RECORDED_AT}"]`)).toBeVisible()
    await expect(checks.getByRole('listitem')).toContainText('Still listed')
    expect(drafts).toEqual([{ check_id: expect.stringMatching(/^[0-9a-f-]{36}$/), result: 'listed' }])
    expect(checkCalls).toEqual(['GET', 'POST'])
    expect(calls).toEqual([LIST_PATH, CURRENT_PATH, RECEIPT_PATH])
    expect(unexpected).toEqual([])
    await checks.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('user-recorded-source-check.png') })
  })
}

for (const { original, receipt, name } of [
  { original: true, receipt: LINK_RECEIPT, name: 'the original Card viewer' },
  { original: false, receipt: null, name: 'the current Card after receipt deletion' },
]) {
  test(`Card source checks are read-only in ${name}`, async ({ page, context, baseURL }) => {
    const row = { check_id: 'a0000000-0000-4000-8000-000000000076', result: 'unable_to_confirm', recorded_at: RECORDED_AT }
    const { summary, disclosure, checkCalls, unexpected } = await openCard({ page, context, baseURL }, {
      source: LINK_SOURCE, receipt, original,
      onSourceChecks: route => route.fulfill({ json: [row] }),
    })
    const checks = await expandChecks(summary, disclosure, checkCalls)
    await expect(checks.getByRole('listitem')).toContainText('Could not confirm')
    await expect(checks.getByRole('button', { name: 'Save check', exact: true })).toHaveCount(0)
    await expect(checks.getByRole('combobox')).toHaveCount(0)
    if (receipt === null) await expect(disclosure.getByRole('link')).toHaveCount(0)
    expect(checkCalls).toEqual(['GET'])
    expect(unexpected).toEqual([])
  })
}

test('Card source checks offers an explicit retry after a failed history read', async ({ page, context, baseURL }) => {
  let reads = 0
  const { summary, disclosure, checkCalls, unexpected } = await openCard({ page, context, baseURL }, {
    source: LINK_SOURCE, receipt: LINK_RECEIPT,
    onSourceChecks: async (route) => {
      reads += 1
      if (reads === 1) {
        await route.fulfill({ status: 503, json: { detail: 'Synthetic read failure' } })
      } else {
        await route.fulfill({ json: [] })
      }
    },
  })
  const checks = await expandChecks(summary, disclosure, checkCalls)
  const retry = checks.getByRole('button', { name: 'Retry reading source checks', exact: true })
  const empty = checks.getByText('No source checks yet.', { exact: true })
  await expect(retry).toBeVisible()
  await expect(empty).toBeHidden()
  expect(checkCalls).toEqual(['GET'])
  await retry.press('Enter')
  await expect(empty).toBeVisible()
  expect(checkCalls).toEqual(['GET', 'GET'])
  expect(unexpected).toEqual([])
})

test('Card removes stale source controls if the link is deleted before a check is recorded', async ({ page, context, baseURL }) => {
  const row = { check_id: 'a0000000-0000-4000-8000-000000000076', result: 'unable_to_confirm', recorded_at: RECORDED_AT }
  const { summary, disclosure, checkCalls, unexpected } = await openCard({ page, context, baseURL }, {
    source: LINK_SOURCE, receipt: LINK_RECEIPT,
    onSourceChecks: async (route, request) => {
      if (request.method() === 'GET') {
        await route.fulfill({ json: [row] })
        return
      }
      await route.fulfill({ status: 409, json: { detail: 'posting.source_check_unavailable' } })
    },
  })
  const checks = await expandChecks(summary, disclosure, checkCalls)
  await expect(disclosure.getByRole('link', { name: SOURCE_URL, exact: true })).toBeVisible()
  await checks.getByRole('combobox').selectOption('listed')
  const record = checks.getByRole('button', { name: 'Save check', exact: true })
  await expect(record).toBeEnabled()
  await record.press('Enter')
  await expect(checks.getByRole('alert')).toHaveText('The submitted link is no longer available. Check the posting details for another way to apply.')
  await expect(checks.getByRole('listitem')).toContainText('Could not confirm')
  await expect(checks.getByRole('combobox')).toHaveCount(0)
  await expect(disclosure.getByRole('link')).toHaveCount(0)
  await expect(checks.getByText('Source checks', { exact: true })).toBeFocused()
  expect(checkCalls).toEqual(['GET', 'POST'])
  expect(unexpected).toEqual([])
})

for (const committed of [true, false]) {
  test(`Card reconciles ${committed ? 'a recorded' : 'an unrecorded'} source check after a lost response`, async ({ page, context, baseURL }) => {
    const rows = []
    const drafts = []
    const { summary, disclosure, checkCalls, unexpected } = await openCard({ page, context, baseURL }, {
      source: LINK_SOURCE, receipt: LINK_RECEIPT,
      onSourceChecks: async (route, request) => {
        if (request.method() === 'GET') {
          await route.fulfill({ json: rows })
          return
        }
        const body = request.postDataJSON()
        drafts.push(body)
        const row = { ...body, recorded_at: RECORDED_AT }
        if (drafts.length === 1) {
          if (committed) rows.unshift(row)
          await route.abort('failed')
          return
        }
        rows.unshift(row)
        await route.fulfill({ status: 201, json: row })
      },
    })
    const checks = await expandChecks(summary, disclosure, checkCalls)
    const result = checks.getByRole('combobox')
    await result.selectOption('not_listed')
    const record = checks.getByRole('button', { name: 'Save check', exact: true })
    await expect(record).toBeEnabled()
    await record.press('Enter')
    const refresh = checks.getByRole('button', { name: 'Read source checks', exact: true })
    await expect(refresh).toBeVisible()
    await expect(result).toHaveValue('not_listed')
    await expect(result).toBeDisabled()
    expect(checkCalls).toEqual(['GET', 'POST'])
    await refresh.press('Enter')

    if (!committed) {
      const retry = checks.getByRole('button', { name: 'Retry same check', exact: true })
      await expect(retry).toBeEnabled()
      expect(checkCalls).toEqual(['GET', 'POST', 'GET'])
      await retry.press('Enter')
    }
    await expect(checks.getByRole('listitem')).toContainText('No longer listed')
    if (!committed) expect(drafts).toEqual([drafts[0], drafts[0]])
    expect(checkCalls).toEqual(committed ? ['GET', 'POST', 'GET'] : ['GET', 'POST', 'GET', 'POST'])
    expect(unexpected).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`Card keeps a pending source check after a workspace refuses its retry at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const { summary, disclosure } = await openCard({ page, context, baseURL }, {
      source: LINK_SOURCE, receipt: LINK_RECEIPT, workspaceFile: ORIGINAL_FILE,
    })
    let activeFile = ORIGINAL_FILE
    let committedCheck = null
    const writes = []
    const expectedFiles = []
    await context.route(`${API}${RECEIPT_PATH}`, route => route.fulfill({
      headers: workspaceHeaders(ORIGINAL_FILE),
      json: { ...LINK_RECEIPT, card_key: CARD_KEY, import_key: IMPORT_KEY },
    }))
    await context.route(`${API}${CHECKS_PATH}`, route => {
      expectedFiles.push(route.request().headers()[EXPECTED_FILE_HEADER])
      return route.fulfill({ headers: workspaceHeaders(activeFile), json: committedCheck ? [committedCheck] : [] })
    })
    await context.route(`${API}${CHECKS_PATH}/workspace-record`, async route => {
      expectedFiles.push(route.request().headers()[EXPECTED_FILE_HEADER])
      writes.push(route.request().postDataJSON())
      if (activeFile === COPIED_FILE) {
        await route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
      } else {
        await route.abort('failed')
      }
    })

    await summary.press('Enter')
    await expect(disclosure.getByRole('link', { name: SOURCE_URL, exact: true })).toBeVisible()
    const checkSummary = disclosure.getByText('Source checks', { exact: true })
    await checkSummary.press('Enter')
    const checks = checkSummary.locator('..')
    const result = checks.getByRole('combobox')
    await expect(checks.getByText('No source checks yet.')).toBeVisible()
    await result.selectOption('listed')
    const record = checks.getByRole('button', { name: 'Save check', exact: true })
    await record.press('Enter')
    const readBack = checks.getByRole('button', { name: 'Read source checks', exact: true })
    await readBack.press('Enter')
    const retry = checks.getByRole('button', { name: 'Retry same check', exact: true })
    await expect(retry).toBeFocused()
    activeFile = COPIED_FILE
    await retry.press('Enter')
    await expect(checks.getByText('Open the original data file, then read the source checks again.')).toBeVisible()
    expect(writes).toEqual([writes[0], writes[0]])

    // The first write reaches SQLite after the empty read that offered the retry.
    committedCheck = { ...writes[0], recorded_at: RECORDED_AT }
    activeFile = ORIGINAL_FILE
    await expect(result).toBeDisabled()
    await readBack.press('Enter')
    await expect(checks.getByText('Source check saved.')).toBeVisible()
    await expect(checks.getByRole('listitem')).toHaveCount(1)
    await expect(checkSummary).toBeFocused()
    await expect(result).toHaveValue('')
    await expect(record).toBeDisabled()
    expect(writes).toHaveLength(2)
    expect(expectedFiles).toEqual(Array(5).fill(ORIGINAL_FILE))
  })

  test(`Saved Card sources keep the verified original workspace at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const { summary, disclosure } = await openCard({ page, context, baseURL }, {
      source: LINK_SOURCE, receipt: LINK_RECEIPT, workspaceFile: ORIGINAL_FILE,
    })
    let activeFile = COPIED_FILE
    let matchingImport = true
    const requests = []
    const savedChecks = []
    const copyLink = 'https://copy.invalid/different-source'
    const copiedChecks = [{ check_id: 'a0000000-0000-4000-8000-000000000074', recorded_at: RECORDED_AT, result: 'not_listed' }]
    for (const requestPath of [RECEIPT_PATH, HISTORY_PATH, CHECKS_PATH, `${CHECKS_PATH}/workspace-record`]) {
      await context.route(`${API}${requestPath}`, async route => {
        const request = route.request()
        requests.push([request.method(), requestPath, request.headers()[EXPECTED_FILE_HEADER]])
        const headers = workspaceHeaders(activeFile)
        if (requestPath === RECEIPT_PATH) {
          await route.fulfill({ headers, json: {
            ...LINK_RECEIPT, card_key: CARD_KEY, import_key: matchingImport ? IMPORT_KEY : copiedChecks[0].check_id,
            source_url: activeFile === ORIGINAL_FILE ? SOURCE_URL : copyLink,
          } })
        } else if (requestPath === HISTORY_PATH) {
          await route.fulfill({ headers, json: {
            card_key: CARD_KEY, file_sha256: 'c'.repeat(64), posting_id: 'original-posting', evidence: {
              observed_on: '2026-11-24', published_on: null, source_name: activeFile === ORIGINAL_FILE ? 'Original observed source' : 'Copied observed source',
              source_url: SOURCE_URL, source_record_url: null, posting_url: SOURCE_URL,
            },
          } })
        } else if (request.method() === 'GET') {
          await route.fulfill({ headers, json: activeFile === ORIGINAL_FILE ? savedChecks : copiedChecks })
        } else if (activeFile === COPIED_FILE) {
          await route.fulfill({ status: 409, json: { detail: 'posting.card_edit_workspace_changed' } })
        } else {
          savedChecks.push({ ...request.postDataJSON(), recorded_at: RECORDED_AT })
          await route.abort('failed')
        }
      })
    }

    await summary.press('Enter')
    const retryReceipt = disclosure.getByRole('button', { name: 'Retry', exact: true })
    await expect(disclosure.getByText('Could not load the import source.', { exact: true })).toBeVisible()
    await expect(disclosure.getByRole('link', { name: copyLink })).toHaveCount(0)
    activeFile = ORIGINAL_FILE
    matchingImport = false
    await retryReceipt.press('Enter')
    await expect.poll(() => requests.filter(([, path]) => path === RECEIPT_PATH).length).toBe(2)
    await expect(retryReceipt).toBeEnabled()
    await expect(disclosure.getByRole('link', { name: SOURCE_URL, exact: true })).toHaveCount(0)
    matchingImport = true
    await retryReceipt.press('Enter')
    await expect(disclosure.getByRole('link', { name: SOURCE_URL, exact: true })).toBeVisible()

    activeFile = COPIED_FILE
    await disclosure.getByText('Original Market observation', { exact: true }).press('Enter')
    const retryHistory = disclosure.getByRole('button', { name: 'Retry original Market observation' })
    await expect(retryHistory).toBeVisible()
    await expect(disclosure.getByText('Copied observed source', { exact: true })).toHaveCount(0)
    const checkSummary = disclosure.getByText('Source checks', { exact: true })
    await checkSummary.press('Enter')
    const checks = checkSummary.locator('..')
    const retryChecks = checks.getByRole('button', { name: 'Retry reading source checks' })
    await expect(retryChecks).toBeVisible()
    await expect(checks.getByRole('list', { name: 'Source check history' })).toHaveCount(0)

    activeFile = ORIGINAL_FILE
    await retryHistory.press('Enter')
    await expect(disclosure.getByText('Original observed source', { exact: true })).toBeVisible()
    await retryChecks.press('Enter')
    await expect(checks.getByText('No source checks yet.')).toBeVisible()
    const result = checks.getByRole('combobox')
    const record = checks.getByRole('button', { name: 'Save check', exact: true })
    await result.selectOption('listed')
    activeFile = COPIED_FILE
    await record.press('Enter')
    await expect(checks.getByText('Open the original data file, then read the source checks again.')).toBeVisible()
    await expect(result).toHaveValue('listed')
    expect(savedChecks).toHaveLength(0)
    activeFile = ORIGINAL_FILE
    await retryChecks.press('Enter')
    await expect(record).toBeEnabled()
    await record.press('Enter')
    const readBack = checks.getByRole('button', { name: 'Read source checks', exact: true })
    await expect(readBack).toBeVisible()
    activeFile = COPIED_FILE
    await readBack.press('Enter')
    await expect(checks.getByText('Could not load source checks.')).toBeVisible()
    await expect(checks.getByRole('list', { name: 'Source check history' })).toHaveCount(0)
    activeFile = ORIGINAL_FILE
    await readBack.press('Enter')
    await expect(checks.getByText('Source check saved.')).toBeVisible()
    await expect(checks.getByRole('list', { name: 'Source check history' }).getByRole('listitem')).toHaveCount(1)
    expect(savedChecks).toHaveLength(1)
    expect(requests.filter(([method]) => method === 'POST')).toHaveLength(2)
    expect(requests.every(([, , file]) => file === ORIGINAL_FILE)).toBeTruthy()
    await checks.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('verified-source-check-recovered.png') })
  })
}

test('Original Card source keeps proof when the original saved version is opened', async ({ page, context, baseURL }) => {
  const { summary, disclosure } = await openCard({ page, context, baseURL }, {
    source: LINK_SOURCE, receipt: LINK_RECEIPT, original: true, workspaceFile: ORIGINAL_FILE,
  })
  let activeFile = COPIED_FILE
  const expected = []
  await context.route(`${API}${RECEIPT_PATH}`, async route => {
    expected.push(route.request().headers()[EXPECTED_FILE_HEADER])
    await route.fulfill({ headers: workspaceHeaders(activeFile), json: {
      ...LINK_RECEIPT, card_key: CARD_KEY, import_key: IMPORT_KEY,
    } })
  })
  await summary.press('Enter')
  await expect(disclosure.getByText('Could not load the import source.', { exact: true })).toBeVisible()
  activeFile = ORIGINAL_FILE
  await disclosure.getByRole('button', { name: 'Retry', exact: true }).press('Enter')
  await expect(disclosure.getByRole('link', { name: SOURCE_URL, exact: true })).toBeVisible()
  expect(expected).toEqual([ORIGINAL_FILE, ORIGINAL_FILE])
})
