'use strict'
// Tiny JSON file store with atomic writes.
const fs = require('fs')
const path = require('path')

class JsonStore {
  constructor (file, defaults) {
    this.file = file
    this.data = Object.assign({}, defaults)
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (raw && typeof raw === 'object') Object.assign(this.data, raw)
    } catch {}
    this._timer = null
  }

  get (k) { return this.data[k] }

  set (k, v) {
    this.data[k] = v
    this.save()
  }

  save (immediate) {
    clearTimeout(this._timer)
    if (immediate) return this._write()
    this._timer = setTimeout(() => this._write(), 300)
  }

  _write () {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2))
      fs.renameSync(tmp, this.file)
    } catch (err) {
      console.error('Could not save', this.file, err.message)
    }
  }
}

module.exports = { JsonStore }
