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
} as const

export function useSearchRecordCopy() {
  const { language, t } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  return { language, t, copy: (key: keyof typeof messages) => messages[key][index] }
}
