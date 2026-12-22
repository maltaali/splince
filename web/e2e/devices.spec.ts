import { expect, test } from '@playwright/test'
import { join, open, pair, write } from './people.ts'

const settings = async (page: import('@playwright/test').Page, name: string) => {
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('button', { name, exact: true }).click()
}

test('a second device receives identity and history, then is signed out', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await write(ada, 'Before linking')
  await expect(deniz.getByRole('log').getByText('Before linking')).toBeVisible()
  const laptop = await open(browser)
  await laptop.getByRole('button', { name: 'I already use Splince' }).click()
  await laptop.getByRole('button', { name: 'Copy code' }).click()
  const code = await laptop.evaluate(() => navigator.clipboard.readText())
  await settings(deniz, 'Devices')
  await deniz.getByRole('button', { name: 'Link a device' }).click()
  await deniz.getByLabel('Code shown on the new device').fill(code)
  await deniz.getByRole('button', { name: 'Link device' }).click()
  await laptop.getByRole('button', { name: 'Yes, continue' }).click()
  await laptop.getByRole('button', { name: /Ada/ }).click()
  await expect(laptop.getByRole('log').getByText('Before linking')).toBeVisible()
  await write(ada, 'To both devices')
  await expect(laptop.getByRole('log').getByText('To both devices')).toBeVisible()
  await write(laptop, 'From the laptop')
  await expect(ada.getByRole('log').getByText('From the laptop')).toBeVisible()
  await deniz.getByRole('button', { name: 'Sign out device' }).click()
  await deniz.locator('dialog').getByRole('button', { name: 'Sign out device' }).click()
  await expect(laptop.getByText('This device was signed out')).toBeVisible()
})

test('the recovery phrase restores identity and contacts', async ({ browser }) => {
  const [deniz, ada] = await pair(browser)
  await settings(deniz, 'Recovery phrase')
  await deniz.getByRole('button', { name: 'Show phrase' }).click()
  const words = (await deniz.locator('.words li').allInnerTexts()).map((text) => text.replace(/[\d\s]/g, ''))
  expect(words).toHaveLength(12)
  await deniz.context().close()
  const phone = await open(browser)
  await phone.getByRole('button', { name: 'I already use Splince' }).click()
  await phone.getByRole('button', { name: 'Use recovery phrase' }).click()
  await phone.getByLabel('Recovery phrase').fill(words.join(' '))
  await phone.getByRole('button', { name: 'Recover identity' }).click()
  await expect(phone.getByRole('heading', { name: 'Chats' })).toBeVisible()
  await write(ada, 'Are you back?')
  await phone.getByRole('button', { name: /Are you back/ }).click()
  await write(phone, 'I am')
  await expect(ada.getByRole('log').getByText('I am', { exact: true })).toBeVisible()
})

test('the app lock hides everything until the passphrase is entered', async ({ browser }) => {
  const [deniz] = await pair(browser)
  await settings(deniz, 'App lock')
  await deniz.getByPlaceholder('New passphrase').fill('correct horse')
  await deniz.getByPlaceholder('Repeat passphrase').fill('correct horse')
  await deniz.getByRole('button', { name: 'Turn on' }).click()
  await deniz.getByRole('button', { name: 'Lock now' }).last().click()
  await expect(deniz.getByRole('heading', { name: 'Splince is locked' })).toBeVisible()
  await deniz.getByPlaceholder('Passphrase').fill('wrong one')
  await deniz.getByRole('button', { name: 'Unlock' }).click()
  await expect(deniz.getByText('Incorrect passphrase')).toBeVisible()
  await deniz.getByPlaceholder('Passphrase').fill('correct horse')
  await deniz.getByRole('button', { name: 'Unlock' }).click()
  await expect(deniz.getByRole('button', { name: /Ada/ })).toBeVisible()
})

test('erasing leaves nothing behind', async ({ browser }) => {
  const page = await join(browser, 'Deniz')
  await settings(page, 'Erase')
  await page.getByRole('button', { name: 'Destroy identity' }).hover()
  await page.mouse.down()
  await page.waitForTimeout(1700)
  await page.mouse.up()
  await expect(page.getByRole('button', { name: 'Get started' })).toBeVisible({ timeout: 25_000 })
  await page.waitForTimeout(2500)
  const left = await page.evaluate(async () => ({
    databases: (await indexedDB.databases()).map((database) => database.name),
    storage: Object.keys(localStorage),
  }))
  expect(left).toEqual({ databases: [], storage: [] })
})

test('the app opens without a connection', async ({ browser }) => {
  const [deniz] = await pair(browser)
  await deniz.waitForFunction(() => navigator.serviceWorker.controller)
  await deniz.context().setOffline(true)
  await deniz.reload()
  await expect(deniz.getByRole('log').getByText('Hello there')).toBeVisible()
})

test('what changed is shown once after an update, and not to newcomers', async ({ browser }) => {
  const page = await join(browser, 'Deniz')
  const notes = page.getByRole('dialog', { name: 'What’s new' })
  await expect(notes).toBeHidden()
  // What version 1.0.0 leaves behind.
  await page.evaluate(() => {
    const { seenVersion: _, ...old } = JSON.parse(localStorage.getItem('splince-settings')!)
    localStorage.setItem('splince-settings', JSON.stringify(old))
  })
  await page.reload()
  await expect(notes).toBeVisible()
  await page.screenshot({ path: 'test-results/notes.png' })
  await notes.getByRole('button', { name: 'Done' }).click()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible()
  await expect(notes).toBeHidden()
  await settings(page, 'About')
  await page.getByRole('button', { name: 'What’s new' }).click()
  await expect(notes).toBeVisible()
})

test('data that cannot be opened leads to a way out', async ({ browser }) => {
  const page = await open(browser)
  await page.evaluate(() => new Promise<void>((resolve) => {
    const request = indexedDB.open('splince', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('foreign')
    request.onsuccess = () => (request.result.close(), resolve())
  }))
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Splince can’t open its data' })).toBeVisible()
  await page.screenshot({ path: 'test-results/broken.png' })
  const erase = page.getByRole('button', { name: 'Erase this device' })
  await erase.hover()
  await page.mouse.down()
  await expect(page.getByRole('button', { name: 'Get started' })).toBeVisible()
  await page.mouse.up()
})
