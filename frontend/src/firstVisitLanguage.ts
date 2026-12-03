import { createContext, useContext } from 'react'

export const languages = ['en', 'zh-CN', 'de', 'fr'] as const
export type Language = typeof languages[number]
export const FirstVisitLanguage = createContext<Language>('en')

const messages = {
  language: ['Language', '界面语言', 'Sprache', 'Langue'],
  navigation: ['Main navigation', '主导航', 'Hauptnavigation', 'Navigation principale'],
  home: ['Home', '首页', 'Übersicht', 'Accueil'],
  market: ['Market', '就业市场', 'Arbeitsmarkt', 'Marché'],
  library: ['Card library', '岗位卡库', 'Stellenkarten', 'Fiches de poste'],
  import: ['Import posting', '导入招聘信息', 'Stellenanzeige importieren', 'Importer une offre'],
  history: ['Import history', '导入记录', 'Importverlauf', 'Historique des imports'],
  activity: ['Activity', '求职记录', 'Aktivitäten', 'Activité'],
  settings: ['Settings', '设置', 'Einstellungen', 'Paramètres'],
  providers: ['Providers', '服务提供方', 'Anbieter', 'Fournisseurs'],
  addProvider: ['Add provider', '添加服务提供方', 'Anbieter hinzufügen', 'Ajouter un fournisseur'],
  refreshProviders: ['Refresh providers', '刷新服务提供方', 'Anbieter aktualisieren', 'Actualiser les fournisseurs'],
  refreshApi: ['Refresh providers and parsing settings', '刷新服务提供方和分析设置', 'Anbieter und Analyseeinstellungen aktualisieren', 'Actualiser les fournisseurs et les paramètres d’analyse'],
  loadProviders: ['Loading providers…', '正在加载服务提供方…', 'Anbieter werden geladen…', 'Chargement des fournisseurs…'],
  noProviders: ['No providers added yet. Add a provider to save its configuration and API key.', '尚无服务提供方。添加后即可保存配置和 API 密钥。', 'Füge einen Anbieter hinzu, um seine Einstellungen und den API-Schlüssel zu speichern.', 'Ajoutez un fournisseur pour enregistrer sa configuration et sa clé API.'],
  parsing: ['Posting parsing', '招聘信息分析', 'Anzeigenanalyse', 'Analyse des offres'],
  editParsing: ['Edit parsing settings', '编辑分析设置', 'Analyseeinstellungen bearbeiten', 'Modifier les paramètres d’analyse'],
  noOpenAI: ['No OpenAI provider is available. Add an OpenAI provider above to configure parsing.', '请在上方添加 OpenAI 服务提供方以配置分析。', 'Füge oben einen OpenAI-Anbieter hinzu, um die Analyse einzurichten.', 'Ajoutez un fournisseur OpenAI ci-dessus pour configurer l’analyse.'],
  settingsSections: ['Settings sections', '设置分类', 'Einstellungsbereiche', 'Rubriques des paramètres'],
  profile: ['Profile', '个人资料', 'Profil', 'Profil'],
  return: ['Back to posting', '返回招聘信息', 'Zurück zur Anzeige', 'Revenir à l’offre'],
  loadHome: ['Loading Home…', '正在加载首页…', 'Übersicht wird geladen…', 'Chargement de l’accueil…'],
  loadImport: ['Loading import…', '正在加载导入…', 'Import wird geladen…', 'Chargement de l’import…'],
  loadSettings: ['Loading settings…', '正在加载设置…', 'Einstellungen werden geladen…', 'Chargement des paramètres…'],
  avatar: ['Profile avatar', '个人头像', 'Profilbild', 'Avatar du profil'],
  intro: ['See what a job asks of you', '看清一份岗位的要求', 'Auf einen Blick: Was verlangt die Stelle?', 'Comprenez ce qu’une offre attend de vous'],
  introDetail: ['See the deadline, pay and requirements alongside the original posting.', '对照招聘原文查看截止日期、薪酬和要求。', 'Sieh Frist, Vergütung und Anforderungen direkt neben der Anzeige.', 'Comparez la date limite, la rémunération et les exigences avec l’annonce originale.'],
  sample: ['Try a sample posting', '查看示例岗位', 'Beispielanzeige ansehen', 'Découvrir un exemple d’offre'],
  own: ['Paste your own', '粘贴自己的招聘信息', 'Eigene Anzeige einfügen', 'Coller votre offre'],
  example: ['Fictional example', '虚构示例', 'Fiktives Beispiel', 'Exemple fictif'],
  sampleDialog: ['Sample posting', '示例岗位', 'Beispielanzeige', 'Exemple d’offre'],
  deadline: ['Application deadline', '申请截止日期', 'Bewerbungsfrist', 'Date limite de candidature'],
  pay: ['Pay', '薪酬', 'Vergütung', 'Rémunération'],
  requirements: ['Requirements', '要求', 'Anforderungen', 'Exigences'],
  original: ['Original posting', '招聘原文', 'Originalanzeige', 'Annonce originale'],
  hourly: ['per hour', '每小时', 'pro Stunde', 'par heure'],
  close: ['Close', '关闭', 'Schließen', 'Fermer'],
  source: ['Posting source', '招聘信息来源', 'Quelle der Anzeige', 'Source de l’offre'],
  text: ['Text', '文字', 'Text', 'Texte'],
  link: ['Link', '链接', 'Link', 'Lien'],
  postingText: ['Posting text', '招聘文字', 'Anzeigentext', 'Texte de l’offre'],
  postingLink: ['Posting link', '招聘链接', 'Anzeigenlink', 'Lien vers l’offre'],
  pasteText: ['Paste a job posting here', '在此粘贴招聘信息', 'Stellenanzeige hier einfügen', 'Collez une offre ici'],
  pasteLink: ['Paste a job posting link', '粘贴招聘链接', 'Link zur Stellenanzeige einfügen', 'Collez le lien de l’offre'],
  invalidLink: ['Enter an HTTP or HTTPS job posting link.', '请输入 HTTP 或 HTTPS 招聘链接。', 'Gib einen HTTP- oder HTTPS-Link zur Anzeige ein.', 'Saisissez un lien HTTP ou HTTPS vers l’offre.'],
  countOne: ['character', '个字符', 'Zeichen', 'caractère'],
  countMany: ['characters', '个字符', 'Zeichen', 'caractères'],
  analyze: ['Analyze', '分析', 'Analysieren', 'Analyser'],
  analyzing: ['Analyzing…', '正在分析…', 'Analyse läuft…', 'Analyse en cours…'],
  key: ['Add an OpenAI API key to analyze your posting.', '添加 OpenAI API 密钥后即可分析这份招聘信息。', 'Füge einen OpenAI-API-Schlüssel hinzu, um die Anzeige zu analysieren.', 'Ajoutez une clé API OpenAI pour analyser l’offre.'],
  configuration: ['Check your posting analysis settings and try again.', '请检查招聘信息分析的设置，再试一次。', 'Prüfe die Einstellungen für die Anzeigenanalyse und versuche es erneut.', 'Vérifiez les paramètres d’analyse de l’offre, puis réessayez.'],
  parseRetry: ['We couldn’t analyze this posting. Try again.', '暂时无法分析这份招聘信息，请重试。', 'Die Anzeige konnte nicht analysiert werden. Versuche es erneut.', 'Impossible d’analyser cette offre. Réessayez.'],
  addKey: ['Add API key', '添加 API 密钥', 'API-Schlüssel hinzufügen', 'Ajouter une clé API'],
  openApi: ['Review API settings', '查看 API 设置', 'API-Einstellungen prüfen', 'Vérifier les paramètres API'],
  retry: ['Try again', '重试', 'Erneut versuchen', 'Réessayer'],
  failed: ['Analysis unsuccessful', '分析未成功', 'Analyse fehlgeschlagen', 'Analyse non aboutie'],
} as const

export function useFirstVisitLanguage() {
  const language = useContext(FirstVisitLanguage)
  const index = languages.indexOf(language)
  return { language, t: (key: keyof typeof messages) => messages[key][index] }
}
