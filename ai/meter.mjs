import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { lstatSync } from 'node:fs'
import { privateCache } from '../engine/store.mjs'
import { add, emptyTotals, monthKey, measured, reservation } from '../src/ai/usage.ts'

// Store only random profile IDs, UTC month and totals. Reservations are
// atomic across tabs and local viewers and survive interrupted requests.
export class Meter {
  constructor(path) {
    if (!path) {
      path = join(privateCache(), 'ai-usage.sqlite')
      try {
        const st = lstatSync(path)
        if (!st.isFile() || st.nlink !== 1) throw Error('Choose a private cache for usage.')
      } catch (e) {
        if (e.code !== 'ENOENT') throw e
      }
    }
    this.db = new DatabaseSync(path)
    this.db.exec(
      'PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS usage(id TEXT, month TEXT, totals TEXT,PRIMARY KEY(id,month));',
    )
  }
  get(id, month = monthKey()) {
    const r = this.db.prepare('SELECT totals FROM usage WHERE id=? AND month=?').get(id, month)
    return r ? JSON.parse(r.totals) : emptyTotals(month)
  }
  update(id, month, fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn(this.get(id, month))
      this.db.prepare('INSERT OR REPLACE INTO usage VALUES(?,?,?)').run(id, month, JSON.stringify(value))
      this.db.exec('COMMIT')
      return value
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  reserve(p, length) {
    if (!Number.isSafeInteger(length) || length <= 0 || length > 130000)
      throw Error('Request is too large.')
    const month = monthKey(),
      hold = reservation(p, length)
    this.update(p.id, month, (t) => {
      if (p.budget > 0 && (t.unpriced || t.cost + hold.cost > p.budget))
        throw Error(
          'Monthly limit reached or earlier usage was unpriced. Review this provider’s usage and prices.',
        )
      return add(t, hold)
    })
    let open = true
    return (result) => {
      if (!open) throw Error('This request was already counted.')
      open = false
      const usage = measured(p, hold, result)
      const totals = this.update(p.id, month, (t) => add(add(t, hold, -1), usage))
      return { usage, totals }
    }
  }
  close() {
    this.db.close()
  }
}
