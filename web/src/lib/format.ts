import type { Chat, Notice } from '../core/model.ts'
import { app, t } from './app.svelte.ts'
import type { Language, StringKey } from './strings.ts'

const day = (ts: number) => new Date(ts).setHours(0, 0, 0, 0)

export const formatTime = (ts: number, language: Language) =>
  new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' }).format(ts)

export function formatDay(ts: number, language: Language): string {
  const distance = Math.round((day(Date.now()) - day(ts)) / 86_400_000)
  if (distance === 0) return t('today')
  if (distance === 1) return t('yesterday')
  if (distance < 7) return new Intl.DateTimeFormat(language, { weekday: 'long' }).format(ts)
  return new Intl.DateTimeFormat(language, { day: 'numeric', month: 'long', year: 'numeric' }).format(ts)
}

/** A calendar day such as 2026-12-23, the same everywhere. */
export const formatDate = (date: string, language: Language) =>
  new Intl.DateTimeFormat(language, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(date))

/** For lists: the time today, otherwise the day. */
export function formatShort(ts: number, language: Language, now: number): string {
  if (day(ts) === day(now)) return formatTime(ts, language)
  const recent = day(now) - day(ts) < 6.5 * 86_400_000
  return new Intl.DateTimeFormat(language, recent ? { weekday: 'short' } : { day: 'numeric', month: 'short' }).format(ts)
}

export const formatClock = (seconds: number): string => {
  const whole = Math.max(0, Math.round(seconds))
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s).padStart(2, '0')}`
}

export const TIMERS = [0, 300, 3600, 86_400, 604_800, 2_592_000]
export function formatTimer(seconds: number, language: Language): string {
  if (!seconds) return t('off')
  const [unit, size] = seconds >= 86_400 ? ['day', 86_400] : seconds >= 3600 ? ['hour', 3600] : seconds >= 60 ? ['minute', 60] : ['second', 1]
  return new Intl.NumberFormat(language, { style: 'unit', unit: unit as string, unitDisplay: 'long' }).format(seconds / (size as number))
}

/** Sentences use everyone's own name, ourselves included: "You" would need different verbs. */
const full = (account: string) => (account === app.me ? app.vault.profile.name : app.name(account))

export function noticeText(notice: Notice): string {
  const by = 'by' in notice ? full(notice.by) : ''
  switch (notice.n) {
    case 'created': return t('nCreated', { by })
    case 'added': return t('nAdded', { by, who: notice.who.map(full).join(', ') })
    case 'removed': return t('nRemoved', { by, who: full(notice.who) })
    case 'left': return t('nLeft', { who: full(notice.who) })
    case 'renamed': return t('nRenamed', { by, name: notice.name })
    case 'avatar': return t('nAvatar', { by })
    case 'admins': return t('nAdmins', { by })
    case 'timer': return notice.seconds ? t('nTimer', { by, time: formatTimer(notice.seconds, app.language) }) : t('nTimerOff', { by })
    case 'gap': return t('nGap')
    case 'undecryptable': return t('nUndecryptable')
  }
}

const KINDS: Partial<Record<string, StringKey>> = {
  image: 'photo', video: 'video', audio: 'audio', voice: 'voiceMessage', file: 'file', deleted: 'deleted', once: 'once', call: 'callEnded',
}

export function previewText(chat: Chat): string {
  const draft = app.drafts[chat.id]
  if (draft && app.open !== chat.id) return `${t('draft')}: ${draft}`
  if (chat.state === 'request' && !chat.last) return t('notifyRequest')
  if (!chat.last) return ''
  const { kind, text, sender, notice } = chat.last
  if (notice) return noticeText(notice)
  const own = sender === app.me && chat.kind !== 'self' ? `${t('you')}: ` : chat.kind === 'group' && sender !== app.me ? `${app.name(sender)}: ` : ''
  return own + (text || (KINDS[kind] ? t(KINDS[kind]) : ''))
}
