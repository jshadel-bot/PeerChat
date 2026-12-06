'use strict'
// Proof-of-work "ID stamps".
// Every PeerChat ID must carry a stamp: a number that, hashed together with the
// ID, gives a SHA-256 hash starting with POW_BITS zero bits. Finding one takes a
// few seconds of computer time, once per ID; checking one takes microseconds.
// Peers refuse anyone without a valid stamp, so a bot that wants thousands of
// fake users has to pay for every single one of them.

const crypto = require('crypto')

const POW_BITS = 22
const PREFIX = 'peerchat-pow-v1:'

function leadingZeroBits (buf) {
  let bits = 0
  for (const byte of buf) {
    if (byte === 0) { bits += 8; continue }
    return bits + Math.clz32(byte) - 24
  }
  return bits
}

function checkStamp (idHex, nonce, bits = POW_BITS) {
  if (typeof idHex !== 'string' || !/^[0-9a-f]{64}$/.test(idHex)) return false
  if (!Number.isSafeInteger(nonce) || nonce < 0) return false
  const h = crypto.createHash('sha256').update(PREFIX + idHex + ':' + nonce).digest()
  return leadingZeroBits(h) >= bits
}

// Blocking search. Run it in a worker thread (see findStampAsync) in the app.
function findStamp (idHex, bits = POW_BITS, start = 0, step = 1) {
  for (let n = start; ; n += step) {
    if (checkStamp(idHex, n, bits)) return n
  }
}

// Non-blocking search using worker threads (one per CPU core, up to 4).
function findStampAsync (idHex, bits = POW_BITS) {
  const { Worker } = require('worker_threads')
  const os = require('os')
  const workers = Math.max(1, Math.min(4, (os.cpus() || []).length - 1 || 1))
  return new Promise((resolve, reject) => {
    const pool = []
    let done = false
    const finish = (err, nonce) => {
      if (done) return
      done = true
      for (const w of pool) w.terminate()
      if (err) reject(err); else resolve(nonce)
    }
    for (let i = 0; i < workers; i++) {
      const w = new Worker(WORKER_CODE, { eval: true, workerData: { idHex, bits, start: i, step: workers, prefix: PREFIX } })
      w.on('message', n => finish(null, n))
      w.on('error', err => finish(err))
      pool.push(w)
    }
  })
}

// Self-contained worker source (evaluated, so it also works from inside the app's asar archive).
const WORKER_CODE = `
const crypto = require('crypto')
const { workerData, parentPort } = require('worker_threads')
const { idHex, bits, start, step, prefix } = workerData
const full = bits >> 3
const rest = bits & 7
for (let n = start; ; n += step) {
  const h = crypto.createHash('sha256').update(prefix + idHex + ':' + n).digest()
  let ok = true
  for (let i = 0; i < full; i++) if (h[i] !== 0) { ok = false; break }
  if (ok && rest && (h[full] >> (8 - rest)) !== 0) ok = false
  if (ok) { parentPort.postMessage(n); break }
}
`

module.exports = { POW_BITS, checkStamp, findStamp, findStampAsync, leadingZeroBits }
