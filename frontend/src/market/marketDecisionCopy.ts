import { languages, useFirstVisitLanguage } from '../firstVisitLanguage'

const messages = {
  follow_up: ['Follow up', '继续跟进', 'Nachfassen', 'Relancer'],
  later: ['Decide later', '稍后决定', 'Später entscheiden', 'Décider plus tard'],
  untitled: ['Untitled saved job', '未命名的已收藏岗位', 'Gespeicherte Stelle ohne Titel', 'Offre enregistrée sans titre'],
  basis: ['Profile {0} · Goal {1}', '资料版本 {0} · 目标版本 {1}', 'Profil {0} · Ziel {1}', 'Profil {0} · Objectif {1}'],
  evaluationVersion: ['Review {0}, saved revision {1}', '评估 {0}，保存版本 {1}', 'Bewertung {0}, gespeicherte Version {1}', 'Évaluation {0}, version enregistrée {1}'],
  amountUnstated: ['Amount not stated', '金额未注明', 'Betrag nicht angegeben', 'Montant non précisé'],
  payUnstated: ['No compensation stated.', '未注明薪酬。', 'Keine Vergütung angegeben.', 'Rémunération non précisée.'],
  paySource: ['From source', '来自原文', 'Aus der Quelle', 'D’après la source'],
  payEntered: ['Entered or corrected by user', '由你填写或更正', 'Von dir ergänzt oder korrigiert', 'Saisi ou corrigé par vous'],
  savedLink: ['Open saved job link', '打开已保存的岗位链接', 'Gespeicherten Stellenlink öffnen', 'Ouvrir le lien enregistré'],
  originalLink: ['Open original job posting', '打开招聘原文', 'Originalanzeige öffnen', 'Ouvrir l’annonce d’origine'],
  postingSources: ['Posting excerpts and sources', '招聘摘录与来源', 'Auszüge und Quellen zur Anzeige', 'Extraits et sources de l’annonce'],
  capturedPay: ['Compensation at the decision', '决定时的薪酬', 'Vergütung zum Entscheidungszeitpunkt', 'Rémunération au moment de la décision'],
  enteredPaySources: ['The original pay evidence is available below.', '下方可查看原始薪酬依据。', 'Die ursprünglichen Belege zur Vergütung stehen unten.', 'Les justificatifs de rémunération d’origine figurent ci-dessous.'],
  paySources: ['Compensation excerpts and attachments', '薪酬摘录与附件', 'Auszüge und Anhänge zur Vergütung', 'Extraits et pièces jointes sur la rémunération'],
  currentUnavailable: ['The job is no longer available for a current evaluation.', '此岗位已无法重新评估。', 'Die Stelle kann nicht mehr neu bewertet werden.', 'Cette offre ne peut plus être réévaluée.'],
  needsReview: ['Needs re-evaluation · Current {0}', '需要重新评估 · 当前{0}', 'Neue Bewertung nötig · Aktuell {0}', 'Réévaluation nécessaire · Données actuelles {0}'],
  sameReview: ['Same saved evaluation as at the decision.', '评估与作出决定时相同。', 'Dieselbe gespeicherte Bewertung wie bei der Entscheidung.', 'Même évaluation qu’au moment de la décision.'],
  goal: ['Goal: {0}', '求职目标：{0}', 'Ziel: {0}', 'Objectif : {0}'],
  reviewLatest: ['Review latest evidence', '查看最新依据', 'Neueste Belege ansehen', 'Voir les éléments les plus récents'],
  currentPay: ['Current Card compensation', '当前岗位卡薪酬', 'Aktuelle Vergütung der Stellenkarte', 'Rémunération actuelle sur la fiche'],
  payChanged: ['Changed since the latest saved evaluation.', '薪酬在上次保存评估后有变化。', 'Seit der letzten gespeicherten Bewertung geändert.', 'Modifiée depuis la dernière évaluation enregistrée.'],
  readingEvaluation: ['Reading the saved evaluation…', '正在读取已保存的评估…', 'Gespeicherte Bewertung wird geladen…', 'Chargement de l’évaluation enregistrée…'],
  evaluationFailed: ['Could not read the saved evaluation.', '无法读取已保存的评估。', 'Die gespeicherte Bewertung konnte nicht geladen werden.', 'Impossible de charger l’évaluation enregistrée.'],
  retryEvaluation: ['Retry saved evaluation', '重新加载评估', 'Bewertung erneut laden', 'Recharger l’évaluation'],
  capturedEvaluation: ['Evaluation at the decision', '决定时的评估', 'Bewertung bei der Entscheidung', 'Évaluation au moment de la décision'],
  savedGoal: ['Saved Goal: {0}', '当时的求职目标：{0}', 'Damals gespeichertes Ziel: {0}', 'Objectif enregistré à ce moment : {0}'],
  latestEvaluation: ['Latest saved evaluation', '最近保存的评估', 'Zuletzt gespeicherte Bewertung', 'Dernière évaluation enregistrée'],
  lastRead: ['Showing the last loaded evaluation.', '正在显示上次加载的评估。', 'Die zuletzt geladene Bewertung wird angezeigt.', 'Affichage de la dernière évaluation chargée.'],
  decision: ['Decision', '决定', 'Entscheidung', 'Décision'],
  reason: ['Reason', '原因', 'Grund', 'Motif'],
  savedTime: ['Saved in Berlin time', '保存时间（柏林）', 'Gespeichert (Berliner Zeit)', 'Enregistrée (heure de Berlin)'],
  task: ['Home task', '首页任务', 'Aufgabe auf der Startseite', 'Tâche sur l’accueil'],
  revisitOn: ['Revisit on', '复看日期', 'Erneut ansehen am', 'À revoir le'],
  revisit: ['Revisit', '复看', 'Erneut ansehen', 'À revoir le'],
  openTask: ['Open saved Home task', '打开已保存的首页任务', 'Gespeicherte Aufgabe öffnen', 'Ouvrir la tâche enregistrée'],
  evaluationBasis: ['Evaluation basis', '评估所用资料', 'Grundlage der Bewertung', 'Base de l’évaluation'],
  originalSource: ['Original source', '原始来源', 'Originalquelle', 'Source d’origine'],
  publisher: ['Source publisher', '资料发布方', 'Herausgeber der Quelle', 'Éditeur de la source'],
  cardSource: ['Saved Card source', '已保存岗位卡的来源', 'Quelle der gespeicherten Stellenkarte', 'Source de la fiche enregistrée'],
  observed: ['Observed', '观察于', 'Beobachtet am', 'Observée le'],
  observedUnavailable: ['Observation date unavailable', '观察日期未注明', 'Beobachtungsdatum unbekannt', 'Date d’observation non précisée'],
  published: ['Published', '发布于', 'Veröffentlicht am', 'Publiée le'],
  publishedUnavailable: ['Publication date unavailable', '发布日期未注明', 'Veröffentlichungsdatum unbekannt', 'Date de publication non précisée'],
  openPosting: ['Open original posting', '打开招聘原文', 'Originalanzeige öffnen', 'Ouvrir l’annonce d’origine'],
  openSource: ['Open source record {0}', '打开来源记录 {0}', 'Quelleneintrag {0} öffnen', 'Ouvrir la source {0}'],
  sourceGuide: ['Open the job’s saved evaluation below to review its original posting and compensation evidence.', '展开下方的岗位评估，查看招聘原文和薪酬依据。', 'Öffne unten die gespeicherte Stellenbewertung, um die Originalanzeige und Vergütungsbelege anzusehen.', 'Ouvrez l’évaluation enregistrée ci-dessous pour consulter l’annonce et les justificatifs de rémunération.'],
  sourceUnavailable: ['Source link unavailable.', '没有可用的来源链接。', 'Kein Quellenlink verfügbar.', 'Lien vers la source indisponible.'],
  reference: ['Reference job', '参考岗位', 'Referenzstelle', 'Offre de référence'],
  related: ['Compared job', '对比岗位', 'Vergleichsstelle', 'Offre comparée'],
  backToDecision: ['Back to saved decision', '返回已保存的决定', 'Zurück zur gespeicherten Entscheidung', 'Revenir à la décision enregistrée'],
  reading: ['Reading saved decisions…', '正在读取已保存的决定…', 'Gespeicherte Entscheidungen werden geladen…', 'Chargement des décisions enregistrées…'],
  readFailed: ['Could not read saved decisions.', '无法读取已保存的决定。', 'Die gespeicherten Entscheidungen konnten nicht geladen werden.', 'Impossible de charger les décisions enregistrées.'],
  empty: ['No saved decisions.', '还没有已保存的决定。', 'Keine gespeicherten Entscheidungen.', 'Aucune décision enregistrée.'],
  retry: ['Retry saved decisions', '重新加载已保存的决定', 'Gespeicherte Entscheidungen erneut laden', 'Recharger les décisions enregistrées'],
  refresh: ['Refresh saved decisions', '刷新已保存的决定', 'Gespeicherte Entscheidungen aktualisieren', 'Actualiser les décisions enregistrées'],
} as const

export function useMarketDecisionCopy() {
  const { language } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  const number = new Intl.NumberFormat(language)
  const copy = (key: keyof typeof messages, ...args: (string | number)[]) =>
    messages[key][index].replace(/\{(\d+)\}/g, (_, position: string) => {
      const value = args[Number(position)]
      return typeof value === 'number' ? number.format(value) : value ?? ''
    })
  return { language, copy }
}

export type MarketDecisionCopy = ReturnType<typeof useMarketDecisionCopy>['copy']
