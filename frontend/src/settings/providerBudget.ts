import type { Language } from '../firstVisitLanguage'

export function providerBudgetFormatter(language: Language) {
  return new Intl.NumberFormat(language, { style: 'currency', currency: 'USD', maximumFractionDigits: 20 })
}

function usesDecimalComma(language: Language) {
  return language === 'de' || language === 'fr'
}

export function parseProviderBudget(input: string, language: Language): number | null {
  const amount = input.trim()
  if (amount === '') return null
  const decimal = usesDecimalComma(language) ? amount.replace(',', '.') : amount
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(decimal) ? Number(decimal) : NaN
}

export function providerBudgetInput(budget: number | null, language: Language): string {
  if (budget === null) return ''
  const amount = String(budget)
  return usesDecimalComma(language) ? amount.replace('.', ',') : amount
}
