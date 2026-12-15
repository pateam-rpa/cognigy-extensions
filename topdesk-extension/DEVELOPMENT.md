# TOPdesk Extension Developer Guide

This document is for maintainers working on the TOPdesk Cognigy extension. Keep `README.md` user-facing; put implementation notes, release workflow and troubleshooting here.

## Package Boundary

This package is the TOPdesk combined workflow-node and Knowledge Connector extension. The public configuration and response contracts are in `README.md`.

The package owns:

- TOPdesk Cognigy nodes under `src/nodes`.
- The TOPdesk Knowledge Connector under `src/knowledge-connectors`.
- The `topdesk-basic` connection schema under `src/connections`.
- Shared node, storage, validation, FIQL, text and API helpers under `src/lib`.
- Package-local build scripts, metadata, icon, README and developer docs.

Customer-specific values (classification names, operator groups, hosts, context paths) never belong in this package. Set them in the customer's Cognigy flow.

## Runtime Shape

The entry point is `src/module.ts`. It registers:

- incident nodes: create, get, search, update, add action, progress trail
- attachment nodes: list, upload
- lookup nodes for classifications, operator groups, operators and callers
- the Trigger Action Sequence and Check Connection nodes
- the `topdeskKnowledgeConnector` Knowledge Connector
- the `topdesk-basic` connection
- extension label `TOPdesk`

Most nodes use `createTopdeskRequestNode` from `src/lib/nodeFactory.ts`. It standardizes:

- the Cognigy connection field
- storage fields and the storage section
- validated storage paths and HTTP execution through `topdeskRequestWithStatus`
- an optional `transformResult` (for example lists stored as `{ items, count }`)
- structured error storage through `serializeTopdeskError`

Nodes with child branches (Create, Get, Search, Check Connection) use `createNodeDescriptor` directly and declare their children in `dependencies.children`. They prepare and size-check the result, select the branch, then store it. A storage exception must never lead to a second HTTP call or a different success branch. Keep error handling for transport and storage separate.

Request flow:

```text
Cognigy node function
-> validate path and set deadline before any provider requests
-> buildRequest(config)
-> topdeskRequestWithStatus(connection, request)
-> check endpoint-specific status and body
-> prepare the result and select a child branch where applicable
-> persist and update the live dotted key
```

## HTTP and workflow behavior

- Normalize the host to an HTTPS origin. Use absolute paths from `TAS_API` or `KNOWLEDGE_API`. Disable redirects. Credentials belong only on the configured TOPdesk API client.
- For workflow nodes, pass the same absolute deadline into every request. Use the smaller of the remaining budget and the configured timeout, with cancellation. Stop before dispatch if less than one second remains. The 18-second budget leaves a margin for [Cognigy’s default runtime limits](https://docs.cognigy.com/ai/for-developers/extensions#limitations).
- Validate response bodies against the relevant [Incident API contract](https://developers.topdesk.com/swagger/incident_specification_4.2.10.yaml). A 204 can represent an empty list where documented. A 206 requires a populated page. Check identity before projecting Get results locally. Preserve the documented 201 response for PATCH by number.
- Create accepts a 201 with a non-empty ID or number. A successful dry run deliberately selects On Created with `created: false`. Use `externalNumber` to reconcile uncertain writes. The only fallback fixture is a single 400 message `No caller found for callerLookup` without an error code. Do not retry unrecognized or ambiguous matches. Add any verified tenant-specific mapping with tests.
- Use the FIQL helper to quote values and group OR clauses. Only trusted flow authors should supply raw FIQL. Maintain the partial-incident inheritance rules in the shared builder.
- Store at most 60 KiB of serialized JSON. Keep large write receipts compact and reject oversized read results. Persist bounded messages, status and safe error codes. Never copy raw HTTP errors, credentials, response bodies or signed file URLs into diagnostic records.
- Configure exact destinations on the connection. For URL uploads, enforce origin checks before fetching, bind custom headers to one fixed origin, use the direct HTTPS agent with checked DNS results and disable redirects. Reject oversize Base64 before decoding. Keep files in memory.
- Use placeholder values only. Flow-specific configuration never belongs in the extension. Administrative and destructive incident operations are outside this package.

## Knowledge Connector

1. Use a separate Knowledge Store for each TOPdesk origin and audience. Reject conflicting versioned sources returned by Cognigy. The SDK supplies this connector's prior sources only. A dedicated store is necessary to isolate other importers. Scope identifiers contain a digest of the normalized origin, audience and filter digest. Keep IDs stable across changes to formatting, comments and chunk size.
2. Select at most one parent filter. Use parent ID for [folder-based tenants](https://developers.topdesk.com/swagger/knowledge-base_after_explorer_migration.json) and optionally parent number [before migration](https://developers.topdesk.com/swagger/knowledge-base_before_explorer_migration.json). List requests and cap probes use the TOPdesk list media type, detail requests use the single-item media type.
3. Validate each page and its IDs before importing. A full page, a continuation or a 206 requires checking the next offset. At the maximum, probe for one more item. Skip deletion for a truncated run. A complete, explicit empty list authorizes scoped cleanup.
4. Verify actual visibility before importing. SSP items must be unrestricted and currently visible. Require real UTC boundaries for timed items and a true public flag in public mode. Request internal comments only in operator mode when explicitly enabled. Check detail identity, content and visibility again on fallback.
5. Hash the ordered chunks, metadata, source name, description, tags and transformation version with SHA-256. A null result from [upsertKnowledgeSource](https://docs.cognigy.com/ai/for-developers/knowledge-connector/upsertKnowledgeSource) means unchanged. Invalid numeric entities become Unicode replacement characters and set a metadata flag.
6. Only delete matching stale identifiers after a complete import. Earlier upserts are not transactional. Never infer ownership of manual sources, older ID formats or other filter scopes. When changing filters, use a fresh store or review remaining sources before enabling retrieval.

## New Developer Setup

```bash
cd topdesk-extension
npm ci
npm run build
```

The build runs `transpile -> ESLint -> smoke -> node:test -> zip`. The smoke test (`scripts/smoke.js`) loads `build/module.js` and mocks axios. It covers:

- Registration, child branches and descriptor shape.
- The absence of customer-specific defaults.
- Host normalization and FIQL escaping.
- Create Incident payloads, operator group lookup, caller fallback and dry run.
- Error serialization without credential leaks.
- Storage writes.
- Webhook path validation.
- Knowledge Connector pagination, the cap probe, unchanged-source handling, scoped cleanup and failure behaviour.

Use Node.js 22.14 or newer in the 22 LTS line. Run `npm test` after compilation for the five mocked regression suites. The review suite preserves the original 22 acceptance checks. Additional suites cover the client, incidents, knowledge synchronization and download destinations. Keep tests offline with synthetic input and mocked adapters.

The pressure cases interleave 128 incident executions, 64 attachment uploads and 64 webhook calls. A separate fake-clock test checks 32 late downloads. The connector exercises exact and over-limit imports with 1,000 and 1,001 articles. These tests check ordering, isolation and cleanup. Use a disposable hosted flow for integration checks. They do not measure platform throughput.

## Adding Or Changing Nodes

1. Add or update the node file under `src/nodes/<area>/`.
2. Prefer `createTopdeskRequestNode` for ordinary requests.
3. Use the shared validation, JSON and FIQL helpers.
4. Store results under the `topdesk.` namespace by default.
5. Register the node in `src/module.ts`.
6. Extend `scripts/smoke.js`.
7. Run `npm run build`.
8. Update `README.md` for user-facing changes and add a Version Log entry.

## Build And Package Workflow

```bash
npm run build
tar tzf topdesk.tar.gz
npm run zip:source
```

`topdesk.tar.gz` is the upload artifact. It contains `build/*`, `package.json`, `package-lock.json`, `README.md` and `icon.png`. The source ZIP adds `DEVELOPMENT.md`, `scripts`, `src`, `tsconfig.json` and `eslint.config.cjs`, and leaves out `node_modules`, `build` and older artifacts.

Before sharing or committing, run the repository security scan (`scripts/security-scan.sh` at the repo root) and a customer-name sweep.

## Manual Acceptance Testing

Local checks never call TOPdesk. For hosted acceptance, use a dedicated test tenant, disposable Knowledge Stores and a fresh connection.

- Check Connection returns the TOPdesk API version.
- Run the lookups and pick real classification names.
- Create an incident with a known caller, with an unknown email (fallback), with an unknown operator group (clear error) and with dry run.
- Get the incident by number and by ID; get a missing number (On Not Found).
- Search by caller email; search with no matches (On Not Found).
- Update the priority and the operator group; add a visible action and an invisible one; list the progress trail.
- Upload an attachment from a URL and from base64; list the attachments.
- Run the Knowledge Connector in SSP mode with a small `Maximum Items`, then again without changes (no new chunks), then after editing one item (only that item is re-imported).
- Use a wrong application token and confirm a structured 401 error is stored. Verify real caller error codes before enabling fallback.
- Create and search a partial incident, then confirm the inherited caller and main reference. Test both number and ID update paths.
- Verify context keys and large result handling in the hosted runtime. Confirm a denied destination makes no request and an approved webhook works with Trigger webhooks permission.
- Test each audience in a separate store. Revoke a visible article, change a chunk boundary without changing the chunk count, and verify a malformed or incomplete crawl cannot remove sources.

## Troubleshooting

### 401 Unauthorized

The login name or application token is wrong, or the account lacks **Use application tokens**. The token is not the login password.

### 403 Forbidden

The account is missing REST API access or the permission for that module (incidents, knowledge items). Category, branch or operator filters can also hide records.

### Caller errors on Create Incident

TOPdesk only matches `callerLookup.email` against persons with the Caller flag. With fallback enabled, only the recognized no-match response triggers a retry. `callerFallbackUsed` in the result shows when that happened.

### Knowledge Connector imports nothing

Check:

- the visibility mode: SSP mode only includes items visible in the Self-Service Portal
- the language: TOPdesk skips items without a translation in the requested language
- status names: they must match exactly
- branch filters: without update permission on knowledge items, branch filters apply to the account

### Node missing in Cognigy

Check that the node is exported, registered in `src/module.ts` and covered by `scripts/smoke.js`, then run `npm run build` and upload the new `topdesk.tar.gz`.
