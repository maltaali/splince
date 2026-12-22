// Exposes the interface described in bridge.d.ts. Sandboxed preload scripts must be CommonJS.
const { contextBridge, ipcRenderer } = require('electron')

function subscribe(channel, callback) {
  const listener = (_event, value) => callback(value)
  ipcRenderer.on(channel, listener)
  ipcRenderer.send('subscribe', channel)
  return () => ipcRenderer.off(channel, listener)
}

contextBridge.exposeInMainWorld('splinceDesktop', {
  platform: process.platform,
  version: ipcRenderer.sendSync('version'),
  setBadge: count => ipcRenderer.send('badge', count),
  setTheme: theme => ipcRenderer.send('theme', theme),
  setContentProtection: enabled => ipcRenderer.send('content-protection', enabled),
  focus: () => ipcRenderer.send('focus'),
  getLoginItem: () => ipcRenderer.invoke('login-item:get'),
  setLoginItem: enabled => ipcRenderer.invoke('login-item:set', enabled),
  onDeepLink: callback => subscribe('deep-link', callback),
  onUpdateReady: callback => subscribe('update-ready', callback),
  installUpdate: () => ipcRenderer.send('install-update'),
  storeSecret: (name, value) => ipcRenderer.invoke('secret:store', name, value),
  readSecret: name => ipcRenderer.invoke('secret:read', name),
})
