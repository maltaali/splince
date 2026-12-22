/** Turns alerts into system notifications. Used by the page while hidden and by the service worker. */
import type { Engine } from '../core/engine.ts'
import type { Alert, Chat } from '../core/model.ts'
import { type Language, translate } from './strings.ts'

export interface Notice {
  title: string
  body: string
  chat: string
  call: boolean
}

export function nameOf(
  account: string, vault: { contact(id: string): { name: string } }, profiles: Record<string, { name: string }>,
): string {
  return vault.contact(account).name || profiles[account]?.name || account.slice(0, 5) + '…'
}

/** One notification per chat, showing only what the user allowed. */
export async function describeAlerts(engine: Engine, alerts: Alert[], language: Language): Promise<Notice[]> {
  const [vault, profiles] = [await engine.vault(), await engine.profiles()]
  const { previews } = vault.prefs
  const latest = new Map(alerts.map((alert) => [alert.chat, alert]))
  const notices: Notice[] = []
  for (const { chat: id, message: messageId, kind } of latest.values()) {
    const chat = await engine.db.chat(id)
    if (!chat) continue
    const call = kind === 'call'
    const generic = translate(language, call ? 'incomingCall' : kind === 'request' ? 'notifyRequest' : 'notifyGeneric')
    // What strangers write is not put on a lock screen.
    if (previews === 'none' || kind === 'request') {
      notices.push({ title: 'Splince', body: generic, chat: id, call })
      continue
    }
    const message = await engine.db.message(messageId)
    const sender = message ? nameOf(message.sender, vault, profiles) : ''
    const title = chat.kind === 'group' ? chat.name : sender || 'Splince'
    let body = generic
    if (previews === 'full' && message && !call) {
      const text = 'text' in message.body ? message.body.text : ''
      body = (chat.kind === 'group' ? `${sender}: ` : '') + (text.slice(0, 180) || translate(language, message.body.t === 'once' ? 'once' : 'file'))
    }
    notices.push({ title, body, chat: id, call })
  }
  return notices
}

export const unreadTotal = (chats: Chat[], muted: (chat: string) => boolean): number =>
  chats.reduce((sum, chat) => sum + (muted(chat.id) || chat.state === 'left' ? 0 : chat.unread), 0)

export async function setBadge(count: number) {
  if (typeof window !== 'undefined' && window.splinceDesktop) window.splinceDesktop.setBadge(count)
  else if (count) await navigator.setAppBadge?.(count).catch(() => {})
  else await navigator.clearAppBadge?.().catch(() => {})
}

export const showNotice = (registration: ServiceWorkerRegistration, notice: Notice) =>
  registration.showNotification(notice.title, {
    body: notice.body,
    tag: notice.chat,
    data: { chat: notice.chat },
    icon: '/icons/icon-192.png',
    badge: '/icons/badge.png',
    requireInteraction: notice.call,
    ...({ renotify: true, vibrate: notice.call ? [300, 150, 300, 150, 300] : [80, 40, 80] } as object),
  })
