import { languages, useFirstVisitLanguage } from '../firstVisitLanguage'

const messages = {
  savedJobs: ['Saved jobs', '已收藏的岗位', 'Gespeicherte Stellen', 'Offres enregistrées'],
  loadingJobs: ['Loading saved jobs…', '正在加载已收藏的岗位…', 'Gespeicherte Stellen werden geladen…', 'Chargement des offres enregistrées…'],
  jobsReadFailed: ['Could not load saved jobs.', '暂时无法加载已收藏的岗位。', 'Gespeicherte Stellen konnten nicht geladen werden.', 'Impossible de charger les offres enregistrées.'],
  retryJobs: ['Retry loading saved jobs', '重新加载已收藏的岗位', 'Gespeicherte Stellen erneut laden', 'Recharger les offres enregistrées'],
  refreshLibrary: ['Refresh card library', '刷新岗位卡库', 'Stellenkarten aktualisieren', 'Actualiser les fiches de poste'],
  refreshing: ['Refreshing…', '正在刷新…', 'Wird aktualisiert…', 'Actualisation…'],
  openingCard: ['Opening saved card…', '正在打开岗位卡…', 'Stellenkarte wird geöffnet…', 'Ouverture de la fiche de poste…'],
  savedOne: ['{n} saved job', '{n} 个已收藏的岗位', '{n} gespeicherte Stelle', '{n} offre enregistrée'],
  savedMany: ['{n} saved jobs', '{n} 个已收藏的岗位', '{n} gespeicherte Stellen', '{n} offres enregistrées'],
  emptyLibrary: ['No saved jobs yet', '暂无已收藏的岗位', 'Noch keine Stellen gespeichert', 'Aucune offre enregistrée'],
  savedFromImport: ['Jobs you save from an import will appear here.', '导入并收藏的岗位会显示在这里。', 'Hier erscheinen Stellen, die du nach dem Import speicherst.', 'Les offres que vous enregistrez après importation apparaissent ici.'],
  unknownPosition: ['Unknown position', '岗位名称未注明', 'Stellentitel fehlt', 'Intitulé du poste non précisé'],
  unknownCompany: ['Unknown company', '公司未注明', 'Unternehmen nicht angegeben', 'Entreprise non précisée'],
  unknownLocation: ['Unknown location', '工作地点未注明', 'Arbeitsort nicht angegeben', 'Lieu de travail non précisé'],
  unknownMode: ['Work mode not specified', '工作方式未注明', 'Arbeitsform nicht angegeben', 'Mode de travail non précisé'],
  onsite: ['Onsite', '现场办公', 'Vor Ort', 'Sur site'],
  hybrid: ['Hybrid', '混合办公', 'Hybrid', 'Hybride'],
  remote: ['Remote', '远程办公', 'Remote', 'À distance'],
  field_based: ['Field Based', '外勤', 'Außendienst', 'Sur le terrain'],
  other: ['Other', '其他', 'Sonstiges', 'Autre'],
  cardId: ['Card ID', '岗位卡编号', 'Kartennummer', 'Identifiant de la fiche'],
  atCompany: ['at', '·', 'bei', 'chez'],
  viewDetails: ['View details', '查看详情', 'Details ansehen', 'Voir la fiche'],
  firstVersion: ['View first card version', '查看初版岗位卡', 'Erste Kartenversion anzeigen', 'Voir la première version de la fiche'],
  deleteJob: ['Delete', '删除', 'Löschen', 'Supprimer'],
  deleteCard: ['Delete card', '删除岗位卡', 'Stellenkarte löschen', 'Supprimer la fiche'],
  deleting: ['Deleting', '正在删除', 'Wird gelöscht', 'Suppression'],
  observedJobs: ['Explore observed jobs', '浏览观察岗位', 'Beobachtete Stellen ansehen', 'Explorer les offres observées'],
  nationalContext: ['German labour market context', '德国劳动力市场概况', 'Deutscher Arbeitsmarkt im Überblick', 'Le marché du travail allemand'],
  watchlist: ['Watchlist', '关注列表', 'Beobachtungsliste', 'Offres suivies'],
  savedDecisions: ['Saved decisions', '已保存的求职决定', 'Gespeicherte Entscheidungen', 'Décisions enregistrées'],
  roleDomains: ['Role domains in saved jobs', '已收藏岗位的工作领域', 'Tätigkeitsbereiche gespeicherter Stellen', 'Domaines d’activité des offres enregistrées'],
  relatedJobs: ['Related saved jobs', '相关的已收藏岗位', 'Ähnliche gespeicherte Stellen', 'Offres enregistrées similaires'],
  compareDomains: ['Compare the work areas of jobs you’ve saved.', '对比已收藏岗位的工作领域。', 'Vergleiche die Tätigkeitsbereiche deiner gespeicherten Stellen.', 'Comparez les domaines d’activité de vos offres enregistrées.'],
  relatedEmpty: ['No saved jobs yet.', '暂无已收藏的岗位。', 'Noch keine Stellen gespeichert.', 'Aucune offre enregistrée.'],
  chooseReference: ['Choose a reference saved job to see related saved jobs.', '选择一个已收藏岗位，查看相似岗位。', 'Wähle eine gespeicherte Stelle, um ähnliche Stellen zu finden.', 'Choisissez une offre enregistrée pour en voir de similaires.'],
  noDomains: ['This saved job has no work areas listed.', '这个岗位未注明工作领域。', 'Für diese Stelle sind keine Tätigkeitsbereiche angegeben.', 'Aucun domaine d’activité n’est indiqué pour cette offre.'],
  noRelated: ['No other saved jobs share a role domain.', '其他已收藏岗位没有相同的工作领域。', 'Keine andere gespeicherte Stelle hat einen gemeinsamen Tätigkeitsbereich.', 'Aucune autre offre enregistrée ne partage un domaine d’activité.'],
  referenceJob: ['Reference saved job', '作为对照的已收藏岗位', 'Gespeicherte Stelle zum Vergleich', 'Offre enregistrée de référence'],
  chooseSavedJob: ['Choose a saved job', '选择已收藏的岗位', 'Gespeicherte Stelle wählen', 'Choisissez une offre enregistrée'],
  sharedDomains: ['Shared role domains', '相同的工作领域', 'Gemeinsame Tätigkeitsbereiche', 'Domaines d’activité communs'],
  viewSaved: ['View saved job', '查看已收藏岗位', 'Gespeicherte Stelle ansehen', 'Voir l’offre enregistrée'],
  compareMatches: ['Compare saved matches', '对比已保存的匹配评估', 'Gespeicherte Bewertungen vergleichen', 'Comparer les évaluations enregistrées'],
} as const

export function useJobPageCopy() {
  const { language, t } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  return { language, t, copy: (key: keyof typeof messages) => messages[key][index] }
}
