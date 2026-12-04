const calendarDate = /^\d{4}-\d{2}-\d{2}$/
export const dateDisplayOptions = { year: 'numeric', month: 'short', day: 'numeric' } as const

function displayDate(value: string, language: string, includeTime: boolean) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const dateOnly = calendarDate.test(value)
  return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, {
    ...dateDisplayOptions,
    ...(dateOnly ? { timeZone: 'UTC' } : includeTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(date)
}

export const formatDate = (value: string, language: string) => displayDate(value, language, false)
export const formatDateTime = (value: string, language: string) => displayDate(value, language, true)
export const localDateKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
