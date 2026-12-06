'use strict'
// Smoke test for the packaged app (dist/win-unpacked/PeerChat.exe).
// Starts a private local DHT with an echo bot, points a throwaway profile at it,
// launches the real executable and drives it over the Chrome DevTools protocol:
// sign on -> join Town Square -> chat -> receive the bot's reply -> IM round trip.
// Usage: node scripts/smoke-packaged.js

const path = require('path')
const fs = require('fs')
const os = require('os')
const crypto = require('crypto')
const { spawn } = require('child_process')
const createTestnet = require('hyperdht/testnet')
const { PeerChatNetwork } = require('../src/main/network')
const rf = require('../src/main/roomfile')

const root = path.join(__dirname, '..')
const exe = path.join(root, 'dist', 'win-unpacked', 'PeerChat.exe')
const profileDir = path.join(process.env.APPDATA || os.homedir(), 'PeerChat-smoketest')
const PORT = 9333
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function targets () {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`)
  return (await res.json()).filter(t => t.type === 'page')
}

async function evalIn (match, expr, timeout = 20000) {
  const end = Date.now() + timeout
  let t
  while (Date.now() < end) {
    try { t = (await targets()).find(x => x.url.includes(match)) } catch {}
    if (t) break
    await sleep(300)
  }
  if (!t) throw new Error('no window ' + match)
  const ws = new WebSocket(t.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  const result = await new Promise((resolve, reject) => {
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id === 1) resolve(d.result) }
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }))
    setTimeout(() => reject(new Error('eval timeout')), 15000)
  })
  ws.close()
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
  return result.result.value
}

async function waitEval (match, expr, what, timeout = 25000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { if (await evalIn(match, expr, 3000)) return } catch {}
    await sleep(500)
  }
  throw new Error('timed out: ' + what)
}

async function main () {
  if (!fs.existsSync(exe)) throw new Error('Build first: ' + exe)
  const testnet = await createTestnet(3)
  fs.rmSync(profileDir, { recursive: true, force: true })
  fs.mkdirSync(profileDir, { recursive: true })
  fs.writeFileSync(path.join(profileDir, 'settings.json'), JSON.stringify({ bootstrap: testnet.bootstrap }))

  const town = rf.parseRoomFile(fs.readFileSync(path.join(root, 'src', 'main', 'default-rooms', 'town-square.pchat'), 'utf8'))
  const bot = new PeerChatNetwork({ seed: crypto.randomBytes(32).toString('hex'), nick: 'EchoBot', bootstrap: testnet.bootstrap })
  await bot.start()
  const topic = bot.joinRoom(town).topic
  bot.on('chat', c => { if (c.topic === topic && !c.self && !c.history) bot.sendChat(topic, 'echo: ' + c.text) })
  bot.on('im', m => { if (!m.auto) bot.sendIM(m.from, 'IM echo: ' + m.text) })

  const app = spawn(exe, ['--profile=smoketest', `--remote-debugging-port=${PORT}`], { stdio: 'ignore' })
  let ok = false
  try {
    await evalIn('signon.html', "document.querySelector('#nick').value = 'SmokeTest'; document.querySelector('#go').click(); true")
    console.log('  signed on from the packaged app')
    await waitEval('buddylist.html', "document.querySelector('#statusText').textContent.includes('2 users')", 'app sees the bot online')
    console.log('  buddy list shows the network status')
    await evalIn('buddylist.html', "pc.call('myRooms').then(r => pc.call('openRoom', r[0].roomId, '')).then(() => true)")
    await waitEval('room.html', "document.querySelector('#count').textContent === '2'", 'room shows 2 people')
    console.log('  joined Town Square, EchoBot is listed')
    await evalIn('room.html', "document.querySelector('#input').value = 'hello from the installer build'; document.querySelector('#send').click(); true")
    await waitEval('room.html', "document.querySelector('#log').innerText.includes('echo: hello from the installer build')", 'echo reply in the room')
    console.log('  room chat round trip works')
    await evalIn('room.html', `pc.call('openIM', '${bot.id}').then(() => true)`)
    await waitEval('im.html', "document.readyState === 'complete' && !!document.querySelector('#input') && document.querySelector('#nick').textContent === 'EchoBot'", 'IM window ready')
    await evalIn('im.html', "document.querySelector('#input').value = 'ping'; document.querySelector('#send').click(); true")
    await waitEval('im.html', "document.querySelector('#log').innerText.includes('IM echo: ping')", 'IM echo')
    console.log('  instant message round trip works')
    ok = true
  } finally {
    app.kill()
    await bot.stop()
    await testnet.destroy()
    await sleep(500)
    fs.rmSync(profileDir, { recursive: true, force: true })
  }
  console.log(ok ? '\nPACKAGED APP SMOKE TEST PASSED' : '\nFAILED')
}

main().catch(err => { console.error('SMOKE TEST FAILED:', err.message); process.exit(1) })
