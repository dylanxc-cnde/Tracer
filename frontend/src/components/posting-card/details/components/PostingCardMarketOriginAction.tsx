import { useId, useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'
import { getMarketCardOrigin, MarketCardOriginWorkspaceError } from '../../../../market/observationCardOrigin'
import type { MarketCardOrigin } from '../../../../market/observationCardOrigin'
import './PostingCardMarketOriginAction.css'
import { useCardDetailCopy } from '../cardDetailCopy'

type ReadState = 'idle' | 'loading' | 'retrying' | 'failed' | 'unavailable' | 'workspace'

export function PostingCardMarketOriginAction({ cardKey, expectedWorkspaceFile, request, onOpen }: {
  cardKey: string
  expectedWorkspaceFile?: string
  request: RefObject<AbortController | null>
  onOpen: (origin: MarketCardOrigin, trigger: HTMLButtonElement) => void
}) {
  const { copy } = useCardDetailCopy()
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
      origin = await getMarketCardOrigin(cardKey, controller.signal, expectedWorkspaceFile)
    } catch (error) {
      if (isCurrent()) {
        request.current = null
        setRead(error instanceof MarketCardOriginWorkspaceError ? 'workspace' : 'failed')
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
    : read === 'workspace' ? 'Could not verify the original workspace. Reopen it and try again.'
    : read === 'unavailable' ? 'No current Market observation is linked to this Card.' : null

  return <>
    <button className="posting-card-market-origin__action" type="button" aria-disabled={pending}
      aria-describedby={message ? messageId : undefined} onClick={event => void handleRead(event.currentTarget)}>
      {copy(read === 'idle' || read === 'loading' ? 'openMarketListing' : 'retryMarketListing')}
    </button>
    {message && <p className="posting-card-market-origin__status" id={messageId}
      role={read === 'failed' || read === 'workspace' ? 'alert' : 'status'}>{message}</p>}
  </>
}
