# Interface snapshots

| File | Source | Purpose |
| --- | --- | --- |
| [openapi.json](openapi.json) | [Public REST contract](https://launchmynft.io/openapi.json) | OpenAPI 3.1 paths and response models. Example response bodies are omitted to keep real collection records out of the repository |
| [server-card.json](server-card.json) | [Public server card](https://launchmynft.io/mcp/server-card) | Public endpoint and supported protocol versions. The optional landing page URL is omitted |
| [public-tools.json](public-tools.json) | [LaunchMyNFT](https://launchmynft.io/mcp) · `tools/list` | Public reads, with their descriptions, annotations and argument schemas |
| [creator-tools.json](creator-tools.json) | [LaunchMyNFT Creator](https://launchmynft.io/mcp/agent) · server tool definitions | All hosted tools, including public reads and optional tools. The list describes capabilities subject to sign-in and permissions |
| [optional-tools.json](optional-tools.json) | Creator with and without private staging | Additional tool names and any descriptions that differ when staging is disabled |

The public and Creator snapshots contain the `tools` array without a transport envelope. They contain no tokens, session data or execution code. The local adapter reads only the public schema.

Use [the verification instructions](../docs/development.md) to compare the public snapshots with the service. Clients should discover the current tool list on connection. Available tools can change independently of this repository.
