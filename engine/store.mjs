import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, openSync, closeSync, realpathSync, lstatSync, unlinkSync } from 'node:fs'
import { resolve, join, relative, isAbsolute, sep } from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'

// No absolute repository paths or file contents are saved in the index.
// A private session uses SQLite's anonymous, automatically deleted temp file.
export function privateCache(root) {
  const dir = resolve(homedir(), '.cache', 'stack-to-source')
  function check(location) {
    if (!root) return
    const rel = relative(root, location)
    if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
      throw Error('The index must be outside the repository.')
  }
  check(dir)
  // Validate existing parents before creating anything, including via symlinks.
  for (const p of [homedir(), join(homedir(), '.cache'), dir]) {
    try {
      check(realpathSync(p))
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = lstatSync(dir)
  if (!st.isDirectory() || (process.getuid && (st.mode & 0o077 || st.uid !== process.getuid())))
    throw Error('Use a private, owner-only cache directory.')
  return dir
}
export function indexPath(root, identity) {
  if (!root && !/^[a-f0-9]{64}$/.test(identity)) throw Error('A saved folder identity is required.')
  const dir = privateCache(root)
  const name = createHash('sha256')
    .update(root ? 'cli:' + root : 'handle:' + identity)
    .digest('hex')
  return join(dir, name + '.sqlite')
}
export function deleteIndex(file) {
  for (const suffix of ['', '-journal', '-shm', '-wal']) {
    try {
      unlinkSync(file + suffix)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
}
const schema = `
 CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE IF NOT EXISTS overrides (path TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS entries (
   id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT UNIQUE NOT NULL, parent INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
   tag TEXT NOT NULL, included INTEGER NOT NULL, bytes INTEGER NOT NULL, version TEXT NOT NULL, seen INTEGER NOT NULL, state TEXT NOT NULL,
   lang TEXT, lines INTEGER, total INTEGER DEFAULT 0, client INTEGER DEFAULT 0, backend INTEGER DEFAULT 0, expanded INTEGER DEFAULT 0
 );
 CREATE INDEX IF NOT EXISTS siblings ON entries(parent,kind,name);
 CREATE INDEX IF NOT EXISTS todo ON entries(state,id);
 CREATE INDEX IF NOT EXISTS directories ON entries(expanded,id) WHERE kind='dir';
 CREATE INDEX IF NOT EXISTS indexed ON entries(tag,path) WHERE state IN ('indexed','limited');
 CREATE TABLE IF NOT EXISTS anchors (file INTEGER REFERENCES entries(id) ON DELETE CASCADE, at INTEGER, line INTEGER, PRIMARY KEY(file,at)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS linepos ON anchors(file,line,at);
 CREATE TABLE IF NOT EXISTS defs (file INTEGER REFERENCES entries(id) ON DELETE CASCADE, kind TEXT, name TEXT, line INTEGER, stop INTEGER);
 CREATE INDEX IF NOT EXISTS filedefs ON defs(file,line);
 CREATE TABLE IF NOT EXISTS refs (file INTEGER REFERENCES entries(id) ON DELETE CASCADE, kind TEXT, name TEXT, line INTEGER);
 CREATE INDEX IF NOT EXISTS filerefs ON refs(file,kind);
 CREATE INDEX IF NOT EXISTS refkind ON refs(kind,name,file);
 CREATE TABLE IF NOT EXISTS units (id TEXT PRIMARY KEY, seen INTEGER, limited INTEGER);
 CREATE TABLE IF NOT EXISTS members (unit TEXT REFERENCES units(id) ON DELETE CASCADE, file INTEGER REFERENCES entries(id) ON DELETE CASCADE,
   service TEXT, name TEXT, role TEXT, port TEXT, PRIMARY KEY(unit,file)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS filemember ON members(file);
 CREATE INDEX IF NOT EXISTS servicemembers ON members(service,file);
 CREATE TABLE IF NOT EXISTS services (unit TEXT REFERENCES units(id) ON DELETE CASCADE, service TEXT, name TEXT, role TEXT, port TEXT, PRIMARY KEY(unit,service)) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS journeys (id INTEGER PRIMARY KEY AUTOINCREMENT, unit TEXT REFERENCES units(id) ON DELETE CASCADE,
   origin TEXT,status TEXT,name TEXT,site TEXT,line INTEGER,payload TEXT);
 CREATE INDEX IF NOT EXISTS journeyunit ON journeys(unit);
 CREATE INDEX IF NOT EXISTS journeystatus ON journeys(origin,status);
 CREATE TABLE IF NOT EXISTS edges (src INTEGER REFERENCES entries(id) ON DELETE CASCADE,dst INTEGER REFERENCES entries(id) ON DELETE CASCADE,
   kind TEXT, line INTEGER, name TEXT, srcLine INTEGER,dstLine INTEGER,unit TEXT REFERENCES units(id) ON DELETE CASCADE,proof INTEGER REFERENCES entries(id) ON DELETE CASCADE);
 CREATE INDEX IF NOT EXISTS outgoing ON edges(src,dst,kind,line);
 CREATE INDEX IF NOT EXISTS incoming ON edges(dst,src);
 CREATE INDEX IF NOT EXISTS edgeunit ON edges(unit);
 CREATE INDEX IF NOT EXISTS edgeproof ON edges(proof);
 CREATE TABLE IF NOT EXISTS projection (parent INTEGER,src INTEGER,dst INTEGER,kind TEXT,weight INTEGER,PRIMARY KEY(parent,src,dst,kind)) WITHOUT ROWID;
 PRAGMA user_version=1;
`

// Long sequences of small SQLite write transactions can get much slower
// with very large page caches. Give larger budgets to parsers and graph windows.
const cacheKiB = (memory) => Math.min(48 * 1024, Math.floor(memory * 96))

export class Store {
  constructor(file, memory) {
    if (file) {
      try {
        closeSync(openSync(file, 'wx', 0o600))
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
      }
      const s = lstatSync(file)
      if (
        !s.isFile() ||
        s.nlink !== 1 ||
        (process.getuid && (s.uid !== process.getuid() || s.mode & 0o077))
      )
        throw Error('Insecure index file.')
    }
    this.db = new DatabaseSync(file || '', { enableForeignKeyConstraints: true })
    this.statements = new Map()
    if (file) this.db.exec('PRAGMA locking_mode=EXCLUSIVE')
    const version = this.db.prepare('PRAGMA user_version').get().user_version
    if (version !== 0 && version !== 1) {
      this.db.close()
      throw Error('Index version changed. Clear the saved index.')
    }
    this.db.exec(
      `PRAGMA trusted_schema=OFF; PRAGMA cache_size=-${cacheKiB(memory)}; PRAGMA temp_store=FILE; PRAGMA mmap_size=0; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=2000; PRAGMA secure_delete=ON;` +
        schema,
    )
  }
  size() {
    return this.sql('PRAGMA page_count').get().page_count * this.sql('PRAGMA page_size').get().page_size
  }
  setBudget(memory) {
    this.db.exec(`PRAGMA cache_size=-${cacheKiB(memory)}`)
  }
  sql(s) {
    let p = this.statements.get(s)
    if (!p) {
      p = this.db.prepare(s)
      if (this.statements.size > 160) this.statements.delete(this.statements.keys().next().value)
      this.statements.set(s, p)
    }
    return p
  }
  transaction(fn) {
    this.db.exec('BEGIN')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  get(k) {
    return this.sql('SELECT value FROM info WHERE key=?').get(k)?.value
  }
  put(k, value) {
    this.sql('INSERT OR REPLACE INTO info VALUES(?,?)').run(k, String(value))
  }
  close() {
    this.statements.clear()
    this.db.close()
  }
}
