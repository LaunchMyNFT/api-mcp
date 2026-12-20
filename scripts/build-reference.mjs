// Render only the reference and marked sections. The integration guides are maintained by hand.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const read = file => readFileSync(new URL(file, root), 'utf8')
const snapshot = name => JSON.parse(read(`schemas/${name}.json`))
const { tools: hosted } = snapshot('creator-tools')
const { tools: publicTools } = snapshot('public-tools')
const { tools: optional, standardDescriptions } = snapshot('optional-tools')
const publicNames = new Set(publicTools.map(t => t.name))
const names = new Set(hosted.map(t => t.name))
assert.equal(names.size, hosted.length)
assert.equal(new Set(optional).size, optional.length)
for (const tool of publicTools) assert.deepEqual(hosted.find(t => t.name === tool.name), tool)
for (const name of [...optional, ...Object.keys(standardDescriptions)]) {
  assert.ok(names.has(name) && !publicNames.has(name), 'Unexpected Creator tool ' + name)
}
for (const name of optional) assert.ok(!Object.hasOwn(standardDescriptions, name))

const standard = hosted.filter(t => !optional.includes(t.name))
const cell = value => value.replaceAll('|', '\\|').replaceAll('<', '&lt;').replace(/\s+/g, ' ')
function table(tools, heading) {
  return [
    `| ${heading} | What it does |`, '| --- | --- |',
    ...tools.map(t => `| \`${t.name}\` | ${cell(t.description)} |`)
  ].join('\n')
}
const summary = `| Connector | Server URL | Access |
| --- | --- | --- |
| [LaunchMyNFT](#connect-an-mcp-client) | \`https://launchmynft.io/mcp\` | ${publicTools.length} public, read-only tools. No sign-in |
| [LaunchMyNFT Creator](docs/creator.md) | \`https://launchmynft.io/mcp/agent\` | ${standard.length} standard tools and ${optional.length} optional tools. Wallet sign-in required |`

const publicTable = table(publicTools, 'Public tool')
const reference = [
  '# MCP tool reference',
  'Generated from the [interface snapshots](../schemas/README.md). Use `tools/list` on your connection to check availability. See [Creator setup and permissions](creator.md) before making changes.',
  '**Before transferring artwork**, check that `inspect_draft` and `publish_draft` are available. If either is missing, wait. Older versions may publish immediately. See [artwork preparation](creator.md#prepare-artwork-for-a-new-collection).',
  '## Public tools',
  'These reads are available on both connectors. The public endpoint requires no sign-in.',
  publicTable,
  '## Standard Creator tools',
  `Creator includes ${standard.length} standard tools counting the public reads. The descriptions below apply with private staging enabled.`,
  table(standard.filter(t => !publicNames.has(t.name)), 'Creator tool'),
  '## Optional Creator tools',
  `The following ${optional.length} tools require private staging. See [local uploads](local-artwork.md) for the file transfer workflow.`,
  table(hosted.filter(t => optional.includes(t.name)), 'Optional tool'),
  '## Server descriptions without private staging',
  'These quotes help identify the connected version. Wait for private staging before transferring any files.',
  ...Object.entries(standardDescriptions).map(([name, description]) =>
    `\`${name}\`\n\n> ${cell(description)}`)
].join('\n\n') + '\n'

let readme = read('README.md')
for (const [name, body] of [['connectors', summary], ['public-tools', publicTable]]) {
  const start = `<!-- generated:${name} -->`
  const end = `<!-- /generated:${name} -->`
  const a = readme.indexOf(start)
  const b = readme.indexOf(end)
  assert.ok(a >= 0 && b > a && a === readme.lastIndexOf(start) && b === readme.lastIndexOf(end),
    'Check README markers for ' + name)
  readme = readme.slice(0, a + start.length) + '\n\n' + body + '\n\n' + readme.slice(b)
}
const [mode, extra] = process.argv.slice(2)
assert.ok(['--check', '--write'].includes(mode) && !extra, 'Use --check or --write')
for (const [file, text] of [['README.md', readme], ['docs/tools.md', reference]]) {
  if (mode === '--write') writeFileSync(new URL(file, root), text)
  else assert.ok(read(file) === text, `Run node scripts/build-reference.mjs --write to update ${file}`)
}
