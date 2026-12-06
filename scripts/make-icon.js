'use strict'
// Renders src/renderer/assets/logo.svg into build/icon.ico (multi-size) and
// src/renderer/assets/icon.png. Run with: npm run icon
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const svg = fs.readFileSync(path.join(root, 'src', 'renderer', 'assets', 'logo.svg'), 'utf8')
const sizes = [16, 24, 32, 48, 64, 128, 256]

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
  await win.loadURL('data:text/html,<html><body></body></html>')
  const pngs = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image()
    img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))}
    await img.decode()
    const out = {}
    for (const s of ${JSON.stringify(sizes)}) {
      const c = document.createElement('canvas'); c.width = s; c.height = s
      const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(img, 0, 0, s, s)
      out[s] = c.toDataURL('image/png').split(',')[1]
    }
    return out
  })()`)
  const bufs = sizes.map(s => Buffer.from(pngs[s], 'base64'))
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4)
  const entries = []
  let offset = 6 + 16 * sizes.length
  sizes.forEach((s, i) => {
    const e = Buffer.alloc(16)
    e.writeUInt8(s >= 256 ? 0 : s, 0); e.writeUInt8(s >= 256 ? 0 : s, 1)
    e.writeUInt8(0, 2); e.writeUInt8(0, 3)
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6)
    e.writeUInt32LE(bufs[i].length, 8); e.writeUInt32LE(offset, 12)
    offset += bufs[i].length
    entries.push(e)
  })
  fs.mkdirSync(path.join(root, 'build'), { recursive: true })
  fs.writeFileSync(path.join(root, 'build', 'icon.ico'), Buffer.concat([header, ...entries, ...bufs]))
  fs.writeFileSync(path.join(root, 'build', 'icon.png'), bufs[sizes.length - 1])
  fs.writeFileSync(path.join(root, 'src', 'renderer', 'assets', 'icon.png'), bufs[sizes.indexOf(64)])
  console.log('icons written')
  app.quit()
})
