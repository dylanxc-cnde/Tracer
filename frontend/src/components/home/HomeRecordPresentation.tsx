import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { HomeOverview } from '../../home/types/home'
import { useInformationHeight } from '../motion/useInformationHeight'

function recordIds(data: HomeOverview) {
  return new Set([
    ...[...data.today.tasks, ...data.today.completed_tasks, ...data.upcoming.tasks].map(task => `task:${task.task_id}`),
    ...[...data.today.events, ...data.upcoming.events].map(({ event }) => `event:${event.event_id}`),
    ...data.applications.map(({ record }) => `application:${record.application_id}`),
    ...data.recent_jobs.map(({ card }) => `card:${card.card_key}`),
  ])
}

const recordSelector = '[data-home-record]'
const arrivalAnimation = 'home-record-arrival'

export function HomeRecordPresentation({ data, skipIntro, children }: { data: HomeOverview; skipIntro: boolean; children: ReactNode }) {
  const [motionPreference] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)'))
  const [hasEntered, setHasEntered] = useState(() => skipIntro || motionPreference.matches)
  const seenRecords = useRef<Set<string> | null>(null)
  const resizeAfterAddition = useRef(false)
  const { frameRef, contentRef } = useInformationHeight(() => {
    const shouldAnimate = resizeAfterAddition.current
    resizeAfterAddition.current = false
    return shouldAnimate
  })

  useLayoutEffect(() => {
    function handleMotionPreference() {
      if (!motionPreference.matches) return
      setHasEntered(true)
      for (const animation of contentRef.current?.getAnimations({ subtree: true }) ?? []) {
        if (animation.id === arrivalAnimation) animation.cancel()
      }
    }
    motionPreference.addEventListener('change', handleMotionPreference)
    return () => motionPreference.removeEventListener('change', handleMotionPreference)
  }, [motionPreference, contentRef])

  useLayoutEffect(() => {
    const ids = recordIds(data)
    const seen = seenRecords.current
    if (!seen) { seenRecords.current = ids; return }
    const newIds = new Set([...ids].filter(id => !seen.has(id)))
    for (const id of newIds) seen.add(id)
    const content = contentRef.current
    if (!content || !hasEntered || !newIds.size || motionPreference.matches) return

    const arrivals = [...content.querySelectorAll<HTMLElement>(recordSelector)].filter(record =>
      newIds.has(record.dataset.homeRecord ?? '') && !record.closest('details:not([open]), [hidden], [inert]') && record.getClientRects().length > 0)
    if (!arrivals.length) return

    resizeAfterAddition.current = true
    const style = getComputedStyle(content)
    const duration = Number(style.getPropertyValue('--motion-information-ms'))
    const easing = style.getPropertyValue('--motion-enter-ease').trim()
    for (const [index, record] of arrivals.entries()) {
      if (record.contains(document.activeElement)) continue
      const animation = record.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }], {
        duration, delay: 20 * Math.min(index, 4), easing, fill: 'backwards',
      })
      animation.id = arrivalAnimation
    }

    // A same-height change delivers no resize. Disarm before unrelated edits can grow the frame.
    let expiration = requestAnimationFrame(() => {
      expiration = requestAnimationFrame(() => { resizeAfterAddition.current = false })
    })
    return () => { cancelAnimationFrame(expiration); resizeAfterAddition.current = false }
  }, [data, hasEntered, contentRef, motionPreference])

  return <div className="home-page__records-entry" data-arriving={!hasEntered || undefined}
    onAnimationEnd={event => { if (event.target === event.currentTarget) setHasEntered(true) }}
    onFocusCapture={event => {
      if (!hasEntered) setHasEntered(true)
      const record = event.target.closest(recordSelector)
      record?.getAnimations().find(animation => animation.id === arrivalAnimation)?.finish()
    }}>
    <div className="home-page__records-frame information-height" ref={frameRef}>
      <div className="home-page__records-flow" ref={contentRef}>{children}</div>
    </div>
  </div>
}
