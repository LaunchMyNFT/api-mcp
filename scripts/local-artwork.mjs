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
const usage = 'Use node scripts/local-artwork.mjs check FOLDER or send FOLDER with the transfer code on stdin.'

async function read(path) {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 10 * 1024 ** 2) {
    refuse('Use regular image files up to 10 MiB each, without links.')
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

async function inspect(folder) {
  const base = resolve(folder)
  if (await realpath(base) !== base || !(await lstat(base)).isDirectory()) refuse('Use the real folder path without links.')
  const names = await readdir(base)
  if (!names.length || names.length > 500) refuse('Choose 1–500 images.')
  const normalized = name => name.normalize('NFC').toLowerCase()
  if (new Set(names.map(normalized)).size !== names.length) refuse('Use unique filenames, ignoring case.')
  names.sort((a, b) => normalized(a) < normalized(b) ? -1 : normalized(a) > normalized(b) ? 1 : 0)
  const files = []
  let bytes = 0
  for (const name of names) {
    const ext = /^[^.\x00-\x1f].*\.(png|jpg|jpeg|gif|webp)$/.exec(normalized(name))?.[1]?.replace('jpeg', 'jpg')
    if (!ext) refuse('Choose a flat folder of PNG, JPEG, GIF or WebP images only. Remove hidden files and sidecars.')
    const data = await read(join(base, name))
    if (!raster(data, ext)) refuse('File ' + (files.length + 1) + ' does not match its extension.')
    bytes += data.length
    if (bytes > 1024 ** 3) refuse('Choose at most 1 GiB of artwork.')
    files.push([ext, data.length, sha(data)])
  }
  return { base, names, files, summary: { count: names.length, bytes, manifestHash: sha(JSON.stringify(files)) } }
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
  const [action, folder] = args
  if (!['check', 'send'].includes(action) || args.length !== 2 || !folder) refuse(usage)
  if (action === 'send' && stdin.isTTY) refuse('Use non-interactive standard input so the private transfer code cannot echo.')
  const { base, names, files, summary } = await inspect(folder)
  if (action === 'check') return { prepare: summary, cover: names[0], order: names }
  let input = ''
  for await (const chunk of stdin) {
    input += chunk
    if (input.length > 128) refuse(usage)
  }
  const ticket = input.trim()
  if (!/^[a-f0-9]{48}$/.test(ticket)) refuse('Supply the transfer code from prepare_upload on stdin.')
  let index = 0
  try {
    for (let start = 0; start < files.length; start += 10) {
      const response = await request(service, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket, files, start }), signal: AbortSignal.timeout(30_000)
      })
      if (!response.ok) refuse('Request refused.')
      const { urls } = await response.json()
      if (!Array.isArray(urls) || urls.length !== Math.min(10, files.length - start)) refuse('Incomplete response.')
      for (const url of urls) {
        if (url !== null) {
          const [ext, size, digest] = files[index]
          const dst = target(url, ticket, index)
          const data = await read(join(base, names[index]))
          if (sha(data) !== digest) refuse('File changed.')
          const put = await request(dst, {
            method: 'PUT', body: data, signal: AbortSignal.timeout(120_000), redirect: 'error',
            headers: { 'Content-Type': types[ext], 'Content-Length': String(size), 'If-None-Match': '*' }
          })
          if (!put.ok) refuse('Transfer failed.')
        }
        index++
      }
    }
  } catch {
    // Transport exceptions can contain presigned URLs.
    refuse('Transfer stopped at file ' + (index + 1) + '. Check the code and folder. Resume with the same inputs. If they changed, start a new request.')
  }
  return { staged: index, ...summary, next: 'Confirm publication with the creator, then call complete_upload with the request id.' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await run(process.argv.slice(2)), null, 2)) }
  catch (error) { console.error(error.code ? 'Cannot read the artwork folder.' : error.message); process.exitCode = 1 }
}
