import './HomeGreeting.css'
import { useFirstVisitLanguage } from '../../firstVisitLanguage'

type HomeGreetingProps = {
  hour: number
  displayName: string | null
}

export function HomeGreeting({ hour, displayName }: HomeGreetingProps) {
  const { t, language } = useFirstVisitLanguage()
  const greeting = t(hour < 5 || hour >= 18 ? 'evening' : hour < 12 ? 'morning' : 'afternoon')
  const text = !displayName ? greeting : language === 'zh-CN' ? `${greeting}，${displayName}。` : `${greeting}, ${displayName}.`

  return <h1 className="home-greeting" id="home-greeting-title">{text}</h1>
}
