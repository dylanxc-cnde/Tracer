import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

type Read<T> = { kind: 'closed' | 'loading' } | { kind: 'ready'; value: T } | { kind: 'error'; message: string; cause: unknown }

export function useHomeRecordRead<T>(read: (signal: AbortSignal) => Promise<T>, fallback: string) {
  const [state, setState] = useState<Read<T>>({ kind: 'closed' })
  const request = useRef<AbortController | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const panelId = useId()
  const open = state.kind !== 'closed'

  useEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => { if (open) heading.current?.focus() }, [open])

  async function load() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    heading.current?.focus()
    setState({ kind: 'loading' })
    try {
      const value = await read(controller.signal)
      if (!controller.signal.aborted) setState({ kind: 'ready', value })
    } catch (error) {
      if (!controller.signal.aborted) setState({ kind: 'error', message: error instanceof Error ? error.message : fallback, cause: error })
    } finally {
      if (request.current === controller) request.current = null
    }
  }

  function close() {
    request.current?.abort()
    request.current = null
    setState({ kind: 'closed' })
    opener.current?.focus({ preventScroll: true })
  }

  return { state, open, opener, heading, panelId, load, close }
}
