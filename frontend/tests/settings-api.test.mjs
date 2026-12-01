import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'

import {
  clearPostingParseSettings,
  createAIProvider,
  deleteAIProvider,
  getInitialSettings,
  getProfileAfterDiscard,
  getProfileEditingWorkspace,
  getProfileWorkspace,
  getSavedUserSettings,
  getSettings,
  readUserAvatar,
  replaceAIProviderKey,
  subscribeUserAvatar,
  updateAIProvider,
  updatePostingParseSettings,
  updateUserSettings,
  UserSettingsConflictError,
  UserSettingsFieldsMissingError,
  UserSettingsReceiptUncertainError,
  UserSettingsWorkspaceChangedError,
} from '../src/settings/api/settings.ts'

// Run with Node 24: node --test tests/settings-api.test.mjs
// Fetch is mocked: no live HTTP requests or system credentials are involved.
afterEach(() => mock.restoreAll())

test('settings share a startup read and an earlier response cannot replace a confirmed avatar', async () => {
  const firstRead = Promise.withResolvers()
  const oldUser = { display_name: 'Demo Old', surname: '王小明' }
  const confirmedUser = { display_name: 'Demo New', surname: 'E\u0301berhardt' }
  const update = { display_name: 'Demo New', surname: 'E\u0301berhardt' }
  const settings = (user) => ({ user, ai: { providers: [], tasks: [] } })
  let nextUser = null
  const fetchMock = mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'PATCH') {
      assert.equal(url, 'http://127.0.0.1:8000/settings/user?include_identity=true')
      assert.deepEqual(JSON.parse(options.body), update)
      return Response.json(settings(confirmedUser))
    }
    assert.equal(url, 'http://127.0.0.1:8000/settings')
    if (nextUser) return Response.json(settings(nextUser))
    return firstRead.promise
  })
  const avatars = []
  const unsubscribe = subscribeUserAvatar(() => avatars.push(readUserAvatar()))
  try {
    const fromShell = getInitialSettings()
    assert.strictEqual(getInitialSettings(), fromShell)
    const fromProfile = getSettings()
    assert.strictEqual(fromProfile, fromShell)
    assert.equal(fetchMock.mock.callCount(), 1)
    await updateUserSettings(update)
    firstRead.resolve(Response.json(settings(oldUser)))
    await fromShell
    assert.deepEqual(avatars, ['E\u0301'])

    nextUser = { display_name: 'Demo Invalid', surname: 100 }
    await assert.rejects(getSettings(), { message: 'Could not load valid settings. Please try again.' })
    assert.equal(readUserAvatar(), 'E\u0301')

    nextUser = { display_name: 'Demo Name Only' }
    await getSettings()
    assert.deepEqual(avatars, ['E\u0301', null])
  } finally {
    unsubscribe()
  }
})

test('a new Settings page can read independently and ignore the older avatar response', async () => {
  const older = Promise.withResolvers()
  let reads = 0
  const settings = surname => Response.json({ user: { display_name: null, surname }, ai: { providers: [], tasks: [] } })
  mock.method(globalThis, 'fetch', async () => {
    reads += 1
    return reads === 1 ? older.promise : settings('王小明')
  })

  const bootstrap = getInitialSettings()
  assert.strictEqual(getSettings(), bootstrap)
  await getSettings()
  assert.equal(reads, 2)
  assert.equal(readUserAvatar(), '王')

  older.resolve(settings('Zander'))
  await bootstrap
  assert.equal(readUserAvatar(), '王')
})

test('an earlier save receipt cannot replace a newer confirmed avatar or discard a pending read', async () => {
  const older = Promise.withResolvers()
  const newer = Promise.withResolvers()
  const read = Promise.withResolvers()
  const oldUser = { display_name: null, surname: 'Zander' }
  const newUser = { display_name: null, surname: 'Nguyen' }
  const settings = user => ({ user, ai: { providers: [], tasks: [] } })
  mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'GET') return read.promise
    assert.equal(options.method, 'PATCH')
    return JSON.parse(options.body).surname === oldUser.surname ? older.promise : newer.promise
  })

  const firstSave = updateUserSettings(oldUser)
  const secondSave = updateUserSettings(newUser)
  newer.resolve(Response.json(settings(newUser)))
  await secondSave
  assert.equal(readUserAvatar(), 'N')

  const bootstrap = getInitialSettings()
  try {
    older.resolve(Response.json(settings(oldUser)))
    assert.deepEqual(await firstSave, settings(oldUser))
    assert.equal(readUserAvatar(), 'N')
    assert.strictEqual(getInitialSettings(), bootstrap)
  } finally {
    read.resolve(Response.json(settings(newUser)))
    await bootstrap
  }
})

test('a newer rejected save leaves an earlier valid receipt eligible', async () => {
  const older = Promise.withResolvers()
  const oldUser = { display_name: null, surname: 'Dupré' }
  const newUser = { display_name: null, surname: 'Ernst' }
  mock.method(globalThis, 'fetch', async (_url, options) => JSON.parse(options.body).surname === oldUser.surname
    ? older.promise
    : Response.json({}, { status: 422 }))

  const firstSave = updateUserSettings(oldUser)
  await assert.rejects(updateUserSettings(newUser), { message: 'Your profile details are invalid. Please check your entries.' })
  older.resolve(Response.json({ user: oldUser, ai: { providers: [], tasks: [] } }))
  await firstSave
  assert.equal(readUserAvatar(), 'D')
})

test('profile writes distinguish a missing receipt from known rejections without resending', async () => {
  const saved = { user: { display_name: null }, ai: { providers: [], tasks: [] } }
  const replies = [
    () => { throw new Error('Synthetic interruption') },
    () => Response.json({}, { status: 503 }),
    () => new Response('unreadable receipt', { status: 200 }),
    () => Response.json(saved),
    () => Response.json({ detail: { code: 'settings.user_revision_conflict' } }, { status: 409 }),
    () => Response.json({}, { status: 422 }),
  ]
  const fetchMock = mock.method(globalThis, 'fetch', async () => replies.shift()())
  const request = { display_name: 'Demo Draft', expected: { display_name: null } }
  for (let failure = 0; failure < 4; failure += 1) {
    await assert.rejects(updateUserSettings(request), UserSettingsReceiptUncertainError)
  }
  await assert.rejects(updateUserSettings(request), UserSettingsConflictError)
  await assert.rejects(updateUserSettings(request), { message: 'Your profile details are invalid. Please check your entries.' })
  assert.equal(fetchMock.mock.callCount(), 6)
})

for (const [field, before] of [['surname', 'Neumann'], ['avatar_character', 'É']]) {
  test(`profile confirmation requires a returned ${field} to confirm a clear`, async () => {
    const legacy = { user: { display_name: null }, ai: { providers: [], tasks: [] } }
    const cleared = { ...legacy, user: { ...legacy.user, [field]: null } }
    const requests = []
    let reply = legacy
    mock.method(globalThis, 'fetch', async (url, options) => {
      requests.push([options.method, url])
      return Response.json(reply)
    })
    assert.deepEqual(await getSettings(), legacy)
    const update = { [field]: null, expected: { [field]: before } }
    await assert.rejects(updateUserSettings(update), UserSettingsReceiptUncertainError)
    await assert.rejects(getSavedUserSettings([field]), UserSettingsFieldsMissingError)
    reply = cleared
    assert.deepEqual(await getSavedUserSettings([field]), cleared)
    assert.deepEqual(await updateUserSettings(update), cleared)
    assert.deepEqual(requests, [
      ['GET', 'http://127.0.0.1:8000/settings'],
      ['PATCH', 'http://127.0.0.1:8000/settings/user?include_identity=true'],
      ['GET', 'http://127.0.0.1:8000/settings?include_identity=true'],
      ['GET', 'http://127.0.0.1:8000/settings?include_identity=true'],
      ['PATCH', 'http://127.0.0.1:8000/settings/user?include_identity=true'],
    ])
  })
}

function makeRequest(changes = {}) {
  return {
    provider: 'openai', display_name: 'test_provider', api_key: 'test_secret_api_key',
    ...changes,
  }
}

for (const provider of ['openai', 'deepseek']) {
  test(`createAIProvider sends ${provider} configuration and returns the public response`, async () => {
    const request = makeRequest({ provider, monthly_budget_usd: 12.5 })
    const created = {
      provider_key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      provider, display_name: 'test_provider', monthly_budget_usd: 12.5,
    }
    const fetchMock = mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:8000/settings/ai/providers')
      assert.equal(options.method, 'POST')
      assert.deepEqual(options.headers, { 'Content-Type': 'application/json' })
      assert.deepEqual(JSON.parse(options.body), request)
      assert.ok(!Object.hasOwn(JSON.parse(options.body), 'provider_key'))
      return Response.json(created, { status: 201 })
    })
    assert.deepEqual(await createAIProvider(request), created)
    assert.equal(request.api_key, 'test_secret_api_key')
    assert.equal(fetchMock.mock.callCount(), 1)
  })
}

test('createAIProvider omits an unset optional budget', async () => {
  mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.ok(!Object.hasOwn(JSON.parse(options.body), 'monthly_budget_usd'))
    return Response.json({
      provider_key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      provider: 'openai', display_name: 'test_provider', monthly_budget_usd: null,
    }, { status: 201 })
  })
  assert.equal((await createAIProvider(makeRequest())).monthly_budget_usd, null)
})

const failures = [
  [422, { detail: { input: 'test_secret_api_key' } },
    'The provider settings are invalid. Please check your entries.'],
  [500, { detail: { code: 'settings.ai_provider_creation_error', message: 'test_secret_api_key' } },
    'Could not save the provider. No new API key was retained.'],
  [500, { detail: { code: 'settings.ai_provider_cleanup_error', message: 'test_secret_api_key' } },
    'Provider creation failed. An API key may remain in system credential storage; cleanup could not be confirmed.'],
  [500, { detail: { code: 'settings.ai_provider_settings_error', message: 'test_secret_api_key' } },
    'Could not read valid saved settings. No provider was created.'],
  [500, { detail: { code: 'test_secret_api_key', message: 'test_secret_api_key' } },
    'Could not confirm provider creation (500). Check your providers before retrying.'],
  [503, null,
    'Could not confirm provider creation (503). Check your providers before retrying.'],
]

for (const [status, body, message] of failures) {
  test(`createAIProvider sanitizes ${status} ${body?.detail?.code ?? 'validation or generic'} errors`, async () => {
    const fetchMock = mock.method(globalThis, 'fetch', async () => Response.json(body, { status }))
    await assert.rejects(createAIProvider(makeRequest()), { message })
    assert.equal(fetchMock.mock.callCount(), 1)
  })
}

test('createAIProvider handles non-JSON server errors without displaying their body', async () => {
  mock.method(globalThis, 'fetch', async () => new Response('test_secret_api_key', { status: 502 }))
  await assert.rejects(createAIProvider(makeRequest()), {
    message: 'Could not confirm provider creation (502). Check your providers before retrying.',
  })
})

test('createAIProvider does not retry a network failure or expose its raw exception', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => {
    throw new Error('test_secret_api_key')
  })
  await assert.rejects(createAIProvider(makeRequest()), {
    message: 'Could not confirm provider creation. Check your providers before retrying.',
  })
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('createAIProvider does not retry an unreadable success response', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => new Response('test_invalid', { status: 201 }))
  await assert.rejects(createAIProvider(makeRequest()), {
    message: 'Could not read the creation response. Check your providers before retrying.',
  })
  assert.equal(fetchMock.mock.callCount(), 1)
})

const PROVIDER_KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

test('updateAIProvider PATCHes only public fields and returns the server provider', async () => {
  const updated = {
    provider_key: PROVIDER_KEY, provider: 'openai', display_name: 'test_updated', monthly_budget_usd: 5,
  }
  const fetchMock = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, `http://127.0.0.1:8000/settings/ai/providers/${PROVIDER_KEY}`)
    assert.equal(options.method, 'PATCH')
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json' })
    assert.deepEqual(JSON.parse(options.body), { display_name: 'test_updated', monthly_budget_usd: 5 })
    return Response.json(updated, { status: 200 })
  })
  assert.deepEqual(await updateAIProvider(PROVIDER_KEY, { display_name: 'test_updated', monthly_budget_usd: 5 }), updated)
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('updateAIProvider rejects a success response whose key does not match', async () => {
  mock.method(globalThis, 'fetch', async () => Response.json({
    provider_key: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', provider: 'openai',
    display_name: 'test_updated', monthly_budget_usd: 5,
  }, { status: 200 }))
  await assert.rejects(updateAIProvider(PROVIDER_KEY, { display_name: 'test_updated', monthly_budget_usd: 5 }), {
    message: 'Could not confirm the settings change. Refresh Settings before trying again.',
  })
})

test('replaceAIProviderKey PUTs only the write-only key and expects 204', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, `http://127.0.0.1:8000/settings/ai/providers/${PROVIDER_KEY}/api-key`)
    assert.equal(options.method, 'PUT')
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json' })
    assert.deepEqual(JSON.parse(options.body), { api_key: 'test_new_key' })
    return new Response(null, { status: 204 })
  })
  await replaceAIProviderKey(PROVIDER_KEY, { api_key: 'test_new_key' })
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('deleteAIProvider DELETEs the provider without a body and expects 204', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, `http://127.0.0.1:8000/settings/ai/providers/${PROVIDER_KEY}`)
    assert.equal(options.method, 'DELETE')
    assert.equal(options.body, undefined)
    return new Response(null, { status: 204 })
  })
  await deleteAIProvider(PROVIDER_KEY)
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('updatePostingParseSettings PUTs provider and model selection', async () => {
  const selection = { task: 'posting_parse', provider_key: PROVIDER_KEY, model: 'test_model' }
  const fetchMock = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:8000/settings/ai/tasks/posting_parse')
    assert.equal(options.method, 'PUT')
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json' })
    assert.deepEqual(JSON.parse(options.body), { provider_key: PROVIDER_KEY, model: 'test_model' })
    return Response.json(selection, { status: 200 })
  })
  assert.deepEqual(await updatePostingParseSettings({ provider_key: PROVIDER_KEY, model: 'test_model' }), selection)
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('updatePostingParseSettings rejects a response for another task or provider', async () => {
  mock.method(globalThis, 'fetch', async () => Response.json(
    { task: 'posting_parse', provider_key: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', model: 'test_model' },
    { status: 200 },
  ))
  await assert.rejects(updatePostingParseSettings({ provider_key: PROVIDER_KEY, model: 'test_model' }), {
    message: 'Could not confirm the settings change. Refresh Settings before trying again.',
  })
})

test('clearPostingParseSettings DELETEs the selection and expects 204', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:8000/settings/ai/tasks/posting_parse')
    assert.equal(options.method, 'DELETE')
    assert.equal(options.body, undefined)
    return new Response(null, { status: 204 })
  })
  await clearPostingParseSettings()
  assert.equal(fetchMock.mock.callCount(), 1)
})

const aiWriteFailures = [
  [404, { detail: { code: 'settings.ai_provider_not_found', message: 'test_secret_api_key' } },
    'This provider no longer exists. Refresh Settings before trying again.'],
  [409, { detail: { code: 'settings.ai_provider_in_use', message: 'test_secret_api_key' } },
    'This provider is used by a task. Clear its selection before deleting it.'],
  [422, { detail: 'Invalid AI settings.' },
    'These AI settings are invalid or unsupported. Please check your entries.'],
  [500, { detail: { code: 'settings.ai_operation_failed', message: 'test_secret_api_key' } },
    'The operation failed. Review your settings before trying again.'],
  [500, { detail: { code: 'settings.ai_credential_state_uncertain', message: 'test_secret_api_key' } },
    'The operation failed and the API key state could not be confirmed. Review system credential storage and refresh Settings before retrying.'],
  [500, { detail: { code: 'settings.ai_settings_state_uncertain', message: 'test_secret_api_key' } },
    'The operation failed. Credentials were restored, but settings could not be verified. Refresh Settings before retrying.'],
  [500, { detail: { code: 'test_unknown_code', message: 'test_secret_api_key' } },
    'Could not confirm the settings change. Refresh Settings before trying again.'],
]

for (const [status, body, message] of aiWriteFailures) {
  test(`AI settings writes sanitize ${status} ${body?.detail?.code ?? 'validation'} errors`, async () => {
    const fetchMock = mock.method(globalThis, 'fetch', async () => Response.json(body, { status }))
    await assert.rejects(deleteAIProvider(PROVIDER_KEY), { message })
    assert.equal(fetchMock.mock.callCount(), 1)
  })
}

test('AI settings writes do not retry a network failure or expose its raw exception', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => {
    throw new Error('test_secret_api_key')
  })
  await assert.rejects(deleteAIProvider(PROVIDER_KEY), {
    message: 'Could not confirm the settings change. Refresh Settings before trying again.',
  })
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('AI settings writes do not display a non-JSON server error body', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => new Response('test_secret_api_key', { status: 500 }))
  await assert.rejects(updateAIProvider(PROVIDER_KEY, { display_name: 'test', monthly_budget_usd: null }), {
    message: 'Could not confirm the settings change. Refresh Settings before trying again.',
  })
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('a newer saved read keeps the avatar when an earlier legacy write receipt arrives', async () => {
  const held = Promise.withResolvers()
  const user = surname => ({ user: { display_name: null, surname }, ai: { providers: [], tasks: [] } })
  mock.method(globalThis, 'fetch', async (_url, options) => options.method === 'PATCH'
    ? held.promise
    : Response.json(user('王明')))

  const save = updateUserSettings({ surname: 'Bauer' })
  await getSettings()
  assert.equal(readUserAvatar(), '王')
  held.resolve(Response.json(user('Bauer')))
  assert.deepEqual(await save, user('Bauer'))
  assert.equal(readUserAvatar(), '王')
})

test('profile revisions order readings and successful receipts by saved state', async () => {
  const held = Promise.withResolvers()
  let readRevision = 7
  const reply = (surname, revision) => Response.json({
    user: { display_name: null, surname }, ai: { providers: [], tasks: [] },
  }, { headers: { 'X-Tracer-Profile-Revision': String(revision) } })
  mock.method(globalThis, 'fetch', async (_url, options) => options.method === 'PATCH'
    ? held.promise
    : reply(readRevision === 7 ? 'Müller' : 'Dreyer', readRevision))

  const saving = updateUserSettings({ surname: 'E\u0301berhardt' })
  await getSettings()
  assert.equal(readUserAvatar(), 'M')
  held.resolve(reply('E\u0301berhardt', 8))
  await saving
  assert.equal(readUserAvatar(), 'E\u0301')

  readRevision = 6
  await getSettings()
  assert.equal(readUserAvatar(), 'E\u0301')
})


test('a draft read from an old service must be reviewed before writing to a scoped workspace', async () => {
  const workspace = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const user = { display_name: null, surname: '王明' }
  const ai = { providers: [], tasks: [] }
  const writes = []
  let restored = false
  mock.method(globalThis, 'fetch', async (_url, options) => {
    const headers = restored
      ? { 'X-Tracer-Profile-Revision': '1', 'X-Tracer-Profile-Workspace': workspace }
      : { 'X-Tracer-Profile-Revision': '10' }
    if (options.method === 'GET') return Response.json({ user, ai }, { headers })
    const expected = new Headers(options.headers).get('X-Tracer-Expected-Profile-Workspace')
    writes.push(expected)
    return expected === workspace
      ? Response.json({ user: { ...user, display_name: 'Ada' }, ai }, { headers })
      : Response.json({ detail: { code: 'settings.profile_workspace_changed' } }, { status: 409 })
  })
  const legacy = getProfileWorkspace(await getSettings({ fresh: true }))
  assert.equal(legacy, null)
  restored = true
  await assert.rejects(updateUserSettings({ display_name: 'Ada' }, legacy), UserSettingsConflictError)
  assert.deepEqual(writes, ['legacy'])
  const reviewed = getProfileWorkspace(await getSavedUserSettings(['display_name']))
  const saved = await updateUserSettings({ display_name: 'Ada' }, reviewed)
  assert.deepEqual(writes, ['legacy', workspace])
  assert.deepEqual(saved.user, { ...user, display_name: 'Ada' })
})

test('profile workspace changes allow a lower revision but retire delayed reads and receipts', async () => {
  const before = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const after = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const delayedRead = Promise.withResolvers()
  const delayedSave = Promise.withResolvers()
  const response = (surname, revision, workspace) => Response.json({
    user: { display_name: null, surname }, ai: { providers: [], tasks: [] },
  }, { headers: { 'X-Tracer-Profile-Revision': String(revision), 'X-Tracer-Profile-Workspace': workspace } })
  const reads = [response('Neumann', 8, before), delayedRead.promise, response('王明', 1, after), response('Dreyer', 0, after)]
  const writes = []
  mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'GET') return reads.shift()
    writes.push(new Headers(options.headers).get('X-Tracer-Expected-Profile-Workspace'))
    return writes.length === 1 ? delayedSave.promise : response('Bauer', 2, after)
  })

  assert.equal(getProfileWorkspace(await getSettings()), before)
  const oldRead = getSettings({ fresh: true })
  const oldSave = updateUserSettings({ surname: 'Bauer' }, before)
  const rejectedRead = assert.rejects(oldRead, UserSettingsConflictError)
  const rejectedSave = assert.rejects(oldSave, UserSettingsConflictError)
  const restored = await getSettings({ fresh: true })
  assert.equal(getProfileWorkspace(restored), after)
  assert.equal(readUserAvatar(), '王')
  delayedRead.resolve(response('Zander', 9, before))
  delayedSave.resolve(response('Bauer', 10, before))
  await Promise.all([rejectedRead, rejectedSave])
  assert.equal(readUserAvatar(), '王')
  await getSettings()
  assert.equal(readUserAvatar(), '王')
  await assert.rejects(updateUserSettings({ surname: 'Bauer' }, before), UserSettingsConflictError)
  assert.deepEqual(writes, [before])
  assert.equal(getProfileWorkspace(await updateUserSettings({ surname: 'Bauer' }, after)), after)
  assert.deepEqual(writes, [before, after])
  assert.equal(readUserAvatar(), 'B')
})

test('R049 profile file scope survives a restart and rejects a copied workspace and retired identities', async () => {
  const first = { runtime: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', file: '1'.repeat(64) }
  const restarted = { ...first, runtime: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }
  const copied = { runtime: 'ffffffff-ffff-4fff-8fff-ffffffffffff', file: '2'.repeat(64) }
  const writes = []
  const payload = { surname: 'Bauer', expected: { surname: 'Neumann' } }
  const reply = (scope, revision, surname) => Response.json({
    user: { display_name: 'Synthetic', surname, avatar_character: null }, ai: { providers: [], tasks: [] },
  }, { headers: {
    'X-Tracer-Profile-Revision': String(revision), 'X-Tracer-Profile-Workspace': scope.runtime,
    'X-Tracer-Profile-Workspace-File': scope.file,
  } })
  const delayedIdentity = Promise.withResolvers()
  const gets = [reply(first, 6, 'Neumann'), delayedIdentity.promise, reply(restarted, 6, 'Neumann'),
    reply(copied, 1, '王明'), reply(copied, 1, '王明'), reply(copied, 0, 'Old')]
  mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'GET') return gets.shift()
    assert.equal(new URL(url).pathname, '/settings/user/scoped')
    const headers = new Headers(options.headers)
    writes.push({
      runtime: headers.get('X-Tracer-Expected-Profile-Workspace'),
      file: headers.get('X-Tracer-Expected-Profile-Workspace-File'),
    })
    assert.deepEqual(JSON.parse(options.body), payload)
    return reply(restarted, 7, 'Bauer')
  })

  const original = getProfileEditingWorkspace(await getSettings({ fresh: true }))
  assert.deepEqual(original, first)
  const originalRead = getSavedUserSettings(['display_name', 'surname', 'avatar_character'])
  const rejectOriginalRead = assert.rejects(originalRead, UserSettingsConflictError)
  const saved = await updateUserSettings(payload, original)
  assert.deepEqual(getProfileEditingWorkspace(saved), restarted)
  assert.equal(getProfileWorkspace(saved), restarted.runtime)
  assert.equal(readUserAvatar(), 'B')
  assert.deepEqual(writes, [first])
  assert.deepEqual(getProfileEditingWorkspace(await getSettings({ fresh: true })), copied)
  await assert.rejects(updateUserSettings(payload, restarted), UserSettingsConflictError)
  delayedIdentity.resolve(reply(first, 9, 'Old'))
  await rejectOriginalRead
  await assert.rejects(getSavedUserSettings(['surname']), UserSettingsConflictError)
  assert.equal(readUserAvatar(), '王')
  assert.deepEqual(writes, [first])
})

test('R050 scoped Profile saves prove workspace without cache and never fall back to the legacy write', async () => {
  const workspace = { runtime: '13572468-ace0-4ace-8ace-135724681001', file: 'e'.repeat(64) }
  const user = { display_name: 'Synthetic same name', surname: 'Neumann', avatar_character: null }
  const ai = { providers: [], tasks: [] }
  const payload = { display_name: 'Synthetic original draft', expected: { display_name: user.display_name } }
  const modern = { 'X-Tracer-Profile-Workspace': workspace.runtime, 'X-Tracer-Profile-Workspace-File': workspace.file, 'X-Tracer-Profile-Revision': '8' }
  let servingLegacy = false
  const operations = []
  mock.method(globalThis, 'fetch', async (url, options) => {
    operations.push([options.method, new URL(url).pathname + new URL(url).search, options.cache])
    if (options.method === 'GET') return Response.json({ user, ai }, { headers: servingLegacy ? {} : modern })
    return Response.json({ detail: 'Not Found' }, { status: 404 })
  })

  const origin = getProfileEditingWorkspace(await getSettings({ fresh: true }))
  servingLegacy = true
  await assert.rejects(updateUserSettings(payload, origin), /did not identify its workspace/)
  servingLegacy = false
  await assert.rejects(updateUserSettings(payload, origin), /does not support verified profile saves/)
  assert.deepEqual(operations, [
    ['GET', '/settings', 'no-store'],
    ['GET', '/settings?include_identity=true', 'no-store'],
    ['GET', '/settings?include_identity=true', 'no-store'],
    ['PATCH', '/settings/user/scoped', undefined],
  ])
})

test('R050 explicit discard adopts legacy settings without letting a delayed scoped response restore the old avatar', async () => {
  const workspace = { runtime: '13572468-ace0-4ace-8ace-135724681002', file: 'f'.repeat(64) }
  const modern = Response.json({ user: { display_name: 'Synthetic same name', surname: 'Neumann' }, ai: { providers: [], tasks: [] } }, {
    headers: { 'X-Tracer-Profile-Workspace': workspace.runtime, 'X-Tracer-Profile-Workspace-File': workspace.file, 'X-Tracer-Profile-Revision': '8' },
  })
  const delayed = Promise.withResolvers()
  const reads = [modern.clone(), delayed.promise, Response.json({ user: { display_name: 'Synthetic same name' }, ai: { providers: [], tasks: [] } })]
  mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.method, 'GET')
    assert.equal(options.cache, 'no-store')
    return reads.shift()
  })

  const origin = getProfileEditingWorkspace(await getSettings({ fresh: true }))
  assert.equal(readUserAvatar(), 'N')
  const oldRead = assert.rejects(getSettings({ fresh: true }), UserSettingsWorkspaceChangedError)
  assert.deepEqual(getProfileEditingWorkspace(await getProfileAfterDiscard(origin)), { runtime: null, file: null })
  assert.equal(readUserAvatar(), null)
  delayed.resolve(modern)
  await oldRead
  assert.equal(readUserAvatar(), null)
})
