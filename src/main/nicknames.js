'use strict'
// Nickname ("screen name") rules.
// Every user has a permanent unique ID (their public key). Nicknames are what
// people see. There is no server, so uniqueness is settled by the peers:
//   * every client keeps a directory of nickname claims it has seen
//   * a claim is { id, nick, nickTs } where nickTs is when the name was claimed
//   * the earliest claim wins (ties broken by the lower ID)
//   * whoever loses picks the next free sequential name: Bob -> Bob1 -> Bob2 ...

const MAX_LEN = 16

function cleanNick (nick) {
  return String(nick || '')
    .replace(/[^A-Za-z0-9 _.\-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LEN)
}

function validateNick (nick) {
  const n = cleanNick(nick)
  if (n.length < 2) return { ok: false, error: 'Screen names must be at least 2 characters (letters, numbers, spaces, _ - .).' }
  if (!/[A-Za-z]/.test(n)) return { ok: false, error: 'Screen names must contain at least one letter.' }
  return { ok: true, nick: n }
}

function nickKey (nick) {
  return String(nick || '').toLowerCase().replace(/\s+/g, '')
}

// true if claim a has priority over claim b
function beats (a, b) {
  if (a.nickTs !== b.nickTs) return a.nickTs < b.nickTs
  return a.id < b.id
}

// Pick the first free name from: desired, desired1, desired2, ...
// `taken` is a Set of nickKey()s held by other users.
function nextFreeNick (desired, taken) {
  const base = cleanNick(desired) || 'Guest'
  if (!taken.has(nickKey(base))) return base
  for (let n = 1; n < 100000; n++) {
    const suffix = String(n)
    const candidate = base.slice(0, MAX_LEN - suffix.length).trim() + suffix
    if (!taken.has(nickKey(candidate))) return candidate
  }
  return base + Date.now().toString(36).slice(-4)
}

// Given my claim and the claims of everyone else, decide whether I must rename.
// Returns null if my claim stands, or the new nickname I should switch to.
function resolveConflict (mine, others) {
  const key = nickKey(mine.nick)
  const loser = others.some(o => o.id !== mine.id && nickKey(o.nick) === key && beats(o, mine))
  if (!loser) return null
  const taken = new Set(others.filter(o => o.id !== mine.id).map(o => nickKey(o.nick)))
  return nextFreeNick(baseOf(mine.desired || mine.nick), taken)
}

// The name the user originally asked for, used as the base for numbering.
function baseOf (nick) {
  return cleanNick(nick)
}

module.exports = { MAX_LEN, cleanNick, validateNick, nickKey, beats, nextFreeNick, resolveConflict }
