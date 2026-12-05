import { useMemo } from 'react'
import { languages, useFirstVisitLanguage } from '../../firstVisitLanguage'
import { assessmentTimeZone } from '../../home/api/applicationAssessment'
import { formatDate } from '../../presentation'

const messages = {
  title: ['Weekly review', '本周复盘', 'Wochenrückblick', 'Bilan de la semaine'],
  close: ['Close weekly review', '关闭周复盘', 'Wochenrückblick schließen', 'Fermer le bilan'],
  weekStart: ['Week starting Monday', '从周一开始的一周', 'Woche ab Montag', 'Semaine à partir du lundi'],
  openWeek: ['Open review week', '打开这一周', 'Woche öffnen', 'Ouvrir la semaine'],
  readSaved: ['Read saved week', '重新读取本周记录', 'Gespeicherte Woche lesen', 'Relire la semaine enregistrée'],
  refresh: ['Refresh weekly review', '刷新周复盘', 'Wochenrückblick aktualisieren', 'Actualiser le bilan'],
  rangeStart: ['', '', '', 'Du '],
  rangeTo: ['to', '至', 'bis', 'au'],
  berlinDates: ['Berlin dates', '柏林时间', 'Berliner Zeit', 'Heure de Berlin'],
  reading: ['Reading saved week…', '正在加载本周记录…', 'Gespeicherte Woche wird geladen…', 'Chargement de la semaine enregistrée…'],
  saving: ['Saving weekly review…', '正在保存周复盘…', 'Wochenrückblick wird gespeichert…', 'Enregistrement du bilan…'],
  lastResult: [' Your last results are still shown.', ' 仍显示上次的结果。', ' Die letzten Ergebnisse bleiben sichtbar.', ' Les derniers résultats restent affichés.'],
  weeklyProgress: ['This week’s progress', '本周进展', 'Fortschritt dieser Woche', 'Avancement de la semaine'],
  progressCard: ['Job saved', '收藏岗位', 'Stelle gespeichert', 'Offre enregistrée'],
  progressApplication: ['Application submitted', '投递申请', 'Bewerbung abgeschickt', 'Candidature envoyée'],
  progressInterview: ['Interview scheduled', '确认面试', 'Vorstellungsgespräch geplant', 'Entretien planifié'],
  progressUnknownJob: ['Job title unavailable', '岗位名称未知', 'Stellenbezeichnung unbekannt', 'Intitulé de poste inconnu'],
  upcoming: ['Upcoming deadlines and interviews', '接下来的截止和面试', 'Anstehende Fristen und Gespräche', 'Échéances et entretiens à venir'],
  agendaDeadline: ['Application deadline', '申请截止', 'Bewerbungsfrist', 'Date limite de candidature'],
  agendaInterview: ['Interview', '面试', 'Vorstellungsgespräch', 'Entretien'],
  nextStep: ['Next step', '下一步', 'Nächster Schritt', 'Prochaine étape'],
  nextInterview: ['Prepare for the next interview', '准备下一场面试', 'Nächstes Vorstellungsgespräch vorbereiten', 'Préparer le prochain entretien'],
  openDeadlineJob: ['Open saved job', '打开已收藏的岗位', 'Gespeicherte Stelle öffnen', 'Ouvrir l’offre enregistrée'],
  savedSection: ['Saved weekly reviews', '已保存的周复盘', 'Gespeicherte Wochenrückblicke', 'Bilans de la semaine enregistrés'],
  saved: ['Saved reviews', '已保存的复盘', 'Gespeicherte Rückblicke', 'Bilans enregistrés'],
  noSaved: ['No review saved for this week.', '本周还没有保存复盘。', 'Für diese Woche wurde noch kein Rückblick gespeichert.', 'Aucun bilan enregistré pour cette semaine.'],
  another: ['Write another review', '再写一条复盘', 'Weiteren Rückblick schreiben', 'Écrire un autre bilan'],
  interviewSection: ['Interview feedback for this week', '本周面试反馈', 'Gesprächsfeedback für diese Woche', 'Retours d’entretien pour cette semaine'],
  interviews: ['Interview feedback', '面试反馈', 'Gesprächsfeedback', 'Retours d’entretien'],
  noInterviews: ['No linked interviews for this week.', '本周没有关联的面试。', 'Für diese Woche sind keine Gespräche verknüpft.', 'Aucun entretien associé cette semaine.'],
  next: ['Next observation week', '下周的岗位搜索', 'Stellensuche nächste Woche', 'Recherche d’emploi la semaine prochaine'],
  noTracking: ['Start observation tracking in Market to set conditions here.', '请先在就业市场启用岗位跟踪，再到这里设置条件。', 'Aktiviere zuerst die Stellenbeobachtung im Arbeitsmarkt, um hier Suchkriterien festzulegen.', 'Activez le suivi des offres dans Marché pour définir vos critères ici.'],
  currentConditions: ['Current conditions', '当前搜索条件', 'Aktuelle Suchkriterien', 'Critères actuels'],
  observed: ['Observed', '观察日期', 'Beobachtet am', 'Date d’observation'],
  saveApplies: ['Saving applies the chosen conditions now to future observations.', '保存后，所选条件将用于之后的岗位跟踪。', 'Nach dem Speichern gelten die Suchkriterien für künftige Beobachtungen.', 'Une fois enregistrés, ces critères s’appliquent aux prochaines observations.'],
  saveForm: ['Save weekly review', '保存周复盘', 'Wochenrückblick speichern', 'Enregistrer le bilan'],
  note: ['Review note', '复盘笔记', 'Rückblick-Notiz', 'Note du bilan'],
  feedbackChoice: ['Interview feedback (optional)', '面试反馈（可选）', 'Gesprächsfeedback (optional)', 'Retour d’entretien (facultatif)'],
  unavailableFeedback: ['Previously selected feedback changed', '先前选择的反馈已更新', 'Das zuvor gewählte Feedback hat sich geändert', 'Le retour sélectionné a changé'],
  noFeedbackChoice: ['No interview feedback', '不关联面试反馈', 'Kein Gesprächsfeedback', 'Aucun retour d’entretien'],
  chooseFeedback: ['Choose the updated feedback or continue without it.', '请选择更新后的反馈，或继续且不关联反馈。', 'Wähle das aktuelle Feedback oder fahre ohne Feedback fort.', 'Sélectionnez le retour à jour ou continuez sans retour.'],
  nextRegion: ['Next-week region', '下周地区', 'Region für nächste Woche', 'Région pour la semaine prochaine'],
  nextRole: ['Next-week role', '下周岗位方向', 'Tätigkeit für nächste Woche', 'Type de poste pour la semaine prochaine'],
  allRegions: ['All regions', '所有地区', 'Alle Regionen', 'Toutes les régions'],
  unknownRegion: ['Unknown region', '未知地区', 'Unbekannte Region', 'Région inconnue'],
  allRoles: ['All roles', '所有岗位', 'Alle Tätigkeiten', 'Tous les postes'],
  region: ['region', '地区', 'Region', 'région'],
  role: ['role', '岗位方向', 'Tätigkeit', 'type de poste'],
  resolveField: ['Resolve next-week {field}', '选择下周的{field}', '{field} für nächste Woche auswählen', 'Choisir le critère « {field} » de la semaine prochaine'],
  fieldConflict: ['The saved {field} changed to {saved} while you were editing. Your draft says {draft}.', '编辑期间，已保存的{field}改为{saved}。草稿中是{draft}。', 'Während der Bearbeitung wurde das Kriterium „{field}“ auf „{saved}“ geändert. In deinem Entwurf steht „{draft}“.', 'Le critère « {field} » est passé à « {saved} » pendant la modification. Votre brouillon indique « {draft} ».'],
  useSaved: ['Use saved {field}', '使用已保存的{field}', 'Gespeicherte Vorgabe für {field} verwenden', 'Utiliser le critère « {field} » enregistré'],
  keepMine: ['Keep my {field}', '保留草稿中的{field}', 'Meine Vorgabe für {field} behalten', 'Garder mon critère « {field} »'],
  retrySave: ['Retry same save', '重试保存', 'Speichern erneut versuchen', 'Réessayer l’enregistrement'],
  save: ['Save review and apply conditions', '保存复盘并应用搜索条件', 'Rückblick speichern und Suchkriterien anwenden', 'Enregistrer le bilan et appliquer les critères'],
  back: ['Back to weekly review', '返回周复盘', 'Zurück zum Wochenrückblick', 'Revenir au bilan de la semaine'],
  savedNotice: ['Your review and observation conditions were saved.', '复盘和搜索条件已保存。', 'Dein Rückblick und deine Suchkriterien wurden gespeichert.', 'Votre bilan et vos critères ont été enregistrés.'],
  notSavedYet: ['No saved review was found for this change. You can retry the save.', '尚未找到这次复盘的保存结果，可以重试。', 'Für diese Änderung wurde kein gespeicherter Rückblick gefunden. Du kannst erneut speichern.', 'Aucun bilan enregistré ne correspond à cette modification. Vous pouvez réessayer.'],
  readFailed: ['Could not read the weekly review. Try again.', '暂时无法加载周复盘，请重试。', 'Der Wochenrückblick konnte nicht geladen werden. Versuche es erneut.', 'Impossible de charger le bilan de la semaine. Réessayez.'],
  saveFailed: ['Could not confirm the save. Read the saved week before retrying.', '暂时无法确认保存结果。请先重新读取本周记录，再重试。', 'Speichern konnte nicht bestätigt werden. Lade die gespeicherte Woche, bevor du es erneut versuchst.', 'Impossible de confirmer l’enregistrement. Relisez la semaine enregistrée avant de réessayer.'],
  revisionConflict: ['A newer review was saved for this week. Read the saved week and review your draft before saving.', '本周已保存较新的复盘。请重新读取本周记录，检查草稿后再保存。', 'Für diese Woche wurde ein neuerer Rückblick gespeichert. Lade die Woche und prüfe deinen Entwurf vor dem Speichern.', 'Un bilan plus récent a été enregistré. Relisez la semaine et vérifiez le brouillon avant d’enregistrer.'],
  feedbackConflict: ['The selected interview feedback changed. Read the saved week and choose the feedback again.', '所选面试反馈已更新。请重新读取本周记录，再选择反馈。', 'Das ausgewählte Gesprächsfeedback hat sich geändert. Lade die Woche und wähle das Feedback erneut aus.', 'Le retour d’entretien sélectionné a changé. Relisez la semaine et choisissez de nouveau le retour.'],
  trackingConflict: ['The saved tracking conditions or observation changed. Read the saved week before confirming your plan.', '已保存的跟踪条件或岗位数据有变化。请重新读取本周记录，再确认计划。', 'Die Suchkriterien oder Stellenbeobachtungen haben sich geändert. Lade die Woche, bevor du den Plan bestätigst.', 'Les critères de suivi ou les offres observées ont changé. Relisez la semaine avant de confirmer.'],
  noTrackingSave: ['Start observation tracking in Market before confirming the next week’s conditions.', '请先在就业市场启用岗位跟踪，再确认下周条件。', 'Aktiviere zuerst die Stellenbeobachtung im Arbeitsmarkt, bevor du die Suchkriterien bestätigst.', 'Activez le suivi des offres dans Marché avant de confirmer les critères de la semaine prochaine.'],
  saveConflict: ['Could not confirm which review was saved. Read the saved week before saving again.', '无法确认保存了哪条复盘，请先重新读取本周记录。', 'Der gespeicherte Rückblick konnte nicht zugeordnet werden. Lade die Woche vor einem neuen Speicherversuch.', 'Impossible de confirmer quel bilan a été enregistré. Relisez la semaine avant de réessayer.'],
  originalFile: ['Open the original data file, then read the saved week.', '请打开原来的数据文件，再重新读取本周记录。', 'Öffne die ursprüngliche Datendatei und lade die Woche erneut.', 'Ouvrez le fichier de données d’origine, puis relisez la semaine enregistrée.'],
  differentFile: ['The data file changed. Open the original one, then read the saved week.', '数据文件已切换，请打开原来的文件，再重新读取本周记录。', 'Die Datendatei wurde gewechselt. Öffne die ursprüngliche Datei und lade die Woche erneut.', 'Le fichier de données a changé. Ouvrez le fichier d’origine, puis relisez la semaine.'],
  invalidReview: ['Check the review note, feedback selection and tracking conditions.', '请检查复盘笔记、所选反馈和搜索条件。', 'Prüfe die Notiz, das ausgewählte Feedback und die Suchkriterien.', 'Vérifiez la note, le retour sélectionné et les critères de suivi.'],
  invalidWeek: ['Choose a Monday in the current or an earlier Berlin week.', '请选择本周或更早一周的周一（柏林时间）。', 'Wähle einen Montag dieser oder einer früheren Woche nach Berliner Zeit.', 'Choisissez un lundi de cette semaine ou d’une semaine précédente, heure de Berlin.'],
  invalidNote: ['Enter a review note of up to 2,000 characters.', '请输入复盘笔记，最多 2,000 个字符。', 'Gib eine Notiz mit höchstens 2.000 Zeichen ein.', 'Saisissez une note de 2 000 caractères maximum.'],
  cancelled: ['Cancelled', '已取消', 'Abgesagt', 'Annulé'],
  applied: ['Applied', '投递于', 'Beworben am', 'Candidature envoyée le'],
  readFeedback: ['Read interview feedback', '查看面试反馈', 'Gesprächsfeedback lesen', 'Lire le retour d’entretien'],
  noInterviewFeedback: ['No feedback saved for this interview.', '这场面试还没有保存反馈。', 'Für dieses Gespräch wurde kein Feedback gespeichert.', 'Aucun retour enregistré pour cet entretien.'],
  openInterview: ['Open saved interview', '查看已保存的面试', 'Gespeichertes Gespräch öffnen', 'Ouvrir l’entretien enregistré'],
  openApplication: ['Open original application', '查看原申请', 'Ursprüngliche Bewerbung öffnen', 'Ouvrir la candidature d’origine'],
  decisionsForInterview: ['Decisions using this application’s evaluation before the interview', '面试前依据这份申请评估作出的决定', 'Entscheidungen auf Basis dieser Bewerbung vor dem Gespräch', 'Décisions fondées sur l’évaluation de cette candidature avant l’entretien'],
  followUp: ['Follow up', '跟进', 'Nachfassen', 'Faire un suivi'],
  later: ['Decide later', '稍后决定', 'Später entscheiden', 'Décider plus tard'],
  observedPosting: ['Observed posting', '跟踪的岗位', 'Beobachtete Stelle', 'Offre observée'],
  savedCard: ['Saved card', '已收藏的岗位', 'Gespeicherte Stellenkarte', 'Fiche enregistrée'],
  interviewReference: ['Interview reference', '面试编号', 'Gesprächsreferenz', 'Référence de l’entretien'],
  reviewSaved: ['Review saved', '复盘保存于', 'Rückblick gespeichert am', 'Bilan enregistré le'],
  conditionsChanged: ['Observation conditions', '岗位跟踪条件', 'Suchkriterien', 'Critères de suivi'],
  appliesOn: ['Applied', '生效日期', 'Gültig ab', 'En vigueur le'],
  futureObservations: ['for future observations.', '用于后续岗位跟踪。', 'für künftige Beobachtungen.', 'pour les prochaines observations.'],
  batchObserved: ['Based on the batch observed', '依据这一批岗位，观察日期', 'Grundlage ist der Stand vom', 'D’après les offres observées le'],
} as const

type Message = keyof typeof messages

export function useWeeklyReviewCopy() {
  const { language } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  const timeFormats = useMemo(() => {
    const locale = language === 'en' ? 'en-GB' : language
    return {
      short: new Intl.DateTimeFormat(locale, { timeZone: assessmentTimeZone, dateStyle: 'medium', timeStyle: 'short' }),
      interview: new Intl.DateTimeFormat(locale, {
        timeZone: assessmentTimeZone, year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset',
      }),
    }
  }, [language])
  function copy(key: Message, values?: Record<string, string>) {
    return values ? messages[key][index].replace(/\{(\w+)\}/g, (_, name: string) => values[name]) : messages[key][index]
  }
  return {
    copy, language, day: (value: string) => formatDate(value, language),
    timestamp: (value: string) => timeFormats.short.format(new Date(value)),
    interviewTime: (value: string) => timeFormats.interview.format(new Date(value)),
  }
}
