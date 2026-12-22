import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { idOf, join, pair, write } from './people.ts'

test('two people talk: request, status, edit, reaction, reply, deletion', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await expect(ada.getByText('Hello there', { exact: true }).last()).toBeVisible()
  await write(ada, 'Hi Deniz!')
  await expect(deniz.getByRole('log').getByText('Hi Deniz!')).toBeVisible()
  await write(deniz, 'How are you?')
  await expect(deniz.locator('.line').last().getByText('Read')).toBeVisible()

  await deniz.getByRole('textbox', { name: 'Message' }).press('ArrowUp')
  await deniz.getByRole('textbox', { name: 'Message' }).fill('How is it going?')
  await deniz.getByRole('textbox', { name: 'Message' }).press('Enter')
  await expect(ada.getByRole('log').getByText('How is it going?')).toBeVisible()
  await expect(ada.getByRole('log').getByText('edited')).toBeVisible()

  await ada.getByRole('log').getByText('How is it going?').click({ button: 'right' })
  await ada.getByRole('button', { name: '❤️' }).click()
  await expect(deniz.locator('.reactions')).toContainText('❤️')

  await ada.getByRole('log').getByText('How is it going?').click({ button: 'right' })
  await ada.locator('dialog').getByRole('button', { name: 'Reply' }).click()
  await write(ada, 'Great, thanks')
  await expect(deniz.locator('.quote')).toContainText('How is it going?')

  await ada.getByRole('log').getByText('Great, thanks').click({ button: 'right' })
  await ada.locator('dialog').getByRole('button', { name: 'Delete' }).click()
  await ada.getByRole('button', { name: 'Delete for everyone' }).click()
  await expect(deniz.getByRole('log').getByText('Message deleted')).toBeVisible()

  // Everything survives a reload.
  await deniz.reload()
  await expect(deniz.getByRole('log').getByText('Hi Deniz!')).toBeVisible()
})

test('pictures and files arrive', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await deniz.locator('.composer input[type=file]').setInputFiles([
    { name: 'photo.png', mimeType: 'image/png', buffer: readFileSync('public/icons/icon-512.png') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('plain text') },
  ])
  await write(deniz, 'Two files')
  await expect(ada.locator('.visual img.full')).toBeVisible()
  const saved = ada.waitForEvent('download')
  await ada.getByRole('button', { name: /notes\.txt/ }).click()
  expect((await saved).suggestedFilename()).toBe('notes.txt')
  await ada.locator('.visual').click()
  await expect(ada.locator('dialog img')).toBeVisible()
})

test('a voice message is recorded and played', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await deniz.getByRole('button', { name: 'Record voice message' }).click()
  await deniz.waitForTimeout(1800)
  await deniz.getByRole('button', { name: 'Send', exact: true }).click()
  await ada.getByRole('log').getByRole('button', { name: 'Voice message' }).click()
  await expect(ada.locator('.wave .past').first()).toBeVisible()
})

test('a group is created, talks and shrinks', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  const can = await join(browser, 'Can')
  await deniz.getByRole('button', { name: 'New chat' }).click()
  await deniz.getByRole('button', { name: 'New group' }).click()
  await deniz.getByLabel('Group name').fill('Evening')
  await deniz.getByRole('checkbox', { name: /Ada/ }).click()
  const id = await idOf(can)
  await deniz.getByLabel('Splince ID or invitation link').fill(id)
  await deniz.getByRole('button', { name: 'Create group' }).click()
  await expect(deniz.getByRole('log', { name: 'Evening' })).toBeVisible()
  await write(deniz, 'Welcome, everyone')
  for (const page of [ada, can]) {
    await page.getByRole('button', { name: /Evening/ }).click()
    await page.getByRole('button', { name: 'Accept' }).click({ timeout: 3000 }).catch(() => {})
    await expect(page.getByRole('log').getByText('Welcome, everyone')).toBeVisible()
  }
  await write(can, 'Glad to be here')
  await expect(ada.getByRole('log').getByText('Glad to be here')).toBeVisible()
  await deniz.getByRole('button', { name: 'Details' }).click()
  await deniz.locator('.details').getByRole('button', { name: /Can/ }).click()
  await deniz.getByRole('button', { name: 'Remove from group' }).click()
  await expect(can.getByText('You’re no longer a member of this group.')).toBeVisible()
})

test('messages wait while someone is away', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await ada.context().setOffline(true)
  await write(deniz, 'Read this later')
  await write(ada, 'Written offline')
  await expect(ada.getByRole('log').getByText('Written offline')).toBeVisible()
  await ada.context().setOffline(false)
  await expect(ada.getByRole('log').getByText('Read this later')).toBeVisible({ timeout: 40_000 })
  await expect(deniz.getByRole('log').getByText('Written offline')).toBeVisible({ timeout: 40_000 })
})

test('an invitation link opens a chat', async ({ browser }) => {
  const ada = await join(browser, 'Ada')
  const id = await idOf(ada)
  const deniz = await join(browser, 'Deniz')
  await deniz.goto(`/#add/${id}`)
  await deniz.getByRole('button', { name: 'Open chat' }).click()
  await write(deniz, 'From the link')
  await expect(ada.getByText('From the link')).toBeVisible()
})
