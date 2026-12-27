import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { checkLimits, run } from '../scripts/local-artwork.mjs'

const code = 'a'.repeat(48)
const png = Buffer.from('89504e470d0a1a0a0000000d', 'hex')
const destination = i => `https://${'b'.repeat(32)}.r2.cloudflarestorage.com/lmnft-creator-staging/v1/${code}/files/${i}?X-Amz-Signature=fake&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-none-match`
async function folder(t, count) {
  const dir = await mkdtemp(join(tmpdir(), 'local-artwork-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (let i = count; i > 0; --i) await writeFile(join(dir, String(i).padStart(3, '0') + '.png'), Buffer.concat([png, Buffer.from([i])]))
  return dir
}

test('CLI check orders supported formats locally and send refuses a terminal that could echo the code', async t => {
  const dir = await folder(t, 0)
  const headers = {
    'b.png': png,
    'A.JPEG': Buffer.from('ffd8ffe0', 'hex'),
    'D.webp': Buffer.from('RIFF0000WEBP'),
    'C.gif': Buffer.from('GIF89a')
  }
  for (const [name, bytes] of Object.entries(headers)) await writeFile(join(dir, name), bytes)
  const script = fileURLToPath(new URL('../scripts/local-artwork.mjs', import.meta.url))
  const cli = spawnSync(process.execPath, [script, 'check', dir], { encoding: 'utf8' })
  assert.equal(cli.status, 0, cli.stderr)
  assert.deepEqual(JSON.parse(cli.stdout).order, ['A.JPEG', 'b.png', 'C.gif', 'D.webp'])
  await assert.rejects(run(['send', dir], { isTTY: true }), /cannot echo/)
})

test('local staging accepts 15 MiB and rejects one byte more', async t => {
  const dir = await folder(t, 0)
  const path = join(dir, 'art.png')
  const limit = 15 * 1024 ** 2
  const data = Buffer.alloc(limit + 1)
  png.copy(data)
  await writeFile(path, data.subarray(0, limit))
  assert.equal((await run(['check', dir])).prepare.bytes, limit)
  await writeFile(path, data)
  await assert.rejects(run(['check', dir]), /15 MiB/)
})

test('100 images stay local during check and then go straight to private storage in order, resuming a failed batch', async t => {
  const dir = await folder(t, 100)
  const result = await run(['check', dir], [], () => assert.fail('unexpected network'))
  assert.equal(result.cover, '001.png')
  assert.equal(result.prepare.count, 100)
  assert.equal(result.prepare.bytes, 1300)
  const send = ['send', dir, result.prepare.manifestHash, 'none']
  const puts = new Set()
  let interrupted = false
  const request = async (url, init) => {
    assert.equal(init.redirect, 'error')
    if (init.method === 'POST') {
      assert.equal(url, 'https://creator-uploads.launchmynft.io/tickets')
      const { ticket, start, files } = JSON.parse(init.body)
      assert.equal(ticket, code)
      assert.equal(init.body.includes('001.png'), false)
      assert.equal(createHash('sha256').update(JSON.stringify(files)).digest('hex'), result.prepare.manifestHash)
      return Response.json({ urls: files.slice(start, start + 10).map((_, j) => puts.has(start + j) ? null : destination(start + j)) })
    }
    const i = Number(url.pathname.split('/').at(-1))
    if (!interrupted && i === 14) { interrupted = true; throw new Error(url.href) }
    assert.equal(init.method, 'PUT')
    assert.equal(init.headers['If-None-Match'], '*')
    assert.equal(init.headers['Content-Length'], String(init.body.length))
    assert.equal(init.body.at(-1), i + 1)
    assert.equal(puts.has(i), false)
    puts.add(i)
    return new Response()
  }
  await assert.rejects(run(send, [code], request), e => /stopped at file 15/.test(e.message) && !e.message.includes(code))
  assert.equal(puts.size, 14)
  assert.equal((await run(send, [code], request)).staged, 100)
  assert.equal(puts.size, 100)
})

test('rejects wrong destinations, changed files and mismatched image types before any PUT', async t => {
  const dir = await folder(t, 1)
  const send = ['send', dir, (await run(['check', dir])).prepare.manifestHash, 'none']
  for (const url of [destination(0).replace('.r2.', '.test.'), destination(0).replace('staging', 'public'), destination(1), 'http://example.com']) {
    let calls = 0
    await assert.rejects(run(send, [code], async () => { calls++; return Response.json({ urls: [url] }) }))
    assert.equal(calls, 1)
  }
  let calls = 0
  await assert.rejects(run(send, [code], async () => {
    calls++
    await writeFile(join(dir, '001.png'), Buffer.from('changed file'))
    return Response.json({ urls: [destination(0)] })
  }))
  assert.equal(calls, 1)
  await assert.rejects(run(['check', dir]), /extension/)
})

test('refuses malformed sidecars, hidden files and links without reading the target', async t => {
  const dir = await folder(t, 1)
  for (const name of ['001.json', '.hidden.png']) {
    await writeFile(join(dir, name), png)
    await assert.rejects(run(['check', dir]), /flat folder|Check JSON/)
    await rm(join(dir, name))
  }
  await symlink('001.png', join(dir, '002.png'))
  await assert.rejects(run(['check', dir]), /links/)
})

test('same-stem JSON is checked offline and the exact ordered fields are staged privately before PUT', async t => {
  const dir = await folder(t, 2)
  const fields = { name: 'Drop', description: 'Blue', attributes: [{ trait_type: 'Height', value: 3 }] }
  await writeFile(join(dir, '002.JSON'), JSON.stringify({ ...fields, image: '002.png' }))
  const { prepare, custom } = await run(['check', dir])
  assert.equal(custom, 1)
  const items = [null, fields]
  assert.equal(prepare.metadataHash, createHash('sha256').update(JSON.stringify(items)).digest('hex'))
  const send = ['send', dir, prepare.manifestHash, prepare.metadataHash]
  const posted = []
  const result = await run(send, [code], async (url, init) => {
    posted.push(url)
    if (posted.length === 1) {
      assert.equal(url, 'https://creator-uploads.launchmynft.io/metadata')
      assert.equal(init.redirect, 'error')
      assert.deepEqual(JSON.parse(init.body), { ticket: code, items })
      return Response.json({ ok: true })
    }
    return Response.json({ urls: [null, null] })
  })
  assert.equal(result.staged, 2)
  assert.equal(posted.length, 2)
  await assert.rejects(run(send, [code], async () => new Response(null, { status: 409 })), /stopped/)
})

test('reject orphan, ambiguous or misdirected sidecars, unsupported fields, repeated traits and oversized JSON', async t => {
  const dir = await folder(t, 1)
  const check = () => run(['check', dir])
  await writeFile(join(dir, 'missing.json'), '{}')
  await assert.rejects(check, /exactly one/)
  await rm(join(dir, 'missing.json'))
  const path = join(dir, '001.json')
  for (const row of [{ image: '002.png' }, { properties: {} }, { external_url: 'file:///bad' }, { name: '' },
    { attributes: [{ trait_type: 'X', value: 1 }, { trait_type: 'x', value: 2 }] }]) {
    await writeFile(path, JSON.stringify(row))
    await assert.rejects(check, /Check JSON/)
  }
  await writeFile(path, ' '.repeat(3 * 1024 ** 2 + 1))
  await assert.rejects(check, /3 MiB/)
  await writeFile(path, '{}')
  await writeFile(join(dir, '001.jpg'), Buffer.from('ffd8ffe0', 'hex'))
  await assert.rejects(check, /exactly one/)
})

test('changed, added or removed sidecars and changed images stop before any transfer, including resume', async t => {
  const dir = await folder(t, 1)
  const path = join(dir, '001.json')
  const command = async () => {
    const { prepare } = await run(['check', dir])
    return ['send', dir, prepare.manifestHash, prepare.metadataHash ?? 'none']
  }
  let calls = 0
  const blocked = send => assert.rejects(run(send, [code], async () => { calls++ }), /since approval/)
  const plain = await command()
  await writeFile(path, '{"name":"Blue"}')
  await blocked(plain)
  const approved = await command()
  await assert.rejects(run(approved, [code], async () => { throw Error('interrupted') }), /stopped/)
  await writeFile(path, '{"name":"Red"}')
  await blocked(approved)
  await rm(path)
  await blocked(approved)
  await writeFile(join(dir, '001.png'), png)
  await blocked(plain)
  assert.equal(calls, 0)
})

test('hosted transfer limits include the boundary and reject the next file or byte', () => {
  const max = 20 * 1024 ** 3
  checkLimits(10000, 10000, max)
  assert.throws(() => checkLimits(10001, 0, max), /10,000/)
  assert.throws(() => checkLimits(10000, 10001, max), /10,000/)
  assert.throws(() => checkLimits(10000, 0, max + 1), /20 GiB/)
})

test('large folders resume after a partial parallel failure, preserving sidecar order and refreshing expired tickets', async t => {
  const dir = await folder(t, 501)
  for (let i = 1; i <= 501; i++) {
    await writeFile(join(dir, String(i).padStart(3, '0') + '.json'), JSON.stringify({ name: String(i), description: 'a'.repeat(1000) }))
  }
  const { prepare, custom } = await run(['check', dir])
  assert.equal(custom, 501)
  let manifests = 0
  let active = 0
  let peak = 0
  const sent = new Set()
  const send = ['send', dir, prepare.manifestHash, prepare.metadataHash]
  let interrupted = false
  let requests = 0
  let now = 1
  t.mock.method(Date, 'now', () => now)
  const timeout = t.mock.method(AbortSignal, 'timeout')
  const transfer = () => run(send, [code], async (url, init) => {
    if (init.method === 'POST') {
      const { items, files, start } = JSON.parse(init.body)
      if (items) {
        assert.equal(items[500].name, '501')
        return Response.json({ ok: true })
      }
      if (files) {
        manifests++
        assert.equal(start, 0)
        assert.equal(files.length, 501)
      }
      requests++
      return Response.json({ urls: Array.from({ length: Math.min(10, 501 - start) }, (_, i) => sent.has(start + i) ? null : destination(start + i)) })
    }
    const i = Number(url.pathname.split('/').at(-1))
    assert.equal(init.body.at(-1), (i + 1) % 256)
    if (i === 2 && !interrupted) { interrupted = true; throw new Error(url.href) }
    if (i === 23) now += 250000
    assert.equal(sent.has(i), false)
    sent.add(i)
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 2))
    active--
    return new Response()
  })
  await assert.rejects(transfer, e => /stopped at file 3/.test(e.message) && !e.message.includes(code))
  assert.deepEqual([...sent].sort(), [0, 1, 3])
  const result = await transfer()
  assert.equal(manifests, 2)
  assert.equal(requests, 53)
  const deadlines = timeout.mock.calls.map(call => call.arguments[0])
  assert.equal(deadlines[0], 240000)
  assert.equal(deadlines[1], 90000)
  assert.ok(deadlines.includes(480000))
  assert.equal(sent.size, 501)
  assert.equal(result.staged, 501)
  assert.ok(peak > 1 && peak <= 4)
})
