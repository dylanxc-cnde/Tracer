import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { postingFixture } from './fixtures/posting.mjs'

const api = 'http://127.0.0.1:8000'
const timestamp = '2026-11-29T12:00:00Z'
const longTitle = 'Werkstudentin für barrierefreie Fahrgastinformation und regionale Nahverkehrsentwicklung (DEMO)'
const savedTitle = 'Praktikum für Verkehrsdaten und Netzpläne (DEMO)'
const cvBody = 'Lebenslauf für die regionale Verkehrsplanung\nNachweis zur barrierefreien Fahrgastinformation'
const letterBody = 'Anschreiben und Motivationsschreiben\nVerkehrsdaten aus zwei Studienprojekten'
const application = {
  application_id: '44000000-0000-4000-8000-000000000001', card_key: '44000000-0000-4000-8000-000000000002',
  status: 'applied', applied_on: timestamp.slice(0, 10), created_at: timestamp, updated_at: timestamp,
  cv_version: 'Lebenslauf Fassung für kommunale Verkehrsplanung', cover_letter_version: 'Anschreiben Fassung B',
  has_cv_text: true, has_cover_letter_text: true,
}
const materials = {
  application_id: application.application_id, cv_version: application.cv_version, cover_letter_version: application.cover_letter_version,
  cv_text: cvBody, cover_letter_text: letterBody,
}
const materialPath = `/home/applications/${application.application_id}/materials`
const draftKey = '44000000-0000-4000-8000-000000000003'

function card(cardKey, title) {
  const { details } = postingFixture(cardKey, title, { kind: 'text', text: title })
  return { card_key: cardKey, import_key: cardKey, created_at: timestamp, schema_version: 1, revision: 0, posting: details,
    posting_alias: null, user_notes: null, tags: [] }
}

async function installFixture(context, baseURL, readMaterials = route => route.fulfill({ json: materials })) {
  const newCard = card(draftKey, longTitle)
  const savedCard = card(application.card_key, savedTitle)
  const failures = []
  const calls = []
  const overview = {
    today: { tasks: [], completed_count: 0, completed_tasks: [], events: [] },
    upcoming: { events: [], tasks: [] }, your_search: { active: 1, awaiting_reply: 1, interviews: 0 },
    applications: [{ record: application, card_missing: false, card_title: savedTitle }],
    recent_jobs: [{ card: newCard, application: null }, { card: savedCard, application }],
    recent_activity: [], ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
  }
  const dynamic = new Map([
    ['/home/overview', overview], ['/home/activity', { events: [], recording_started_at: null }], ['/posting/card', [newCard, savedCard]], [`/posting/card/${draftKey}`, newCard],
    ['/settings', { user: { display_name: 'Demo Student' }, ai: { providers: [], tasks: [] } }],
  ])
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === baseURL && request.method() === 'GET' && !['fetch', 'xhr'].includes(request.resourceType())) return route.continue()
    if (url.origin === api && request.method() === 'GET') {
      calls.push(url.pathname)
      if (dynamic.has(url.pathname)) return route.fulfill({ json: dynamic.get(url.pathname) })
      if (url.pathname === materialPath) return readMaterials(route)
    }
    failures.push(`${request.method()} ${request.url()}`)
    return route.abort('blockedbyclient')
  })
  return { calls, failures }
}

async function openDraft(page, fixed) {
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await page.goto('/')
  if (fixed) {
    await navigation.getByRole('button', { name: 'Card library', exact: true }).press('Enter')
    await page.getByRole('button', { name: `View details: ${longTitle} at Unknown company`, exact: true }).press('Enter')
    await page.getByRole('dialog').getByRole('button', { name: 'Record application', exact: true }).press('Enter')
  } else {
    await navigation.getByRole('button', { name: 'Home', exact: true }).press('Enter')
    await page.getByRole('region', { name: 'Your search' }).getByRole('button', { name: 'Record application', exact: true }).press('Enter')
  }
  const form = page.getByRole('form', { name: 'Record application', exact: true })
  const picker = form.getByRole('combobox', { name: 'Job', exact: true })
  if (fixed) await expect(picker).toHaveCount(0)
  else await picker.selectOption(draftKey)
  return form
}

async function sampleFrames(trigger, target, { key = 'Enter', followedBy, reverse, reverseTarget, closingControl } = {}) {
  const locator = await target.elementHandle()
  const next = await followedBy?.elementHandle() ?? null
  const probe = await closingControl?.elementHandle() ?? null
  await trigger.evaluate((control, { locator, next, key, reverse, reverseTarget, probe }) => {
    const eventType = key === 'Escape' ? 'keydown' : 'click'
    const sample = () => {
      const bounds = locator.getBoundingClientRect()
      return {
        height: Math.round(bounds.height),
        nextOffset: next && Math.round(next.getBoundingClientRect().top - bounds.top),
        overflow: locator instanceof HTMLDetailsElement ? getComputedStyle(locator, '::details-content').overflow : null,
      }
    }
    window.materialFrames = new Promise(resolve => {
      function measure(event) {
        if (eventType === 'keydown' && event.key !== 'Escape') return
        control.removeEventListener(eventType, measure, true)
        const started = performance.now()
        const frames = [sample()]
        let reversed = false
        function frame(now) {
          if (frames.length === 1) probe?.focus({ preventScroll: true })
          frames.push({ ...sample(), closedControlFocused: probe ? document.activeElement === probe : false })
          if ((reverse || reverseTarget) && !reversed && frames.at(-1).height > frames[0].height + 8) {
            reversed = true
            if (reverseTarget) locator.querySelector(reverseTarget)?.click()
            else control.click()
          }
          if (now - started < 245) requestAnimationFrame(frame)
          else resolve(frames)
        }
        requestAnimationFrame(frame)
      }
      control.addEventListener(eventType, measure, true)
    })
  }, { locator, next, key, reverse, reverseTarget, probe })
  await trigger.press(key)
  return trigger.page().evaluate(() => window.materialFrames)
}

function hasIntermediate(frames, entering) {
  const first = frames[0].height
  const last = frames.at(-1).height
  return frames.some(({ height }) => entering ? height > first + 6 && height < last - 6 : height < first - 6 && height > last + 6)
}

async function sampleReadResolution(target, release) {
  await target.evaluate(locator => {
    const sample = () => ({ height: Math.round(locator.getBoundingClientRect().height) })
    window.materialFrames = new Promise(resolve => {
      const samples = [sample()]
      const observer = new MutationObserver(() => {
        if (locator.querySelector('[role="status"]')) return
        observer.disconnect()
        const started = performance.now()
        function frame(now) {
          samples.push(sample())
          if (now - started < 245) requestAnimationFrame(frame)
          else resolve(samples)
        }
        requestAnimationFrame(frame)
      })
      observer.observe(locator, { childList: true, subtree: true })
    })
  })
  release()
  return target.page().evaluate(() => window.materialFrames)
}

for (const width of [1440, 900]) {
  test(`R046-11 saved version review animates loading, resolution and closing at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    let readCount = 0
    const releases = Array.from({ length: 4 }, () => Promise.withResolvers())
    const { calls, failures } = await installFixture(context, baseURL, async route => {
      const index = readCount++
      await releases[index].promise
      return route.fulfill({ json: { ...materials, cv_text: index === 1
        ? 'Abgebrochene Antwort'
        : '  Fassung für den Nahverkehr\n' + Array.from({ length: 35 }, (_, line) => `Beleg ${line + 1}\n`).join('') } })
    })
    const form = await openDraft(page, false)
    const version = form.getByRole('combobox', { name: 'Saved material version (optional)', exact: true })
    const trigger = form.getByRole('button', { name: 'Read saved version', exact: true })
    const panel = form.getByRole('region', { name: 'Saved material to reuse', exact: true })
    const heading = panel.getByRole('heading', { name: 'Saved material to reuse', exact: true })
    const close = panel.getByRole('button', { name: 'Close saved version', exact: true })
    const group = form.locator('.home-page__material-selection')
    const submit = form.getByRole('button', { name: 'Record application', exact: true })
    await version.selectOption(`${application.application_id}:cv_version`)
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(readCount).toBe(0)

    try {
      const enter = await sampleFrames(trigger, group, { followedBy: submit })
      await expect(heading).toBeFocused()
      await expect(panel.getByRole('status')).toBeVisible()
      const ready = await sampleReadResolution(group, releases[0].resolve)
      await expect(heading).toBeFocused()
      await expect(panel.getByRole('button', { name: 'Use saved CV version', exact: true })).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('reuse-preview.png') })
      const exit = await sampleFrames(close, group, { followedBy: submit, closingControl: heading })
      await expect(trigger).toBeFocused()
      await expect(panel).toHaveCount(0)
      await expect(group.locator('pre')).toHaveCount(0)

      const reversed = await sampleFrames(trigger, group, { reverseTarget: 'section > .posting-match__heading > button' })
      await expect(trigger).toBeFocused()
      await expect(panel).toHaveCount(0)
      releases[1].resolve()
      await trigger.press('Enter')
      await expect(heading).toBeFocused()
      await expect(panel.getByRole('status')).toBeVisible()
      await expect(panel.getByText('Abgebrochene Antwort')).toHaveCount(0)
      releases[2].resolve()
      await expect(panel.getByRole('button', { name: 'Use saved CV version', exact: true })).toBeVisible()
      await heading.press('Escape')
      await expect(trigger).toBeFocused()
      await expect(panel).toHaveCount(0)

      await page.emulateMedia({ reducedMotion: 'reduce' })
      const reducedEnter = await sampleFrames(trigger, group)
      await expect(heading).toBeFocused()
      const reducedReady = await sampleReadResolution(group, releases[3].resolve)
      const reducedExit = await sampleFrames(heading, group, { key: 'Escape' })
      await expect(trigger).toBeFocused()
      await expect(panel).toHaveCount(0)
      await writeFile(testInfo.outputPath('reuse-frames.json'), JSON.stringify({
        enter, ready, exit, reversed, reducedEnter, reducedReady, reducedExit,
      }, null, 2))

      expect.soft(hasIntermediate(enter, true), 'loading reveal opens in flow').toBe(true)
      expect.soft(hasIntermediate(ready, true), 'verified text expands in flow').toBe(true)
      expect.soft(hasIntermediate(exit, false), 'closing moves following content').toBe(true)
      expect.soft(enter.some(({ nextOffset }) => nextOffset > enter[0].nextOffset + 6 && nextOffset < enter.at(-1).nextOffset - 6),
        'form actions follow the actual height').toBe(true)
      expect(reversed.at(-1).height).toBe(reversed[0].height)
      expect(reversed.some(({ height }) => height > reversed[0].height + 6 && height < enter.at(-1).height - 6)).toBe(true)
      expect(exit.some(frame => frame.closedControlFocused)).toBe(false)
      expect(hasIntermediate(reducedEnter, true)).toBe(false)
      expect(hasIntermediate(reducedReady, true)).toBe(false)
      expect(hasIntermediate(reducedExit, false)).toBe(false)
      expect(calls.filter(call => call === materialPath)).toHaveLength(4)
      expect(failures).toEqual([])
    } finally {
      for (const release of releases) release.resolve()
    }
  })
}

for (const width of [1440, 900]) {
  for (const fixed of [false, true]) {
    test(`R044-11 ${fixed ? 'fixed Card' : 'Home picker'} material entry has reversible layout at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 })
      const { calls, failures } = await installFixture(context, baseURL)
      const form = await openDraft(page, fixed)
      const trigger = form.getByText('Add material text (optional)', { exact: true })
      const disclosure = form.locator('details').filter({ has: page.getByText('Add material text (optional)', { exact: true }) })
      const cv = form.getByRole('textbox', { name: 'CV text (optional)', exact: true })
      const letter = form.getByRole('textbox', { name: 'Cover letter text (optional)', exact: true })
      const submit = form.getByRole('button', { name: 'Record application', exact: true })
      await expect(cv).toHaveCount(0)
      const enter = await sampleFrames(trigger, disclosure, { followedBy: submit })
      await expect(trigger).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(cv).toBeFocused()
      await cv.fill(cvBody)
      await letter.fill(letterBody)
      const exit = await sampleFrames(trigger, disclosure, { followedBy: submit, closingControl: cv })
      await expect(trigger).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(cv).toHaveCount(0)
      await expect(letter).toHaveCount(0)
      const reversed = await sampleFrames(trigger, disclosure, { reverse: true })
      await expect(cv).toHaveCount(0)
      await trigger.press('Enter')
      await expect(cv).toHaveValue(cvBody)
      await expect(letter).toHaveValue(letterBody)
      await expect(trigger).toBeFocused()
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const reducedExit = await sampleFrames(trigger, disclosure)
      const reducedEnter = await sampleFrames(trigger, disclosure)
      await writeFile(testInfo.outputPath('entry-frames.json'), JSON.stringify({ enter, exit, reversed, reducedExit, reducedEnter }, null, 2))
      expect.soft(hasIntermediate(enter, true), 'enter height includes a genuine intermediate frame').toBe(true)
      expect.soft(hasIntermediate(exit, false), 'exit height includes a genuine intermediate frame').toBe(true)
      const partial = enter.filter(({ height }) => height > enter[0].height + 6 && height < enter.at(-1).height - 6)
      expect.soft(partial.every(frame => frame.overflow === 'clip'), 'focused entry content cannot overlap the actions below').toBe(true)
      expect.soft(enter.some(({ nextOffset }) => nextOffset > enter[0].nextOffset + 6 && nextOffset < enter.at(-1).nextOffset - 6),
        'following form action moves with the animation').toBe(true)
      expect.soft(reversed.at(-1).height, 'interrupt finishes closed').toBe(reversed[0].height)
      expect.soft(reversed.some(({ height }) => height > reversed[0].height + 6 && height < enter.at(-1).height - 6),
        'interrupt changes direction from the current height').toBe(true)
      expect(exit.some(frame => frame.closedControlFocused)).toBe(false)
      expect(hasIntermediate(reducedExit, false)).toBe(false)
      expect(hasIntermediate(reducedEnter, true)).toBe(false)
      expect(calls).not.toContain(materialPath)
      expect(failures).toEqual([])
      await page.screenshot({ path: testInfo.outputPath('draft-disclosure.png') })
    })
  }

  test(`R044-11 saved application material opens and exits smoothly with scoped retry at ${width}×1000`, async ({ page, context, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    let release
    let releaseRetry
    let releaseReduced
    let releaseRapid
    let read = 0
    const held = new Promise(resolve => { release = resolve })
    const heldRetry = new Promise(resolve => { releaseRetry = resolve })
    const heldReduced = new Promise(resolve => { releaseReduced = resolve })
    const heldRapid = new Promise(resolve => { releaseRapid = resolve })
    const { calls, failures } = await installFixture(context, baseURL, async route => {
      read += 1
      if (read === 1) { await held; return route.fulfill({ json: { ...materials, cv_text: 'Old late response' } }) }
      if (read === 2) return route.fulfill({ status: 503, json: { detail: 'Material read failed' } })
      if (read === 3) await heldRetry
      if (read === 4) await heldReduced
      if (read === 5) await heldRapid
      return route.fulfill({ json: materials })
    })
    await page.goto('/')
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Home', exact: true }).press('Enter')
    await page.getByText('Recorded applications (1)', { exact: true }).press('Enter')
    const trigger = page.getByRole('button', { name: 'View material versions', exact: true })
    const container = page.locator('.home-application-materials').filter({ has: trigger })
    const panel = page.getByRole('region', { name: 'Saved material versions', exact: true })
    const heading = panel.getByRole('heading', { name: 'Saved material versions', exact: true })
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(calls).not.toContain(materialPath)

    const enter = await sampleFrames(trigger, container)
    await expect(heading).toBeFocused()
    await expect(panel.getByRole('status')).toBeVisible()
    const exitLoading = await sampleFrames(heading, container, { key: 'Escape' })
    await expect(trigger).toBeFocused()
    await expect(panel).toHaveCount(0)
    await trigger.press('Enter')
    await expect(heading).toBeFocused()
    await expect(panel.getByRole('alert')).toBeVisible()
    release()
    await panel.getByRole('button', { name: 'Retry material versions', exact: true }).press('Enter')
    await expect(heading).toBeFocused()
    await expect(panel.getByRole('status')).toBeVisible()
    const ready = await sampleReadResolution(container, releaseRetry)
    await expect(panel.locator('pre')).toHaveText([cvBody.replace('\n', ' '), letterBody.replace('\n', ' ')])
    await expect(panel.getByText('Old late response')).toHaveCount(0)

    const close = panel.getByRole('button', { name: 'Close material versions', exact: true })
    const exit = await sampleFrames(close, container, { closingControl: heading })
    await expect(trigger).toBeFocused()
    await expect(panel).toHaveCount(0)
    await expect(container.locator('pre')).toHaveCount(0)
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Tab')
    await expect(close).toHaveCount(0)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const reducedEnter = await sampleFrames(trigger, container)
    releaseReduced()
    await expect(panel.getByRole('heading', { name: 'CV', exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('saved-disclosure.png') })
    const reducedExit = await sampleFrames(heading, container, { key: 'Escape' })
    await expect(trigger).toBeFocused()
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const reversed = await sampleFrames(trigger, container, { reverse: true })
    releaseRapid()
    await expect(trigger).toBeFocused()
    await expect(panel).toHaveCount(0)
    await writeFile(testInfo.outputPath('saved-frames.json'), JSON.stringify({ enter, exitLoading, ready, exit, reducedEnter, reducedExit, reversed }, null, 2))
    expect.soft(hasIntermediate(enter, true), 'loading section opens in flow').toBe(true)
    expect.soft(hasIntermediate(exitLoading, false), 'loading section closes in flow').toBe(true)
    expect.soft(hasIntermediate(ready, true), 'retried material expands as its text is loaded').toBe(true)
    expect.soft(hasIntermediate(exit, false), 'loaded text closes in flow').toBe(true)
    expect(hasIntermediate(reducedEnter, true)).toBe(false)
    expect(hasIntermediate(reducedExit, false)).toBe(false)
    expect(exit.some(frame => frame.closedControlFocused)).toBe(false)
    expect(reversed.at(-1).height).toBe(reversed[0].height)
    expect(reversed.some(({ height }) => height > reversed[0].height + 6 && height < enter.at(-1).height - 6)).toBe(true)
    expect(calls.filter(call => call === materialPath)).toHaveLength(5)
    expect(failures).toEqual([])
  })
}
