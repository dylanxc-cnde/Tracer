import { useLayoutEffect, useState } from 'react'
import { applicationMaterialsMatchRecord } from '../../home/applicationMaterials'
import type { ApplicationMaterialReference } from '../../home/applicationMaterials'
import { getApplicationMaterials, HomeLibraryChangedError } from '../../home/api/home'
import { useInformationHeight } from '../motion/useInformationHeight'
import { useHomeRecordRead } from './useHomeRecordRead'

export function useApplicationMaterialRead(record: ApplicationMaterialReference, unreadable: string, workspaceFile?: string, wrongFile?: string) {
  const reader = useHomeRecordRead(async signal => {
    const materials = await getApplicationMaterials(record.application_id, signal, workspaceFile).catch(error => {
      if (!wrongFile) throw error
      throw new Error(error instanceof HomeLibraryChangedError ? wrongFile : unreadable)
    })
    if (!applicationMaterialsMatchRecord(materials, record)) throw new Error(unreadable)
    return materials
  }, unreadable)
  const [leaving, setLeaving] = useState<typeof reader.state | null>(null)
  const { frameRef, contentRef, animateHeight } = useInformationHeight()
  const shown = reader.open ? reader.state : leaving

  useLayoutEffect(() => {
    animateHeight()
    if (reader.open || !leaving) return
    // Keep the closed content inert until its frame finishes collapsing.
    const transition = frameRef.current?.getAnimations()[0]
    if (!transition) { setLeaving(null); return }
    let current = true
    function clear() { if (current) setLeaving(null) }
    void transition.finished.then(clear, clear)
    return () => { current = false }
  }, [animateHeight, frameRef, leaving, reader.open, reader.state])

  function close() {
    if (!reader.open) return
    setLeaving(reader.state)
    reader.close()
  }

  function load() {
    setLeaving(null)
    return reader.load()
  }

  return { ...reader, shown, frameRef, contentRef, load, close }
}
