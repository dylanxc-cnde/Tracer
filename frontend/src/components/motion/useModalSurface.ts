import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'

export function useModalSurface(initialFocus?: RefObject<HTMLElement | null> | 'dialog') {
  const dialog = useRef<HTMLDialogElement>(null)
  const focusOnOpen = useEffectEvent((element: HTMLDialogElement) => {
    const target = initialFocus === 'dialog' ? element : initialFocus?.current
    target?.focus({ preventScroll: true })
  })

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (!element.open) element.showModal()
    focusOnOpen(element)
    return () => element.close()
  }, [])

  function close(finish: () => void, onStart?: () => void) {
    const element = dialog.current
    if (!element?.open || element.inert) return
    element.inert = true
    onStart?.()

    function complete() {
      if (!element || dialog.current !== element) return
      // Repeated Escape can close the native dialog before its exit settles.
      if (element.open) element.close()
      finish()
    }

    // Wait for the surface and its backdrop, without waiting for content motion.
    const animations = element.getAnimations()
    if (animations.length) void Promise.allSettled(animations.map(animation => animation.finished)).then(complete)
    else complete()
  }

  return { dialog, close }
}
