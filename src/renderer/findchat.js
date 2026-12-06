'use strict'
initChrome({ title: 'Find a Chat' })

let tab = 'mine'
let mine = []
let pub = []
let selected = null
let selectedSub = null

async function load () {
  mine = await pc.call('myRooms')
  try { pub = await pc.call('publicRooms') } catch { pub = [] }
  render()
}

function rows () {
  return tab === 'mine' ? mine : pub
}

function render () {
  const thead = $('#table thead')
  const tbody = $('#table tbody')
  thead.innerHTML = ''
  tbody.innerHTML = ''
  const list = rows()
  if (tab === 'mine') thead.append(el('tr', {}, el('th', { text: 'Room' }), el('th', { text: 'Category' }), el('th', { text: 'Sub Rooms' }), el('th', { text: 'Type' })))
  else thead.append(el('tr', {}, el('th', { text: 'Room' }), el('th', { text: 'Category' }), el('th', { text: 'People' }), el('th', { text: '' })))
  for (const r of list) {
    const tr = el('tr', { class: selected === r.roomId ? 'sel' : '' })
    const nameCell = el('td', {}, el('span', { text: (r.isDefault ? '★ ' : '') + r.room.name }))
    if (tab === 'mine') {
      tr.append(nameCell, el('td', { text: r.room.category }), el('td', { text: String(r.room.subrooms.length) }),
        el('td', {}, el('span', { class: 'badge', text: r.isDefault ? 'BUILT-IN' : r.room.visibility === 'private' ? 'PRIVATE' : 'PUBLIC' }), r.mine ? ' mine' : ''))
    } else {
      tr.append(nameCell, el('td', { text: r.room.category }), el('td', { text: String(r.users) }), el('td', { text: r.saved ? 'saved' : '' }))
    }
    tr.addEventListener('click', () => { selected = r.roomId; selectedSub = null; render() })
    tr.addEventListener('dblclick', () => go())
    tbody.append(tr)
  }
  const empty = $('#empty')
  empty.classList.toggle('hidden', list.length > 0)
  if (!list.length) empty.textContent = tab === 'public' ? 'No public rooms have been announced yet. Rooms that other people create and make public show up here while their owners are online.' : 'No rooms.'
  $('#remove').style.display = tab === 'mine' ? '' : 'none'
  $('#save').style.display = tab === 'public' ? '' : 'none'
  $('#create').style.display = tab === 'mine' ? '' : 'none'
  $('#import').style.display = tab === 'mine' ? '' : 'none'
  renderDetails()
}

function current () {
  return rows().find(r => r.roomId === selected) || mine.find(r => r.roomId === selected) || null
}

function renderDetails () {
  const box = $('#details')
  const r = current()
  box.innerHTML = ''
  if (!r) { box.append(el('div', { class: 'empty', text: 'Select a room to see its details and sub rooms.' })); return }
  const vis = r.room.visibility === 'private' ? 'Private room: only people with the room file can find it.' : 'Public room: listed in the room directory.'
  box.append(
    el('h2', { text: r.room.name }),
    el('div', { class: 'meta', text: r.room.category + ' · ' + vis }),
    el('div', { style: 'margin-bottom:8px;line-height:1.4', text: r.room.description || '(no description)' }),
    el('div', { style: 'font-weight:bold;margin-bottom:3px', text: 'Sub rooms (double-click to go):' }))
  const list = el('div', { class: 'sublist' })
  if (!r.room.subrooms.length) list.append(el('div', { class: 'hint', text: 'None yet. You can create sub rooms from inside the room.' }))
  for (const s of r.room.subrooms) {
    const row = el('div', { class: selectedSub === s.name ? 'sel' : '' }, el('span', { text: '› ' + s.name }), el('span', { class: 'd', text: s.description || '' }))
    row.addEventListener('click', () => { selectedSub = s.name; renderDetails() })
    row.addEventListener('dblclick', () => { selectedSub = s.name; goSub() })
    list.append(row)
  }
  box.append(list)
}

function go () {
  if (!selected) return alertBox('Select a room first.', 'Go Chat')
  call('openRoom', selected, '')
}

function goSub () {
  if (!selected) return alertBox('Select a room first.', 'Go to Sub Room')
  if (!selectedSub) return alertBox('Select a sub room on the right first.', 'Go to Sub Room')
  call('openRoom', selected, selectedSub)
}

async function create () {
  const html = el('div', {},
    el('div', { text: 'Room name:' }),
    el('input', { type: 'text', name: 'name', maxlength: 48, style: 'width:100%;margin:2px 0 7px' }),
    el('div', { text: 'Description:' }),
    el('input', { type: 'text', name: 'description', maxlength: 280, style: 'width:100%;margin:2px 0 7px' }),
    el('div', { text: 'Category:' }),
    el('select', { name: 'category', style: 'width:100%;margin:2px 0 7px' }, ...['General', 'Computing', 'Entertainment', 'Sports', 'Lifestyle', 'Games', 'Friends', 'Family', 'School', 'Work', 'Local', 'Other'].map(c => el('option', { value: c, text: c }))),
    el('div', { text: 'Sub rooms (one per line or separated by commas):' }),
    el('textarea', { name: 'subrooms', rows: 4, style: 'width:100%;margin:2px 0 7px', placeholder: 'e.g.\nAnnouncements\nGeneral Discussion\nHelp' }),
    el('fieldset', {}, el('legend', { text: 'Who can join?' }),
      el('label', { style: 'display:flex;margin-bottom:4px' }, el('input', { type: 'radio', name: 'visibility', value: 'public', checked: true }), 'Public: listed in the room directory for everyone'),
      el('label', { style: 'display:flex' }, el('input', { type: 'radio', name: 'visibility', value: 'private' }), 'Private: only people you give the room file to')))
  const v = await modal({ title: 'Create a Chat Room', html, inputs: true, wide: 380, buttons: [{ label: 'Create', value: true, default: true }, { label: 'Cancel', value: null }] })
  if (!v) return
  if (!v.name || !v.name.trim()) return alertBox('Please give your room a name.', 'Create a Chat Room', '⚠️')
  try {
    const roomId = await pc.call('createRoom', v)
    selected = roomId
    tab = 'mine'
    $$('.tab').forEach(x => x.classList.toggle('on', x.dataset.tab === 'mine'))
    await load()
    const again = await modal({
      title: 'Room Created',
      icon: '🎉',
      message: '"' + v.name.trim() + '" was created.\n\n' + (v.visibility === 'private'
        ? 'It is private: save the room file and send it to the people you want to invite.'
        : 'It is public: it will be listed in the Public Room Directory while you are online. You can also share the room file directly.'),
      buttons: [{ label: 'Go Chat', value: 'go', default: true }, { label: 'Save Room File…', value: 'share' }, { label: 'Close', value: null }]
    })
    if (again === 'go') go()
    if (again === 'share') share()
  } catch (err) { errorBox(err) }
}

async function importFile (filePath) {
  try {
    const roomId = await pc.call('importRoomFile', filePath || null)
    if (!roomId) return
    selected = roomId
    tab = 'mine'
    $$('.tab').forEach(x => x.classList.toggle('on', x.dataset.tab === 'mine'))
    await load()
  } catch (err) { errorBox(err) }
}

async function share () {
  if (!selected) return alertBox('Select a room first.', 'Share Room File')
  try {
    const file = await pc.call('exportRoomFile', selected)
    if (file) alertBox('Room file saved:\n' + file + '\n\nSend it to friends. When they open it with PeerChat (or use Open Room File…) they can join the room.', 'Share Room File')
  } catch (err) { errorBox(err) }
}

async function remove () {
  const r = current()
  if (!r) return alertBox('Select a room first.', 'Remove')
  if (r.isDefault) return alertBox('The built-in rooms cannot be removed.', 'Remove', '⚠️')
  if (!(await confirmBox('Remove "' + r.room.name + '" from your rooms?' + (r.room.visibility === 'private' ? '\n\nThis is a private room: you will need the room file again to rejoin.' : ''), 'Remove Room'))) return
  await call('removeRoom', r.roomId)
  selected = null
  load()
}

$$('.tab').forEach(t => t.addEventListener('click', () => {
  tab = t.dataset.tab
  $$('.tab').forEach(x => x.classList.toggle('on', x === t))
  selected = null
  selectedSub = null
  load()
}))
$('#go').addEventListener('click', go)
$('#goSub').addEventListener('click', goSub)
$('#create').addEventListener('click', create)
$('#import').addEventListener('click', () => importFile())
$('#share').addEventListener('click', share)
$('#remove').addEventListener('click', remove)
$('#save').addEventListener('click', async () => {
  if (!selected) return alertBox('Select a room first.', 'Save')
  await call('saveDirectoryRoom', selected)
  load()
})

// drag & drop .pchat files onto the window
document.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drag') })
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag') })
document.addEventListener('drop', async e => {
  e.preventDefault()
  document.body.classList.remove('drag')
  for (const f of e.dataTransfer.files) {
    const p = pc.pathForFile(f)
    if (p) await importFile(p)
  }
})

pc.on(ev => {
  if (ev.type === 'rooms-changed' || ev.type === 'subroom') load()
  if (ev.type === 'public-rooms' && tab === 'public') load()
  if (ev.type === 'select-room') {
    if (ev.roomId === 'create') return create()
    selected = ev.roomId; tab = 'mine'
    $$('.tab').forEach(x => x.classList.toggle('on', x.dataset.tab === 'mine'))
    load()
  }
})

load().then(() => {
  if (pc.params.select === 'create') create()
  else if (pc.params.select) { selected = pc.params.select; render() }
  else if (mine[0]) { selected = mine[0].roomId; render() }
})
