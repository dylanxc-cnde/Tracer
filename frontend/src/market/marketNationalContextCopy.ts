import { languages } from '../firstVisitLanguage'
import type { Language } from '../firstVisitLanguage'

const messages = {
  scope: ['Monthly stock of positions reported to the German employment agencies and jobcentres. The Germany total includes some reported jobs with a workplace abroad.', '按月统计向德国就业机构和就业中心登记的在招岗位。德国总数也包括部分工作地点在国外的登记岗位。', 'Monatlicher Bestand der bei Arbeitsagenturen und Jobcentern gemeldeten Stellen. Die Deutschlandzahl umfasst auch einige gemeldete Stellen mit Arbeitsort im Ausland.', 'Nombre mensuel de postes déclarés aux agences pour l’emploi et aux centres d’emploi allemands. Le total inclut certains postes dont le lieu de travail est à l’étranger.'],
  coverage: ['This national measure covers registered, unsubsidised positions. It does not measure all vacancies or student jobs, and is independent of your imported postings and filters.', '这项全国统计覆盖已登记且不受补贴的岗位，不代表所有空缺或学生岗位，也不会随你导入的岗位或筛选条件变化。', 'Diese bundesweite Statistik erfasst gemeldete, ungeförderte Stellen. Sie umfasst weder alle offenen Stellen noch gezielt Studierendenjobs und gilt unabhängig von deinen importierten Anzeigen und Filtern.', 'Cette statistique nationale porte sur les postes déclarés et non subventionnés. Elle ne recense pas toutes les offres ni spécifiquement les emplois étudiants et reste indépendante de vos imports et de vos filtres.'],
  edition: ['GENESIS table version', 'GENESIS 数据版本', 'Stand der GENESIS-Tabelle', 'Version du tableau GENESIS'],
  caption: ['Monthly stock of registered vacant positions', '登记在招岗位月度存量', 'Monatlicher Bestand gemeldeter offener Stellen', 'Nombre mensuel de postes vacants déclarés'],
  month: ['Month', '月份', 'Monat', 'Mois'],
  positions: ['Positions', '岗位数', 'Stellen', 'Postes'],
  unavailable: ['Unavailable', '暂无数据', 'Nicht verfügbar', 'Indisponible'],
  dataFrom: ['Data from', '数据来自', 'Daten von', 'Données de'],
  period: ['.', '。', '.', '.'],
  adaptation: ['Tracer selected these months and reformatted their labels and counts. The source marker “...” appears as “Unavailable.” Published counts are unchanged. Tracer added the bars to show relative counts.', 'Tracer 选取这些月份，统一月份与数字的显示格式，并把来源中的「...」显示为「暂无数据」。发布的岗位数保持原值，条形用于对比岗位数量。', 'Tracer hat diese Monate ausgewählt und die Monatsnamen und Zahlen einheitlich formatiert. Das Zeichen „...“ der Quelle erscheint als „Nicht verfügbar“. Die veröffentlichten Werte bleiben unverändert. Die Balken helfen beim Vergleich der Stellenzahlen.', 'Tracer a sélectionné ces mois et harmonisé l’affichage des libellés et des nombres. Le symbole « ... » de la source s’affiche comme « Indisponible ». Les chiffres publiés restent inchangés. Les barres permettent de comparer les nombres de postes.'],
  openTable: ['Open GENESIS table', '打开 GENESIS 表', 'GENESIS-Tabelle öffnen', 'Ouvrir le tableau GENESIS'],
  methodology: ['BA methodology', '德国联邦就业局统计方法', 'Methodik der Bundesagentur für Arbeit', 'Méthodologie de l’Agence fédérale pour l’emploi'],
  loading: ['Loading national snapshot…', '正在加载德国劳动力市场数据…', 'Arbeitsmarktdaten werden geladen…', 'Chargement des statistiques du marché du travail…'],
  refreshing: ['Refreshing national snapshot…', '正在刷新德国劳动力市场数据…', 'Arbeitsmarktdaten werden aktualisiert…', 'Actualisation des statistiques du marché du travail…'],
  failed: ['Could not load the national snapshot.', '暂时无法加载德国劳动力市场数据。', 'Die Arbeitsmarktdaten konnten nicht geladen werden.', 'Impossible de charger les statistiques du marché du travail.'],
  retained: ['The last loaded snapshot is still available.', '仍可查看上次加载的数据。', 'Die zuletzt geladenen Daten bleiben verfügbar.', 'Les dernières données chargées restent disponibles.'],
  retry: ['Retry loading national snapshot', '重新加载劳动力市场数据', 'Arbeitsmarktdaten erneut laden', 'Recharger les statistiques du marché du travail'],
} as const

export function nationalContextCopy(language: Language) {
  const index = languages.indexOf(language)
  return (key: keyof typeof messages) => messages[key][index]
}
