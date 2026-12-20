# Development and verification

Use Node.js 22 or later from the repository root. No installation, wallet, access token or environment file is needed.

## Test offline

```sh
node --test test/*.test.mjs
```

The tests run without a network connection. They check that both endpoints describe the same public tools, every hosted tool appears in the creator guide, read arguments stay on the expected origin, the HTTP client negotiates its protocol version, and the local server answers newline-delimited JSON-RPC over stdio.

## Refresh the reference

After a snapshot update run `node scripts/build-reference.mjs --write`. This rebuilds the marked README tables and [tool reference](tools.md). Check them with `node scripts/build-reference.mjs --check`. Review permission changes, guide examples and adapter support separately. The registry manifest and publication workflow remain manual.

## Compare with the public service

```sh
node scripts/check-live.mjs
```

This optional check reads the public OpenAPI document and server card, lists the public MCP tools and performs four read operations over each transport. It prints check results without dumping response bodies. Pass a different public Solana collection ID or short number as the first argument if the example collection becomes unavailable.

The creator endpoint is outside this check. Maintainers with access can compare the `tools` array from an authenticated `tools/list` with [creator-tools.json](../schemas/creator-tools.json). Save only the tool definitions. Keep headers, tokens, app links, responses containing wallet data and account records out of patches and logs.

## How the pieces fit

- [collections.mjs](../src/collections.mjs) maps known names to fixed public paths and validates their arguments against the bundled public schemas.
- [remote.mjs](../src/remote.mjs) calls the LaunchMyNFT remote server. It uses the [2025-11-25 lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) and expects the single JSON responses provided by this endpoint.
- [stdio.mjs](../src/stdio.mjs) exposes those public reads locally. It uses the [stdio transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports), supports initialization for protocol versions 2025-11-25, 2025-06-18 and 2025-03-26, and writes only protocol messages to stdout.

If a schema comparison fails, check the upstream change before updating a snapshot. Review new arguments, permissions and examples. A new creator operation never belongs in the public adapter just because it appears in a discovery response.

## Publish the public MCP listing

The [registry manifest](../server.json) lists only the hosted, read-only URL. Its registry name uses the GitHub organization namespace. The server itself identifies as `io.launchmynft/collections` on the wire. The Creator connector and local adapter are outside this listing.

1. Check that the public repository is `LaunchMyNFT/api-mcp`, that `main` contains the reviewed manifest and that both checks above pass. For an update, choose a new manifest version.
2. In GitHub Actions, select **Publish public MCP listing** and run it on `main`. This publishes the listing immediately. Pushing commits does not publish it.
3. Check the [registry entry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.LaunchMyNFT%2Fcollections/versions/latest) for the expected version and URL.

The [manual workflow](../.github/workflows/publish-mcp.yml) validates the public manifest at the selected commit, then uses [GitHub Actions OIDC](https://modelcontextprotocol.io/registry/github-actions) for a short-lived publishing credential. It needs no saved token or wallet. It does not deploy the server.
