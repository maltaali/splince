/// <reference lib="webworker" />
/**
 * Service worker: keeps the app usable offline and turns push messages into notifications.
 *
 * A push message carries no content. The worker connects to the server, decrypts what is new with
 * the same engine the app uses, and only then knows what to show. Messages are therefore already
 * on the device when the app is opened.
 */
import type { PushPayload } from '../../shared/protocol.ts'
import type { Alert } from './core/model.ts'
import { describeAlerts, type Notice, setBadge, showNotice, unreadTotal } from './lib/notify.ts'
import { openSession } from './lib/session.ts'
import { detectLanguage, translate } from './lib/strings.ts'

declare const self: ServiceWorkerGlobalScope
/** Filled in by the build, see vite.config.ts. */
declare const __FILES__: string[]
declare const __VERSION__: string

const CACHE = `splince-${__VERSION__}`

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(['/', ...__FILES__])))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name)
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('message', (event) => {
  if (event.data === 'activate') void self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.well-known/')) return
  const wanted = request.mode === 'navigate' ? '/' : request
  event.respondWith(caches.match(wanted, { cacheName: CACHE }).then((hit) => hit ?? fetch(request)))
})

self.addEventListener('push', (event) => {
  event.waitUntil(receivePush((event.data?.json() ?? { t: 'message' }) as PushPayload))
})

async function receivePush({ t }: PushPayload) {
  const generic: Notice = {
    title: 'Splince', chat: 'splince', call: t === 'call',
    body: translate(detectLanguage(), t === 'call' ? 'incomingCall' : 'notifyGeneric'),
  }
  // Must finish before the browser stops the worker, whatever the network does.
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000))
  const notices = await Promise.race([collect().catch(() => null), timeout])
  if (notices === null) return showNotice(self.registration, generic)
  for (const notice of notices) await showNotice(self.registration, notice)
  if (notices.length) return
  // Nothing new: an open window was faster and has shown its own. Browsers still insist on a
  // visible notification for every push, so make sure there is one.
  const windows = await self.clients.matchAll({ type: 'window' })
  if (!windows.length && !(await self.registration.getNotifications()).length)
    await showNothing()
}

/**
 * For messages the user does not want to be told about, such as those in a group set to mentions
 * only. A push without any notification can cost the permission, so one appears and goes at once.
 */
async function showNothing() {
  const tag = 'splince-quiet'
  await self.registration.showNotification('Splince', { tag, silent: true, icon: '/icons/icon-192.png', badge: '/icons/badge.png', data: { chat: '' } })
  for (const notification of await self.registration.getNotifications({ tag })) notification.close()
}

/** Returns what to show, or null if the app is locked or signed out. */
async function collect(): Promise<Notice[] | null> {
  const opening = await openSession()
  if (opening.state !== 'open') return null
  const { session } = opening
  try {
    const alerts: Alert[] = []
    session.engine.onAlerts = (batch) => alerts.push(...batch)
    await session.engine.sync()
    const chats = await session.db.chats()
    for (const chat of new Set(alerts.map((alert) => alert.chat))) await session.engine.sendMarks(chat)
    const vault = await session.engine.vault()
    await setBadge(unreadTotal(chats, (chat) => vault.chatPrefs(chat).muted))
    return await describeAlerts(session.engine, alerts, detectLanguage())
  } finally {
    session.close()
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const { chat } = event.notification.data as { chat: string }
  event.waitUntil(
    (async () => {
      const [client] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (!client) return void (await self.clients.openWindow(`/#chat/${chat}`))
      client.postMessage({ open: chat })
      await client.focus()
    })(),
  )
})

self.addEventListener('pushsubscriptionchange', (event) => {
  const { newSubscription } = event as unknown as { newSubscription: PushSubscription | null }
  ;(event as ExtendableEvent).waitUntil(
    (async () => {
      const opening = await openSession()
      if (opening.state !== 'open' || !newSubscription) return
      const { endpoint, keys } = newSubscription.toJSON() as {
        endpoint: string
        keys: { p256dh: string; auth: string }
      }
      await opening.session.net.call('push.set', { subscription: { endpoint, keys } })
      opening.session.close()
    })(),
  )
})
