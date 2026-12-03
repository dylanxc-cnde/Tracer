import { languages, type Language } from '../../../firstVisitLanguage'
import type { MatchGroup, MatchTarget } from '../../../profile/types/profileMatch'
import type {
  CompensationEntry,
  Requirement,
  WeeklyHours,
} from '../../../postings/types/postingDetails'

export function visiblePostingText(value: string | null | undefined): string | null {
  return value != null && /[^\s\p{Default_Ignorable_Code_Point}]/u.test(value) ? value : null
}

export function matchTargetLabel(group: MatchGroup, target: MatchTarget): string {
  return group.dimension === 'qualification' && group.label === 'Applicant eligibility' &&
    !target.posting_available && !visiblePostingText(target.label) ? 'Eligibility not stated' : target.label
}

export function formatEnumValue(value: string) {
  return value
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

const cardFacts = {
  onsite: ['Onsite', '现场办公', 'Vor Ort', 'Sur site'],
  hybrid: ['Hybrid', '混合办公', 'Hybrid', 'Hybride'],
  remote: ['Remote', '远程办公', 'Remote', 'À distance'],
  field_based: ['Field Based', '外勤', 'Außendienst', 'Sur le terrain'],
  full_time: ['Full Time', '全职', 'Vollzeit', 'Temps plein'],
  part_time: ['Part Time', '兼职', 'Teilzeit', 'Temps partiel'],
  either: ['Full time / Part time', '全职或兼职', 'Vollzeit oder Teilzeit', 'Temps plein ou partiel'],
  internship: ['Internship', '实习', 'Praktikum', 'Stage'],
  working_student: ['Working Student', '在读学生兼职', 'Werkstudium', 'Emploi étudiant'],
  student_assistant: ['Student Assistant', '学生助理', 'Studentische Hilfskraft', 'Assistant étudiant'],
  thesis: ['Thesis', '毕业论文', 'Abschlussarbeit', 'Mémoire de fin d’études'],
  regular_employment: ['Regular Employment', '正式就业', 'Reguläre Beschäftigung', 'Emploi ordinaire'],
  apprenticeship: ['Apprenticeship', '学徒培训', 'Ausbildung', 'Apprentissage'],
  graduate: ['Graduate', '毕业生岗位', 'Berufseinstieg', 'Poste pour jeune diplômé'],
  permanent: ['Permanent', '无固定期限', 'Unbefristet', 'À durée indéterminée'],
  fixed_term: ['Fixed Term', '固定期限', 'Befristet', 'À durée déterminée'],
  temporary: ['Temporary', '临时', 'Vorübergehend', 'Temporaire'],
  freelance: ['Freelance', '自由职业', 'Freiberuflich', 'Indépendant'],
  portal: ['Portal', '申请平台', 'Bewerbungsportal', 'Portail'],
  email: ['Email', '电子邮件', 'E-Mail', 'E-mail'],
  postal: ['Postal', '邮寄', 'Postweg', 'Voie postale'],
  other: ['Other', '其他', 'Sonstiges', 'Autre'],
  base_salary: ['Base salary', '基本薪酬', 'Grundgehalt', 'Salaire de base'],
  bonus: ['Bonus', '奖金', 'Bonus', 'Prime'],
  allowance: ['Allowance', '津贴', 'Zulage', 'Indemnité'],
  hour: ['per hour', '每小时', 'pro Stunde', 'par heure'],
  week: ['per week', '每周', 'pro Woche', 'par semaine'],
  month: ['per month', '每月', 'pro Monat', 'par mois'],
  year: ['per year', '每年', 'pro Jahr', 'par an'],
  one_time: ['one-time', '一次性', 'einmalig', 'versement unique'],
  gross: ['gross', '税前', 'brutto', 'brut'],
  net: ['net', '税后', 'netto', 'net'],
  unknown: ['Unknown', '未知', 'Unbekannt', 'Non précisé'],
  unspecified: ['Not specified', '未注明', 'Nicht angegeben', 'Non précisé'],
} as const

export function formatCardFact(value: keyof typeof cardFacts, language: Language) {
  return cardFacts[value][languages.indexOf(language)]
}

export function formatCardPayAmount(value: number, language: Language) {
  return language === 'en' ? String(value) : new Intl.NumberFormat(language, { maximumFractionDigits: 20 }).format(value)
}

export function formatAddressPreview(address: string | null): string | null {
  const text = address?.trim().replace(/\s+/g, ' ') ?? ''
  if (text.length === 0) {
    return null
  }

  // Shorten only the preview; do not try to extract a city from free text.
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

export function formatWeeklyHours(weeklyHours: WeeklyHours, language: Language = 'en') {
  const { minimum, maximum } = weeklyHours
  if (weeklyHours.origin === 'source' && (minimum ?? 0) === 0 && (maximum ?? 0) === 0) return null
  const [unit, from, upTo] = {
    en: ['hours/week', 'From', 'Up to'], 'zh-CN': ['小时/周', '至少', '最多'],
    de: ['Std./Woche', 'Ab', 'Bis zu'], fr: ['h/semaine', 'À partir de', 'Jusqu’à'],
  }[language]
  const number = new Intl.NumberFormat(language)

  if (minimum !== null && maximum !== null) {
    return minimum === maximum
      ? `${number.format(minimum)} ${language === 'en' && minimum === 1 ? 'hour/week' : unit}`
      : `${number.format(minimum)}–${number.format(maximum)} ${unit}`
  }

  if (minimum !== null) {
    return `${from} ${number.format(minimum)} ${language === 'en' && minimum === 1 ? 'hour/week' : unit}`
  }

  if (maximum !== null) {
    return `${upTo} ${number.format(maximum)} ${language === 'en' && maximum === 1 ? 'hour/week' : unit}`
  }

  return null
}

export function formatCompensationEntry(entry: CompensationEntry, language: Language = 'en') {
  const [from, upTo] = {
    en: ['From', 'Up to'], 'zh-CN': ['至少', '最多'], de: ['Ab', 'Bis zu'], fr: ['À partir de', 'Jusqu’à'],
  }[language]
  let amount: string

  if (entry.minimum_amount !== null && entry.maximum_amount !== null) {
    amount =
      entry.minimum_amount === entry.maximum_amount
        ? formatCardPayAmount(entry.minimum_amount, language)
        : `${formatCardPayAmount(entry.minimum_amount, language)}–${formatCardPayAmount(entry.maximum_amount, language)}`
  } else if (entry.minimum_amount !== null) {
    amount = `${from} ${formatCardPayAmount(entry.minimum_amount, language)}`
  } else if (entry.maximum_amount !== null) {
    amount = `${upTo} ${formatCardPayAmount(entry.maximum_amount, language)}`
  } else {
    return null
  }

  const compensation = [
    amount,
    entry.currency,
    entry.period === null ? null : formatCardFact(entry.period, language),
    entry.pay_basis === 'unknown' ? null : formatCardFact(entry.pay_basis, language),
  ]
    .filter((part): part is string => part !== null)
    .join(' ')

  if (entry.applicable_groups.length === 0) {
    return compensation
  }

  return `${entry.applicable_groups.join(', ')}: ${compensation}`
}

export function formatCompensationOrigin(origin: CompensationEntry['origin'] | undefined) {
  if (origin === 'source') return 'From source'
  if (origin === 'user_defined') return 'Entered or corrected by user'
  return 'Origin unavailable'
}

export function formatRequirementItemRuleLabel(
  itemRule: Requirement['item_rule'],
) {
  if (itemRule === 'any_of') {
    return 'Choose any one'
  }

  if (itemRule === 'all_of') {
    return 'All required together'
  }

  return 'Combination unclear'
}
