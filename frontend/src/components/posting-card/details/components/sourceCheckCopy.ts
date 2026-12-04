import { languages } from '../../../../firstVisitLanguage'
import type { Language } from '../../../../firstVisitLanguage'
import { postingSourceCheckLabels } from '../../../../postings/sourceCheckLabels'
import type { PostingSourceCheckResult } from '../../../../postings/types/postingCard'

const messages = {
  reading: ['Reading source checks…', '正在加载来源核查…', 'Quellenprüfungen werden geladen…', 'Chargement des vérifications de la source…'],
  empty: ['No source checks yet.', '还没有核查结果。', 'Noch keine Quellenprüfungen.', 'Aucune vérification de la source pour le moment.'],
  loadError: ['Could not load source checks.', '无法加载来源核查。', 'Quellenprüfungen konnten nicht geladen werden.', 'Impossible de charger les vérifications de la source.'],
  reload: ['Retry reading source checks', '重新加载来源核查', 'Quellenprüfungen erneut laden', 'Recharger les vérifications de la source'],
  history: ['Source check history', '来源核查历史', 'Verlauf der Quellenprüfungen', 'Historique des vérifications de la source'],
  saveGroup: ['Save a source check', '保存来源核查', 'Eine Quellenprüfung speichern', 'Enregistrer une vérification de la source'],
  result: ['Check result', '核查结果', 'Prüfergebnis', 'Résultat de la vérification'],
  chooseResult: ['Choose a result', '请选择结果', 'Ergebnis auswählen', 'Choisir un résultat'],
  saving: ['Saving…', '正在保存…', 'Wird gespeichert…', 'Enregistrement…'],
  retrySave: ['Retry same check', '再次保存本次核查', 'Dieselbe Prüfung erneut speichern', 'Réessayer d’enregistrer cette vérification'],
  save: ['Save check', '保存核查', 'Prüfung speichern', 'Enregistrer la vérification'],
  noSavedMatch: ['No matching check was found.', '未找到相同的核查。', 'Keine passende Prüfung gefunden.', 'Aucune vérification correspondante trouvée.'],
  canRetrySave: ['No matching check was found. You can retry the same check.', '未找到相同的核查，可以再次保存本次核查。', 'Keine passende Prüfung gefunden. Du kannst dieselbe Prüfung erneut speichern.', 'Aucune vérification correspondante trouvée. Vous pouvez réessayer de l’enregistrer.'],
  uncertain: ['Save outcome unknown. Read source checks before trying again.', '暂不清楚是否保存成功。请先查看来源核查再重试。', 'Es ist unklar, ob die Prüfung gespeichert wurde. Lade vor einem neuen Versuch die Quellenprüfungen.', 'Impossible de confirmer l’enregistrement. Consultez les vérifications de la source avant de réessayer.'],
  read: ['Read source checks', '查看来源核查', 'Quellenprüfungen laden', 'Consulter les vérifications de la source'],
  saved: ['Source check saved.', '已保存来源核查。', 'Quellenprüfung gespeichert.', 'Vérification enregistrée.'],
  differentResult: ['This check already has a different result. Review the saved checks.', '本次核查已有不同的结果。请查看已保存的核查。', 'Für diese Prüfung ist bereits ein anderes Ergebnis gespeichert. Sieh dir die gespeicherten Prüfungen an.', 'Cette vérification a déjà un autre résultat. Consultez les vérifications enregistrées.'],
  originalData: ['Open the original data file, then read the source checks again.', '请打开原数据文件，再查看来源核查。', 'Öffne die ursprüngliche Datendatei und lade die Quellenprüfungen erneut.', 'Ouvrez le fichier de données d’origine, puis consultez à nouveau les vérifications de la source.'],
  linkUnavailable: ['The submitted link is no longer available. Check the posting details for another way to apply.', '提交的链接已不可用。请在招聘详情中查看其他申请方式。', 'Der hinzugefügte Link ist nicht mehr verfügbar. Prüfe in den Anzeigendetails, ob du dich auf anderem Weg bewerben kannst.', 'Le lien transmis est indisponible. Consultez les détails de l’annonce pour trouver un autre moyen de postuler.'],
  cardUnavailable: ['This card is no longer available. Close it and open another saved job.', '此岗位卡已不可用。请关闭并打开其他已保存的岗位。', 'Diese Stellenkarte ist nicht mehr verfügbar. Schließe sie und öffne eine andere gespeicherte Stelle.', 'Cette fiche n’est plus disponible. Fermez-la et ouvrez une autre offre enregistrée.'],
  saveError: ['Could not save the source check. Try again.', '无法保存来源核查。请重试。', 'Die Quellenprüfung konnte nicht gespeichert werden. Versuche es erneut.', 'Impossible d’enregistrer la vérification de la source. Réessayez.'],
} as const

const results = {
  listed: [postingSourceCheckLabels.listed, '招聘信息仍在发布', 'Anzeige weiterhin online', 'Annonce toujours en ligne'],
  not_listed: [postingSourceCheckLabels.not_listed, '招聘信息已下架', 'Anzeige nicht mehr online', 'Annonce retirée'],
  unable_to_confirm: [postingSourceCheckLabels.unable_to_confirm, '无法确认', 'Nicht feststellbar', 'Impossible à confirmer'],
} as const satisfies Record<PostingSourceCheckResult, readonly string[]>

export function getSourceCheckCopy(language: Language) {
  const index = languages.indexOf(language)
  return {
    text: (key: keyof typeof messages) => messages[key][index],
    results: Object.entries(results).map(([value, labels]) => ({ value, label: labels[index] })),
    resultLabel: (result: PostingSourceCheckResult) => results[result][index],
  }
}
