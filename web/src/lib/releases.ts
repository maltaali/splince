/** What changed for the people using Splince, newest first. Shown once after an update and under About. */
import type { Language } from './strings.ts'

export interface Release {
  version: string
  /** Day of the release as YYYY-MM-DD. Missing while it is being worked on. */
  date?: string
  notes: Record<Language, readonly string[]>
}

export const releases: readonly Release[] = [
  {
    version: '1.1.1',
    date: '2026-12-23',
    notes: {
      en: [
        'Deleting a chat now removes it from all your devices. Each of them needs this version.',
        'Messages that arrived while Splince was in the background appear as soon as you return.',
        'Less empty space between the message box and the keyboard on iPhone.',
      ],
      tr: [
        'Sildiğin sohbet artık tüm cihazlarından kaldırılıyor. Her birinin bu sürümü kullanması gerekir.',
        'Splince arka plandayken gelen mesajlar, geri döndüğün anda görünüyor.',
        'iPhone’da mesaj kutusu ile klavye arasındaki boşluk azaldı.',
      ],
    },
  },
  {
    version: '1.1.0',
    date: '2026-12-23',
    notes: {
      en: [
        'Mention someone in a group with @. Under Details, a group can notify you only when someone mentions or answers you.',
        'Forward messages to other chats. Where they come from is not shown.',
        'Send a photo, video or voice message that opens a single time. The other person needs this version too.',
        'Pause a voice recording, listen to it and continue before you send it.',
        'Choose under Privacy who can write to you: everyone, people in your groups or only your contacts.',
        'Add a few words about yourself under your name in the settings. They appear in your chats instead of your ID.',
        'Deleting a chat and leaving a group from the chat list work again.',
        'Softer corners for messages, menus and dialogs.',
        'After an update, Splince tells you what changed. Earlier notes are under About.',
        'Hidden characters in names, file names and links can no longer make them look like something else.',
        'If Splince can’t open its data, a server is full or a limit is reached, you now see why.',
      ],
      tr: [
        'Gruplarda @ ile birinden bahset. Ayrıntılar’dan bir grubun yalnızca biri senden bahsettiğinde veya sana yanıt verdiğinde bildirim göndermesini seçebilirsin.',
        'Mesajları başka sohbetlere ilet. Nereden geldikleri gösterilmez.',
        'Yalnızca bir kez açılan fotoğraf, video veya sesli mesaj gönder. Karşındakinin de bu sürümü kullanması gerekir.',
        'Ses kaydını göndermeden önce duraklat, dinle ve devam et.',
        'Gizlilik’ten sana kimin yazabileceğini seç: herkes, gruplarındakiler veya yalnızca kişilerin.',
        'Ayarlarda adının altına kendin hakkında birkaç söz ekle. Sohbetlerinde kimliğinin yerine görünür.',
        'Sohbet listesinden sohbet silmek ve gruptan ayrılmak yeniden çalışıyor.',
        'Mesajların, menülerin ve pencerelerin köşeleri yumuşadı.',
        'Splince güncellemeden sonra nelerin değiştiğini gösteriyor. Önceki notlar Hakkında bölümünde.',
        'Adlara, dosya adlarına ve bağlantılara gizlenen karakterler artık onları başka bir şey gibi gösteremiyor.',
        'Splince verilerini açamazsa, sunucu dolarsa veya bir sınıra ulaşılırsa artık nedenini görüyorsun.',
      ],
    },
  },
  {
    version: '1.0.0',
    date: '2026-12-23',
    notes: {
      en: [
        'The first version: end-to-end encrypted messages, files, voice messages, groups and calls.',
        'No phone number and no email. Your identity is 12 words that only you have.',
        'Several devices, disappearing messages, app lock and encrypted backups.',
      ],
      tr: [
        'İlk sürüm: uçtan uca şifreli mesajlar, dosyalar, sesli mesajlar, gruplar ve aramalar.',
        'Telefon numarası ve e-posta yok. Kimliğin, yalnızca sende olan 12 kelime.',
        'Birden fazla cihaz, kaybolan mesajlar, uygulama kilidi ve şifreli yedekler.',
      ],
    },
  },
]

const compare = (a: string, b: string): number => {
  const [left, right] = [a, b].map((version) => version.split('.').map((part) => parseInt(part) || 0))
  for (let i = 0; i < 3; i++) if (left![i] !== right![i]) return (left![i] ?? 0) - (right![i] ?? 0)
  return 0
}

/** Everything someone coming from `seen` has missed. */
export const releasesSince = (seen: string, all = releases): readonly Release[] =>
  all.filter(({ version }) => compare(version, seen) > 0)
