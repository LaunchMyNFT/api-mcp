import { collectionUrl } from './collections.mjs'

// LaunchMyNFT's public HTTP endpoint returns one JSON answer per request.
// No creator credentials or session IDs are required.
export async function connectPublic(request = fetch) {
  const version = '2025-11-25'
  let sequence = 0
  async function send(method, params, notify = false) {
    const id = notify ? undefined : ++sequence
    const response = await request('https://launchmynft.io/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(method === 'initialize' ? {} : { 'MCP-Protocol-Version': version })
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
    })
    if (!response.ok) throw new Error(`MCP request failed (HTTP ${response.status}).`)
    if (notify) return
    const reply = await response.json()
    if (reply?.jsonrpc !== '2.0' || reply.id !== id) throw new Error('Unexpected MCP reply.')
    if (reply.error) throw new Error(reply.error.message)
    if (!reply.result) throw new Error('Missing MCP result.')
    return reply.result
  }
  const server = await send('initialize', {
    protocolVersion: version, capabilities: {},
    clientInfo: { name: 'launchmynft-collections-example', version: '0.1.0' }
  })
  if (server.protocolVersion !== version) throw new Error('Unsupported MCP protocol version.')
  await send('notifications/initialized', {}, true)

  return {
    listTools: () => send('tools/list', {}),
    async call(name, args = {}) {
      collectionUrl(name, args) // Validate the same three operations as the REST client.
      const result = await send('tools/call', { name, arguments: args })
      if (result.isError) throw new Error(result.content?.[0]?.text || 'The tool failed.')
      if (!result.structuredContent) throw new Error('Missing collection data.')
      return result.structuredContent
    }
  }
}
