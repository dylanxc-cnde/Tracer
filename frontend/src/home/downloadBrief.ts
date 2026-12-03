import type { Language } from '../firstVisitLanguage'
import { formatDate } from '../presentation'
import { readAppearance } from '../settings/appearance'

type Row = { text: string; date?: { value: string; label: string; soon?: boolean } }
type Section = { heading: string; rows: Row[] }

const styles = `
  :root { color-scheme: light dark; background: light-dark(#eeeeee, #222222); color: light-dark(#202020, #eeeeee); }
  :root[data-appearance=light] { color-scheme: light; }
  :root[data-appearance=dark] { color-scheme: dark; }
  body { box-sizing: border-box; max-width: 70rem; margin: auto; padding: 2rem clamp(1rem, 4vw, 3rem); font: 1rem/1.5 system-ui, sans-serif; }
  h1, h2, p { margin: 0; }
  header { margin-block-end: 1.5rem; }
  h1 { font-size: clamp(1.75rem, 4vw, 2.5rem); }
  h2 { font-size: 1rem; }
  header time, li time { display: block; color: light-dark(#555555, #bbbbbb); }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); gap: .75rem; }
  article { overflow-wrap: anywhere; padding: 1rem; border: 1px solid light-dark(#d5d5d5, #555555); border-radius: .5rem; background: light-dark(#f6f6f6, #303030); }
  ul { padding: 0; margin: .5rem 0 0; list-style: none; }
  li { white-space: pre-wrap; }
  li + li { margin-block-start: .5rem; }
  .soon { border-inline-start: 2px solid light-dark(#956026, #ceac72); padding-inline-start: .4rem; }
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
