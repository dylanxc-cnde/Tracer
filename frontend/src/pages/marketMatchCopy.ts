import { languages, useFirstVisitLanguage } from '../firstVisitLanguage'

const messages = {
  title: ['Saved match comparison', '已保存匹配对比', 'Vergleich gespeicherter Bewertungen', 'Comparaison des évaluations enregistrées'],
  close: ['Close comparison', '关闭对比', 'Vergleich schließen', 'Fermer la comparaison'],
  reference: ['Reference job', '对照岗位', 'Vergleichsbasis', 'Offre de référence'],
  related: ['Related job', '相似岗位', 'Ähnliche Stelle', 'Offre similaire'],
  selected: ['Selected job', '选中的岗位', 'Ausgewählte Stelle', 'Offre sélectionnée'],
  loading: ['Loading saved match…', '正在加载已保存的匹配…', 'Gespeicherte Bewertung wird geladen…', 'Chargement de l’évaluation enregistrée…'],
  readFailed: ['Could not load this saved match.', '暂时无法加载这份匹配评估。', 'Diese Bewertung konnte nicht geladen werden.', 'Impossible de charger cette évaluation.'],
  originalFile: ['Open the data file that contains this review, then retry.', '请打开包含此评估的数据文件，再重试。', 'Öffne die Datendatei mit dieser Bewertung und versuche es erneut.', 'Ouvrez le fichier contenant cette évaluation, puis réessayez.'],
  retry: ['Retry saved match', '重新加载匹配评估', 'Bewertung erneut laden', 'Recharger l’évaluation'],
  empty: ['No saved match review for this job.', '这个岗位还没有已保存的匹配评估。', 'Für diese Stelle gibt es noch keine gespeicherte Bewertung.', 'Cette offre n’a pas encore d’évaluation enregistrée.'],
  reviewVersion: ['Review {0}, saved revision {1}', '第 {0} 次评估，已保存版本 {1}', 'Bewertung {0}, gespeicherte Fassung {1}', 'Évaluation {0}, version enregistrée {1}'],
  needsReview: ['Review this match again.', '请重新评估这个岗位。', 'Prüfe die Passung dieser Stelle erneut.', 'Réévaluez la correspondance de cette offre.'],
  needsReviewBecause: ['Review this match again. Changes: {0}.', '请重新评估这个岗位。发生变化的内容：{0}。', 'Prüfe die Passung erneut. Geändert: {0}.', 'Réévaluez cette offre. Changements : {0}.'],
  posting: ['job posting', '招聘信息', 'Stellenanzeige', 'annonce'],
  profile: ['your profile', '个人资料', 'dein Profil', 'votre profil'],
  goal: ['your preferences', '求职偏好', 'deine Präferenzen', 'vos préférences'],
  rules: ['assessment criteria', '评估标准', 'Bewertungskriterien', 'critères d’évaluation'],
  card_missing: ['saved job', '已收藏岗位', 'gespeicherte Stelle', 'offre enregistrée'],
  coverage: ['{0} still unknown · {1} of {2} judgments linked to confirmed evidence', '还有 {0} 项不明确 · {2} 项判断中有 {1} 项附有已确认的依据', '{0} noch unklar · {1} von {2} Bewertungen mit bestätigten Nachweisen', '{0} encore inconnus · {1} avis sur {2} liés à des éléments confirmés'],
  gaps: ['Gaps and conflicts', '差距与冲突', 'Lücken und Widersprüche', 'Écarts et incompatibilités'],
  unknownGroup: ['Unknown group', '未注明分组', 'Gruppe nicht angegeben', 'Groupe non précisé'],
  evidence: ['Review saved evidence', '查看已保存的评估依据', 'Gespeicherte Nachweise ansehen', 'Voir les éléments justificatifs'],
  openInLibrary: ['Open match in Card library', '在岗位卡库里打开评估', 'Bewertung in der Stellenbibliothek öffnen', 'Ouvrir l’évaluation dans la bibliothèque'],
  followUpFailed: ['Could not load this job. Try planning again.', '暂时无法加载该岗位，请重试安排跟进。', 'Die Stelle konnte nicht geladen werden. Versuche erneut, einen nächsten Schritt zu planen.', 'Impossible de charger l’offre. Réessayez de prévoir un suivi.'],
  applicationFailed: ['Could not load this job. Try recording again.', '暂时无法加载该岗位，请重试登记申请。', 'Die Stelle konnte nicht geladen werden. Erfasse die Bewerbung erneut.', 'Impossible de charger l’offre. Réessayez d’ajouter la candidature.'],
  sameBasis: ['Both reviews use the same profile and preferences.', '两份评估使用同一份个人资料和求职偏好。', 'Beide Bewertungen beruhen auf demselben Profil und denselben Präferenzen.', 'Les deux évaluations reposent sur le même profil et les mêmes préférences.'],
  differentBasis: ['Update the saved reviews to compare them on the same basis.', '请更新已保存的评估，再以相同依据对比。', 'Aktualisiere die gespeicherten Bewertungen für einen Vergleich auf derselben Grundlage.', 'Actualisez les évaluations enregistrées pour les comparer sur la même base.'],
} as const

export function useMarketMatchCopy() {
  const { language } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  const number = new Intl.NumberFormat(language)
  function copy(key: keyof typeof messages, ...values: (number | string)[]) {
    return messages[key][index].replace(/\{(\d)\}/g, (slot, position: string) => {
      const value = values[Number(position)]
      return typeof value === 'number' ? number.format(value) : value ?? slot
    })
  }
  return { copy, language }
}
