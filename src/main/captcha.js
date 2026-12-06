'use strict'
// "Are you a person?" picture check shown at sign on.
// The picture is drawn here in the main process and handed to the window as a
// PNG, so the answer never exists in the page where an automation script could
// read it. Letters are warped, rotated and crossed with noise lines.

const crypto = require('crypto')
const zlib = require('zlib')

// 5x7 bitmap glyphs. Easily confused characters (0/O, 1/I, 2/Z, 5/S, 8/B, U/V, Q) are left out.
const GLYPHS = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '#.#.#', '.#.#.'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  3: ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  6: ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..']
}
const CHARSET = Object.keys(GLYPHS)
const W = 240
const H = 90

const rnd = (a, b) => a + (crypto.randomInt(0, 1e6) / 1e6) * (b - a)

function randomCode (len = 5) {
  let s = ''
  for (let i = 0; i < len; i++) s += CHARSET[crypto.randomInt(0, CHARSET.length)]
  return s
}

function hsl (h, s, l) {
  const k = n => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)]
}

function render (code) {
  const px = new Float32Array(W * H * 3)
  // background: soft diagonal gradient between two pale colours
  const c1 = hsl(rnd(0, 360), 0.6, 0.9)
  const c2 = hsl(rnd(0, 360), 0.6, 0.86)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const t = (x / W + y / H) / 2
      const i = (y * W + x) * 3
      for (let c = 0; c < 3; c++) px[i + c] = c1[c] * (1 - t) + c2[c] * t
    }
  }
  const blend = (x, y, col, a) => {
    if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return
    const i = (y * W + x) * 3
    for (let c = 0; c < 3; c++) px[i + c] = px[i + c] * (1 - a) + col[c] * a
  }
  const disk = (cx, cy, r, col) => {
    for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++) {
      for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
        blend(x, y, col, Math.max(0, Math.min(1, r - d + 0.5)))
      }
    }
  }
  // speckles
  for (let n = 0; n < 500; n++) blend(crypto.randomInt(0, W), crypto.randomInt(0, H), hsl(rnd(0, 360), 0.5, rnd(0.3, 0.7)), rnd(0.2, 0.6))

  // characters
  const warpA = rnd(2, 4)
  const warpF = rnd(14, 22)
  const warpP = rnd(0, Math.PI * 2)
  const cell = W / (code.length + 0.6)
  for (let ci = 0; ci < code.length; ci++) {
    const g = GLYPHS[code[ci]]
    const col = hsl(rnd(0, 360), rnd(0.5, 0.9), rnd(0.18, 0.32))
    const sx = rnd(5.2, 6.2)
    const sy = rnd(5.6, 6.6)
    const ang = rnd(-0.38, 0.38)
    const shear = rnd(-0.25, 0.25)
    const ox = cell * 0.55 + ci * cell + rnd(-4, 4)
    const oy = H / 2 + rnd(-4, 4)
    const r = rnd(2.6, 3.4)
    const place = (gx, gy) => {
      const lx = (gx - 2) * sx + (gy - 3) * sy * shear
      const ly = (gy - 3) * sy
      let x = ox + lx * Math.cos(ang) - ly * Math.sin(ang)
      let y = oy + lx * Math.sin(ang) + ly * Math.cos(ang)
      y += warpA * Math.sin(x / warpF + warpP)
      x += 2 * Math.sin(y / 9 + warpP)
      return [x, y]
    }
    const on = (gx, gy) => gy >= 0 && gy < 7 && gx >= 0 && gx < 5 && g[gy][gx] === '#'
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (!on(gx, gy)) continue
        // dots on each lit cell and between lit neighbours give continuous strokes
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1], [-1, 1]]) {
          if (dx === 0 && dy === 0) { const [x, y] = place(gx, gy); disk(x, y, r, col); continue }
          if (!on(gx + dx, gy + dy)) continue
          for (const t of [0.25, 0.5, 0.75]) { const [x, y] = place(gx + dx * t, gy + dy * t); disk(x, y, r, col) }
        }
      }
    }
  }

  // noise lines crossing the text
  for (let n = 0; n < 3; n++) {
    const col = hsl(rnd(0, 360), 0.6, rnd(0.2, 0.45))
    const a = rnd(8, 22); const f = rnd(20, 60); const p = rnd(0, 6.3); const base = rnd(18, H - 18); const slope = rnd(-0.2, 0.2)
    const th = rnd(0.9, 1.6)
    for (let x = 0; x < W; x += 0.5) disk(x, base + slope * (x - W / 2) + a * Math.sin(x / f + p), th, col)
  }
  for (let n = 0; n < 2; n++) {
    const col = hsl(rnd(0, 360), 0.5, rnd(0.5, 0.7))
    const cx = rnd(0, W); const cy = rnd(0, H); const rr = rnd(25, 70)
    for (let t = 0; t < Math.PI * 2; t += 0.01) disk(cx + rr * Math.cos(t), cy + rr * 0.6 * Math.sin(t), 0.8, col)
  }
  return encodePng(px)
}

// --- minimal PNG encoder (RGB, 8 bit)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32 (buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk (type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
function encodePng (px) {
  const raw = Buffer.alloc((W * 3 + 1) * H)
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0
    for (let x = 0; x < W * 3; x++) raw[y * (W * 3 + 1) + 1 + x] = Math.max(0, Math.min(255, Math.round(px[y * W * 3 + x])))
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4)
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// --- challenge bookkeeping (one active challenge per app)
const MIN_SOLVE_MS = 1500 // nobody reads and types 5 warped letters faster than this
const MAX_AGE_MS = 5 * 60 * 1000

class HumanCheck {
  constructor () {
    this.current = null
    this.failures = 0
    this.lockedUntil = 0
  }

  newChallenge () {
    const code = randomCode()
    this.current = { code, issuedAt: Date.now() }
    return 'data:image/png;base64,' + render(code).toString('base64')
  }

  // Throws with a friendly message when the answer is not accepted.
  verify (answer) {
    const t = Date.now()
    if (t < this.lockedUntil) throw new Error(`Too many wrong answers. Please wait ${Math.ceil((this.lockedUntil - t) / 1000)} seconds and try the new picture.`)
    const ch = this.current
    this.current = null // every challenge can be used once only
    if (!ch) throw new Error('Please type the characters from the picture.')
    if (t - ch.issuedAt > MAX_AGE_MS) throw new Error('That picture expired. Here is a new one.')
    const given = String(answer || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (t - ch.issuedAt < MIN_SOLVE_MS || given !== ch.code) {
      this.failures++
      if (this.failures >= 5) this.lockedUntil = t + Math.min(5 * 60, 15 * 2 ** (this.failures - 5)) * 1000
      throw new Error("The characters didn't match the picture. Please try the new one.")
    }
    this.failures = 0
    return true
  }
}

module.exports = { HumanCheck, render, randomCode, CHARSET }
