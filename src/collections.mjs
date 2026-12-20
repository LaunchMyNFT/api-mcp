import { readFileSync } from 'node:fs'

const spec = new URL('../schemas/public-tools.json', import.meta.url)
export const { tools } = JSON.parse(readFileSync(spec, 'utf8'))
const base = 'https://launchmynft.io/v1/collections'

// Only these public reads are mapped. Never accept arbitrary paths,
// remote hosts, tokens, wallet keys or a creator tool name.
export function collectionUrl(name, args = {}) {
  const tool = tools.find(tool => tool.name === name)
  if (!tool || !['search_collections', 'get_collection', 'get_sale_phases', 'search_docs'].includes(name)) {
    throw new TypeError('Unknown public tool.')
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError('Expected a JSON object of tool arguments.')
  }
  const { properties, required = [] } = tool.inputSchema
  for (const key of required) {
    if (!Object.hasOwn(args, key)) throw new TypeError(`Missing ${key}.`)
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) throw new TypeError('Unexpected argument.')
    const rule = properties[key]
    const valid = rule.type === 'integer'
      ? Number.isSafeInteger(value) && value >= rule.minimum && (rule.maximum === undefined || value <= rule.maximum)
      : typeof value === rule.type
    if (!valid || (rule.enum && !rule.enum.includes(value)) ||
        (rule.maxLength && value.length > rule.maxLength)) throw new TypeError(`Invalid ${key}.`)
  }

  if (name === 'search_docs') {
    if (!args.q.trim()) throw new TypeError('Invalid q.')
    const url = new URL('https://launchmynft.io/.well-known/search')
    url.searchParams.set('q', args.q.trim())
    return url
  }

  if (name === 'search_collections') {
    if ((args.page ?? 1) > Math.ceil(200 / (args.limit ?? 20))) {
      throw new TypeError('Narrow the query to stay within 200 results.')
    }
    const url = new URL(base)
    for (const [key, value] of Object.entries(args)) url.searchParams.set(key, String(value))
    return url
  }

  const id = args.id.replace(/^slug:/, '')
  if (!/^[\w.-]+$/.test(id) || id === '.' || id === '..') throw new TypeError('Invalid collection ID.')
  const suffix = name === 'get_sale_phases' ? '/phases' : ''
  return new URL(`${base}/${encodeURIComponent(args.id)}${suffix}`)
}

export async function readCollection(name, args = {}, request = fetch) {
  const docs = name === 'search_docs'
  const response = await request(collectionUrl(name, args), {
    headers: { Accept: docs ? 'text/markdown' : 'application/json, application/problem+json' },
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(15000)
  })
  if (!response.ok) {
    if (response.status === 429) throw new Error('Rate limited. Wait before retrying.')
    throw new Error(`Public request failed (HTTP ${response.status}).`)
  }
  if (docs) {
    if (!/^text\/markdown(?:;|$)/i.test(response.headers.get('content-type') || '')) throw new Error('Expected Markdown search results.')
    const markdown = await response.text()
    if (!markdown.startsWith('# Search results\n') || markdown.length > 21000) throw new Error('Invalid documentation response.')
    return { markdown }
  }
  const data = await response.json()
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid collection response.')
  return data
}
