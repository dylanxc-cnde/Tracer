import { useId, useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'
import { getMarketCardOrigin } from '../../../../market/observationCardOrigin'
import type { MarketCardOrigin } from '../../../../market/observationCardOrigin'
import './PostingCardMarketOriginAction.css'

type ReadState = 'idle' | 'loading' | 'retrying' | 'failed' | 'unavailable'

export function PostingCardMarketOriginAction({ cardKey, request, onOpen }: {
  cardKey: string
  request: RefObject<AbortController | null>
  onOpen: (origin: MarketCardOrigin, trigger: HTMLButtonElement) => void
}) {
  const [read, setRead] = useState<ReadState>('idle')
  const messageId = useId()
  const pending = read === 'loading' || read === 'retrying'

  useLayoutEffect(() => () => {
    request.current?.abort()
    request.current = null
  }, [request])

  async function handleRead(trigger: HTMLButtonElement) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setRead(read === 'idle' ? 'loading' : 'retrying')

    function isCurrent() {
      const dialog = trigger.closest('dialog')
      return request.current === controller && !controller.signal.aborted && trigger.isConnected && dialog?.open && !dialog.inert
    }

    let origin: MarketCardOrigin | null
    try {
      origin = await getMarketCardOrigin(cardKey, controller.signal)
    } catch {
      if (isCurrent()) {
        request.current = null
        setRead('failed')
      }
      return
    }

    if (!isCurrent()) return
    request.current = null
    if (origin) onOpen(origin, trigger)
    else setRead('unavailable')
  }

  const message = pending ? 'Checking the Market observation…'
    : read === 'failed' ? 'Could not verify the Market observation. Try again.'
    : read === 'unavailable' ? 'No current Market observation is linked to this Card.' : null

  return <>
    <button className="posting-card-market-origin__action" type="button" aria-disabled={pending}
      aria-describedby={message ? messageId : undefined} onClick={event => void handleRead(event.currentTarget)}>
      {read === 'idle' || read === 'loading' ? 'Open Market observation' : 'Retry Market observation'}
    </button>
    {message && <p className="posting-card-market-origin__status" id={messageId} role={read === 'failed' ? 'alert' : 'status'}>{message}</p>}
  </>
}
