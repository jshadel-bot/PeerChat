'use strict'
const peerId = pc.params.peer
initChrome({ title: 'Instant Message' })

const log = $('#log')
const input = $('#input')
const fmt = createFormatBar($('#fmt'), { onEnter: send })
fmt.attach(input)
let me = null
let peer = { nick: 'User-' + peerId.slice(0, 6), online: false }
let isBuddy = false
let ignored = false
const shown = new Set()
const pendingRows = new Map()
let typingTimer = null
let typingSent = false

function line (entry) {
  const key = entry.dir + ':' + entry.id
  if (entry.id && shown.has(key)) return
  if (entry.id) shown.add(key)
  if (entry.dir === 'out' && pendingRows.has(entry.id)) {
    const r = pendingRows.get(entry.id)
    r.classList.remove('pending')
    pendingRows.delete(entry.id)
    return
  }
  const nick = entry.dir === 'out' ? (me ? me.nick : 'Me') : (entry.nick || peer.nick)
  const html = '<span class="ts">(' + timeStr(entry.ts) + ')</span><span class="who ' + (entry.dir === 'out' ? 'me' : 'them') + '">' + escapeHtml(nick) + (entry.auto ? ' <span class="auto">&lt;AUTO-RESPONSE&gt;</span>' : '') + ':</span>&nbsp;' + messageHtml(entry.text, entry.style)
  const row = el('div', { class: 'msg' + (entry.pending ? ' pending' : ''), html })
  appendToTranscript(log, row)
  return row
}

function setPeer (p) {
  peer = Object.assign(peer, p)
  setTitle(peer.nick + ' - Instant Message')
  $('#nick').textContent = peer.nick
  $('#dot').className = 'dot ' + (peer.online ? (peer.away ? 'away' : 'on') : 'off')
  $('#st').textContent = peer.online ? (peer.away ? '(Away)' : '(Online)') : '(Offline)'
  const note = $('#awayNote')
  note.classList.toggle('hidden', !(peer.online && peer.away))
  note.textContent = peer.away ? 'Away message: ' + peer.away : ''
  $('#bAdd').classList.toggle('hidden', isBuddy)
  $('#blockLabel').textContent = ignored ? 'Unignore' : 'Ignore'
}

async function init () {
  const st = await pc.call('imInit', peerId)
  me = st.me
  isBuddy = st.buddy
  ignored = (await pc.call('ignored')).includes(peerId)
  setPeer(st.peer)
  for (const e of st.log) line(e)
  if (!st.log.length) {
    log.append(el('div', { class: 'msg', html: '<span class="sys">Instant Messages go straight to ' + escapeHtml(peer.nick) + "'s computer over an encrypted connection.</span>" }))
  } else if (st.log[st.log.length - 1].dir === 'in') Sound.play('imin')
  input.focus()
}

async function send () {
  const text = input.value.trim()
  if (!text) return
  input.value = ''
  stopTyping()
  try {
    const res = await pc.call('sendIM', peerId, text, fmt.style())
    if (res && res.status === 'pending') {
      const row = line({ dir: 'out-pending', id: res.id, text, style: fmt.style(), ts: Date.now(), pending: true })
      row.querySelector('.who').classList.add('me')
      row.querySelector('.who').innerHTML = escapeHtml(me.nick) + ':'
      pendingRows.set(res.id, row)
      $('#status').textContent = 'Looking for ' + peer.nick + ' on the network…'
    }
    Sound.play('imout')
  } catch (err) {
    input.value = text
    errorBox(err)
  }
  input.focus()
}

function stopTyping () {
  clearTimeout(typingTimer)
  if (typingSent) { typingSent = false; pc.call('typing', peerId, false) }
}

input.addEventListener('input', () => {
  if (!typingSent && input.value.trim()) { typingSent = true; pc.call('typing', peerId, true) }
  clearTimeout(typingTimer)
  typingTimer = setTimeout(stopTyping, 4000)
  if (!input.value.trim()) stopTyping()
})

$('#send').addEventListener('click', send)
$('#bInfo').addEventListener('click', () => showUserInfo(peerId))
$('#bAdd').addEventListener('click', async () => { if (await addBuddyDialog(peerId, peer.nick)) { isBuddy = true; setPeer({}) } })
$('#bBlock').addEventListener('click', async () => {
  const list = await call('setIgnored', peerId, !ignored)
  ignored = list.includes(peerId)
  setPeer({})
})

pc.on(async ev => {
  if (ev.type === 'im' && ev.from === peerId) {
    line({ dir: 'in', id: ev.id, text: ev.text, style: ev.style, ts: ev.ts, auto: ev.auto, nick: ev.nick })
    $('#status').innerHTML = '&nbsp;'
    Sound.play('imin')
  } else if (ev.type === 'im-sent' && ev.to === peerId) {
    line({ dir: 'out', id: ev.id, text: ev.text, style: ev.style, ts: ev.ts, auto: ev.auto })
    if (ev.delayed) $('#status').innerHTML = '&nbsp;'
  } else if (ev.type === 'im-failed' && ev.to === peerId) {
    const row = pendingRows.get(ev.id)
    if (row) { row.classList.remove('pending'); row.classList.add('err'); pendingRows.delete(ev.id) }
    appendToTranscript(log, el('div', { class: 'msg err', text: '⚠ Message not delivered: ' + ev.reason }))
    $('#status').innerHTML = '&nbsp;'
    Sound.play('error')
  } else if (ev.type === 'typing' && ev.from === peerId) {
    $('#status').textContent = ev.on ? peer.nick + ' is typing…' : ' '
  } else if (ev.type === 'presence' || ev.type === 'buddies-changed') {
    try {
      const st = await pc.call('imInit', peerId)
      isBuddy = st.buddy
      setPeer(st.peer)
    } catch {}
  } else if (ev.type === 'profile') {
    me = ev.profile
  }
})

window.addEventListener('beforeunload', stopTyping)
init()
