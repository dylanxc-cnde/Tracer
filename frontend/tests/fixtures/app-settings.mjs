// The app shell reads saved profile identity at startup independently of the active page.
export async function answerAppSettings(context, { emptyHome = false } = {}) {
  if (emptyHome) await answerEmptyHome(context)
  await context.route('http://127.0.0.1:8000/settings', (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill({ json: { user: { display_name: null }, ai: { providers: [], tasks: [] } } })
  })
}

// Entering Home reads the shared records. Scenarios here only use Home as the page that shows
// the display name (or as a visual reference), so they answer ONLY GET /home/overview and
// GET /home/activity with an empty, valid projection. Writes still fall through to the closed
// mock. The Home record behavior itself is covered by home-records.browser.test.mjs.
export async function answerEmptyHome(context) {
  const pattern = (url) => url.origin === 'http://127.0.0.1:8000' && (url.pathname === '/home/overview' || url.pathname === '/home/activity')
  let answer = true
  const respond = async (route) => {
    const request = route.request()
    if (!answer || request.method() !== 'GET') {
      await route.fallback()
      return
    }
    if (new URL(request.url()).pathname === '/home/overview') {
      await route.fulfill({ json: {
        today: { tasks: [], completed_tasks: [], completed_count: 0, events: [] },
        upcoming: { events: [], tasks: [] },
        your_search: { active: 0, awaiting_reply: 0, interviews: 0 },
        applications: [], recent_jobs: [], recent_activity: [],
        ai_usage: { status: 'not_recorded', tokens: null, estimated_cost_usd: null, providers: [] },
      } })
    } else {
      await route.fulfill({ json: { events: [], recording_started_at: null } })
    }
  }
  await context.route(pattern, respond)
  return () => { answer = false }
}

export async function openStartPage(page, destination) {
  const stop = await answerEmptyHome(page)
  const ready = page.waitForResponse(response => response.url().startsWith('http://127.0.0.1:8000/home/activity?'))
  await page.goto('/')
  await ready
  stop()
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: destination, exact: true }).click()
}
