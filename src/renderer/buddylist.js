'use strict'
initChrome({ title: 'Buddy List', maximize: false })

let me = null
let data = { groups: [], buddies: [] }
let selected = null // { kind: 'buddy'|'group'|'person', id }
const collapsed = new Set(JSON.parse(localStorage.getItem('pc-collapsed') || '[]'))
let lastOnline = null
const flashing = new Map() // id -> 'in' | 'out'
let tab = localStorage.getItem('pc-tab') || 'rooms'
let people = []
let rooms = []
let selRoom = null
const ROOM_ICONS = { General: '🏛️', Computing: '💻', Entertainment: '🎵', Sports: '⚽', Lifestyle: '🎨', Games: '🎲', Friends: '🤝', Family: '🏠', School: '🎓', Work: '💼', Local: '📍' }

buildMenubar($('#menubar'), [
  { label: 'My PeerChat', items: [
    { label: 'My ID (share with friends)…', action: showMyId },
    { label: 'Change Screen Name…', action: changeNick },
    '-',
    { label: 'Away Message…', action: awayDialog },
    { label: "I'm Back", action: () => call('setAway', null) },
    '-',
    { label: 'Sounds On / Off', action: toggleSounds },
    '-',
    { label: 'Sign Off', action: () => pc.call('signOff') },
    { label: 'Exit', action: () => pc.win('close') }
  ] },
  { label: 'People', items: [
    { label: 'Send Instant Message…', action: imSelected },
    { label: 'Get Buddy Info', action: infoSelected },
    '-',
    { label: 'Add Buddy…', action: () => addBuddyDialog() },
    { label: 'Add Group…', action: addGroup },
    { label: 'Remove Selected', action: removeSelected }
  ] },
  { label: 'Chat', items: [
    { label: 'Find a Chat…', action: () => pc.call('openFindChat') },
    { label: 'Create a Chat Room…', action: () => pc.call('openFindChat', 'create') },
    { label: 'Open Room File…', action: importRoom }
  ] },
  { label: 'Help', items: [
    { label: 'How PeerChat Works', action: howItWorks },
    { label: 'About PeerChat', action: about }
  ] }
])

// ---------------------------------------------------------------- data

async function refreshMe () {
  const s = await pc.call('state')
  me = s
  setTitle(s.profile.nick + "'s Buddy List")
  $('#who').textContent = s.profile.nick
  const sub = $('#sub')
  sub.innerHTML = ''
  if (s.away) sub.append(el('span', { class: 'away-badge', title: s.away, text: 'Away', onclick: awayDialog }), ' ', el('span', { text: 'click to come back', class: 'hint' }))
  else sub.textContent = 'Online · ID ' + shortId(s.id)
  if (s.status) setStatus(s.status)
}

function setStatus (st) {
  $('#statusText').textContent = '● ' + st.online.toLocaleString() + ' user' + (st.online === 1 ? '' : 's') + ' online · ' + st.connections + ' peer' + (st.connections === 1 ? '' : 's')
}

async function refreshBuddies () {
  data = await pc.call('buddies')
  const online = new Set(data.buddies.filter(b => b.online).map(b => b.id))
  if (lastOnline) {
    for (const id of online) if (!lastOnline.has(id)) { flashing.set(id, 'in'); Sound.play('buddyin'); setTimeout(() => { flashing.delete(id); render() }, 5000) }
    for (const id of lastOnline) if (!online.has(id)) { flashing.set(id, 'out'); Sound.play('buddyout'); setTimeout(() => { flashing.delete(id); render() }, 5000) }
  }
  lastOnline = online
  render()
}

async function refreshPeople () {
  if (tab !== 'people') return
  try { people = await pc.call('onlineUsers') } catch { people = [] }
  renderPeople()
}

// ---------------------------------------------------------------- render

function render () {
  const tree = $('#tree')
  const scroll = tree.scrollTop
  tree.innerHTML = ''
  if (!data.buddies.length) {
    tree.append(el('div', { class: 'empty', html: '<b>No buddies yet? No problem!</b><br><br>The easiest way to meet people is in the <b>chat rooms</b>. Hop in, say hi, then right-click anyone you like and choose <b>Add Buddy</b>.' },
      el('br'), el('button', { class: 'btn default', text: 'Go to the Chat Rooms »', onclick: () => showTab('rooms') }),
      el('div', { style: 'margin-top:12px', html: 'Already have friends on PeerChat? Click <b>Add</b> below and paste their ID, or share <a class="link" id="shareId">your ID</a> with them.' })))
    const s = $('#shareId'); if (s) s.addEventListener('click', showMyId)
  }
  const offline = []
  for (const g of data.groups) {
    const members = data.buddies.filter(b => b.group === g)
    const on = members.filter(b => b.online || flashing.get(b.id) === 'out')
    offline.push(...members.filter(b => !b.online && flashing.get(b.id) !== 'out'))
    tree.append(groupRow(g, on.length, members.length))
    if (!collapsed.has(g)) for (const b of sortBuddies(on)) tree.append(buddyRow(b))
  }
  if (data.buddies.length) {
    tree.append(groupRow('Offline', offline.length, offline.length, true))
    if (!collapsed.has('Offline')) for (const b of sortBuddies(offline)) tree.append(buddyRow(b, true))
  }
  tree.scrollTop = scroll
}

function sortBuddies (list) {
  return list.slice().sort((a, b) => a.nick.localeCompare(b.nick, undefined, { sensitivity: 'base' }))
}

function groupRow (name, on, total, isOffline) {
  const open = !collapsed.has(name)
  const row = el('div', { class: 'grp' + (selected && selected.kind === 'group' && selected.id === name ? ' sel' : '') },
    el('span', { class: 'arrow', text: open ? '−' : '+' }),
    el('span', { text: name + ' (' + (isOffline ? total : on + '/' + total) + ')' }))
  row.addEventListener('click', e => {
    if (e.target.classList.contains('arrow') || e.detail === 2) toggleGroup(name)
    selected = { kind: 'group', id: name }; render()
  })
  row.addEventListener('contextmenu', e => {
    e.preventDefault()
    if (isOffline) return
    selected = { kind: 'group', id: name }; render()
    contextMenu(e.clientX, e.clientY, [
      { label: open ? 'Collapse' : 'Expand', action: () => toggleGroup(name) },
      { label: 'Add Buddy to ' + name + '…', action: () => addBuddyDialog() },
      { label: 'Add Group…', action: addGroup },
      '-',
      { label: 'Remove Group', action: () => removeGroup(name) }
    ])
  })
  return row
}

function toggleGroup (name) {
  if (collapsed.has(name)) collapsed.delete(name); else collapsed.add(name)
  localStorage.setItem('pc-collapsed', JSON.stringify([...collapsed]))
  render()
}

function buddyRow (b, off) {
  const fl = flashing.get(b.id)
  const cls = ['bud']
  if (selected && selected.kind === 'buddy' && selected.id === b.id) cls.push('sel')
  if (off) cls.push('off')
  else if (b.away) cls.push('away')
  if (fl === 'in') cls.push('flash-in')
  const icon = fl === 'in' ? el('span', { class: 'door', title: 'Just signed on', text: '🚪' })
    : fl === 'out' ? el('span', { class: 'door', title: 'Just signed off', text: '🚪' })
      : el('span', { class: 'dot ' + (off ? 'off' : b.away ? 'away' : 'on') })
  const label = b.alias && b.alias.toLowerCase() !== b.nick.toLowerCase() ? b.alias + ' (' + b.nick + ')' : b.nick
  const row = el('div', { class: cls.join(' '), title: (b.away ? 'Away: ' + b.away + '\n' : '') + 'ID: ' + b.id }, icon, el('span', { class: 'name', text: label }))
  row.addEventListener('click', () => { selected = { kind: 'buddy', id: b.id }; render() })
  row.addEventListener('dblclick', () => call('openIM', b.id))
  row.addEventListener('contextmenu', e => {
    e.preventDefault()
    selected = { kind: 'buddy', id: b.id }; render()
    contextMenu(e.clientX, e.clientY, [
      { label: 'Send Instant Message', action: () => call('openIM', b.id) },
      { label: 'Get Info', action: () => showUserInfo(b.id) },
      { label: 'Copy ID', action: () => pc.call('copy', b.id) },
      '-',
      ...data.groups.filter(g => g !== b.group).map(g => ({ label: 'Move to ' + g, action: () => call('moveBuddy', b.id, g) })),
      '-',
      { label: 'Remove Buddy', action: () => removeBuddy(b) }
    ])
  })
  return row
}

function renderPeople () {
  const box = $('#people')
  const q = $('#filter').value.trim().toLowerCase()
  box.innerHTML = ''
  const list = people.filter(p => !q || p.nick.toLowerCase().includes(q)).sort((a, b) => a.nick.localeCompare(b.nick, undefined, { sensitivity: 'base' }))
  if (!list.length) {
    box.append(el('div', { class: 'empty', text: people.length ? 'Nobody matches that search.' : 'Looking for other PeerChat users… When other people are online they will appear here.' }))
    return
  }
  for (const p of list.slice(0, 500)) {
    const row = el('div', { class: 'bud' + (p.away ? ' away' : '') + (selected && selected.kind === 'person' && selected.id === p.id ? ' sel' : ''), title: 'ID: ' + p.id, style: 'padding-left:6px' },
      el('span', { class: 'dot ' + (p.away ? 'away' : 'on') }), el('span', { class: 'name', text: p.nick + (p.buddy ? '  ★' : '') }))
    row.addEventListener('click', () => { selected = { kind: 'person', id: p.id }; renderPeople() })
    row.addEventListener('dblclick', () => call('openIM', p.id))
    row.addEventListener('contextmenu', e => {
      e.preventDefault()
      selected = { kind: 'person', id: p.id }; renderPeople()
      contextMenu(e.clientX, e.clientY, [
        { label: 'Send Instant Message', action: () => call('openIM', p.id) },
        { label: 'Get Info', action: () => showUserInfo(p.id) },
        p.buddy ? null : { label: 'Add Buddy', action: () => addBuddyDialog(p.id, p.nick) }
      ].filter(Boolean))
    })
    box.append(row)
  }
}

// ---------------------------------------------------------------- actions

function selectedPersonId () {
  if (selected && (selected.kind === 'buddy' || selected.kind === 'person')) return selected.id
  return null
}

async function imSelected () {
  const id = selectedPersonId()
  if (id) return call('openIM', id)
  const v = await promptBox('Paste the unique ID of the person you want to send an Instant Message to:', '', 'Send Instant Message', { placeholder: '64-character ID' })
  if (v) call('openIM', v.trim().toLowerCase())
}

function infoSelected () {
  const id = selectedPersonId()
  if (id) showUserInfo(id)
  else alertBox('Select a buddy first.', 'Get Info')
}

async function removeBuddy (b) {
  if (await confirmBox('Remove ' + b.nick + ' from your Buddy List?', 'Remove Buddy')) call('removeBuddy', b.id)
}

async function removeGroup (name) {
  if (await confirmBox('Remove the group "' + name + '"? Buddies in it move to another group.', 'Remove Group')) call('removeGroup', name)
}

function removeSelected () {
  if (!selected) return alertBox('Select a buddy or group first.', 'Remove')
  if (selected.kind === 'buddy') { const b = data.buddies.find(x => x.id === selected.id); if (b) removeBuddy(b) }
  if (selected.kind === 'group') removeGroup(selected.id)
}

async function addGroup () {
  const v = await promptBox('Name of the new group:', '', 'Add Group', { maxlength: 24 })
  if (v) call('addGroup', v)
}

async function showMyId () {
  const s = await pc.call('state')
  const html = el('div', {},
    el('div', { text: 'This is your permanent unique ID. Give it to friends so they can add you to their Buddy List:' }),
    el('div', { class: 'mono sunken', style: 'padding:5px;margin-top:6px', text: s.id }),
    el('div', { class: 'hint', style: 'margin-top:6px', text: 'Your screen name: ' + s.profile.nick }))
  const v = await modal({ title: 'My ID', html, wide: 340, buttons: [{ label: 'Copy ID', value: 'copy', default: true }, { label: 'Close', value: null }] })
  if (v === 'copy') pc.call('copy', s.id)
}

async function changeNick () {
  await alertBox('To use a different screen name, choose My PeerChat → Sign Off, then sign on again with the new name. Your unique ID and Buddy List stay the same.', 'Change Screen Name')
}

async function awayDialog () {
  const s = await pc.call('state')
  const presets = s.awayPresets || []
  const sel = el('select', { style: 'width:100%' }, el('option', { value: '', text: '— choose a saved message —' }), ...presets.map(p => el('option', { value: p, text: p.length > 50 ? p.slice(0, 50) + '…' : p })))
  const ta = el('textarea', { name: 'msg', rows: 4, maxlength: 300, style: 'width:100%' })
  ta.value = s.away || presets[0] || ''
  sel.addEventListener('change', () => { if (sel.value) ta.value = sel.value })
  const html = el('div', {}, el('div', { style: 'margin-bottom:4px', text: 'Saved away messages:' }), sel,
    el('div', { style: 'margin:8px 0 4px', text: 'Away message (sent automatically when someone IMs you):' }), ta)
  const buttons = [{ label: "I'm Away", value: true, default: true }]
  if (s.away) buttons.push({ label: "I'm Back", value: 'back' })
  buttons.push({ label: 'Cancel', value: null })
  const v = await modal({ title: 'Away Message', html, inputs: true, buttons, wide: 340 })
  if (v === 'back') return call('setAway', null)
  if (v && v.msg && v.msg.trim()) call('setAway', v.msg.trim())
}

async function toggleSounds () {
  const s = await pc.call('state')
  const on = await pc.call('setSounds', !s.sounds)
  alertBox('Sounds are now ' + (on ? 'ON' : 'OFF') + '.', 'Sounds')
}

async function importRoom () {
  try {
    const roomId = await pc.call('importRoomFile')
    if (roomId) pc.call('openFindChat', roomId)
  } catch (err) { errorBox(err) }
}

function howItWorks () {
  alertBox(
    'PeerChat has no central server. Your computer connects directly to other PeerChat users\' computers using a distributed hash table (the same idea that powers BitTorrent).\n\n' +
    '• Chat rooms are found using room files (.pchat), a bit like torrent files. Five rooms come built in, and you can create and share your own.\n' +
    '• Public rooms appear in the room directory for everyone. Private rooms can only be found by people who have the room file.\n' +
    '• Every message in a room is signed by its author, and all connections are encrypted end to end.\n' +
    '• Your unique ID is a cryptographic key created on your computer. Your screen name is just a friendly label, and a number is added if somebody already has it.',
    'How PeerChat Works')
}

async function about () {
  const s = await pc.call('state')
  alertBox('PeerChat ' + s.version + '\nA serverless peer-to-peer chat room and instant messenger.\n\nYour data stays on your computer.', 'About PeerChat', '💬')
}

// ---------------------------------------------------------------- wiring

// ---------------------------------------------------------------- chat rooms tab

async function refreshRooms () {
  try { rooms = await pc.call('roomsOverview') } catch { return }
  renderRooms()
}

function renderRooms () {
  const box = $('#rooms')
  const scroll = box.scrollTop
  box.innerHTML = ''
  const builtIn = rooms.filter(r => r.isDefault)
  const mine = rooms.filter(r => !r.isDefault)
  const total = builtIn.reduce((n, r) => n + r.users, 0)
  box.append(el('div', { class: 'sect', text: total > 0 ? 'Popular rooms · ' + total + ' chatting now' : 'Popular rooms' }))
  for (const r of builtIn) box.append(roomCard(r))
  if (mine.length) {
    box.append(el('div', { class: 'sect', text: 'My rooms' }))
    for (const r of mine) box.append(roomCard(r))
  }
  box.scrollTop = scroll
}

function roomCard (r) {
  const others = r.joined ? r.users - 1 : r.users
  const live = r.joined
    ? el('div', { class: 'live busy', text: "✓ You're in · " + (others > 0 ? others + ' other' + (others === 1 ? '' : 's') : 'waiting for others') })
    : r.users > 0
      ? el('div', { class: 'live busy' }, el('span', { class: 'pulse' }), r.users + ' chatting now')
      : el('div', { class: 'live', text: (r.visibility === 'private' ? '🔒 private · ' : '') + r.subrooms + ' sub rooms · be the first!' })
  const card = el('div', { class: 'room-card' + (selRoom === r.roomId ? ' sel' : ''), title: r.description || r.name },
    el('span', { class: 'ico', text: ROOM_ICONS[r.category] || '💬' }),
    el('div', { class: 'info' }, el('div', { class: 'nm', text: r.name }), live),
    el('button', { class: 'btn' + (r.joined ? '' : ' go'), text: r.joined ? 'Open' : 'Join', onclick: e => { e.stopPropagation(); joinRoom(r) } }))
  card.addEventListener('click', () => { selRoom = r.roomId; renderRooms() })
  card.addEventListener('dblclick', () => joinRoom(r))
  card.addEventListener('contextmenu', e => {
    e.preventDefault()
    contextMenu(e.clientX, e.clientY, [
      { label: 'Join ' + r.name, action: () => joinRoom(r) },
      { label: 'Sub rooms & details…', action: () => pc.call('openFindChat', r.roomId) },
      { label: 'Share room file…', action: () => pc.call('exportRoomFile', r.roomId).catch(errorBox) }
    ])
  })
  return card
}

function joinRoom (r) {
  call('openRoom', r.roomId, '')
  setTimeout(refreshRooms, 1500)
}

function showTab (name) {
  tab = name
  localStorage.setItem('pc-tab', name)
  $$('.tab').forEach(x => x.classList.toggle('on', x.dataset.tab === name))
  $('#roomsPane').classList.toggle('hidden', name !== 'rooms')
  $('#tree').classList.toggle('hidden', name !== 'buddies')
  $('#peoplePane').classList.toggle('hidden', name !== 'people')
  if (name === 'rooms') refreshRooms()
  refreshPeople()
}

$$('.tab').forEach(t => t.addEventListener('click', () => showTab(t.dataset.tab)))
$('#moreRooms').addEventListener('click', () => pc.call('openFindChat'))
$('#filter').addEventListener('input', renderPeople)
$('#tIM').addEventListener('click', imSelected)
$('#tChat').addEventListener('click', () => showTab('rooms'))
$('#tInfo').addEventListener('click', infoSelected)
$('#tAway').addEventListener('click', awayDialog)
$('#tAdd').addEventListener('click', () => addBuddyDialog())

let presenceTimer = null
let roomsTimer = null
pc.on(ev => {
  switch (ev.type) {
    case 'presence':
    case 'buddies-changed':
      clearTimeout(presenceTimer)
      presenceTimer = setTimeout(() => { refreshBuddies(); refreshPeople() }, 150)
      break
    case 'status': setStatus(ev); break
    case 'public-rooms':
    case 'members':
    case 'rooms-changed':
      clearTimeout(roomsTimer)
      roomsTimer = setTimeout(refreshRooms, 400)
      break
    case 'profile':
    case 'away': refreshMe(); break
    case 'nick-changed':
      refreshMe()
      alertBox(ev.reason, 'Screen Name Changed')
      break
  }
})

refreshMe().then(() => { refreshBuddies(); showTab(tab); Sound.play('signon') })
setInterval(refreshPeople, 10000)
setInterval(() => { if (tab === 'rooms') refreshRooms() }, 15000)
