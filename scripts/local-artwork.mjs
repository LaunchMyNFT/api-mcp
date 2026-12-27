#!/usr/bin/env node
// Node 22+. Pass a single flat directory chosen by the creator. No wallet,
// storage credentials, external packages, configuration or executable inputs.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const service = 'https://creator-uploads.launchmynft.io/tickets'
const types = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
const sha = data => createHash('sha256').update(data).digest('hex')
const refuse = message => { throw new Error(message) }
const usage = 'Use node scripts/local-artwork.mjs check FOLDER or send FOLDER MANIFEST_HASH METADATA_HASH_OR_none with the transfer code on stdin.'

async function read(path, remainingJson) {
  const stat = await lstat(path)
  if (remainingJson !== undefined && stat.size > remainingJson) refuse('Use at most 3 MiB of JSON.')
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 15 * 1024 ** 2) {
    refuse('Use regular image files up to 15 MiB each, without links.')
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const current = await handle.stat()
    if (current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size || !current.isFile() || current.nlink !== 1) {
      refuse('File changed. Check the folder again.')
    }
    const data = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
      if (!bytesRead) refuse('File changed. Check the folder again.')
      offset += bytesRead
    }
    return data
  } finally { await handle.close() }
}

function raster(data, ext) {
  const hex = data.subarray(0, 12).toString('hex')
  if (ext === 'png') return hex.startsWith('89504e470d0a1a0a')
  if (ext === 'jpg') return hex.startsWith('ffd8ff')
  if (ext === 'gif') return /^47494638(37|39)61/.test(hex)
  return ext === 'webp' && hex.startsWith('52494646') && hex.slice(16) === '57454250'
}

const normalized = name => name.normalize('NFC').toLowerCase()
const stem = name => normalized(name).replace(/\.[^.]+$/, '')
const sidecarLimit = 3 * 1024 ** 2

function metadata(bytes, image) {
  const bad = () => refuse('Check JSON sidecar. Use the supported fields and a matching image filename.')
  const text = (s, max) => typeof s === 'string' && s.trim() && s.length <= max && !s.includes('\0')
  let row
  try { row = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { bad() }
  if (!row || typeof row !== 'object' || Array.isArray(row) ||
      Object.keys(row).some(k => !['name', 'description', 'image', 'attributes', 'external_url'].includes(k))) bad()
  const { image: hint, ...fields } = row
  if (hint !== undefined && (!text(hint, 300) || normalized(hint) !== normalized(image))) bad()
  if (fields.name !== undefined && !text(fields.name, 128)) bad()
  if (fields.description !== undefined && !text(fields.description, 2000)) bad()
  if (fields.external_url !== undefined) {
    const u = fields.external_url
    if (!text(u, 512) || !URL.canParse(u) || new URL(u).protocol !== 'https:' || new URL(u).username || new URL(u).password) bad()
  }
  if (fields.attributes !== undefined) {
    const seen = new Set()
    if (!Array.isArray(fields.attributes) || fields.attributes.length > 64) bad()
    for (const item of fields.attributes) {
      if (!item || !text(item.trait_type, 80) || seen.has(normalized(item.trait_type)) ||
          Object.keys(item).length !== 2 || (!Number.isFinite(item.value) && !text(item.value, 256))) bad()
      seen.add(normalized(item.trait_type))
    }
  }
  return fields
}

export function checkLimits(count, sidecars, bytes) {
  if (!count || count > 10_000 || sidecars > 10_000) refuse('Choose 1–10,000 images with optional matching JSON.')
  if (bytes > 20 * 1024 ** 3) refuse('Choose at most 20 GiB of artwork.')
}

async function inspect(folder) {
  const base = resolve(folder)
  if (await realpath(base) !== base || !(await lstat(base)).isDirectory()) refuse('Use the real folder path without links.')
  const entries = await readdir(base)
  const names = entries.filter(n => !/\.json$/i.test(n))
  const sidecars = entries.filter(n => /\.json$/i.test(n))
  checkLimits(names.length, sidecars.length, 0)
  if (new Set(entries.map(normalized)).size !== entries.length) refuse('Use unique filenames, ignoring case.')
  names.sort((a, b) => normalized(a) < normalized(b) ? -1 : normalized(a) > normalized(b) ? 1 : 0)
  const items = Array(names.length).fill(null)
  const byStem = new Map()
  names.forEach((name, i) => {
    const key = stem(name)
    byStem.set(key, byStem.has(key) ? null : i)
  })
  let total = 0
  for (const file of sidecars) {
    const index = byStem.get(stem(file))
    if (index == null || file.startsWith('.')) refuse('Each JSON file must match exactly one image by filename stem.')
    const data = await read(join(base, file), sidecarLimit - total)
    total += data.length
    items[index] = metadata(data, names[index])
  }
  const custom = sidecars.length ? JSON.stringify(items) : undefined
  if (custom && Buffer.byteLength(custom) > sidecarLimit) refuse('Reduce metadata to 3 MiB.')
  const files = []
  let bytes = 0
  for (const name of names) {
    const ext = /^[^.\x00-\x1f].*\.(png|jpg|jpeg|gif|webp)$/.exec(normalized(name))?.[1]?.replace('jpeg', 'jpg')
    if (!ext) refuse('Choose a flat folder of PNG, JPEG, GIF or WebP images with optional matching JSON. Remove hidden files.')
    const data = await read(join(base, name))
    if (!raster(data, ext)) refuse('File ' + (files.length + 1) + ' does not match its extension.')
    bytes += data.length
    checkLimits(names.length, sidecars.length, bytes)
    files.push([ext, data.length, sha(data)])
  }
  return { base, names, files, items, summary: { count: names.length, bytes, manifestHash: sha(JSON.stringify(files)),
    ...(custom ? { metadataHash: sha(custom) } : {}) } }
}

function target(value, ticket, index) {
  const url = new URL(value)
  if (typeof value !== 'string' || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      !/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(url.hostname) ||
      url.pathname !== `/lmnft-creator-staging/v1/${ticket}/files/${index}` ||
      url.searchParams.get('X-Amz-SignedHeaders') !== 'content-length;content-type;host;if-none-match' ||
      !url.searchParams.has('X-Amz-Signature')) refuse('Unexpected upload destination.')
  return url
}

export async function run(args, stdin = process.stdin, request = fetch) {
  const [action, folder, expected, metadataHash] = args
  if (action === 'send' && stdin.isTTY) refuse('Use non-interactive standard input so the private transfer code cannot echo.')
  if (!['check', 'send'].includes(action) || args.length !== (action === 'check' ? 2 : 4) || !folder) refuse(usage)
  const { base, names, files, items, summary } = await inspect(folder)
  if (action === 'check') return { prepare: summary, cover: names[0], order: names, custom: items.filter(Boolean).length }
  if (expected !== summary.manifestHash || metadataHash !== (summary.metadataHash ?? 'none')) {
    refuse('Folder changed since approval. Check the artwork and metadata again before starting a new request.')
  }
  let input = ''
  for await (const chunk of stdin) {
    input += chunk
    if (input.length > 128) refuse(usage)
  }
  const ticket = input.trim()
  if (!/^[a-f0-9]{48}$/.test(ticket)) refuse('Supply the transfer code from prepare_upload on stdin.')
  let index = 0
  try {
    if (summary.metadataHash) {
      const result = await request('https://creator-uploads.launchmynft.io/metadata', {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket, items }), signal: AbortSignal.timeout(240_000)
      })
      if (!result.ok) refuse('Metadata changed.')
    }
    const width = files.length > 500 ? 4 : 1
    for (let start = 0; start < files.length; start += 10) {
      const tickets = async () => {
        const response = await request(service, {
          method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket, files: start && files.length > 500 ? undefined : files, start }), signal: AbortSignal.timeout(90_000)
        })
        if (!response.ok) refuse('Request refused.')
        const { urls } = await response.json()
        if (!Array.isArray(urls) || urls.length !== Math.min(10, files.length - start)) refuse('Incomplete response.')
        return urls
      }
      let issued = Date.now()
      let urls = await tickets()
      const put = async (url, i) => {
        if (url === null) return
        const [ext, size, digest] = files[i]
        const dst = target(url, ticket, i)
        const data = await read(join(base, names[i]))
        if (sha(data) !== digest) refuse('File changed.')
        const result = await request(dst, {
          method: 'PUT', body: data, signal: AbortSignal.timeout(120_000 * width), redirect: 'error',
          headers: { 'Content-Type': types[ext], 'Content-Length': String(size), 'If-None-Match': '*' }
        })
        if (!result.ok) refuse('Transfer failed.')
      }
      for (let offset = 0; offset < urls.length; offset += width) {
        // Each concurrent file shares the uplink. Refresh five-minute
        // signatures before starting the next group on a slow connection.
        if (Date.now() - issued >= 240_000) {
          issued = Date.now()
          urls = await tickets()
        }
        const group = urls.slice(offset, offset + width)
        const results = await Promise.allSettled(group.map((url, j) => put(url, index + j)))
        const failed = results.findIndex(result => result.status === 'rejected')
        if (failed !== -1) {
          index += failed
          refuse('Transfer failed.')
        }
        index += group.length
      }
    }
  } catch {
    // Transport exceptions can contain presigned URLs.
    refuse('Transfer stopped at file ' + (index + 1) + '. Check the code and folder. Resume with the same inputs. If they changed, start a new request.')
  }
  return { staged: index, ...summary, next: 'Call complete_upload with the request id to verify privately. Repeat while progress is returned. Review with inspect_draft before requesting publication approval.' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await run(process.argv.slice(2)), null, 2)) }
  catch (error) { console.error(error.code ? 'Cannot read the artwork folder.' : error.message); process.exitCode = 1 }
}
