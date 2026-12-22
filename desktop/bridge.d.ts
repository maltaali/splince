/**
 * The complete interface between the web client and the desktop app.
 * `window.splinceDesktop` exists only inside the desktop app.
 */
export interface SplinceDesktop {
  readonly platform: 'darwin' | 'win32' | 'linux'
  /** Version of the desktop app, e.g. "1.2.0". */
  readonly version: string

  /** Unread count on the dock or taskbar icon. 0 removes it. */
  setBadge(count: number): void
  /** Colours of the native window controls. Call it whenever the resolved theme changes. */
  setTheme(theme: 'light' | 'dark'): void
  /** Hides the window from screenshots and screen sharing. No effect on Linux. */
  setContentProtection(enabled: boolean): void
  /** Shows the window and brings it to the front, e.g. after a click on a notification. */
  focus(): void

  /** Whether the app starts, hidden, when the user logs in. */
  getLoginItem(): Promise<boolean>
  setLoginItem(enabled: boolean): Promise<void>

  /**
   * Receives `splince://` links, including one that started the app before this call.
   * The link comes from outside: treat it as untrusted. Returns a function that unsubscribes.
   */
  onDeepLink(callback: (url: string) => void): () => void
  /** Called once a new version is downloaded. Returns a function that unsubscribes. */
  onUpdateReady(callback: (version: string) => void): () => void
  /** Restarts into the downloaded version. */
  installUpdate(): void

  /**
   * Stores a string encrypted with a key held by the operating system; `null` deletes it.
   * Resolves to false if the system has no protected key storage. Nothing is stored in that case.
   */
  storeSecret(name: string, value: string | null): Promise<boolean>
  /** Resolves to null if the secret does not exist or can no longer be decrypted. */
  readSecret(name: string): Promise<string | null>
}

declare global {
  interface Window {
    splinceDesktop?: SplinceDesktop
  }
}
