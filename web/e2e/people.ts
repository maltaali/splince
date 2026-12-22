import { type Browser, type BrowserContextOptions, expect, type Page, test } from '@playwright/test'

test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close()
})

/** A person with their own browser profile. */
export async function open(browser: Browser, options: BrowserContextOptions = {}): Promise<Page> {
  // Everyone arrives from their own address, or the limit on new identities would stop the tests.
  const address = `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`
  const context = await browser.newContext({ ...options, extraHTTPHeaders: { 'x-forwarded-for': address } })
  const page = await context.newPage()
  page.on('pageerror', (error) => console.log('page error:', error.message))
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) console.log(`${message.type()}: ${message.text()}`)
  })
  await page.goto('/')
  return page
}

export async function join(browser: Browser, name: string, options: BrowserContextOptions = {}): Promise<Page> {
  const page = await open(browser, options)
  await page.getByRole('button', { name: 'Get started' }).click()
  await page.getByLabel('Your name').fill(name)
  await page.getByRole('button', { name: 'Get started' }).click()
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible()
  return page
}

export async function idOf(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'New chat' }).click()
  const id = (await page.locator('.mine p').innerText()).replace(/\s/g, '')
  await page.locator('section header').getByRole('button', { name: 'Back' }).click()
  return id
}

export async function write(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message' }).fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}

export async function startChat(page: Page, id: string) {
  await page.getByRole('button', { name: 'New chat' }).click()
  await page.getByLabel('Splince ID or invitation link').fill(id)
  await page.getByRole('button', { name: 'Open chat' }).click()
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
}

/** Two people who have accepted each other, each looking at the chat. */
export async function pair(browser: Browser, a = 'Deniz', b = 'Ada', options: BrowserContextOptions[] = []) {
  const [first, second] = [await join(browser, a, options[0]), await join(browser, b, options[1])]
  await startChat(first, await idOf(second))
  await write(first, 'Hello there')
  await second.getByRole('button', { name: new RegExp(a) }).first().click()
  await second.getByRole('button', { name: 'Accept' }).click()
  await expect(second.getByRole('textbox', { name: 'Message' })).toBeVisible()
  return [first, second] as const
}
