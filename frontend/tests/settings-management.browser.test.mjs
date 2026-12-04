import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { answerEmptyHome } from './fixtures/app-settings.mjs'
export { answerEmptyHome } from './fixtures/app-settings.mjs'

// Full provider/parsing maintenance journey, run through the discovered providers
// entry file. Every request fails closed before navigation: no real backend,
// credential store or supplier can be reached.

const OPENAI_KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const DEEPSEEK_KEY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const API_ORIGIN = 'http://127.0.0.1:8000'

// Settings opens on its Profile category, which reads the two personal domains on arrival.
// This answers ONLY GET /profile and GET /goal with "nothing saved" (null) and counts them; any
// other method falls through to the closed mock, so an unexpected personal write still fails.
// Register it AFTER the closed '**/*' route: Playwright runs later routes first. Provider and
// parsing scenarios do not assert on personal data, so null is the simplest truthful answer.
export async function answerPersonalReads(context) {
  const reads = { profile: 0, goal: 0 }
  await context.route((url) => url.origin === API_ORIGIN && (url.pathname === '/profile' || url.pathname === '/goal'), async (route) => {
    const request = route.request()
    if (request.method() !== 'GET') {
      await route.fallback()
      return
    }
    reads[new URL(request.url()).pathname.slice(1)] += 1
    await route.fulfill({ json: null })
  })
  return reads
}

async function installMocks({ context, baseURL, settings, handlers, unexpectedRequests }) {
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const key = `${request.method()} ${request.url()}`
    if (request.method() === 'GET' && request.url() === 'http://127.0.0.1:8000/settings') {
      // `settings` may be a mutable fixture (serialized per request) or a responder.
      if (typeof settings === 'function') await settings(route)
      else await route.fulfill({ json: settings })
    } else if (handlers[key]) {
      await handlers[key](route, request)
    } else if (url.origin === baseURL && request.method() === 'GET'
      && !['fetch', 'xhr'].includes(request.resourceType()) && !url.pathname.startsWith('/settings')) {
      await route.continue()
    } else {
      unexpectedRequests.push(key)
      await route.abort('blockedbyclient')
    }
  })
  await context.routeWebSocket('**/*', (socket) => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') {
      socket.connectToServer()
    } else {
      unexpectedRequests.push(`WebSocket ${socket.url()}`)
      socket.close()
    }
  })
  await answerEmptyHome(context)
  return answerPersonalReads(context)
}

// Gives any wrongly issued follow-up request time to reach the closed mock before
// a "no extra request" assertion; it does not replace the explicit state waits.
async function settle(page) {
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 250)))
}

async function openApiSettings(page) {
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'API', exact: true }).click()
}

function providerRow(page, providerName, listName = 'Saved providers') {
  return page.getByRole('list', { name: listName }).getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: providerName, exact: true }) })
}

// Maintenance actions live behind a persistent, named per-row menu trigger. This
// helper uses only the user-visible roles: open the row's menu, then pick an item.
async function openProviderAction(page, providerName, action, listName) {
  const row = providerRow(page, providerName, listName)
  const trigger = row.getByRole('button', { name: `Provider actions for ${providerName}`, exact: true })
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await row.getByRole('menuitem', { name: action, exact: true }).click()
}

// Provider UUIDs are stable identities for requests, never ordinary page content.
// Checks rendered text plus the accessible-name attributes a user or reader sees.
async function expectNoProviderUuid(page) {
  const rendered = await page.evaluate(() => {
    const attributes = [...document.querySelectorAll('[aria-label],[title],[placeholder]')]
      .map((element) => ['aria-label', 'title', 'placeholder'].map((name) => element.getAttribute(name) ?? '').join(' '))
    return `${document.body.innerText}\n${attributes.join('\n')}`
  })
  for (const key of [OPENAI_KEY, DEEPSEEK_KEY]) expect(rendered, 'A full provider UUID is visible').not.toContain(key)
}

// Posting parsing shows the saved selection first; the editable draft is a separate,
// explicitly opened form. These locators keep that distinction readable.
function parsingArea(page) {
  const region = page.getByRole('region', { name: 'Posting parsing', exact: true })
  return {
    region,
    baseline: region.locator('.posting-parse-settings__baseline'),
    model: region.locator('.posting-parse-settings__model'),
    edit: region.getByRole('button', { name: 'Edit parsing settings', exact: true }),
    provider: page.getByRole('combobox', { name: 'Parsing provider', exact: true }),
    modelInput: page.getByLabel('Parsing model', { exact: true }),
    save: page.getByRole('button', { name: 'Save parsing settings', exact: true }),
    cancel: page.getByRole('button', { name: 'Cancel parsing changes', exact: true }),
    defaults: page.getByRole('button', { name: 'Use default settings', exact: true }),
    form: page.locator('form.posting-parse-settings__form'),
  }
}

const ENVIRONMENT_DEFAULT = 'Default provider and model'

test('French provider creation checks the saved list before retrying with the original draft', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const provider = { provider_key: DEEPSEEK_KEY, provider: 'deepseek', display_name: 'Clé mobilité 王', monthly_budget_usd: 12.5 }
  const fakeKey = 'FAKE_PROVIDER_BROWSER_KEY_NOT_A_CREDENTIAL'
  const unexpectedRequests = []
  const posts = []
  let settingsGets = 0
  await installMocks({ context, baseURL, unexpectedRequests,
    settings: async route => {
      settingsGets += 1
      await route.fulfill({ json: { user: { display_name: null }, ai: { providers: [], tasks: [] } } })
    },
    handlers: {
      [`POST ${API_ORIGIN}/settings/ai/providers`]: async (route, request) => {
        posts.push(request.postDataJSON())
        await route.fulfill(posts.length === 1 ? { status: 503 } : { status: 201, json: provider })
      },
    },
  })
  await page.goto('/')
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('fr')
  await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Paramètres', exact: true }).press('Enter')
  await page.getByRole('navigation', { name: 'Rubriques des paramètres' }).getByRole('button', { name: 'API', exact: true }).press('Enter')
  const addProvider = page.getByRole('button', { name: 'Ajouter un fournisseur', exact: true })
  await expect(addProvider).toBeEnabled()
  await addProvider.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Ajouter un fournisseur', exact: true })
  const name = dialog.getByLabel('Nom affiché', { exact: true })
  const key = dialog.getByLabel('Clé API', { exact: true })
  const budget = dialog.getByLabel('Budget mensuel (USD, facultatif)', { exact: true })
  const submit = dialog.getByRole('button', { name: 'Ajouter un fournisseur', exact: true })
  const check = dialog.getByRole('button', { name: 'Consulter les fournisseurs enregistrés', exact: true })
  await dialog.getByRole('combobox', { name: 'Plateforme', exact: true }).selectOption('deepseek')
  await name.fill(provider.display_name)
  await key.fill(fakeKey)
  await budget.pressSequentially('12,50')
  const initialGets = settingsGets
  await submit.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('Impossible de confirmer l’ajout du fournisseur.')
  await expect(check).toBeFocused()
  await expect(submit).toBeDisabled()
  expect(settingsGets).toBe(initialGets)
  await check.press('Enter')
  await expect(dialog.getByText('Aucun fournisseur enregistré.', { exact: true })).toBeVisible()
  await expect(submit).toBeEnabled()
  expect(settingsGets).toBe(initialGets + 1)
  expect(posts).toHaveLength(1)
  await expect(name).toHaveValue(provider.display_name)
  await expect(key).toHaveValue(fakeKey)
  await expect(budget).toHaveValue('12,50')
  await expect(key).toHaveAttribute('type', 'password')
  await submit.press('Enter')
  await expect(page.getByRole('status')).toContainText('Fournisseur ajouté. La clé API reste à tester.')
  await expect(page.getByRole('heading', { name: provider.display_name, exact: true })).toBeVisible()
  expect(posts).toEqual(Array(2).fill({ provider: 'deepseek', display_name: provider.display_name, api_key: fakeKey, monthly_budget_usd: 12.5 }))
  expect(unexpectedRequests).toEqual([])
})

test('French provider editing validates and saves a decimal comma with the original name', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const provider = { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'ÖPNV · mobilité · 公共交通', monthly_budget_usd: 7.5 }
  const unexpectedRequests = []
  const patches = []
  await installMocks({ context, baseURL, unexpectedRequests,
    settings: { user: { display_name: null }, ai: { providers: [provider], tasks: [] } },
    handlers: {
      [`PATCH ${API_ORIGIN}/settings/ai/providers/${OPENAI_KEY}`]: async (route, request) => {
        patches.push(request.postDataJSON())
        await route.fulfill({ json: { ...provider, monthly_budget_usd: 12.5 } })
      },
    } })
  await page.goto('/')
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('fr')
  await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Paramètres', exact: true }).press('Enter')
  await page.getByRole('navigation', { name: 'Rubriques des paramètres' }).getByRole('button', { name: 'API', exact: true }).press('Enter')
  const listName = 'Fournisseurs enregistrés'
  const row = providerRow(page, provider.display_name, listName)
  const trigger = row.getByRole('button', { name: `Actions pour ${provider.display_name}`, exact: true })
  const edit = row.getByRole('menuitem', { name: 'Modifier le fournisseur', exact: true })
  const dollars = new Intl.NumberFormat('fr', { style: 'currency', currency: 'USD' })
  const startEditing = async () => {
    await trigger.press('ArrowDown')
    await expect(edit).toBeFocused()
    await page.keyboard.press('Enter')
  }
  await expect(row.getByText('Budget mensuel · USD', { exact: true })).toBeVisible()
  await expect(row).toContainText(dollars.format(7.5))
  await trigger.press('ArrowDown')
  await expect(row.getByRole('menuitem')).toHaveText(['Modifier le fournisseur', 'Remplacer la clé API', 'Supprimer le fournisseur'])
  await expect(edit).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await startEditing()
  const dialog = page.getByRole('dialog', { name: 'Modifier le fournisseur', exact: true })
  const name = dialog.getByLabel('Nom affiché', { exact: true })
  const budget = dialog.getByLabel('Budget mensuel (USD, facultatif)', { exact: true })
  const submit = dialog.getByRole('button', { name: 'Enregistrer les modifications', exact: true })
  await expect(name).toHaveValue(provider.display_name)
  await expect(budget).toHaveValue('7,5')
  await budget.fill('-1')
  await submit.click()
  await expect(dialog.getByRole('alert')).toHaveText('Saisissez un budget mensuel de zéro ou plus, ou laissez le champ vide.')
  await expect(budget).toBeFocused()
  expect(patches).toEqual([])
  await budget.fill('')
  await budget.pressSequentially('12,50')
  await expect(budget).toHaveValue('12,50')
  await submit.click()
  await expect(trigger).toBeFocused()
  await expect(row).toContainText(dollars.format(12.5))
  expect(patches).toEqual([{ display_name: provider.display_name, monthly_budget_usd: 12.5 }])
  await startEditing()
  await expect(budget).toHaveValue('12,5')
  expect(unexpectedRequests).toEqual([])
})

test('editing a provider adopts the server result and preserves other rows', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [
        { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: 10 },
        { provider_key: DEEPSEEK_KEY, provider: 'deepseek', display_name: 'DeepSeek alt', monthly_budget_usd: null },
      ],
      tasks: [],
    },
  }
  const serverUpdated = {
    provider_key: OPENAI_KEY, provider: 'openai', display_name: 'Server canonical name', monthly_budget_usd: 7.5,
  }
  const patches = []
  const unexpectedRequests = []

  const personalReads = await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      [`PATCH http://127.0.0.1:8000/settings/ai/providers/${OPENAI_KEY}`]: async (route, request) => {
        patches.push(request.postDataJSON())
        await route.fulfill({ json: serverUpdated })
      },
    },
  })

  await openApiSettings(page)
  const providers = page.getByRole('list', { name: 'Saved providers' })
  await expect(providers.getByRole('listitem')).toHaveCount(2)
  // The default Profile category read each personal domain once on arrival; switching to the
  // API category added no personal reads of its own (these reads are not API-tab preloading).
  await settle(page)
  expect(personalReads).toEqual({ profile: 1, goal: 1 })
  const deepseekText = await providers.getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: 'DeepSeek alt', exact: true }) }).textContent()

  // Before any menu opens, no maintenance action is a standing row button.
  await expect(providers.getByRole('button', { name: 'Edit provider', exact: true })).toHaveCount(0)
  await expect(providers.getByRole('button', { name: 'Replace API key', exact: true })).toHaveCount(0)
  await expect(providers.getByRole('button', { name: 'Delete provider', exact: true })).toHaveCount(0)
  await openProviderAction(page, 'OpenAI main', 'Edit provider')

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Edit provider', exact: true })).toBeVisible()
  await expectNoProviderUuid(page)
  await dialog.getByLabel('Display name', { exact: true }).fill('  Renamed draft  ')
  await dialog.getByLabel('Monthly budget (USD) · Optional', { exact: true }).fill('7.5')
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click()

  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)
  const updatedRow = providers.getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: 'Server canonical name', exact: true }) })
  await expect(updatedRow).toHaveCount(1)
  await expect(updatedRow).toContainText('$7.50')
  // The dialog opener (a menu item) is gone; focus returns to the persistent row trigger.
  await expect(updatedRow.getByRole('button', { name: 'Provider actions for Server canonical name', exact: true })).toBeFocused()
  await expectNoProviderUuid(page)
  await expect(providers.getByRole('listitem')).toHaveCount(2)
  await expect(providers.getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: 'DeepSeek alt', exact: true }) })).toHaveText(deepseekText)
  await expect(page.getByText('Provider settings saved.')).toBeVisible()

  expect(patches).toHaveLength(1)
  expect(patches[0]).toEqual({ display_name: 'Renamed draft', monthly_budget_usd: 7.5 })
  expect(patches[0]).not.toHaveProperty('provider_key')
  expect(patches[0]).not.toHaveProperty('api_key')
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('replacing an API key is write-only, masked, and reopens empty', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [{ provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null }],
      tasks: [],
    },
  }
  const secretMarker = 'FAKE_MANAGE_BROWSER_KEY_NOT_A_CREDENTIAL'
  const apiKey = `  ${secretMarker}  `
  const puts = []
  const unexpectedRequests = []

  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      [`PUT http://127.0.0.1:8000/settings/ai/providers/${OPENAI_KEY}/api-key`]: async (route, request) => {
        puts.push(request.postDataJSON())
        await route.fulfill({ status: 204 })
      },
    },
  })

  await openApiSettings(page)
  const providers = page.getByRole('list', { name: 'Saved providers' })
  await expect(providers.getByRole('listitem')).toHaveCount(1)
  await openProviderAction(page, 'OpenAI main', 'Replace API key')

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Replace API key', exact: true })).toBeVisible()
  await expectNoProviderUuid(page)
  const key = dialog.getByLabel('New API key', { exact: true })
  await expect(key).toHaveValue('')
  await expect(key).toHaveAttribute('type', 'password')
  await key.fill(apiKey)
  await dialog.getByRole('button', { name: 'Replace API key', exact: true }).click()

  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)
  await expect(page.getByText('API key replaced. It has not been tested with the provider.')).toBeVisible()
  expect(await page.locator('body').innerText()).not.toContain(secretMarker)

  // Reopen: the key draft is empty and masked; the secret is never displayed.
  await expect(providerRow(page, 'OpenAI main').getByRole('button', { name: 'Provider actions for OpenAI main', exact: true })).toBeFocused()
  await openProviderAction(page, 'OpenAI main', 'Replace API key')
  const reopened = page.getByRole('dialog').getByLabel('New API key', { exact: true })
  await expect(reopened).toHaveValue('')
  await expect(reopened).toHaveAttribute('type', 'password')
  expect(await page.locator('body').innerText()).not.toContain(secretMarker)
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)
  await expect(providerRow(page, 'OpenAI main').getByRole('button', { name: 'Provider actions for OpenAI main', exact: true })).toBeFocused()

  expect(puts).toHaveLength(1)
  expect(puts[0]).toEqual({ api_key: apiKey })
  expect(puts[0]).not.toHaveProperty('provider_key')
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('deleting an unreferenced provider requires confirmation and removes it', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [
        { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null },
        { provider_key: DEEPSEEK_KEY, provider: 'deepseek', display_name: 'DeepSeek alt', monthly_budget_usd: null },
      ],
      tasks: [],
    },
  }
  const deletes = []
  const unexpectedRequests = []

  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      [`DELETE http://127.0.0.1:8000/settings/ai/providers/${DEEPSEEK_KEY}`]: async (route, request) => {
        deletes.push(request.url())
        await route.fulfill({ status: 204 })
      },
    },
  })

  await openApiSettings(page)
  const providers = page.getByRole('list', { name: 'Saved providers' })
  await expect(providers.getByRole('listitem')).toHaveCount(2)
  await openProviderAction(page, 'DeepSeek alt', 'Delete provider')

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Delete provider', exact: true })).toBeVisible()
  await expectNoProviderUuid(page)
  const submit = dialog.getByRole('button', { name: 'Delete provider', exact: true })
  await expect(submit).toBeDisabled()
  await dialog.getByRole('checkbox', { name: /I confirm deletion/ }).check()
  await expect(submit).toBeEnabled()
  await submit.click()

  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)
  await expect(providers.getByRole('listitem')).toHaveCount(1)
  // The deleted row's trigger no longer exists; focus lands on a still-present page action.
  await expect(page.getByRole('button', { name: 'Refresh providers', exact: true })).toBeFocused()
  await expect(providers).not.toContainText('DeepSeek alt')
  await expect(page.getByText('Provider and its stored API key deleted.')).toBeVisible()
  expect(deletes).toEqual([`http://127.0.0.1:8000/settings/ai/providers/${DEEPSEEK_KEY}`])
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('French provider deletion opens parsing settings when the provider is still in use', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [{ provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null }],
      tasks: [{ task: 'posting_parse', provider_key: OPENAI_KEY, model: 'test_model' }],
    },
  }
  const unexpectedRequests = []

  // Any mutation is recorded as unexpected and aborted.
  await installMocks({ context, baseURL, settings, unexpectedRequests, handlers: {} })

  await page.goto('/')
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('fr')
  await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Paramètres', exact: true }).press('Enter')
  await page.getByRole('navigation', { name: 'Rubriques des paramètres' }).getByRole('button', { name: 'API', exact: true }).press('Enter')
  const row = providerRow(page, 'OpenAI main', 'Fournisseurs enregistrés')
  await row.getByRole('button', { name: 'Actions pour OpenAI main', exact: true }).press('ArrowUp')
  const remove = row.getByRole('menuitem', { name: 'Supprimer le fournisseur', exact: true })
  await expect(remove).toBeFocused()
  await page.keyboard.press('Enter')

  const dialog = page.getByRole('dialog', { name: 'Supprimer le fournisseur', exact: true })
  await expect(dialog.getByRole('alert')).toHaveText('L’analyse des offres utilise ce fournisseur.')
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Supprimer le fournisseur', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Accéder aux paramètres d’analyse', exact: true }).press('Enter')
  await expect(dialog).toHaveCount(0)
  const parsing = page.getByRole('region', { name: 'Analyse des offres', exact: true })
  await expect(parsing.getByRole('button', { name: 'Modifier les paramètres d’analyse', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  const draft = parsing.getByRole('form')
  await expect(draft.getByRole('combobox')).toHaveValue(OPENAI_KEY)
  await expect(draft.getByRole('textbox')).toHaveValue('test_model')
  await draft.getByRole('textbox').fill('brouillon_local')
  await row.getByRole('button', { name: 'Actions pour OpenAI main', exact: true }).press('ArrowUp')
  await expect(remove).toBeFocused()
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: 'Accéder aux paramètres d’analyse', exact: true }).press('Enter')
  await expect(draft).toBeFocused()
  await expect(draft.getByRole('textbox')).toHaveValue('brouillon_local')
  await expect(row).toBeVisible()
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('posting parsing lists only supported providers, saves, and clears to defaults', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [
        { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null },
        { provider_key: DEEPSEEK_KEY, provider: 'deepseek', display_name: 'DeepSeek alt', monthly_budget_usd: null },
      ],
      tasks: [],
    },
  }
  const puts = []
  const deletes = []
  const unexpectedRequests = []

  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      'PUT http://127.0.0.1:8000/settings/ai/tasks/posting_parse': async (route, request) => {
        puts.push(request.postDataJSON())
        await route.fulfill({ json: { task: 'posting_parse', provider_key: OPENAI_KEY, model: 'test_parse_model' } })
      },
      'DELETE http://127.0.0.1:8000/settings/ai/tasks/posting_parse': async (route) => {
        deletes.push(route.request().url())
        await route.fulfill({ status: 204 })
      },
    },
  })

  await openApiSettings(page)
  const parsing = parsingArea(page)
  await expect(page.getByRole('heading', { name: 'Posting parsing', exact: true })).toBeVisible()

  // The effective-configuration summary comes first; the editable form is not standing.
  await expect(parsing.baseline).toHaveText(ENVIRONMENT_DEFAULT)
  await expect(parsing.model).toHaveCount(0)
  await expect(parsing.region).toContainText('Settings are saved on this device.')
  await expect(parsing.region).toContainText('Analyzing a posting sends it to OpenAI and may incur charges.')
  await expect(parsing.provider).toHaveCount(0)
  await expect(parsing.modelInput).toHaveCount(0)
  await expect(parsing.form).toHaveCount(0)
  await expect(parsing.edit).toBeEnabled()
  await expect(parsing.edit).toHaveAttribute('aria-expanded', 'false')

  await parsing.edit.click()
  await expect(parsing.form).toBeVisible()
  await expect(parsing.edit).toHaveAttribute('aria-expanded', 'true')
  // Only OpenAI providers are selectable; DeepSeek is not an option.
  expect(await parsing.provider.locator('option').allTextContents())
    .toEqual(['Choose an OpenAI provider', 'OpenAI main'])
  // Nothing typed so far is effective: the summary still shows the environment default.
  await expect(parsing.baseline).toHaveText(ENVIRONMENT_DEFAULT)

  await parsing.provider.selectOption(OPENAI_KEY)
  await parsing.modelInput.fill('  test_parse_model  ')
  await expect(parsing.baseline).toHaveText(ENVIRONMENT_DEFAULT)
  await parsing.save.click()

  await expect(page.getByText('Posting parsing settings saved. They apply to the next Analyze request.')).toBeVisible()
  await expect(parsing.baseline).toHaveText('OpenAI main')
  await expect(parsing.model).toHaveText('test_parse_model')
  // Saving ends the draft: the form closes and focus returns to the Edit action.
  await expect(parsing.form).toHaveCount(0)
  await expect(parsing.edit).toBeFocused()
  expect(puts).toHaveLength(1)
  expect(puts[0]).toEqual({ provider_key: OPENAI_KEY, model: 'test_parse_model' })

  // Restoring defaults is an explicit action available from the draft.
  await parsing.edit.click()
  await parsing.defaults.click()
  await expect(page.getByText('Future analyses will use the default settings.')).toBeVisible()
  await expect(parsing.baseline).toHaveText(ENVIRONMENT_DEFAULT)
  await expect(parsing.model).toHaveCount(0)
  await expect(parsing.form).toHaveCount(0)
  expect(deletes).toEqual(['http://127.0.0.1:8000/settings/ai/tasks/posting_parse'])
  expect(puts).toHaveLength(1)
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('cancelling a parsing draft discards it without any write and keeps the saved summary', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [{ provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null }],
      tasks: [{ task: 'posting_parse', provider_key: OPENAI_KEY, model: 'saved_model' }],
    },
  }
  const unexpectedRequests = []

  // No PUT or DELETE handler: any write is recorded as unexpected and aborted.
  await installMocks({ context, baseURL, settings, unexpectedRequests, handlers: {} })

  await openApiSettings(page)
  const parsing = parsingArea(page)
  await expect(parsing.baseline).toHaveText('OpenAI main')
  await expect(parsing.model).toHaveText('saved_model')
  await expect(parsing.form).toHaveCount(0)

  await parsing.edit.click()
  await expect(parsing.modelInput).toHaveValue('saved_model')
  await expect(parsing.save, 'An unchanged draft has nothing to save').toBeDisabled()
  await parsing.modelInput.fill('draft_only_model')
  await expect(parsing.save).toBeEnabled()
  // The draft is not the effective configuration.
  await expect(parsing.model).toHaveText('saved_model')

  await parsing.cancel.click()
  await expect(parsing.form).toHaveCount(0)
  await expect(parsing.model).toHaveText('saved_model')
  await expect(parsing.edit).toBeFocused()
  await expect(parsing.edit).toHaveAttribute('aria-expanded', 'false')

  // Reopening starts from the saved selection, not the discarded draft.
  await parsing.edit.click()
  await expect(parsing.modelInput).toHaveValue('saved_model')
  await expect(parsing.provider).toHaveValue(OPENAI_KEY)
  await settle(page)
  expect(unexpectedRequests, 'Cancelling must not issue any write; all requests must be mocked').toEqual([])
})

test('provider edit and key validation reject invalid entries without requests', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [{ provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null }],
      tasks: [],
    },
  }
  const patches = []
  const puts = []
  const unexpectedRequests = []

  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      [`PATCH http://127.0.0.1:8000/settings/ai/providers/${OPENAI_KEY}`]: async (route, request) => {
        patches.push(request.postDataJSON())
        await route.fulfill({ json: { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null } })
      },
      [`PUT http://127.0.0.1:8000/settings/ai/providers/${OPENAI_KEY}/api-key`]: async (route, request) => {
        puts.push(request.postDataJSON())
        await route.fulfill({ status: 204 })
      },
    },
  })

  await openApiSettings(page)
  const providers = page.getByRole('list', { name: 'Saved providers' })
  await expect(providers.getByRole('listitem')).toHaveCount(1)

  // Blank display name is rejected and no PATCH is sent.
  await openProviderAction(page, 'OpenAI main', 'Edit provider')
  let dialog = page.getByRole('dialog')
  await dialog.getByLabel('Display name', { exact: true }).fill('   ')
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Enter a display name.')
  await expect(dialog.getByLabel('Display name', { exact: true })).toBeFocused()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)

  // Negative budget is rejected and no PATCH is sent.
  await openProviderAction(page, 'OpenAI main', 'Edit provider')
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Monthly budget (USD) · Optional', { exact: true }).fill('-1')
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Enter a finite monthly budget of zero or more, or leave it empty.')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)

  // Blank key is rejected and no PUT is sent.
  await openProviderAction(page, 'OpenAI main', 'Replace API key')
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('New API key', { exact: true }).fill('')
  await dialog.getByRole('button', { name: 'Replace API key', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Enter an API key.')

  expect(patches).toHaveLength(0)
  expect(puts).toHaveLength(0)
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('editing distinguishes null and zero budget in the PATCH body', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [{ provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null }],
      tasks: [],
    },
  }
  const patches = []
  const unexpectedRequests = []

  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      [`PATCH http://127.0.0.1:8000/settings/ai/providers/${OPENAI_KEY}`]: async (route, request) => {
        const body = request.postDataJSON()
        patches.push(body)
        await route.fulfill({ json: { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: body.monthly_budget_usd } })
      },
    },
  })

  await openApiSettings(page)
  const providers = page.getByRole('list', { name: 'Saved providers' })
  await expect(providers.getByRole('listitem')).toHaveCount(1)

  // Empty budget saves as null.
  await openProviderAction(page, 'OpenAI main', 'Edit provider')
  let dialog = page.getByRole('dialog')
  await dialog.getByLabel('Monthly budget (USD) · Optional', { exact: true }).fill('')
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)

  // Zero budget saves as 0.
  await openProviderAction(page, 'OpenAI main', 'Edit provider')
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Monthly budget (USD) · Optional', { exact: true }).fill('0')
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)

  expect(patches).toEqual([
    { display_name: 'OpenAI main', monthly_budget_usd: null },
    { display_name: 'OpenAI main', monthly_budget_usd: 0 },
  ])
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('pending provider edit blocks duplicate submits and Escape and retains the draft on failure', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [{ provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null }],
      tasks: [],
    },
  }
  const secretMarker = 'FAKE_EDIT_FAILURE_NOT_A_CREDENTIAL'
  const patches = []
  const unexpectedRequests = []
  let patchArrived = false
  const responseGate = Promise.withResolvers()

  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      [`PATCH http://127.0.0.1:8000/settings/ai/providers/${OPENAI_KEY}`]: async (route, request) => {
        patches.push(request.postDataJSON())
        patchArrived = true
        await responseGate.promise
        await route.fulfill({ status: 500, json: { detail: { code: 'settings.ai_operation_failed', message: secretMarker } } })
      },
    },
  })

  try {
    await openApiSettings(page)
    const providers = page.getByRole('list', { name: 'Saved providers' })
    await expect(providers.getByRole('listitem')).toHaveCount(1)
    await openProviderAction(page, 'OpenAI main', 'Edit provider')

    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Display name', { exact: true }).fill('  Renamed draft  ')
    const submit = dialog.locator('button[type="submit"]')
    await submit.click()
    await expect.poll(() => patchArrived, { message: 'The mock intercepted the PATCH before any response' }).toBe(true)

    // Saving state disables controls and blocks Escape before the response lands.
    await expect(dialog.locator('form')).toHaveAttribute('aria-busy', 'true')
    await expect(dialog.getByLabel('Display name', { exact: true })).toBeDisabled()
    await expect(submit).toHaveAccessibleName('Saving…', { exact: true })
    await expect(submit).toBeDisabled()
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()

    // Repeated submit events reach the real React onSubmit handler (it calls
    // preventDefault, so dispatchEvent reports false) but must not issue another PATCH.
    // A disabled button cannot submit, so the events are dispatched on the form itself.
    const dispatched = await dialog.locator('form').evaluate((form) => [0, 1].map(
      () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    ))
    expect(dispatched, 'Both submit events must have been handled by the form handler').toEqual([false, false])
    await settle(page)
    expect(patches).toHaveLength(1)

    responseGate.resolve()
    const alert = dialog.getByRole('alert')
    await expect(alert).toContainText('Could not confirm that your changes were saved.')
    await expect(submit).toBeDisabled()
    await expect(alert).not.toContainText(secretMarker)
    await expect(dialog.locator('form')).toHaveAttribute('aria-busy', 'false')
    await expect(dialog.getByLabel('Display name', { exact: true })).toHaveValue('  Renamed draft  ')
    expect(await page.locator('body').innerText()).not.toContain(secretMarker)
    expect(patches).toHaveLength(1)
    expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
  } finally {
    responseGate.resolve()
  }
})

test('French API key replacement can retry explicitly and reopens empty', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const secretMarker = 'FAKE_KEY_FAILURE_MARKER_NOT_A_CREDENTIAL'
  const apiKey = `  ${secretMarker}  `
  const provider = { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'Mobilité · 公共交通', monthly_budget_usd: null }
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [provider],
      tasks: [],
    },
  }
  const puts = []
  const unexpectedRequests = []

  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      [`PUT http://127.0.0.1:8000/settings/ai/providers/${OPENAI_KEY}/api-key`]: async (route, request) => {
        puts.push(request.postDataJSON())
        await route.fulfill(puts.length === 1
          ? { status: 500, json: { detail: { code: 'settings.ai_credential_state_uncertain', message: secretMarker } } }
          : { status: 204 })
      },
    },
  })

  await page.goto('/')
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('fr')
  await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Paramètres', exact: true }).press('Enter')
  await page.getByRole('navigation', { name: 'Rubriques des paramètres' }).getByRole('button', { name: 'API', exact: true }).press('Enter')
  const row = providerRow(page, provider.display_name, 'Fournisseurs enregistrés')
  const trigger = row.getByRole('button', { name: `Actions pour ${provider.display_name}`, exact: true })
  const action = 'Remplacer la clé API'
  const openReplacement = async () => {
    await trigger.press('ArrowDown')
    await expect(row.getByRole('menuitem', { name: 'Modifier le fournisseur', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(row.getByRole('menuitem', { name: action, exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
  }
  await openReplacement()

  const dialog = page.getByRole('dialog', { name: action, exact: true })
  const key = dialog.getByLabel('Nouvelle clé API', { exact: true })
  const submit = dialog.getByRole('button', { name: action, exact: true })
  await submit.click()
  await expect(dialog.getByRole('alert')).toHaveText('Saisissez une clé API.')
  await expect(key).toBeFocused()
  expect(puts).toHaveLength(0)
  await key.fill(apiKey)
  await submit.click()

  const alert = dialog.getByRole('alert')
  await expect(alert).toHaveText('Impossible de confirmer le remplacement de la clé API.')
  await expect(alert).not.toContainText(secretMarker)
  expect(await page.locator('body').innerText()).not.toContain(secretMarker)
  await expect(key).toHaveAttribute('type', 'password')
  expect(await key.inputValue() === apiKey, 'The masked draft retains its original text').toBe(true)
  await expect(dialog.getByRole('button', { name: 'Réessayer', exact: true })).toBeFocused()
  await settle(page)
  expect(puts).toHaveLength(1)
  await page.keyboard.press('Enter')

  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('Clé API remplacée. La nouvelle clé reste à tester.', { exact: true })).toBeVisible()
  await expect(trigger).toBeFocused()
  await openReplacement()
  await expect(key).toHaveValue('')
  await expect(key).toHaveAttribute('type', 'password')
  await dialog.getByRole('button', { name: 'Annuler', exact: true }).press('Enter')
  await expect(trigger).toBeFocused()
  expect(puts).toHaveLength(2)
  expect(puts.every(body => Object.keys(body).length === 1 && body.api_key === apiKey), 'Both writes carry only the original key').toBe(true)
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('a provider deletion conflict offers to refresh without repeating the deletion', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [
        { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null },
        { provider_key: DEEPSEEK_KEY, provider: 'deepseek', display_name: 'DeepSeek alt', monthly_budget_usd: null },
      ],
      tasks: [],
    },
  }
  const deletes = []
  const unexpectedRequests = []
  let settingsGets = 0

  await installMocks({
    context, baseURL, unexpectedRequests,
    settings: async route => {
      settingsGets += 1
      await route.fulfill({ json: settings })
    },
    handlers: {
      [`DELETE http://127.0.0.1:8000/settings/ai/providers/${DEEPSEEK_KEY}`]: async (route) => {
        deletes.push(route.request().url())
        settings.ai.providers[1].display_name = 'Refreshed DeepSeek name'
        await route.fulfill({ status: 409, json: { detail: { code: 'settings.ai_provider_in_use', message: 'test_secret_api_key' } } })
      },
    },
  })

  await openApiSettings(page)
  const providers = page.getByRole('list', { name: 'Saved providers' })
  await expect(providers.getByRole('listitem')).toHaveCount(2)
  await openProviderAction(page, 'DeepSeek alt', 'Delete provider')

  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox', { name: /I confirm deletion/ }).check()
  const initialGets = settingsGets
  await dialog.getByRole('button', { name: 'Delete provider', exact: true }).click()

  const alert = dialog.getByRole('alert')
  await expect(alert).toHaveText('A task still uses this provider.')
  await expect(alert).not.toContainText('test_secret_api_key')
  await expect(dialog.getByRole('button', { name: 'Refresh providers', exact: true })).toBeFocused()
  expect(settingsGets).toBe(initialGets)
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(providers.getByRole('listitem')).toHaveCount(2)
  await expect(providers.getByRole('heading', { name: 'Refreshed DeepSeek name', exact: true })).toBeVisible()
  expect(settingsGets).toBe(initialGets + 1)
  expect(deletes).toHaveLength(1)
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('posting parsing failure retains the draft and cancel restores the saved selection', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [{ provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null }],
      tasks: [],
    },
  }
  const puts = []
  const unexpectedRequests = []

  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      'PUT http://127.0.0.1:8000/settings/ai/tasks/posting_parse': async (route, request) => {
        puts.push(request.postDataJSON())
        await route.fulfill({ status: 500, json: { detail: { code: 'settings.ai_operation_failed', message: 'test_secret_api_key' } } })
      },
    },
  })

  await openApiSettings(page)
  const parsing = parsingArea(page)
  await expect(page.getByRole('heading', { name: 'Posting parsing', exact: true })).toBeVisible()
  await parsing.edit.click()
  await parsing.provider.selectOption(OPENAI_KEY)
  await parsing.modelInput.fill('  test_parse_model  ')
  await parsing.save.click()

  // Failure retains the draft and shows a fixed safe error; the form stays open and
  // the summary keeps showing the still-effective saved selection.
  await expect(page.getByRole('alert')).toHaveText('Could not confirm that your parsing settings were saved.')
  await expect(parsing.region.getByRole('button', { name: 'Read saved settings', exact: true })).toBeFocused()
  await expect(parsing.save).toBeDisabled()
  await expect(parsing.form).toBeVisible()
  await expect(parsing.modelInput).toHaveValue('  test_parse_model  ')
  await expect(parsing.provider).toHaveValue(OPENAI_KEY)
  await expect(parsing.baseline).toHaveText(ENVIRONMENT_DEFAULT)
  expect(await page.locator('body').innerText()).not.toContain('test_secret_api_key')

  // Cancel parsing changes closes the draft and restores the empty saved selection.
  await parsing.cancel.click()
  await expect(parsing.form).toHaveCount(0)
  await expect(parsing.baseline).toHaveText(ENVIRONMENT_DEFAULT)
  await parsing.edit.click()
  await expect(parsing.modelInput).toHaveValue('')
  await expect(parsing.provider).toHaveValue('')

  expect(puts).toHaveLength(1)
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('posting parsing with only DeepSeek providers shows an actionable prompt without writes', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [{ provider_key: DEEPSEEK_KEY, provider: 'deepseek', display_name: 'DeepSeek alt', monthly_budget_usd: null }],
      tasks: [],
    },
  }
  const unexpectedRequests = []

  await installMocks({ context, baseURL, settings, unexpectedRequests, handlers: {} })

  await openApiSettings(page)
  const parsing = parsingArea(page)
  await expect(page.getByRole('heading', { name: 'Posting parsing', exact: true })).toBeVisible()
  await expect(page.getByText('No OpenAI provider is available. Add an OpenAI provider above to configure parsing.')).toBeVisible()
  await parsing.edit.click()
  await expect(parsing.provider).toBeDisabled()
  await expect(parsing.modelInput).toBeDisabled()
  await expect(parsing.save).toBeDisabled()
  await expect(parsing.baseline).toHaveText(ENVIRONMENT_DEFAULT)

  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('display name saves trimmed, clears to null, and cancels a draft', async ({ page, context, baseURL }) => {
  let savedUser = { display_name: null }
  const patches = []
  const unexpectedRequests = []

  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === 'GET' && request.url() === 'http://127.0.0.1:8000/settings') {
      await route.fulfill({ json: { user: savedUser, ai: { providers: [], tasks: [] } } })
    } else if (request.method() === 'PATCH' && request.url() === 'http://127.0.0.1:8000/settings/user') {
      const body = request.postDataJSON()
      patches.push(body)
      savedUser = { display_name: body.display_name }
      await route.fulfill({ json: { user: savedUser, ai: { providers: [], tasks: [] } } })
    } else if (url.origin === baseURL && request.method() === 'GET'
      && !['fetch', 'xhr'].includes(request.resourceType()) && !url.pathname.startsWith('/settings')) {
      await route.continue()
    } else {
      unexpectedRequests.push(`${request.method()} ${request.url()}`)
      await route.abort('blockedbyclient')
    }
  })
  await context.routeWebSocket('**/*', (socket) => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') {
      socket.connectToServer()
    } else {
      unexpectedRequests.push(`WebSocket ${socket.url()}`)
      socket.close()
    }
  })

  await answerPersonalReads(context)
  await answerEmptyHome(context)

  await page.goto('/')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Profile', exact: true }).click()

  // The Profile category also holds the personal domain regions; display-name feedback is
  // scoped to its own region so their status/alert messages are never mistaken for it.
  const userInformation = page.getByRole('region', { name: 'User information', exact: true })
  const nameInput = page.getByLabel('Display name', { exact: true })
  await expect(nameInput).toBeVisible()
  await expect(nameInput).toHaveValue('')

  // Save a trimmed name.
  await nameInput.fill('  Ada Lovelace  ')
  await page.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(userInformation.getByRole('status')).toContainText('Changes saved.')
  await expect(nameInput).toHaveValue('Ada Lovelace')
  expect(patches).toEqual([{ display_name: 'Ada Lovelace', expected: { display_name: null } }])

  // Clear the name to null.
  await nameInput.fill('   ')
  await page.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(nameInput).toHaveValue('')
  expect(patches[1]).toEqual({ display_name: null, expected: { display_name: 'Ada Lovelace' } })

  // Cancel discards a draft.
  await nameInput.fill('Draft name')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(nameInput).toHaveValue('')
  expect(patches).toHaveLength(2)

  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('an uncertain display name save retains the draft and confirms the saved result without another write', async ({ page, context, baseURL }) => {
  const secretMarker = 'FAKE_DISPLAY_NAME_FAILURE_NOT_A_CREDENTIAL'
  const unexpectedRequests = []
  const savedUser = { display_name: null, surname: 'Vorher' }
  const patches = []

  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === 'GET' && request.url() === 'http://127.0.0.1:8000/settings') {
      await route.fulfill({ json: { user: savedUser, ai: { providers: [], tasks: [] } } })
    } else if (request.method() === 'PATCH' && request.url() === 'http://127.0.0.1:8000/settings/user') {
      const body = request.postDataJSON()
      patches.push(body)
      savedUser.display_name = body.display_name
      await route.fulfill({ status: 500, json: { detail: { message: secretMarker } } })
    } else if (url.origin === baseURL && request.method() === 'GET'
      && !['fetch', 'xhr'].includes(request.resourceType()) && !url.pathname.startsWith('/settings')) {
      await route.continue()
    } else {
      unexpectedRequests.push(`${request.method()} ${request.url()}`)
      await route.abort('blockedbyclient')
    }
  })
  await context.routeWebSocket('**/*', (socket) => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') {
      socket.connectToServer()
    } else {
      unexpectedRequests.push(`WebSocket ${socket.url()}`)
      socket.close()
    }
  })

  await answerPersonalReads(context)
  await answerEmptyHome(context)

  await page.goto('/')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Profile', exact: true }).click()

  const userInformation = page.getByRole('region', { name: 'User information', exact: true })
  const nameInput = page.getByLabel('Display name', { exact: true })
  const save = userInformation.getByRole('button', { name: 'Save changes', exact: true })
  await nameInput.fill('  Ada Lovelace  ')
  await save.press('Enter')

  await expect(userInformation.getByRole('alert')).toContainText('Could not confirm your saved profile.')
  const read = userInformation.getByRole('button', { name: 'Read saved profile', exact: true })
  await expect(read).toBeFocused()
  await expect(save).toBeDisabled()
  await expect(nameInput).toHaveValue('  Ada Lovelace  ')
  expect(await page.locator('body').innerText()).not.toContain(secretMarker)
  savedUser.surname = '王小明'
  await read.press('Enter')
  await expect(userInformation.getByRole('status')).toHaveText('Saved profile matches your changes.')
  await expect(nameInput).toHaveValue('Ada Lovelace')
  await expect(userInformation.getByLabel('Surname', { exact: true })).toHaveValue('王小明')
  await expect(save).toBeDisabled()
  expect(patches).toEqual([{ display_name: 'Ada Lovelace', expected: { display_name: null } }])

  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('the saved display name reaches Home and re-entering Settings restores it', async ({ page, context, baseURL }) => {
  let savedUser = { display_name: 'Ada Lovelace' }
  const unexpectedRequests = []

  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === 'GET' && request.url() === 'http://127.0.0.1:8000/settings') {
      await route.fulfill({ json: { user: savedUser, ai: { providers: [], tasks: [] } } })
    } else if (url.origin === baseURL && request.method() === 'GET'
      && !['fetch', 'xhr'].includes(request.resourceType()) && !url.pathname.startsWith('/settings')) {
      await route.continue()
    } else {
      unexpectedRequests.push(`${request.method()} ${request.url()}`)
      await route.abort('blockedbyclient')
    }
  })
  await context.routeWebSocket('**/*', (socket) => {
    const url = new URL(socket.url())
    if (url.origin === baseURL.replace('http:', 'ws:') && url.pathname === '/') {
      socket.connectToServer()
    } else {
      unexpectedRequests.push(`WebSocket ${socket.url()}`)
      socket.close()
    }
  })

  await answerPersonalReads(context)
  await answerEmptyHome(context)

  await page.goto('/')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Ada Lovelace')
  await expect(page.getByRole('button', { name: 'Try a sample posting' })).toBeEnabled()

  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Profile', exact: true }).click()
  await expect(page.getByLabel('Display name', { exact: true })).toHaveValue('Ada Lovelace')

  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('French personal information validates, cancels and saves the original name', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const user = { display_name: 'Émilie 王', surname: '王', avatar_character: 'É' }
  const settings = { user, ai: { providers: [], tasks: [] } }
  const patches = []
  const unexpectedRequests = []
  await installMocks({ context, baseURL, settings, unexpectedRequests, handlers: {
    'PATCH http://127.0.0.1:8000/settings/user': async (route, request) => {
      const body = request.postDataJSON()
      patches.push(body)
      user.display_name = body.display_name
      await route.fulfill({ json: settings })
    },
  } })

  await page.goto('/')
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('fr')
  await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Paramètres', exact: true }).press('Enter')
  const profile = page.getByRole('region', { name: 'Informations personnelles', exact: true })
  const name = profile.getByLabel('Nom affiché', { exact: true })
  const avatar = profile.getByLabel('Caractère de l’avatar', { exact: true })
  const save = profile.getByRole('button', { name: 'Enregistrer les modifications', exact: true })
  const status = profile.getByRole('status')
  const newName = 'Joëlle 王 — ليلى'
  await expect(name).toHaveValue(user.display_name)
  await avatar.fill('王明')
  await save.press('Enter')
  await expect(profile.getByRole('alert')).toHaveText('Saisissez un seul caractère visible pour l’avatar ou laissez le champ vide.')
  expect(patches).toEqual([])
  await profile.getByRole('button', { name: 'Annuler', exact: true }).press('Enter')
  await expect(avatar).toHaveValue('É')
  await expect(status).toHaveText('Aucune modification non enregistrée.')
  await expect(status).toBeFocused()
  expect(patches).toEqual([])

  await name.fill(newName)
  await save.press('Enter')
  await expect(status).toHaveText('Modifications enregistrées.')
  await expect(name).toHaveValue(newName)
  expect(patches).toEqual([{ display_name: newName, expected: { display_name: 'Émilie 王' } }])
  expect(unexpectedRequests).toEqual([])
})

test('a failed initial profile load offers retry, then a real save reaches Home and survives re-entry', async ({ page, context, baseURL }) => {
  const secretMarker = 'FAKE_PROFILE_LOAD_FAILURE_NOT_A_CREDENTIAL'
  const savedUser = { display_name: null }
  const patches = []
  const unexpectedRequests = []
  let failingLoads = 1
  const profileRead = Promise.withResolvers()
  const failRead = Promise.withResolvers()

  await installMocks({
    context, baseURL, unexpectedRequests,
    settings: async (route) => {
      if (failingLoads > 0) {
        failingLoads -= 1
        profileRead.resolve()
        await failRead.promise
        await route.fulfill({ status: 500, json: { detail: secretMarker } })
      } else {
        await route.fulfill({ json: { user: savedUser, ai: { providers: [], tasks: [] } } })
      }
    },
    handlers: {
      'PATCH http://127.0.0.1:8000/settings/user': async (route, request) => {
        const body = request.postDataJSON()
        patches.push(body)
        savedUser.display_name = body.display_name
        await route.fulfill({ json: { user: savedUser, ai: { providers: [], tasks: [] } } })
      },
    },
  })

  const mainNavigation = page.getByRole('navigation', { name: 'Main navigation' })
  const settingsSections = page.getByRole('navigation', { name: 'Settings sections' })
  await page.goto('/')
  const userInformation = page.getByRole('region', { name: 'User information', exact: true })
  try {
    await profileRead.promise
    await mainNavigation.getByRole('button', { name: 'Settings', exact: true }).click()
    await settingsSections.getByRole('button', { name: 'Profile', exact: true }).click()
    await expect(userInformation.getByRole('status')).toHaveText('Loading your settings…')
  } finally {
    failRead.resolve()
  }

  // A failed shared read never shows an editable, empty-looking form.
  await expect(userInformation.getByRole('alert')).toContainText('Could not load your profile.')
  await expect(page.getByLabel('Display name', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toHaveCount(0)
  expect(await page.locator('body').innerText()).not.toContain(secretMarker)
  expect(patches).toHaveLength(0)

  await userInformation.getByRole('button', { name: 'Try again', exact: true }).click()
  const nameInput = page.getByLabel('Display name', { exact: true })
  await expect(nameInput).toBeVisible()
  await expect(nameInput).toHaveValue('')
  await expect(userInformation.getByRole('alert')).toHaveCount(0)

  await nameInput.fill('  Grace Hopper  ')
  await page.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(userInformation.getByRole('status')).toContainText('Changes saved.')
  await expect(nameInput).toHaveValue('Grace Hopper')
  expect(patches).toEqual([{ display_name: 'Grace Hopper', expected: { display_name: null } }])

  // The saved name is read back from the (mutable) server fixture on both pages.
  await mainNavigation.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Grace Hopper')
  await mainNavigation.getByRole('button', { name: 'Settings', exact: true }).click()
  await settingsSections.getByRole('button', { name: 'Profile', exact: true }).click()
  await expect(page.getByLabel('Display name', { exact: true })).toHaveValue('Grace Hopper')

  expect(patches).toHaveLength(1)
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('edits in two Settings tabs preserve independently saved names', async ({ page, context, baseURL }) => {
  const user = { display_name: 'Vorname Alt', surname: 'Nachname Alt' }
  const settings = { user, ai: { providers: [], tasks: [] } }
  const patches = []
  const unexpectedRequests = []
  async function patchUser(route, request) {
    const body = request.postDataJSON()
    patches.push(body)
    const { expected: _expected, ...changes } = body
    Object.assign(user, changes)
    await route.fulfill({ json: settings })
  }

  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      'PATCH http://127.0.0.1:8000/settings/user': patchUser,
      'PATCH http://127.0.0.1:8000/settings/user?include_identity=true': patchUser,
    },
  })
  const secondTab = await context.newPage()

  async function openProfile(tab) {
    await tab.goto('/')
    await tab.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).press('Enter')
    const profile = tab.getByRole('region', { name: 'User information' })
    await expect(profile.getByLabel('Display name', { exact: true })).toHaveValue('Vorname Alt')
    return profile
  }

  async function saveChanges(profile) {
    await profile.getByRole('button', { name: 'Save changes', exact: true }).press('Enter')
    await expect(profile.getByRole('status')).toHaveText('Changes saved.')
  }

  const [firstProfile, secondProfile] = await Promise.all([openProfile(page), openProfile(secondTab)])
  await firstProfile.getByLabel('Display name', { exact: true }).fill('  Neuer Vorname  ')
  await saveChanges(firstProfile)
  const secondName = secondProfile.getByLabel('Display name', { exact: true })
  const secondSurname = secondProfile.getByLabel('Surname', { exact: true })
  await expect(secondName).toHaveValue('Vorname Alt')
  await secondSurname.fill('  Neuer Nachname  ')
  await saveChanges(secondProfile)
  await expect(secondName).toHaveValue('Neuer Vorname')
  await expect(secondSurname).toHaveValue('Neuer Nachname')

  await secondSurname.fill('')
  await saveChanges(secondProfile)
  await expect(secondName).toHaveValue('Neuer Vorname')
  await expect(secondSurname).toHaveValue('')
  expect(patches).toEqual([
    { display_name: 'Neuer Vorname', expected: { display_name: 'Vorname Alt' } },
    { surname: 'Neuer Nachname', expected: { surname: 'Nachname Alt' } },
    { surname: null, expected: { surname: 'Neuer Nachname' } },
  ])
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('a profile conflict keeps the draft until the saved values are read explicitly', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const user = { display_name: 'Alter Vorname', surname: 'Alter Nachname' }
  const settings = { user, ai: { providers: [], tasks: [] } }
  const patches = []
  const unexpectedRequests = []
  await installMocks({ context, baseURL, settings, unexpectedRequests, handlers: {
    'PATCH http://127.0.0.1:8000/settings/user': async (route, request) => {
      const body = request.postDataJSON()
      patches.push(body)
      if (body.expected?.display_name !== user.display_name) {
        return route.fulfill({ status: 409, json: { detail: { code: 'settings.user_revision_conflict' } } })
      }
      user.display_name = body.display_name
      return route.fulfill({ json: settings })
    },
  } })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).press('Enter')
  const profile = page.getByRole('region', { name: 'User information' })
  const name = profile.getByLabel('Display name', { exact: true })
  const surname = profile.getByLabel('Surname', { exact: true })
  const save = profile.getByRole('button', { name: 'Save changes', exact: true })
  await expect(name).toHaveValue('Alter Vorname')
  await name.fill('Entwurf für die Hochschulbewerbung')
  Object.assign(user, { display_name: 'In anderem Tab gespeichert', surname: '王小明' })
  await save.press('Enter')
  const conflict = profile.getByRole('alert')
  await expect(conflict).toHaveText('The saved profile changed.')
  expect(await conflict.evaluate(element => {
    const alert = element.getBoundingClientRect()
    const group = element.closest('.profile-settings__group').getBoundingClientRect()
    return alert.left >= group.left && alert.right <= group.right
  })).toBe(true)
  await expect(save).toBeDisabled()
  await expect(name).toHaveValue('Entwurf für die Hochschulbewerbung')
  await expect(surname).toHaveValue('Alter Nachname')
  const read = profile.getByRole('button', { name: 'Read saved profile', exact: true })
  await expect(read).toBeFocused()
  await read.press('Enter')
  await expect(profile.getByRole('status')).toContainText('Review your draft')
  await expect(profile.getByRole('status')).toBeFocused()
  await expect(profile.getByText('Saved display name: In anderem Tab gespeichert', { exact: true })).toBeVisible()
  await expect(name).toHaveValue('Entwurf für die Hochschulbewerbung')
  await expect(surname).toHaveValue('王小明')
  expect(patches).toHaveLength(1)
  await save.press('Enter')
  await expect(profile.getByRole('status')).toHaveText('Changes saved.')
  expect(patches).toEqual([
    { display_name: 'Entwurf für die Hochschulbewerbung', expected: { display_name: 'Alter Vorname' } },
    { display_name: 'Entwurf für die Hochschulbewerbung', expected: { display_name: 'In anderem Tab gespeichert' } },
  ])
  expect(user.surname).toBe('王小明')
  expect(unexpectedRequests).toEqual([])
})

for (const width of [1440, 900]) {
  test(`a profile clear stays unconfirmed until an explicit read returns the field at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const user = { display_name: 'Demo Student', surname: 'Neumann' }
    const settings = { user, ai: { providers: [], tasks: [] } }
    const patches = []
    const unexpectedRequests = []
    let confirmationReads = 0
    await installMocks({ context, baseURL, settings, unexpectedRequests, handlers: {
      'PATCH http://127.0.0.1:8000/settings/user?include_identity=true': async (route, request) => {
        patches.push(request.postDataJSON())
        delete user.surname
        await route.fulfill({ json: settings })
      },
      'GET http://127.0.0.1:8000/settings?include_identity=true': async route => {
        confirmationReads += 1
        const reply = confirmationReads === 1 ? settings : { ...settings, user: { ...user, surname: null } }
        await route.fulfill({ json: reply })
      },
    } })
    await page.goto('/')
    await page.getByRole('navigation', { name: 'Main navigation' })
      .getByRole('button', { name: 'Settings', exact: true }).press('Enter')
    const profile = page.getByRole('region', { name: 'User information' })
    const surname = profile.getByLabel('Surname', { exact: true })
    const save = profile.getByRole('button', { name: 'Save changes', exact: true })
    const read = profile.getByRole('button', { name: 'Read saved profile', exact: true })
    await expect(surname).toHaveValue('Neumann')
    await surname.fill('')
    await save.press('Enter')
    await expect(profile.getByRole('alert')).toContainText('Could not confirm your saved profile')
    await expect(read).toBeFocused()
    await expect(save).toBeDisabled()
    expect(confirmationReads).toBe(0)

    await read.press('Enter')
    await expect(profile.getByRole('alert')).toContainText('Some saved details are missing.')
    await expect(surname).toHaveValue('')
    await expect(read).toBeFocused()
    await expect(save).toBeDisabled()
    expect(patches).toEqual([{ surname: null, expected: { surname: 'Neumann' } }])

    await read.press('Enter')
    await expect(profile.getByRole('status')).toHaveText('Saved profile matches your changes.')
    await expect(profile.getByRole('status')).toBeFocused()
    await expect(save).toBeDisabled()
    expect(confirmationReads).toBe(2)
    expect(patches).toHaveLength(1)
    expect(unexpectedRequests).toEqual([])
  })
}

for (const { width, surname, first } of [
  { width: 1440, surname: '王小明', first: '王' },
  { width: 900, surname: 'E\u0301berhardt', first: 'E\u0301' },
]) {
  test(`top bar shows confirmed profile identity at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const unexpectedRequests = []
    const user = { display_name: 'Demo Student', surname }
    const settings = { user, ai: { providers: [], tasks: [] } }
    const patches = []
    let reads = 0
    let failRead = false
    let failSave = false
    const completeSettings = () => ({
      ...settings, user: { surname: null, avatar_character: null, ...user },
    })

    await installMocks({
      context, baseURL, unexpectedRequests,
      settings: async route => {
        reads += 1
        return failRead ? route.fulfill({ status: 503, json: { detail: 'Synthetic read failed' } }) : route.fulfill({ json: settings })
      },
      handlers: {
        'GET http://127.0.0.1:8000/settings?include_identity=true': async route => {
          reads += 1
          return route.fulfill({ json: completeSettings() })
        },
        'PATCH http://127.0.0.1:8000/settings/user?include_identity=true': async (route, request) => {
          const body = request.postDataJSON()
          patches.push(body)
          if (failSave) return route.fulfill({ status: 503, json: { detail: 'Synthetic save failed' } })
          const { expected: _expected, ...changes } = body
          for (const [key, value] of Object.entries(changes)) {
            if (value === null && key !== 'display_name') delete user[key]
            else user[key] = value
          }
          return route.fulfill({ json: completeSettings() })
        },
      },
    })

    await page.goto('/')
    const avatar = page.getByRole('img', { name: 'Profile avatar', exact: true })
    const glyph = avatar.locator('bdi')
    await expect(glyph).toHaveText(first)
    await expect(page.getByText('UI preview', { exact: true })).toHaveCount(0)
    expect(reads).toBe(1)

    const navigation = page.getByRole('navigation', { name: 'Main navigation' })
    const openSettings = navigation.getByRole('button', { name: 'Settings', exact: true })
    const section = page.getByRole('region', { name: 'User information', exact: true })
    await openSettings.press('Enter')
    const surnameField = section.getByLabel('Surname', { exact: true })
    const avatarField = section.getByLabel('Avatar character', { exact: true })
    const save = section.getByRole('button', { name: 'Save changes', exact: true })
    await expect(surnameField).toHaveValue(surname)

    await avatarField.fill('王明')
    await save.press('Enter')
    await expect(section.getByRole('alert')).toHaveText('Enter one visible avatar character or leave the field blank.')
    await expect(glyph).toHaveText(first)
    expect(patches).toEqual([])

    await avatarField.fill('👩‍💻')
    await save.press('Enter')
    await expect(section.getByRole('status')).toHaveText('Changes saved.')
    await expect(glyph).toHaveText('👩‍💻')
    expect(patches).toEqual([{ avatar_character: '👩‍💻', expected: { avatar_character: null } }])
    await page.screenshot({ path: testInfo.outputPath('profile-avatar.png'), animations: 'disabled' })

    failSave = true
    await avatarField.fill('中')
    await save.press('Enter')
    await expect(section.getByRole('alert')).toContainText('Could not confirm your saved profile.')
    await expect(avatarField).toHaveValue('中')
    await expect(glyph).toHaveText('👩‍💻')
    await expect(save).toBeDisabled()
    await section.getByRole('button', { name: 'Read saved profile', exact: true }).press('Enter')
    await expect(section.getByRole('status')).toHaveText('Saved profile read. Your draft is ready to retry.')
    await section.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
    await expect(avatarField).toHaveValue('👩‍💻')

    failSave = false
    await avatarField.fill('')
    await save.press('Enter')
    await expect(glyph).toHaveText(first)
    expect(patches.at(-1)).toEqual({ avatar_character: null, expected: { avatar_character: '👩‍💻' } })

    failRead = true
    await navigation.getByRole('button', { name: 'Import posting', exact: true }).press('Enter')
    await openSettings.press('Enter')
    await expect(section.getByRole('alert')).toContainText('Could not load your profile.')
    await expect(glyph).toHaveText(first)
    failRead = false
    await section.getByRole('button', { name: 'Try again', exact: true }).press('Enter')

    await surnameField.fill('')
    await save.press('Enter')
    await expect(avatar.locator('svg')).toBeVisible()
    await expect(glyph).toHaveCount(0)
    expect(patches.at(-1)).toEqual({ surname: null, expected: { surname } })
    expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
  })
}

for (const { width, surname, glyph, versioned } of [
  { width: 1440, surname: '王明', glyph: '王', versioned: true },
  { width: 900, surname: 'E\u0301berhardt', glyph: 'E\u0301', versioned: false },
]) {
  test(`R045 Home keeps a newer avatar after a delayed successful Settings receipt at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const received = Promise.withResolvers()
    const release = Promise.withResolvers()
    const delivered = Promise.withResolvers()
    const unexpectedRequests = []
    let saved = 'Neumann'
    let revision = 4
    const settings = name => ({
      user: { display_name: 'Synthetic Student', surname: name, avatar_character: null },
      ai: { providers: [], tasks: [] },
    })
    const reply = (route, name, version) => route.fulfill({
      json: settings(name),
      ...(versioned ? { headers: {
        'X-Tracer-Profile-Revision': String(version),
        'Access-Control-Expose-Headers': 'X-Tracer-Profile-Revision',
      } } : {}),
    })
    await installMocks({
      context, baseURL, unexpectedRequests,
      settings: route => reply(route, saved, revision),
      handlers: {
        'PATCH http://127.0.0.1:8000/settings/user?include_identity=true': async (route, request) => {
          expect(request.postDataJSON()).toEqual({ surname: 'Bauer', expected: { surname: 'Neumann' } })
          saved = 'Bauer'
          revision = 5
          received.resolve()
          await release.promise
          await reply(route, 'Bauer', 5)
          delivered.resolve()
        },
      },
    })

    await page.goto('/')
    const nav = page.getByRole('navigation', { name: 'Main navigation' })
    const avatar = page.getByRole('img', { name: 'Profile avatar', exact: true }).locator('bdi')
    await expect(avatar).toHaveText('N')
    await nav.getByRole('button', { name: 'Settings', exact: true }).press('Enter')
    const profile = page.getByRole('region', { name: 'User information', exact: true })
    await profile.getByLabel('Surname', { exact: true }).fill('Bauer')
    await profile.getByRole('button', { name: 'Save changes', exact: true }).press('Enter')
    await received.promise
    try {
      saved = surname
      revision = 6
      await nav.getByRole('button', { name: 'Home', exact: true }).press('Enter')
      await expect(avatar).toHaveText(glyph)
    } finally {
      release.resolve()
    }

    await delivered.promise
    await settle(page)
    await expect(avatar).toHaveText(glyph)
    expect(unexpectedRequests).toEqual([])
  })
}

test('posting parsing validates, blocks controls while saving, retains a failed draft, and restores on re-entry', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [
        { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null },
        { provider_key: DEEPSEEK_KEY, provider: 'deepseek', display_name: 'DeepSeek alt', monthly_budget_usd: null },
      ],
      tasks: [{ task: 'posting_parse', provider_key: OPENAI_KEY, model: 'saved_model' }],
    },
  }
  const secretMarker = 'FAKE_PARSE_FAILURE_NOT_A_CREDENTIAL'
  const puts = []
  const unexpectedRequests = []
  const responseGate = Promise.withResolvers()
  let settingsGets = 0

  const personalReads = await installMocks({
    context, baseURL, unexpectedRequests,
    settings: async route => {
      settingsGets += 1
      await route.fulfill({ json: settings })
    },
    handlers: {
      'PUT http://127.0.0.1:8000/settings/ai/tasks/posting_parse': async (route, request) => {
        const body = request.postDataJSON()
        puts.push(body)
        if (puts.length === 1) {
          await responseGate.promise
          settings.ai.tasks[0].model = 'new_saved_model'
          await route.fulfill({ status: 500, json: { detail: { code: 'settings.ai_operation_failed', message: secretMarker } } })
        } else {
          settings.ai.tasks = [{ task: 'posting_parse', provider_key: body.provider_key, model: body.model }]
          await route.fulfill({ json: settings.ai.tasks[0] })
        }
      },
    },
  })

  try {
    await openApiSettings(page)
    const providerSelect = page.getByRole('combobox', { name: 'Parsing provider', exact: true })
    const modelInput = page.getByLabel('Parsing model', { exact: true })
    const saveButton = page.getByRole('button', { name: 'Save parsing settings', exact: true })
    const cancelButton = page.getByRole('button', { name: 'Cancel parsing changes', exact: true })
    const defaultsButton = page.getByRole('button', { name: 'Use default settings', exact: true })
    const refreshButton = page.getByRole('button', { name: 'Refresh providers', exact: true })
    const parseForm = page.locator('form.posting-parse-settings__form')
    const parsing = parsingArea(page)

    // The saved selection is summarized first; the draft opens only on request.
    await expect(parsing.baseline).toHaveText('OpenAI main')
    await expect(parsing.model).toHaveText('saved_model')
    await expect(parseForm).toHaveCount(0)
    await parsing.edit.click()
    await expect(providerSelect).toHaveValue(OPENAI_KEY)
    await expect(modelInput).toHaveValue('saved_model')
    await expect(saveButton).toBeDisabled()
    await expect(defaultsButton).toBeEnabled()

    // Validation: no provider, then a blank model; neither sends a request.
    await providerSelect.selectOption('')
    await saveButton.click()
    await expect(page.getByRole('alert')).toHaveText('Choose an OpenAI provider for posting parsing.')
    await providerSelect.selectOption(OPENAI_KEY)
    await modelInput.fill('   ')
    await saveButton.click()
    await expect(page.getByRole('alert')).toHaveText('Enter a model for posting parsing.')
    await settle(page)
    expect(puts).toHaveLength(0)

    // A valid submit hangs on the response gate.
    await modelInput.fill('  gated_model  ')
    await saveButton.click()
    await expect.poll(() => puts.length, { message: 'The mock intercepted the PUT before any response' }).toBe(1)
    expect(puts[0]).toEqual({ provider_key: OPENAI_KEY, model: 'gated_model' })

    await expect(parseForm).toHaveAttribute('aria-busy', 'true')
    await expect(page.getByText('Saving parsing settings…')).toBeVisible()
    await expect(providerSelect).toBeDisabled()
    await expect(modelInput).toBeDisabled()
    await expect(saveButton).toBeDisabled()
    await expect(cancelButton).toBeDisabled()
    await expect(defaultsButton).toBeDisabled()
    await expect(refreshButton).toBeDisabled()
    // The in-flight draft is not yet the effective configuration.
    await expect(parsing.model).toHaveText('saved_model')

    // Repeated submit events reach the real form handler but send nothing more.
    const dispatched = await parseForm.evaluate((form) => [0, 1].map(
      () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    ))
    expect(dispatched, 'Both submit events must have been handled by the form handler').toEqual([false, false])
    await settle(page)
    expect(puts).toHaveLength(1)

    // Failure: safe fixed message, draft retained, controls restored.
    const initialGets = settingsGets
    responseGate.resolve()
    await expect(page.getByRole('alert')).toHaveText('Could not confirm that your parsing settings were saved.')
    const read = parsing.region.getByRole('button', { name: 'Read saved settings', exact: true })
    await expect(read).toBeFocused()
    expect(await page.locator('body').innerText()).not.toContain(secretMarker)
    await expect(parseForm).toHaveAttribute('aria-busy', 'false')
    await expect(modelInput).toHaveValue('  gated_model  ')
    await expect(providerSelect).toHaveValue(OPENAI_KEY)
    await expect(saveButton).toBeDisabled()
    await expect(defaultsButton).toBeDisabled()
    await expect(cancelButton).toBeEnabled()
    await expect(parsing.model).toHaveText('saved_model')
    await settle(page)
    expect(puts).toHaveLength(1)
    expect(settingsGets).toBe(initialGets)
    await page.keyboard.press('Enter')
    await expect(parsing.model).toHaveText('new_saved_model')
    await expect(parsing.region.getByText('Saved settings are shown above. Your draft is still here.', { exact: true })).toBeVisible()
    await expect(modelInput).toHaveValue('  gated_model  ')
    await expect(saveButton).toBeEnabled()
    expect(settingsGets).toBe(initialGets + 1)
    expect(puts).toHaveLength(1)

    // A deliberate second attempt succeeds and is the only follow-up write.
    await saveButton.click()
    await expect(page.getByText('Posting parsing settings saved. They apply to the next Analyze request.')).toBeVisible()
    await expect(parsing.baseline).toHaveText('OpenAI main')
    await expect(parsing.model).toHaveText('gated_model')
    await expect(parseForm).toHaveCount(0)
    expect(puts).toHaveLength(2)
    expect(puts[1]).toEqual({ provider_key: OPENAI_KEY, model: 'gated_model' })

    // Leave and re-enter: the saved selection is re-read from the server fixture and
    // shown as a summary; a reopened draft starts from it.
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Profile', exact: true }).click()
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'API', exact: true }).click()
    await expect(parsing.model).toHaveText('gated_model')
    await expect(parseForm).toHaveCount(0)
    await parsing.edit.click()
    await expect(providerSelect).toHaveValue(OPENAI_KEY)
    await expect(modelInput).toHaveValue('gated_model')
    expect(puts).toHaveLength(2)
    // Settings opened on Profile once (first read) and the explicit Profile re-entry read both
    // personal domains again; the API category itself never preloads them.
    await settle(page)
    expect(personalReads).toEqual({ profile: 2, goal: 2 })
    expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
  } finally {
    responseGate.resolve()
  }
})

test('a lost provider edit response can be checked without sending another edit', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [
        { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null },
        { provider_key: DEEPSEEK_KEY, provider: 'deepseek', display_name: 'DeepSeek alt', monthly_budget_usd: 4 },
      ],
      tasks: [],
    },
  }
  const patches = []
  const unexpectedRequests = []

  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      [`PATCH http://127.0.0.1:8000/settings/ai/providers/${OPENAI_KEY}`]: async (route, request) => {
        patches.push(request.postDataJSON())
        // The server persisted the change, but the client never receives the response.
        settings.ai.providers[0] = {
          provider_key: OPENAI_KEY, provider: 'openai', display_name: 'Server saved name', monthly_budget_usd: 3,
        }
        await route.abort('failed')
      },
    },
  })

  await openApiSettings(page)
  const providers = page.getByRole('list', { name: 'Saved providers' })
  await expect(providers.getByRole('listitem')).toHaveCount(2)
  const deepseekRow = providers.getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: 'DeepSeek alt', exact: true }) })
  const deepseekText = await deepseekRow.textContent()

  await openProviderAction(page, 'OpenAI main', 'Edit provider')
  const dialog = page.getByRole('dialog')
  const name = dialog.getByLabel('Display name', { exact: true })
  const submit = dialog.getByRole('button', { name: 'Save changes', exact: true })
  await name.fill('Local draft name')
  await submit.click()

  await expect(dialog.getByRole('alert')).toContainText('Could not confirm that your changes were saved.')
  const check = dialog.getByRole('button', { name: 'Check providers', exact: true })
  await expect(check).toBeFocused()
  await expect(submit).toBeDisabled()
  await expect(dialog.locator('form')).toHaveAttribute('aria-busy', 'false')
  await settle(page)
  expect(patches).toHaveLength(1)
  expect(patches[0]).toEqual({ display_name: 'Local draft name', monthly_budget_usd: null })

  await check.press('Enter')
  await expect(dialog.getByText('Saved provider', { exact: true })).toBeVisible()
  await expect(dialog).toContainText('Server saved name')
  await expect(name).toHaveValue('Local draft name')
  await expect(submit).toBeEnabled()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)
  await expect(providers.getByRole('heading', { name: 'Local draft name', exact: true })).toHaveCount(0)

  const reconciled = providers.getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: 'Server saved name', exact: true }) })
  await expect(reconciled).toHaveCount(1)
  await expect(reconciled).toContainText('$3.00')
  await expect(providers.getByRole('listitem')).toHaveCount(2)
  await expect(deepseekRow).toHaveText(deepseekText)
  expect(patches).toHaveLength(1)
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('French parsing settings read back a saved draft without sending another write', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 1000 })
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [{ provider_key: OPENAI_KEY, provider: 'openai', display_name: 'Mobilité · 王', monthly_budget_usd: null }],
      tasks: [],
    },
  }
  const model = 'démo-分析-v2'
  const puts = []
  const unexpectedRequests = []
  let settingsGets = 0

  await installMocks({
    context, baseURL, unexpectedRequests,
    settings: async route => {
      settingsGets += 1
      await route.fulfill({ json: settings })
    },
    handlers: {
      'PUT http://127.0.0.1:8000/settings/ai/tasks/posting_parse': async (route, request) => {
        const saved = request.postDataJSON()
        puts.push(saved)
        settings.ai.tasks = [{ task: 'posting_parse', ...saved }]
        await route.abort('failed')
      },
    },
  })

  await page.goto('/')
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('fr')
  await page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('button', { name: 'Paramètres', exact: true }).press('Enter')
  await page.getByRole('navigation', { name: 'Rubriques des paramètres' }).getByRole('button', { name: 'API', exact: true }).press('Enter')
  const parsing = page.getByRole('region', { name: 'Analyse des offres', exact: true })
  const edit = parsing.getByRole('button', { name: 'Modifier les paramètres d’analyse', exact: true })
  await expect(edit).toBeEnabled()
  await edit.press('Enter')
  const form = parsing.getByRole('form')
  await expect(form.getByRole('heading')).toHaveText('Modifier le brouillon')
  const modelInput = form.getByRole('textbox', { name: 'Modèle pour l’analyse', exact: true })
  const submit = form.getByRole('button', { name: 'Enregistrer les paramètres d’analyse', exact: true })
  await form.getByRole('combobox', { name: 'Fournisseur pour l’analyse', exact: true }).selectOption({ label: 'Mobilité · 王' })
  await modelInput.fill(`  ${model}  `)
  const initialGets = settingsGets
  await submit.click()

  await expect(parsing.getByRole('alert')).toHaveText('Impossible de confirmer l’enregistrement des paramètres d’analyse.')
  const read = parsing.getByRole('button', { name: 'Lire les paramètres enregistrés', exact: true })
  await expect(read).toBeFocused()
  await expect(submit).toBeDisabled()
  await expect(modelInput).toHaveValue(`  ${model}  `)
  await expect(parsing.getByText(model, { exact: true })).toHaveCount(0)
  await settle(page)
  expect(settingsGets).toBe(initialGets)
  expect(puts).toHaveLength(1)

  await page.keyboard.press('Enter')
  await expect(form).toHaveCount(0)
  await expect(edit).toBeFocused()
  await expect(parsing.getByText(model, { exact: true })).toBeVisible()
  await expect(parsing.getByText('Mobilité · 王', { exact: true })).toBeVisible()
  await expect(parsing.getByRole('status')).toHaveText('Paramètres d’analyse enregistrés. Ils seront utilisés pour la prochaine analyse.')
  expect(settingsGets).toBe(initialGets + 1)
  expect(puts).toEqual([{ provider_key: OPENAI_KEY, model }])
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
})

test('provider actions menu is keyboard operable and returns focus to a row trigger that still exists', async ({ page, context, baseURL }) => {
  const settings = {
    user: { display_name: null },
    ai: {
      providers: [
        { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main', monthly_budget_usd: null },
        { provider_key: DEEPSEEK_KEY, provider: 'deepseek', display_name: 'DeepSeek alt', monthly_budget_usd: null },
      ],
      tasks: [],
    },
  }
  const deletes = []
  const unexpectedRequests = []

  // Only the final delete may write; any edit/key request would be unexpected and aborted.
  await installMocks({
    context, baseURL, settings, unexpectedRequests,
    handlers: {
      [`DELETE http://127.0.0.1:8000/settings/ai/providers/${DEEPSEEK_KEY}`]: async (route, request) => {
        deletes.push(request.url())
        await route.fulfill({ status: 204 })
      },
    },
  })

  await openApiSettings(page)
  await expect(page.getByRole('list', { name: 'Saved providers' }).getByRole('listitem')).toHaveCount(2)
  const row = providerRow(page, 'OpenAI main')
  const trigger = row.getByRole('button', { name: 'Provider actions for OpenAI main', exact: true })
  const menuItems = row.getByRole('menuitem')
  const editItem = row.getByRole('menuitem', { name: 'Edit provider', exact: true })
  const keyItem = row.getByRole('menuitem', { name: 'Replace API key', exact: true })
  const deleteItem = row.getByRole('menuitem', { name: 'Delete provider', exact: true })
  const noDialog = page.getByRole('dialog', { includeHidden: true })

  // The trigger is permanently discoverable and announces a collapsed menu.
  await expect(trigger).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(row.getByRole('menu')).toHaveCount(0)

  // Native Enter on the focused trigger opens the menu and moves focus into it.
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(row.getByRole('menu')).toBeVisible()
  // Delete is last and visually distinct from the ordinary maintenance items.
  await expect(menuItems).toHaveText(['Edit provider', 'Replace API key', 'Delete provider'])
  const colors = await menuItems.evaluateAll((items) => items.map((item) => getComputedStyle(item).color))
  expect(colors[2], 'Delete must have its own danger emphasis').not.toBe(colors[0])
  expect(colors[1]).toBe(colors[0])
  await expect(editItem).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(keyItem).toBeFocused()
  await page.keyboard.press('End')
  await expect(deleteItem).toBeFocused()
  await page.keyboard.press('Home')
  await expect(editItem).toBeFocused()

  // Escape closes only the menu and returns focus to the trigger; nothing opened or sent.
  await page.keyboard.press('Escape')
  await expect(row.getByRole('menu')).toHaveCount(0)
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(trigger).toBeFocused()
  await expect(noDialog).toHaveCount(0)

  // ArrowDown also opens it; Enter on the focused item opens that maintenance dialog.
  await page.keyboard.press('ArrowDown')
  await expect(editItem).toBeFocused()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Edit provider', exact: true })).toBeVisible()
  await expect(row.getByRole('menu')).toHaveCount(0)
  await expectNoProviderUuid(page)
  // The menu item that opened the dialog is unmounted; Escape restores the row trigger.
  await page.keyboard.press('Escape')
  await expect(noDialog).toHaveCount(0)
  await expect(trigger).toBeFocused()

  // Same keyboard path for the key dialog, closed with its Cancel button.
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(keyItem).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('heading', { name: 'Replace API key', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(noDialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await settle(page)
  expect(deletes).toHaveLength(0)

  // Deleting a row removes its trigger, so focus moves to a page action that remains.
  const otherTrigger = providerRow(page, 'DeepSeek alt').getByRole('button', { name: 'Provider actions for DeepSeek alt', exact: true })
  await otherTrigger.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('End')
  await expect(providerRow(page, 'DeepSeek alt').getByRole('menuitem', { name: 'Delete provider', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('heading', { name: 'Delete provider', exact: true })).toBeVisible()
  await dialog.getByRole('checkbox', { name: /I confirm deletion/ }).check()
  await dialog.getByRole('button', { name: 'Delete provider', exact: true }).click()
  await expect(noDialog).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Saved providers' }).getByRole('listitem')).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Refresh providers', exact: true })).toBeFocused()
  expect(deletes).toEqual([`http://127.0.0.1:8000/settings/ai/providers/${DEEPSEEK_KEY}`])
  expect(unexpectedRequests, 'No edit or key request may be sent; all requests must be mocked').toEqual([])
})

// Synthetic, public DEMO content only: closed mocks, no backend, keyring or supplier.
const DEMO_LONG_NAME = 'Forschungsdatenmanagement-Plattform der Hochschule für Angewandte Wissenschaften München, Abteilung Bewerbungsunterlagen (DEMO)'
const DEMO_LONG_MODEL = 'gpt-demo-structured-output-with-web-search-long-model-identifier-2026-10-14-preview'

async function expectReachable(locator, viewport, what) {
  const box = await locator.boundingBox()
  expect(box, `${what} must have a layout box`).not.toBeNull()
  expect(box.x, `${what} starts inside the viewport`).toBeGreaterThanOrEqual(0)
  expect(box.y, `${what} starts inside the viewport`).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width, `${what} is not clipped on the right`).toBeLessThanOrEqual(viewport.width)
  expect(box.y + box.height, `${what} is not clipped at the bottom`).toBeLessThanOrEqual(viewport.height)
  const reachable = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    return top !== null && element.contains(top)
  })
  expect(reachable, `${what} is covered by another element`).toBe(true)
  return { x: box.x, y: box.y, width: box.width, height: box.height }
}

// Viewport evidence for the approved Settings layout. The screenshots and the geometry
// record are run artifacts written to the test output directory, not committed baselines; they let a
// reviewer look at real pages, and do not by themselves establish visual approval.
async function captureSettingsLayoutEvidence({ page, context, baseURL }, testInfo, viewport) {
  testInfo.setTimeout(60_000)
  const label = `${viewport.width}x${viewport.height}`
  const unexpectedRequests = []
  let loadMode = 'ok'
  const fixture = {
    user: { display_name: 'Demo Student' },
    ai: {
      providers: [
        { provider_key: OPENAI_KEY, provider: 'openai', display_name: 'OpenAI main (DEMO)', monthly_budget_usd: 25 },
        { provider_key: DEEPSEEK_KEY, provider: 'deepseek', display_name: 'DeepSeek research (DEMO)', monthly_budget_usd: null },
        { provider_key: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', provider: 'openai', display_name: DEMO_LONG_NAME, monthly_budget_usd: 0 },
      ],
      tasks: [{ task: 'posting_parse', provider_key: OPENAI_KEY, model: DEMO_LONG_MODEL }],
    },
  }
  await installMocks({
    context, baseURL, unexpectedRequests, handlers: {},
    settings: async (route) => {
      if (loadMode === 'fail') await route.fulfill({ status: 500, json: { detail: 'DEMO load failure' } })
      else await route.fulfill({ json: fixture })
    },
  })
  const geometry = {
    source: 'Synthetic public DEMO fixtures under closed mocks; no real backend, keyring or supplier',
    viewport,
    states: {},
  }
  async function capture(state) {
    // Written under the test output directory (preserved after a passing run) so the
    // PNG stays readable on disk instead of living only inside an in-memory attachment.
    const file = testInfo.outputPath(`settings-${label}-${state}.png`)
    await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' })
    await testInfo.attach(`settings-${label}-${state}`, { path: file, contentType: 'image/png' })
  }

  await page.setViewportSize(viewport)
  const mainNavigation = page.getByRole('navigation', { name: 'Main navigation' })
  await page.goto('/')
  // Home is the unchanged visual reference at the same viewport.
  await mainNavigation.getByRole('button', { name: 'Home', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Demo Student')
  await capture('home-reference')

  await mainNavigation.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'API', exact: true }).click()
  const providers = page.getByRole('list', { name: 'Saved providers' })
  await expect(providers.getByRole('listitem')).toHaveCount(3)
  const parsing = parsingArea(page)
  await expect(parsing.model).toHaveText(DEMO_LONG_MODEL)

  // Normal long-content state: three providers, null vs zero budget, wrapped long names.
  const shortRow = providerRow(page, 'OpenAI main (DEMO)')
  const budgetlessRow = providerRow(page, 'DeepSeek research (DEMO)')
  const longRow = providerRow(page, DEMO_LONG_NAME)
  await expect(shortRow).toContainText('$25.00')
  await expect(budgetlessRow).toContainText('No monthly budget')
  await expect(longRow).toContainText('$0.00')
  await expect(providers).not.toContainText(/connected|verified|valid/i)
  await expectNoProviderUuid(page)
  const normal = await providers.getByRole('listitem').evaluateAll((rows) => rows.map((row) => {
    const heading = row.querySelector('h3')
    const trigger = row.querySelector('button[aria-haspopup="menu"]')
    const box = (element) => { const rect = element.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } }
    return {
      row: box(row), heading: box(heading), trigger: box(trigger),
      headingClientWidth: heading.clientWidth, headingScrollWidth: heading.scrollWidth,
      headingTextOverflow: getComputedStyle(heading).textOverflow,
    }
  }))
  const documentOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  geometry.states.normal = { documentOverflow, rows: normal }
  expect(documentOverflow, 'The page must not scroll horizontally').toBeLessThanOrEqual(1)
  for (const item of normal) {
    expect(item.heading.left).toBeGreaterThanOrEqual(item.row.left - 1)
    expect(item.heading.right, 'A name must stay inside its row').toBeLessThanOrEqual(item.row.right + 1)
    expect(item.trigger.right, 'The action trigger must stay inside its row').toBeLessThanOrEqual(item.row.right + 1)
    expect(item.trigger.right).toBeLessThanOrEqual(viewport.width)
    expect(item.headingScrollWidth, 'Names wrap instead of being cut off').toBeLessThanOrEqual(item.headingClientWidth + 1)
    expect(item.headingTextOverflow).not.toBe('ellipsis')
  }
  const heights = normal.map((item) => item.heading.bottom - item.heading.top)
  expect(heights[2], 'The long German name wraps onto more lines than a short name').toBeGreaterThan(heights[0])
  const modelOverflow = await parsing.model.evaluate((element) => ({ client: element.clientWidth, scroll: element.scrollWidth }))
  expect(modelOverflow.scroll, 'The long model text wraps').toBeLessThanOrEqual(modelOverflow.client + 1)
  await capture('normal')

  // Row menu on the long-named row is not clipped by its container or covered.
  const trigger = longRow.getByRole('button', { name: `Provider actions for ${DEMO_LONG_NAME}`, exact: true })
  await trigger.click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const items = longRow.getByRole('menuitem')
  await expect(items).toHaveCount(3)
  const menuBoxes = []
  for (const name of ['Edit provider', 'Replace API key', 'Delete provider']) {
    menuBoxes.push(await expectReachable(longRow.getByRole('menuitem', { name, exact: true }), viewport, `${name} menu item`))
  }
  geometry.states.menu = {
    items: menuBoxes,
    focusedAfterOpen: await page.evaluate(() => document.activeElement?.textContent ?? null),
  }
  expect(geometry.states.menu.focusedAfterOpen).toBe('Edit provider')
  await capture('menu-open')
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()

  // Parsing draft: the summary stays, the form opens below and stays inside the viewport.
  await parsing.edit.click()
  await expect(parsing.form).toBeVisible()
  // The page scrolls vertically; bring the draft into view before measuring it.
  await parsing.save.scrollIntoViewIfNeeded()
  geometry.states.parsingDraft = await expectReachable(parsing.save, viewport, 'Save parsing settings')
  const formBox = await parsing.form.boundingBox()
  expect(formBox.x + formBox.width).toBeLessThanOrEqual(viewport.width)
  await capture('parsing-draft')
  await parsing.cancel.click()
  await expect(parsing.form).toHaveCount(0)

  // Maintenance dialogs with the long name: edit and a task-reference-blocked delete.
  await trigger.click()
  await longRow.getByRole('menuitem', { name: 'Edit provider', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Edit provider', exact: true })).toBeVisible()
  await expect(dialog.getByLabel('Display name', { exact: true })).toHaveValue(DEMO_LONG_NAME)
  await expectNoProviderUuid(page)
  geometry.states.editDialog = await expectReachable(dialog, viewport, 'Edit dialog')
  await capture('edit-dialog')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)

  await openProviderAction(page, 'OpenAI main (DEMO)', 'Delete provider')
  await expect(dialog.getByRole('alert')).toHaveText('Posting parsing uses this provider.')
  await expect(dialog.getByRole('button', { name: 'Go to parsing settings', exact: true })).toBeVisible()
  geometry.states.deleteBlockedDialog = await expectReachable(dialog, viewport, 'Blocked delete dialog')
  await capture('delete-blocked-dialog')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('dialog', { includeHidden: true })).toHaveCount(0)

  // Load failure keeps the last loaded list visible beside a clear error.
  loadMode = 'fail'
  const refresh = page.getByRole('button', { name: 'Refresh providers', exact: true })
  await refresh.click()
  await expect(page.getByRole('alert')).toHaveText('Showing the last loaded list because it could not be refreshed.')
  await expect(refresh).toHaveText('Refresh providers')
  await expect(refresh).toBeFocused()
  await expect(providers.getByRole('listitem')).toHaveCount(3)
  await capture('load-error')

  // Empty list: a clear next step instead of blank space.
  loadMode = 'ok'
  fixture.ai.providers = []
  fixture.ai.tasks = []
  await page.keyboard.press('Enter')
  await expect(page.getByText('No providers added yet. Add a provider to save its configuration and API key.')).toBeVisible()
  await expect(page.getByText('No OpenAI provider is available. Add an OpenAI provider above to configure parsing.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add provider', exact: true })).toBeEnabled()
  await capture('empty')

  const geometryFile = testInfo.outputPath(`settings-${label}-geometry.json`)
  await writeFile(geometryFile, JSON.stringify(geometry, null, 2), 'utf8')
  await testInfo.attach(`settings-${label}-geometry.json`, { path: geometryFile, contentType: 'application/json' })
  expect(unexpectedRequests, 'All non-Vite requests must be explicitly mocked').toEqual([])
}

test('settings layout evidence at 1440x1000 shows long German content, menu, draft, dialogs, error and empty states', async ({ page, context, baseURL }, testInfo) => {
  await captureSettingsLayoutEvidence({ page, context, baseURL }, testInfo, { width: 1440, height: 1000 })
})

test('settings layout evidence at 900x1000 shows long German content, menu, draft, dialogs, error and empty states', async ({ page, context, baseURL }, testInfo) => {
  await captureSettingsLayoutEvidence({ page, context, baseURL }, testInfo, { width: 900, height: 1000 })
})

for (const width of [1440, 900]) {
  test(`R049 profile draft stays scoped across a service restart and workspace switch at ${width}×1000`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 1000 })
    const original = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const restarted = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const copied = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const firstFile = '1'.repeat(64)
    const copiedFile = '2'.repeat(64)
    const unexpectedRequests = []
    const writes = []
    let runtime = original
    let file = firstFile
    let revision = 6
    let user = { display_name: 'Synthetic original', surname: 'Neumann', avatar_character: null }
    let identityReads = 0
    let failIdentity = false
    const reply = (route) => route.fulfill({
      json: { user, ai: { providers: [], tasks: [] } },
      headers: {
        'X-Tracer-Profile-Revision': String(revision),
        'X-Tracer-Profile-Workspace': runtime,
        'X-Tracer-Profile-Workspace-File': file,
        'Access-Control-Expose-Headers': 'X-Tracer-Profile-Revision, X-Tracer-Profile-Workspace, X-Tracer-Profile-Workspace-File',
      },
    })
    await installMocks({
      context, baseURL, unexpectedRequests,
      settings: reply,
      handlers: {
        'GET http://127.0.0.1:8000/settings?include_identity=true': route => {
          identityReads += 1
          return failIdentity ? route.fulfill({ status: 503, json: { detail: 'Synthetic read failed' } }) : reply(route)
        },
        'PATCH http://127.0.0.1:8000/settings/user/scoped?include_identity=true': (route, request) => {
          const headers = request.headers()
          const scope = headers['x-tracer-expected-profile-workspace-file']
          const body = request.postDataJSON()
          writes.push({ runtime: headers['x-tracer-expected-profile-workspace'], file: scope, body })
          if (scope !== file) return route.fulfill({ status: 409, json: { detail: { code: 'settings.profile_workspace_changed' } } })
          user.surname = body.surname
          revision += 1
          return reply(route)
        },
      },
    })
    await page.goto('/')
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).press('Enter')
    const profile = page.getByRole('region', { name: 'User information', exact: true })
    const surname = profile.getByLabel('Surname', { exact: true })
    const name = profile.getByLabel('Display name', { exact: true })
    const avatar = page.getByRole('img', { name: 'Profile avatar', exact: true }).locator('bdi')
    const save = profile.getByRole('button', { name: 'Save changes', exact: true })
    const cancel = profile.getByRole('button', { name: 'Cancel', exact: true })
    const read = profile.getByRole('button', { name: 'Read saved profile', exact: true })
    await expect(surname).toHaveValue('Neumann')
    await surname.fill('Bauer')
    runtime = restarted
    await save.press('Enter')
    await expect(profile.getByRole('status')).toHaveText('Changes saved.')
    await expect(avatar).toHaveText('B')
    expect(writes).toEqual([{ runtime: original, file: firstFile, body: { surname: 'Bauer', expected: { surname: 'Neumann' } } }])
    expect(identityReads).toBe(1)

    await surname.fill('Old workspace draft')
    runtime = copied
    file = copiedFile
    revision = 1
    user = { display_name: 'Synthetic copy', surname: '王明', avatar_character: null }
    if (width === 1440) {
      await save.press('Enter')
      await expect(read).toBeFocused()
      await read.press('Enter')
      await expect(profile.getByRole('alert')).toContainText('Cancel this draft')
      await expect(surname).toHaveValue('Old workspace draft')
      await expect(save).toBeDisabled()
      await expect(avatar).toHaveText('王')
      expect(writes).toHaveLength(1)
    }
    const beforeCancel = writes.length
    failIdentity = true
    await cancel.press('Enter')
    await expect(profile.getByRole('alert')).toContainText('Your draft is still here')
    await expect(surname).toHaveValue('Old workspace draft')
    await expect(cancel).toBeFocused()
    failIdentity = false
    await cancel.press('Enter')
    await expect(surname).toHaveValue('王明')
    await expect(name).toHaveValue('Synthetic copy')
    await expect(avatar).toHaveText('王')
    await expect(profile.getByRole('status')).toHaveText('No unsaved changes.')
    await expect(profile.getByRole('status')).toBeFocused()
    await expect(save).toBeDisabled()
    expect(identityReads).toBe(width === 1440 ? 5 : 3)
    expect(writes).toHaveLength(beforeCancel)
    expect(unexpectedRequests).toEqual([])
  })
}

for (const width of [1440, 900]) {
  test(`R050 a same-name legacy workspace cannot receive an attributed Profile draft at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    if (width === 900) await page.emulateMedia({ reducedMotion: 'reduce' })
    const savedName = 'Stammdaten für barrierefreie Fahrgastinformation und Schienenverkehrsentwicklung (DEMO)'
    const pendingName = 'Entwurf für den ursprünglichen lokalen Arbeitsbereich zur Verkehrsplanung (DEMO)'
    const legacyEdit = 'Ausdrücklich bearbeitetes Profil im jetzt geöffneten Arbeitsbereich (DEMO)'
    const original = { display_name: savedName, surname: 'Neumann', avatar_character: null }
    let oldUser = width === 1440 ? { display_name: savedName, surname: 'Köhler', avatar_character: null } : { display_name: savedName }
    let oldService = false
    const unexpectedRequests = []
    const requests = []
    const warnings = []
    page.on('pageerror', error => warnings.push(error.message))
    page.on('console', message => { if (['warning', 'error'].includes(message.type())) warnings.push(message.text()) })
    const reply = route => route.fulfill({
      json: { user: oldService ? oldUser : original, ai: { providers: [], tasks: [] } },
      headers: oldService ? {} : {
        'X-Tracer-Profile-Workspace': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'X-Tracer-Profile-Revision': '6',
        'X-Tracer-Profile-Workspace-File': '1'.repeat(64),
        'Access-Control-Expose-Headers': 'X-Tracer-Profile-Workspace, X-Tracer-Profile-Revision, X-Tracer-Profile-Workspace-File',
      },
    })
    await installMocks({ context, baseURL, unexpectedRequests, settings: route => {
      requests.push('GET /settings')
      return reply(route)
    }, handlers: {
      'GET http://127.0.0.1:8000/settings?include_identity=true': route => {
        requests.push('GET /settings?include_identity=true')
        return reply(route)
      },
      'PATCH http://127.0.0.1:8000/settings/user': (route, request) => {
        const body = request.postDataJSON()
        requests.push({ path: 'PATCH /settings/user', body, scope: request.headers()['x-tracer-expected-profile-workspace'] })
        oldUser = { ...oldUser, display_name: body.display_name }
        return reply(route)
      },
    } })
    await page.goto('/')
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).press('Enter')
    const profile = page.getByRole('region', { name: 'User information', exact: true })
    const name = profile.getByLabel('Display name', { exact: true })
    const surname = profile.getByLabel('Surname', { exact: true })
    const save = profile.getByRole('button', { name: 'Save changes', exact: true })
    const read = profile.getByRole('button', { name: 'Read saved profile', exact: true })
    await expect(name).toHaveValue(savedName)
    await expect(surname).toHaveValue('Neumann')
    await name.fill(pendingName)
    oldService = true
    const beforeSwitch = requests.length
    await save.press('Enter')
    await expect(read).toBeFocused()
    await expect(profile.getByRole('alert')).toContainText('Could not confirm your saved profile.')
    await expect(name).toHaveValue(pendingName)
    await expect(surname).toHaveValue('Neumann')
    await expect(save).toBeDisabled()
    expect(requests.slice(beforeSwitch)).toEqual(['GET /settings?include_identity=true'])
    expect(oldUser.display_name).toBe(savedName)
    await profile.getByRole('alert').scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('profile-unverified-workspace.png'), animations: 'disabled' })

    await read.press('Enter')
    await expect(profile.getByRole('alert')).toContainText('Could not open the saved profile. Cancel this draft to continue.')
    await expect(name).toHaveValue(pendingName)
    await expect(save).toBeDisabled()
    await profile.getByRole('button', { name: 'Cancel', exact: true }).press('Enter')
    await expect(name).toHaveValue(savedName)
    await expect(surname).toHaveValue(width === 1440 ? 'Köhler' : '')
    await expect(profile.getByRole('status')).toBeFocused()
    expect(requests.slice(beforeSwitch)).toEqual(['GET /settings?include_identity=true', 'GET /settings', 'GET /settings?include_identity=true'])

    await name.fill(legacyEdit)
    await save.press('Enter')
    await expect(profile.getByRole('status')).toHaveText('Changes saved.')
    expect(requests.at(-1)).toEqual({ path: 'PATCH /settings/user', body: { display_name: legacyEdit, expected: { display_name: savedName } }, scope: 'legacy' })
    expect(oldUser.display_name).toBe(legacyEdit)
    expect(unexpectedRequests).toEqual([])
    expect(warnings).toEqual([])
  })
}
