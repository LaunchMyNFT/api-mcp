import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tools, collectionUrl, readCollection } from '../src/collections.mjs'
import { connectPublic } from '../src/remote.mjs'
import { createHandler } from '../src/stdio.mjs'

const publicNames = ['search_collections', 'get_collection', 'get_sale_phases', 'search_docs']
const file = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const json = name => JSON.parse(file('schemas/' + name + '.json'))
const rpc = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params })
const init = rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
const ready = { jsonrpc: '2.0', method: 'notifications/initialized' }

test('the registry lists only the public remote and requires no credentials', () => {
  const listing = JSON.parse(file('server.json'))
  const card = json('server-card')
  assert.ok(card.description.length <= 100)
  assert.equal(listing.name, 'io.github.LaunchMyNFT/collections')
  assert.equal(listing.title, card.title)
  assert.equal(listing.websiteUrl, 'https://github.com/LaunchMyNFT/api-mcp')
  assert.deepEqual(listing.remotes, [{ type: 'streamable-http', url: 'https://launchmynft.io/mcp' }])
  assert.equal(listing.remotes[0].url, card.remotes[0].url)
  assert.equal(Object.hasOwn(listing, 'packages'), false)
  assert.ok(listing.description.length <= 100 && listing.description.includes('Read-only'))
})

test('both interfaces share the public definitions and all creator tools are documented', () => {
  assert.deepEqual(tools.map(t => t.name), publicNames)
  const hosted = json('creator-tools').tools
  const guide = file('docs/creator.md')
  assert.equal(new Set(hosted.map(t => t.name)).size, hosted.length)
  const { tools: optional } = json('optional-tools')
  assert.ok(optional.includes('prepare_upload') && optional.includes('publish_draft'))
  const add = hosted.find(t => t.name === 'add_creator_wallet')
  assert.deepEqual(add.inputSchema.properties, {})
  assert.equal(add.annotations.readOnlyHint, false)
  const remove = hosted.find(t => t.name === 'disconnect_creator_wallet')
  assert.equal(remove.annotations.destructiveHint, true)
  assert.deepEqual(remove.inputSchema.required, ['creatorWallet', 'confirmDisconnect'])
  assert.equal(hosted.some(t => t.name === 'set_phases'), false)
  for (const name of ['add_phase', 'edit_phase', 'delete_phase']) {
    const { inputSchema } = hosted.find(t => t.name === name)
    assert.ok(inputSchema.required.includes('name'))
    assert.equal(Object.hasOwn(inputSchema.properties, 'phases'), false)
  }
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true)
    assert.deepEqual(hosted.find(t => t.name === tool.name), tool)
  }
  for (const { name, inputSchema } of hosted) {
    assert.ok(guide.includes('`' + name + '`'), name)
    assert.equal(inputSchema.additionalProperties, false)
    for (const key of inputSchema.required ?? []) assert.ok(Object.hasOwn(inputSchema.properties, key))
    const scoped = ![...publicNames, 'get_collection_traits', 'list_collection_nfts', 'list_creator_wallets', 'switch_creator_wallet', 'add_creator_wallet'].includes(name)
    assert.equal(Object.hasOwn(inputSchema.properties, 'walletRef'), scoped, name)
    if (name !== 'search_collections') assert.ok(!Object.hasOwn(inputSchema.properties, 'owner'))
  }
})

test('Volt filters, Core extension preparation and numbering ship together', () => {
  const hosted = new Map(json('creator-tools').tools.map(t => [t.name, t]))
  const traits = hosted.get('get_collection_traits')
  const nfts = hosted.get('list_collection_nfts')
  const extension = hosted.get('prepare_extension')
  const numbering = hosted.get('bulk_edit_metadata').inputSchema.properties.numberedNames
  // Also accept the published contract until Website's reference sync arrives.
  if (!traits && !nfts && !extension && !numbering) return
  for (const tool of [traits, nfts]) {
    assert.equal(tool.annotations.readOnlyHint, true)
    assert.deepEqual(tool.inputSchema.required, ['collectionMint'])
  }
  assert.deepEqual(Object.keys(traits.inputSchema.properties).sort(), ['collectionMint', 'start', 'traitType'])
  assert.deepEqual(Object.keys(nfts.inputSchema.properties).sort(), ['collectionMint', 'cursor', 'limit', 'traitType', 'traitValue'])
  assert.equal(nfts.inputSchema.properties.limit.maximum, 50)
  assert.equal(extension.annotations.readOnlyHint, false)
  assert.equal(extension.annotations.destructiveHint, false)
  assert.deepEqual(extension.inputSchema.required.slice().sort(), ['collectionId', 'description', 'itemName', 'name', 'order', 'symbol'])
  assert.deepEqual(extension.inputSchema.properties.order.enum, ['Random', 'Ordered'])
  assert.deepEqual(numbering.required, ['prefix', 'start'])
  assert.ok(file('docs/local-artwork.md').includes('`prepare_extension`'))
})

test('custom page drafts are management tools with separate, confirmed publication', () => {
  const hosted = json('creator-tools').tools
  for (const name of ['list_my_pages', 'inspect_page', 'inspect_artwork', 'paint_artwork', 'preview_page', 'edit_page', 'publish_page']) {
    assert.ok(!tools.some(t => t.name === name))
    const tool = hosted.find(t => t.name === name)
    assert.equal(tool.annotations.readOnlyHint, ['list_my_pages', 'inspect_page', 'inspect_artwork', 'preview_page'].includes(name))
  }
  const preview = hosted.find(t => t.name === 'preview_page').inputSchema
  assert.deepEqual(preview.required, ['pageId', 'revision'])
  assert.deepEqual(preview.properties.viewport.enum, ['both', 'desktop', 'mobile'])
  assert.deepEqual(Object.keys(preview.properties).sort(), ['pageId', 'revision', 'screen', 'viewport', 'walletRef'])
  const inspect = hosted.find(t => t.name === 'inspect_artwork').inputSchema
  const paint = hosted.find(t => t.name === 'paint_artwork').inputSchema
  assert.deepEqual(inspect.required, ['pageId', 'revision', 'blockId'])
  assert.deepEqual(paint.required, [...inspect.required, 'imageRevision', 'region', 'program'])
  assert.deepEqual(paint.properties.region, inspect.properties.region)
  assert.equal(paint.properties.program.maxLength, 18000)
  assert.ok(!Object.hasOwn(paint.properties, 'source'))
  const edit = hosted.find(t => t.name === 'edit_page').inputSchema
  assert.deepEqual(edit.required, ['pageId', 'revision'])
  assert.ok(!Object.hasOwn(edit.properties, 'confirmPublic'))
  assert.ok(!Object.hasOwn(edit.properties, 'blockTree'))
  const publish = hosted.find(t => t.name === 'publish_page')
  assert.equal(publish.annotations.destructiveHint, true)
  assert.deepEqual(publish.inputSchema.required, ['pageId', 'revision', 'confirmPublic'])
  assert.deepEqual(publish.inputSchema.properties.confirmPublic.enum, [true])
})

test('only Creator declares file inputs and supports the two artwork sources', () => {
  const { inputSchema, _meta, annotations } = json('creator-tools').tools.find(t => t.name === 'upload_artwork')
  const all = json('creator-tools').tools
  const local = all.find(t => t.name === 'prepare_upload')
  const finish = all.find(t => t.name === 'complete_upload')
  assert.deepEqual(local.inputSchema.required, ['id', 'count', 'bytes', 'manifestHash'])
  assert.deepEqual(finish.inputSchema.required, ['id'])
  assert.equal(finish.annotations.destructiveHint, false)
  assert.ok(local.inputSchema.properties.metadataHash)
  const publish = all.find(t => t.name === 'publish_draft')
  assert.equal(publish.annotations.destructiveHint, true)
  assert.deepEqual(publish.inputSchema.required, ['id', 'revision', 'confirmPublic'])
  assert.deepEqual(publish.inputSchema.properties.confirmPublic.enum, [true])
  for (const op of ['match_metadata', 'edit_metadata', 'bulk_edit_metadata', 'validate_draft']) {
    assert.ok(all.find(t => t.name === op).inputSchema.required.includes('revision'))
  }
  for (const op of ['edit_metadata', 'bulk_edit_metadata']) {
    const schema = all.find(t => t.name === op).inputSchema
    const { copies } = schema.properties
    assert.equal(copies.type, 'integer')
    assert.equal(copies.minimum, 1)
    const limit = local.inputSchema.properties.count.maximum
    assert.equal(limit, 10000)
    assert.equal(copies.maximum, limit)
    assert.equal(local.inputSchema.properties.bytes.maximum, 20 * 1024 ** 3)
    assert.equal(all.find(t => t.name === 'inspect_draft').inputSchema.properties.preview.maximum, limit - 1)
    assert.ok(!schema.required.includes('copies'))
    assert.ok(!schema.required.includes('fields'))
  }
  assert.equal(inputSchema.properties.metadata.type, 'array')
  assert.match(local.description, /local file and shell access/)
  assert.match(file('docs/local-artwork.md'), /complete_upload/)
  assert.deepEqual(_meta['openai/fileParams'], ['files'])
  assert.equal(annotations.destructiveHint, false)
  assert.deepEqual(inputSchema.required, ['id'])
  const { files, imageUrls, storage } = inputSchema.properties
  assert.equal(files.type, 'array')
  assert.deepEqual(files.items.required, ['download_url', 'file_id'])
  assert.deepEqual(Object.keys(files.items.properties).sort(), ['download_url', 'file_id', 'file_name', 'mime_type'])
  assert.equal(files.items.additionalProperties, false)
  assert.equal(imageUrls.items.type, 'string')
  assert.deepEqual(storage.enum, ['hosted', 'ipfs'])
  assert.equal(tools.some(t => t._meta?.['openai/fileParams']), false)
})

test('the contract covers only public GET paths and resolves local references', () => {
  const api = json('openapi')
  assert.deepEqual(api.servers, [{ url: 'https://launchmynft.io' }])
  assert.deepEqual(Object.keys(api.paths), ['/v1/collections', '/v1/collections/{id}', '/v1/collections/{id}/phases'])
  for (const path of Object.values(api.paths)) assert.deepEqual(Object.keys(path), ['get'])
  for (const [, name] of JSON.stringify(api).matchAll(/"#\/components\/schemas\/([^"]+)"/g)) {
    assert.ok(Object.hasOwn(api.components.schemas, name))
  }
  assert.equal(json('server-card').remotes[0].url, 'https://launchmynft.io/mcp')
})

test('filters preserve false, encode text and stop at the last partial page', () => {
  const url = collectionUrl('search_collections', { q: 'cats & dogs', soldOut: false, page: 7, limit: 30 })
  assert.equal(url.origin, 'https://launchmynft.io')
  assert.equal(url.pathname, '/v1/collections')
  assert.equal(url.searchParams.get('q'), 'cats & dogs')
  assert.equal(url.searchParams.get('soldOut'), 'false')
  assert.throws(() => collectionUrl('search_collections', { page: 8, limit: 30 }), /200/)
  assert.equal(collectionUrl('get_collection', { id: 'slug:2026' }).pathname, '/v1/collections/slug%3A2026')
  assert.equal(collectionUrl('get_sale_phases', { id: '24754' }).pathname, '/v1/collections/24754/phases')
})

test('documentation search sends one public query and returns Markdown with sources over stdio', async () => {
  const markdown = '# Search results\n\n## https://docs.launchmynft.io/guide (score: 0.9)\n\nGuide'
  const request = async (url, options) => {
    assert.equal(url.href, 'https://launchmynft.io/.well-known/search?q=launch+%26+%231%3F')
    assert.deepEqual(options.headers, { Accept: 'text/markdown' })
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    return new Response(markdown, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
  }
  const handle = createHandler((name, args) => readCollection(name, args, request))
  await handle(init)
  await handle(ready)
  const { result } = await handle(rpc(2, 'tools/call', { name: 'search_docs', arguments: { q: ' launch & #1? ' } }))
  assert.deepEqual(result.structuredContent, { markdown })
  assert.deepEqual(JSON.parse(result.content[0].text), { markdown })
  for (const response of [new Response('<html>'), new Response('Wrong page', { headers: { 'Content-Type': 'text/markdown' } })]) {
    await assert.rejects(readCollection('search_docs', { q: 'launch' }, async () => response), /Markdown|documentation/)
  }
})

test('unsupported reads, writes, path traversal and invalid parameters never call fetch', async () => {
  let calls = 0
  const request = async () => { calls++; return Response.json({}) }
  const bad = [
    ...[{}, { q: '  ' }, { q: false }, { q: 'x'.repeat(513) }, { q: 'help', walletRef: 'private' },
      { q: 'help', url: 'https://example.org' }].map(args => ['search_docs', args]),
    ['list_my_collections', {}], ['withdraw', {}], ['get_collection', {}],
    ...['', '.', '..', 'a/b', '../api', '%2f', 'https://example.org', 'a?b', 'a#x', 'x'.repeat(81)].map(id => ['get_collection', { id }]),
    ...[null, [], { ownerKey: 'x' }, { limit: 51 }, { page: 0 }, { soldOut: 'false' }, { chain: 'unknown' },
      { sort: 'unknown' }, { q: 'x'.repeat(101) }, JSON.parse('{"__proto__":true}')].map(args => ['search_collections', args])
  ]
  for (const [name, args] of bad) await assert.rejects(readCollection(name, args, request), TypeError)
  assert.equal(calls, 0)
})

test('REST uses no authorization, refuses redirects and reports HTTP problems', async () => {
  const data = await readCollection('get_collection', { id: '24754' }, async (url, options) => {
    assert.equal(url.href, 'https://launchmynft.io/v1/collections/24754')
    assert.equal(options.redirect, 'error')
    assert.deepEqual(Object.keys(options.headers), ['Accept'])
    return Response.json({ name: 'Example' })
  })
  assert.equal(data.name, 'Example')
  for (const [status, message] of [[429, /Rate limited/], [404, /HTTP 404/], [503, /HTTP 503/]]) {
    await assert.rejects(readCollection('search_collections', {}, async () => new Response('', { status })), message)
  }
})

test('the HTTP client initializes, lists, calls and handles tool errors', async () => {
  const messages = []
  const client = await connectPublic(async (url, options) => {
    const { id, method, params } = JSON.parse(options.body)
    messages.push(method)
    assert.equal(url, 'https://launchmynft.io/mcp')
    assert.equal(options.redirect, 'error')
    assert.ok(!options.headers.Authorization)
    const reply = result => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion })
    assert.equal(options.headers['MCP-Protocol-Version'], '2025-11-25')
    if (method === 'notifications/initialized') {
      assert.equal(id, undefined)
      return new Response(null, { status: 202 })
    }
    if (method === 'tools/list') return reply({ tools })
    if (params.name === 'search_docs') return reply({ structuredContent: { markdown: '# Search results' } })
    assert.equal(params.name, 'get_collection')
    if (params.arguments.id === 'missing') return reply({ isError: true, content: [{ type: 'text', text: 'Missing page' }] })
    return reply({ structuredContent: { id: params.arguments.id } })
  })
  assert.deepEqual((await client.listTools()).tools, tools)
  assert.deepEqual(await client.call('get_collection', { id: '24754' }), { id: '24754' })
  await assert.rejects(client.call('get_collection', { id: 'missing' }), /Missing page/)
  assert.deepEqual(await client.call('search_docs', { q: 'phases' }), { markdown: '# Search results' })
  await assert.rejects(client.call('search_docs', { q: 'phases', walletRef: 'private' }), /Unexpected/)
  await assert.rejects(client.call('withdraw'), /Unknown/)
  assert.deepEqual(messages, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'tools/call', 'tools/call'])
})

test('mismatched IDs and protocol versions fail closed', async () => {
  await assert.rejects(connectPublic(async () => Response.json({ jsonrpc: '2.0', id: 99, result: {} })), /Unexpected/)
  await assert.rejects(connectPublic(async () => Response.json({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 'wrong' } })), /Unsupported/)
})

test('the local handler gates reads until initialized and returns both result forms', async () => {
  const data = { name: 'Sample\nCollection' }
  const handle = createHandler(async (name, args) => {
    if (!args?.id) throw new TypeError('Missing id.')
    assert.equal(name, 'get_collection')
    return data
  })
  assert.equal((await handle(rpc(0, 'tools/list'))).error.code, -32002)
  assert.equal((await handle(init)).result.protocolVersion, '2025-11-25')
  assert.equal(await handle(ready), undefined)
  const ok = await handle(rpc(2, 'tools/call', { name: 'get_collection', arguments: { id: 'abc' } }))
  assert.deepEqual(ok.result.structuredContent, data)
  assert.deepEqual(JSON.parse(ok.result.content[0].text), data)
  assert.ok((await handle(rpc(3, 'tools/call', { name: 'get_collection' }))).result.isError)
  assert.equal((await handle(rpc(4, 'tools/call', { name: 'get_phase_allowlists' }))).error.code, -32602)
})

test('stdio process emits one JSON reply per request and none for notifications', () => {
  const input = ['{', ...[init, ready, rpc(2, 'tools/list'), rpc(3, 'ping'), rpc(4, 'tools/call', { name: 'withdraw' })].map(x => JSON.stringify(x))]
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('../src/stdio.mjs', import.meta.url))], {
    input: input.join('\n') + '\n', encoding: 'utf8', timeout: 5000
  })
  assert.equal(child.status, 0, child.stderr)
  const result = child.stdout.trim().split('\n').map(x => JSON.parse(x))
  assert.deepEqual(result.map(x => x.id), [null, 1, 2, 3, 4])
  assert.equal(result[0].error.code, -32700)
  assert.deepEqual(result[2].result.tools, tools)
  assert.deepEqual(result[3].result, {})
  assert.equal(result[4].error.code, -32602)
})

test('the connector tables and tool reference match the snapshots', () => {
  const reference = file('docs/tools.md')
  assert.ok(reference.includes('Wait for private staging before transferring any files.'))
  assert.ok(reference.includes('> ' + json('optional-tools').standardDescriptions.request_upload))
  const script = fileURLToPath(new URL('../scripts/build-reference.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

test('Creator supports staged direct mints and the original manual add_nft link', () => {
  const add = JSON.parse(file('schemas/creator-tools.json')).tools.find(t => t.name === 'add_nft')
  assert.deepEqual(add.inputSchema.required, ['collectionId'])
  const draft = add.inputSchema.properties.draft
  assert.deepEqual([...draft.required].sort(), ['description', 'itemName', 'symbol'])
  assert.equal(draft.additionalProperties, false)
  assert.match(file('docs/creator.md'), /directMint\.confirmed/)
  assert.match(file('docs/local-artwork.md'), /directMint\.ownerLink/)
})
