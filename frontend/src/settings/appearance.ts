export const appearanceOptions = ['system', 'light', 'dark'] as const
export type Appearance = typeof appearanceOptions[number]

const storageKey = 'tracer-appearance'

export function readAppearance(): Appearance {
  const saved = localStorage.getItem(storageKey)
  return appearanceOptions.find(option => option === saved) ?? 'system'
}

export function applyAppearance(appearance: Appearance) {
  document.documentElement.dataset.appearance = appearance
}

export function saveAppearance(appearance: Appearance) {
  applyAppearance(appearance)
  localStorage.setItem(storageKey, appearance)
}
