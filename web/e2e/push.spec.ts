import { expect, type Page, test } from '@playwright/test'
import { idOf, join, pair, write } from './people.ts'

// The headless shell has no notifications; the full browser does.
test.use({ channel: 'chromium' })

/** Hands the service worker an empty push, exactly what the server sends, without a push service. */
async function push(page: Page) {
  const session = await page.context().newCDPSession(page)
  const registered = new Promise<string>((resolve) =>
    session.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      if (registrations[0]) resolve(registrations[0].registrationId)
    }),
  )
  await session.send('ServiceWorker.enable')
  await session.send('ServiceWorker.deliverPushMessage', {
    origin: new URL(page.url()).origin, registrationId: await registered, data: JSON.stringify({ t: 'message' }),
  })
}
const notices = (page: Page) =>
  page.evaluate(async () =>
    (await (await navigator.serviceWorker.getRegistration('/'))!.getNotifications()).map(({ title, body }) => ({ title, body })),
  )

test('with the app closed, a push is decrypted on the device and shown', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await ada.context().grantPermissions(['notifications'])
  await ada.waitForFunction(() => navigator.serviceWorker.controller)
  // A page of the same origin that does not run the app.
  await ada.goto('/api/health')
  await write(deniz, 'While you were out')
  await expect(deniz.locator('.line').last().getByText('Sent')).toBeVisible()
  await push(ada)
  await expect.poll(() => notices(ada)).toEqual([{ title: 'Deniz', body: 'New message' }])
  await expect(deniz.locator('.line').last().getByText('Delivered')).toBeVisible()
  await ada.goto('/')
  await expect(ada.getByRole('button', { name: /While you were out/ })).toBeVisible()
})

test('strangers do not get their words onto the lock screen', async ({ browser }) => {
  const [deniz, ada] = [await join(browser, 'Deniz'), await join(browser, 'Ada', { permissions: ['notifications'] })]
  await ada.waitForFunction(() => navigator.serviceWorker.controller)
  const id = await idOf(ada)
  await ada.goto('/api/health')
  await deniz.goto(`/#add/${id}`)
  await deniz.getByRole('button', { name: 'Open chat' }).click()
  await write(deniz, 'Buy now')
  await expect(deniz.locator('.line').last().getByText('Sent')).toBeVisible()
  await push(ada)
  await expect.poll(() => notices(ada)).toEqual([{ title: 'Splince', body: 'New message request' }])
})
