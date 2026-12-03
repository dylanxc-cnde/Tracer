import type { useRecordWrite } from './useRecordWrite'
import { useFirstVisitLanguage } from '../../firstVisitLanguage'

type WriteFeedbackState = Pick<ReturnType<typeof useRecordWrite>, 'check' | 'pending' | 'uncertain' | 'error' | 'message'>

export function WriteFeedback({ write, onCheckStart }: { write: WriteFeedbackState; onCheckStart?: () => void }) {
  const { t } = useFirstVisitLanguage()
  return <div className="home-page__write-feedback">
    {write.error && <p role="alert">{write.error}</p>}
    {write.message && <p role="status" className={write.message === 'Saved.' ? 'home-page__visually-hidden' : undefined}>
      {write.message === 'Saved.' ? t('savedStatus') : write.message}
    </p>}
    {write.uncertain && <button type="button" className="home-page__record-action" disabled={write.pending} onClick={() => { onCheckStart?.(); void write.check() }}>Refresh to check</button>}
  </div>
}
