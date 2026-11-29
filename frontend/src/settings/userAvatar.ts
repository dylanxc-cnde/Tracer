const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const visibleCharacter = /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}\p{P}\p{S}]/u

export function normalizeVisibleText(value: string | null | undefined): string | null {
  const text = value?.trim()
  return text && visibleCharacter.test(text) ? text : null
}

export function firstVisibleGrapheme(value: string | null | undefined): string | null {
  for (const { segment } of graphemes.segment(value ?? '')) {
    if (visibleCharacter.test(segment)) return segment
  }
  return null
}

export function isAvatarCharacter(value: string): boolean {
  return visibleCharacter.test(value) && [...value].length <= 32 &&
    [...graphemes.segment(value)].length === 1
}
