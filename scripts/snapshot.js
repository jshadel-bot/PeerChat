'use strict'
// Development helper: runs the app against a private local test network with a
// few bot users, then saves screenshots of every window. Not shipped.
// Usage: set PEERCHAT_SNAPSHOT=<output dir> and PEERCHAT_TEST_HUMAN=1, then run:
//   electron . --profile=snapshot

const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { app } = require('electron')
const hc = require('hypercore-crypto')
const createTestnet = require('hyperdht/testnet')
const { PeerChatNetwork } = require('../src/main/network')
const pow = require('../src/main/pow')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function shot (win, dir, name) {
  if (!win || win.isDestroyed()) { console.log('SNAPSHOT missing window', name); return }
  win.focus()
  await sleep(500)
  const img = await win.webContents.capturePage()
  fs.writeFileSync(path.join(dir, name + '.png'), img.toPNG())
  console.log('SNAPSHOT saved', name)
}

async function makeBot (nick, bootstrap, extra = {}) {
  const seed = crypto.randomBytes(32).toString('hex')
  const id = hc.keyPair(Buffer.from(seed, 'hex')).publicKey.toString('hex')
  const powNonce = await pow.findStampAsync(id)
  return new PeerChatNetwork(Object.assign({ seed, powNonce, nick, desiredNick: nick, bootstrap }, extra))
}

exports.run = async ({ api, store, windows, roomWins, imWins, defaultRooms, dir }) => {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const testnet = await createTestnet(3)
    store.data.bootstrap = testnet.bootstrap
    const oldBob = await makeBot('Bob', testnet.bootstrap, { nickTs: Date.now() - 1e7 })
    const cat = await makeBot('CoolCat99', testnet.bootstrap)
    const skater = await makeBot('SkaterGirl', testnet.bootstrap)
    const dj = await makeBot('DJ Spinz', testnet.bootstrap)
    const bots = [oldBob, cat, skater, dj]
    for (const b of bots) await b.start()
    const [town, tech, music] = defaultRooms
    for (const b of bots) b.joinRoom(town)
    dj.joinRoom(music)
    skater.joinRoom(music)
    cat.joinRoom(tech)
    skater.setAway('At the mall, back by 5! :)')
    const tt = cat.joinRoom(town).topic
    cat.sendChat(tt, 'anyone here like old school computer games?', { color: '#008000' })
    await sleep(1500)
    await shot(windows.signon, dir, '1-signon')

    const profile = await api.signOn('Bob', '', {})
    console.log('SNAPSHOT signed on as', profile.nick)
    await sleep(4000)
    const roomId = api.myRooms()[0].roomId
    const topic = api.openRoom(roomId, '')
    await sleep(1500)
    dj.sendChat(tt, 'yo yo yo! DJ Spinz in the house 🎧', { b: 1, color: '#8000ff' })
    await sleep(300)
    api.sendChat(topic, 'Hi everyone! :) Just got PeerChat set up', { font: 'comic', color: '#c00000' })
    await sleep(300)
    cat.sendChat(tt, 'welcome Bob! check out the Late Night sub room later ;)', {})
    await sleep(300)
    oldBob.sendChat(tt, 'hey, another Bob! guess you got Bob1 lol', { i: 1 })
    cat.createSubroom(tt, 'Retro Computers', 'C64, Amiga, DOS games and more')
    await sleep(2500)
    await shot(roomWins.get(topic), dir, '3-chatroom')
    await shot(windows.buddy, dir, '2a-buddylist-rooms')
    await windows.buddy.webContents.executeJavaScript("showTab('buddies')")
    await shot(windows.buddy, dir, '2b-buddylist-empty')

    api.addBuddy(cat.id, 'Buddies')
    api.addBuddy(skater.id, 'Buddies')
    api.addBuddy(dj.id, 'Family')
    await sleep(2500)
    await shot(windows.buddy, dir, '2c-buddylist-buddies')
    await windows.buddy.webContents.executeJavaScript("showTab('rooms')")

    cat.sendIM(profile.id, 'hey Bob! want to check out the Tech Talk room with me?', { color: '#0000c0' })
    await sleep(2500)
    const imWin = imWins.get(cat.id)
    api.sendIM(cat.id, 'sure! give me 5 min B)', { b: 1 })
    await sleep(600)
    cat.sendTyping(profile.id, true)
    await sleep(1200)
    await shot(imWin, dir, '4-im')

    console.log('SNAPSHOT done')
    for (const b of bots) await b.stop().catch(() => {})
    await testnet.destroy().catch(() => {})
  } catch (err) {
    console.log('SNAPSHOT error', err && err.stack)
  }
  app.quit()
}
