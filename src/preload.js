'use strict'
const { contextBridge, ipcRenderer, webUtils } = require('electron')

const listeners = new Set()
ipcRenderer.on('pc:event', (_e, ev) => { for (const fn of listeners) { try { fn(ev) } catch (err) { console.error(err) } } })

contextBridge.exposeInMainWorld('pc', {
  call: (method, ...args) => ipcRenderer.invoke('pc:call', method, args),
  on: fn => { listeners.add(fn); return () => listeners.delete(fn) },
  win: action => ipcRenderer.send('pc:win', action),
  pathForFile: file => { try { return webUtils.getPathForFile(file) } catch { return null } },
  params: Object.fromEntries(new URLSearchParams(location.search))
})
