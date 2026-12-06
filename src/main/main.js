'use strict'
// PeerChat - Electron main process: windows, settings and the bridge between
// the user interface and the peer-to-peer network.

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, screen, Menu } = require('electron')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { PeerChatNetwork } = require('./network')
const rf = require('./roomfile')
const nk = require('./nicknames')
const { JsonStore } = require('./store')
const pow = require('./pow')
const { HumanCheck } = require('./captcha')

// ---------------------------------------------------------- anti-automation
// The installed app refuses to start in remote-control / debugging modes that
// bots use to drive programs, and its windows cannot open developer tools.
if (app.isPackaged) {
  const banned = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-allow-origins', 'inspect', 'inspect-brk', 'inspect-port', 'enable-automation', 'headless']
  if (banned.some(s => app.commandLine.hasSwitch(s)) || process.argv.some(a => /^--(remote-debugging|inspect|enable-automation|headless)/i.test(a))) {
    app.exit(1)
  }
}
const humanCheck = new HumanCheck()
// Only for automated tests of the development build; never active in the installed app.
const TEST_SKIP_HUMAN_CHECK = !app.isPackaged && process.env.PEERCHAT_TEST_HUMAN === '1'

// ---------------------------------------------------------------- profiles
// `--profile=name` runs a separate identity (handy for running two copies on one PC).
const profileArg = process.argv.find(a => a.startsWith('--profile='))
if (profileArg) {
  const name = profileArg.split('=')[1].replace(/[^A-Za-z0-9_-]/g, '') || 'alt'
  app.setPath('userData', path.join(app.getPath('appData'), 'PeerChat-' + name))
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

const RENDERER = path.join(__dirname, '..', 'renderer')
const ICON = path.join(RENDERER, 'assets', 'icon.png')
const DEFAULT_ROOMS_DIR = path.join(__dirname, 'default-rooms')
const DEFAULT_GROUPS = ['Buddies', 'Family', 'Co-Workers']

let store, identity, net = null, signingOn = false
const windows = { signon: null, buddy: null, find: null }
const roomWins = new Map() // topic -> BrowserWindow
const imWins = new Map() // peerId -> BrowserWindow
const imLogs = new Map() // peerId -> [{...}] (this session only, never written to disk)
const pendingFiles = []
let defaultRooms = []

// ------------------------------------------------------------- persistence

function loadIdentity () {
  const file = path.join(app.getPath('userData'), 'identity.json')
  try {
    const id = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (/^[0-9a-f]{64}$/.test(id.seed)) return id
  } catch {}
  const id = { seed: crypto.randomBytes(32).toString('hex'), created: Date.now() }
  saveIdentity(id)
  return id
}

function saveIdentity (id) {
  const file = path.join(app.getPath('userData'), 'identity.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(id, null, 2), { mode: 0o600 })
}

// Every ID needs a proof-of-work stamp before other peers will talk to it.
// It takes a few seconds, once per ID, and is then saved with the identity.
async function ensureStamp () {
  if (pow.checkStamp(myId(), identity.powNonce)) return
  signonStage('stamp')
  identity.powNonce = await pow.findStampAsync(myId())
  saveIdentity(identity)
}

function signonStage (stage) {
  const w = windows.signon
  if (w && !w.isDestroyed()) w.webContents.send('pc:event', { type: 'signon-stage', stage })
}

function myId () {
  return require('hypercore-crypto').keyPair(Buffer.from(identity.seed, 'hex')).publicKey.toString('hex')
}

function loadDefaultRooms () {
  const order = ['town-square', 'tech-talk', 'music-lounge', 'sports-arena', 'hobbies-and-interests']
  return order.map(n => rf.parseRoomFile(fs.readFileSync(path.join(DEFAULT_ROOMS_DIR, n + '.pchat'), 'utf8')))
}

function allRooms () {
  const list = []
  const seen = new Set()
  for (const r of defaultRooms) {
    const roomId = rf.roomIdFor(r.key)
    seen.add(roomId)
    list.push({ roomId, room: withCustomSubs(r), isDefault: true, mine: false })
  }
  for (const r of store.get('rooms')) {
    const roomId = rf.roomIdFor(r.key)
    if (seen.has(roomId)) continue
    seen.add(roomId)
    list.push({ roomId, room: withCustomSubs(r), isDefault: false, mine: r.createdBy === myId() })
  }
  return list
}

function withCustomSubs (room) {
  const extra = (store.get('customSubrooms') || {})[rf.roomIdFor(room.key)] || []
  const names = new Set(room.subrooms.map(s => rf.normalizeSubName(s.name)))
  const subs = room.subrooms.map(s => Object.assign({}, s))
  for (const s of extra) if (!names.has(rf.normalizeSubName(s.name))) { names.add(rf.normalizeSubName(s.name)); subs.push(Object.assign({ custom: true }, s)) }
  return Object.assign({}, room, { subrooms: subs })
}

function findRoom (roomId) {
  const e = allRooms().find(r => r.roomId === roomId)
  if (e) return e.room
  if (net) {
    const p = net.listPublicRooms().find(r => r.roomId === roomId)
    if (p) return p.room
  }
  return null
}

function addRoom (room) {
  const r = rf.normalizeRoom(room)
  const roomId = rf.roomIdFor(r.key)
  if (!allRooms().some(x => x.roomId === roomId)) {
    store.set('rooms', store.get('rooms').concat([r]))
  }
  if (net && r.visibility === 'public' && r.createdBy === myId()) net.advertiseRoom(r)
  broadcast({ type: 'rooms-changed' })
  return roomId
}

// --------------------------------------------------------------- windows

function baseWindow (opts) {
  const win = new BrowserWindow(Object.assign({
    frame: false,
    show: false,
    backgroundColor: '#d4d0c8',
    icon: ICON,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      devTools: !app.isPackaged
    }
  }, opts))
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.once('ready-to-show', () => win.show())
  win.on('focus', () => win.webContents.send('pc:event', { type: 'window-focus', focused: true }))
  win.on('blur', () => { if (!win.isDestroyed()) win.webContents.send('pc:event', { type: 'window-focus', focused: false }) })
  return win
}

function load (win, page, params = {}) {
  win.loadFile(path.join(RENDERER, page), { query: params })
}

function openSignOn () {
  if (windows.signon && !windows.signon.isDestroyed()) { windows.signon.focus(); return }
  const wa = screen.getPrimaryDisplay().workArea
  const win = baseWindow({ width: 300, height: 580, resizable: false, maximizable: false, x: wa.x + wa.width - 340, y: wa.y + 30, title: 'Sign On' })
  windows.signon = win
  win.on('closed', () => {
    windows.signon = null
    if (!net && !signingOn) app.quit()
  })
  load(win, 'signon.html')
}

function openBuddyList () {
  if (windows.buddy && !windows.buddy.isDestroyed()) { windows.buddy.focus(); return }
  const wa = screen.getPrimaryDisplay().workArea
  const b = store.get('buddyBounds')
  const win = baseWindow(Object.assign({ width: 270, height: 620, minWidth: 230, minHeight: 380, x: wa.x + wa.width - 290, y: wa.y + 40, title: 'Buddy List' }, b || {}))
  windows.buddy = win
  win.on('close', () => { if (!win.isMinimized()) store.set('buddyBounds', win.getBounds()) })
  win.on('closed', () => {
    windows.buddy = null
    // closing the Buddy List signs you off, just like the classic messengers
    if (net) signOff(true)
  })
  load(win, 'buddylist.html')
}

function openFindChat (select) {
  if (windows.find && !windows.find.isDestroyed()) {
    windows.find.focus()
    if (select) windows.find.webContents.send('pc:event', { type: 'select-room', roomId: select })
    return
  }
  const win = baseWindow({ width: 640, height: 470, minWidth: 540, minHeight: 400, title: 'Find a Chat' })
  windows.find = win
  win.on('closed', () => { windows.find = null })
  load(win, 'findchat.html', select ? { select } : {})
}

function openRoom (roomId, sub = '') {
  if (!net) return
  const room = findRoom(roomId)
  if (!room) throw new Error('Unknown room')
  const topic = rf.topicFor(room.key, sub).toString('hex')
  const existing = roomWins.get(topic)
  if (existing && !existing.isDestroyed()) { existing.focus(); return topic }
  const offset = (roomWins.size % 6) * 26
  const wa = screen.getPrimaryDisplay().workArea
  const win = baseWindow({ width: 720, height: 520, minWidth: 540, minHeight: 380, x: wa.x + 80 + offset, y: wa.y + 60 + offset, title: room.name })
  roomWins.set(topic, win)
  win.on('closed', () => {
    roomWins.delete(topic)
    if (net) net.leaveRoom(topic)
    broadcast({ type: 'rooms-changed' })
  })
  load(win, 'room.html', { roomId, sub })
  return topic
}

function openIM (peerId, focus = true) {
  const existing = imWins.get(peerId)
  if (existing && !existing.isDestroyed()) { if (focus) existing.focus(); return existing }
  const offset = (imWins.size % 6) * 24
  const wa = screen.getPrimaryDisplay().workArea
  const win = baseWindow({ width: 460, height: 420, minWidth: 330, minHeight: 300, x: wa.x + 160 + offset, y: wa.y + 120 + offset, title: 'Instant Message', show: false })
  imWins.set(peerId, win)
  if (!focus) {
    win.removeAllListeners('ready-to-show')
    win.once('ready-to-show', () => { win.showInactive(); win.flashFrame(true) })
  }
  win.on('closed', () => imWins.delete(peerId))
  load(win, 'im.html', { peer: peerId })
  return win
}

function broadcast (ev) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('pc:event', ev)
  }
}

function closeAllChatWindows () {
  for (const w of [...roomWins.values(), ...imWins.values()]) if (!w.isDestroyed()) w.close()
  if (windows.find && !windows.find.isDestroyed()) windows.find.close()
}

// ---------------------------------------------------------------- network

function logIM (peerId, entry) {
  const log = imLogs.get(peerId) || []
  if (entry.id && log.some(e => e.id === entry.id && e.dir === entry.dir)) return
  log.push(entry)
  if (log.length > 300) log.splice(0, log.length - 300)
  imLogs.set(peerId, log)
}

function wireNetwork (n) {
  const forward = type => n.on(type, ev => broadcast(Object.assign({}, ev, { type })))
  ;['chat', 'members', 'room-event', 'typing', 'status'].forEach(forward)

  n.on('subroom', ev => {
    const all = store.get('customSubrooms') || {}
    const list = all[ev.roomId] || []
    if (!list.some(s => rf.normalizeSubName(s.name) === rf.normalizeSubName(ev.name))) {
      list.push({ name: ev.name, description: ev.description || '', by: ev.by || '' })
      all[ev.roomId] = list.slice(-50)
      store.set('customSubrooms', all)
    }
    broadcast(Object.assign({ type: 'subroom' }, ev))
  })
  n.on('im', ev => {
    logIM(ev.from, { dir: 'in', id: ev.id, text: ev.text, style: ev.style, ts: ev.ts, auto: ev.auto, nick: ev.nick })
    const ignored = (store.get('ignored') || []).includes(ev.from)
    if (ignored) return
    if (!imWins.has(ev.from)) openIM(ev.from, false)
    broadcast(Object.assign({ type: 'im' }, ev))
  })
  n.on('im-sent', ev => {
    logIM(ev.to, { dir: 'out', id: ev.id, text: ev.text, style: ev.style, ts: ev.ts, auto: ev.auto, nick: n.nick })
    broadcast(Object.assign({ type: 'im-sent' }, ev))
  })
  n.on('im-failed', ev => broadcast(Object.assign({ type: 'im-failed' }, ev)))
  n.on('presence', () => broadcast({ type: 'presence' }))
  n.on('public-rooms', () => broadcast({ type: 'public-rooms' }))
  n.on('directory', () => store.set('directory', n.exportDirectory()))
  n.on('profile', p => { saveProfile(p); broadcast({ type: 'profile', profile: p }) })
  n.on('nick-changed', ev => {
    saveProfile(n.profile())
    broadcast(Object.assign({ type: 'nick-changed' }, ev))
  })
}

function saveProfile (p) {
  store.data.nick = p.nick
  store.data.nickTs = p.nickTs
  store.data.desiredNick = p.desiredNick
  const known = (store.get('knownNicks') || []).filter(x => nk.nickKey(x) !== nk.nickKey(p.desiredNick))
  known.unshift(p.desiredNick)
  store.data.knownNicks = known.slice(0, 8)
  store.save()
}

async function signOn (nickInput, humanAnswer, opts = {}) {
  if (net) return net.profile()
  if (signingOn) throw new Error('Already signing on…')
  const v = nk.validateNick(nickInput)
  if (!v.ok) throw new Error(v.error)
  if (!TEST_SKIP_HUMAN_CHECK) humanCheck.verify(humanAnswer)
  store.set('autoJoinRoom', opts.autoJoinRoom !== false)
  signingOn = true
  try {
    await ensureStamp()
    signonStage('connect')
    // Keep our original claim (and its timestamp) if we sign on with the same name again.
    const sameAsBefore = store.get('desiredNick') && nk.nickKey(store.get('desiredNick')) === nk.nickKey(v.nick)
    const opts = {
      seed: identity.seed,
      powNonce: identity.powNonce,
      desiredNick: v.nick,
      nick: sameAsBefore && store.get('nick') ? store.get('nick') : v.nick,
      nickTs: sameAsBefore && store.get('nickTs') ? store.get('nickTs') : Date.now(),
      directory: store.get('directory') || [],
      bootstrap: Array.isArray(store.get('bootstrap')) && store.get('bootstrap').length ? store.get('bootstrap') : undefined,
      appVersion: app.getVersion()
    }
    const n = new PeerChatNetwork(opts)
    wireNetwork(n)
    net = n
    await n.start()
    if (store.get('away')) n.setAway(store.get('away'))
    n.setBuddies(store.get('buddies').map(b => b.id))
    for (const r of store.get('rooms')) if (r.visibility === 'public' && r.createdBy === n.id) n.advertiseRoom(r)
    signonStage('peers')
    await n.settle(5000)
    signonStage('name')
    saveProfile(n.profile())
    store.save(true)
    openBuddyList()
    if (windows.signon && !windows.signon.isDestroyed()) windows.signon.close()
    // Drop people straight into the conversation: open the main lobby room right away.
    if (store.get('autoJoinRoom') !== false && defaultRooms[0]) {
      setTimeout(() => { if (net) try { openRoom(rf.roomIdFor(defaultRooms[0].key), '') } catch {} }, 400)
    }
    while (pendingFiles.length) openRoomFile(pendingFiles.shift())
    return n.profile()
  } catch (err) {
    if (net) { await net.stop().catch(() => {}); net = null }
    throw err
  } finally {
    signingOn = false
  }
}

async function signOff (fromBuddyClose) {
  const n = net
  net = null
  closeAllChatWindows()
  if (n) {
    store.set('directory', n.exportDirectory())
    await n.stop().catch(() => {})
  }
  imLogs.clear()
  if (!fromBuddyClose && windows.buddy && !windows.buddy.isDestroyed()) {
    const b = windows.buddy
    windows.buddy = null
    b.close()
  }
  store.save(true)
  if (!quitting) openSignOn()
}

// --------------------------------------------------------- room files

function openRoomFile (file) {
  try {
    const room = rf.parseRoomFile(fs.readFileSync(file, 'utf8'))
    const roomId = addRoom(room)
    if (net) openFindChat(roomId)
    return roomId
  } catch (err) {
    dialog.showErrorBox('PeerChat', 'Could not open room file:\n' + file + '\n\n' + err.message)
    return null
  }
}

function handleArgvFiles (argv) {
  const files = argv.slice(1).filter(a => /\.pchat$/i.test(a) && fs.existsSync(a))
  for (const f of files) {
    if (net) openRoomFile(f)
    else pendingFiles.push(f)
  }
}

function safeFileName (name) {
  return String(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim().slice(0, 60) || 'room'
}

function openExternal (url) {
  try {
    const u = new URL(url)
    if (u.protocol === 'http:' || u.protocol === 'https:') shell.openExternal(u.toString())
  } catch {}
}

// ------------------------------------------------------------- IPC API

function requireNet () {
  if (!net) throw new Error('You are not signed on')
  return net
}

function buddyView () {
  const n = net
  const groups = store.get('groups')
  const buddies = store.get('buddies').map(b => {
    const p = n ? n.presenceOf(b.id) : { online: false, nick: null, away: null }
    const liveNick = p.nick && !/^User-[0-9a-f]{6}$/.test(p.nick) ? p.nick : null
    return { id: b.id, group: b.group, alias: b.alias || '', nick: liveNick || b.alias || b.lastNick || ('User-' + b.id.slice(0, 6)), online: p.online, away: p.away }
  })
  // remember the last nickname we saw for each buddy
  let changed = false
  for (const b of store.get('buddies')) {
    const v = buddies.find(x => x.id === b.id)
    if (v && v.online && v.nick && b.lastNick !== v.nick) { b.lastNick = v.nick; changed = true }
  }
  if (changed) store.save()
  return { groups, buddies }
}

const api = {
  state () {
    return {
      id: myId(),
      signedOn: !!net,
      profile: net ? net.profile() : { id: myId(), nick: store.get('nick') || '', desiredNick: store.get('desiredNick') || '' },
      knownNicks: store.get('knownNicks') || [],
      sounds: store.get('sounds') !== false,
      status: net ? net.status() : null,
      version: app.getVersion(),
      away: store.get('away') || null,
      awayPresets: store.get('awayPresets'),
      autoJoinRoom: store.get('autoJoinRoom') !== false
    }
  },
  signOn: (nick, answer, opts) => signOn(nick, answer, opts || {}),
  humanChallenge: () => ({ image: humanCheck.newChallenge(), skip: TEST_SKIP_HUMAN_CHECK }),
  signOff: () => signOff(false),
  setSounds: on => { store.set('sounds', !!on); broadcast({ type: 'settings' }); return !!on },
  setAway (msg) {
    const m = msg ? String(msg).slice(0, 300) : null
    store.set('away', m)
    if (m) {
      const presets = (store.get('awayPresets') || []).filter(x => x !== m)
      presets.unshift(m)
      store.set('awayPresets', presets.slice(0, 6))
    }
    if (net) net.setAway(m)
    broadcast({ type: 'away', away: m })
    return m
  },
  copy: text => { clipboard.writeText(String(text)); return true },
  openExternal: url => openExternal(url),

  // rooms
  myRooms: () => allRooms(),
  // Rooms with live head counts, for the Chat Rooms tab on the Buddy List.
  roomsOverview () {
    const n = net
    if (!n) return []
    const listed = new Map(n.listPublicRooms().map(r => [r.roomId, r.users]))
    return allRooms().map(r => {
      const mainTopic = rf.topicFor(r.room.key, '').toString('hex')
      const state = n.roomState(mainTopic)
      const users = state ? state.members.length : (listed.get(r.roomId) || 0)
      return { roomId: r.roomId, name: r.room.name, description: r.room.description, category: r.room.category, visibility: r.room.visibility, isDefault: r.isDefault, subrooms: r.room.subrooms.length, users, joined: !!state }
    })
  },
  publicRooms () {
    const n = requireNet()
    const mine = new Set(allRooms().map(r => r.roomId))
    return n.listPublicRooms().map(r => Object.assign({ saved: mine.has(r.roomId) }, r))
  },
  roomInfo (roomId) {
    const room = findRoom(roomId)
    if (!room) throw new Error('Unknown room')
    return { roomId, room: withCustomSubs(room), isDefault: defaultRooms.some(r => rf.roomIdFor(r.key) === roomId) }
  },
  openRoom: (roomId, sub) => openRoom(roomId, sub || ''),
  openFindChat: select => openFindChat(select),
  joinRoom (roomId, sub) {
    const n = requireNet()
    const room = findRoom(roomId)
    if (!room) throw new Error('Unknown room')
    // public rooms found in the directory are remembered once you visit them
    if (!allRooms().some(r => r.roomId === roomId)) addRoom(room)
    const state = n.joinRoom(room, sub || '')
    return Object.assign(state, { room: withCustomSubs(room), myId: n.id, myNick: n.nick })
  },
  sendChat: (topic, text, style) => requireNet().sendChat(topic, text, style),
  createSubroom (roomId, name, description) {
    const n = requireNet()
    const room = findRoom(roomId)
    if (!room) throw new Error('Unknown room')
    const mainTopic = rf.topicFor(room.key, '').toString('hex')
    let joinedHere = false
    if (!n.roomState(mainTopic)) { n.joinRoom(room, ''); joinedHere = true }
    const sname = n.createSubroom(mainTopic, name, description)
    if (joinedHere && !roomWins.has(mainTopic)) setTimeout(() => { if (net && !roomWins.has(mainTopic)) net.leaveRoom(mainTopic) }, 4000)
    return sname
  },
  createRoom (def) {
    const n = requireNet()
    const subs = String(def.subrooms || '').split(/[\n,]/).map(s => s.trim()).filter(Boolean)
    const room = rf.createRoom({ name: def.name, description: def.description, category: def.category, visibility: def.visibility, subrooms: subs }, n.id)
    return addRoom(room)
  },
  async importRoomFile (filePath) {
    let file = filePath
    if (!file) {
      const res = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), {
        title: 'Open a PeerChat room file',
        filters: [{ name: 'PeerChat Room', extensions: ['pchat'] }, { name: 'All files', extensions: ['*'] }],
        properties: ['openFile']
      })
      if (res.canceled || !res.filePaths[0]) return null
      file = res.filePaths[0]
    }
    const room = rf.parseRoomFile(fs.readFileSync(file, 'utf8'))
    return addRoom(room)
  },
  saveDirectoryRoom (roomId) {
    const room = findRoom(roomId)
    if (!room) throw new Error('Unknown room')
    return addRoom(room)
  },
  async exportRoomFile (roomId) {
    const room = findRoom(roomId)
    if (!room) throw new Error('Unknown room')
    const res = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow(), {
      title: 'Save room file to share',
      defaultPath: path.join(app.getPath('documents'), safeFileName(room.name) + '.pchat'),
      filters: [{ name: 'PeerChat Room', extensions: ['pchat'] }]
    })
    if (res.canceled || !res.filePath) return null
    fs.writeFileSync(res.filePath, rf.serializeRoom(withCustomSubs(room)))
    shell.showItemInFolder(res.filePath)
    return res.filePath
  },
  removeRoom (roomId) {
    if (defaultRooms.some(r => rf.roomIdFor(r.key) === roomId)) throw new Error('The built-in rooms cannot be removed')
    store.set('rooms', store.get('rooms').filter(r => rf.roomIdFor(r.key) !== roomId))
    if (net) net.stopAdvertising(roomId)
    broadcast({ type: 'rooms-changed' })
    return true
  },

  // people
  buddies: () => buddyView(),
  onlineUsers () {
    const n = requireNet()
    const buddyIds = new Set(store.get('buddies').map(b => b.id))
    return n.onlineUsers().map(u => Object.assign({ buddy: buddyIds.has(u.id) }, u))
  },
  userInfo (id) {
    const n = requireNet()
    if (id === n.id) return Object.assign({ self: true }, n.presenceOf(id), { nick: n.nick, away: n.away, online: true })
    return Object.assign({ buddy: store.get('buddies').some(b => b.id === id), ignored: (store.get('ignored') || []).includes(id) }, n.presenceOf(id))
  },
  addBuddy (id, group, alias) {
    id = String(id || '').trim().toLowerCase().replace(/^#/, '')
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('A buddy ID is the 64-character code shown under "My ID". Ask your buddy to copy theirs and send it to you.')
    if (id === myId()) throw new Error("That's your own ID!")
    const groups = store.get('groups')
    const g = groups.includes(group) ? group : groups[0]
    const list = store.get('buddies').filter(b => b.id !== id)
    const nickNow = net ? net.presenceOf(id).nick : null
    list.push({ id, group: g, alias: alias ? nk.cleanNick(alias) : '', lastNick: nickNow && !/^User-/.test(nickNow) ? nickNow : '' })
    store.set('buddies', list)
    if (net) net.setBuddies(list.map(b => b.id))
    broadcast({ type: 'buddies-changed' })
    return true
  },
  removeBuddy (id) {
    const list = store.get('buddies').filter(b => b.id !== id)
    store.set('buddies', list)
    if (net) net.setBuddies(list.map(b => b.id))
    broadcast({ type: 'buddies-changed' })
    return true
  },
  moveBuddy (id, group) {
    const b = store.get('buddies').find(x => x.id === id)
    if (b && store.get('groups').includes(group)) { b.group = group; store.save(); broadcast({ type: 'buddies-changed' }) }
    return true
  },
  addGroup (name) {
    const g = String(name || '').replace(/[^\w &'\-.]/g, '').trim().slice(0, 24)
    if (!g) throw new Error('Please enter a group name')
    const groups = store.get('groups')
    if (!groups.some(x => x.toLowerCase() === g.toLowerCase())) store.set('groups', groups.concat([g]))
    broadcast({ type: 'buddies-changed' })
    return g
  },
  removeGroup (name) {
    const groups = store.get('groups')
    if (groups.length <= 1) throw new Error('You need at least one group')
    const rest = groups.filter(g => g !== name)
    for (const b of store.get('buddies')) if (b.group === name) b.group = rest[0]
    store.set('groups', rest)
    broadcast({ type: 'buddies-changed' })
    return true
  },
  setIgnored (id, on) {
    const list = (store.get('ignored') || []).filter(x => x !== id)
    if (on) list.push(id)
    store.set('ignored', list)
    broadcast({ type: 'ignored-changed', ignored: list })
    return list
  },
  ignored: () => store.get('ignored') || [],

  // IMs
  openIM (peerId) {
    if (!/^[0-9a-f]{64}$/.test(peerId)) throw new Error('Invalid user')
    if (peerId === myId()) throw new Error("You can't send an Instant Message to yourself")
    openIM(peerId, true)
    return true
  },
  imInit (peerId) {
    const n = requireNet()
    return { me: n.profile(), peer: n.presenceOf(peerId), log: imLogs.get(peerId) || [], buddy: store.get('buddies').some(b => b.id === peerId) }
  },
  sendIM: (peerId, text, style) => requireNet().sendIM(peerId, text, style),
  typing: (peerId, on) => { if (net) net.sendTyping(peerId, on); return true }
}

ipcMain.handle('pc:call', async (e, method, args) => {
  const fn = Object.prototype.hasOwnProperty.call(api, method) ? api[method] : null
  if (!fn) throw new Error('Unknown method ' + method)
  return fn.apply(null, Array.isArray(args) ? args : [])
})

ipcMain.on('pc:win', (e, action) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  if (!win) return
  if (action === 'minimize') win.minimize()
  else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize()
  else if (action === 'close') win.close()
  else if (action === 'stop-flash') win.flashFrame(false)
})

// ------------------------------------------------------------ app lifecycle

let quitting = false

app.on('second-instance', (_e, argv) => {
  handleArgvFiles(argv)
  const w = windows.buddy || windows.signon
  if (w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); w.focus() }
})

app.on('before-quit', async e => {
  if (net && !quitting) {
    e.preventDefault()
    quitting = true
    const n = net
    net = null
    try { store.set('directory', n.exportDirectory()); store.save(true) } catch {}
    await Promise.race([n.stop().catch(() => {}), new Promise(resolve => setTimeout(resolve, 2500))])
    app.quit()
  } else {
    quitting = true
  }
})

app.on('window-all-closed', () => {
  if (!net && !signingOn) app.quit()
})

app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  app.setAppUserModelId('org.peerchat.messenger')
  identity = loadIdentity()
  store = new JsonStore(path.join(app.getPath('userData'), 'settings.json'), {
    nick: '',
    nickTs: 0,
    desiredNick: '',
    knownNicks: [],
    groups: DEFAULT_GROUPS.slice(),
    buddies: [],
    rooms: [],
    customSubrooms: {},
    directory: [],
    ignored: [],
    sounds: true,
    away: null,
    awayPresets: ["I'm away from my computer right now.", 'Out to lunch, back soon!', 'Gone to sleep. Talk tomorrow!'],
    bootstrap: null
  })
  // make sure lists are lists even if the file was edited by hand
  for (const k of ['groups', 'buddies', 'rooms', 'knownNicks', 'ignored']) if (!Array.isArray(store.get(k))) store.data[k] = k === 'groups' ? DEFAULT_GROUPS.slice() : []
  if (!store.get('groups').length) store.data.groups = DEFAULT_GROUPS.slice()
  defaultRooms = loadDefaultRooms()
  handleArgvFiles(process.argv)
  openSignOn()
  // development-only screenshot helper (the scripts folder is not shipped in the installer)
  const snap = path.join(__dirname, '..', '..', 'scripts', 'snapshot.js')
  if (process.env.PEERCHAT_SNAPSHOT && !app.isPackaged && fs.existsSync(snap)) require(snap).run({ api, store, windows, roomWins, imWins, defaultRooms, dir: process.env.PEERCHAT_SNAPSHOT })
})
