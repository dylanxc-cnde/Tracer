import { languages } from '../../firstVisitLanguage'
import type { Language } from '../../firstVisitLanguage'

const copy = {
  qualification: ['qualification', '学历或资质', 'Abschluss oder Qualifikation', 'Diplôme ou qualification'],
  skill: ['skill', '技能', 'Fähigkeit', 'Compétence'],
  language: ['language', '语言', 'Sprache', 'Langue'],
  experience: ['experience', '经历', 'Erfahrung', 'Expérience'],
  certificate: ['certificate', '证书', 'Zertifikat', 'Certificat'],
  work_type: ['work type', '雇佣类型', 'Beschäftigungsart', 'Type de contrat'],
  location: ['location', '地点', 'Ort', 'Lieu'],
  office: ['work arrangement', '办公方式', 'Arbeitsmodell', 'Mode de travail'],
  hours: ['hours', '工时', 'Arbeitszeit', 'Temps de travail'],
  salary: ['salary', '薪酬', 'Gehalt', 'Rémunération'],
  availability: ['availability', '可入职时间', 'Verfügbarkeit', 'Disponibilité'],
  required: ['Required', '必须满足', 'Erforderlich', 'Indispensable'],
  preferred: ['Preferred', '优先考虑', 'Bevorzugt', 'Souhaité'],
  unknown: ['Priority unknown', '优先级未定', 'Priorität offen', 'Priorité non définie'],
  loadError: ['Could not load local data. Try reading again.', '暂时无法加载你的资料，请重试。', 'Deine Angaben konnten nicht geladen werden. Versuche es erneut.', 'Impossible de charger vos informations. Réessayez.'],
  invalid: ['Check the entries and confirmed evidence. This change was rejected.', '暂时无法保存，请检查填写内容后重试。', 'Die Änderungen konnten nicht gespeichert werden. Überprüfe deine Angaben und versuche es erneut.', 'Impossible d’enregistrer les modifications. Vérifiez les champs et réessayez.'],
  conflict: ['Inputs changed. Read saved data and compare before confirming again.', '已保存的内容有更新，请先查看并比较。', 'Die gespeicherten Angaben haben sich geändert. Rufe sie auf und vergleiche sie mit deinem Entwurf.', 'Les informations enregistrées ont changé. Consultez-les et comparez-les à votre brouillon.'],
  uncertain: ['Could not confirm the save. Check the saved version.', '暂时无法确认是否已保存，请查看已保存的内容。', 'Das Speichern konnte nicht bestätigt werden. Rufe die gespeicherten Angaben auf.', 'Impossible de confirmer l’enregistrement. Consultez les informations enregistrées.'],
  readError: ['Could not read saved data. Try again.', '暂时无法读取已保存的内容，请重试。', 'Die gespeicherten Angaben konnten nicht geladen werden. Versuche es erneut.', 'Impossible de lire les informations enregistrées. Réessayez.'],
  draftKept: ['Your draft is still here. Check the entries, then confirm and save again.', '草稿仍在。检查各项内容后，重新确认并保存。', 'Dein Entwurf ist noch da. Überprüfe die Angaben, bestätige sie und speichere erneut.', 'Votre brouillon est toujours là. Vérifiez les champs, puis confirmez et enregistrez à nouveau.'],
  read: ['Saved data read.', '已加载保存的内容。', 'Gespeicherte Angaben geladen.', 'Informations enregistrées chargées.'],
  compare: ['Compare the saved version with your draft below.', '请将已保存的内容与下方草稿对照。', 'Vergleiche die gespeicherte Fassung mit deinem Entwurf unten.', 'Comparez la version enregistrée avec votre brouillon ci-dessous.'],
  loading: ['Loading…', '正在加载…', 'Wird geladen…', 'Chargement…'],
  working: ['Working…', '正在处理…', 'Wird bearbeitet…', 'Traitement…'],
  retry: ['Try again', '重试', 'Erneut versuchen', 'Réessayer'],
  readProfile: ['Read saved Profile', '查看已保存的个人资料', 'Gespeicherten Werdegang ansehen', 'Consulter le parcours enregistré'],
  readGoal: ['Read saved Goal', '查看已保存的求职偏好', 'Gespeicherte Jobwünsche ansehen', 'Consulter les préférences enregistrées'],
  savedVersion: ['Saved version for comparison', '已保存的版本', 'Gespeicherte Fassung zum Vergleich', 'Version enregistrée à comparer'],
  noVersion: ['No saved document', '暂无已保存的内容', 'Noch keine gespeicherten Angaben', 'Aucune information enregistrée'],
  useSavedHelp: ['Using the saved version replaces this draft.', '使用已保存的版本会替换当前草稿。', 'Die gespeicherte Fassung ersetzt deinen Entwurf.', 'La version enregistrée remplacera votre brouillon.'],
  useSaved: ['Use saved version', '使用已保存的版本', 'Gespeicherte Fassung verwenden', 'Utiliser la version enregistrée'],
  adopted: ['Saved version adopted.', '已使用保存的版本。', 'Gespeicherte Fassung übernommen.', 'Version enregistrée reprise.'],
  savedLabel: ['Saved · confirmed by you', '已保存 · 你已确认', 'Gespeichert · von dir bestätigt', 'Enregistré · confirmé par vous'],
  lookingFor: ['Looking for', '求职目标', 'Ich suche', 'Je recherche'],
  refreshProfile: ['Refresh saved background and skills', '刷新已保存的经历和技能', 'Werdegang und Kenntnisse neu laden', 'Actualiser le parcours et les compétences'],
  refreshGoal: ['Refresh saved job preferences', '刷新已保存的求职偏好', 'Jobwünsche neu laden', 'Actualiser les préférences de recherche'],
  editProfile: ['Edit background and skills', '编辑经历和技能', 'Werdegang und Kenntnisse bearbeiten', 'Modifier le parcours et les compétences'],
  editGoal: ['Edit job preferences', '编辑求职偏好', 'Jobwünsche bearbeiten', 'Modifier les préférences de recherche'],
  profileHint: ['Add only background, skills and experience you can confirm.', '只填写你能确认的经历和技能。', 'Gib nur Kenntnisse und Erfahrungen an, die du bestätigen kannst.', 'Indiquez uniquement le parcours et les compétences que vous pouvez confirmer.'],
  goalHint: ['Describe what you are looking for in your next job.', '写下你对下一份工作的期待。', 'Beschreibe, was du dir von deiner nächsten Stelle wünschst.', 'Décrivez ce que vous recherchez dans votre prochain emploi.'],
  objective: ['Objective (optional)', '求职目标（选填）', 'Berufliches Ziel (optional)', 'Objectif (facultatif)'],
  skip: ['Skip / unknown', '可留空', 'Kann frei bleiben', 'Peut rester vide'],
  emptyDraft: ['You can leave this section empty.', '这一部分可以留空。', 'Du kannst diesen Abschnitt leer lassen.', 'Vous pouvez laisser cette section vide.'],
  profileEntry: ['Background or skill {number}', '第 {number} 项经历或技能', 'Kenntnis oder Erfahrung {number}', 'Élément de parcours ou compétence {number}'],
  goalEntry: ['Preference {number}', '第 {number} 项偏好', 'Jobwunsch {number}', 'Préférence {number}'],
  removeProfile: ['Remove entry {number}', '移除第 {number} 项', 'Eintrag {number} entfernen', 'Supprimer l’élément {number}'],
  removeGoal: ['Remove preference {number}', '移除第 {number} 项偏好', 'Jobwunsch {number} entfernen', 'Supprimer la préférence {number}'],
  type: ['Type', '类别', 'Kategorie', 'Catégorie'],
  fact: ['Confirmed fact', '已确认的信息', 'Bestätigte Angabe', 'Information confirmée'],
  missingFact: ['Enter a fact to save.', '请填写要保存的信息。', 'Gib eine Angabe ein.', 'Saisissez une information.'],
  missingPreference: ['Enter a preference to save.', '请填写要保存的偏好。', 'Gib einen Wunsch ein.', 'Saisissez une préférence.'],
  preference: ['Preference', '偏好', 'Wunsch', 'Préférence'],
  priority: ['Priority', '优先级', 'Priorität', 'Priorité'],
  profileDetail: ['Supporting details (optional)', '补充说明（选填）', 'Ergänzende Angaben (optional)', 'Précisions (facultatif)'],
  goalDetail: ['Additional details (optional)', '补充说明（选填）', 'Weitere Angaben (optional)', 'Précisions (facultatif)'],
  addProfile: ['Add background or skill', '添加经历或技能', 'Kenntnis oder Erfahrung hinzufügen', 'Ajouter un élément de parcours ou une compétence'],
  addGoal: ['Add preference', '添加偏好', 'Jobwunsch hinzufügen', 'Ajouter une préférence'],
  confirmProfile: ['I confirm these facts and supporting details, including removals.', '我确认这些信息、补充说明及删除项。', 'Ich bestätige diese Angaben und Ergänzungen sowie die entfernten Einträge.', 'Je confirme ces informations et précisions, y compris les suppressions.'],
  confirmGoal: ['I confirm these goals and preferences, including removals.', '我确认这些目标、偏好及删除项。', 'Ich bestätige diese Ziele und Wünsche sowie die entfernten Einträge.', 'Je confirme ces objectifs et préférences, y compris les suppressions.'],
  saveProfile: ['Save background and skills', '保存经历和技能', 'Werdegang und Kenntnisse speichern', 'Enregistrer le parcours et les compétences'],
  saveGoal: ['Save job preferences', '保存求职偏好', 'Jobwünsche speichern', 'Enregistrer les préférences de recherche'],
  savedProfile: ['Background and skills saved and confirmed.', '已保存经历和技能。', 'Werdegang und Kenntnisse gespeichert.', 'Parcours et compétences enregistrés.'],
  savedGoal: ['Job preferences saved and confirmed.', '已保存求职偏好。', 'Jobwünsche gespeichert.', 'Préférences de recherche enregistrées.'],
  cancel: ['Cancel', '取消', 'Abbrechen', 'Annuler'],
  cancelled: ['Draft cancelled.', '已放弃草稿。', 'Entwurf verworfen.', 'Brouillon abandonné.'],
} satisfies Record<string, readonly [string, string, string, string]>

export type CandidateCopyKey = keyof typeof copy

export function getCandidateCopy(language: Language) {
  const index = languages.indexOf(language)
  const format = new Intl.NumberFormat(language)
  return (key: CandidateCopyKey, number?: number) => {
    const message = copy[key][index]
    return number === undefined ? message : message.replace('{number}', format.format(number))
  }
}
