import { languages, useFirstVisitLanguage } from '../../firstVisitLanguage'

const messages = {
  loading: ['Loading import history…', '正在加载导入记录…', 'Importverlauf wird geladen…', 'Chargement de l’historique…'],
  empty: ['No posting imports found.', '暂无招聘信息导入记录。', 'Keine importierten Stellenanzeigen vorhanden.', 'Aucune offre importée.'],
  loadError: ['Could not load your imports.', '无法加载导入记录。', 'Der Importverlauf konnte nicht geladen werden.', 'Impossible de charger l’historique des imports.'],
  reload: ['Reload import history', '重新加载导入记录', 'Importverlauf neu laden', 'Recharger l’historique des imports'],
  analyzeAgain: ['Analyze again', '重新分析', 'Erneut analysieren', 'Analyser à nouveau'],
  deleteError: ['Could not delete this import.', '未能删除这条导入记录。', 'Dieser Import konnte nicht gelöscht werden.', 'Impossible de supprimer cet import.'],
  confirmDelete: ['Delete this import record?', '删除这条导入记录？', 'Diesen Import löschen?', 'Supprimer cet import ?'],
  remove: ['Delete', '删除', 'Löschen', 'Supprimer'],
  removing: ['Deleting...', '正在删除…', 'Wird gelöscht…', 'Suppression…'],
  text: ['Text import', '文字导入', 'Textimport', 'Import de texte'],
  url: ['URL import', '链接导入', 'Linkimport', 'Import par lien'],
  imported: ['Imported', '导入于', 'Importiert am', 'Importé le'],
} as const

export function useImportHistoryCopy() {
  const { language, t } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  return { language, t, copy: (key: keyof typeof messages) => messages[key][index] }
}
