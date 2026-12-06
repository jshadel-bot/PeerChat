'use strict'
// End-to-end smoke test.
//  1. The packaged app (dist/win-unpacked/PeerChat.exe) must refuse to start in
//     remote-control mode (anti-bot hardening), and must start normally otherwise.
//  2. The development build is driven over the Chrome DevTools protocol against a
//     private local DHT with an echo bot: sign on -> Town Square opens
//     automatically -> chat round trip -> IM round trip.
// Usage: node scripts/smoke-packaged.js

const path = require('path')
const fs = require('fs')
const os = require('os')
const crypto = require('crypto')
const { spawn } = require('child_process')
const hc = require('hypercore-crypto')
const createTestnet = require('hyperdht/testnet')
const { PeerChatNetwork } = require('../src/main/network')
const rf = require('../src/main/roomfile')
const pow = require('../src/main/pow')

const root = path.join(__dirname, '..')
const packagedExe = path.join(root, 'dist', 'win-unpacked', 'PeerChat.exe')
const devElectron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const appData = process.env.APPDATA || os.homedir()
const PORT = 9333
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function runFor (exe, args, ms, env) {
  return new Promise(resolve => {
    const p = spawn(exe, args, { stdio: 'ignore', env: Object.assign({}, process.env, env || {}) })
    let exited = null
    p.on('exit', code => { exited = code })
    setTimeout(() => { const alive = exited === null; if (alive) p.kill(); resolve({ alive, code: exited }) }, ms)
  })
}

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

async function packagedChecks () {
  if (!fs.existsSync(packagedExe)) { console.log('  (no packaged build found, skipping packaged checks)'); return }
  const profile = path.join(appData, 'PeerChat-smokepkg')
  fs.rmSync(profile, { recursive: true, force: true })
  const bot = await runFor(packagedExe, ['--profile=smokepkg', `--remote-debugging-port=${PORT + 1}`], 6000)
  if (bot.alive) throw new Error('packaged app started in remote-control mode')
  console.log('  packaged app refuses to run in remote-control mode (exit code ' + bot.code + ')')
  const normal = await runFor(packagedExe, ['--profile=smokepkg'], 8000)
  if (!normal.alive) throw new Error('packaged app exited unexpectedly (code ' + normal.code + ')')
  console.log('  packaged app starts normally')
  await sleep(500)
  fs.rmSync(profile, { recursive: true, force: true })
}

async function devFlow () {
  const profileDir = path.join(appData, 'PeerChat-smoketest')
  const testnet = await createTestnet(3)
  fs.rmSync(profileDir, { recursive: true, force: true })
  fs.mkdirSync(profileDir, { recursive: true })
  fs.writeFileSync(path.join(profileDir, 'settings.json'), JSON.stringify({ bootstrap: testnet.bootstrap }))

  const town = rf.parseRoomFile(fs.readFileSync(path.join(root, 'src', 'main', 'default-rooms', 'town-square.pchat'), 'utf8'))
  const seed = crypto.randomBytes(32).toString('hex')
  const powNonce = await pow.findStampAsync(hc.keyPair(Buffer.from(seed, 'hex')).publicKey.toString('hex'))
  const bot = new PeerChatNetwork({ seed, powNonce, nick: 'EchoBot', bootstrap: testnet.bootstrap })
  await bot.start()
  const topic = bot.joinRoom(town).topic
  bot.on('chat', c => { if (c.topic === topic && !c.self && !c.history) bot.sendChat(topic, 'echo: ' + c.text) })
  bot.on('im', m => { if (!m.auto) bot.sendIM(m.from, 'IM echo: ' + m.text) })

  const app = spawn(devElectron, ['.', '--profile=smoketest', `--remote-debugging-port=${PORT}`], { cwd: root, stdio: 'ignore', env: Object.assign({}, process.env, { PEERCHAT_TEST_HUMAN: '1' }) })
  try {
    await waitEval('signon.html', "!!document.querySelector('#captcha').src", 'human check picture shown')
    await evalIn('signon.html', "document.querySelector('#nick').value = 'SmokeTest'; document.querySelector('#go').click(); true")
    console.log('  signed on (first sign-on creates the proof-of-work ID stamp)')
    await waitEval('room.html', "document.querySelector('#count').textContent === '2'", 'Town Square opened automatically with EchoBot in it', 45000)
    console.log('  Town Square opened automatically, EchoBot is listed')
    await waitEval('buddylist.html', "document.querySelector('#rooms').innerText.includes(\"You're in\")", 'Chat Rooms tab shows the joined room')
    console.log('  Chat Rooms tab is shown first and marks the joined room')
    await evalIn('room.html', "document.querySelector('#input').value = 'hello from the smoke test'; document.querySelector('#send').click(); true")
    await waitEval('room.html', "document.querySelector('#log').innerText.includes('echo: hello from the smoke test')", 'echo reply in the room')
    console.log('  room chat round trip works')
    await evalIn('room.html', `pc.call('openIM', '${bot.id}').then(() => true)`)
    await waitEval('im.html', "document.readyState === 'complete' && document.querySelector('#nick').textContent === 'EchoBot'", 'IM window ready')
    await evalIn('im.html', "document.querySelector('#input').value = 'ping'; document.querySelector('#send').click(); true")
    await waitEval('im.html', "document.querySelector('#log').innerText.includes('IM echo: ping')", 'IM echo')
    console.log('  instant message round trip works')
  } finally {
    app.kill()
    await bot.stop()
    await testnet.destroy()
    await sleep(800)
    fs.rmSync(profileDir, { recursive: true, force: true })
  }
}

async function main () {
  await packagedChecks()
  await devFlow()
  console.log('\nSMOKE TEST PASSED')
}

main().catch(err => { console.error('SMOKE TEST FAILED:', err.message); process.exit(1) })
