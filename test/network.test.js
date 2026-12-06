'use strict'
// End-to-end test of the P2P core using a private local DHT (no internet needed).
// Run with: npm test

const assert = require('assert')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const createTestnet = require('hyperdht/testnet')
const { PeerChatNetwork } = require('../src/main/network')
const rf = require('../src/main/roomfile')
const nk = require('../src/main/nicknames')
const pow = require('../src/main/pow')
const hc = require('hypercore-crypto')

const seed = () => crypto.randomBytes(32).toString('hex')
const TEST_BITS = 8 // low proof-of-work difficulty keeps the tests fast
const idOf = s => hc.keyPair(Buffer.from(s, 'hex')).publicKey.toString('hex')
const stampFor = (s, bits = TEST_BITS) => pow.findStamp(idOf(s), bits)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function waitFor (emitter, event, pred = () => true, ms = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { emitter.off(event, on); reject(new Error('timed out waiting for ' + event)) }, ms)
    function on (e) { if (pred(e)) { clearTimeout(timer); emitter.off(event, on); resolve(e) } }
    emitter.on(event, on)
  })
}

async function until (fn, what, ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (fn()) return; await sleep(100) }
  throw new Error('timed out waiting for ' + what)
}

function unitTests () {
  // nickname numbering
  assert.strictEqual(nk.nextFreeNick('Bob', new Set()), 'Bob')
  assert.strictEqual(nk.nextFreeNick('Bob', new Set(['bob'])), 'Bob1')
  assert.strictEqual(nk.nextFreeNick('Bob', new Set(['bob', 'bob1', 'bob2'])), 'Bob3')
  assert.strictEqual(nk.nextFreeNick('SixteenCharsLong', new Set(['sixteencharslong'])), 'SixteenCharsLon1')
  assert.strictEqual(nk.validateNick('x').ok, false)
  assert.strictEqual(nk.validateNick('  Cool Dude 99 ').nick, 'Cool Dude 99')
  // earliest claim wins
  assert.strictEqual(nk.resolveConflict({ id: 'b', nick: 'Bob', nickTs: 2 }, [{ id: 'a', nick: 'BOB', nickTs: 1 }]), 'Bob1')
  assert.strictEqual(nk.resolveConflict({ id: 'a', nick: 'Bob', nickTs: 1 }, [{ id: 'b', nick: 'Bob', nickTs: 2 }]), null)

  // room files
  const dir = path.join(__dirname, '..', 'src', 'main', 'default-rooms')
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.pchat'))
  assert.strictEqual(files.length, 5, 'five default rooms')
  for (const f of files) {
    const r = rf.parseRoomFile(fs.readFileSync(path.join(dir, f), 'utf8'))
    assert.ok(r.subrooms.length >= 4, f + ' has sub rooms')
  }
  const r = rf.createRoom({ name: 'My Room', visibility: 'private', subrooms: ['A', 'B', 'a'] }, 'me')
  assert.strictEqual(r.subrooms.length, 2, 'duplicate sub rooms removed')
  const again = rf.parseRoomFile(rf.serializeRoom(r))
  assert.deepStrictEqual(again, r)
  assert.notStrictEqual(rf.topicFor(r.key, '').toString('hex'), rf.topicFor(r.key, 'A').toString('hex'))
  assert.throws(() => rf.parseRoomFile('{"name":"x","key":"nothex"}'))
  // proof-of-work stamps
  const s1 = seed()
  const n1 = stampFor(s1, 12)
  assert.ok(pow.checkStamp(idOf(s1), n1, 12))
  assert.ok(!pow.checkStamp(idOf(seed()), n1, 12), 'a stamp only works for its own ID')
  assert.throws(() => new PeerChatNetwork({ seed: s1, powNonce: n1 + 1, powBits: 30 }), /proof-of-work/)

  // human check (picture puzzle)
  const { HumanCheck, render } = require('../src/main/captcha')
  const png = render('AC3XY')
  assert.strictEqual(png.slice(1, 4).toString(), 'PNG')
  const hcheck = new HumanCheck()
  const pass = () => { hcheck.newChallenge(); hcheck.current.issuedAt -= 5000; return hcheck.current.code }
  assert.throws(() => hcheck.verify('ANYTHING'), /type the characters/i, 'no challenge issued yet')
  let code = pass()
  assert.ok(hcheck.verify(code.toLowerCase().split('').join(' ')), 'case and spaces do not matter')
  assert.throws(() => hcheck.verify(code), /type the characters/i, 'a picture can only be used once')
  hcheck.newChallenge(); code = hcheck.current.code
  assert.throws(() => hcheck.verify(code), /didn't match/, 'answers typed impossibly fast are refused')
  for (let i = 0; i < 4; i++) { pass(); assert.throws(() => hcheck.verify('WRONG'), /didn't match/) }
  code = pass()
  assert.throws(() => hcheck.verify(code), /Too many wrong answers/, 'locked out after 5 failures')
  console.log('  unit tests passed')
}

async function main () {
  unitTests()
  const testnet = await createTestnet(3)
  const bootstrap = testnet.bootstrap
  const nodes = []
  const make = (nick, extra = {}) => {
    const sd = extra.seed || seed()
    const n = new PeerChatNetwork(Object.assign({ seed: sd, powNonce: stampFor(sd), powBits: TEST_BITS, nick, desiredNick: nick, bootstrap }, extra))
    nodes.push(n)
    return n
  }

  try {
    const townSquare = rf.parseRoomFile(fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'default-rooms', 'town-square.pchat'), 'utf8'))

    // --- sign on + duplicate nickname handling
    const alice = make('Bob', { nickTs: Date.now() - 100000 }) // claimed "Bob" long ago
    await alice.start()
    await alice.settle(3000)
    const bob = make('Bob')
    const renamed = waitFor(bob, 'nick-changed')
    await bob.start()
    const ev = await renamed
    assert.strictEqual(ev.nick, 'Bob1')
    assert.strictEqual(alice.nick, 'Bob', 'earliest claim keeps the name')
    console.log('  duplicate nickname -> ' + ev.nick)

    const carol = make('Carol')
    await carol.start()
    const bob2 = make('bob') // a third "bob"
    await bob2.start()
    await until(() => bob2.nick === 'bob2', 'third bob renamed to bob2 (was ' + bob2.nick + ')')
    console.log('  third duplicate nickname -> ' + bob2.nick)

    // --- unique IDs
    const ids = new Set(nodes.map(n => n.id))
    assert.strictEqual(ids.size, nodes.length)

    // --- room chat
    const ta = alice.joinRoom(townSquare).topic
    const tb = bob.joinRoom(townSquare).topic
    const tc = carol.joinRoom(townSquare).topic
    assert.strictEqual(ta, tb)
    assert.strictEqual(ta, tc)
    await until(() => alice.roomState(ta).members.length === 3 && carol.roomState(tc).members.length === 3, 'room members')
    const gotB = waitFor(bob, 'chat', c => c.text === 'hello room' && !c.history)
    const gotC = waitFor(carol, 'chat', c => c.text === 'hello room' && !c.history)
    alice.sendChat(ta, 'hello room', { b: 1, color: '#ff0000' })
    const [cb, cc] = await Promise.all([gotB, gotC])
    assert.strictEqual(cb.nick, 'Bob')
    assert.strictEqual(cb.from, alice.id)
    assert.deepStrictEqual(cc.style, { b: 1, color: '#ff0000' })
    console.log('  room message delivered to all members')

    // --- sub rooms: default sub room + user created sub room
    const sub = townSquare.subrooms[0].name
    const sa = alice.joinRoom(townSquare, sub).topic
    const sc = carol.joinRoom(townSquare, sub).topic
    assert.strictEqual(sa, sc)
    assert.notStrictEqual(sa, ta)
    const subMsg = waitFor(carol, 'chat', c => c.topic === sc && c.text === 'deep dive')
    let bobSawSub = false
    bob.on('chat', c => { if (c.text === 'deep dive') bobSawSub = true })
    await until(() => alice.roomState(sa).members.length === 2, 'sub room members')
    alice.sendChat(sa, 'deep dive')
    await subMsg
    await sleep(500)
    assert.strictEqual(bobSawSub, false, 'sub room messages stay in the sub room')
    const newSub = waitFor(bob, 'subroom', s => s.name === 'Retro Computers')
    carol.createSubroom(tc, 'Retro Computers', 'Old school PCs')
    await newSub
    console.log('  sub rooms isolated; user-created sub room announced')

    // --- history for late joiners
    const dave = make('Dave')
    await dave.start()
    await dave.settle(2000) // already connected to everyone before joining the room
    const histP = waitFor(dave, 'chat', c => c.text === 'hello room' && c.history)
    const td = dave.joinRoom(townSquare).topic
    await histP
    await until(() => dave.roomState(td).subrooms.some(s => s.name === 'Retro Computers'), 'late joiner learns custom sub rooms')
    await until(() => dave.roomState(td).members.length === 4, 'late joiner sees everyone already in the room')
    console.log('  late joiner received room history and member list')

    // --- relaying: X and Z refuse to connect to each other, messages flow through Y
    const xs = seed(); const zs = seed()
    const pubKeyOf = k => require('hypercore-crypto').keyPair(Buffer.from(k, 'hex')).publicKey
    const zKey = pubKeyOf(zs); const xKey = pubKeyOf(xs)
    const X = make('Xavier', { seed: xs, firewall: rk => rk.equals(zKey) })
    const Y = make('Yolanda')
    const Z = make('Zed', { seed: zs, firewall: rk => rk.equals(xKey) })
    for (const n of [X, Y, Z]) await n.start()
    const relayRoom = rf.createRoom({ name: 'Relay Test', visibility: 'private' }, X.id)
    const rx = X.joinRoom(relayRoom).topic
    Y.joinRoom(relayRoom)
    const rz = Z.joinRoom(relayRoom).topic
    await until(() => Z.roomState(rz).members.some(m => m.id === X.id), 'Z learns X is in the room via relayed presence')
    assert.ok(!Z.peers.has(X.id), 'X and Z are not directly connected')
    const relayed = waitFor(Z, 'chat', c => c.text === 'via Y')
    X.sendChat(rx, 'via Y')
    assert.strictEqual((await relayed).from, X.id)
    console.log('  messages relay through other room members')

    // --- private room: only file holders can join
    const priv = rf.createRoom({ name: 'Secret Club', visibility: 'private', subrooms: ['Plans'] }, alice.id)
    const pa = alice.joinRoom(priv).topic
    const pc = carol.joinRoom(rf.parseRoomFile(rf.serializeRoom(priv))).topic
    await until(() => alice.roomState(pa).members.length === 2, 'private room members')
    let leaked = false
    for (const n of [bob, dave]) n.on('chat', c => { if (c.text === 'secret') leaked = true })
    const pm = waitFor(carol, 'chat', c => c.topic === pc && c.text === 'secret')
    alice.sendChat(pa, 'secret')
    await pm
    await sleep(500)
    assert.strictEqual(leaked, false)
    console.log('  private room works and does not leak')

    // --- public room directory
    const pub = rf.createRoom({ name: 'Board Games', visibility: 'public', category: 'Games' }, carol.id)
    carol.advertiseRoom(pub)
    await until(() => dave.listPublicRooms().some(r => r.room.name === 'Board Games'), 'public room listed in directory')
    assert.ok(!dave.listPublicRooms().some(r => r.room.name === 'Secret Club'), 'private rooms are not listed')
    console.log('  public room directory works')

    // --- someone signing on later sees live head counts right away
    const gina = make('Gina')
    await gina.start()
    const townId = rf.roomIdFor(townSquare.key)
    await until(() => { const r = gina.listPublicRooms().find(x => x.roomId === townId); return r && r.users >= 3 }, 'newcomer sees how many people are in Town Square', 8000)
    const ginasView = () => (gina.listPublicRooms().find(x => x.roomId === townId) || { users: 0 }).users
    await until(() => ginasView() === 4, 'count settles at 4 (alice, bob, carol, dave); got ' + ginasView(), 25000)
    dave.leaveRoom(td)
    await until(() => ginasView() === 3, 'count drops to 3 after someone leaves; got ' + ginasView(), 25000)
    console.log('  newcomers immediately see how busy each room is')

    // --- instant messages + away auto-response
    const im = waitFor(carol, 'im', m => m.text === 'hey carol')
    alice.sendIM(carol.id, 'hey carol', { i: 1 })
    const got = await im
    assert.strictEqual(got.from, alice.id)
    assert.strictEqual(got.nick, 'Bob')
    carol.setAway('Out to lunch')
    const auto = waitFor(alice, 'im', m => m.auto && m.from === carol.id)
    alice.sendIM(carol.id, 'are you there?')
    assert.strictEqual((await auto).text, 'Out to lunch')
    console.log('  instant messages + away auto-response work')

    // --- IM to a peer we have never been connected to directly (DHT lookup by ID)
    const erin = make('Erin')
    await erin.start()
    await erin.settle(2000)
    const im2 = waitFor(erin, 'im', m => m.text === 'found you')
    dave.sendIM(erin.id, 'found you')
    await im2
    console.log('  IM by user ID lookup works')

    // --- buddy presence
    alice.setBuddies([dave.id])
    await until(() => alice.presenceOf(dave.id).online, 'buddy online')
    const daveId = dave.id
    await dave.stop()
    await until(() => !alice.presenceOf(daveId).online, 'buddy offline', 15000)
    console.log('  buddy online/offline presence works')

    // --- bots without a valid ID stamp are refused
    let ms
    let mNonce
    for (;;) { ms = seed(); mNonce = stampFor(ms, 2); if (!pow.checkStamp(idOf(ms), mNonce, TEST_BITS)) break }
    const mallory = make('Mallory', { seed: ms, powNonce: mNonce, powBits: 2 })
    await mallory.start()
    const mt = mallory.joinRoom(townSquare).topic
    let botMsg = false
    alice.on('chat', c => { if (c.text === 'buy cheap stuff') botMsg = true })
    await sleep(3000)
    mallory.sendChat(mt, 'buy cheap stuff')
    await sleep(1500)
    assert.strictEqual(botMsg, false, 'unstamped peer cannot post')
    assert.ok(!alice.roomState(ta).members.some(m => m.id === mallory.id), 'unstamped peer is not listed')
    assert.ok(!alice.peers.has(mallory.id) || !alice.peers.get(mallory.id).helloed, 'unstamped peer was hung up on')
    console.log('  peers without a proof-of-work ID stamp are refused')

    // --- flood protection
    const flood = []
    carol.on('chat', c => { if (c.text.startsWith('flood ')) flood.push(c.text) })
    for (let i = 0; i < 25; i++) alice._publish(alice.topics.get(ta), 'chat', { text: 'flood ' + i, style: {} })
    await sleep(2000)
    assert.ok(flood.length <= 8, 'receivers drop floods (got ' + flood.length + ')')
    assert.ok(flood.length >= 5, 'normal messages still arrive (got ' + flood.length + ')')
    await sleep(10500)
    assert.throws(() => { for (let i = 0; i < 20; i++) alice.sendChat(ta, 'fast ' + i) }, /too quickly/)
    await sleep(10500)
    alice.sendChat(ta, 'same'); alice.sendChat(ta, 'same')
    assert.throws(() => alice.sendChat(ta, 'same'), /same message/)
    console.log('  message flood and repeat limits work')

    console.log('\nALL TESTS PASSED')
  } finally {
    for (const n of nodes) await n.stop().catch(() => {})
    await testnet.destroy()
  }
}

main().catch(err => { console.error('TEST FAILED:', err); process.exit(1) })
