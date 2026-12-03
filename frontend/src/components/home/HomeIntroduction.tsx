import { useRef, useState } from 'react'
import { useFirstVisitLanguage } from '../../firstVisitLanguage'
import { useModalSurface } from '../motion/useModalSurface'

const title = 'Werkstudent (m/w/d) für Datenanalyse'
const employer = 'Beispielwerk Mobilität'
const requirements = 'Du bist immatrikuliert und hast Grundkenntnisse in SQL oder Python.'
const deadline = '2027-01-15'
const original = `${title} · ${employer}\n\nWir suchen Unterstützung für die Auswertung von Fahrgastzahlen in Berlin. ${requirements}\n\nVergütung: 18 EUR pro Stunde. Bewerbung bis 15. Januar 2027.`

function SamplePosting({ onClose }: { onClose: () => void }) {
  const { t, language } = useFirstVisitLanguage()
  const closeButton = useRef<HTMLButtonElement>(null)
  const { dialog, close } = useModalSurface(closeButton)
  const money = new Intl.NumberFormat(language, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone: 'UTC' })
  return <dialog ref={dialog} className="home-sample" aria-label={t('sampleDialog')}
    onCancel={event => { event.preventDefault(); close(onClose) }}>
    <header>
      <span>{t('example')}</span>
      <button ref={closeButton} type="button" onClick={() => close(onClose)}>{t('close')}</button>
    </header>
    <h2 lang="de">{title}</h2>
    <p lang="de">{employer}</p>
    <dl>
      <div><dt>{t('deadline')}</dt><dd><time dateTime={deadline}>{date.format(new Date(deadline))}</time></dd></div>
      <div><dt>{t('pay')}</dt><dd>{money.format(18)} {t('hourly')}</dd></div>
    </dl>
    <h3>{t('requirements')}</h3>
    <p lang="de">{requirements}</p>
    <h3>{t('original')}</h3>
    <blockquote lang="de">{original}</blockquote>
  </dialog>
}

export function HomeIntroduction({ named, onAddPosting }: { named: boolean; onAddPosting: () => void }) {
  const { t } = useFirstVisitLanguage()
  const [sampleOpen, setSampleOpen] = useState(false)
  const Heading = named ? 'h2' : 'h1'
  return <section className="home-introduction" aria-labelledby="home-introduction-title">
    <Heading id="home-introduction-title">{t('intro')}</Heading>
    <p>{t('introDetail')}</p>
    <div>
      <button type="button" className="button--primary" aria-haspopup="dialog" onClick={() => setSampleOpen(true)}>{t('sample')}</button>
      <button type="button" onClick={onAddPosting}>{t('own')}</button>
    </div>
    {sampleOpen && <SamplePosting onClose={() => setSampleOpen(false)} />}
  </section>
}
