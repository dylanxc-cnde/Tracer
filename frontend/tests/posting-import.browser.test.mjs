import { expect, test } from '@playwright/test'
import { answerAppSettings } from './fixtures/app-settings.mjs'
import { postingFixture } from './fixtures/posting.mjs'

const API = 'http://127.0.0.1:8000'
const CREATED_AT = '2026-11-27T10:00:00Z'
const creationId = () => expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
const CARD_KEY = 'a0000000-0000-4000-8000-000000000033'
const SAVED_TITLE = 'Gespeicherte Werkstudentenstelle für Energieversorgung und Netzinfrastruktur (DEMO)'
const OLD_CARD_KEY = 'a0000000-0000-4000-8000-000000000036'
const OLD_SAVED_TITLE = 'Gespeichertes Praktikum in der Verkehrsplanung (DEMO)'
const oldCardPath = `/posting/card/${OLD_CARD_KEY}`
const OTHER_CREATION_ID = 'a0000000-0000-4000-8000-000000000041'
const WORKSPACE = 'a0000000-0000-4000-8000-000000000044'
const OTHER_WORKSPACE = 'a0000000-0000-4000-8000-000000000045'
const creationReceiptHeaders = (id, cardKey) => ({
  'Tracer-Card-Creation-Id': id,
  ...(cardKey && { 'Tracer-Card-Creation-Key': cardKey }),
  'Access-Control-Expose-Headers': 'Tracer-Card-Creation-Id, Tracer-Card-Creation-Key',
})

const A = postingFixture(
  'a0000000-0000-4000-8000-000000000031',
  'Praktikum in der Verkehrsplanung und Fahrgastinformation (DEMO)',
  {
    kind: 'text', source_url: null,
    text: 'Für unser fiktives Verkehrsunternehmen suchen wir Unterstützung bei Fahrgastzählungen und der barrierefreien Linieninformation.',
  },
)
const B = postingFixture(
  'a0000000-0000-4000-8000-000000000032',
  'Werkstudent (m/w/d) für Netzentgeltabrechnung und Energiewirtschaft (DEMO)',
  {
    kind: 'text', source_url: null,
    text: 'Bei uns unterstützt du das fiktive Netzteam bei der Netzentgeltabrechnung, wertest Messdaten aus und bereitest Rückfragen zur Tarifbindung vor.',
  },
)
const LINK = postingFixture(
  'a0000000-0000-4000-8000-000000000034',
  'Werkstudent (m/w/d) für barrierefreie Fahrgastinformation und Mobilitätsforschung (DEMO)',
  { kind: 'url', url: 'https://tracer-fixture.invalid/stellen/werkstudent-mobilitaetsforschung' },
)
const LOCATION_EXCERPT = 'Das Projektteam arbeitet in Köln und Düsseldorf. Deinen tatsächlichen Einsatzort teilen wir dir erst nach der endgültigen Projektzuteilung mit.'
const LOCATION_DESCRIPTION = 'Die Anzeige nennt Köln und Düsseldorf, lässt aber offen, an welchem Standort die Werkstudententätigkeit nach der Projektzuteilung tatsächlich ausgeübt wird.'
const DATE_UNCERTAINTIES = [
  {
    fieldPath: 'identity.published_on', label: 'Publication date',
    description: 'Der Kopf der Anzeige und der Eintrag im Stellenportal nennen unterschiedliche Veröffentlichungsdaten.',
    alternatives: ['3. November 2026', '6. November 2026'],
    excerpt: 'Veröffentlicht am 3. November 2026. Im Stellenportal ist der 6. November 2026 als Veröffentlichungsdatum eingetragen.',
  },
  {
    fieldPath: 'application_instructions.application_deadline', label: 'Application deadline',
    description: 'Die Bewerbungsfrist in der Anzeige widerspricht dem Datum im Bewerbungsformular.',
    alternatives: ['15. Dezember 2026', '19. Dezember 2026'],
    excerpt: 'Bitte bewirb dich bis zum 15. Dezember 2026. Das Bewerbungsformular nennt als Frist den 19. Dezember 2026.',
  },
]
const OTHER_UNCERTAINTY = {
  fieldPath: 'application_instructions.interview_round', label: 'Uncertain field',
  description: 'Die Anzeige nennt eine unterschiedliche Anzahl an Gesprächsrunden.',
  alternatives: ['Eine Gesprächsrunde', 'Zwei Gesprächsrunden'],
  excerpt: 'Im Auswahlverfahren ist eine Gesprächsrunde vorgesehen. Der Abschnitt zum Ablauf nennt zwei Gesprächsrunden.',
}
const ROLE_EXCERPT = 'Du wertest Fahrgastzählungen aus und erstellst barrierefreie Berichte für die regionale Verkehrsplanung.'
const ELIGIBILITY_EXCERPT = 'Du bist während der Beschäftigung an einer deutschen Hochschule immatrikuliert.'
const REQUIREMENT_EXCERPT = 'Kenntnisse in SQL oder Python sind erforderlich, zum Beispiel mit PostgreSQL. Erfahrung mit der Dokumentation technischer Änderungen wird ebenfalls erwähnt.'
const REVIEW_TITLE = 'Werkstudent (m/w/d) für barrierefreie Fahrgastinformation und Verkehrsplanung im Rheinland (DEMO)'
const REVIEW_SAVED_TITLE = 'Gespeicherte Werkstudentenstelle für Verkehrsplanung im Rheinland (DEMO)'
const REVIEW = postingFixture(
  'a0000000-0000-4000-8000-000000000037', REVIEW_TITLE,
  {
    kind: 'text', source_url: null,
    text: [
      REVIEW_TITLE, LOCATION_EXCERPT, ...DATE_UNCERTAINTIES.map(({ excerpt }) => excerpt), OTHER_UNCERTAINTY.excerpt,
      ROLE_EXCERPT, ELIGIBILITY_EXCERPT, REQUIREMENT_EXCERPT,
    ].join('\n\n'),
  },
)
REVIEW.ambiguities = [
  { fieldPath: 'work_conditions.primary_address', description: LOCATION_DESCRIPTION, alternatives: ['Köln', 'Düsseldorf'], excerpt: LOCATION_EXCERPT },
  ...DATE_UNCERTAINTIES,
  OTHER_UNCERTAINTY,
].map(({ fieldPath, description, alternatives, excerpt }) => ({
  field_path: fieldPath, description, alternatives, source: { excerpts: [excerpt], source_urls: [] },
}))
REVIEW.details.role_content = {
  source: { excerpts: [ROLE_EXCERPT], source_urls: [] }, role_summary: null, domains: [],
  responsibilities: [{ origin: 'source', value: 'Fahrgastzählungen auswerten und barrierefreie Berichte erstellen' }],
}
REVIEW.details.classification = {
  ...REVIEW.details.classification,
  source: { excerpts: [ELIGIBILITY_EXCERPT], source_urls: [] },
  eligibility: { origin: 'source', value: 'Immatrikulation an einer deutschen Hochschule' },
}
REVIEW.details.requirements = {
  source: { excerpts: [REQUIREMENT_EXCERPT], source_urls: [] },
  groups: [
    { origin: 'source', importance: 'required', item_rule: 'any_of', items: [
      { name: 'SQL', category: 'skill', is_example: false },
      { name: 'Python', category: 'skill', is_example: false },
      { name: 'PostgreSQL', category: 'skill', is_example: true },
    ] },
    { origin: 'source', importance: 'unknown', item_rule: 'unknown', items: [
      { name: 'Dokumentation technischer Änderungen', category: 'experience', is_example: false },
    ] },
  ],
}
const FIELD_PATH_TITLE = 'Werkstudentin für barrierefreie Mobilitätsforschung (DEMO)'
const FIELD_PATH_CASES = [
  ['classification.eligibility.value', 'Eligibility', 'Einschreibung während der Tätigkeit', 'Einschreibung erst zum Semesterbeginn'],
  ['work_conditions.weekly_hours.maximum', 'Maximum weekly hours', 'Höchstens 15 Wochenstunden', 'Höchstens 20 Wochenstunden'],
  ['requirements.groups[0].items.1.category', 'Requirement category', 'Vorkenntnisse vor dem Berufseinstieg', 'Praxiserfahrung im Betrieb'],
  ['compensation.entries[1].maximum_amount', 'Compensation entry 2 · Maximum amount', 'Bis 18 Euro brutto pro Stunde', 'Bis 20 Euro brutto pro Stunde'],
  ['compensation.entries.1.minimum_amount', 'Compensation entry 2 · Minimum amount', 'Ab 14 Euro brutto pro Stunde', 'Ab 16 Euro brutto pro Stunde'],
  ['compensation.entries[1].currency', 'Compensation entry 2 · Currency', 'Auszahlung in Schweizer Franken', 'Auszahlung in Euro'],
  ['compensation.entries.0.period', 'Compensation entry 1 · Pay period', 'Einmalige Zahlung', 'Monatliche Zahlung'],
  ['compensation.entries[0]', 'Compensation entry 1', 'Einmalige Prämie', 'Regelmäßige Zulage'],
  ['compensation.entries[2].amount', 'Uncertain field', 'Gebündelter Gesamtbetrag', 'Getrennte Beträge'],
  ['compensation.entries[02].maximum_amount', 'Uncertain field', 'Gesamtsumme bis 100 Euro', 'Gesamtsumme bis 120 Euro'],
  ['identity.published_on.year', 'Uncertain field', 'Veröffentlichung 2025', 'Veröffentlichung 2026'],
  ['details.work_conditions.primary_address', 'Uncertain field', 'Projektstandort Köln', 'Projektstandort Bonn'],
].map(([fieldPath, label, first, second]) => ({
  fieldPath, label, alternatives: [first, second],
  description: `Die Anzeige nennt „${first}“ und „${second}“.`,
  excerpt: `${first}. ${second}.`,
}))
const FIELD_PATH_REVIEW = postingFixture(
  'a0000000-0000-4000-8000-000000000040',
  FIELD_PATH_TITLE,
  { kind: 'text', source_url: null, text: [FIELD_PATH_TITLE, ...FIELD_PATH_CASES.map(({ excerpt }) => excerpt)].join('\n\n') },
)
FIELD_PATH_REVIEW.ambiguities = FIELD_PATH_CASES.map(({ fieldPath, description, alternatives, excerpt }) => ({
  field_path: fieldPath, description, alternatives, source: { excerpts: [excerpt], source_urls: [] },
}))
const REPLACEMENT_A = { ...A, importKey: 'a0000000-0000-4000-8000-000000000035' }
const MULTIPLE = {
  ...A,
  importKey: 'a0000000-0000-4000-8000-000000000039',
  importSource: { kind: 'text', source_url: null, text: [A.title, A.importSource.text, B.title, B.importSource.text].join('\n\n') },
  proposals: [A, B].map(({ details }) => ({ details, parse_ambiguities: [] })),
}
const fixtures = [A, B, LINK, REVIEW, FIELD_PATH_REVIEW, MULTIPLE]
const parsePath = (posting) => `/posting/import/${posting.importKey}/parse-results`

const observedPosting = {
  source_posting_id: 'mobility-student', title: LINK.title, role: 'Werkstudent', employer: null, industry: null,
  source_url: LINK.importSource.url, published_on: null, region: null, work_mode: null,
  workplace: null, card_key: null, period: 'unknown',
}
const observedBatch = {
  schema_version: 1, file_sha256: 'a'.repeat(64), observed_on: '2026-11-27', imported_at: CREATED_AT, comparable: true,
  source: { name: 'Synthetic mobility jobs', url: 'https://tracer-fixture.invalid/observations',
    reuse_basis: 'user-provided', license_url: null, attribution: null },
  cohort: { label: 'Synthetic mobility jobs', method_version: '2026-11', country_code: 'DE' },
  previous: { start_on: '2026-11-13', end_before: '2026-11-20', complete: true },
  current: { start_on: '2026-11-20', end_before: '2026-11-27', complete: true }, jobs: [observedPosting],
}
const observedReference = { file_sha256: observedBatch.file_sha256, posting_id: observedPosting.source_posting_id }
const observedPath = '/market/observation'
const observedDraftPath = `${observedPath}/card-draft?${new URLSearchParams(observedReference)}`
const observedDetails = {
  ...LINK.details,
  identity: {
    ...LINK.details.identity,
    canonical_posting_url: { origin: 'source', value: observedPosting.source_url },
    source: { excerpts: [], source_urls: [observedBatch.source.url, observedPosting.source_url] },
  },
}
const observedDraft = {
  ...observedReference, source_url: observedPosting.source_url,
  draft: { status: 'complete', refinement_reason: null, refinement_suggestions: [],
    postings: [{ details: observedDetails, parse_ambiguities: [] }] },
}

async function openImport(
  { page, context, baseURL },
  {
    releaseA, releaseCard, releaseDelete, resultA, failFirstParse, failFirstCard = false,
    uncertainFirstCard, cardReply, handleCard, replaceMissingA, updateSavedCard, mismatchFirstLink,
    getWorkspace, getWorkspaceFile, handleCreationReceipt, enableObserved = false,
  } = {},
) {
  const imports = []
  const parses = []
  const cards = []
  const deletes = []
  const observedReads = []
  const workspaceReads = []
  const unexpected = []
  const savedFixtures = replaceMissingA ? [...fixtures, REPLACEMENT_A] : fixtures

  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === API && request.method() === 'GET' && url.pathname === '/posting/card-creation-workspace' && getWorkspaceFile) {
      const workspace_file = getWorkspaceFile()
      workspaceReads.push(workspace_file)
      return route.fulfill(workspace_file ? { json: { workspace_id: getWorkspace(), workspace_file } }
        : { status: 503, json: { detail: 'Synthetic workspace unavailable' } })
    }
    if (url.origin === API && request.method() === 'GET' && enableObserved) {
      if (url.pathname === observedPath) return route.fulfill({ json: observedBatch })
      if (url.pathname + url.search === observedDraftPath) {
        observedReads.push(url.pathname + url.search)
        return route.fulfill({ json: observedDraft })
      }
      if (url.pathname === '/posting/card') return route.fulfill({ json: [] })
    }
    if (url.origin === API && request.method() === 'POST') {
      if (url.pathname === '/posting/import') {
        const body = request.postDataJSON()
        imports.push(body)
        const posting = fixtures.find(({ importSource }) => importSource.kind === body.kind
          && (importSource.kind === 'text' ? importSource.text === body.text : importSource.url === body.url))
        if (posting) {
          const savedPosting = posting === A && replaceMissingA && parses.includes(A.importKey) ? REPLACEMENT_A : posting
          if (posting === LINK && mismatchFirstLink && imports.length === 1) {
            await route.fulfill({ status: 201, json: {
              import_key: A.importKey, schema_version: 1, submitted_at: CREATED_AT,
              source: { kind: 'url', url: `${LINK.importSource.url}-different` },
            } })
            return
          }
          const workspaceFile = getWorkspaceFile?.()
          await route.fulfill({
            status: 201,
            ...(getWorkspace && { headers: {
              'Tracer-Card-Creation-Workspace': getWorkspace(),
              ...(workspaceFile && { 'Tracer-Card-Creation-Workspace-File': workspaceFile }),
              'Access-Control-Expose-Headers': 'Tracer-Card-Creation-Workspace, Tracer-Card-Creation-Workspace-File',
            } }),
            json: { import_key: savedPosting.importKey, schema_version: 1, submitted_at: CREATED_AT, source: savedPosting.importSource },
          })
          return
        }
      }
      const posting = savedFixtures.find((fixture) => parsePath(fixture) === url.pathname)
      if (posting) {
        const fail = posting === failFirstParse && !parses.includes(posting.importKey)
        parses.push(posting.importKey)
        if (posting === A && replaceMissingA) {
          await route.fulfill({ status: 404, json: { detail: 'Synthetic import missing' } })
          return
        }
        if (fail) {
          await route.fulfill({ status: 503, json: { detail: 'Synthetic parser unavailable' } })
          return
        }
        if (posting === A) await releaseA
        const completeResult = {
          status: 'complete', postings: posting.proposals ?? [{ details: posting.details, parse_ambiguities: posting.ambiguities ?? [] }],
          refinement_reason: null, refinement_suggestions: [],
        }
        await route.fulfill({ json: (posting === A ? resultA : undefined) ?? completeResult })
        return
      }
      if (url.pathname === '/posting/card') {
        const body = request.postDataJSON()
        cards.push(body)
        if (handleCard) return handleCard(route, body)
        const savedPosting = savedFixtures.find(({ importKey }) => importKey === body.import_key)
        if (savedPosting) {
          await releaseCard
          if (failFirstCard && cards.length === 1) {
            await route.fulfill({ status: 409, headers: creationReceiptHeaders(body.creation_id),
              json: { detail: 'posting.card_creation_conflict' } })
            return
          }
          const cardKey = savedPosting === A ? OLD_CARD_KEY : CARD_KEY
          let postingAlias = SAVED_TITLE
          if (savedPosting === A || savedPosting === MULTIPLE) postingAlias = OLD_SAVED_TITLE
          if (savedPosting === REVIEW) postingAlias = REVIEW_SAVED_TITLE
          const result = {
            card_key: cardKey, import_key: savedPosting.importKey, schema_version: 1, created_at: CREATED_AT,
            posting: savedPosting.details, posting_alias: updateSavedCard ? null : postingAlias, user_notes: null, tags: [],
            ...(updateSavedCard && { revision: 0 }),
          }
          const headers = creationReceiptHeaders(body.creation_id, cardKey)
          if (uncertainFirstCard && cards.length === 1) {
            if (uncertainFirstCard === 'transport') await route.abort('failed')
            else await route.fulfill({ status: 201, headers, json: { ...result, import_key: REPLACEMENT_A.importKey } })
            return
          }
          await route.fulfill(cardReply?.(cards.length, body, result) ?? {
            status: uncertainFirstCard ? 200 : 201, headers, json: result,
          })
          return
        }
      }
      if (url.pathname === '/posting/card/creation-receipt' && handleCreationReceipt) {
        return handleCreationReceipt(route, request.postDataJSON())
      }
    }
    if (url.origin === API && request.method() === 'PATCH' && url.pathname === oldCardPath && updateSavedCard) {
      await route.fulfill({ json: updateSavedCard(request.postDataJSON()) })
      return
    }
    if (url.origin === API && request.method() === 'DELETE' && url.pathname === oldCardPath && releaseDelete) {
      deletes.push(OLD_CARD_KEY)
      await releaseDelete
      await route.fulfill({ status: 204 })
      return
    }
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) {
      await route.continue()
      return
    }
    unexpected.push(`${request.method()} ${request.url()}`)
    await route.abort('blockedbyclient')
  })
  await answerAppSettings(context, { emptyHome: true })
  if (getWorkspace) {
    await context.route(`${API}/settings`, route => {
      if (route.request().method() !== 'GET') return route.fallback()
      const workspace = getWorkspace()
      if (workspace === null) return route.fulfill({ status: 503, json: { detail: 'Synthetic settings unavailable' } })
      return route.fulfill({
        headers: {
          'X-Tracer-Profile-Workspace': workspace,
          'X-Tracer-Profile-Revision': '0',
          'Access-Control-Expose-Headers': 'X-Tracer-Profile-Workspace, X-Tracer-Profile-Revision',
        },
        json: { user: { display_name: null }, ai: { providers: [], tasks: [] } },
      })
    })
  }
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
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Import posting', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Import posting' })).toBeVisible()
  return {
    input: page.getByPlaceholder('Paste a job posting here'),
    analyze: page.getByRole('button', { name: 'Analyze', exact: true }),
    confirm: page.getByRole('button', { name: 'Confirm and save', exact: true }),
    imports, parses, cards, deletes, unexpected, observedReads, workspaceReads,
  }
}

for (const width of [1440, 900]) {
  test(`R009-01 Posting import keeps a visible summary after editing the saved alias at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const lastAlias = 'Mein Praktikum im kommunalen Nahverkehr (DEMO)'
    const edits = []
    const { input, analyze, confirm, cards, unexpected } = await openImport({ page, context, baseURL }, {
      updateSavedCard: request => {
        edits.push(request)
        return { card_key: OLD_CARD_KEY, import_key: A.importKey, schema_version: 1, created_at: CREATED_AT,
          posting: A.details, posting_alias: request.posting_alias, user_notes: null, tags: [], revision: edits.length }
      },
    })
    await input.fill(A.importSource.text)
    await analyze.press('Enter')
    await page.getByRole('button', { name: 'Select', exact: true }).press('Enter')
    await confirm.press('Enter')
    const summary = page.locator('.posting-card-summary')
    await expect(summary.getByRole('heading', { name: A.title, exact: true })).toBeVisible()
    const dialog = page.getByRole('dialog')
    async function editAlias(alias) {
      await summary.getByRole('button', { name: 'View details', exact: true }).press('Enter')
      await dialog.getByRole('button', { name: 'Edit card', exact: true }).press('Enter')
      await dialog.getByRole('textbox', { name: 'Alias', exact: true }).fill(alias)
      await dialog.getByRole('button', { name: 'Save', exact: true }).press('Enter')
      await expect(dialog.getByRole('button', { name: 'Edit card', exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }
    await editAlias('\u200b')
    await summary.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('saved-import-summary-title.png'), animations: 'disabled' })
    await expect(summary.getByRole('heading', { name: A.title, exact: true })).toBeVisible()
    await editAlias(lastAlias)
    await expect(summary.getByRole('heading', { name: lastAlias, exact: true })).toBeVisible()
    expect(cards).toHaveLength(1)
    expect(edits.map(({ posting_alias, expected_revision }) => ({ posting_alias, expected_revision }))).toEqual([
      { posting_alias: '\u200b', expected_revision: 0 }, { posting_alias: lastAlias, expected_revision: 1 },
    ])
    expect(unexpected).toEqual([])
  })
}

test('Posting import discards a selected proposal after the source changes and saves only the new confirmed proposal', async ({ page, context, baseURL }) => {
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport({ page, context, baseURL })
  await input.fill(A.importSource.text)
  await analyze.click()
  await expect(page.getByRole('heading', { name: A.title })).toBeVisible()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await expect(confirm).toBeEnabled()
  expect(cards).toEqual([])

  await input.fill(B.importSource.text)
  await expect(page.getByRole('heading', { name: A.title })).toHaveCount(0)
  await expect(confirm).toHaveCount(0)
  expect(cards).toEqual([])

  await analyze.click()
  await expect(page.getByRole('heading', { name: B.title })).toBeVisible()
  await expect(confirm).toBeDisabled()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await expect(confirm).toBeEnabled()
  expect(cards).toEqual([])
  await confirm.click()
  await expect(page.getByRole('heading', { name: SAVED_TITLE })).toBeVisible()
  await page.getByRole('button', { name: 'View details' }).click()
  await expect(page.getByRole('dialog').getByRole('heading', { name: SAVED_TITLE })).toBeVisible()

  expect(imports).toEqual([A.importSource, B.importSource])
  expect(parses).toEqual([A.importKey, B.importKey])
  expect(cards).toEqual([{
    creation_id: creationId(),
    import_key: B.importKey, posting: B.details, posting_alias: null, user_notes: null, tags: [],
  }])
  expect(unexpected).toEqual([])
})

test('Posting import reviews proposal uncertainties and source evidence before explicit selection and save', async ({ page, context, baseURL }) => {
  const { input, analyze, confirm, imports, parses, cards, deletes, unexpected } = await openImport({ page, context, baseURL })
  await input.fill(REVIEW.importSource.text)
  await analyze.click()

  const candidate = page.getByRole('article', { name: REVIEW.title })
  const review = candidate.getByText('Review proposal', { exact: true })
  const uncertainties = candidate.getByRole('heading', { name: 'Uncertainties' })
  const location = candidate.getByRole('listitem').filter({ has: page.getByText(LOCATION_DESCRIPTION, { exact: true }) })
  const uncertaintySource = location.getByText('View uncertainty source', { exact: true })
  const locationQuote = location.getByText(LOCATION_EXCERPT, { exact: true })

  await expect(candidate.getByText('Unknown location', { exact: true })).toBeVisible()
  await expect(candidate.getByText('Location needs review', { exact: true })).toBeVisible()
  await expect(review).toHaveAccessibleDescription(`${REVIEW.title} Location needs review`)
  await expect(confirm).toBeDisabled()
  await expect(uncertainties).toBeHidden()
  await review.focus()
  await page.keyboard.press('Enter')
  await expect(review).toBeFocused()
  await expect(uncertainties).toBeVisible()
  await expect(candidate.getByText('Location', { exact: true })).toBeVisible()
  await expect(candidate.getByText(LOCATION_DESCRIPTION, { exact: true })).toBeVisible()
  await expect(candidate.getByText('Köln', { exact: true })).toBeVisible()
  await expect(candidate.getByText('Düsseldorf', { exact: true })).toBeVisible()
  await expect(locationQuote).toBeHidden()
  await uncertaintySource.focus()
  await page.keyboard.press('Space')
  await expect(uncertaintySource).toBeFocused()
  await expect(locationQuote).toBeVisible()

  for (const { label, description, alternatives, excerpt } of [...DATE_UNCERTAINTIES, OTHER_UNCERTAINTY]) {
    const ambiguity = candidate.getByRole('listitem').filter({ has: page.getByText(description, { exact: true }) })
    await expect(ambiguity.getByText(label, { exact: true })).toBeVisible()
    for (const alternative of alternatives) {
      await expect(ambiguity.getByText(alternative, { exact: true })).toBeVisible()
    }
    const quote = ambiguity.getByText(excerpt, { exact: true })
    await expect(quote).toBeHidden()
    const source = ambiguity.getByText('View uncertainty source', { exact: true })
    await source.press('Enter')
    await expect(source).toBeFocused()
    await expect(quote).toBeVisible()
  }

  await expect(candidate.getByRole('heading', { name: 'Role and responsibilities' })).toBeVisible()
  await expect(candidate.getByText('Fahrgastzählungen auswerten und barrierefreie Berichte erstellen', { exact: true })).toBeVisible()
  await expect(candidate.getByRole('heading', { name: 'Requirements' })).toBeVisible()
  await expect(candidate.getByText('Immatrikulation an einer deutschen Hochschule', { exact: false })).toBeVisible()
  const requiredGroup = candidate.getByRole('listitem').filter({ has: page.getByText('Required', { exact: true }) })
  await expect(requiredGroup.getByText('Choose any one', { exact: true })).toBeVisible()
  await expect(requiredGroup.getByText('SQL', { exact: true })).toBeVisible()
  await expect(requiredGroup.getByText('Python', { exact: true })).toBeVisible()
  const examplesLabel = requiredGroup.getByText('Examples', { exact: true })
  await expect(examplesLabel).toBeVisible()
  await expect(examplesLabel.locator('+ ul').getByText('PostgreSQL', { exact: true })).toBeVisible()
  const unknownGroup = candidate.getByRole('listitem').filter({ has: page.getByText('Importance unknown', { exact: true }) })
  await expect(unknownGroup.getByText('Combination unclear', { exact: true })).toBeVisible()
  await expect(unknownGroup.getByText('Dokumentation technischer Änderungen', { exact: true })).toBeVisible()

  const roleQuote = candidate.getByText(ROLE_EXCERPT, { exact: true })
  const eligibilityQuote = candidate.getByText(ELIGIBILITY_EXCERPT, { exact: true })
  const requirementQuote = candidate.getByText(REQUIREMENT_EXCERPT, { exact: true })
  await expect(roleQuote).toBeHidden()
  await expect(eligibilityQuote).toBeHidden()
  await expect(requirementQuote).toBeHidden()
  await candidate.getByText('View role source', { exact: true }).press('Enter')
  await expect(roleQuote).toBeVisible()
  await expect(eligibilityQuote).toBeHidden()
  await candidate.getByText('View eligibility source', { exact: true }).press('Enter')
  await expect(eligibilityQuote).toBeVisible()
  await expect(requirementQuote).toBeHidden()
  await candidate.getByText('View requirements source', { exact: true }).press('Enter')
  await expect(requirementQuote).toBeVisible()

  await review.focus()
  await page.keyboard.press('Space')
  await expect(review).toBeFocused()
  await expect(uncertainties).toBeHidden()
  await expect(locationQuote).toBeHidden()
  expect(imports).toEqual([REVIEW.importSource])
  expect(parses).toEqual([REVIEW.importKey])
  expect(cards).toEqual([])

  await candidate.getByRole('button', { name: 'Select', exact: true }).click()
  await expect(confirm).toBeEnabled()
  expect(cards).toEqual([])
  await confirm.click()
  await expect(page.getByRole('heading', { name: REVIEW_SAVED_TITLE })).toBeVisible()
  expect(imports).toEqual([REVIEW.importSource])
  expect(parses).toEqual([REVIEW.importKey])
  expect(cards).toEqual([{
    creation_id: creationId(),
    import_key: REVIEW.importKey, posting: REVIEW.details, posting_alias: null, user_notes: null, tags: [],
  }])
  expect(deletes).toEqual([])
  expect(unexpected).toEqual([])
})

test('Posting import labels only supported ambiguity paths and identifies compensation entries before confirmation', async ({ page, context, baseURL }) => {
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport({ page, context, baseURL })
  await input.fill(FIELD_PATH_REVIEW.importSource.text)
  await analyze.click()

  const candidate = page.getByRole('article', { name: FIELD_PATH_REVIEW.title, exact: true })
  const review = candidate.getByText('Review proposal', { exact: true })
  const uncertainties = candidate.getByRole('heading', { name: 'Uncertainties', exact: true })
  await expect(candidate.getByText('Extraction needs review', { exact: true })).toBeVisible()
  await expect(candidate.getByText('Location needs review', { exact: true })).toHaveCount(0)
  await expect(uncertainties).toBeHidden()
  await review.press('Enter')
  await expect(review).toBeFocused()
  await expect(uncertainties).toBeVisible()

  for (const { label, description, alternatives, excerpt } of FIELD_PATH_CASES) {
    const ambiguity = candidate.getByRole('listitem').filter({ has: page.getByText(description, { exact: true }) })
    await expect(ambiguity.getByText(label, { exact: true })).toBeVisible()
    for (const alternative of alternatives) {
      await expect(ambiguity.getByText(alternative, { exact: true })).toBeVisible()
    }
    const quote = ambiguity.getByText(excerpt, { exact: true })
    await expect(quote).toBeHidden()
    const source = ambiguity.getByText('View uncertainty source', { exact: true })
    await source.press('Enter')
    await expect(source).toBeFocused()
    await expect(quote).toBeVisible()
  }

  await expect(confirm).toBeDisabled()
  expect(imports).toEqual([FIELD_PATH_REVIEW.importSource])
  expect(parses).toEqual([FIELD_PATH_REVIEW.importKey])
  expect(cards).toEqual([])
  expect(unexpected).toEqual([])
})

test('R045-05 corrects an inverted salary on the current proposal before confirming', async ({ page, context, baseURL }) => {
  const details = structuredClone(A.details)
  const source = { excerpts: ['Zwischen 18 und 25 Euro je Stunde.'], source_urls: [] }
  const salary = {
    origin: 'source', compensation_type: 'base_salary', minimum_amount: 25, maximum_amount: 18,
    currency: ' EUR ', period: 'hour', pay_basis: 'gross', applicable_groups: ['Tarif A'], payment_conditions: null,
  }
  const bonus = { ...salary, compensation_type: 'bonus', minimum_amount: null, maximum_amount: 300, period: 'one_time' }
  details.compensation = { ...details.compensation, source, entries: [salary, bonus] }
  const resultA = {
    status: 'complete', postings: [{ details, parse_ambiguities: [] }],
    refinement_reason: null, refinement_suggestions: [],
  }
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport({ page, context, baseURL }, { resultA })
  await input.fill(A.importSource.text)
  await analyze.click()
  const candidate = page.getByRole('article', { name: A.title, exact: true })
  await candidate.getByRole('button', { name: 'Select', exact: true }).click()
  await expect(confirm).toBeDisabled()
  await candidate.getByText('Review proposal', { exact: true }).press('Enter')
  const range = candidate.getByRole('group', { name: 'Salary entry 1 · Base salary', exact: true })
  const maximum = range.getByRole('textbox', { name: 'Maximum amount', exact: true })
  await expect(maximum).toHaveValue('18')
  await expect(maximum).toHaveAccessibleDescription('Minimum amount must not exceed maximum amount.')
  await candidate.getByText('View compensation source', { exact: true }).press('Enter')
  await expect(candidate.getByText(source.excerpts[0], { exact: true })).toBeVisible()
  await maximum.fill('23')
  await expect(confirm).toBeDisabled()
  await maximum.fill('30,5')
  await expect(maximum).toBeFocused()
  await confirm.click()
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible()
  expect(cards).toHaveLength(1)
  expect(cards[0].posting.compensation).toEqual({
    ...details.compensation,
    entries: [{ ...salary, maximum_amount: 30.5, origin: 'user_defined' }, bonus],
  })
  expect(imports).toEqual([A.importSource])
  expect(parses).toEqual([A.importKey])
  expect(unexpected).toEqual([])
})

test('Posting import validates a link and saves the link proposal only after review', async ({ page, context, baseURL }) => {
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport({ page, context, baseURL })
  const source = page.getByRole('group', { name: 'Posting source' })
  const textMode = source.getByRole('radio', { name: 'Text', exact: true })
  const linkMode = source.getByRole('radio', { name: 'Link', exact: true })
  const linkInput = page.getByRole('textbox', { name: 'Posting link', exact: true })
  const invalidLink = 'file:///local-job-posting'
  const linkError = page.getByText('Enter an HTTP or HTTPS job posting link.', { exact: true })

  await expect(textMode).toBeChecked()
  await input.fill(A.importSource.text)
  await analyze.click()
  await expect(page.getByRole('heading', { name: A.title })).toBeVisible()
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await expect(confirm).toBeEnabled()

  await textMode.focus()
  await textMode.press('ArrowRight')
  await expect(linkMode).toBeChecked()
  await expect(linkMode).toBeFocused()
  await expect(page.getByRole('heading', { name: A.title })).toHaveCount(0)
  await expect(confirm).toHaveCount(0)
  await linkInput.fill('kein Stellenlink')
  await expect(linkError).toBeVisible()
  await expect(analyze).toBeDisabled()
  await linkInput.fill(invalidLink)
  await expect(linkError).toBeVisible()
  await expect(analyze).toBeDisabled()
  expect(imports).toEqual([A.importSource])
  expect(parses).toEqual([A.importKey])
  expect(cards).toEqual([])

  await linkMode.focus()
  await linkMode.press('ArrowLeft')
  await expect(textMode).toBeChecked()
  await expect(input).toHaveValue(A.importSource.text)
  await expect(confirm).toHaveCount(0)
  await textMode.press('ArrowRight')
  await expect(linkMode).toBeChecked()
  await expect(linkInput).toHaveValue(invalidLink)

  await linkInput.fill(`  ${LINK.importSource.url}  `)
  await expect(linkError).toHaveCount(0)
  await analyze.click()
  await expect(page.getByRole('heading', { name: LINK.title })).toBeVisible()
  await expect(confirm).toBeDisabled()
  expect(imports).toEqual([A.importSource, LINK.importSource])
  expect(parses).toEqual([A.importKey, LINK.importKey])
  expect(cards).toEqual([])

  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await expect(confirm).toBeEnabled()
  expect(cards).toEqual([])
  await confirm.click()
  await expect(page.getByRole('heading', { name: SAVED_TITLE })).toBeVisible()
  await page.getByRole('button', { name: 'View details' }).click()
  await expect(page.getByRole('dialog').getByRole('heading', { name: SAVED_TITLE })).toBeVisible()
  expect(cards).toEqual([{
    creation_id: creationId(),
    import_key: LINK.importKey, posting: LINK.details, posting_alias: null, user_notes: null, tags: [],
  }])
  expect(unexpected).toEqual([])
})

for (const { mode, fixture, value } of [
  { mode: 'text', fixture: A, value: A.importSource.text },
  { mode: 'link', fixture: LINK, value: LINK.importSource.url },
]) {
  test(`Posting import retries parsing the same ${mode} only after Analyze is pressed again`, async ({ page, context, baseURL }) => {
    await page.clock.install()
    const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport(
      { page, context, baseURL }, { failFirstParse: fixture },
    )
    const linkInput = page.getByRole('textbox', { name: 'Posting link', exact: true })
    if (mode === 'link') await page.getByRole('radio', { name: 'Link', exact: true }).check()
    const sourceInput = mode === 'link' ? linkInput : input
    const error = page.getByRole('main').getByRole('alert')

    await sourceInput.fill(value)
    await analyze.click()
    await expect(error).toBeVisible()
    await expect(sourceInput).toHaveValue(value)
    await expect(analyze).toBeEnabled()
    await expect(confirm).toHaveCount(0)
    await page.clock.fastForward(10_000)
    expect(imports).toEqual([fixture.importSource])
    expect(parses).toEqual([fixture.importKey])
    expect(cards).toEqual([])

    await analyze.click()
    await expect(page.getByRole('heading', { name: fixture.title })).toBeVisible()
    await expect(error).toHaveCount(0)
    await expect(confirm).toBeDisabled()
    expect(imports).toEqual([fixture.importSource])
    expect(parses).toEqual([fixture.importKey, fixture.importKey])
    expect(cards).toEqual([])
    expect(unexpected).toEqual([])
  })
}

test('Posting import creates a new import when the source changes after a parse failure', async ({ page, context, baseURL }) => {
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport(
    { page, context, baseURL }, { failFirstParse: A },
  )
  const error = page.getByRole('main').getByRole('alert')
  await input.fill(A.importSource.text)
  await analyze.click()
  await expect(error).toBeVisible()

  await input.fill(B.importSource.text)
  await expect(error).toHaveCount(0)
  await analyze.click()
  await expect(page.getByRole('heading', { name: B.title })).toBeVisible()
  await expect(confirm).toBeDisabled()
  expect(imports).toEqual([A.importSource, B.importSource])
  expect(parses).toEqual([A.importKey, B.importKey])
  expect(cards).toEqual([])
  expect(unexpected).toEqual([])
})

test('Posting import never parses or reuses a different link from a successful import receipt', async ({ page, context, baseURL }) => {
  const { analyze, imports, parses, cards, unexpected } = await openImport({ page, context, baseURL }, { mismatchFirstLink: true })
  await page.getByRole('radio', { name: 'Link', exact: true }).press('Space')
  const link = page.getByRole('textbox', { name: 'Posting link', exact: true })
  await link.fill(LINK.importSource.url)
  await analyze.press('Enter')
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('Could not verify the imported posting source. Try again.')
  await expect(link).toHaveValue(LINK.importSource.url)
  expect(parses).toEqual([])
  expect(cards).toEqual([])
  await analyze.press('Enter')
  await expect(page.getByRole('heading', { name: LINK.title, exact: true })).toBeVisible()
  expect(imports).toEqual([LINK.importSource, LINK.importSource])
  expect(parses).toEqual([LINK.importKey])
  expect(unexpected).toEqual([])
})

test('Posting import recreates a missing import only after Analyze is pressed again', async ({ page, context, baseURL }) => {
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport(
    { page, context, baseURL }, { replaceMissingA: true },
  )
  const error = page.getByRole('main').getByRole('alert')
  await input.fill(A.importSource.text)
  await analyze.click()
  await expect(error).toHaveText('This import is no longer available. Analyze the source again.')
  await expect(input).toHaveValue(A.importSource.text)
  await expect(analyze).toBeEnabled()
  expect(imports).toEqual([A.importSource])
  expect(parses).toEqual([A.importKey])

  await analyze.click()
  await expect(page.getByRole('heading', { name: A.title })).toBeVisible()
  await expect(error).toHaveCount(0)
  await expect(confirm).toBeDisabled()
  expect(imports).toEqual([A.importSource, A.importSource])
  expect(parses).toEqual([A.importKey, REPLACEMENT_A.importKey])
  expect(cards).toEqual([])
  expect(unexpected).toEqual([])
})

const additionalSource = 'Ergänze die vollständigen Abschnitte zu Aufgaben, Voraussetzungen und Arbeitszeit während der Vorlesungszeit.'

for (const { resultA, message } of [
  {
    resultA: {
      status: 'refinement_required',
      postings: [{ details: A.details, parse_ambiguities: [] }],
      refinement_reason: 'insufficient_detail',
      refinement_suggestions: [additionalSource],
    },
    message: 'The source only includes part of the posting. Add more of the posting and analyze again.',
  },
  {
    resultA: {
      status: 'not_found', postings: [], refinement_reason: null, refinement_suggestions: [],
    },
    message: 'No job posting found. Try a direct posting link or paste the full text, then analyze again.',
  },
]) {
  test(`Posting import guides a new analysis after ${resultA.status}`, async ({ page, context, baseURL }) => {
    const { input, analyze, confirm, parses, cards, unexpected } = await openImport(
      { page, context, baseURL }, { resultA },
    )
    await input.fill(A.importSource.text)
    await analyze.click()
    const feedback = page.getByRole('main').getByRole('status')
    await expect(feedback).toContainText(message)
    await expect(input).toHaveValue(A.importSource.text)
    if (resultA.status === 'refinement_required') {
      await expect(feedback.getByRole('listitem')).toHaveText(additionalSource)
      await expect(page.getByRole('heading', { name: A.title })).toBeVisible()
      await expect(confirm).toBeDisabled()
    } else {
      await expect(confirm).toHaveCount(0)
    }
    expect(cards).toEqual([])

    await input.fill(B.importSource.text)
    await expect(feedback).toBeEmpty()
    await analyze.click()
    await expect(page.getByRole('heading', { name: B.title })).toBeVisible()
    await expect(feedback).toHaveText('Review the proposed posting before saving.')
    expect(parses).toEqual([A.importKey, B.importKey])
    expect(cards).toEqual([])
    expect(unexpected).toEqual([])
  })
}

test('Posting import ignores a parse response for source text edited while parsing', async ({ page, context, baseURL }) => {
  const gate = Promise.withResolvers()
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport(
    { page, context, baseURL }, { releaseA: gate.promise },
  )
  const firstResponse = page.waitForResponse(`${API}${parsePath(A)}`)
  try {
    await input.fill(A.importSource.text)
    await analyze.click()
    await expect.poll(() => parses).toEqual([A.importKey])
    await input.fill(B.importSource.text)
  } finally {
    gate.resolve()
  }

  expect(await (await firstResponse).finished()).toBeNull()
  await expect(analyze).toBeEnabled()
  await expect(input).toHaveValue(B.importSource.text)
  await expect(page.getByRole('heading', { name: A.title })).toHaveCount(0)
  await expect(confirm).toHaveCount(0)
  expect(cards).toEqual([])

  await analyze.click()
  await expect(page.getByRole('heading', { name: B.title })).toBeVisible()
  await expect(confirm).toBeDisabled()
  expect(imports).toEqual([A.importSource, B.importSource])
  expect(parses).toEqual([A.importKey, B.importKey])
  expect(cards).toEqual([])
  expect(unexpected).toEqual([])
})

test('Posting import waits for the confirmed Card before analyzing edited source text', async ({ page, context, baseURL }) => {
  const gate = Promise.withResolvers()
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport(
    { page, context, baseURL }, { releaseCard: gate.promise },
  )
  await input.fill(B.importSource.text)
  await analyze.click()
  await expect(page.getByRole('heading', { name: B.title })).toBeVisible()
  await page.getByRole('button', { name: 'Select', exact: true }).click()

  try {
    await confirm.click()
    await expect.poll(() => cards).toEqual([{
      creation_id: creationId(),
      import_key: B.importKey, posting: B.details, posting_alias: null, user_notes: null, tags: [],
    }])
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await input.fill(A.importSource.text)
    await expect(input).toHaveValue(A.importSource.text)
    await expect(analyze).toBeDisabled()
    await expect(page.getByRole('heading', { name: SAVED_TITLE })).toHaveCount(0)
    expect(imports).toEqual([B.importSource])
    expect(parses).toEqual([B.importKey])
  } finally {
    gate.resolve()
  }

  await expect(page.getByRole('heading', { name: SAVED_TITLE })).toBeVisible()
  await expect(analyze).toBeEnabled()
  expect(imports).toEqual([B.importSource])
  await analyze.click()
  await expect(page.getByRole('heading', { name: A.title })).toBeVisible()
  await expect(confirm).toBeDisabled()
  expect(imports).toEqual([B.importSource, A.importSource])
  expect(parses).toEqual([B.importKey, A.importKey])
  expect(cards).toHaveLength(1)
  expect(unexpected).toEqual([])
})

test('Posting import preserves the confirmed candidate while saving and after success', async ({ page, context, baseURL }) => {
  const gate = Promise.withResolvers()
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport(
    { page, context, baseURL }, { releaseCard: gate.promise },
  )
  const candidateA = page.getByRole('article', { name: A.title })
  const candidateB = page.getByRole('article', { name: B.title })
  const selectB = candidateB.getByRole('button', { name: 'Select', exact: true })
  const reviewB = candidateB.getByText('Review proposal', { exact: true })
  await input.fill(MULTIPLE.importSource.text)
  await analyze.click()
  await expect(selectB).toBeEnabled()
  await candidateA.getByRole('button', { name: 'Select', exact: true }).click()

  const expectedCard = {
    creation_id: creationId(),
    import_key: MULTIPLE.importKey, posting: A.details, posting_alias: null, user_notes: null, tags: [],
  }
  try {
    await confirm.click()
    await expect.poll(() => cards).toEqual([expectedCard])
    await expect(page.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled()
    await expect(selectB).toBeDisabled()
    await expect(candidateA.getByRole('button', { name: 'Selected', exact: true })).toBeVisible()
    await reviewB.focus()
    await page.keyboard.press('Enter')
    await expect(reviewB).toBeFocused()
    await expect(candidateB.getByRole('heading', { name: 'Role and responsibilities' })).toBeVisible()
    await expect(candidateB.getByText('Requirement groups unknown', { exact: true })).toBeVisible()
    expect(cards).toEqual([expectedCard])
  } finally {
    gate.resolve()
  }

  const receipt = page.getByRole('heading', { name: OLD_SAVED_TITLE })
  await expect(receipt).toBeVisible()
  await expect(selectB).toBeDisabled()
  await expect(candidateA.getByRole('button', { name: 'Selected', exact: true })).toBeVisible()
  await expect(candidateB.getByRole('heading', { name: 'Role and responsibilities' })).toBeVisible()
  expect(imports).toEqual([MULTIPLE.importSource])
  expect(parses).toEqual([MULTIPLE.importKey])
  expect(cards).toEqual([expectedCard])
  expect(unexpected).toEqual([])
})

test('Posting import unlocks another candidate after an explicit Card save rejection', async ({ page, context, baseURL }) => {
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport(
    { page, context, baseURL }, { failFirstCard: true },
  )
  const candidateA = page.getByRole('article', { name: A.title })
  const candidateB = page.getByRole('article', { name: B.title })
  await input.fill(MULTIPLE.importSource.text)
  await analyze.click()
  await candidateA.getByRole('button', { name: 'Select', exact: true }).click()
  await confirm.click()
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible()
  await expect(candidateA.getByRole('button', { name: 'Selected', exact: true })).toBeVisible()
  await candidateB.getByRole('button', { name: 'Select', exact: true }).click()
  await expect(candidateB.getByRole('button', { name: 'Selected', exact: true })).toBeVisible()
  await expect(confirm).toBeEnabled()
  expect(imports).toEqual([MULTIPLE.importSource])
  expect(parses).toEqual([MULTIPLE.importKey])
  expect(cards.map(({ posting }) => posting)).toEqual([A.details])
  expect(unexpected).toEqual([])
})

for (const [width, uncertainty] of [[1440, 'transport'], [900, 'mismatched receipt']]) {
  test(`R047-11 Import retries the exact confirmed Card after ${uncertainty} at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport(
      { page, context, baseURL }, { uncertainFirstCard: uncertainty },
    )
    const candidateA = page.getByRole('article', { name: A.title })
    const candidateB = page.getByRole('article', { name: B.title })
    await input.fill(MULTIPLE.importSource.text)
    await analyze.press('Enter')
    await candidateA.getByRole('button', { name: 'Select', exact: true }).press('Enter')
    await confirm.press('Enter')

    const retry = page.getByRole('button', { name: 'Retry same request', exact: true })
    await expect(page.getByRole('main').getByRole('alert')).toContainText('Save outcome unknown')
    await expect(retry).toBeEnabled()
    await expect(retry).toHaveAccessibleDescription(/Save outcome unknown/)
    await expect(analyze).toBeDisabled()
    await expect(candidateA.getByRole('button', { name: 'Selected', exact: true })).toBeVisible()
    await expect(candidateB.getByRole('button', { name: 'Select', exact: true })).toBeDisabled()
    await expect(page.getByRole('heading', { name: OLD_SAVED_TITLE })).toHaveCount(0)
    expect(cards).toEqual([{
      creation_id: creationId(), import_key: MULTIPLE.importKey, posting: A.details,
      posting_alias: null, user_notes: null, tags: [],
    }])
    await retry.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('card-creation-retry.png'), animations: 'disabled' })

    await retry.press('Enter')
    await expect(page.getByRole('heading', { name: OLD_SAVED_TITLE })).toBeVisible()
    await expect(retry).toHaveCount(0)
    expect(cards).toEqual([cards[0], cards[0]])
    expect(imports).toEqual([MULTIPLE.importSource])
    expect(parses).toEqual([MULTIPLE.importKey])
    expect(unexpected).toEqual([])
  })
}

for (const { width, observed, replacesWorkspace, inFlight, settingsUnavailable, scenario } of [
  { width: 1440, scenario: 'after losing a text save receipt' },
  { width: 900, observed: true, scenario: 'after losing an observed save receipt' },
  { width: 900, replacesWorkspace: true, scenario: 'in another workspace' },
  { width: 1440, inFlight: true, scenario: 'while the original save response is in flight' },
  { width: 900, observed: true, settingsUnavailable: true, scenario: 'without revealing a pending Card when settings are unavailable' },
]) {
  test(`R049-12 reloads ${scenario} at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const attempts = []
    const receipts = new Map()
    const responseGate = Promise.withResolvers()
    let workspace = WORKSPACE
    const { input, analyze, confirm, imports, parses, cards, observedReads, unexpected } = await openImport(
      { page, context, baseURL }, {
        getWorkspace: () => workspace,
        enableObserved: observed,
        async handleCard(route, body) {
          attempts.push(route.request().postData())
          const previous = receipts.get(body.creation_id)
          if (previous) return route.fulfill({ status: 200, headers: creationReceiptHeaders(body.creation_id, CARD_KEY), json: previous })
          receipts.set(body.creation_id, {
            card_key: CARD_KEY, created_at: CREATED_AT, schema_version: 1, revision: 0,
            import_key: body.import_key, posting: body.posting, posting_alias: null, user_notes: null, tags: [],
          })
          if (inFlight) await responseGate.promise
          // The server committed before delivery of its 201 failed.
          return route.abort('connectionreset')
        },
      },
    )
    if (observed) {
      const nav = page.getByRole('navigation', { name: 'Main navigation' })
      await nav.getByRole('button', { name: 'Market', exact: true }).press('Enter')
      const explorer = page.locator('.market-evidence')
      await explorer.getByText('Explore observed jobs', { exact: true }).press('Enter')
      await explorer.getByRole('combobox', { name: 'Publication period', exact: true }).selectOption('all')
      await explorer.getByRole('article', { name: LINK.title, exact: true })
        .getByRole('button', { name: 'Review source for a Card', exact: true }).press('Enter')
      await page.getByRole('button', { name: 'Review observed facts', exact: true }).press('Enter')
    } else {
      await input.fill(A.importSource.text)
      await analyze.press('Enter')
    }
    const fixture = observed ? LINK : A
    const candidate = page.getByRole('article', { name: fixture.title, exact: true })
    if (observed) await expect(candidate.getByText('Published date unknown', { exact: true })).toBeVisible()
    await candidate.getByRole('button', { name: 'Select', exact: true }).press('Enter')
    await confirm.press('Enter')
    const retry = page.getByRole('button', { name: 'Retry same request', exact: true })
    const originalRequest = {
      creation_id: creationId(), expected_workspace_id: WORKSPACE,
      import_key: fixture.importKey, posting: observed ? observedDetails : fixture.details,
      posting_alias: null, user_notes: null, tags: [], ...(observed && { observed_posting: observedReference }),
    }

    try {
      if (inFlight) {
        await expect.poll(() => receipts.size).toBe(1)
        await expect(page.getByRole('button', { name: 'Saving…', exact: true })).toBeVisible()
      } else {
        await expect(retry).toBeEnabled()
      }
      if (replacesWorkspace) workspace = OTHER_WORKSPACE
      if (settingsUnavailable) workspace = null
      await page.reload()
    } finally {
      responseGate.resolve()
    }
    if (replacesWorkspace) {
      await expect(page.getByRole('main').getByRole('alert')).toContainText(/workspace/i)
      await expect(retry).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Check for saved receipt', exact: true })).toBeEnabled()
      await expect(input).toBeDisabled()
      await expect(input).toHaveValue('')
      await expect(candidate).toHaveCount(0)
      expect(cards).toEqual([originalRequest])
      expect(imports).toEqual([fixture.importSource])
      expect(parses).toEqual([fixture.importKey])
      expect(unexpected).toEqual([])
      return
    }
    if (settingsUnavailable) {
      const main = page.getByRole('main')
      const alert = main.getByRole('alert')
      const checkWorkspace = main.getByRole('button', { name: 'Check workspace again', exact: true })
      const assertConcealed = async () => {
        await expect(alert).toContainText('Could not verify the local workspace.')
        await expect(main).not.toContainText(fixture.title)
        await expect(main.getByRole('heading', { name: 'Previously confirmed posting', exact: true })).toHaveCount(0)
        await expect(candidate).toHaveCount(0)
        await expect(main.locator(`a[href="${observedPosting.source_url}"]`)).toHaveCount(0)
        await expect(input).toHaveValue('')
      }
      await assertConcealed()
      expect(cards).toEqual([originalRequest])
      await checkWorkspace.press('Enter')
      await expect(checkWorkspace).toBeEnabled()
      await assertConcealed()
      expect(cards).toEqual([originalRequest])
      workspace = WORKSPACE
      await checkWorkspace.press('Enter')
      await expect(retry).toBeEnabled()
      expect(cards).toEqual([originalRequest])
      await retry.press('Enter')
      const exactCard = main.getByRole('article').filter({ has: page.getByRole('heading', { name: fixture.title, exact: true, level: 2 }) })
      await expect(exactCard.getByRole('button', { name: 'View details', exact: true })).toBeVisible()
      await expect(retry).toHaveCount(0)
      expect(receipts.size).toBe(1)
      expect(attempts).toEqual([attempts[0], attempts[0]])
      expect(imports).toEqual([fixture.importSource])
      expect(parses).toEqual([])
      expect(observedReads).toEqual([observedDraftPath])
      expect(unexpected).toEqual([])
      return
    }
    await expect(retry).toBeEnabled()
    await expect(retry).toHaveAccessibleDescription(/Save outcome unknown/)
    await expect(page.getByRole('main').getByRole('alert')).toContainText(fixture.title)
    await expect(analyze).toBeDisabled()
    await expect(candidate.getByRole('button', { name: 'Selected', exact: true })).toBeDisabled()
    if (observed) {
      await expect(candidate.getByText('Published date unknown', { exact: true })).toBeVisible()
      await expect(candidate.getByText('Unknown work mode', { exact: true })).toBeVisible()
      const evidence = candidate.getByText('View observation sources', { exact: true })
      await evidence.press('Enter')
      await expect(candidate.getByRole('link', { name: observedPosting.source_url, exact: true })).toHaveAttribute('href', observedPosting.source_url)
    } else {
      await expect(input).toHaveValue('')
    }
    expect(cards).toEqual([originalRequest])
    expect(imports).toEqual([fixture.importSource])
    expect(parses).toEqual(observed ? [] : [fixture.importKey])
    expect(observedReads).toEqual(observed ? [observedDraftPath] : [])
    await retry.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('card-recovery-after-reload.png'), animations: 'disabled' })
    await retry.press('Enter')
    await expect(page.getByRole('button', { name: 'View details', exact: true })).toBeVisible()
    await expect(retry).toHaveCount(0)
    expect(receipts.size).toBe(1)
    expect(cards).toEqual([cards[0], cards[0]])
    expect(attempts).toEqual([attempts[0], attempts[0]])
    expect(imports).toEqual([fixture.importSource])
    expect(parses).toEqual(observed ? [] : [fixture.importKey])
    expect(observedReads).toEqual(observed ? [observedDraftPath] : [])
    await Promise.all([
      page.waitForResponse(response => response.url() === `${API}/settings` && response.ok()),
      page.reload(),
    ])
    const nav = page.getByRole('navigation', { name: 'Main navigation' })
    await expect(nav.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page')
    await nav.getByRole('button', { name: 'Import posting', exact: true }).click()
    await expect(analyze).toBeVisible()
    await expect(retry).toHaveCount(0)
    expect(cards).toHaveLength(2)
    expect(unexpected).toEqual([])
  })
}

test('R050-21 a pending legacy save can check a receipt without writing to another runtime', async ({ page, context, baseURL }) => {
  let runtime = WORKSPACE
  let workspaceFile = null
  const lookedUp = []
  const { input, analyze, confirm, cards, unexpected } = await openImport({ page, context, baseURL }, {
    getWorkspace: () => runtime,
    getWorkspaceFile: () => workspaceFile,
    uncertainFirstCard: 'transport',
    handleCreationReceipt(route, request) {
      lookedUp.push(request)
      return route.fulfill({ status: 404, headers: creationReceiptHeaders(request.creation_id), json: {
        detail: 'posting.card_creation_receipt_not_found',
      } })
    },
  })
  await input.fill(A.importSource.text)
  await analyze.press('Enter')
  const candidate = page.getByRole('article', { name: A.title, exact: true })
  await candidate.getByRole('button', { name: 'Select', exact: true }).press('Enter')
  await confirm.press('Enter')
  const retry = page.getByRole('button', { name: 'Retry same request', exact: true })
  await expect(retry).toBeEnabled()

  runtime = OTHER_WORKSPACE
  workspaceFile = 'b'.repeat(64)
  await page.reload()
  const checkReceipt = page.getByRole('button', { name: 'Check for saved receipt', exact: true })
  const alert = page.getByRole('main').getByRole('alert')
  await expect(checkReceipt).toBeEnabled()
  await expect(candidate).toHaveCount(0)
  await checkReceipt.press('Enter')
  await expect(alert).toContainText('No matching save receipt was found in this workspace.')
  await expect(checkReceipt).toBeEnabled()
  await expect(checkReceipt).toBeFocused()
  await expect(candidate).toHaveCount(0)
  expect(cards).toHaveLength(1)
  expect(lookedUp).toEqual([{ ...cards[0], expected_workspace_file: workspaceFile }])

  runtime = WORKSPACE
  workspaceFile = 'a'.repeat(64)
  await checkReceipt.press('Enter')
  await expect(retry).toBeEnabled()
  expect(cards).toHaveLength(1)
  expect(lookedUp).toHaveLength(1)
  await retry.press('Enter')
  await expect(page.getByRole('button', { name: 'View details', exact: true })).toBeVisible()
  expect(cards).toEqual([cards[0], cards[0]])
  expect(unexpected).toEqual([])
})

for (const { width, fixture } of [{ width: 1440, fixture: A }, { width: 900, fixture: LINK }]) {
  test(`R051-22/23 conceals a pending source and explicitly restarts an old import at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    let runtime = WORKSPACE
    const checkedFile = 'b'.repeat(64)
    let file = null
    let receiptMode = 'unbound'
    const lookedUp = []
    const persisted = new Map()
    const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport(
      { page, context, baseURL }, {
        getWorkspace: () => runtime,
        getWorkspaceFile: () => file,
        handleCard(route, request) {
          // The old confirmation never reaches storage.
          if (cards.length === 1) return route.abort('connectionreset')
          const card = {
            card_key: CARD_KEY, created_at: CREATED_AT, schema_version: 1, revision: 0,
            import_key: request.import_key, posting: request.posting, posting_alias: null, user_notes: null, tags: [],
          }
          persisted.set(request.creation_id, card)
          return route.fulfill({ status: 201, headers: creationReceiptHeaders(request.creation_id, CARD_KEY), json: card })
        },
        handleCreationReceipt(route, request) {
          lookedUp.push(request)
          if (receiptMode === 'offline') return route.fulfill({ status: 503 })
          const expectedId = receiptMode === 'unbound' ? OTHER_CREATION_ID : request.creation_id
          return route.fulfill({ status: 404, headers: creationReceiptHeaders(expectedId), json: {
            detail: 'posting.card_creation_receipt_not_found',
          } })
        },
      },
    )
    const oldSource = fixture.importSource.kind === 'text' ? fixture.importSource.text : fixture.importSource.url
    const source = fixture.importSource.kind === 'text' ? input : page.getByRole('textbox', { name: 'Posting link' })
    if (fixture.importSource.kind === 'url') await page.getByRole('radio', { name: 'Link', exact: true }).check()
    await source.fill(oldSource)
    await analyze.press('Enter')
    const candidate = page.getByRole('article', { name: fixture.title, exact: true })
    await candidate.getByRole('button', { name: 'Select', exact: true }).press('Enter')
    await confirm.press('Enter')
    const retry = page.getByRole('button', { name: 'Retry same request', exact: true })
    const check = page.getByRole('button', { name: 'Check for saved receipt', exact: true })
    const restart = page.getByRole('button', { name: 'Start a new import', exact: true })
    const main = page.getByRole('main')
    const alert = main.getByRole('alert')
    const pending = () => page.evaluate(() => sessionStorage.getItem('tracer:pending-card-creation:v1'))
    await expect(retry).toBeEnabled()
    await expect(source).toHaveValue(oldSource)
    await expect(candidate).toBeVisible()
    const originalPending = await pending()
    expect(JSON.parse(originalPending)).toEqual(cards[0])

    runtime = OTHER_WORKSPACE
    file = checkedFile
    await retry.press('Enter')
    await expect(check).toBeEnabled()
    const expectConcealed = async () => {
      await expect(input).toBeDisabled()
      await expect(input).toHaveValue('')
      await expect(main.getByRole('textbox', { name: 'Posting link' })).toHaveCount(0)
      await expect(main).not.toContainText(oldSource)
      await expect(candidate).toHaveCount(0)
      await expect(main.getByRole('heading', { name: 'Previously confirmed posting' })).toHaveCount(0)
      expect(await pending()).toBe(originalPending)
      expect(cards).toHaveLength(1)
      expect(persisted.size).toBe(0)
    }
    await expectConcealed()

    for (const mode of ['unbound', 'offline']) {
      receiptMode = mode
      await check.press('Enter')
      await expect(alert).toContainText('Could not verify a matching save receipt here.')
      await expect(restart).toHaveCount(0)
      await expectConcealed()
    }

    receiptMode = 'absent'
    await check.press('Enter')
    await expect(restart).toBeEnabled()
    await expect(alert).toContainText('A save in another workspace may still exist.')
    await expectConcealed()
    await page.screenshot({ path: testInfo.outputPath('old-import-concealed.png'), animations: 'disabled' })

    file = 'c'.repeat(64)
    await restart.press('Enter')
    await expect(alert).toContainText('The local workspace changed again.')
    await expect(restart).toHaveCount(0)
    expect(lookedUp).toEqual(Array(3).fill({ ...cards[0], expected_workspace_file: checkedFile }))
    await expectConcealed()

    file = checkedFile
    await check.press('Enter')
    await restart.press('Enter')
    await expect(input).toBeEditable()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('')
    await expect(candidate).toHaveCount(0)
    expect(await pending()).toBeNull()
    expect(lookedUp).toEqual(Array(5).fill({ ...cards[0], expected_workspace_file: checkedFile }))
    expect(cards).toHaveLength(1)
    expect(imports).toEqual([fixture.importSource])
    expect(parses).toEqual([fixture.importKey])

    await input.fill(B.importSource.text)
    await analyze.press('Enter')
    await page.getByRole('article', { name: B.title, exact: true })
      .getByRole('button', { name: 'Select', exact: true }).press('Enter')
    await confirm.press('Enter')
    await expect(page.getByRole('button', { name: 'View details', exact: true })).toBeVisible()
    expect(cards).toHaveLength(2)
    expect(cards[1]).toMatchObject({
      import_key: B.importKey, expected_workspace_id: OTHER_WORKSPACE, expected_workspace_file: checkedFile,
    })
    expect(cards[1].creation_id).not.toBe(cards[0].creation_id)
    expect([...persisted.keys()]).toEqual([cards[1].creation_id])
    expect(imports).toEqual([fixture.importSource, B.importSource])
    expect(parses).toEqual([fixture.importKey, B.importKey])
    expect(unexpected).toEqual([])
  })
}

test('R051-22 a matching late receipt takes precedence over starting a new import', async ({ page, context, baseURL }) => {
  let workspace = WORKSPACE
  let file = null
  const currentFile = 'b'.repeat(64)
  const receipts = []
  const { input, analyze, confirm, cards, imports, unexpected } = await openImport({ page, context, baseURL }, {
    getWorkspace: () => workspace,
    getWorkspaceFile: () => file,
    uncertainFirstCard: 'transport',
    handleCreationReceipt(route, request) {
      receipts.push(request)
      if (receipts.length === 1) {
        return route.fulfill({ status: 404, headers: creationReceiptHeaders(request.creation_id), json: {
          detail: 'posting.card_creation_receipt_not_found',
        } })
      }
      return route.fulfill({ status: 200, headers: creationReceiptHeaders(request.creation_id, OLD_CARD_KEY), json: {
        card_key: OLD_CARD_KEY, created_at: CREATED_AT, schema_version: 1, revision: 0,
        import_key: request.import_key, posting: request.posting, posting_alias: OLD_SAVED_TITLE, user_notes: null, tags: [],
      } })
    },
  })
  await input.fill(A.importSource.text)
  await analyze.press('Enter')
  const candidate = page.getByRole('article', { name: A.title, exact: true })
  await candidate.getByRole('button', { name: 'Select', exact: true }).press('Enter')
  await confirm.press('Enter')
  const retry = page.getByRole('button', { name: 'Retry same request', exact: true })
  await expect(retry).toBeEnabled()

  workspace = OTHER_WORKSPACE
  file = currentFile
  await retry.press('Enter')
  await page.getByRole('button', { name: 'Check for saved receipt', exact: true }).press('Enter')
  await page.getByRole('button', { name: 'Start a new import', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { name: OLD_SAVED_TITLE, exact: true })).toBeVisible()
  await expect(candidate).toHaveCount(0)
  await expect(input).toHaveValue('')
  await expect(confirm).toHaveCount(0)
  expect(cards).toHaveLength(1)
  expect(imports).toEqual([A.importSource])
  expect(receipts).toEqual(Array(2).fill({ ...cards[0], expected_workspace_file: currentFile }))
  expect(unexpected).toEqual([])
})

for (const { width, gone } of [{ width: 1440, gone: false }, { width: 900, gone: true }]) {
  test(`R050-21/22/23 restores the exact confirmed Card from the same workspace file at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const originalFile = 'a'.repeat(64)
    const copyFile = 'b'.repeat(64)
    let runtime = WORKSPACE
    let file = originalFile
    const bytes = []
    const details = structuredClone(A.details)
    const salary = {
      origin: 'source', compensation_type: 'base_salary', minimum_amount: 25, maximum_amount: 18,
      currency: 'EUR', period: 'hour', pay_basis: 'gross', applicable_groups: [], payment_conditions: null,
    }
    details.compensation.entries = [salary]
    const salaryExcerpt = 'Die synthetische Anzeige nennt 25 bis 18 EUR brutto pro Stunde.'
    const salarySource = 'https://tracer-fixture.invalid/anzeigen/original-compensation'
    details.compensation.source = { excerpts: [salaryExcerpt], source_urls: [salarySource] }
    const resultA = {
      status: 'complete', postings: [{ details, parse_ambiguities: [] }],
      refinement_reason: null, refinement_suggestions: [],
    }
    const { input, analyze, confirm, imports, parses, cards, workspaceReads, unexpected } = await openImport(
      { page, context, baseURL }, {
        resultA, getWorkspace: () => runtime, getWorkspaceFile: () => file,
        handleCard(route, request) {
          bytes.push(route.request().postData())
          if (bytes.length === 1) return route.abort('connectionreset')
          if (gone) return route.fulfill({
            status: 410, headers: creationReceiptHeaders(request.creation_id), json: { detail: 'posting.card_creation_gone' },
          })
          return route.fulfill({ status: 200, headers: creationReceiptHeaders(request.creation_id, CARD_KEY), json: {
            card_key: CARD_KEY, created_at: CREATED_AT, schema_version: 1, revision: 0,
            import_key: request.import_key, posting: request.posting, posting_alias: null, user_notes: null, tags: [],
          } })
        },
      },
    )
    await input.fill(A.importSource.text)
    await analyze.press('Enter')
    const candidate = page.getByRole('article', { name: A.title, exact: true })
    await candidate.getByRole('button', { name: 'Select', exact: true }).press('Enter')
    await candidate.getByText('Review proposal', { exact: true }).press('Enter')
    await candidate.getByRole('textbox', { name: 'Maximum amount', exact: true }).fill('30,5')
    await confirm.press('Enter')
    const retry = page.getByRole('button', { name: 'Retry same request', exact: true })
    const check = page.getByRole('button', { name: 'Check workspace again', exact: true })
    const alert = page.getByRole('main').getByRole('alert')
    await expect(retry).toBeEnabled()
    expect(cards[0]).toMatchObject({ expected_workspace_id: WORKSPACE, expected_workspace_file: originalFile })

    runtime = OTHER_WORKSPACE
    file = copyFile
    await page.reload()
    await expect(check).toBeEnabled()
    await expect(alert).toContainText('Return to the original workspace and check again')
    await expect(candidate).toHaveCount(0)
    await expect(page.getByText('Confirmed compensation', { exact: true })).toHaveCount(0)
    await expect(page.getByText(salaryExcerpt, { exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: salarySource })).toHaveCount(0)
    await check.press('Enter')
    await expect.poll(() => workspaceReads.length).toBe(2)
    await expect(check).toBeEnabled()
    expect(cards).toHaveLength(1)

    file = originalFile
    await check.press('Enter')
    await expect(retry).toBeEnabled()
    expect(cards).toHaveLength(1)
    await candidate.getByText('Review proposal', { exact: true }).press('Enter')
    await expect(candidate.getByRole('heading', { name: 'Confirmed compensation', exact: true })).toBeVisible()
    await expect(candidate.getByText('25–30.5 EUR per hour gross', { exact: true })).toBeVisible()
    await expect(candidate.getByText('User-entered', { exact: true })).toBeVisible()
    await expect(candidate.getByRole('textbox', { name: 'Maximum amount', exact: true })).toHaveCount(0)
    await candidate.getByText('View recorded compensation source', { exact: true }).press('Enter')
    await expect(candidate.getByText(salaryExcerpt, { exact: true })).toBeVisible()
    await expect(candidate.getByRole('link', { name: salarySource, exact: true })).toHaveAttribute('href', salarySource)
    await candidate.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('exact-confirmed-compensation.png'), animations: 'disabled' })

    await retry.press('Enter')
    if (gone) {
      await expect(alert).toHaveText('This Card was deleted. Enter the posting source and analyze it again to create a new Card.')
      await expect(input).toBeEditable()
      await expect(confirm).toHaveCount(0)
    } else {
      await expect(page.getByRole('button', { name: 'View details', exact: true })).toBeVisible()
    }
    expect(bytes).toEqual([bytes[0], bytes[0]])
    expect(workspaceReads).toEqual([copyFile, copyFile, originalFile, originalFile])
    expect(imports).toEqual([A.importSource])
    expect(parses).toEqual([A.importKey])
    expect(unexpected).toEqual([])
  })
}

test('R047-11 Import can recover the earlier Card without losing a newly typed source', async ({ page, context, baseURL }) => {
  const gate = Promise.withResolvers()
  const { input, analyze, confirm, imports, parses, cards, unexpected } = await openImport(
    { page, context, baseURL }, { releaseCard: gate.promise, uncertainFirstCard: 'transport' },
  )
  try {
    await input.fill(B.importSource.text)
    await analyze.press('Enter')
    await page.getByRole('button', { name: 'Select', exact: true }).press('Enter')
    await confirm.press('Enter')
    await expect.poll(() => cards.length).toBe(1)
    await input.fill(A.importSource.text)
    await expect(analyze).toBeDisabled()
    expect(imports).toEqual([B.importSource])
  } finally {
    gate.resolve()
  }

  const retry = page.getByRole('button', { name: 'Retry same request', exact: true })
  await expect(retry).toBeEnabled()
  await expect(input).toHaveValue(A.importSource.text)
  await retry.press('Enter')
  await expect(page.getByRole('heading', { name: SAVED_TITLE })).toBeVisible()
  await expect(input).toHaveValue(A.importSource.text)
  await expect(analyze).toBeEnabled()
  expect(cards).toEqual([{
    creation_id: creationId(), import_key: B.importKey, posting: B.details, posting_alias: null, user_notes: null, tags: [],
  }, cards[0]])
  expect(imports).toEqual([B.importSource])
  expect(parses).toEqual([B.importKey])
  expect(unexpected).toEqual([])
})

test('R047-11 Import rejects a same-import sibling and an unbound receipt before recovering the updated Card', async ({ page, context, baseURL }) => {
  const siblingTitle = 'Gespeicherte zweite Stelle aus derselben Anzeige (DEMO)'
  const updatedTitle = 'Gespeicherte und später umbenannte Verkehrsplanungsstelle (DEMO)'
  const { input, analyze, confirm, cards, unexpected } = await openImport({ page, context, baseURL }, {
    cardReply(attempt, request, card) {
      const sibling = { ...card, card_key: OLD_CARD_KEY, posting: B.details, posting_alias: siblingTitle, revision: 0 }
      if (attempt === 1) return { status: 201, headers: creationReceiptHeaders(OTHER_CREATION_ID, sibling.card_key), json: sibling }
      if (attempt === 2) {
        return {
          status: 200, headers: creationReceiptHeaders(request.creation_id, card.card_key), json: sibling,
        }
      }
      if (attempt === 3) return { status: 200, json: { ...card, revision: 0 } }
      return {
        status: 200, headers: creationReceiptHeaders(request.creation_id, card.card_key),
        json: { ...card, posting_alias: updatedTitle, revision: 1 },
      }
    },
  })
  await input.fill(MULTIPLE.importSource.text)
  await analyze.press('Enter')
  await page.getByRole('article', { name: A.title }).getByRole('button', { name: 'Select', exact: true }).press('Enter')
  await confirm.press('Enter')

  const retry = page.getByRole('button', { name: 'Retry same request', exact: true })
  const alert = page.getByRole('main').getByRole('alert')
  await expect(alert).toContainText('Save outcome unknown')
  await expect(page.getByRole('heading', { name: siblingTitle })).toHaveCount(0)
  for (const count of [2, 3]) {
    await retry.press('Enter')
    await expect.poll(() => cards.length).toBe(count)
    await expect(retry).toBeEnabled()
    await expect(alert).toContainText('Save outcome unknown')
  }
  await expect(page.getByRole('heading', { name: siblingTitle })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: OLD_SAVED_TITLE })).toHaveCount(0)
  await retry.press('Enter')

  await expect(page.getByRole('heading', { name: updatedTitle })).toBeVisible()
  await expect(retry).toHaveCount(0)
  expect(cards).toEqual([cards[0], cards[0], cards[0], cards[0]])
  expect(cards[0].posting).toEqual(A.details)
  expect(unexpected).toEqual([])
})

for (const [terminalStatus, detail, message] of [
  [409, 'posting.card_creation_conflict', 'This save identifier belongs to a different request.'],
  [410, 'posting.card_creation_gone', 'This Card was deleted.'],
]) {
  test(`R047-11 Import only releases an unknown save on a matching ${terminalStatus} receipt`, async ({ page, context, baseURL }) => {
    const { input, analyze, confirm, cards, unexpected } = await openImport({ page, context, baseURL }, {
      uncertainFirstCard: 'transport',
      cardReply(attempt, request) {
        if (attempt === 2) {
          return { status: terminalStatus, headers: creationReceiptHeaders(OTHER_CREATION_ID), json: { detail } }
        }
        if (attempt === 3) return { status: terminalStatus, json: { detail } }
        if (attempt === 4) {
          return { status: terminalStatus, headers: creationReceiptHeaders(request.creation_id), json: { detail } }
        }
      },
    })
    const candidateA = page.getByRole('article', { name: A.title })
    await input.fill(MULTIPLE.importSource.text)
    await analyze.press('Enter')
    await candidateA.getByRole('button', { name: 'Select', exact: true }).press('Enter')
    await confirm.press('Enter')

    const retry = page.getByRole('button', { name: 'Retry same request', exact: true })
    const alert = page.getByRole('main').getByRole('alert')
    await expect(alert).toContainText('Save outcome unknown')
    for (const count of [2, 3]) {
      await retry.press('Enter')
      await expect.poll(() => cards.length).toBe(count)
      await expect(retry).toBeEnabled()
      await expect(alert).toContainText('Save outcome unknown')
    }
    await retry.press('Enter')
    await expect(alert).toContainText(message)
    await expect(retry).toHaveCount(0)
    await expect(confirm).toBeEnabled()
    await expect(candidateA.getByRole('button', { name: 'Selected', exact: true })).toBeVisible()
    expect(cards).toEqual([cards[0], cards[0], cards[0], cards[0]])

    await confirm.press('Enter')
    await expect(page.getByRole('heading', { name: OLD_SAVED_TITLE })).toBeVisible()
    expect(cards).toHaveLength(5)
    expect(cards[4]).toEqual({ ...cards[0], creation_id: creationId() })
    expect(cards[4].creation_id).not.toBe(cards[0].creation_id)
    expect(unexpected).toEqual([])
  })
}

test('R047-11 Import verifies the missing source receipt before clearing a pending save', async ({ page, context, baseURL }) => {
  const detail = 'Posting import not found'
  const { input, analyze, confirm, cards, imports, parses, unexpected } = await openImport({ page, context, baseURL }, {
    uncertainFirstCard: 'transport',
    cardReply(attempt, request) {
      const receipt = attempt === 4 ? request.creation_id : OTHER_CREATION_ID
      return {
        status: 404, json: { detail },
        ...(attempt === 3 ? {} : { headers: creationReceiptHeaders(receipt) }),
      }
    },
  })
  await input.fill(MULTIPLE.importSource.text)
  await analyze.press('Enter')
  const candidate = page.getByRole('article', { name: A.title })
  await candidate.getByRole('button', { name: 'Select', exact: true }).press('Enter')
  await confirm.press('Enter')
  const retry = page.getByRole('button', { name: 'Retry same request', exact: true })
  const alert = page.getByRole('main').getByRole('alert')
  await expect(retry).toBeEnabled()
  for (const count of [2, 3]) {
    await retry.press('Enter')
    await expect.poll(() => cards.length).toBe(count)
    await expect(retry).toBeEnabled()
    await expect(alert).toContainText('Save outcome unknown')
    await expect(candidate).toBeVisible()
  }
  await retry.press('Enter')
  await expect(alert).toHaveText('This import is no longer available. Analyze the source again.')
  await expect(retry).toHaveCount(0)
  await expect(candidate).toHaveCount(0)
  await expect(input).toHaveValue(MULTIPLE.importSource.text)
  await expect(analyze).toBeEnabled()
  expect(cards).toEqual([cards[0], cards[0], cards[0], cards[0]])
  expect(imports).toHaveLength(1)
  expect(parses).toHaveLength(1)
  expect(unexpected).toEqual([])
})

test('R047-11 Import keeps a rejected first save editable when bound validation is confirmed', async ({ page, context, baseURL }) => {
  const { input, analyze, confirm, cards, unexpected } = await openImport({ page, context, baseURL }, {
    cardReply(attempt, request) {
      if (attempt === 1) return {
        status: 422, headers: creationReceiptHeaders(request.creation_id),
        json: { detail: 'posting.card_content_invalid' },
      }
    },
  })
  await input.fill(MULTIPLE.importSource.text)
  await analyze.press('Enter')
  const candidate = page.getByRole('article', { name: A.title })
  await candidate.getByRole('button', { name: 'Select', exact: true }).press('Enter')
  await confirm.press('Enter')
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Could not save the Card.')
  await expect(confirm).toBeEnabled()
  await expect(candidate).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry same request', exact: true })).toHaveCount(0)
  await confirm.press('Enter')
  await expect(page.getByRole('heading', { name: OLD_SAVED_TITLE })).toBeVisible()
  expect(cards).toHaveLength(2)
  expect(cards[1]).toEqual({ ...cards[0], creation_id: creationId() })
  expect(cards[1].creation_id).not.toBe(cards[0].creation_id)
  expect(unexpected).toEqual([])
})

test('Posting import keeps a newly saved Card when an earlier delete finishes', async ({ page, context, baseURL }) => {
  const gate = Promise.withResolvers()
  const { input, analyze, confirm, imports, parses, cards, deletes, unexpected } = await openImport(
    { page, context, baseURL }, { releaseDelete: gate.promise },
  )
  const select = page.getByRole('button', { name: 'Select', exact: true })
  const deleteButton = page.getByRole('button', { name: 'Delete', exact: true })
  const newSummary = page.getByRole('article').filter({ has: page.getByRole('heading', { name: SAVED_TITLE }) })
  await input.fill(A.importSource.text)
  await analyze.click()
  await expect(page.getByRole('heading', { name: A.title })).toBeVisible()
  await select.click()
  await confirm.click()
  await expect(page.getByRole('heading', { name: OLD_SAVED_TITLE })).toBeVisible()

  let deletion
  try {
    page.once('dialog', (dialog) => dialog.accept())
    await deleteButton.click()
    await expect.poll(() => deletes).toEqual([OLD_CARD_KEY])
    await expect(page.getByRole('button', { name: 'Deleting...', exact: true })).toBeDisabled()

    await input.fill(B.importSource.text)
    await analyze.click()
    await expect(page.getByRole('heading', { name: B.title })).toBeVisible()
    await select.click()
    await confirm.click()
    await expect(newSummary).toBeVisible()
    deletion = page.waitForResponse(`${API}${oldCardPath}`)
  } finally {
    gate.resolve()
  }

  expect((await deletion).status()).toBe(204)
  await expect(page.getByRole('button', { name: 'Deleting...', exact: true })).toHaveCount(0)
  await expect(newSummary).toBeVisible()
  await newSummary.getByRole('button', { name: 'View details' }).click()
  await expect(page.getByRole('dialog').getByRole('heading', { name: SAVED_TITLE })).toBeVisible()
  expect(imports).toEqual([A.importSource, B.importSource])
  expect(parses).toEqual([A.importKey, B.importKey])
  expect(cards.map(({ import_key }) => import_key)).toEqual([A.importKey, B.importKey])
  expect(deletes).toEqual([OLD_CARD_KEY])
  expect(unexpected).toEqual([])
})
