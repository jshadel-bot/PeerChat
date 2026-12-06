'use strict'
// Room files (.pchat) work like torrent files: they carry everything needed to
// find and join a chat room on the peer-to-peer network. The secret "key" is
// hashed into discovery topics, so only people holding the file can find the room.

const crypto = require('crypto')

const FORMAT = 'peerchat-room'
const VERSION = 1
const LOBBY_KEY = crypto.createHash('sha256').update('peerchat:lobby:v1').digest('hex')

function sha256 (...parts) {
  const h = crypto.createHash('sha256')
  for (const p of parts) h.update(p)
  return h.digest()
}

function normalizeSubName (name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ')
}

// The 32-byte discovery topic for a room (sub = '' for the main room).
function topicFor (key, sub) {
  return sha256('peerchat:topic:v1:', key, ':', normalizeSubName(sub))
}

function roomIdFor (key) {
  return sha256('peerchat:roomid:v1:', key).toString('hex').slice(0, 16)
}

function cleanText (s, max) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
}

// Validate and normalize a room definition (from a file, the network or the UI).
function normalizeRoom (raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Not a room file')
  if (raw.format && raw.format !== FORMAT) throw new Error('Not a PeerChat room file')
  const key = String(raw.key || '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('Room file has an invalid key')
  const name = cleanText(raw.name, 48)
  if (!name) throw new Error('Room file has no name')
  const seen = new Set()
  const subrooms = []
  for (const s of Array.isArray(raw.subrooms) ? raw.subrooms : []) {
    const sname = cleanText(typeof s === 'string' ? s : s && s.name, 40)
    if (!sname || seen.has(normalizeSubName(sname))) continue
    seen.add(normalizeSubName(sname))
    subrooms.push({ name: sname, description: cleanText(s && s.description, 140) })
    if (subrooms.length >= 50) break
  }
  return {
    format: FORMAT,
    version: VERSION,
    name,
    description: cleanText(raw.description, 280),
    category: cleanText(raw.category, 32) || 'General',
    visibility: raw.visibility === 'private' ? 'private' : 'public',
    key,
    subrooms,
    createdBy: cleanText(raw.createdBy, 64),
    createdAt: Number(raw.createdAt) || 0
  }
}

function createRoom ({ name, description, category, visibility, subrooms }, creatorId) {
  return normalizeRoom({
    name,
    description,
    category,
    visibility,
    subrooms: (subrooms || []).map(s => (typeof s === 'string' ? { name: s } : s)),
    key: crypto.randomBytes(32).toString('hex'),
    createdBy: creatorId || '',
    createdAt: Date.now()
  })
}

function parseRoomFile (text) {
  let raw
  try { raw = JSON.parse(String(text).replace(/^﻿/, '')) } catch { throw new Error('Room file is not valid JSON') }
  return normalizeRoom(raw)
}

function serializeRoom (room) {
  const r = normalizeRoom(room)
  return JSON.stringify(r, null, 2) + '\n'
}

module.exports = {
  LOBBY_KEY,
  topicFor,
  roomIdFor,
  normalizeRoom,
  normalizeSubName,
  createRoom,
  parseRoomFile,
  serializeRoom
}
