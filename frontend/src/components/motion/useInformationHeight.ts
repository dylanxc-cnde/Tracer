import { useCallback, useLayoutEffect, useRef } from 'react'

export function useInformationHeight(animateResizes = true) {
  const frameRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const measure = useRef<((animate: boolean) => void) | null>(null)
  const animateHeight = useCallback(() => measure.current?.(true), [])

  useLayoutEffect(() => {
    const frame = frameRef.current
    const content = contentRef.current
    if (!frame || !content) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let previousHeight = content.getBoundingClientRect().height
    let animation: Animation | null = null
    let pendingResize: number | null = null

    const syncHeight = (animate: boolean) => {
      const nextHeight = content.getBoundingClientRect().height
      if (Math.abs(nextHeight - previousHeight) < 0.5) return
      const from = animation?.playState === 'running' ? frame.getBoundingClientRect().height : previousHeight
      previousHeight = nextHeight
      animation?.cancel()
      if (!animate || reducedMotion.matches || frame.closest('[inert]')) return
      const style = getComputedStyle(frame)
      animation = frame.animate([{ height: `${from}px`, overflow: 'clip' }, { height: `${nextHeight}px`, overflow: 'clip' }], {
        duration: Number(style.getPropertyValue('--motion-information-ms')),
        easing: style.getPropertyValue('--motion-standard').trim(),
      })
    }
    function syncPreference() { if (reducedMotion.matches) animation?.cancel() }

    measure.current = syncHeight
    const observer = new ResizeObserver(() => {
      if (animateResizes || animation?.playState !== 'running') {
        syncHeight(animateResizes)
      } else if (pendingResize === null) {
        // Cancelling an in-flow animation during resize delivery can resize an ancestor again.
        pendingResize = requestAnimationFrame(() => {
          pendingResize = null
          syncHeight(false)
        })
      }
    })
    observer.observe(content)
    reducedMotion.addEventListener('change', syncPreference)
    return () => {
      observer.disconnect()
      if (pendingResize !== null) cancelAnimationFrame(pendingResize)
      measure.current = null
      reducedMotion.removeEventListener('change', syncPreference)
      animation?.cancel()
    }
  }, [animateResizes])

  return { frameRef, contentRef, animateHeight }
}
