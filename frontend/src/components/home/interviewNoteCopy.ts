import { languages, useFirstVisitLanguage } from '../../firstVisitLanguage'
import type { InterviewNoteKind } from '../../home/api/interviews'

const messages = {
  openReflection: ['Reflect on interview', '写面试复盘', 'Gespräch reflektieren', 'Faire le bilan de l’entretien'],
  closeReflection: ['Close reflection', '关闭面试复盘', 'Rückblick schließen', 'Fermer le bilan'],
  returnToApplication: ['Return to application', '返回申请', 'Zur Bewerbung zurück', 'Revenir à la candidature'],
  version: ['Saved version {value}', '已保存版本 {value}', 'Gespeicherte Version {value}', 'Version enregistrée {value}'],
  limit: ['Enter at most {value} characters.', '请输入不超过 {value} 个字符。', 'Gib höchstens {value} Zeichen ein.', 'Saisissez au maximum {value} caractères.'],
  originalFile: ['Open the original data file to load the saved note. Your draft is still here.', '请打开原数据文件后读取已保存的笔记。草稿仍在。', 'Öffne die ursprüngliche Datendatei, um die gespeicherte Notiz zu laden. Dein Entwurf bleibt erhalten.', 'Ouvrez le fichier de données d’origine pour lire la note enregistrée. Votre brouillon est toujours là.'],
  unavailable: ['This interview is no longer available. Your draft is still here.', '这场面试已不可用。草稿仍在。', 'Dieses Vorstellungsgespräch ist nicht mehr verfügbar. Dein Entwurf bleibt erhalten.', 'Cet entretien n’est plus disponible. Votre brouillon est toujours là.'],
  invalid: ['Check your notes and try again.', '请检查笔记后重试。', 'Prüfe deine Notizen und versuche es erneut.', 'Vérifiez vos notes, puis réessayez.'],
  readFailed: ['Could not read the saved note. Try again.', '暂时无法读取已保存的笔记，请重试。', 'Die gespeicherte Notiz konnte nicht geladen werden. Versuche es erneut.', 'Impossible de lire la note enregistrée. Réessayez.'],
} as const

const noteMessages = {
  preparation: {
    form: ['Interview preparation', '面试准备', 'Gesprächsvorbereitung', 'Préparation à l’entretien'],
    notes: ['Preparation notes', '面试准备笔记', 'Notizen zur Vorbereitung', 'Notes de préparation'],
    empty: ['No preparation notes saved.', '尚无准备笔记。', 'Keine Vorbereitungsnotizen gespeichert.', 'Aucune note de préparation enregistrée.'],
    save: ['Save preparation', '保存准备笔记', 'Vorbereitung speichern', 'Enregistrer la préparation'],
    saved: ['Preparation saved.', '已保存准备笔记。', 'Vorbereitung gespeichert.', 'Préparation enregistrée.'],
    savedNote: ['Saved preparation', '已保存的准备笔记', 'Gespeicherte Vorbereitung', 'Préparation enregistrée'],
    read: ['Read saved preparation', '读取已保存的准备笔记', 'Gespeicherte Vorbereitung lesen', 'Lire la préparation enregistrée'],
    saving: ['Saving preparation…', '正在保存准备笔记…', 'Vorbereitung wird gespeichert…', 'Enregistrement de la préparation…'],
    reading: ['Reading saved preparation…', '正在读取准备笔记…', 'Gespeicherte Vorbereitung wird geladen…', 'Chargement de la préparation enregistrée…'],
    changed: ['Saved preparation changed. Read the saved version before trying again.', '已保存的准备笔记发生变更，请先读取已保存的版本。', 'Die gespeicherte Vorbereitung hat sich geändert. Lies vor dem nächsten Versuch die gespeicherte Version.', 'La préparation enregistrée a changé. Lisez la version enregistrée avant de réessayer.'],
    unconfirmed: ['Could not confirm this save. Read saved preparation before trying again.', '暂时无法确认保存结果，请先读取准备笔记。', 'Das Speichern konnte nicht bestätigt werden. Lies vor dem nächsten Versuch die gespeicherte Vorbereitung.', 'Impossible de confirmer l’enregistrement. Lisez la préparation enregistrée avant de réessayer.'],
    match: ['Saved preparation matches the draft.', '已保存的准备笔记与草稿一致。', 'Die gespeicherte Vorbereitung stimmt mit dem Entwurf überein.', 'La préparation enregistrée correspond au brouillon.'],
    review: ['Saved preparation read. Review the saved version before saving your draft again.', '已读取准备笔记，请查看保存的版本后再保存草稿。', 'Vorbereitung geladen. Prüfe die gespeicherte Version, bevor du den Entwurf erneut speicherst.', 'Préparation chargée. Consultez la version enregistrée avant de réenregistrer votre brouillon.'],
  },
  reflection: {
    form: ['Interview reflection', '面试复盘', 'Gesprächsrückblick', 'Bilan de l’entretien'],
    notes: ['Reflection notes', '面试复盘笔记', 'Notizen zum Rückblick', 'Notes de bilan'],
    empty: ['No reflection notes saved.', '尚无复盘笔记。', 'Keine Rückblicknotizen gespeichert.', 'Aucune note de bilan enregistrée.'],
    save: ['Save reflection', '保存复盘笔记', 'Rückblick speichern', 'Enregistrer le bilan'],
    saved: ['Reflection saved.', '已保存复盘笔记。', 'Rückblick gespeichert.', 'Bilan enregistré.'],
    savedNote: ['Saved reflection', '已保存的复盘笔记', 'Gespeicherter Rückblick', 'Bilan enregistré'],
    read: ['Read saved reflection', '读取已保存的复盘笔记', 'Gespeicherten Rückblick lesen', 'Lire le bilan enregistré'],
    saving: ['Saving reflection…', '正在保存复盘笔记…', 'Rückblick wird gespeichert…', 'Enregistrement du bilan…'],
    reading: ['Reading saved reflection…', '正在读取复盘笔记…', 'Gespeicherter Rückblick wird geladen…', 'Chargement du bilan enregistré…'],
    changed: ['Saved reflection changed. Read the saved version before trying again.', '已保存的复盘笔记发生变更，请先读取已保存的版本。', 'Der gespeicherte Rückblick hat sich geändert. Lies vor dem nächsten Versuch die gespeicherte Version.', 'Le bilan enregistré a changé. Lisez la version enregistrée avant de réessayer.'],
    unconfirmed: ['Could not confirm this save. Read saved reflection before trying again.', '暂时无法确认保存结果，请先读取复盘笔记。', 'Das Speichern konnte nicht bestätigt werden. Lies vor dem nächsten Versuch den gespeicherten Rückblick.', 'Impossible de confirmer l’enregistrement. Lisez le bilan enregistré avant de réessayer.'],
    match: ['Saved reflection matches the draft.', '已保存的复盘笔记与草稿一致。', 'Der gespeicherte Rückblick stimmt mit dem Entwurf überein.', 'Le bilan enregistré correspond au brouillon.'],
    review: ['Saved reflection read. Review the saved version before saving your draft again.', '已读取复盘笔记，请查看保存的版本后再保存草稿。', 'Rückblick geladen. Prüfe die gespeicherte Version, bevor du den Entwurf erneut speicherst.', 'Bilan chargé. Consultez la version enregistrée avant de réenregistrer votre brouillon.'],
  },
} as const

type CommonMessage = keyof typeof messages
type NoteMessage = keyof typeof noteMessages.preparation
export type InterviewNoteMessage = CommonMessage | NoteMessage

export function useInterviewNoteCopy(kind: InterviewNoteKind) {
  const { language } = useFirstVisitLanguage()
  const index = languages.indexOf(language)
  return (key: InterviewNoteMessage, value?: number) => {
    const translations = key in messages ? messages[key as CommonMessage] : noteMessages[kind][key as NoteMessage]
    return value === undefined ? translations[index] : translations[index].replace('{value}', new Intl.NumberFormat(language).format(value))
  }
}
