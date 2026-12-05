import { languages, useFirstVisitLanguage } from '../../../../firstVisitLanguage'

const messages = {
  qualification: ['Eligibility', '申请资格', 'Voraussetzungen', 'Admissibilité'],
  capability: ['Abilities', '能力', 'Fähigkeiten', 'Compétences'],
  preference: ['Preferences', '求职偏好', 'Präferenzen', 'Préférences'],
  required: ['Required', '必备', 'Erforderlich', 'Obligatoire'],
  preferred: ['Preferred', '优先考虑', 'Wünschenswert', 'Souhaité'],
  priorityUnknown: ['Priority unknown', '优先级未注明', 'Priorität nicht angegeben', 'Priorité non précisée'],
  met: ['Met', '满足', 'Erfüllt', 'Satisfait'],
  partial: ['Partially met', '部分满足', 'Teilweise erfüllt', 'Partiellement satisfait'],
  missing: ['Confirmed gap', '已确认的差距', 'Bestätigte Lücke', 'Écart confirmé'],
  unknown: ['Unknown', '不明确', 'Unklar', 'Non déterminé'],
  not_applicable: ['Not applicable', '不适用', 'Nicht anwendbar', 'Sans objet'],
  all_of: ['All core items (AND)', '须满足全部核心条件', 'Alle Kernanforderungen', 'Toutes les exigences principales'],
  any_of: ['One core option (OR)', '满足任一核心条件', 'Eine der Kernanforderungen', 'Une des exigences principales'],
  unclearRule: ['Relationship unknown', '条件关系未注明', 'Verhältnis der Anforderungen unklar', 'Lien entre les exigences inconnu'],
  examples: ['Examples do not decide the group result.', '示例仅供参考。', 'Beispiele dienen zur Orientierung.', 'Les exemples sont indicatifs.'],
  unavailableEvidence: ['Evidence unavailable in this snapshot', '此评估中的依据已不可用', 'Nachweis in dieser Bewertung nicht verfügbar', 'Justificatif indisponible dans cette évaluation'],
  absentFact: ['Not stated', '未注明', 'Nicht angegeben', 'Non précisé'],
  absentPreference: ['No confirmed Goal constraint', '暂无已确认的求职偏好', 'Keine bestätigte Präferenz', 'Aucune préférence confirmée'],
  work_type: ['Type of work', '工作类型', 'Tätigkeitsart', 'Type de travail'],
  location: ['Location', '工作地点', 'Arbeitsort', 'Lieu de travail'],
  office: ['Work mode', '工作方式', 'Arbeitsform', 'Mode de travail'],
  hours: ['Working hours', '工时', 'Arbeitszeit', 'Horaires'],
  salary: ['Pay', '薪酬', 'Vergütung', 'Rémunération'],
  availability: ['Availability', '可入职时间', 'Verfügbarkeit', 'Disponibilité'],
  applicantEligibility: ['Applicant eligibility', '申请资格', 'Bewerbungsvoraussetzungen', 'Conditions d’admissibilité'],
  unstatedEligibility: ['Eligibility not stated', '未注明申请资格', 'Voraussetzungen nicht angegeben', 'Conditions d’admissibilité non précisées'],
  capabilityRequirements: ['Capability requirements', '能力要求', 'Anforderungen an Fähigkeiten', 'Compétences requises'],
  unstatedRequirements: ['Requirements not stated', '未注明能力要求', 'Anforderungen nicht angegeben', 'Compétences requises non précisées'],
  searchConstraints: ['Search constraints', '求职条件', 'Suchkriterien', 'Critères de recherche'],
  unconfirmedConstraints: ['No search constraints confirmed', '暂无已确认的求职条件', 'Keine bestätigten Suchkriterien', 'Aucun critère de recherche confirmé'],
  source: ['Posting source context (snapshot)', '评估采用的招聘原文', 'Anzeigentext zum Zeitpunkt der Bewertung', 'Texte de l’annonce au moment de l’évaluation'],
  example: ['{0} (example)', '{0}（示例）', '{0} (Beispiel)', '{0} (exemple)'],
  savedPay: ['Saved compensation: {0}', '已保存的薪酬：{0}', 'Gespeicherte Vergütung: {0}', 'Rémunération enregistrée : {0}'],
  postingFacts: ['Posting facts: {0}', '招聘信息：{0}', 'Angaben in der Anzeige: {0}', 'Informations de l’annonce : {0}'],
  unavailablePosting: ['Posting information missing. This cannot be confirmed as satisfied or a gap.', '招聘信息不足，暂时无法判断是否满足该条件。', 'In der Anzeige fehlen Angaben zu dieser Anforderung.', 'L’annonce ne fournit pas assez d’informations pour vérifier cette exigence.'],
  confirmedJudgment: ['User-confirmed judgment', '已确认的判断', 'Bestätigte Bewertung', 'Appréciation confirmée'],
  unconfirmedJudgment: ['Not yet confirmed', '尚未确认', 'Noch nicht bestätigt', 'À confirmer'],
  noLinkedEvidence: ['No linked confirmed evidence.', '尚无已确认的依据。', 'Keine bestätigten Nachweise verknüpft.', 'Aucun justificatif confirmé associé.'],
  editJudgment: ['Confirm or correct {0}', '确认或更正「{0}」', '{0} bestätigen oder korrigieren', 'Confirmer ou corriger « {0} »'],
  fromSource: ['From source', '来自招聘信息', 'Aus der Stellenanzeige', 'Issu de l’annonce'],
  fromUser: ['Entered or corrected by user', '已手动填写或更正', 'Manuell eingetragen oder korrigiert', 'Saisi ou corrigé manuellement'],
  originUnknown: ['Origin unavailable', '来源未注明', 'Herkunft nicht angegeben', 'Origine non précisée'],
} as const

export type MatchEvidenceCopy = (key: keyof typeof messages, value?: string) => string

export function useMatchEvidenceCopy() {
  const { language } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  const copy: MatchEvidenceCopy = (key, value) => messages[key][index].replace('{0}', () => value ?? '{0}')
  return { copy, language }
}

export function matchGroupName(group: { dimension: string; label: string }, copy: MatchEvidenceCopy) {
  if (group.dimension === 'qualification' && group.label === 'Applicant eligibility') return copy('applicantEligibility')
  if (group.dimension === 'capability' && group.label === 'Capability requirements') return copy('capabilityRequirements')
  if (group.dimension === 'preference') {
    switch (group.label) {
      case 'work_type':
      case 'location':
      case 'office':
      case 'hours':
      case 'salary':
      case 'availability':
        return copy(group.label)
      case 'Search constraints':
        return copy('searchConstraints')
    }
  }
  return group.label
}
