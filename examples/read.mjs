import { readCollection } from '../src/collections.mjs'

const [name, json = '{}'] = process.argv.slice(2)
try {
  const result = await readCollection(name ?? 'search_collections', name ? JSON.parse(json) : { chain: 'Solana', limit: 3 })
  console.log(JSON.stringify(result, null, 2))
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
