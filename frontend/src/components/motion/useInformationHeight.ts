import { useEffectEvent, useLayoutEffect, useRef } from 'react'

export function useInformationHeight(shouldAnimate?: () => boolean) {
  const frameRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const canAnimate = useEffectEvent(() => shouldAnimate?.() ?? true)

  useLayoutEffect(() => {
    const frame = frameRef.current
    const content = contentRef.current
    if (!frame || !content) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let previousHeight = content.getBoundingClientRect().height
    let animation: Animation | null = null

    const observer = new ResizeObserver(() => {
      const nextHeight = content.getBoundingClientRect().height
      if (Math.abs(nextHeight - previousHeight) < 0.5) return
      const from = animation?.playState === 'running' ? frame.getBoundingClientRect().height : previousHeight
      previousHeight = nextHeight
      animation?.cancel()
      if (reducedMotion.matches || frame.closest('[inert]') || !canAnimate()) return
      const style = getComputedStyle(frame)
      animation = frame.animate([{ height: `${from}px`, overflow: 'clip' }, { height: `${nextHeight}px`, overflow: 'clip' }], {
        duration: Number(style.getPropertyValue('--motion-information-ms')),
        easing: style.getPropertyValue('--motion-standard').trim(),
      })
    })
    function syncPreference() { if (reducedMotion.matches) animation?.cancel() }

    observer.observe(content)
    reducedMotion.addEventListener('change', syncPreference)
    return () => {
      observer.disconnect()
      reducedMotion.removeEventListener('change', syncPreference)
      animation?.cancel()
    }
  }, [])

  return { frameRef, contentRef }
}
