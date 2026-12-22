import {
  app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, protocol, safeStorage, screen, session, shell,
  systemPreferences, Tray,
} from 'electron'
import electronUpdater from 'electron-updater'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const { autoUpdater } = electronUpdater

const ORIGIN = 'app://splince'
const LINK_SCHEME = 'splince'
const HIDDEN_FLAG = '--hidden'
const isMac = process.platform === 'darwin'
const isLinux = process.platform === 'linux'

// The packaged app only ever serves the client inside its own archive.
const webRoot = app.isPackaged
  ? path.join(import.meta.dirname, 'web')
  : path.resolve(process.env.SPLINCE_WEB_DIST ?? path.join(import.meta.dirname, '../web/dist'))

const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self' https: wss: http://localhost:* ws://localhost:* blob:",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

const TITLE_BAR = {
  light: { color: '#ECEBE6', symbolColor: '#131412', height: 40 },
  dark: { color: '#131412', symbolColor: '#ECEBE6', height: 40 },
}

let window
let tray
let quitting = false
/** Latest value per channel, kept until the web client subscribes. */
const pending = { 'deep-link': undefined, 'update-ready': undefined }
const subscribed = new Set()

// ─── Web client ──────────────────────────────────────────────────────────────

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
])

async function serve(request) {
  const url = new URL(request.url)
  let file
  try {
    file = path.join(webRoot, decodeURIComponent(url.pathname))
  } catch {
    return new Response(null, { status: 400 })
  }
  const inside = file === webRoot + path.sep || file.startsWith(webRoot + path.sep)
  if (url.host !== 'splince' || !inside) return new Response(null, { status: 404 })
  // Paths without an extension are routes of the single-page app.
  if (!path.extname(file)) file = path.join(webRoot, 'index.html')

  try {
    return new Response(await readFile(file), {
      headers: {
        'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    })
  } catch {
    return new Response(null, { status: 404 })
  }
}

// ─── Permissions ─────────────────────────────────────────────────────────────

const ALLOWED_PERMISSIONS = new Set([
  'media', // microphone, and camera for QR codes
  'notifications',
  'clipboard-sanitized-write',
  'persistent-storage', // keeps the browser engine from evicting keys and messages
  // Servers and call participants on the same machine or network.
  'local-network',
  'local-network-access',
  'loopback-network',
])

function restrictPermissions() {
  const isApp = url => URL.canParse(url) && new URL(url).host === 'splince' && new URL(url).protocol === 'app:'

  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) =>
    isApp(origin) && ALLOWED_PERMISSIONS.has(permission))

  session.defaultSession.setPermissionRequestHandler(async (_contents, permission, callback, details) => {
    if (!isApp(details.requestingUrl) || !ALLOWED_PERMISSIONS.has(permission)) return callback(false)
    if (permission === 'media' && isMac) {
      for (const type of details.mediaTypes ?? []) {
        if (!await systemPreferences.askForMediaAccess(type === 'video' ? 'camera' : 'microphone')) return callback(false)
      }
    }
    callback(true)
  })
}

function openExternally(url) {
  if (URL.canParse(url) && new URL(url).protocol === 'https:') shell.openExternal(url)
}

// ─── Window ──────────────────────────────────────────────────────────────────

const statePath = () => path.join(app.getPath('userData'), 'window.json')

function readWindowState() {
  try {
    const { bounds, maximized, theme } = JSON.parse(readFileSync(statePath(), 'utf8'))
    const area = screen.getDisplayMatching(bounds).workArea
    const visible = bounds.x < area.x + area.width && bounds.x + bounds.width > area.x &&
      bounds.y < area.y + area.height && bounds.y + bounds.height > area.y
    return { bounds: visible ? bounds : {}, maximized, theme }
  } catch {
    return { bounds: {}, maximized: false }
  }
}

let theme = 'light'

function saveWindowState() {
  const state = { bounds: window.getNormalBounds(), maximized: window.isMaximized(), theme }
  try {
    writeFileSync(statePath(), JSON.stringify(state))
  } catch (error) {
    console.error('Could not save the window state:', error.message)
  }
}

function createWindow() {
  const state = readWindowState()
  const startHidden = process.argv.includes(HIDDEN_FLAG) || (isMac && app.getLoginItemSettings().wasOpenedAtLogin)
  theme = state.theme === 'light' || state.theme === 'dark'
    ? state.theme
    : nativeTheme.shouldUseDarkColors ? 'dark' : 'light'

  window = new BrowserWindow({
    width: 1120,
    height: 760,
    ...state.bounds,
    minWidth: 360,
    minHeight: 480,
    show: false,
    // Otherwise a page in a window that was never shown believes it is visible.
    paintWhenInitiallyHidden: !startHidden,
    backgroundColor: TITLE_BAR[theme].color,
    icon: isLinux ? path.join(webRoot, 'icons/icon-512.png') : undefined,
    autoHideMenuBar: true,
    ...isMac
      ? { titleBarStyle: 'hiddenInset' }
      : { titleBarStyle: 'hidden', titleBarOverlay: TITLE_BAR[theme] },
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Outside macOS the spell checker would download dictionaries from Google.
      spellcheck: isMac,
      devTools: !app.isPackaged,
    },
  })
  window.once('show', () => { if (state.maximized) window.maximize() })
  if (!startHidden) window.once('ready-to-show', () => window.show())

  window.on('close', event => {
    saveWindowState()
    if (quitting) return
    event.preventDefault()
    window.hide()
  })
  window.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) subscribed.clear()
  })
  window.webContents.on('context-menu', showContextMenu)
  window.loadURL(`${ORIGIN}/`)
}

function showWindow() {
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function showContextMenu(_event, { isEditable, selectionText, editFlags }) {
  const items = []
  if (isEditable) items.push({ role: 'cut', enabled: editFlags.canCut })
  if (isEditable || selectionText) items.push({ role: 'copy', enabled: editFlags.canCopy })
  if (isEditable) items.push({ role: 'paste', enabled: editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' })
  if (items.length) Menu.buildFromTemplate(items).popup({ window })
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', event => {
    if (event.url.startsWith(`${ORIGIN}/`)) return
    event.preventDefault()
    openExternally(event.url)
  })
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.setWindowOpenHandler(({ url }) => {
    openExternally(url)
    return { action: 'deny' }
  })
})

// ─── Menu, tray and badge ────────────────────────────────────────────────────

function createMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...isMac ? [{ role: 'appMenu' }] : [],
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        ...app.isPackaged ? [] : [{ role: 'toggleDevTools' }],
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]))
}

function createTray() {
  // On macOS the Dock icon already does this job.
  if (isMac) return
  const icon = nativeImage.createFromPath(path.join(webRoot, 'icons/icon-512.png'))
  const size = isLinux ? 24 : 16
  tray = new Tray(icon.isEmpty() ? icon : icon.resize({ width: size, height: size, quality: 'best' }))
  tray.setToolTip(app.name)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${app.name}`, click: showWindow },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]))
  tray.on('click', showWindow)
}

/** A plain red dot for the Windows taskbar, which has no numeric badge. */
function badgeDot() {
  const size = 32
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - 15.5, y - 15.5) <= 15) pixels.set([0x3a, 0x3a, 0xe0, 0xff], (y * size + x) * 4)
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: 2 })
}

function setBadge(value) {
  const count = Number.isSafeInteger(value) && value > 0 ? value : 0
  if (process.platform === 'win32') window.setOverlayIcon(count ? badgeDot() : null, count ? `${count} unread` : '')
  else app.setBadgeCount(count)
  tray?.setToolTip(count ? `${app.name} (${count} unread)` : app.name)
}

// ─── Launch at login ─────────────────────────────────────────────────────────

const loginItem = { args: [HIDDEN_FLAG] }
const autostartPath = () =>
  path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'autostart', 'splince.desktop')

async function getLoginItem() {
  if (!isLinux) return app.getLoginItemSettings(loginItem).openAtLogin
  return readFile(autostartPath()).then(() => true, () => false)
}

async function setLoginItem(enabled) {
  if (!app.isPackaged) return
  if (!isLinux) return app.setLoginItemSettings({ ...loginItem, openAtLogin: enabled })
  const file = autostartPath()
  if (!enabled) return rm(file, { force: true })
  // An AppImage runs from a temporary mount; APPIMAGE holds its real location.
  const executable = (process.env.APPIMAGE ?? process.execPath).replace(/["`$\\]/g, '\\$&').replaceAll('%', '%%')
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `[Desktop Entry]\nType=Application\nName=${app.name}\nExec="${executable}" ${HIDDEN_FLAG}\n`)
}

// ─── Secrets ─────────────────────────────────────────────────────────────────

const secretsPath = () => path.join(app.getPath('userData'), 'secrets.json')

/** Without a keyring, Linux builds would fall back to a key that is public knowledge. */
const canProtectSecrets = async () =>
  await safeStorage.isAsyncEncryptionAvailable() &&
  (!isLinux || safeStorage.getSelectedStorageBackend() !== 'basic_text')

async function readSecrets() {
  try {
    return new Map(Object.entries(JSON.parse(await readFile(secretsPath(), 'utf8'))))
  } catch (error) {
    if (error.code === 'ENOENT') return new Map()
    throw error
  }
}

let lastWrite = Promise.resolve()

function storeSecret(name, value) {
  const write = lastWrite.then(async () => {
    if (typeof name !== 'string' || (value !== null && typeof value !== 'string')) throw new TypeError('Expected strings')
    if (value !== null && !await canProtectSecrets()) return false
    const secrets = await readSecrets()
    if (value === null) secrets.delete(name)
    else secrets.set(name, (await safeStorage.encryptStringAsync(value)).toString('base64'))
    const temporary = `${secretsPath()}.tmp`
    await writeFile(temporary, JSON.stringify(Object.fromEntries(secrets)), { mode: 0o600 })
    await rename(temporary, secretsPath())
    return true
  })
  lastWrite = write.catch(() => {})
  return write
}

async function readSecret(name) {
  const encrypted = (await readSecrets()).get(name)
  if (!encrypted || !await canProtectSecrets()) return null
  try {
    return (await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))).result
  } catch {
    return null
  }
}

// ─── Bridge ──────────────────────────────────────────────────────────────────

/** Delivers a value now, or as soon as the web client subscribes to the channel. */
function deliver(channel, value) {
  if (subscribed.has(channel)) window.webContents.send(channel, value)
  else pending[channel] = value
}

function registerBridge() {
  const fromApp = event => event.senderFrame?.origin === ORIGIN
  const on = (channel, handler) => ipcMain.on(channel, (event, ...args) => {
    if (fromApp(event)) handler(...args)
  })
  const handle = (channel, handler) => ipcMain.handle(channel, (event, ...args) => {
    if (!fromApp(event)) throw new Error('Forbidden')
    return handler(...args)
  })

  ipcMain.on('version', event => { event.returnValue = app.getVersion() })
  on('subscribe', channel => {
    if (!Object.hasOwn(pending, channel)) return
    subscribed.add(channel)
    if (pending[channel] !== undefined) window.webContents.send(channel, pending[channel])
    // A waiting update stays relevant after a reload, a link must only be handled once.
    if (channel === 'deep-link') pending[channel] = undefined
  })
  on('badge', setBadge)
  on('theme', value => {
    if (!Object.hasOwn(TITLE_BAR, value)) return
    theme = value
    window.setBackgroundColor(TITLE_BAR[value].color)
    if (!isMac) window.setTitleBarOverlay(TITLE_BAR[value])
  })
  on('content-protection', enabled => window.setContentProtection(enabled === true))
  on('focus', showWindow)
  on('install-update', () => {
    if (pending['update-ready'] === undefined) return
    quitting = true
    autoUpdater.quitAndInstall()
  })
  handle('login-item:get', getLoginItem)
  handle('login-item:set', enabled => setLoginItem(enabled === true))
  handle('secret:store', storeSecret)
  handle('secret:read', readSecret)
}

// ─── Links and updates ───────────────────────────────────────────────────────

function openLink(url) {
  if (!url?.startsWith(`${LINK_SCHEME}://`)) return
  deliver('deep-link', url)
  showWindow()
}

const findLink = argv => argv.find(argument => argument.startsWith(`${LINK_SCHEME}://`))

function checkForUpdates() {
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.on('update-downloaded', ({ version }) => {
    pending['update-ready'] = version
    deliver('update-ready', version)
  })
  autoUpdater.on('error', error => console.error('Update check failed:', error.message))
  const check = () => autoUpdater.checkForUpdates().catch(() => {}) // reported by the error event
  check()
  setInterval(check, 6 * 60 * 60 * 1000)
}

// ─── Start ───────────────────────────────────────────────────────────────────

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.enableSandbox()
  app.setAppUserModelId('com.maltasphere.splince')

  app.on('second-instance', (_event, argv) => {
    showWindow()
    openLink(findLink(argv))
  })
  app.on('open-url', (event, url) => {
    event.preventDefault()
    openLink(url)
  })
  app.on('activate', showWindow)
  app.on('before-quit', () => { quitting = true })

  app.whenReady().then(() => {
    if (app.isPackaged) app.setAsDefaultProtocolClient(LINK_SCHEME)
    protocol.handle('app', serve)
    restrictPermissions()
    registerBridge()
    createMenu()
    createWindow()
    createTray()
    openLink(findLink(process.argv))
    if (app.isPackaged) checkForUpdates()
  })
}
