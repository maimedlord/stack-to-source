import { randomBytes, scrypt, createCipheriv, createDecipheriv } from 'node:crypto'
import { promisify } from 'node:util'
import { binding, keyAllowed } from '../src/ai/providers.ts'

const derive = promisify(scrypt)
const expiry = 8 * 3600 * 1000
// Only the authenticated encrypted envelope is persisted by the browser.
// Handles are random, short-lived and bound to one provider and endpoint.
async function seal(owner, passphrase, secret, box) {
  if (typeof passphrase !== 'string' || passphrase.length < 12 || passphrase.length > 512)
    throw Error('Use a passphrase of 12 to 512 characters.')
  const packed = box ? Buffer.from(box, 'base64') : null
  if (packed && (packed.length < 45 || packed.length > 8240)) throw Error('Invalid encrypted key.')
  const salt = packed?.subarray(0, 16) ?? randomBytes(16)
  const iv = packed?.subarray(16, 28) ?? randomBytes(12)
  const key = await derive(passphrase, salt, 32, { N: 32768, r: 8, p: 2, maxmem: 64 * 1024 * 1024 })
  try {
    if (packed) {
      const decrypt = createDecipheriv('aes-256-gcm', key, iv)
      decrypt.setAAD(Buffer.from(owner))
      decrypt.setAuthTag(packed.subarray(28, 44))
      return Buffer.concat([decrypt.update(packed.subarray(44)), decrypt.final()])
    }
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(owner))
    const data = Buffer.concat([cipher.update(secret), cipher.final()])
    return Buffer.concat([salt, iv, cipher.getAuthTag(), data]).toString('base64')
  } catch {
    throw Error('Cannot unlock this key. Check the passphrase and original endpoint.')
  } finally {
    key.fill(0)
  }
}
export class LockedKeyError extends Error {}
export class Keys {
  #keys = new Map()
  #encrypting = 0
  constructor() {
    this.timer = setInterval(() => this.expire(), 60000).unref()
  }
  expire() {
    for (const [handle, item] of this.#keys) if (item.until < Date.now()) this.forget(handle)
  }
  forget(handle) {
    this.#keys.get(handle)?.secret.fill(0)
    this.#keys.delete(handle)
  }
  close() {
    clearInterval(this.timer)
    for (const handle of this.#keys.keys()) this.forget(handle)
  }
  async put(profile, { secret, passphrase, box }) {
    if (!keyAllowed(profile))
      throw Error('Keys require HTTPS or a loopback endpoint through the viewer server.')
    if (this.#encrypting >= 3 || this.#keys.size >= 100)
      throw Error('Too many keys are open. Lock unused providers and try again.')
    const owner = binding(profile)
    if (box && (typeof box !== 'string' || box.length > 12000 || secret))
      throw Error('Check the encrypted key.')
    if (!box && (typeof secret !== 'string' || !/^[!-~]{1,8192}$/.test(secret)))
      throw Error('Enter an API key without spaces.')
    this.#encrypting++
    let data
    try {
      data = box ? await seal(owner, passphrase, null, box) : Buffer.from(secret)
      const encrypted = !box && passphrase ? await seal(owner, passphrase, data) : undefined
      const handle = randomBytes(32).toString('hex')
      this.#keys.set(handle, { secret: data, owner, until: Date.now() + expiry })
      return { handle, box: encrypted }
    } catch (e) {
      data?.fill(0)
      throw e
    } finally {
      this.#encrypting--
    }
  }
  read(profile, handle) {
    if (!handle) return ''
    this.expire()
    const item = this.#keys.get(handle)
    if (!item || !keyAllowed(profile) || item.owner !== binding(profile))
      throw new LockedKeyError('The key is locked or expired. Unlock or enter it again in AI providers.')
    item.until = Date.now() + expiry
    return item.secret.toString('utf8')
  }
}
