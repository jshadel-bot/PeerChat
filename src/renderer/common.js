'use strict'
/* Shared helpers for every PeerChat window. */

const $ = (sel, root = document) => root.querySelector(sel)
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]

function el (tag, attrs = {}, ...children) {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue
    if (k === 'class') e.className = v
    else if (k === 'text') e.textContent = v
    else if (k === 'html') e.innerHTML = v
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v)
    else if (k === 'dataset') Object.assign(e.dataset, v)
    else e.setAttribute(k, v === true ? '' : v)
  }
  for (const c of children.flat()) if (c != null) e.append(c instanceof Node ? c : document.createTextNode(String(c)))
  return e
}

function escapeHtml (s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

function shortId (id) { return id ? id.slice(0, 8) + '…' + id.slice(-4) : '' }

function timeStr (ts) {
  const d = new Date(ts)
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

// ---------------------------------------------------------------- formatting

const SMILEYS = [
  [':-)', '🙂'], [':)', '🙂'], [';-)', '😉'], [';)', '😉'], [':-(', '🙁'], [':(', '🙁'],
  [':-D', '😃'], [':D', '😃'], [':-P', '😛'], [':P', '😛'], [':p', '😛'], [':-O', '😮'], [':O', '😮'],
  ['B-)', '😎'], ['B)', '😎'], [':-*', '😘'], [':*', '😘'], ['&lt;3', '❤️'], [':-[', '😳'], ['O:-)', '😇'], ['&gt;:o', '😠'], [':-X', '🤐']
]
const EMOJI_PICK = ['🙂', '😉', '😃', '😛', '🙁', '😮', '😎', '😘', '❤️', '😳', '😇', '😠', '🤐', '😂', '👍', '👋', '🎉', '🔥']

const smileyRe = new RegExp('(^|\\s)(' + SMILEYS.map(([s]) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?=\\s|$)', 'g')
const smileyMap = Object.fromEntries(SMILEYS)
const urlRe = /\b((?:https?:\/\/|www\.)[^\s<]+[^\s<.,;:!?)\]'"&])/gi

const FONTS = { serif: '"Times New Roman", Times, serif', sans: 'Arial, Helvetica, sans-serif', mono: '"Courier New", Courier, monospace', comic: '"Comic Sans MS", "Comic Sans", cursive' }
const SIZES = { 1: '10px', 2: '12px', 3: '15px', 4: '19px' }

function formatText (text) {
  const escaped = escapeHtml(text)
  let out = ''
  let last = 0
  escaped.replace(urlRe, (m, url, idx) => {
    out += escaped.slice(last, idx).replace(smileyRe, (_m, pre, s) => pre + '<span class="emo">' + smileyMap[s] + '</span>')
    const href = /^www\./i.test(url) ? 'http://' + url : url
    out += '<a class="ext" data-url="' + href + '">' + url + '</a>'
    last = idx + m.length
    return m
  })
  out += escaped.slice(last).replace(smileyRe, (_m, pre, s) => pre + '<span class="emo">' + smileyMap[s] + '</span>')
  return out
}

function styleAttr (style = {}) {
  const css = []
  if (style.b) css.push('font-weight:bold')
  if (style.i) css.push('font-style:italic')
  if (style.u) css.push('text-decoration:underline')
  if (style.color && /^#[0-9a-fA-F]{6}$/.test(style.color)) css.push('color:' + style.color)
  if (SIZES[style.size]) css.push('font-size:' + SIZES[style.size])
  if (FONTS[style.font]) css.push('font-family:' + FONTS[style.font])
  return css.join(';')
}

function messageHtml (text, style) {
  return '<span style="' + styleAttr(style) + '">' + formatText(text) + '</span>'
}

document.addEventListener('click', e => {
  const a = e.target.closest('a.ext')
  if (a) { e.preventDefault(); pc.call('openExternal', a.dataset.url) }
})

// ---------------------------------------------------------------- sounds
// All sounds are synthesized, no audio files needed.

const Sound = {
  enabled: true,
  ctx: null,
  tunes: {
    dooropen: [[392, 0, 0.1], [523, 0.09, 0.1], [659, 0.18, 0.18]],
    doorclose: [[659, 0, 0.1], [523, 0.09, 0.1], [392, 0.18, 0.18]],
    imin: [[988, 0, 0.07], [1319, 0.07, 0.14]],
    imout: [[784, 0, 0.06], [988, 0.05, 0.08]],
    buddyin: [[523, 0, 0.08], [784, 0.08, 0.08], [1047, 0.16, 0.2]],
    buddyout: [[1047, 0, 0.08], [784, 0.08, 0.08], [523, 0.16, 0.2]],
    signon: [[523, 0, 0.1], [659, 0.1, 0.1], [784, 0.2, 0.1], [1047, 0.3, 0.3]],
    error: [[220, 0, 0.12], [196, 0.12, 0.2]]
  },
  play (name) {
    if (!this.enabled || !this.tunes[name]) return
    try {
      this.ctx = this.ctx || new AudioContext()
      const t0 = this.ctx.currentTime + 0.01
      for (const [freq, start, dur] of this.tunes[name]) {
        const osc = this.ctx.createOscillator()
        const gain = this.ctx.createGain()
        osc.type = 'triangle'
        osc.frequency.value = freq
        gain.gain.setValueAtTime(0.0001, t0 + start)
        gain.gain.exponentialRampToValueAtTime(0.22, t0 + start + 0.012)
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur)
        osc.connect(gain).connect(this.ctx.destination)
        osc.start(t0 + start)
        osc.stop(t0 + start + dur + 0.02)
      }
    } catch {}
  }
}

// ---------------------------------------------------------------- window chrome

const ICONS = {
  min: '<svg viewBox="0 0 8 8"><rect x="1" y="6" width="6" height="2"/></svg>',
  max: '<svg viewBox="0 0 8 8"><path d="M0 0h8v8H0zM1 2v5h6V2z" fill-rule="evenodd"/></svg>',
  close: '<svg viewBox="0 0 8 8"><path d="M0 0h2l2 2.5L6 0h2L5 4l3 4H6L4 5.5 2 8H0l3-4z"/></svg>'
}

function initChrome ({ title, minimize = true, maximize = true } = {}) {
  const bar = el('div', { class: 'titlebar' },
    el('img', { src: 'assets/icon.png', alt: '' }),
    el('span', { class: 'title', text: title || document.title }),
    el('span', { class: 'tb-btns' },
      minimize ? el('button', { title: 'Minimize', html: ICONS.min, onclick: () => pc.win('minimize') }) : null,
      maximize ? el('button', { title: 'Maximize', html: ICONS.max, onclick: () => pc.win('maximize') }) : null,
      el('button', { class: 'close', title: 'Close', html: ICONS.close, onclick: () => pc.win('close') })
    )
  )
  if (maximize) bar.addEventListener('dblclick', e => { if (!e.target.closest('button')) pc.win('maximize') })
  document.body.prepend(bar)
  pc.on(ev => {
    if (ev.type === 'window-focus') {
      document.body.classList.toggle('inactive', !ev.focused)
      if (ev.focused) pc.win('stop-flash')
    }
    if (ev.type === 'settings') refreshSoundSetting()
  })
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('.modal-back')) { /* no-op */ } })
  refreshSoundSetting()
  return bar
}

function setTitle (text) {
  document.title = text
  const t = $('.titlebar .title')
  if (t) t.textContent = text
}

async function refreshSoundSetting () {
  try { Sound.enabled = (await pc.call('state')).sounds } catch {}
}

function buildMenubar (container, menus) {
  container.classList.add('menubar')
  let openMenu = null
  const close = () => { if (openMenu) openMenu.classList.remove('open'); openMenu = null }
  for (const m of menus) {
    const items = el('div', { class: 'items' })
    const node = el('div', { class: 'menu' }, el('span', { text: m.label }), items)
    for (const it of m.items) {
      if (it === '-') { items.append(el('hr')); continue }
      items.append(el('div', { text: it.label, onclick: e => { e.stopPropagation(); close(); it.action() } }))
    }
    node.firstChild.addEventListener('mousedown', e => {
      e.stopPropagation()
      if (openMenu === node) { close(); return }
      close(); node.classList.add('open'); openMenu = node
    })
    node.firstChild.addEventListener('mouseenter', () => { if (openMenu && openMenu !== node) { close(); node.classList.add('open'); openMenu = node } })
    container.append(node)
  }
  document.addEventListener('mousedown', close)
  window.addEventListener('blur', close)
}

// ---------------------------------------------------------------- dialogs

function modal ({ title = 'PeerChat', message, html, icon, buttons = [{ label: 'OK', value: true, default: true }], input, inputs, wide }) {
  return new Promise(resolve => {
    const content = el('div', { class: 'content' })
    if (message) content.append(el('div', { text: message, style: 'white-space:pre-wrap' }))
    if (html) content.append(typeof html === 'string' ? el('div', { html }) : html)
    let field = null
    if (input) {
      field = input.multiline ? el('textarea', { rows: input.rows || 3, placeholder: input.placeholder || '', maxlength: input.maxlength || 300 }) : el('input', { type: 'text', placeholder: input.placeholder || '', maxlength: input.maxlength || 200 })
      field.value = input.value || ''
      content.append(field)
    }
    const back = el('div', { class: 'modal-back' })
    const box = el('div', { class: 'modal', style: wide ? 'width:' + wide + 'px' : '' })
    const done = v => {
      back.remove()
      document.removeEventListener('keydown', onKey, true)
      resolve(v)
    }
    const bar = el('div', { class: 'titlebar' }, el('img', { src: 'assets/icon.png', alt: '' }), el('span', { class: 'title', text: title }),
      el('span', { class: 'tb-btns' }, el('button', { class: 'close', html: ICONS.close, onclick: () => done(null) })))
    const btnRow = el('div', { class: 'buttons' })
    let defBtn = null
    for (const b of buttons) {
      const btn = el('button', { class: 'btn' + (b.default ? ' default' : ''), text: b.label, onclick: () => done(field && b.value === true ? field.value : (inputs && b.value === true ? collect() : b.value)) })
      if (b.default) defBtn = btn
      btnRow.append(btn)
    }
    function collect () {
      const out = {}
      for (const f of $$('[name]', content)) out[f.name] = f.type === 'checkbox' ? f.checked : (f.type === 'radio' ? (f.checked ? f.value : out[f.name]) : f.value)
      return out
    }
    function onKey (e) {
      if (e.key === 'Escape') { e.preventDefault(); done(null) }
      if (e.key === 'Enter' && !(e.target && e.target.tagName === 'TEXTAREA') && defBtn) { e.preventDefault(); defBtn.click() }
    }
    document.addEventListener('keydown', onKey, true)
    box.append(bar, el('div', { class: 'body' }, icon ? el('div', { class: 'icon', text: icon }) : null, content), btnRow)
    back.append(box)
    document.body.append(back)
    setTimeout(() => { const f = field || $('input,textarea,select', content); if (f) { f.focus(); if (f.select) f.select() } else if (defBtn) defBtn.focus() }, 30)
  })
}

const alertBox = (message, title, icon = 'ℹ️') => modal({ title, message, icon })
const errorBox = (err, title = 'PeerChat') => { Sound.play('error'); return modal({ title, message: cleanErr(err), icon: '⚠️' }) }
const confirmBox = (message, title) => modal({ title, message, icon: '❓', buttons: [{ label: 'Yes', value: true, default: true }, { label: 'No', value: false }] })
const promptBox = (message, value, title, opts = {}) => modal({ title, message, input: Object.assign({ value }, opts), buttons: [{ label: 'OK', value: true, default: true }, { label: 'Cancel', value: null }] })

function cleanErr (err) {
  const m = (err && err.message) || String(err)
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

async function call (method, ...args) {
  try { return await pc.call(method, ...args) } catch (err) { await errorBox(err); throw err }
}

// ---------------------------------------------------------------- format bar

function createFormatBar (container, { onEnter } = {}) {
  const state = JSON.parse(localStorage.getItem('pc-style') || '{}')
  const save = () => localStorage.setItem('pc-style', JSON.stringify(state))
  const toggle = (k, label, title, css) => {
    const b = el('button', { title, html: '<span style="' + css + '">' + label + '</span>', class: state[k] ? 'on' : '' })
    b.addEventListener('click', () => { state[k] = state[k] ? 0 : 1; b.classList.toggle('on', !!state[k]); save(); apply() })
    return b
  }
  const color = el('input', { type: 'color', title: 'Text color', value: state.color || '#000000' })
  color.addEventListener('input', () => { state.color = color.value === '#000000' ? undefined : color.value; save(); apply() })
  const font = el('select', { title: 'Font' },
    ...[['sans', 'Arial'], ['serif', 'Times'], ['mono', 'Courier'], ['comic', 'Comic Sans']].map(([v, l]) => el('option', { value: v, text: l })))
  font.value = state.font || 'sans'
  font.addEventListener('change', () => { state.font = font.value === 'sans' ? undefined : font.value; save(); apply() })
  const size = el('select', { title: 'Text size' }, ...[[1, 'Small'], [2, 'Normal'], [3, 'Large'], [4, 'Huge']].map(([v, l]) => el('option', { value: v, text: l })))
  size.value = state.size || 2
  size.addEventListener('change', () => { state.size = Number(size.value) === 2 ? undefined : Number(size.value); save(); apply() })
  const emojiBtn = el('button', { title: 'Smileys', html: '<span class="emo" style="font:14px Segoe UI Emoji">🙂</span>' })
  container.classList.add('fmtbar')
  container.append(
    toggle('b', 'B', 'Bold', 'font-weight:bold;font-family:Times New Roman;font-size:13px'),
    toggle('i', 'I', 'Italic', 'font-style:italic;font-family:Times New Roman;font-size:13px;font-weight:bold'),
    toggle('u', 'U', 'Underline', 'text-decoration:underline;font-family:Times New Roman;font-size:13px;font-weight:bold'),
    el('span', { class: 'sep' }), color, font, size, el('span', { class: 'sep' }), emojiBtn)

  let target = null
  let pop = null
  emojiBtn.addEventListener('click', e => {
    e.stopPropagation()
    if (pop) { pop.remove(); pop = null; return }
    pop = el('div', { class: 'emoji-pop' }, ...EMOJI_PICK.map(em => el('button', { text: em, onclick: () => { insertAtCursor(target, em + ' '); pop.remove(); pop = null } })))
    const r = emojiBtn.getBoundingClientRect()
    pop.style.left = Math.min(r.left, window.innerWidth - 170) + 'px'
    pop.style.bottom = (window.innerHeight - r.top + 2) + 'px'
    document.body.append(pop)
  })
  document.addEventListener('mousedown', e => { if (pop && !pop.contains(e.target) && e.target !== emojiBtn) { pop.remove(); pop = null } })

  function apply () {
    if (!target) return
    target.style.cssText = styleAttr(current())
  }
  function current () {
    const s = {}
    for (const k of ['b', 'i', 'u', 'color', 'size', 'font']) if (state[k]) s[k] = state[k]
    return s
  }
  return {
    attach (input) {
      target = input
      apply()
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (onEnter) onEnter() }
        if (e.ctrlKey && ['b', 'i', 'u'].includes(e.key.toLowerCase())) {
          e.preventDefault()
          const k = e.key.toLowerCase(); state[k] = state[k] ? 0 : 1; save(); apply()
          $$('button', container)[['b', 'i', 'u'].indexOf(k)].classList.toggle('on', !!state[k])
        }
      })
    },
    style: current
  }
}

function insertAtCursor (input, text) {
  if (!input) return
  const s = input.selectionStart ?? input.value.length
  const e = input.selectionEnd ?? input.value.length
  input.value = input.value.slice(0, s) + text + input.value.slice(e)
  input.selectionStart = input.selectionEnd = s + text.length
  input.focus()
}

// keep a transcript pinned to the bottom unless the user scrolled up
function appendToTranscript (box, node) {
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40
  box.append(node)
  if (atBottom) box.scrollTop = box.scrollHeight
}

// context menu (right click)
function contextMenu (x, y, items) {
  $$('.ctx-menu').forEach(m => m.remove())
  const menu = el('div', { class: 'menubar ctx-menu', style: 'position:fixed;left:0;top:0;z-index:80' })
  const list = el('div', { class: 'items', style: 'display:block;position:static' })
  for (const it of items) {
    if (it === '-') { list.append(el('hr')); continue }
    list.append(el('div', { text: it.label, onclick: () => { menu.remove(); it.action() } }))
  }
  menu.append(list)
  document.body.append(menu)
  const w = menu.offsetWidth; const h = menu.offsetHeight
  menu.style.left = Math.min(x, window.innerWidth - w - 2) + 'px'
  menu.style.top = Math.min(y, window.innerHeight - h - 2) + 'px'
  setTimeout(() => document.addEventListener('mousedown', function off (e) { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('mousedown', off) } }), 0)
}

// "Get Info" style dialog about a user
async function showUserInfo (id) {
  let info
  try { info = await pc.call('userInfo', id) } catch (err) { return errorBox(err) }
  const status = info.self ? 'This is you' : info.online ? (info.away ? 'Away' : 'Online') : 'Offline'
  const html = el('div', {},
    el('div', { html: '<b style="font-size:14px">' + escapeHtml(info.nick) + '</b>' }),
    el('div', { style: 'margin:4px 0', html: 'Status: <b>' + status + '</b>' + (info.direct ? ' (direct connection)' : '') }),
    info.away ? el('div', { class: 'sunken', style: 'padding:4px;margin:4px 0;white-space:pre-wrap', text: 'Away message: ' + info.away }) : null,
    el('div', { text: 'Unique ID:' }),
    el('div', { class: 'mono sunken', style: 'padding:4px', text: info.id })
  )
  const buttons = [{ label: 'Copy ID', value: 'copy' }]
  if (!info.self) buttons.push({ label: 'Send IM', value: 'im' })
  if (!info.self && !info.buddy) buttons.push({ label: 'Add Buddy', value: 'add' })
  buttons.push({ label: 'Close', value: null, default: true })
  const v = await modal({ title: 'Buddy Info: ' + info.nick, html, buttons, wide: 330 })
  if (v === 'copy') pc.call('copy', info.id)
  if (v === 'im') call('openIM', id)
  if (v === 'add') addBuddyDialog(id, info.nick)
}

async function addBuddyDialog (id = '', nick = '') {
  let groups = ['Buddies']
  try { groups = (await pc.call('buddies')).groups } catch {}
  const html = el('div', {},
    el('div', { style: 'margin-bottom:4px', text: "Enter your buddy's unique ID (they can copy it from My PeerChat → My ID):" }),
    el('input', { type: 'text', name: 'id', value: id, placeholder: '64-character buddy ID', class: 'mono', style: 'width:100%' }),
    el('div', { style: 'margin:8px 0 4px', text: 'Nickname for this buddy (optional):' }),
    el('input', { type: 'text', name: 'alias', value: nick && !/^User-/.test(nick) ? nick : '', maxlength: 16, style: 'width:100%' }),
    el('div', { style: 'margin:8px 0 4px', text: 'Group:' }),
    el('select', { name: 'group', style: 'width:100%' }, ...groups.map(g => el('option', { value: g, text: g })))
  )
  const v = await modal({ title: 'Add Buddy', html, inputs: true, wide: 360, buttons: [{ label: 'Add', value: true, default: true }, { label: 'Cancel', value: null }] })
  if (!v) return false
  try { await pc.call('addBuddy', v.id, v.group, v.alias); Sound.play('buddyin'); return true } catch (err) { await errorBox(err); return false }
}
