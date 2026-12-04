import type { Language } from '../firstVisitLanguage'
import { formatDate } from '../presentation'
import { readAppearance } from '../settings/appearance'

type Row = { text: string; date?: { value: string; label: string; soon?: boolean } }
type Section = { heading: string; rows: Row[] }

const styles = `
  :root {
    color-scheme: light dark;
    background: light-dark(#f1f1f1, #1c1c1c); color: light-dark(#303030, #e5e5e5);
    --surface: light-dark(#fafafa, #242424); --line: light-dark(#d5d5d5, #393939);
    --heading: light-dark(#202020, #f4f4f4); --muted: light-dark(#565656, #adadad);
  }
  :root[data-appearance=light] { color-scheme: light; }
  :root[data-appearance=dark] { color-scheme: dark; }
  body { box-sizing: border-box; max-width: 1050px; margin: auto; padding: clamp(1rem, 4vw, 2.25rem); font: .9375rem/1.55 system-ui, sans-serif; font-variant-numeric: tabular-nums; }
  h1, h2, p { margin: 0; }
  header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .5rem 1rem; margin-block-end: 1.5rem; }
  h1, h2 { color: var(--heading); }
  h1 { font-size: 1.625rem; }
  h2 { font-size: 1.0625rem; }
  header time, li time { display: block; color: var(--muted); font-size: .8125rem; }
  .grid { display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(0, 1fr); align-items: start; gap: 1rem; }
  article { overflow-wrap: anywhere; padding: 1rem; border: 1px solid var(--line); border-radius: .5rem; background: var(--surface); }
  article:nth-child(n+3) { grid-column: 1 / -1; }
  ul { padding: 0; margin: .5rem 0 0; list-style: none; }
  li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .25rem 1rem; padding-block: .4rem; white-space: pre-wrap; }
  li + li { border-block-start: 1px solid var(--line); }
  .soon::before { content: ''; display: inline-block; width: 6px; height: 6px; margin-inline-end: 6px; border-radius: 50%; background: light-dark(#956026, #dcb879); vertical-align: .1em; }
  @media (max-width: 620px) { .grid { grid-template-columns: 1fr; } }
`

export function downloadBrief(language: Language, title: string, today: string, sections: Section[]) {
  const file = document.implementation.createHTMLDocument(title)
  file.documentElement.lang = language
  file.documentElement.dataset.appearance = readAppearance()
  file.head.insertAdjacentHTML('afterbegin', `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style>`)

  const main = file.createElement('main')
  const header = file.createElement('header')
  const heading = file.createElement('h1')
  heading.textContent = title
  const date = file.createElement('time')
  date.dateTime = today
  date.textContent = formatDate(today, language)
  header.append(heading, date)
  const grid = file.createElement('div')
  grid.className = 'grid'
  for (const section of sections) {
    const article = file.createElement('article')
    const label = file.createElement('h2')
    label.textContent = section.heading
    const list = file.createElement('ul')
    for (const row of section.rows) {
      const item = file.createElement('li')
      item.textContent = row.text
      if (row.date) {
        const time = file.createElement('time')
        time.dateTime = row.date.value
        time.textContent = row.date.label
        if (row.date.soon) time.className = 'soon'
        item.append(time)
      }
      list.append(item)
    }
    article.append(label, list)
    grid.append(article)
  }
  main.append(header, grid)
  file.body.append(main)

  const url = URL.createObjectURL(new Blob(['<!doctype html>\n', file.documentElement.outerHTML], { type: 'text/html;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `tracer-${today}.html`
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
}
