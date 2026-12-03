import { useFirstVisitLanguage } from '../../../../firstVisitLanguage'
import { formatDate, localDateKey } from '../../../../presentation'

const passed = { en: 'Passed', 'zh-CN': '已截止', de: 'Abgelaufen', fr: 'Échue' }

export function PostingCardDeadline({ value }: { value: string }) {
  const { language } = useFirstVisitLanguage()
  return <>
    {value < localDateKey(new Date()) && `${passed[language]} · `}
    <time dateTime={value}>{formatDate(value, language)}</time>
  </>
}
