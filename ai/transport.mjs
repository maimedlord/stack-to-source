import { lookup } from 'node:dns/promises'
import { isIP, BlockList } from 'node:net'
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { adapters, location, wireError } from '../src/ai/providers.ts'

const reserved = new BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
])
  reserved.addSubnet(address, bits)
export async function target(profile, resolve = lookup) {
  const url = new URL(profile.endpoint)
  const name = url.hostname.replace(/^\[|\]$/g, '')
  if (location(profile) !== 'public') return name
  // Custom remote hosts must resolve publicly. Pin this resolution for the
  // socket while retaining the original Host and TLS server name.
  const address = isIP(name) ? name : (await resolve(name, { family: 4 })).address
  if (isIP(address) !== 4 || reserved.check(address))
    throw Error('Use a public HTTPS host or explicitly enter a trusted private IPv4 address.')
  return address
}
export function connect(profile, key, signal) {
  const headers = adapters[profile.kind].headers(key)
  return async ({ path, body }) => {
    signal.throwIfAborted()
    const u = new URL(profile.endpoint + path)
    const secure = u.protocol === 'https:'
    const address = await target(profile)
    signal.throwIfAborted()
    const bytes = body ? Buffer.from(JSON.stringify(body)) : null
    const options = {
      hostname: address,
      port: u.port || (secure ? 443 : 80),
      path: u.pathname + u.search,
      agent: false,
      servername: secure && !isIP(u.hostname) ? u.hostname : undefined,
      method: body ? 'POST' : 'GET',
      signal,
      headers: {
        Host: u.host,
        Accept: 'application/json',
        ...headers,
        ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {}),
      },
    }
    const response = await new Promise((ok, fail) => {
      const req = (secure ? https : http)(options, ok)
      req.once('error', fail)
      req.end(bytes)
    })
    if (response.statusCode < 200 || response.statusCode >= 300) {
      response.destroy()
      throw Error(wireError(response.statusCode))
    }
    let size = 0
    const chunks = []
    for await (const chunk of response) {
      size += chunk.length
      if (size > 2 * 1024 * 1024) throw Error('The model server returned too much data.')
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }
}
