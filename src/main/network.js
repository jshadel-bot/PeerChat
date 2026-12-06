'use strict'
// PeerChat peer-to-peer network core.
//
// * Transport: Hyperswarm (a distributed hash table with UDP hole punching).
//   Every connection is end-to-end encrypted with the Noise protocol.
// * Identity: each user has an Ed25519 key pair. The public key is the user's
//   permanent unique ID and is also the Noise key of their connections, so a
//   peer's ID is cryptographically proven on every direct connection.
// * Rooms: a room key (from a .pchat file) is hashed into a discovery topic
//   for the main room and one per sub room. Peers prove they hold the key with
//   an HMAC before they are trusted as members of that room.
// * Messages: room messages are signed by their author and flooded (gossiped)
//   between room members, so they reach everyone even when not everybody is
//   directly connected to everybody else.
// * IMs: sent straight to the other person's computer over a direct
//   connection (found on the DHT by their public key).
//
// This file has no Electron dependency so it can be tested with plain Node.

const { EventEmitter } = require('events')
const { StringDecoder } = require('string_decoder')
const crypto = require('crypto')
const Hyperswarm = require('hyperswarm')
const hc = require('hypercore-crypto')
const b4a = require('b4a')
const rf = require('./roomfile')
const nk = require('./nicknames')
const pow = require('./pow')

const PROTOCOL = 2
const MAX_LINE = 96 * 1024
const MAX_TEXT = 1000
const MAX_HOPS = 8
const HISTORY_KEEP = 150
const HISTORY_SEND = 75
const ANNOUNCE_EVERY = 60 * 1000
const HERE_EVERY = 45 * 1000
const PRESENCE_TTL = 150 * 1000
const ROOMAD_EVERY = 4 * 60 * 1000
const ROOMAD_TTL = 15 * 60 * 1000
const DIRECTORY_TTL = 30 * 24 * 3600 * 1000
const MAX_AGE = 60 * 60 * 1000
const MAX_FUTURE = 10 * 60 * 1000
const QUIET_JOIN = 6000
const IM_TIMEOUT = 25 * 1000
const MAX_MSGS_PER_SEC = 60
// anti-flood limits (per person)
const CHAT_LIMIT = 8 // room messages ...
const CHAT_WINDOW = 10 * 1000 // ... per 10 seconds
const SUBROOM_LIMIT = 3 // new sub rooms per minute
const IM_LIMIT = 10 // instant messages per 10 seconds
const REPEAT_LIMIT = 3 // the same text this many times in a row

const HEX64 = /^[0-9a-f]{64}$/
const now = () => Date.now()
const randomId = () => crypto.randomBytes(12).toString('hex')

function cleanText (s, max = MAX_TEXT) {
  return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, max)
}

function cleanStyle (s) {
  if (!s || typeof s !== 'object') return {}
  const out = {}
  if (s.b) out.b = 1
  if (s.i) out.i = 1
  if (s.u) out.u = 1
  if (typeof s.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.color)) out.color = s.color
  if ([1, 2, 3, 4].includes(s.size)) out.size = s.size
  if (['serif', 'sans', 'mono', 'comic'].includes(s.font)) out.font = s.font
  return out
}

class PeerChatNetwork extends EventEmitter {
  constructor (opts = {}) {
    super()
    if (!opts.seed || !HEX64.test(opts.seed)) throw new Error('A 32-byte hex identity seed is required')
    this.keyPair = hc.keyPair(b4a.from(opts.seed, 'hex'))
    this.id = b4a.toString(this.keyPair.publicKey, 'hex')
    // proof-of-work ID stamp (see pow.js); peers refuse IDs without one
    this.powBits = Number.isInteger(opts.powBits) ? opts.powBits : pow.POW_BITS
    this.powNonce = opts.powNonce
    if (!pow.checkStamp(this.id, this.powNonce, this.powBits)) throw new Error('This ID has no valid proof-of-work stamp')
    this.rates = new Map() // "kind:id" -> timestamps of recent messages
    this.lastSent = { text: '', count: 0 }
    this.bootstrap = opts.bootstrap || undefined
    this.appVersion = opts.appVersion || '1.0.0'
    this.firewall = opts.firewall || undefined // (remotePublicKey) => true to refuse a connection

    this.desiredNick = nk.cleanNick(opts.desiredNick || opts.nick || 'Guest')
    this.nick = nk.cleanNick(opts.nick || this.desiredNick)
    this.nickTs = Number(opts.nickTs) || now()
    this.away = null

    this.swarm = null
    this.peers = new Map() // id -> peer
    this.topics = new Map() // topicHex -> room/topic state
    this.seen = new Map() // gossip message id -> time first seen
    this.directory = new Map() // id -> { nick, nickTs, away, lastSeen, env }
    this.publicRooms = new Map() // roomId -> { room, lastSeen, users, from }
    this.buddies = new Set()
    this.pendingIMs = new Map() // peerId -> [{ msg, timer }]
    this.advertised = new Map() // roomId -> room (public rooms we advertise)
    this.timers = []
    this.started = false
    this._debounce = new Map()

    for (const e of opts.directory || []) this._loadDirectoryEntry(e)
  }

  // ------------------------------------------------------------------ lifecycle

  async start () {
    if (this.started) return
    this.started = true
    // Before going online, make sure we don't take a name we already know is taken.
    this._checkMyNick(true)

    this.swarm = new Hyperswarm({ keyPair: this.keyPair, bootstrap: this.bootstrap, maxPeers: 128, firewall: this.firewall })
    this.swarm.on('connection', (conn, info) => this._onConnection(conn, info))
    this.swarm.on('update', () => this._schedule('status', () => this._emitStatus(), 250))

    this.lobby = this._joinTopic({ key: rf.LOBBY_KEY, name: 'Lobby', visibility: 'public' }, '', { lobby: true })

    this.timers.push(setInterval(() => this._announce(), ANNOUNCE_EVERY))
    this.timers.push(setInterval(() => this._advertiseRooms(), ROOMAD_EVERY))
    this.timers.push(setInterval(() => this._sweep(), 15 * 1000))
    this._announce()
  }

  // Resolves once the lobby has been announced on the DHT (or after `ms`).
  async settle (ms = 6000) {
    const flushed = this.lobby && this.lobby.discovery ? this.lobby.discovery.flushed().catch(() => {}) : Promise.resolve()
    await Promise.race([flushed, new Promise(resolve => setTimeout(resolve, ms))])
    // give freshly opened connections a moment to exchange hellos and directories
    await new Promise(resolve => setTimeout(resolve, Math.min(1500, ms)))
    return this.nick
  }

  async stop () {
    if (!this.started) return
    for (const t of this.topics.values()) if (!t.lobby) this._publish(t, 'bye', {})
    for (const t of this.timers) clearInterval(t)
    for (const t of this.topics.values()) { clearInterval(t.hereTimer); clearTimeout(t.hereSoon) }
    for (const [, q] of this.pendingIMs) for (const p of q) clearTimeout(p.timer)
    this.pendingIMs.clear()
    for (const t of this._debounce.values()) clearTimeout(t)
    await new Promise(resolve => setTimeout(resolve, 150))
    this.started = false
    const swarm = this.swarm
    this.swarm = null
    this.topics.clear()
    if (swarm) await swarm.destroy().catch(() => {})
  }

  // ---------------------------------------------------------------- identity

  setNick (desired) {
    const v = nk.validateNick(desired)
    if (!v.ok) throw new Error(v.error)
    this.desiredNick = v.nick
    this.nick = v.nick
    this.nickTs = now()
    this._checkMyNick(true)
    this._afterProfileChange()
    return this.nick
  }

  setAway (message) {
    this.away = message ? cleanText(message, 300) : null
    this._afterProfileChange()
  }

  profile () {
    return { id: this.id, nick: this.nick, nickTs: this.nickTs, desiredNick: this.desiredNick, away: this.away }
  }

  displayNick (id, fallback) {
    if (id === this.id) return this.nick
    const p = this.peers.get(id)
    if (p && p.nick) return p.nick
    const d = this.directory.get(id)
    if (d && d.nick) return d.nick
    return fallback || ('User-' + id.slice(0, 6))
  }

  presenceOf (id) {
    const p = this.peers.get(id)
    const d = this.directory.get(id)
    const online = !!(p && p.helloed) || !!(d && now() - d.lastSeen < PRESENCE_TTL)
    return { id, nick: this.displayNick(id), online, away: (p && p.helloed ? p.away : d && d.away) || null, direct: !!(p && p.helloed) }
  }

  exportDirectory () {
    const out = []
    for (const [id, d] of this.directory) {
      if (now() - d.lastSeen > DIRECTORY_TTL) continue
      out.push({ id, nick: d.nick, nickTs: d.nickTs, lastSeen: d.lastSeen, env: d.env || null })
    }
    return out
  }

  onlineUsers () {
    const out = []
    if (!this.lobby) return out
    for (const id of this._memberIds(this.lobby)) out.push(this.presenceOf(id))
    return out
  }

  // ------------------------------------------------------------------- rooms

  joinRoom (room, sub = '') {
    const r = rf.normalizeRoom(room)
    const t = this._joinTopic(r, sub || '', {})
    if (!sub && r.visibility === 'public') {
      this.advertised.set(t.roomId, r)
      // wait a moment so the head count includes the people we are about to meet
      this._schedule('ad:' + t.roomId, () => { if (this.topics.has(t.topic)) this._advertiseRoom(r) }, 2500)
    }
    return this.roomState(t.topic)
  }

  leaveRoom (topic) {
    const t = this.topics.get(topic)
    if (!t || t.lobby) return
    this._publish(t, 'bye', {})
    if (!t.sub && t.visibility === 'public' && this.lobby) {
      const r = this.advertised.get(t.roomId)
      if (r) this._publish(this.lobby, 'roomad', { room: rf.normalizeRoom(r), users: 0 })
    }
    for (const p of this.peers.values()) {
      if (p.rooms.delete(topic) || p.helloed) this._send(p, { t: 'leave', topic })
    }
    clearInterval(t.hereTimer)
    clearTimeout(t.hereSoon)
    if (t.discovery) t.discovery.destroy().catch(() => {})
    this.topics.delete(topic)
    if (!t.sub && this.advertised.has(t.roomId) && !this._isMyRoom(t.roomId)) this.advertised.delete(t.roomId)
  }

  // Public rooms we created keep being listed in the lobby directory.
  advertiseRoom (room) {
    const r = rf.normalizeRoom(room)
    if (r.visibility !== 'public') return
    this.advertised.set(rf.roomIdFor(r.key), Object.assign({}, r, { mine: true }))
    this._advertiseRoom(r)
  }

  stopAdvertising (roomId) { this.advertised.delete(roomId) }

  _isMyRoom (roomId) {
    const r = this.advertised.get(roomId)
    return !!(r && r.mine)
  }

  roomState (topic) {
    const t = this.topics.get(topic)
    if (!t) return null
    return {
      topic,
      roomId: t.roomId,
      roomName: t.roomName,
      sub: t.sub,
      members: this._members(t),
      history: t.history.map(env => this._chatItem(t, JSON.parse(env.m), true)),
      subrooms: [...t.customSubs.values()].map(s => ({ name: s.name, description: s.description, by: s.by }))
    }
  }

  sendChat (topic, text, style) {
    const t = this.topics.get(topic)
    if (!t || t.lobby) throw new Error('You are not in that room')
    const body = cleanText(text).trim()
    if (!body) return null
    this._checkOwnLimits('chat', body)
    return this._publish(t, 'chat', { text: body, style: cleanStyle(style) })
  }

  // Create a new sub room inside a room. Everyone in the main room learns about it.
  createSubroom (mainTopic, name, description) {
    const t = this.topics.get(mainTopic)
    if (!t || t.sub) throw new Error('Open the main room first')
    const sname = cleanText(name, 40).replace(/\s+/g, ' ').trim()
    if (sname.length < 2) throw new Error('Sub room names need at least 2 characters')
    if (!this._take('subroom-out', this.id, SUBROOM_LIMIT, 60 * 1000)) throw new Error('You are creating sub rooms too quickly. Please wait a minute.')
    this._publish(t, 'subroom', { name: sname, description: cleanText(description, 140).trim() })
    return sname
  }

  listPublicRooms () {
    const out = []
    for (const [roomId, e] of this.publicRooms) {
      if (now() - e.lastSeen > ROOMAD_TTL) continue
      out.push({ roomId, room: e.room, users: e.users, lastSeen: e.lastSeen })
    }
    return out.sort((a, b) => b.users - a.users || a.room.name.localeCompare(b.room.name))
  }

  // --------------------------------------------------------------------- IMs

  setBuddies (ids) {
    const next = new Set(ids.filter(id => HEX64.test(id) && id !== this.id))
    for (const id of this.buddies) if (!next.has(id) && this.swarm) this.swarm.leavePeer(b4a.from(id, 'hex'))
    for (const id of next) if (!this.buddies.has(id) && this.swarm) this.swarm.joinPeer(b4a.from(id, 'hex'))
    this.buddies = next
    this._schedule('presence', () => this.emit('presence'), 100)
  }

  sendIM (to, text, style, opts = {}) {
    if (!HEX64.test(to) || to === this.id) throw new Error('Invalid buddy ID')
    const body = cleanText(text).trim()
    if (!body) return null
    if (!opts.auto) this._checkOwnLimits('im:' + to, body)
    const msg = { t: 'im', id: randomId(), text: body, style: cleanStyle(style), ts: now(), auto: !!opts.auto }
    const p = this.peers.get(to)
    if (p && p.helloed) {
      this._send(p, msg)
      this.emit('im-sent', { to, id: msg.id, text: msg.text, style: msg.style, ts: msg.ts, auto: msg.auto })
      return { id: msg.id, status: 'sent' }
    }
    // Not connected yet: look the person up on the DHT and deliver when we connect.
    if (this.swarm && !this.buddies.has(to)) this.swarm.joinPeer(b4a.from(to, 'hex'))
    const q = this.pendingIMs.get(to) || []
    const entry = { msg }
    entry.timer = setTimeout(() => {
      const list = this.pendingIMs.get(to) || []
      const i = list.indexOf(entry)
      if (i >= 0) list.splice(i, 1)
      if (!list.length) this.pendingIMs.delete(to)
      this.emit('im-failed', { to, id: msg.id, text: msg.text, reason: this.displayNick(to) + ' could not be reached (they may be offline).' })
    }, IM_TIMEOUT)
    q.push(entry)
    this.pendingIMs.set(to, q)
    return { id: msg.id, status: 'pending' }
  }

  sendTyping (to, typing) {
    const p = this.peers.get(to)
    if (p && p.helloed) this._send(p, { t: 'typing', on: !!typing })
  }

  status () {
    return {
      id: this.id,
      nick: this.nick,
      connections: [...this.peers.values()].filter(p => p.helloed).length,
      online: this.lobby ? this._memberIds(this.lobby).length + 1 : 1
    }
  }

  // ------------------------------------------------------------ internals

  _joinTopic (room, sub, { lobby }) {
    const topicBuf = rf.topicFor(room.key, sub)
    const topic = b4a.toString(topicBuf, 'hex')
    const existing = this.topics.get(topic)
    if (existing) return existing
    const subDef = (room.subrooms || []).find(s => rf.normalizeSubName(s.name) === rf.normalizeSubName(sub))
    const t = {
      topic,
      topicBuf,
      key: b4a.from(room.key, 'hex'),
      roomId: rf.roomIdFor(room.key),
      roomName: room.name,
      visibility: room.visibility,
      sub: sub ? (subDef ? subDef.name : sub) : '',
      lobby: !!lobby,
      members: new Map(), // id -> { nick, away, lastSeen }
      announced: new Set(),
      quietUntil: now() + QUIET_JOIN,
      history: [],
      customSubs: new Map(),
      histAsked: new Set(),
      joinedAt: now(),
      discovery: null,
      hereTimer: null
    }
    this.topics.set(topic, t)
    t.discovery = this.swarm.join(topicBuf, { server: true, client: true })
    for (const p of this.peers.values()) if (p.helloed) this._sendJoin(p, t)
    if (!t.lobby) {
      this._publish(t, 'here', {})
      t.hereTimer = setInterval(() => this._publish(t, 'here', {}), HERE_EVERY)
    }
    return t
  }

  _proof (t, from, to) {
    return crypto.createHmac('sha256', t.key).update(`join|${t.topic}|${from}|${to}`).digest('hex')
  }

  _sendJoin (p, t) {
    this._send(p, { t: 'join', topic: t.topic, proof: this._proof(t, this.id, p.id) })
  }

  _onConnection (conn, info) {
    const id = b4a.toString(conn.remotePublicKey, 'hex')
    if (id === this.id) { conn.destroy(); return }
    const old = this.peers.get(id)
    const peer = { id, conn, decoder: new StringDecoder('utf8'), buf: '', helloed: false, nick: null, nickTs: 0, away: null, rooms: new Set(), rate: 0, rateAt: now(), typing: false }
    this.peers.set(id, peer)
    if (old) { old.replaced = true; old.conn.destroy() }

    conn.on('data', data => this._onData(peer, data))
    conn.on('error', () => {})
    conn.on('close', () => this._onClose(peer))
    this._send(peer, { t: 'hello', v: PROTOCOL, app: this.appVersion, nick: this.nick, nickTs: this.nickTs, away: this.away, pow: this.powNonce })
    // share the signed nickname claims we know about so newcomers can avoid duplicates
    const dir = []
    for (const d of this.directory.values()) if (d.env) dir.push(d.env)
    if (this.lobby && this.lobby.myAnnounce) dir.push(this.lobby.myAnnounce)
    if (dir.length) this._send(peer, { t: 'dir', items: dir.slice(-400) })
    for (const t of this.topics.values()) this._sendJoin(peer, t)
    const ads = []
    for (const e of this.publicRooms.values()) if (e.env && now() - e.lastSeen < ROOMAD_TTL) ads.push(e.env)
    if (ads.length && this.lobby) this._send(peer, { t: 'ads', items: ads.slice(0, 100) })
  }

  _onClose (peer) {
    if (this.peers.get(peer.id) === peer) this.peers.delete(peer.id)
    if (peer.replaced) return
    for (const topic of peer.rooms) {
      const t = this.topics.get(topic)
      if (t) this._schedule('members:' + topic, () => this._emitMembers(t), 300)
    }
    peer.rooms.clear()
    if (peer.helloed) {
      const d = this.directory.get(peer.id)
      if (d) d.lastSeen = Math.min(d.lastSeen, now() - PRESENCE_TTL + 5000) // fade out quickly
      if (peer.typing) this.emit('typing', { from: peer.id, on: false })
    }
    this._schedule('presence', () => this.emit('presence'), 300)
    this._schedule('status', () => this._emitStatus(), 300)
  }

  _send (peer, obj) {
    if (!peer.conn || peer.conn.destroyed) return
    try { peer.conn.write(JSON.stringify(obj) + '\n') } catch {}
  }

  _onData (peer, data) {
    peer.buf += peer.decoder.write(data)
    if (peer.buf.length > MAX_LINE * 4) { peer.conn.destroy(); return }
    let nl
    while ((nl = peer.buf.indexOf('\n')) !== -1) {
      const line = peer.buf.slice(0, nl)
      peer.buf = peer.buf.slice(nl + 1)
      if (!line || line.length > MAX_LINE) continue
      const t = now()
      if (t - peer.rateAt > 1000) { peer.rateAt = t; peer.rate = 0 }
      if (++peer.rate > MAX_MSGS_PER_SEC) continue
      let msg
      try { msg = JSON.parse(line) } catch { continue }
      if (!msg || typeof msg !== 'object') continue
      try { this._handle(peer, msg) } catch (err) { this.emit('debug', 'bad message from ' + peer.id.slice(0, 8) + ': ' + err.message) }
    }
  }

  _handle (peer, msg) {
    if (!peer.helloed && msg.t !== 'hello') return
    switch (msg.t) {
      case 'hello':
      case 'profile': {
        const first = !peer.helloed
        if (first && !pow.checkStamp(peer.id, msg.pow, this.powBits)) {
          // no valid ID stamp: an old version or a bot. Hang up.
          this.emit('debug', 'refused ' + peer.id.slice(0, 8) + ': missing ID stamp')
          peer.refused = true
          peer.conn.destroy()
          return
        }
        peer.helloed = true
        peer.nick = nk.cleanNick(msg.nick) || peer.nick || ('User-' + peer.id.slice(0, 6))
        peer.nickTs = Number(msg.nickTs) || now()
        peer.away = msg.away ? cleanText(msg.away, 300) : null
        this._noteClaim(peer.id, peer.nick, peer.nickTs, peer.away, now(), null)
        if (first) this._flushIMs(peer)
        for (const topic of peer.rooms) {
          const t = this.topics.get(topic)
          if (t) { this._touchMember(t, peer.id, peer.nick, peer.away); this._schedule('members:' + topic, () => this._emitMembers(t), 200) }
        }
        this._schedule('status', () => this._emitStatus(), 200)
        break
      }
      case 'dir': {
        if (!Array.isArray(msg.items)) break
        for (const env of msg.items.slice(0, 500)) this._applyDirEnv(env)
        break
      }
      case 'join': {
        const t = this.topics.get(msg.topic)
        if (!t || typeof msg.proof !== 'string') break
        const expect = this._proof(t, peer.id, this.id)
        if (msg.proof.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(msg.proof), Buffer.from(expect))) break
        if (peer.rooms.has(t.topic)) break
        peer.rooms.add(t.topic)
        // Answer with our own proof: they may have joined after our join was sent
        // (or before we knew this room), so they don't know we are here yet.
        if (!msg.reply) this._send(peer, { t: 'join', topic: t.topic, proof: this._proof(t, this.id, peer.id), reply: true })
        this._touchMember(t, peer.id, peer.nick, peer.away)
        this._schedule('members:' + t.topic, () => this._emitMembers(t), 200)
        // ask the first couple of members we meet for recent history
        if (!t.lobby && t.histAsked.size < 2 && !t.histAsked.has(peer.id)) {
          t.histAsked.add(peer.id)
          this._send(peer, { t: 'histreq', topic: t.topic })
        }
        break
      }
      case 'leave': {
        const t = this.topics.get(msg.topic)
        if (!t) break
        peer.rooms.delete(t.topic)
        t.members.delete(peer.id)
        this._schedule('members:' + t.topic, () => this._emitMembers(t), 200)
        break
      }
      case 'g':
        this._onGossip(peer, msg, false)
        break
      case 'ads': {
        if (!this.lobby || !Array.isArray(msg.items)) break
        for (const env of msg.items.slice(0, 100)) {
          if (env && typeof env === 'object') this._onGossip(peer, Object.assign({}, env, { topic: this.lobby.topic }), true)
        }
        break
      }
      case 'histreq': {
        const t = this.topics.get(msg.topic)
        if (!t || !peer.rooms.has(t.topic)) break
        this._send(peer, { t: 'hist', topic: t.topic, items: t.history.slice(-HISTORY_SEND), subs: [...t.customSubs.values()].map(s => s.env) })
        break
      }
      case 'hist': {
        const t = this.topics.get(msg.topic)
        if (!t || !peer.rooms.has(t.topic) || !t.histAsked.has(peer.id)) break
        const items = (Array.isArray(msg.items) ? msg.items : []).concat(Array.isArray(msg.subs) ? msg.subs : [])
        for (const env of items.slice(0, HISTORY_SEND + 60)) {
          if (env && typeof env === 'object') this._onGossip(peer, Object.assign({}, env, { topic: t.topic }), true)
        }
        break
      }
      case 'im': {
        if (!peer.helloed) break
        if (!this._take('im-in', peer.id, IM_LIMIT, CHAT_WINDOW)) break
        const text = cleanText(msg.text).trim()
        if (!text) break
        const im = { from: peer.id, nick: peer.nick, id: String(msg.id || randomId()).slice(0, 32), text, style: cleanStyle(msg.style), ts: now(), auto: !!msg.auto }
        if (peer.typing) { peer.typing = false; this.emit('typing', { from: peer.id, on: false }) }
        this.emit('im', im)
        if (this.away && !msg.auto) this.sendIM(peer.id, this.away, {}, { auto: true })
        break
      }
      case 'typing': {
        if (!peer.helloed) break
        peer.typing = !!msg.on
        this.emit('typing', { from: peer.id, on: peer.typing })
        break
      }
    }
  }

  _flushIMs (peer) {
    const q = this.pendingIMs.get(peer.id)
    if (!q) return
    this.pendingIMs.delete(peer.id)
    for (const { msg, timer } of q) {
      clearTimeout(timer)
      this._send(peer, msg)
      this.emit('im-sent', { to: peer.id, id: msg.id, text: msg.text, style: msg.style, ts: msg.ts, auto: msg.auto, delayed: true })
    }
  }

  // Build, sign and send a gossip message to everyone in the topic.
  _publish (t, kind, data) {
    if (!this.swarm) return null
    const m = Object.assign({ k: kind, id: randomId(), from: this.id, nick: this.nick, ts: now(), pow: this.powNonce }, data)
    const mstr = JSON.stringify(m)
    const sig = b4a.toString(hc.sign(b4a.from(t.topic + '\n' + mstr), this.keyPair.secretKey), 'hex')
    const env = { t: 'g', topic: t.topic, m: mstr, sig, h: 0 }
    this.seen.set(m.id, now())
    if (kind === 'here') t.lastHere = now()
    this._apply(t, m, env, { local: true })
    for (const p of this.peers.values()) if (p.rooms.has(t.topic)) this._send(p, env)
    return m.id
  }

  _verifyEnv (topic, env) {
    if (!env || typeof env.m !== 'string' || typeof env.sig !== 'string' || env.m.length > MAX_LINE) return null
    let m
    try { m = JSON.parse(env.m) } catch { return null }
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || m.id.length > 64 || typeof m.k !== 'string') return null
    if (typeof m.from !== 'string' || !HEX64.test(m.from) || typeof m.ts !== 'number') return null
    if (!/^[0-9a-f]{128}$/.test(env.sig)) return null
    if (!pow.checkStamp(m.from, m.pow, this.powBits)) return null
    if (!hc.verify(b4a.from(topic + '\n' + env.m), b4a.from(env.sig, 'hex'), b4a.from(m.from, 'hex'))) return null
    return m
  }

  _onGossip (peer, env, fromHistory) {
    const t = this.topics.get(env.topic)
    if (!t || !peer.rooms.has(t.topic)) return // only accept from proven members
    if (typeof env.m !== 'string') return
    let id
    try { id = JSON.parse(env.m).id } catch { return }
    if (typeof id !== 'string' || this.seen.has(id)) return
    const m = this._verifyEnv(t.topic, env)
    if (!m) return
    this.seen.set(m.id, now())
    if (m.from === this.id) return
    const age = now() - m.ts
    if (!fromHistory && (age > MAX_AGE || age < -MAX_FUTURE)) return
    if (!fromHistory && !this._withinLimits(m)) return // flooding: drop and do not relay
    const clean = { t: 'g', topic: t.topic, m: env.m, sig: env.sig }
    this._apply(t, m, clean, { history: fromHistory })
    if (fromHistory) return // history is never re-forwarded
    // presence heartbeats travel a few hops only, to keep background traffic low
    if (m.k === 'here' && (env.h | 0) >= 3) return
    const hops = (env.h | 0) + 1
    if (hops > MAX_HOPS) return
    const fwd = Object.assign({}, clean, { h: hops })
    for (const p of this.peers.values()) {
      if (p !== peer && p.id !== m.from && p.rooms.has(t.topic)) this._send(p, fwd)
    }
  }

  _apply (t, m, env, { local, history }) {
    const nick = nk.cleanNick(m.nick) || 'User-' + m.from.slice(0, 6)
    switch (m.k) {
      case 'chat': {
        if (typeof m.text !== 'string') return
        t.history.push({ m: env.m, sig: env.sig })
        if (t.history.length > HISTORY_KEEP) t.history.splice(0, t.history.length - HISTORY_KEEP)
        if (history && t.history.length > 1) t.history.sort((a, b) => JSON.parse(a.m).ts - JSON.parse(b.m).ts)
        if (!history) this._touchMember(t, m.from, nick)
        this.emit('chat', this._chatItem(t, m, !!history))
        break
      }
      case 'here':
        this._touchMember(t, m.from, nick, m.away)
        break
      case 'bye':
        if (!local) {
          t.members.delete(m.from)
          this._schedule('members:' + t.topic, () => this._emitMembers(t), 200)
        }
        break
      case 'subroom': {
        if (t.sub || t.lobby) return
        const name = cleanText(m.name, 40).replace(/\s+/g, ' ').trim()
        if (name.length < 2) return
        const key = rf.normalizeSubName(name)
        if (t.customSubs.has(key)) return
        const s = { name, description: cleanText(m.description, 140), by: nick, env: { m: env.m, sig: env.sig } }
        t.customSubs.set(key, s)
        this.emit('subroom', { topic: t.topic, roomId: t.roomId, name: s.name, description: s.description, by: s.by })
        break
      }
      case 'announce':
        if (!t.lobby) return
        if (local) { t.myAnnounce = { topic: t.topic, m: env.m, sig: env.sig }; break }
        this._noteClaim(m.from, nick, Number(m.nickTs) || m.ts, m.away ? cleanText(m.away, 300) : null, history ? m.ts : now(), { topic: t.topic, m: env.m, sig: env.sig })
        this._touchMember(t, m.from, nick, m.away)
        break
      case 'roomad': {
        if (!t.lobby) return
        let room
        try { room = rf.normalizeRoom(m.room) } catch { return }
        if (room.visibility !== 'public') return
        const roomId = rf.roomIdFor(room.key)
        const at = history ? Math.min(m.ts, now()) : now()
        if (now() - at > ROOMAD_TTL) return
        const entry = this.publicRooms.get(roomId) || { room, lastSeen: 0, users: 0, counts: new Map(), env: null }
        const prevCount = entry.counts.get(m.from)
        if (prevCount && prevCount.ts > m.ts) return // older than what we have from this person
        entry.counts.set(m.from, { users: Math.max(0, Math.min(100000, Number(m.users) || 0)), at, ts: m.ts })
        entry.room = room
        entry.lastSeen = Math.max(entry.lastSeen, at)
        if (m.users > 0 || !entry.env) entry.env = { m: env.m, sig: env.sig }
        this._recount(entry)
        this.publicRooms.set(roomId, entry)
        if (!local) this._touchMember(t, m.from, nick)
        this._schedule('rooms', () => this.emit('public-rooms'), 500)
        break
      }
    }
  }

  _chatItem (t, m, history) {
    return {
      topic: t.topic,
      roomId: t.roomId,
      id: m.id,
      from: m.from,
      nick: m.from === this.id ? this.nick : this.displayNick(m.from, nk.cleanNick(m.nick)),
      text: String(m.text || ''),
      style: cleanStyle(m.style),
      ts: m.ts,
      history: !!history,
      self: m.from === this.id
    }
  }

  _touchMember (t, id, nick, away) {
    if (id === this.id) return
    const known = t.members.get(id)
    t.members.set(id, { nick: nick || (known && known.nick), away: away === undefined ? (known && known.away) : (away || null), lastSeen: now() })
    if (!known) {
      this._schedule('members:' + t.topic, () => this._emitMembers(t), 200)
      this._scheduleHere(t)
    }
  }

  // Someone new showed up: say we are here soon, so they (and people only reachable
  // through relays) see us without waiting for the next heartbeat.
  _scheduleHere (t) {
    if (t.lobby || t.hereSoon) return
    const wait = Math.max(400 + Math.random() * 1600, (t.lastHere || 0) + 3000 - now())
    t.hereSoon = setTimeout(() => {
      t.hereSoon = null
      if (this.topics.get(t.topic) === t) this._publish(t, 'here', {})
    }, wait)
  }

  _memberIds (t) {
    const ids = new Set()
    for (const p of this.peers.values()) if (p.helloed && p.rooms.has(t.topic)) ids.add(p.id)
    for (const [id, m] of t.members) if (now() - m.lastSeen < PRESENCE_TTL) ids.add(id)
    ids.delete(this.id)
    return [...ids]
  }

  _members (t) {
    const list = this._memberIds(t).map(id => {
      const m = t.members.get(id)
      const p = this.peers.get(id)
      return { id, nick: this.displayNick(id, m && m.nick), away: (p && p.helloed ? p.away : m && m.away) || null, direct: !!(p && p.rooms.has(t.topic)) }
    })
    list.push({ id: this.id, nick: this.nick, away: this.away, self: true })
    return list.sort((a, b) => a.nick.localeCompare(b.nick, undefined, { sensitivity: 'base' }))
  }

  _emitMembers (t) {
    if (!this.topics.has(t.topic)) return
    const members = this._members(t)
    const ids = new Set(members.map(m => m.id))
    const quiet = now() < t.quietUntil
    for (const m of members) {
      if (!t.announced.has(m.id)) {
        t.announced.add(m.id)
        if (!quiet && !m.self && !t.lobby) this.emit('room-event', { topic: t.topic, kind: 'enter', id: m.id, nick: m.nick })
      }
    }
    for (const id of [...t.announced]) {
      if (!ids.has(id)) {
        t.announced.delete(id)
        if (!t.lobby) this.emit('room-event', { topic: t.topic, kind: 'leave', id, nick: this.displayNick(id, t.members.get(id) && t.members.get(id).nick) })
      }
    }
    if (t.lobby) {
      this._schedule('presence', () => this.emit('presence'), 200)
      this._schedule('status', () => this._emitStatus(), 200)
    } else {
      this.emit('members', { topic: t.topic, members })
      if (!t.sub && this.advertised.has(t.roomId) && members.length !== t.lastAdUsers) {
        const wait = Math.max(1000, 15 * 1000 - (now() - (t.lastAdAt || 0)))
        this._schedule('ad:' + t.roomId, () => { const r = this.advertised.get(t.roomId); if (r && this.topics.has(t.topic)) this._advertiseRoom(r) }, wait)
      }
    }
  }

  _emitStatus () { this.emit('status', this.status()) }

  _announce () {
    if (!this.lobby) return
    this._publish(this.lobby, 'announce', { nickTs: this.nickTs, away: this.away })
  }

  _advertiseRoom (room) {
    if (!this.lobby || room.visibility !== 'public') return
    const roomId = rf.roomIdFor(room.key)
    const t = [...this.topics.values()].find(x => x.roomId === roomId && !x.sub)
    const users = t ? this._memberIds(t).length + 1 : 0
    if (t) { t.lastAdUsers = users; t.lastAdAt = now() }
    this._publish(this.lobby, 'roomad', { room: rf.normalizeRoom(room), users })
  }

  // A room's head count is the largest count reported recently by anyone in it.
  _recount (entry) {
    let users = 0
    for (const [from, c] of entry.counts) {
      if (now() - c.at > ROOMAD_EVERY * 1.6) { entry.counts.delete(from); continue }
      users = Math.max(users, c.users)
    }
    entry.users = users
  }

  _advertiseRooms () {
    for (const room of this.advertised.values()) this._advertiseRoom(room)
  }

  _afterProfileChange () {
    for (const p of this.peers.values()) this._send(p, { t: 'profile', nick: this.nick, nickTs: this.nickTs, away: this.away })
    this._announce()
    for (const t of this.topics.values()) if (!t.lobby) this._emitMembers(t)
    this.emit('profile', this.profile())
    this._emitStatus()
  }

  // Record someone's nickname claim and give way if they had the name first.
  _noteClaim (id, nick, nickTs, away, seenAt, env) {
    if (id === this.id || !nick) return
    const prev = this.directory.get(id)
    const entry = {
      nick,
      nickTs: nickTs || now(),
      away: away || null,
      lastSeen: Math.max(seenAt || 0, prev ? prev.lastSeen : 0),
      env: env || (prev && prev.env) || null
    }
    if (prev && env && prev.env) {
      // keep the newest signed claim
      try { if (JSON.parse(prev.env.m).ts > JSON.parse(env.m).ts) { entry.env = prev.env; entry.nick = prev.nick; entry.nickTs = prev.nickTs } } catch {}
    }
    this.directory.set(id, entry)
    this._checkMyNick(false)
    this._schedule('presence', () => this.emit('presence'), 200)
    this._schedule('directory', () => this.emit('directory'), 2000)
  }

  _applyDirEnv (env) {
    if (!this.lobby || !env || typeof env !== 'object') return
    const topic = this.lobby.topic
    const m = this._verifyEnv(topic, env)
    if (!m || m.k !== 'announce' || m.from === this.id) return
    const prev = this.directory.get(m.from)
    if (prev && prev.env) {
      try { if (JSON.parse(prev.env.m).ts >= m.ts) return } catch {}
    }
    this._noteClaim(m.from, nk.cleanNick(m.nick), Number(m.nickTs) || m.ts, null, Math.min(m.ts, now()), { topic, m: env.m, sig: env.sig })
  }

  _loadDirectoryEntry (e) {
    if (!e || !HEX64.test(e.id) || e.id === this.id) return
    if (now() - (Number(e.lastSeen) || 0) > DIRECTORY_TTL) return
    const nick = nk.cleanNick(e.nick)
    if (!nick) return
    // stored entries never count as "online"
    this.directory.set(e.id, { nick, nickTs: Number(e.nickTs) || 0, away: null, lastSeen: Math.min(Number(e.lastSeen) || 0, now() - PRESENCE_TTL), env: e.env || null })
  }

  _checkMyNick (initial) {
    const others = []
    for (const [id, d] of this.directory) {
      if (now() - d.lastSeen > DIRECTORY_TTL) continue
      others.push({ id, nick: d.nick, nickTs: d.nickTs })
    }
    const mine = { id: this.id, nick: this.nick, nickTs: this.nickTs, desired: this.desiredNick }
    const renamed = nk.resolveConflict(mine, others)
    if (!renamed) return
    const old = this.nick
    this.nick = renamed
    this.nickTs = now()
    if (!initial || this.started) {
      this.emit('nick-changed', { old, nick: renamed, reason: `The screen name "${old}" is already in use, so you are now "${renamed}".` })
      if (this.swarm) this._afterProfileChange()
    }
  }

  _sweep () {
    const t0 = now()
    for (const [id, ts] of this.seen) if (t0 - ts > 2 * MAX_AGE) this.seen.delete(id)
    for (const [key, list] of this.rates) if (!list.length || t0 - list[list.length - 1] > 2 * 60 * 1000) this.rates.delete(key)
    for (const [roomId, e] of this.publicRooms) { if (t0 - e.lastSeen > ROOMAD_TTL) this.publicRooms.delete(roomId); else this._recount(e) }
    for (const t of this.topics.values()) {
      for (const [id, m] of t.members) if (t0 - m.lastSeen > PRESENCE_TTL * 2) t.members.delete(id)
      this._emitMembers(t)
    }
    this.emit('presence')
    this.emit('public-rooms')
  }

  // Sliding-window rate limiter. Returns false when the limit is used up.
  _take (kind, id, limit, windowMs) {
    const key = kind + ':' + id
    const t0 = now()
    const list = (this.rates.get(key) || []).filter(ts => t0 - ts < windowMs)
    if (list.length >= limit) { this.rates.set(key, list); return false }
    list.push(t0)
    this.rates.set(key, list)
    return true
  }

  _withinLimits (m) {
    if (m.k === 'chat') return this._take('chat-in', m.from, CHAT_LIMIT, CHAT_WINDOW)
    if (m.k === 'subroom') return this._take('subroom-in', m.from, SUBROOM_LIMIT, 60 * 1000)
    if (m.k === 'roomad') return this._take('roomad-in', m.from, 10, 60 * 1000)
    if (m.k === 'here' || m.k === 'announce') return this._take('presence-in', m.from, 12, 60 * 1000)
    return true
  }

  _checkOwnLimits (kind, text) {
    const same = this.lastSent.kind === kind && this.lastSent.text === text
    if (same && this.lastSent.count >= REPEAT_LIMIT - 1) throw new Error("Please don't send the same message over and over.")
    if (!this._take(kind + '-out', this.id, kind === 'chat' ? CHAT_LIMIT - 1 : IM_LIMIT - 1, CHAT_WINDOW)) throw new Error('Slow down! You are sending messages too quickly. Wait a few seconds and try again.')
    this.lastSent = { kind, text, count: same ? this.lastSent.count + 1 : 1 }
  }

  _schedule (key, fn, ms) {
    if (this._debounce.has(key)) return
    this._debounce.set(key, setTimeout(() => { this._debounce.delete(key); if (this.started) fn() }, ms))
  }
}

module.exports = { PeerChatNetwork, cleanStyle }
