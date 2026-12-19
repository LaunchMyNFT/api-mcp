import { connectPublic } from '../src/remote.mjs'

try {
  const client = await connectPublic()
  const [name, json = '{}'] = process.argv.slice(2)
  const result = name ? await client.call(name, JSON.parse(json)) : await client.listTools()
  console.log(JSON.stringify(result, null, 2))
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
