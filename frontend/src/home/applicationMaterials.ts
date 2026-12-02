import type { ApplicationMaterials, ApplicationRecord } from './types/home'

export const applicationMaterialTextLimit = 20_000

export type ApplicationMaterialDraft = {
  cvVersion: string
  coverLetterVersion: string
  cvText: string
  coverLetterText: string
}

export type ApplicationMaterialErrors = Partial<Record<keyof ApplicationMaterialDraft, string>>
export type ApplicationMaterialReference = Pick<ApplicationRecord, 'application_id' | 'cv_version' | 'cover_letter_version'> & {
  has_cv_text?: boolean
  has_cover_letter_text?: boolean
}

const visible = (text: string) => /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(text)

export function hasVisibleApplicationMaterialText(text: string): boolean {
  return /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\u2800]/u.test(text)
}

export function materialVersion(text: string): string | null {
  const trimmed = text.replace(/^[\s\p{White_Space}]+|[\s\p{White_Space}]+$/gu, '')
  return visible(trimmed) ? trimmed : null
}

function materialText(text: string): string | null {
  const normalized = text.replace(/\r\n?/g, '\n')
  for (const character of normalized) {
    const code = character.charCodeAt(0)
    // Python treats the information separators as whitespace too.
    if ((code < 28 || code > 31) && !/\p{White_Space}/u.test(character)) return normalized
  }
  return null
}

function tooLong(text: string): boolean {
  return text.length > applicationMaterialTextLimit && Array.from(text).length > applicationMaterialTextLimit
}

export function isSavedMaterialText(value: unknown): value is string | null {
  // Older receipts can contain invisible text, and still need exact readback.
  return value === null || (typeof value === 'string' && materialText(value) === value && !tooLong(value))
}

export function prepareApplicationMaterials(draft: ApplicationMaterialDraft) {
  const cvVersion = materialVersion(draft.cvVersion)
  const coverLetterVersion = materialVersion(draft.coverLetterVersion)
  const cvText = materialText(draft.cvText)
  const coverLetterText = materialText(draft.coverLetterText)
  const errors: ApplicationMaterialErrors = {}
  if (cvText !== null) {
    if (tooLong(cvText)) errors.cvText = 'CV text must be 20,000 characters or fewer.'
    else if (!hasVisibleApplicationMaterialText(cvText)) errors.cvText = 'Enter visible CV text or leave this field blank.'
    else if (cvVersion === null) errors.cvVersion = 'Enter the CV version for this text.'
  }
  if (coverLetterText !== null) {
    if (tooLong(coverLetterText)) errors.coverLetterText = 'Cover letter text must be 20,000 characters or fewer.'
    else if (!hasVisibleApplicationMaterialText(coverLetterText)) errors.coverLetterText = 'Enter visible cover letter text or leave this field blank.'
    else if (coverLetterVersion === null) errors.coverLetterVersion = 'Enter the cover letter version for this text.'
  }
  return { cvVersion, coverLetterVersion, cvText, coverLetterText, errors }
}

export function applicationMaterialsMatchRecord(materials: ApplicationMaterials, record: ApplicationMaterialReference): boolean {
  return materials.application_id === record.application_id &&
    materials.cv_version === (record.cv_version ?? null) &&
    materials.cover_letter_version === (record.cover_letter_version ?? null) &&
    (materials.cv_text !== null) === (record.has_cv_text === true) &&
    (materials.cover_letter_text !== null) === (record.has_cover_letter_text === true)
}
