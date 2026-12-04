import { languages, useFirstVisitLanguage } from '../firstVisitLanguage'

const messages = {
  loading: ['Loading watchlist…', '正在加载关注列表…', 'Beobachtungsliste wird geladen…', 'Chargement des offres suivies…'],
  empty: ['No watched jobs yet.', '暂无关注的岗位。', 'Noch keine Stellen auf der Beobachtungsliste.', 'Aucune offre suivie pour le moment.'],
  readFailed: ['Could not load watchlist.', '暂时无法加载关注列表。', 'Die Beobachtungsliste konnte nicht geladen werden.', 'Impossible de charger les offres suivies.'],
  reload: ['Retry loading watchlist', '重新加载关注列表', 'Beobachtungsliste erneut laden', 'Recharger les offres suivies'],
  updated: ['Watchlist updated.', '已更新关注列表。', 'Beobachtungsliste aktualisiert.', 'Liste des offres suivies mise à jour.'],
  refreshed: ['Watchlist refreshed.', '已刷新关注列表。', 'Beobachtungsliste neu geladen.', 'Liste des offres suivies rechargée.'],
  stillWatching: ['The newer watch is still active.', '该岗位仍在关注列表中。', 'Die Stelle steht weiterhin auf der Beobachtungsliste.', 'Cette offre est toujours suivie.'],
  dismissed: ['Pending watchlist change dismissed.', '已取消本次关注变更。', 'Änderung der Beobachtungsliste verworfen.', 'Modification du suivi abandonnée.'],
  saveFailed: ['Could not update watchlist. Try again.', '暂时无法更新关注列表，请重试。', 'Die Beobachtungsliste konnte nicht aktualisiert werden. Versuche es erneut.', 'Impossible de mettre à jour les offres suivies. Réessayez.'],
  watch: ['Watch', '关注', 'Beobachten:', 'Suivre'],
  stop: ['Stop watching', '取消关注', 'Nicht mehr beobachten', 'Ne plus suivre'],
  pendingJob: ['saved job', '已收藏的岗位', 'gespeicherte Stelle', 'l’offre enregistrée'],
  pendingNotApplied: ['The watchlist does not reflect this change.', '关注列表中没有看到这次变更。', 'Diese Änderung ist in der Beobachtungsliste nicht sichtbar.', 'Cette modification ne figure pas dans les offres suivies.'],
  retryChange: ['Retry same change', '重试这次变更', 'Änderung erneut versuchen', 'Réessayer la modification'],
  dismissChange: ['Dismiss change', '取消这次变更', 'Änderung verwerfen', 'Abandonner la modification'],
  alreadyWatched: ['This saved job was watched again. Check the watchlist to refresh it.', '这个岗位已被重新关注，请查看最新的关注列表。', 'Die Stelle wurde erneut hinzugefügt. Lade die Beobachtungsliste neu.', 'Cette offre a été suivie de nouveau. Rechargez la liste des offres suivies.'],
  unknownChange: ['Change outcome unknown. Check the watchlist before trying again.', '暂时无法确认变更结果，请先查看关注列表。', 'Lade vor einem neuen Versuch die Beobachtungsliste, um die Änderung zu prüfen.', 'Consultez les offres suivies pour vérifier la modification avant de réessayer.'],
  check: ['Check watchlist', '查看关注列表', 'Beobachtungsliste prüfen', 'Vérifier les offres suivies'],
  add: ['Add to watchlist', '添加到关注列表', 'Zur Beobachtungsliste hinzufügen', 'Ajouter aux offres suivies'],
  choose: ['Saved job to watch', '要关注的已收藏岗位', 'Gespeicherte Stelle zum Beobachten', 'Offre enregistrée à suivre'],
  noOtherJobs: ['No unwatched saved jobs', '已收藏岗位均已关注', 'Alle gespeicherten Stellen werden beobachtet', 'Toutes les offres enregistrées sont suivies'],
  watchJob: ['Watch job', '关注岗位', 'Stelle beobachten', 'Suivre l’offre'],
  list: ['Watched jobs', '关注的岗位', 'Beobachtete Stellen', 'Offres suivies'],
  unavailableJob: ['Saved job details unavailable', '岗位详情不可用', 'Stellendetails nicht verfügbar', 'Détails de l’offre indisponibles'],
  lastCheck: ['Last source check', '最近一次来源核查', 'Letzte Quellenprüfung', 'Dernière vérification de la source'],
  unavailableCheck: ['Source check unavailable.', '来源核查结果不可用。', 'Quellenprüfung nicht verfügbar.', 'Vérification de la source indisponible.'],
} as const

export type WatchlistMessage = keyof typeof messages

export function useMarketWatchlistCopy() {
  const { language } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  return (key: WatchlistMessage) => messages[key][index]
}
