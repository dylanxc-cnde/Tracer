import { languages, useFirstVisitLanguage } from '../../firstVisitLanguage'

const messages = {
  savedRecord: ['Saved local record', '已保存的记录', 'Gespeicherter Eintrag', 'Élément enregistré'],
  dialog: ['Search record', '搜索结果详情', 'Suchergebnis', 'Résultat de recherche'],
  close: ['Close record', '关闭记录', 'Eintrag schließen', 'Fermer le résultat'],
  loading: ['Loading saved record…', '正在读取记录…', 'Eintrag wird geladen…', 'Chargement du résultat…'],
  retry: ['Retry opening record', '重新打开记录', 'Eintrag erneut öffnen', 'Réessayer d’ouvrir le résultat'],
  task: ['task', '任务', 'Aufgabe', 'Tâche'],
  dueDate: ['Due date', '截止日期', 'Fällig am', 'Date d’échéance'],
  status: ['Status', '状态', 'Status', 'État'],
  completed: ['Completed', '已完成', 'Erledigt', 'Terminée'],
  pending: ['Pending', '待完成', 'Offen', 'En attente'],
  taskMissing: ['This record is no longer available.', '这项任务已不可用。', 'Die Aufgabe ist nicht mehr verfügbar.', 'Cette tâche n’est plus disponible.'],
  taskReadFailed: ['This local record could not be opened.', '无法打开这项任务。', 'Die Aufgabe konnte nicht geöffnet werden.', 'Impossible d’ouvrir cette tâche.'],
  taskOriginal: ['Could not open the task from the original data file.', '无法从原数据文件打开这项任务。', 'Die Aufgabe konnte nicht aus der ursprünglichen Datendatei geöffnet werden.', 'Impossible d’ouvrir la tâche depuis le fichier de données d’origine.'],
  panel: ['Local search', '搜索已保存的内容', 'Lokale Suche', 'Recherche locale'],
  clearSearch: ['Clear search', '清空搜索', 'Suche leeren', 'Effacer la recherche'],
  searchHelp: ['↑ ↓ to choose · Enter to open · Esc to close', '↑ ↓ 选择 · 回车打开 · Esc 关闭', '↑ ↓ auswählen · Eingabetaste öffnet · Esc schließt', '↑ ↓ pour choisir · Entrée pour ouvrir · Échap pour fermer'],
  searchPrompt: ['Search saved jobs, companies, notes, tasks, events and applications.', '搜索已保存的岗位、公司、笔记、任务、日程和申请。', 'Durchsuche gespeicherte Stellen, Unternehmen, Notizen, Aufgaben, Termine und Bewerbungen.', 'Recherchez des offres, entreprises, notes, tâches, événements et candidatures enregistrés.'],
  searching: ['Searching saved records…', '正在搜索已保存的内容…', 'Gespeicherte Einträge werden durchsucht…', 'Recherche dans les éléments enregistrés…'],
  searchOriginal: ['Open the original data file to search these records.', '请打开原数据文件后搜索这些记录。', 'Öffne die ursprüngliche Datendatei, um diese Einträge zu durchsuchen.', 'Ouvrez le fichier de données d’origine pour rechercher ces éléments.'],
  searchFailed: ['Could not search saved records.', '暂时无法搜索已保存的内容。', 'Die gespeicherten Einträge konnten nicht durchsucht werden.', 'Impossible de rechercher les éléments enregistrés.'],
  searchRetry: ['Retry search', '重试搜索', 'Suche wiederholen', 'Relancer la recherche'],
  searchEmpty: ['No saved records match “{value}”.', '未找到匹配「{value}」的记录。', 'Keine gespeicherten Einträge zu „{value}“.', 'Aucun élément enregistré ne correspond à « {value} ».'],
  resultOne: ['{value} result', '{value} 条结果', '{value} Ergebnis', '{value} résultat'],
  resultMany: ['{value} results', '{value} 条结果', '{value} Ergebnisse', '{value} résultats'],
  moreResults: ['More matches available. Narrow your search.', '还有更多结果，可缩小搜索范围。', 'Weitere Treffer verfügbar. Grenze die Suche ein.', 'D’autres résultats sont disponibles. Affinez la recherche.'],
  results: ['Search results', '搜索结果', 'Suchergebnisse', 'Résultats de recherche'],
  job: ['job', '岗位', 'Stelle', 'Offre'],
  company: ['company', '公司', 'Unternehmen', 'Entreprise'],
  note: ['note', '笔记', 'Notiz', 'Note'],
  event: ['event', '日程', 'Termin', 'Événement'],
  application: ['application', '申请', 'Bewerbung', 'Candidature'],
  interview: ['Interview', '面试', 'Vorstellungsgespräch', 'Entretien'],
  deadline: ['Deadline', '截止日期', 'Frist', 'Échéance'],
  other: ['Event', '日程', 'Termin', 'Événement'],
  cancelled: ['Cancelled', '已取消', 'Abgesagt', 'Annulé'],
  appliedOn: ['Applied {value}', '投递于 {value}', 'Beworben am {value}', 'Envoyée le {value}'],
  linkedJobDeleted: ['Linked job deleted', '关联岗位已删除', 'Verknüpfte Stelle gelöscht', 'Offre associée supprimée'],
} as const

export function useSearchRecordCopy() {
  const { language, t } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  const copy = (key: keyof typeof messages, value = '') => messages[key][index].replace('{value}', () => value)
  return { language, t, copy }
}
