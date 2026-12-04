import { languages } from '../firstVisitLanguage'
import { formatDate } from '../presentation'
import { useMarketObservedCopy } from './marketObservedCopy'
import { changedFieldLabels, trackedChangeDistinctions } from './marketTracking'
import type { TrackingConditions } from './marketTracking'

const messages = {
  tracking: ['Observation tracking', '跟踪岗位变化', 'Stellenanzeigen verfolgen', 'Suivi des offres observées'],
  reading: ['Reading saved tracking…', '正在加载跟踪设置…', 'Gespeicherte Einstellungen werden geladen…', 'Chargement des réglages de suivi…'],
  saving: ['Saving tracking…', '正在保存跟踪设置…', 'Einstellungen werden gespeichert…', 'Enregistrement des réglages de suivi…'],
  lastShown: ['The last saved tracking is still shown.', '仍可查看上次保存的跟踪设置。', 'Die zuletzt gespeicherten Einstellungen bleiben sichtbar.', 'Les derniers réglages enregistrés restent affichés.'],
  readFailed: ['Could not read saved tracking. Try again.', '无法加载跟踪设置，请重试。', 'Die Einstellungen konnten nicht geladen werden. Versuche es erneut.', 'Impossible de charger les réglages de suivi. Réessayez.'],
  trackingOrigin: ['Open the original data file and reload tracking.', '请打开原始数据文件，再重新加载跟踪设置。', 'Öffne die ursprüngliche Datendatei und lade die Einstellungen erneut.', 'Ouvrez le fichier de données d’origine, puis rechargez les réglages de suivi.'],
  trackingUnconfirmed: ['Could not confirm the tracking change. Read saved tracking before another save.', '暂时无法确认更改，请先加载上次保存的设置，再重新保存。', 'Die Änderung konnte nicht bestätigt werden. Lade die gespeicherten Einstellungen vor dem nächsten Speichern.', 'Impossible de confirmer la modification. Chargez les réglages enregistrés avant de réessayer.'],
  trackingScope: ['Could not confirm this tracking scope. Read saved tracking before another save.', '暂时无法确认跟踪范围，请先重新加载跟踪设置。', 'Der Umfang konnte nicht bestätigt werden. Lade die gespeicherten Einstellungen vor dem nächsten Speichern.', 'Impossible de confirmer le périmètre du suivi. Chargez les réglages enregistrés avant de réessayer.'],
  trackingChanged: ['Saved tracking changed. Read the saved settings before trying again.', '保存的跟踪设置有变化，请重新加载后再试。', 'Die gespeicherten Einstellungen haben sich geändert. Lade sie und versuche es erneut.', 'Les réglages enregistrés ont changé. Rechargez-les avant de réessayer.'],
  trackingBaseline: ['The starting observation changed or is unavailable. Refresh observations and read saved tracking.', '起始观察记录已变更或不可用，请刷新观察记录，再加载跟踪设置。', 'Die Ausgangsbeobachtung hat sich geändert oder fehlt. Aktualisiere die Beobachtungen und lade die gespeicherten Einstellungen.', 'L’observation de départ a changé ou est indisponible. Actualisez les observations, puis rechargez les réglages enregistrés.'],
  trackingInvalid: ['Check the tracking conditions and try again.', '请检查跟踪筛选条件后重试。', 'Prüfe die Filter und versuche es erneut.', 'Vérifiez les filtres du suivi, puis réessayez.'],
  retainedMatches: ['Saved tracking matches your pending change.', '上一处更改已保存。', 'Deine Änderung wurde gespeichert.', 'Votre modification a été enregistrée.'],
  retainedRead: ['Saved tracking read. Review it before applying your retained change.', '已加载保存的设置。查看后可重新应用你的更改。', 'Die Einstellungen wurden geladen. Prüfe sie, bevor du deine Änderung erneut anwendest.', 'Réglages enregistrés chargés. Vérifiez-les avant de réappliquer votre modification.'],
  trackingPaused: ['Tracking paused.', '跟踪已暂停。', 'Die Verfolgung wurde pausiert.', 'Le suivi a été mis en pause.'],
  trackingResumed: ['Tracking resumed.', '跟踪已恢复。', 'Die Verfolgung wurde fortgesetzt.', 'Le suivi a repris.'],
  conditionsSaved: ['Tracking conditions saved.', '已保存跟踪筛选条件。', 'Die Filter für die Verfolgung wurden gespeichert.', 'Les filtres du suivi ont été enregistrés.'],
  setup: ['Follow changes to jobs from the same source.', '跟踪同一来源的岗位变化。', 'Verfolge Änderungen an Anzeigen aus derselben Quelle.', 'Suivez les évolutions des offres d’une même source.'],
  startingDate: ['The baseline was observed', '起始观察日期', 'Ausgangsbeobachtung vom', 'Observation de départ du'],
  dateEnd: ['.', '。', '.', '.'],
  importFirst: ['Import an eligible batch to start.', '导入一份完整的观察文件即可开始。', 'Importiere eine vollständige Beobachtung, um zu starten.', 'Importez un relevé d’observations complet pour commencer.'],
  active: ['Tracking active', '正在跟踪', 'Verfolgung aktiv', 'Suivi actif'],
  paused: ['Tracking paused', '跟踪已暂停', 'Verfolgung pausiert', 'Suivi en pause'],
  activeChoice: ['active', '启用', 'aktiv', 'actif'],
  pausedChoice: ['paused', '暂停', 'pausiert', 'en pause'],
  reuseTerms: ['Source reuse terms', '来源使用条款', 'Nutzungsbedingungen der Quelle', 'Conditions de réutilisation de la source'],
  latest: ['Latest tracked observation', '最近跟踪的观察日期', 'Letzte verfolgte Beobachtung vom', 'Dernière observation suivie du'],
  separateBatchBefore: ['The browsing batch observed', '当前浏览的观察日期为', 'Die angezeigte Beobachtung vom', 'Le relevé consulté du'],
  separateBatchAfter: ['is separate from this tracking comparison.', '，与此处对比使用的观察记录不同。', 'ist von diesem Vergleich getrennt.', 'est distinct de cette comparaison.'],
  chosenFilters: ['Current explorer conditions', '当前浏览筛选条件', 'Aktuell ausgewählte Filter', 'Filtres de consultation actuels'],
  saveFilters: ['Save tracking conditions', '保存跟踪筛选条件', 'Filter für Verfolgung speichern', 'Enregistrer les filtres du suivi'],
  pause: ['Pause tracking', '暂停跟踪', 'Verfolgung pausieren', 'Mettre le suivi en pause'],
  resume: ['Resume tracking', '恢复跟踪', 'Verfolgung fortsetzen', 'Reprendre le suivi'],
  retained: ['Retained change', '待重新应用的更改', 'Beibehaltene Änderung', 'Modification conservée'],
  proposedBaseline: ['The baseline would be the batch observed', '重新开始将使用观察日期为', 'Als Ausgang dient die Beobachtung vom', 'L’observation de départ serait celle du'],
  proposedBaselineEnd: ['.', '的记录。', '.', '.'],
  discardFirst: ['Refresh observations or discard this change before starting another.', '请刷新观察记录，或放弃这项更改后再开始。', 'Aktualisiere die Beobachtungen oder verwirf die Änderung, bevor du eine neue beginnst.', 'Actualisez les observations ou abandonnez cette modification avant d’en commencer une autre.'],
  readSaved: ['Read saved tracking', '加载保存的跟踪设置', 'Gespeicherte Einstellungen laden', 'Charger les réglages enregistrés'],
  applyRetained: ['Apply retained tracking change', '重新应用跟踪更改', 'Beibehaltene Änderung anwenden', 'Réappliquer la modification du suivi'],
  discard: ['Discard retained change', '放弃这项更改', 'Beibehaltene Änderung verwerfen', 'Abandonner la modification conservée'],
  retryTracking: ['Retry loading tracking', '重新加载跟踪设置', 'Einstellungen erneut laden', 'Réessayer de charger le suivi'],
  refresh: ['Refresh tracking', '刷新跟踪记录', 'Verfolgung aktualisieren', 'Actualiser le suivi'],
  importLater: ['Import a later comparable batch from this source to see changes.', '导入同一来源后续的可比观察文件，即可查看岗位变化。', 'Importiere eine spätere vergleichbare Beobachtung derselben Quelle, um Änderungen zu sehen.', 'Importez un relevé comparable plus récent de cette source pour voir les évolutions.'],
  changes: ['Tracked changes', '已跟踪的岗位变化', 'Verfolgte Änderungen', 'Modifications suivies'],
  dateFrom: ['Observed', '观察日期', 'Beobachtungen vom', 'Observations du'],
  dateTo: ['to', '至', 'bis', 'au'],
  noChanges: ['No tracked changes match these conditions.', '暂无符合筛选条件的岗位变化。', 'Keine verfolgte Änderung entspricht diesen Filtern.', 'Aucune modification suivie ne correspond à ces filtres.'],
  jobChanges: ['Tracked job changes', '跟踪到的岗位变化', 'Verfolgte Änderungen an Stellenanzeigen', 'Modifications d’offres suivies'],
  moreChanges: ['Show more tracked changes', '显示更多岗位变化', 'Weitere verfolgte Änderungen anzeigen', 'Afficher plus de modifications suivies'],
  new: ['New', '新增', 'Neu', 'Nouvelle'],
  changed: ['Changed', '已更新', 'Geändert', 'Modifiée'],
  reposted: ['Reposted', '重新发布', 'Erneut veröffentlicht', 'Republiée'],
  observed: ['Observed', '观察日期', 'Beobachtet am', 'Observée le'],
  publicationUnknown: ['unknown', '未注明', 'nicht angegeben', 'non précisée'],
  fields: ['Changed fields', '变化内容', 'Geänderte Angaben', 'Informations modifiées'],
  previouslyObserved: ['Previously observed', '上次观察日期', 'Zuvor beobachtet am', 'Observation précédente du'],
  previousPublication: ['Previous publication', '原发布日期', 'Frühere Veröffentlichung', 'Publication précédente'],
  postingId: ['Posting ID: {0}', '岗位编号：{0}', 'Anzeigennummer: {0}', 'Référence de l’offre : {0}'],
  showCurrent: ['Show in observed postings', '在观察岗位中显示', 'Unter beobachteten Stellenanzeigen zeigen', 'Afficher dans les offres observées'],
  compareFields: ['Compare changed fields', '对比变化内容', 'Geänderte Angaben vergleichen', 'Comparer les informations modifiées'],
  priorObservation: ['Previous observation', '上次观察', 'Vorherige Beobachtung', 'Observation précédente'],
  currentObservation: ['Current observation', '本次观察', 'Aktuelle Beobachtung', 'Observation actuelle'],
  fieldUnknown: ['Value not stated', '未注明', 'Nicht angegeben', 'Non renseigné'],
  priorUnavailable: ['Previous value unavailable', '暂无上次的值', 'Frühere Angabe fehlt', 'Valeur précédente indisponible'],
  priorWorkplaces: ['Prior workplaces', '原工作地点', 'Frühere Arbeitsorte', 'Lieux de travail précédents'],
  currentWorkplaces: ['Current workplaces', '当前工作地点', 'Aktuelle Arbeitsorte', 'Lieux de travail actuels'],
  priorWorkplaceLink: ['Prior workplace source', '原工作地点来源', 'Quelle zum früheren Arbeitsort', 'Source du lieu de travail précédent'],
  currentWorkplaceLink: ['Current workplace source', '当前工作地点来源', 'Quelle zum aktuellen Arbeitsort', 'Source du lieu de travail actuel'],
  priorWorkplaceAria: ['Prior workplace source for {0} ({1})', '原工作地点「{0}」（{1}）的来源', 'Quelle zum früheren Arbeitsort {0} ({1})', 'Source du lieu de travail précédent « {0} » ({1})'],
  currentWorkplaceAria: ['Current workplace source for {0} ({1})', '当前工作地点「{0}」（{1}）的来源', 'Quelle zum aktuellen Arbeitsort {0} ({1})', 'Source du lieu de travail actuel « {0} » ({1})'],
  priorPosting: ['Prior source posting', '上次的招聘原文', 'Frühere Originalanzeige', 'Annonce précédente d’origine'],
  currentPosting: ['Current source posting', '本次的招聘原文', 'Aktuelle Originalanzeige', 'Annonce actuelle d’origine'],
  priorPostingAria: ['Prior source posting for {0}', '「{0}」的上次招聘原文', 'Frühere Originalanzeige für {0}', 'Annonce précédente d’origine pour « {0} »'],
  currentPostingAria: ['Current source posting for {0}', '「{0}」的本次招聘原文', 'Aktuelle Originalanzeige für {0}', 'Annonce actuelle d’origine pour « {0} »'],
  priorSource: ['Prior observation source', '上次观察的来源', 'Quelle der früheren Beobachtung', 'Source de l’observation précédente'],
  currentSource: ['Current observation source', '本次观察的来源', 'Quelle der aktuellen Beobachtung', 'Source de l’observation actuelle'],
  priorSourceAria: ['Prior observation source for {0}', '「{0}」的上次观察来源', 'Quelle der früheren Beobachtung für {0}', 'Source de l’observation précédente pour « {0} »'],
  currentSourceAria: ['Current observation source for {0}', '「{0}」的本次观察来源', 'Quelle der aktuellen Beobachtung für {0}', 'Source de l’observation actuelle pour « {0} »'],
  review: ['Changes to review', '待查看的岗位变化', 'Änderungen prüfen', 'Modifications à examiner'],
  pending: ['Pending', '待查看', 'Offen', 'À examiner'],
  later: ['Later', '稍后查看', 'Später', 'À revoir plus tard'],
  handled: ['Handled', '已处理', 'Bearbeitet', 'Traitée'],
  markPending: ['Mark pending', '标记为待查看', 'Als offen markieren', 'Marquer à examiner'],
  reviewLater: ['Review later', '稍后查看', 'Später prüfen', 'Examiner plus tard'],
  markHandled: ['Mark handled', '标记为已处理', 'Als bearbeitet markieren', 'Marquer comme traitée'],
  reviewSaved: ['Review status saved for {0}. {1}.', '已保存「{0}」的状态。{1}。', 'Status für „{0}“ gespeichert. {1}.', 'Statut enregistré pour « {0} ». {1}.'],
  reviewCounts: ['{0} pending · {1} later', '待查看 {0} 项 · 稍后查看 {1} 项', '{0} offen · {1} für später', '{0} à examiner · {1} pour plus tard'],
  reviewRetry: ['Retry loading review', '重新加载待查看的变化', 'Änderungen erneut laden', 'Recharger les modifications à examiner'],
  reviewRefresh: ['Refresh review', '刷新待查看的变化', 'Änderungen aktualisieren', 'Actualiser les modifications à examiner'],
  reviewReading: ['Reading saved review…', '正在加载岗位变化…', 'Gespeicherte Änderungen werden geladen…', 'Chargement des modifications enregistrées…'],
  reviewSaving: ['Saving review status…', '正在保存查看状态…', 'Status wird gespeichert…', 'Enregistrement du statut…'],
  reviewLastShown: ['Showing the last saved review.', '仍可查看上次加载的变化。', 'Die zuletzt geladenen Änderungen bleiben sichtbar.', 'Les dernières modifications chargées restent affichées.'],
  reviewNone: ['No tracked changes to review.', '暂无待查看的岗位变化。', 'Es gibt keine Änderungen zu prüfen.', 'Aucune modification à examiner.'],
  reviewStatus: ['Review status', '查看状态', 'Prüfstatus', 'Statut de l’examen'],
  reviewStatusAria: ['Review status for {0}', '「{0}」的查看状态', 'Prüfstatus für {0}', 'Statut de l’examen pour « {0} »'],
  reviewMore: ['Show more review items', '显示更多待查看的变化', 'Weitere Änderungen anzeigen', 'Afficher plus de modifications'],
  reviewReadFailed: ['Could not read the saved review. Try again.', '无法加载待查看的变化，请重试。', 'Die Änderungen konnten nicht geladen werden. Versuche es erneut.', 'Impossible de charger les modifications enregistrées. Réessayez.'],
  reviewWriteFailed: ['Could not confirm the saved status. Read the saved review before choosing again.', '暂时无法确认状态已保存，请先重新加载变化列表。', 'Der Status konnte nicht bestätigt werden. Lade die Änderungen, bevor du erneut auswählst.', 'Impossible de confirmer le statut. Rechargez les modifications avant de choisir à nouveau.'],
  reviewSettingsChanged: ['Saved tracking conditions changed. Use Refresh tracking to review the current conditions.', '跟踪筛选条件已变更，请刷新跟踪记录。', 'Die gespeicherten Filter haben sich geändert. Aktualisiere die Verfolgung, um die aktuellen Filter zu sehen.', 'Les filtres du suivi ont changé. Actualisez le suivi pour voir les filtres actuels.'],
  reviewBatchChanged: ['A newer tracked observation is available. Read the saved review before choosing again.', '已有更新的观察记录，请先重新加载变化列表。', 'Eine neuere Beobachtung liegt vor. Lade die Änderungen, bevor du erneut auswählst.', 'Un relevé plus récent est disponible. Rechargez les modifications avant de choisir à nouveau.'],
  reviewOrigin: ['Open the original data file and reload the review.', '请打开原始数据文件，再重新加载变化列表。', 'Öffne die ursprüngliche Datendatei und lade die Änderungen erneut.', 'Ouvrez le fichier de données d’origine, puis rechargez les modifications.'],
  reviewChanged: ['The saved review changed. Read the latest status before choosing again.', '已有新的查看状态，请先重新加载变化列表。', 'Der gespeicherte Prüfstatus hat sich geändert. Lade die Änderungen, bevor du erneut auswählst.', 'Le statut a changé. Rechargez les modifications avant de choisir à nouveau.'],
} as const

export const trackingFieldLabels = {
  title: [changedFieldLabels.title, '标题', 'Titel', 'Titre'],
  employer: [changedFieldLabels.employer, '雇主', 'Arbeitgeber', 'Employeur'],
  role: [changedFieldLabels.role, '岗位', 'Tätigkeit', 'Poste'],
  industry: [changedFieldLabels.industry, '行业', 'Branche', 'Secteur'],
  source_url: [changedFieldLabels.source_url, '招聘链接', 'Link zur Anzeige', 'Lien de l’annonce'],
  published_on: [changedFieldLabels.published_on, '发布日期', 'Veröffentlichungsdatum', 'Date de publication'],
  region: [changedFieldLabels.region, '地区', 'Region', 'Région'],
  work_mode: [changedFieldLabels.work_mode, '办公方式', 'Arbeitsform', 'Mode de travail'],
  workplaces: [changedFieldLabels.workplaces, '工作地点', 'Arbeitsorte', 'Lieux de travail'],
  posted_workplace_address: [changedFieldLabels.posted_workplace_address, '雇主注明的地址', 'Vom Arbeitgeber angegebene Adresse', 'Adresse indiquée par l’employeur'],
} as const satisfies Record<keyof typeof changedFieldLabels, readonly [string, string, string, string]>

export type TrackingMessage = keyof typeof messages

export function useTrackingCopy() {
  const { language, copy: observedCopy, regionLabel } = useMarketObservedCopy()
  const index = languages.indexOf(language)
  function copy(key: TrackingMessage, ...values: (string | number)[]) {
    return messages[key][index].replace(/\{(\d)\}/g, (slot, position: string) => {
      const value = values[Number(position)]
      return typeof value === 'number' ? value.toLocaleString(language) : value ?? slot
    })
  }
  function day(value: string) {
    return formatDate(value, language)
  }
  function conditions({ region, role }: TrackingConditions) {
    const place = region === 'unknown' ? observedCopy('unknownRegion') : region ? regionLabel(region) : observedCopy('allRegions')
    return `${role ?? observedCopy('allRoles')} · ${place}`
  }
  function distinguish(rows: Parameters<typeof trackedChangeDistinctions>[0]) {
    return trackedChangeDistinctions(rows, id => copy('postingId', id), value => `${copy('observed')} ${day(value)}`)
  }
  return { copy, day, conditions, distinguish, observedCopy, regionLabel, language,
    field: (name: keyof typeof trackingFieldLabels) => trackingFieldLabels[name][index] }
}
