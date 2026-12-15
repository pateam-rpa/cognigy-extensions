# TOPdesk Extension Developer Guide

This document is for maintainers working on the TOPdesk Cognigy extension. Keep `README.md` user-facing; put implementation notes, release workflow and troubleshooting here.

## Package Boundary

This package is the TOPdesk combined workflow-node and Knowledge Connector extension. It follows the same structure as `../zoho-desk-extension`.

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
- request execution through `topdeskRequest`
- an optional `transformResult` (for example lists stored as `{ items, count }`)
- structured error storage through `serializeTopdeskError`

Nodes with child branches (Create, Get, Search, Check Connection) use `createNodeDescriptor` directly and declare their children in `dependencies.children`. They set the next node before storing the result, as in the Zoho `getTicket` pattern.

Request flow:

```text
Cognigy node function
-> buildRequest(config)
-> topdeskRequest(connection, request)
-> normalize host to an https origin, Basic auth header, bounded timeout
-> call TOPdesk
-> store result or structured error
```

## API Client Rules

The shared client is `src/lib/topdeskClient.ts`.

- Paths are absolute from the host origin: use `TAS_API` (`/tas/api`) or `KNOWLEDGE_API` (`/services/knowledge-base-v1`).
- Only https hosts are accepted; http is allowed for `localhost`/`127.0.0.1` in tests only.
- Timeouts are bounded to 1–15 seconds; Cognigy stops extensions after about 20 seconds.
- GET requests send no-cache headers.
- 204 responses become `null`; list nodes turn that into an empty list. 206 means a partial page.
- `serializeTopdeskError` reads TOPdesk's `[{ message, errorCode }]` or `{ message }` bodies and never includes request headers, so the application token cannot leak into stored results.
- Incidents are addressed by number or ID via `incidentPath`, with the value URL-encoded.
- FIQL queries are built with `src/lib/fiql.ts`. Values are double-quoted with `\"` and `\\` escaped, as described in the TOPdesk API tutorial. Raw FIQL from users is ANDed after the builder clauses.
- Action sequence webhooks may only target a path on the connection's host (`validateWebhookPath`).
- Attachments are never written to disk and are capped at 20 MB.

Keep destructive and administrative endpoints out unless the product scope changes. Currently excluded: delete action/request/attachment, archive/unarchive, escalate/de-escalate, time registration, the `/requester` API and admin endpoints.

## Knowledge Connector

`src/knowledge-connectors/topdeskKnowledgeConnector.ts`:

1. Builds a scope from visibility, language, status names, parent number and news. The scope key is `<visibility>:<sha1 prefix>` of those settings.
2. Pages `GET /knowledgeItems` with `start`, `page_size` (100), `fields`, `query` and `language`. Pages continue on HTTP 206, a `next` link or a full page. When exactly `Maximum Items` items were read, one probe request (`page_size=1`) decides whether the crawl was complete.
3. Skips `VISIBLE_IN_PERIOD` items outside their period (SSP mode).
4. Reads the item detail only when the list response has no title, description or content.
5. Upserts one source per item with `externalIdentifier = topdesk:knowledge:<scopeKey>:item:<id>` and `contentHashOrTimestamp = <modificationDate>|<language>|<comments flag>`. A `null` upsert result means unchanged: no new chunks.
6. After a complete crawl only, deletes sources whose external identifier has the same scope prefix and was not seen.

Comments for operators are internal and stay out unless `Include Comments For Operators` is on.

## New Developer Setup

```bash
cd topdesk-extension
npm install
npm run build
```

The build runs `transpile -> lint -> smoke -> zip`. The smoke test (`scripts/smoke.js`) loads `build/module.js` and mocks axios. It covers:

- Registration, child branches and descriptor shape.
- The absence of customer-specific defaults.
- Host normalization and FIQL escaping.
- Create Incident payloads, operator group lookup, caller fallback and dry run.
- Error serialization without credential leaks.
- Storage writes.
- Webhook path validation.
- Knowledge Connector pagination, the cap probe, unchanged-source handling, scoped cleanup and failure behaviour.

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

`topdesk.tar.gz` is the upload artifact. It contains `build/*`, `package.json`, `package-lock.json`, `README.md` and `icon.png`. The source ZIP adds `DEVELOPMENT.md`, `scripts`, `src`, `tsconfig.json` and `tslint.json`, and leaves out `node_modules`, `build` and older artifacts.

Before sharing or committing, run the repository security scan (`scripts/security-scan.sh` at the repo root) and a customer-name sweep.

## Manual Acceptance Testing

Local checks never call TOPdesk. On a TOPdesk test environment with real credentials:

- Check Connection returns the TOPdesk API version.
- Run the lookups and pick real classification names.
- Create an incident with a known caller, with an unknown email (fallback), with an unknown operator group (clear error) and with dry run.
- Get the incident by number and by ID; get a missing number (On Not Found).
- Search by caller email; search with no matches (On Not Found).
- Update the priority and the operator group; add a visible action and an invisible one; list the progress trail.
- Upload an attachment from a URL and from base64; list the attachments.
- Run the Knowledge Connector in SSP mode with a small `Maximum Items`, then again without changes (no new chunks), then after editing one item (only that item is re-imported).
- Use a wrong application token and confirm a structured 401 error is stored.

## Troubleshooting

### 401 Unauthorized

The login name or application token is wrong, or the account lacks **Use application tokens**. The token is not the login password.

### 403 Forbidden

The account is missing REST API access or the permission for that module (incidents, knowledge items). Category, branch or operator filters can also hide records.

### Caller errors on Create Incident

TOPdesk only matches `callerLookup.email` against persons with the Caller flag. With the fallback on, the node retries with an unregistered caller. `callerFallbackUsed` in the result shows when that happened.

### Knowledge Connector imports nothing

Check:

- the visibility mode: SSP mode only includes items visible in the Self-Service Portal
- the language: TOPdesk skips items without a translation in the requested language
- status names: they must match exactly
- branch filters: without update permission on knowledge items, branch filters apply to the account

### Node missing in Cognigy

Check that the node is exported, registered in `src/module.ts` and covered by `scripts/smoke.js`, then run `npm run build` and upload the new `topdesk.tar.gz`.
