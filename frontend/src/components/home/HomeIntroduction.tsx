import { useRef, useState } from 'react'
import { useFirstVisitLanguage } from '../../firstVisitLanguage'
import { useModalSurface } from '../motion/useModalSurface'
import { usePostingImportSession } from '../../postings/context/usePostingImportSession'
import { formatDate } from '../../presentation'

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
  return <dialog ref={dialog} className="home-sample" aria-label={t('sampleDialog')}
    onCancel={event => { event.preventDefault(); close(onClose) }}>
    <header>
      <span>{t('example')}</span>
      <button ref={closeButton} type="button" onClick={() => close(onClose)}>{t('close')}</button>
    </header>
    <h2 lang="de">{title}</h2>
    <p lang="de">{employer}</p>
    <dl>
      <div><dt>{t('deadline')}</dt><dd><time dateTime={deadline}>{formatDate(deadline, language)}</time></dd></div>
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
  const { sourceKind, sourceValue, updatePostingSource, isCardCreationUncertain } = usePostingImportSession()
  const Heading = named ? 'h2' : 'h1'
  return <section className="home-introduction" aria-labelledby="home-introduction-title">
    {!named && <Heading id="home-introduction-title">{t('home')}</Heading>}
    <div className="home-introduction__panels">
      <article>
        <span>{t('example')}</span>
        <h2 id={named ? 'home-introduction-title' : undefined}>{t('intro')}</h2>
        <p>{t('introDetail')}</p>
        <p className="home-introduction__sample"><strong lang="de">{title}</strong><span lang="de">{employer}</span></p>
        <button type="button" className="home-introduction__primary" aria-haspopup="dialog" onClick={() => setSampleOpen(true)}>{t('sample')}</button>
      </article>
      <article>
        <h2>{t('own')}</h2>
        {sourceKind === 'text' && !isCardCreationUncertain && <label>
          {t('postingText')}
          <textarea value={sourceValue} placeholder={t('pasteText')} rows={2} onChange={event => updatePostingSource(event.target.value)} />
        </label>}
        <button type="button" onClick={onAddPosting}>{t('import')}</button>
      </article>
    </div>
    {sampleOpen && <SamplePosting onClose={() => setSampleOpen(false)} />}
  </section>
}
