# Stonly Extension Developer Guide

This document is for maintainers working on the Stonly Cognigy extension. Keep `README.md` user-facing; put implementation notes, release workflow and troubleshooting here.

## Package Boundary

This package is the combined Stonly workflow-node and Knowledge Connector extension. It owns:

- Stonly Cognigy nodes under `src/nodes`.
- The Stonly Knowledge Connector under `src/knowledge-connectors`.
- The `stonly-api-key` connection schema under `src/connections`.
- Shared node, storage, validation, text, step, language and API helpers under `src/lib`.
- Package-local build scripts, metadata, icon, README and developer docs.

Customer names, logos, guide IDs and folder IDs never belong in this package. Use synthetic values in tests and docs.

The package name `stonly`, node types, connector type, connection type and field keys are stored in Cognigy projects. Changing one breaks existing installs. `scripts/smoke.js` pins them.

## HTTP And Node Behavior

`src/lib/stonlyClient.ts` is the only place that sends requests.

- The base URL comes from the region. Never add a configurable base URL: the API key must only go to the two Stonly hosts. Redirects are disabled.
- The client only sends GET requests. Writing to Stonly is outside this package.
- Each node has one 18-second deadline, which leaves a margin for [Cognigy's runtime limits](https://docs.cognigy.com/ai/for-developers/extensions#limitations). A single request takes at most 15 seconds (default 8).
- Responses are limited to 8 MiB for nodes and 32 MiB for the connector.
- `parseGuideList` and `parseGuideExport` validate every body. A sign-in page or error object must never pass for an empty folder.
- `serializeStonlyError` keeps a bounded message and the status. Never copy raw HTTP errors, headers, URLs or bodies.

Nodes use `createStonlyRequestNode` from `src/lib/nodeFactory.ts`: validate the storage path, build the request, send it, validate the body, check the 60 KiB limit, store the result or a structured error. Storage exceptions are not caught, so they cannot be mistaken for a Stonly error.

## Knowledge Connector

### Scope and cleanup

- `externalIdentifier` is `stonly:knowledge:v1:<digest of region, team, folder>:guide:<guideId>`. Cleanup only matches this prefix. Never infer ownership from a source name.
- Filters are not part of the scope, unlike in the TOPdesk connector. Changing a filter or the exclusion list must update the same sources. The consequence: two connectors for the same folder in one store would compete, so use one connector per folder.
- Listing stops at the end of the folder or once one guide past `maxGuides` is found. Repeated IDs, oversized pages and an empty page that claims more results fail the run before any change.
- Stale sources are removed only after a complete listing. A guide that was listed but failed to export still exists in Stonly, so its source is kept.
- Guides without any text step are removed.

### Excluding guides

`excludeGuideIds` exists because a guide with 160+ steps uses a disproportionate share of the organization's Knowledge Chunk quota. Maintain these rules:

- Filter before the `maxGuides` cap and before export.
- Remove an earlier import even when the listing was capped or another guide failed. The user named the guide, so no further proof is needed.
- Remove nothing when listing fails.

### Change detection

Stonly does not return a reliable modification date in the guide list. The hash covers the source name, description, tags, ordered chunk text and metadata, and `TRANSFORMATION_VERSION`. Increase that version when the code produces different chunks for the same guide in a way the hash cannot see.

[upsertKnowledgeSource](https://docs.cognigy.com/ai/for-developers/knowledge-connector/upsertKnowledgeSource) stores the hash before the chunks are created. When a chunk fails, the incomplete source is therefore deleted. Otherwise the next run would report it as unchanged and never complete it.

### Language

`/guide/export` returns 404 `Language not found` for a language the guide does not offer. The Stonly spec says that omitting the parameter selects the default, but a production guide with known languages still returned that 404. `resolveGuideLanguage` therefore always sends one of the guide's own `entityLanguages`, and only omits the parameter when they are unknown. Export errors include the requested, sent and available languages.

### Chunks and metadata

- Cognigy rejects chunks over 2000 characters with the generic message `Error while creating chunk in source with id ...`. The limit is undocumented and was found from failed production imports. Do not raise `MAX_CHUNK_CHARACTERS`.
- Oversized metadata fails the same way. `capJsonArray` limits the three JSON fields to 2000 characters and sets a `*Truncated` flag.
- Chunk errors are extended with the step, text length and metadata lengths, because Cognigy's message has no detail.
- Emoji are stripped as a precaution. They were present in some rejected chunks, but size was the confirmed cause.
- Each `regular` step is chunked separately. Joining steps in export order would make separate branches read as one procedure.
- Only `regular` steps hold body text. Other types reuse `content` for IDs or configuration. Verify the meaning of `content` before adding a type to `TEXTUAL_STEP_TYPES`.

### Descriptor rules

- Use plain string labels and descriptions, and keep descriptions at 180 characters or fewer. Cognigy rejected an upload with a 243-character description.
- Do not add custom `sections` or `form` metadata to the connector.
- Give every connector `select` option a non-empty value. An empty value crashes the Add Knowledge page, which then stays blank (seen on Cognigy 2026.25). The browser console only shows React error 525, which hides the real cause.
- Connection fields only support `fieldName`: no dropdown, label or tooltip. `normalizeRegion` reports the allowed values instead.

## New Developer Setup

```bash
cd stonly-extension
npm ci
npm run build
```

Use Node.js 22.14 or newer in the 22 LTS line. The build runs `transpile -> ESLint -> smoke -> node:test -> zip`. Tests are offline, with a mocked Axios adapter and synthetic data:

- `scripts/smoke.js`: registration, stable keys, descriptor rules and helpers.
- `scripts/client.test.cjs`: transport, credential isolation, errors, nodes and storage.
- `scripts/knowledge.test.cjs`: exclusion, cleanup, paging, change detection and failure handling. The `R` tests pin defects from the former separate package.

## Adding Or Changing Nodes

1. Add or update the node under `src/nodes/<area>/` with `createStonlyRequestNode`.
2. Supply `parseResponse` to validate the body.
3. Store results under the `stonly.` namespace by default.
4. Register the node in `src/module.ts` and cover it in `scripts/`.
5. Run `npm run build`.
6. Update `README.md` for user-facing changes and add a Version Log entry.

## Build And Package Workflow

```bash
npm run build
tar tzf stonly.tar.gz
npm run zip:source
```

`stonly.tar.gz` is the upload artifact. It contains `build/*`, `package.json`, `package-lock.json`, `README.md` and `icon.png`. The source ZIP adds `DEVELOPMENT.md`, `scripts`, `src`, `tsconfig.json` and `eslint.config.cjs`.

Remove `build/` before a release build, so deleted source files do not end up in the artifact. Before sharing, run `scripts/security-scan.sh` from the repository root and search for customer names.

## Manual Acceptance Testing

Local checks never call Stonly. Use a real API key, a test folder and a disposable Knowledge Store.

- List guides with and without filters, and page with `existsNext`.
- Export a small guide, a guide over 60 KiB and an unknown guide ID.
- Use a wrong API key and confirm a structured error.
- Run the connector, then run it again and confirm that no chunks change.
- Edit one guide and confirm that only its source changes.
- Switch `Internal Guides` and confirm that `visibility` changes in the chunks.
- Add an imported guide to `Exclude Guide IDs` and confirm that its source is removed. Remove the ID and confirm that the guide returns.
- Set `Maximum Guides` below the folder size and confirm that other sources stay.
- Move a guide out of the folder and confirm that its source is removed.
- Confirm that the last list page contains `existsNext: false`. The connector rejects a list without it.

## Troubleshooting

- **401 or 403:** check the API key, its team access and the region.
- **`Language not found`:** for the node, set a language the guide offers. For the connector, read the languages in the error message.
- **`Error while creating chunk`:** check the text and metadata lengths in the error message.
- **`Invalid Stonly guide list response`:** Stonly or a proxy returned something other than a guide list. Nothing was changed.
- **Duplicate guides in search results:** two connectors or an old extension import the same folder.
- **Node missing in Cognigy:** check its registration in `src/module.ts`, rebuild and upload again.
