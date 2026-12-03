import { languages, useFirstVisitLanguage } from '../../firstVisitLanguage'

const messages = {
  taskTitle: ['Task title', '任务名称', 'Aufgabentitel', 'Intitulé de la tâche'],
  nextTask: ['Your next step', '你的下一步', 'Dein nächster Schritt', 'Votre prochaine étape'],
  dueDate: ['Due date', '截止日期', 'Fällig am', 'Date d’échéance'],
  optional: ['(optional)', '（选填）', '(optional)', '(facultatif)'],
  todayIs: ['Today is {value}', '今天是 {value}', 'Heute ist der {value}', 'Nous sommes le {value}'],
  saving: ['Saving…', '正在保存…', 'Wird gespeichert…', 'Enregistrement…'],
  retrySave: ['Retry same request', '重试保存', 'Erneut speichern', 'Réessayer l’enregistrement'],
  complete: ['Complete', '完成', 'Erledigen', 'Terminer'],
  completeTask: ['Complete {value}', '完成任务：{value}', 'Aufgabe abschließen: {value}', 'Terminer la tâche : {value}'],
  nextUp: ['Next up', '接下来', 'Als Nächstes', 'À venir'],
  interview: ['interview', '面试', 'Vorstellungsgespräch', 'entretien'],
  deadline: ['deadline', '截止日期', 'Frist', 'échéance'],
  other: ['event', '日程', 'Termin', 'événement'],
  deletedJob: ['Job deleted', '岗位已删除', 'Stelle gelöscht', 'Offre supprimée'],
  adjustEvent: ['Adjust event', '调整日程', 'Termin bearbeiten', 'Modifier l’événement'],
  noEventsToday: ['No more events scheduled today. Add one in Upcoming.', '今天没有其他日程。可在近期日程中添加。', 'Heute steht kein Termin mehr an. Füge bei „Demnächst“ einen hinzu.', 'Plus aucun événement aujourd’hui. Ajoutez-en un dans « À venir ».'],
  todayTasks: ["Today's tasks", '今日任务', 'Heutige Aufgaben', 'Tâches du jour'],
  noTasksToday: ['No pending tasks for today. Add your next step above.', '今天没有待办任务。可在上方添加。', 'Für heute sind keine Aufgaben offen. Füge oben eine hinzu.', 'Aucune tâche en attente aujourd’hui. Ajoutez votre prochaine étape ci-dessus.'],
  completedToday: ['{value} completed today', '今日完成 {value} 项', 'Heute erledigt: {value}', 'Tâches terminées aujourd’hui : {value}'],
  addEvent: ['Add event', '添加日程', 'Termin hinzufügen', 'Ajouter un événement'],
  taskDue: ['Task due', '任务截止', 'Aufgabe fällig', 'Tâche à terminer'],
  upcomingList: ['Upcoming events and tasks', '近期日程与任务', 'Anstehende Termine und Aufgaben', 'Événements et tâches à venir'],
  linkedJob: ['View linked job', '查看关联岗位', 'Verknüpfte Stelle ansehen', 'Voir l’offre associée'],
  opening: ['Opening…', '正在打开…', 'Wird geöffnet…', 'Ouverture…'],
  yourSearch: ['Your search', '求职进度', 'Deine Stellensuche', 'Votre recherche'],
  recordApplication: ['Record application', '添加申请', 'Bewerbung hinzufügen', 'Ajouter une candidature'],
  activeApplications: ['Active applications', '进行中的申请', 'Laufende Bewerbungen', 'Candidatures en cours'],
  awaitingReply: ['Awaiting reply', '等待回复', 'Warten auf Antwort', 'En attente de réponse'],
  weekInterviews: ['Interviews in next 7 days', '未来 7 天的面试', 'Gespräche in den nächsten 7 Tagen', 'Entretiens dans les 7 prochains jours'],
  applications: ['Applications', '申请', 'Bewerbungen', 'Candidatures'],
  filterApplications: ['Filter applications', '筛选申请', 'Bewerbungen filtern', 'Filtrer les candidatures'],
  dateRange: ['Application date range', '申请日期范围', 'Bewerbungszeitraum', 'Période de candidature'],
  allDates: ['All dates', '所有日期', 'Alle Daten', 'Toutes les dates'],
  lastDays: ['Last {value} days', '最近 {value} 天', 'Letzte {value} Tage', '{value} derniers jours'],
  applicationStatus: ['Application status', '申请状态', 'Bewerbungsstatus', 'Statut de la candidature'],
  allStatuses: ['All statuses', '所有状态', 'Alle Status', 'Tous les statuts'],
  recentJobs: ['Recent jobs', '近期岗位', 'Neueste Stellen', 'Offres récentes'],
  latestJobs: ['Latest saved jobs', '最近收藏的岗位', 'Zuletzt gespeicherte Stellen', 'Dernières offres enregistrées'],
  recentList: ['Recent saved jobs', '近期收藏的岗位', 'Kürzlich gespeicherte Stellen', 'Offres enregistrées récemment'],
  noRecentJobs: ['No saved jobs yet. Use Import posting to review and save your first job.', '还没有收藏的岗位。请导入招聘信息，查看并收藏第一个岗位。', 'Noch keine Stellen gespeichert. Importiere eine Anzeige und speichere deine erste Stelle.', 'Aucune offre enregistrée. Importez une offre pour la consulter et l’enregistrer.'],
  companyUnknown: ['Company not specified', '未注明公司', 'Unternehmen nicht angegeben', 'Entreprise non précisée'],
  application: ['Application: {value}', '申请：{value}', 'Bewerbung: {value}', 'Candidature : {value}'],
  noApplication: ['Saved · No application', '已收藏 · 未申请', 'Gespeichert · Keine Bewerbung', 'Enregistrée · Sans candidature'],
} as const

export function useHomeRecordsCopy() {
  const { language, t } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  const copy = (key: keyof typeof messages, value = '') => messages[key][index].replace('{value}', () => value)
  return { language, t, copy }
}
