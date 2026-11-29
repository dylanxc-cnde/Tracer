// The app shell reads saved profile identity at startup independently of the active page.
export async function answerAppSettings(context) {
  await context.route('http://127.0.0.1:8000/settings', (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill({ json: { user: { display_name: null }, ai: { providers: [], tasks: [] } } })
  })
}
