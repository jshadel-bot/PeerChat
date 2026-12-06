'use strict'
const roomId = pc.params.roomId
const sub = pc.params.sub || ''
initChrome({ title: 'Chat Room' })

let topic = null
let room = null
let myId = null
let members = []
let selMember = null
let selSub = null
let ignored = new Set()
const shown = new Set() // message ids already in the transcript
const subrooms = new Map() // normalized name -> { name, description, custom }
const log = $('#log')
const input = $('#input')
const fmt = createFormatBar($('#fmt'), { onEnter: send })
fmt.attach(input)

const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')

function hostLine (html) {
  appendToTranscript(log, el('div', { class: 'msg', html: '<span class="host">RoomHost:</span> <span class="sys">' + html + '</span>' }))
}

function chatLine (m) {
  if (shown.has(m.id)) return
  shown.add(m.id)
  if (ignored.has(m.from)) return
  const row = el('div', {
    class: 'msg' + (m.history ? ' history' : ''),
    title: new Date(m.ts).toLocaleString(),
    dataset: { ts: m.ts, from: m.from },
    html: '<span class="who ' + (m.self ? 'me' : 'them') + '">' + escapeHtml(m.nick) + ':</span>&nbsp;' + messageHtml(m.text, m.style)
  })
  row.querySelector('.who').addEventListener('contextmenu', e => { e.preventDefault(); memberMenu(e, { id: m.from, nick: m.nick, self: m.self }) })
  if (m.history) {
    // history can arrive out of order: insert by time before the live divider
    const divider = $('.divider.live', log)
    const rows = $$('.msg.history', log)
    const after = rows.find(r => Number(r.dataset.ts) > m.ts)
    if (after) log.insertBefore(row, after)
    else if (divider) log.insertBefore(row, divider)
    else log.append(row)
    if (!divider) { /* first history message */ }
    log.scrollTop = log.scrollHeight
  } else {
    appendToTranscript(log, row)
  }
}

async function init () {
  let state
  try {
    state = await pc.call('joinRoom', roomId, sub)
  } catch (err) {
    await errorBox(err, 'Chat Room')
    pc.win('close')
    return
  }
  topic = state.topic
  room = state.room
  myId = state.myId
  ignored = new Set(await pc.call('ignored'))
  const title = room.name + (state.sub ? ' › ' + state.sub : '')
  setTitle(title + ' - PeerChat')
  $('#rname').textContent = room.name
  $('#crumb').textContent = state.sub ? '  ›  ' + state.sub : ''
  $('#vis').textContent = room.visibility === 'private' ? 'PRIVATE' : 'PUBLIC'
  const subDef = room.subrooms.find(s => norm(s.name) === norm(state.sub))
  $('#rdesc').textContent = state.sub ? (subDef && subDef.description) || 'A sub room of ' + room.name : room.description
  $('#subsLegend').textContent = state.sub ? 'Other Rooms' : 'Sub Rooms'

  for (const s of room.subrooms) subrooms.set(norm(s.name), s)
  for (const s of state.subrooms || []) if (!subrooms.has(norm(s.name))) subrooms.set(norm(s.name), Object.assign({ custom: true }, s))
  renderSubs()

  hostLine('*** You are in "' + escapeHtml(title) + '". ***')
  if (!state.sub && room.subrooms.length) hostLine('This room has ' + room.subrooms.length + ' sub rooms for deeper conversations. Pick one on the right and click <b>Go</b>.')
  if (state.history.length) {
    for (const m of state.history) chatLine(m)
  }
  log.append(el('div', { class: 'divider live hidden', text: '' }))
  setMembers(state.members)
  $('#status').textContent = 'Looking for other people in this room…'
  setTimeout(() => { if (members.length <= 1) $('#status').textContent = "You're the first one here. Others will appear as they join." }, 9000)
  Sound.play('dooropen')
  input.focus()
}

function setMembers (list) {
  members = list
  $('#count').textContent = list.length
  const box = $('#members')
  box.innerHTML = ''
  for (const m of list) {
    const row = el('div', { class: 'row' + (m.away ? ' awayrow' : '') + (selMember === m.id ? ' sel' : ''), title: (m.away ? 'Away: ' + m.away + '\n' : '') + 'ID: ' + m.id },
      el('span', { class: 'dot ' + (m.away ? 'away' : 'on') }),
      el('span', { class: 'nm' + (m.self ? ' me' : ''), text: m.nick + (ignored.has(m.id) ? ' (ignored)' : '') }))
    row.addEventListener('click', () => { selMember = m.id; setMembers(members) })
    row.addEventListener('dblclick', () => { if (!m.self) call('openIM', m.id) })
    row.addEventListener('contextmenu', e => { e.preventDefault(); selMember = m.id; setMembers(members); memberMenu(e, m) })
    box.append(row)
  }
  if (list.length > 1) $('#status').textContent = list.length + ' people in this room'
}

function memberMenu (e, m) {
  if (m.self) return contextMenu(e.clientX, e.clientY, [{ label: 'Get Info', action: () => showUserInfo(m.id) }])
  contextMenu(e.clientX, e.clientY, [
    { label: 'Send Instant Message', action: () => call('openIM', m.id) },
    { label: 'Get Info', action: () => showUserInfo(m.id) },
    { label: 'Add Buddy', action: () => addBuddyDialog(m.id, m.nick) },
    '-',
    { label: ignored.has(m.id) ? 'Stop Ignoring' : 'Ignore', action: () => toggleIgnore(m.id) }
  ])
}

function renderSubs () {
  const box = $('#subs')
  box.innerHTML = ''
  const entries = []
  if (sub) entries.push({ key: '', name: '« ' + (room ? room.name : 'Main Room') + ' (main room)', isMain: true })
  for (const [key, s] of subrooms) entries.push({ key, name: s.name, description: s.description, custom: s.custom })
  for (const s of entries) {
    const current = norm(sub) === s.key && !(s.isMain && !sub)
    const row = el('div', { class: 'row' + (selSub === s.key ? ' sel' : '') + (current ? ' current' : ''), title: s.description || '' },
      el('span', { class: 'nm', text: (current ? '▸ ' : '') + s.name }),
      s.custom ? el('span', { class: 'cnt', text: 'new' }) : null)
    row.addEventListener('click', () => { selSub = s.key; renderSubs() })
    row.addEventListener('dblclick', () => goSub(s.key))
    box.append(row)
  }
  if (!entries.length) box.append(el('div', { class: 'row hint', text: 'No sub rooms yet.' }))
}

function goSub (key) {
  if (key == null) return alertBox('Select a sub room first.', 'Go')
  const s = key === '' ? '' : (subrooms.get(key) || {}).name
  if (s === undefined) return
  if (norm(s) === norm(sub)) return
  call('openRoom', roomId, s)
}

async function send () {
  const text = input.value.trim()
  if (!text || !topic) return
  input.value = ''
  try { await pc.call('sendChat', topic, text, fmt.style()) } catch (err) { input.value = text; errorBox(err) }
  input.focus()
}

async function toggleIgnore (id) {
  const list = await call('setIgnored', id, !ignored.has(id))
  ignored = new Set(list)
  setMembers(members)
}

async function newSub () {
  const html = el('div', {},
    el('div', { text: 'Create a new sub room inside "' + room.name + '". Everyone in the main room will see it in their Sub Rooms list.' }),
    el('div', { style: 'margin:8px 0 3px', text: 'Sub room name:' }),
    el('input', { type: 'text', name: 'name', maxlength: 40, style: 'width:100%' }),
    el('div', { style: 'margin:8px 0 3px', text: 'Topic / description (optional):' }),
    el('input', { type: 'text', name: 'description', maxlength: 140, style: 'width:100%' }))
  const v = await modal({ title: 'New Sub Room', html, inputs: true, wide: 340, buttons: [{ label: 'Create & Go', value: true, default: true }, { label: 'Cancel', value: null }] })
  if (!v || !v.name.trim()) return
  try {
    const name = await pc.call('createSubroom', roomId, v.name, v.description)
    subrooms.set(norm(name), { name, description: v.description, custom: true })
    renderSubs()
    call('openRoom', roomId, name)
  } catch (err) { errorBox(err) }
}

$('#send').addEventListener('click', send)
$('#bIM').addEventListener('click', () => { const m = members.find(x => x.id === selMember); if (!m || m.self) return alertBox('Select someone in the People Here list first.', 'Send IM'); call('openIM', m.id) })
$('#bInfo').addEventListener('click', () => { if (!selMember) return alertBox('Select someone in the People Here list first.', 'Info'); showUserInfo(selMember) })
$('#bAdd').addEventListener('click', () => { const m = members.find(x => x.id === selMember); if (!m || m.self) return alertBox('Select someone in the People Here list first.', 'Add Buddy'); addBuddyDialog(m.id, m.nick) })
$('#bIgnore').addEventListener('click', () => { const m = members.find(x => x.id === selMember); if (!m || m.self) return alertBox('Select someone in the People Here list first.', 'Ignore'); toggleIgnore(m.id) })
$('#bGo').addEventListener('click', () => goSub(selSub))
$('#bNewSub').addEventListener('click', newSub)
$('#share').addEventListener('click', async () => {
  try {
    const file = await pc.call('exportRoomFile', roomId)
    if (file) alertBox('Room file saved:\n' + file + '\n\nSend this file to friends (email, USB stick, chat…). When they open it with PeerChat, they can join this room.' + (room.visibility === 'private' ? '\n\nThis is a private room: only people with the file can find it.' : ''), 'Share Room File')
  } catch (err) { errorBox(err) }
})

pc.on(ev => {
  if (ev.type === 'chat' && ev.topic === topic) chatLine(ev)
  else if (ev.type === 'members' && ev.topic === topic) setMembers(ev.members)
  else if (ev.type === 'room-event' && ev.topic === topic) {
    if (ignored.has(ev.id)) return
    if (ev.kind === 'enter') { hostLine(escapeHtml(ev.nick) + ' has entered the room.'); Sound.play('dooropen') }
    if (ev.kind === 'leave') { hostLine(escapeHtml(ev.nick) + ' has left the room.'); Sound.play('doorclose') }
  } else if (ev.type === 'subroom' && ev.roomId === roomId) {
    if (!subrooms.has(norm(ev.name))) {
      subrooms.set(norm(ev.name), { name: ev.name, description: ev.description, custom: true })
      renderSubs()
      if (!sub) hostLine(escapeHtml(ev.by || 'Someone') + ' created a new sub room: <b>' + escapeHtml(ev.name) + '</b>')
    }
  } else if (ev.type === 'ignored-changed') {
    ignored = new Set(ev.ignored)
    setMembers(members)
  }
})

init()
