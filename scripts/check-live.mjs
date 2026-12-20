// An opt-in contract check against public endpoints only. No creator calls.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { connectPublic } from '../src/remote.mjs'
import { readCollection, tools } from '../src/collections.mjs'

async function checkSchema(path, file, transform = value => value) {
  const response = await fetch('https://launchmynft.io' + path, {
    redirect: 'error', signal: AbortSignal.timeout(15000)
  })
  assert.equal(response.status, 200)
  const saved = JSON.parse(readFileSync(new URL('../schemas/' + file, import.meta.url), 'utf8'))
  assert.ok(isDeepStrictEqual(saved, transform(await response.json())), `Review changes to ${file}.`)
}

await checkSchema('/openapi.json', 'openapi.json', api => {
  // Keep the contract and omit real collection payloads from this repository.
  for (const path of Object.values(api.paths)) {
    for (const response of Object.values(path.get.responses)) {
      for (const media of Object.values(response.content ?? {})) {
        delete media.example
        delete media.examples
      }
    }
  }
  return api
})
await checkSchema('/mcp/server-card', 'server-card.json', ({ websiteUrl, ...card }) => {
  // The snapshot tracks the connector itself. The site's landing page can move.
  assert.equal(new URL(websiteUrl).origin, 'https://launchmynft.io')
  return card
})
const mcp = await connectPublic()
assert.deepEqual((await mcp.listTools()).tools, tools)
console.log('The public OpenAPI schema, server card and MCP tools match.')

const id = process.argv[2] || '24754'
for (const [transport, call] of [['REST', readCollection], ['MCP', mcp.call]]) {
  const list = await call('search_collections', { chain: 'Solana', limit: 1 })
  assert.ok(Array.isArray(list.data) && list.data.length <= 1)
  const collection = await call('get_collection', { id })
  assert.equal(collection.chain, 'Solana')
  const sale = await call('get_sale_phases', { id })
  assert.ok(collection.id && collection.id === sale.collectionId && Array.isArray(sale.phases))
  const docs = await call('search_docs', { q: 'How do I add a sale phase?' })
  assert.match(docs.markdown, /^# Search results\n\n## https:\/\/docs\.launchmynft\.io\//)
  console.log(`${transport} search, collection, phases and documentation passed.`)
}
