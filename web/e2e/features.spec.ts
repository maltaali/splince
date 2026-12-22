import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { idOf, join, pair, write } from './people.ts'

const shot = async (page: Page, name: string) => {
  if (!process.env.SHOTS) return
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })
}
const said = (page: Page, text: string) => page.getByRole('log').getByText(text, { exact: true })
const menu = (page: Page, name: string) => page.locator('dialog').getByRole('button', { name, exact: true })

async function group(browser: Parameters<typeof join>[0]) {
  const [deniz, ada] = await pair(browser)
  const can = await join(browser, 'Can')
  const id = await idOf(can)
  await deniz.getByRole('button', { name: 'New chat' }).click()
  await deniz.getByRole('button', { name: 'New group' }).click()
  await deniz.getByLabel('Group name').fill('Evening')
  await deniz.getByRole('checkbox', { name: /Ada/ }).click()
  await deniz.getByLabel('Splince ID or invitation link').fill(id)
  await deniz.getByRole('button', { name: 'Create group' }).click()
  await expect(deniz.getByRole('log', { name: 'Evening' })).toBeVisible()
  for (const page of [ada, can]) {
    await page.getByRole('button', { name: /Evening/ }).click()
    await page.getByRole('button', { name: 'Accept' }).click({ timeout: 3000 }).catch(() => {})
    await expect(page.getByRole('log', { name: 'Evening' })).toBeVisible()
  }
  await write(can, 'Here I am')
  await expect(said(deniz, 'Here I am')).toBeVisible()
  return [deniz, ada, can] as const
}

test('a chat is deleted and a group is left from the list', async ({ browser }) => {
  const [deniz, ada] = await group(browser)
  await ada.locator('button.chat', { hasText: 'Evening' }).click({ button: 'right' })
  await menu(ada, 'Delete chat').click()
  await menu(ada, 'Leave group').click()
  await expect(ada.locator('button.chat', { hasText: 'Evening' })).toHaveCount(0)
  await expect(deniz.getByRole('log').getByText('Ada left')).toBeVisible()
  await ada.locator('button.chat', { hasText: 'Deniz' }).click()
  await expect(said(ada, 'Hello there')).toBeVisible()
  await ada.locator('button.chat', { hasText: 'Deniz' }).click({ button: 'right' })
  await menu(ada, 'Delete chat').click()
  await menu(ada, 'Delete chat').click()
  await expect(ada.locator('button.chat')).toHaveCount(0)
  await expect(ada.getByRole('log')).toHaveCount(0)
})

test('mentions are offered, marked and passed on', async ({ browser }) => {
  const [deniz, ada] = await group(browser)
  const box = deniz.getByRole('textbox', { name: 'Message' })
  await box.click()
  await box.pressSequentially('Hey @a')
  await expect(deniz.getByRole('option', { name: 'Ada' })).toBeVisible()
  await shot(deniz, 'mention')
  await box.press('Enter')
  await box.pressSequentially('are you in?')
  await box.press('Enter')
  await expect(ada.locator('.at.me')).toHaveText('@Ada')

  await ada.getByRole('button', { name: 'Details' }).click()
  await ada.getByRole('button', { name: 'Mentions' }).click()
  await expect(ada.getByText('Only when someone mentions or answers you.')).toBeVisible()
  await shot(ada, 'details')

  await ada.locator('.at.me').click({ button: 'right' })
  await shot(ada, 'menu')
  await menu(ada, 'Forward').click()
  await ada.locator('dialog').getByRole('checkbox', { name: 'Deniz' }).click()
  await shot(ada, 'forward')
  await menu(ada, 'Forward').click()
  await deniz.locator('button.chat', { hasText: 'Ada' }).last().click()
  await expect(deniz.getByRole('log').getByText('Forwarded')).toBeVisible()
  await expect(said(deniz, 'Hey @Ada are you in?')).toBeVisible()
})

test('a view-once photo opens a single time', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await deniz.locator('.composer input[type=file]').setInputFiles([
    { name: 'photo.png', mimeType: 'image/png', buffer: readFileSync('public/icons/icon-512.png') },
  ])
  await deniz.getByRole('checkbox', { name: /View once/ }).check()
  await shot(deniz, 'once-compose')
  await deniz.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(deniz.getByText('Not opened yet')).toBeVisible()
  await shot(ada, 'once-waiting')
  await ada.locator('button.once').click()
  await expect(ada.locator('dialog img')).toBeVisible()
  await expect(ada.locator('dialog').getByRole('button', { name: 'Save' })).toHaveCount(0)
  await ada.locator('dialog').getByRole('button', { name: 'Close' }).click()
  const opened = ada.locator('button.once')
  await expect(opened).toContainText('Opened')
  await expect(opened).toBeDisabled()
  await expect(deniz.locator('button.once')).toContainText('Opened')
  await ada.reload()
  await expect(ada.locator('button.once')).toBeDisabled()
})

test('a few words about oneself appear under the name', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await expect(deniz.locator('.names')).toHaveText('Ada')
  await ada.getByRole('button', { name: 'Settings' }).click()
  await ada.getByLabel('A few words about you').fill('Reads at night')
  await ada.getByLabel('A few words about you').press('Enter')
  await expect(deniz.locator('.names')).toContainText('Reads at night')
  await shot(ada, 'settings')
  await shot(deniz, 'chat')
  await ada.getByRole('button', { name: 'Privacy' }).click()
  await ada.getByRole('button', { name: 'My contacts' }).click()
  await expect(ada.getByText(/never reach you/)).toBeVisible()
  await shot(ada, 'privacy')
  await ada.getByRole('button', { name: 'Back' }).last().click()
  await ada.getByRole('button', { name: 'About' }).click()
  await ada.getByRole('button', { name: 'What’s new' }).click()
  await expect(ada.getByRole('heading', { name: '1.0.0 December 23, 2026' })).toBeVisible()
  await shot(ada, 'notes')
})

test('a voice message is paused, heard, continued and played once', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await deniz.getByRole('button', { name: 'Record voice message' }).click()
  await deniz.waitForTimeout(1300)
  await deniz.getByRole('button', { name: 'Pause recording' }).click()
  await deniz.getByRole('button', { name: 'Listen' }).click()
  await expect(deniz.locator('.wave .past').first()).toBeVisible()
  await shot(deniz, 'recording')
  // Still open, so this browser can play it unfinished.
  await deniz.getByRole('button', { name: 'Continue recording' }).click()
  await deniz.waitForTimeout(1200)
  await deniz.getByRole('button', { name: 'View once' }).click()
  await deniz.getByRole('button', { name: 'Send', exact: true }).click()
  await ada.locator('button.once').click()
  const length = ada.locator('dialog audio')
  await expect(length).toHaveCount(1)
  await shot(ada, 'voice-once')
  // It closes by itself after both parts have been played.
  const started = Date.now()
  await expect(length).toHaveCount(0)
  expect(Date.now() - started).toBeGreaterThan(1000)
  await expect(ada.locator('button.once')).toContainText('Opened')
})
