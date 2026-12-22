import { expect, test } from '@playwright/test'
import { idOf, join, pair, write } from './people.ts'

test('a call rings, connects and ends for both', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await deniz.getByRole('button', { name: 'Call', exact: true }).click()
  await expect(ada.getByRole('alertdialog')).toBeVisible()
  await ada.getByRole('button', { name: 'Answer' }).click()
  for (const page of [deniz, ada]) await expect(page.locator('.room .live')).toContainText('Connected')
  // The fake microphone beeps: the other side has to hear it.
  await expect(ada.getByText('Deniz is speaking')).toBeVisible()
  await deniz.getByRole('button', { name: 'Mute' }).click()
  await expect(ada.locator('.tile .off')).toBeVisible()
  await ada.getByRole('button', { name: 'End' }).click()
  await expect(deniz.locator('.room')).toBeHidden()
  await expect(deniz.locator('.bubble.call')).toContainText(/Call\s*0:\d\d/)
})

test('a declined call stops ringing', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await deniz.getByRole('button', { name: 'Call', exact: true }).click()
  await ada.getByRole('button', { name: 'Decline' }).click()
  await expect(deniz.locator('.room')).toBeHidden()
  await expect(deniz.locator('.bubble.call')).toContainText('No answer')
  await expect(ada.locator('.bubble.call')).toContainText('Missed call')
})

test('three people share a voice room', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  const can = await join(browser, 'Can')
  await deniz.getByRole('button', { name: 'New chat' }).click()
  await deniz.getByRole('button', { name: 'New group' }).click()
  await deniz.getByLabel('Group name').fill('Evening')
  await deniz.getByRole('checkbox', { name: /Ada/ }).click()
  await deniz.getByLabel('Splince ID or invitation link').fill(await idOf(can))
  await deniz.getByRole('button', { name: 'Create group' }).click()
  await expect(deniz.getByRole('log', { name: 'Evening' })).toBeVisible()
  await write(deniz, 'Join me')
  await deniz.getByRole('button', { name: 'Voice room' }).click()
  for (const page of [ada, can]) {
    await page.getByRole('button', { name: /Evening/ }).first().click()
    await page.getByRole('button', { name: 'Accept' }).click({ timeout: 3000 }).catch(() => {})
    await page.getByRole('button', { name: 'Voice room' }).last().click()
  }
  for (const page of [deniz, ada, can]) {
    await expect(page.locator('.tile')).toHaveCount(3)
    await expect(page.locator('.tile.waiting')).toHaveCount(0)
  }
})
