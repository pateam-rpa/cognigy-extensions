# TOPdesk Extension

This Cognigy extension adds TOPdesk workflow nodes for incidents, progress trail, attachments, classification lookups and action sequences, plus a Knowledge Connector for TOPdesk knowledge items.

It uses the TOPdesk Incident Management API (`/tas/api`) and the Knowledge Base API (`/services/knowledge-base-v1`). Both use Basic authentication with a TOPdesk login name and an application token.

## Version Log

### 1.1.1 - 2026-12-15

- Enforces the requested incident fields locally, including nested fields on Search. Rejects responses that omit all selected fields or contain invalid identifiers.
- Validates action visibility, dry-run and fallback settings, including string values. Rejects unknown attachment sources and ambiguous download headers.
- Isolates outbound requests from shared HTTP credentials. Limits API responses to 8 MiB for workflows and 32 MiB for knowledge requests.
- Checks knowledge pagination offsets, source receipts and ownership before cleanup. Preserves literal comparisons in article text.

### 1.1.0 - 2026-12-15

- Validates API responses before routing flows or deleting stale knowledge sources.
- Separates public, shared SSP and operator imports. Adds folder ID filtering and detects changes to chunks and metadata.
- Supports partial incidents with a main incident reference, accurate pagination and local field selection for Get Incident.
- Adds a shared workflow request deadline, bounded results and explicit indicators for uncertain writes.
- Requires connection-level approval for file downloads and action sequences. Create a fresh connection with the five settings below.

### 1.0.0 - 2026-12-14

- Rebuilt the extension on the shared extension structure: connection, node factory, structured error storage, input/context storage options, and a smoke test.
- Added `topdeskKnowledgeConnector` for importing TOPdesk knowledge items into Cognigy Knowledge, with visibility, language, status and parent filters, scoped stale cleanup and bounded pagination.
- Added Get Incident and Search Incidents with found, not-found and error branches; Update Incident; Add Action to Incident; List Progress Trail.
- Added attachment list and upload (from URL or base64), classification lookups, operator group, operator and caller lookups, and a general-purpose Trigger Action Sequence node.
- Carried over Create Incident: operator group name lookup, unregistered-caller fallback, the 80-character brief description check and dry run. Dry run is now off by default and classification fields have no default values.
- Replaces an earlier customer-specific build. The package name is now `topdesk`, so Cognigy treats it as a new extension.

## Requirements

- Cognigy.AI extension upload permissions.
- A TOPdesk operator or API account with an application token.
- TOPdesk permissions:
  - **API access > REST API** and **Use application tokens**.
  - For the incident nodes: read, and for writing nodes create/edit, permission on first- and second-line incidents.
  - For the Knowledge Connector: read permission on knowledge items. Without update permission, branch filters on knowledge items still apply to the account.
  - For action sequences, the operator needs [Trigger webhooks](https://docs.topdesk.com/en/webhooks-and-scheduled-actions.html).

## Connection

Create a Cognigy connection of type `TOPdesk Application Token`. Values are stored encrypted by Cognigy.

| Field | Description |
| --- | --- |
| `host` | TOPdesk host only, for example `yourcompany.topdesk.net`. `https://` is added automatically; plain http is rejected. |
| `username` | Login name of the TOPdesk operator or API account. |
| `applicationToken` | TOPdesk application token: My settings (or the API account card) > Application tokens > Add. This is not the login password. |
| `allowedDownloadOrigins` | Exact public HTTPS origins, e.g. `https://files.example.org`. Use `-` to disable URL downloads. |
| `allowedWebhookPaths` | Exact webhook paths, e.g. `/services/action-v1/api/webhooks/example`. Use `-` to disable webhooks. |

The nodes and the Knowledge Connector use the same connection type. Administrators can separate entries with commas or newlines. Empty settings grant no access. Redirects are disabled. Keep these lists under administrator control.

## Knowledge Connector

`TOPdesk Knowledge Items` imports knowledge items into Cognigy Knowledge. Each item becomes one Knowledge Source, built from its title, description, content and keywords.

| Field | Description |
| --- | --- |
| `Knowledge Source Prefix` | Prefix used for Knowledge Source names. Defaults to `TOPdesk`. |
| `Visibility` | `Self-Service Portal` (default) includes unrestricted SSP items within their publication window. `Public only` requires the public flag. `Operator (all items)` permits internal articles that the account can read. |
| `Language` | Optional BCP 47 code such as `en` or `nl`. Empty uses the TOPdesk default language. Items without a translation in that language are skipped by TOPdesk. |
| `Status Names` | Optional. Only import items with one of these knowledge item status names. |
| `Parent ID` | Optional parent UUID for either version of the Knowledge Base API. |
| `Parent Item Number (legacy)` | Parent filter for tenants before the folder migration. Use at most one parent filter. |
| `Include News Items` | Also import items marked as news. Off by default. |
| `Include Comments For Operators` | Off by default. Available only for Operator imports. |
| `Maximum Items` | Safety limit for one run. Defaults to `100`; allowed range is `1` to `1000`. |
| `Maximum Chunk Characters` | Maximum plain-text chunk size. Defaults to `2000`; allowed range is `500` to `3000`. |
| `Tags` | Tags added to each Knowledge Source. Defaults to `topdesk` and `knowledge`. |

Use **separate stores for each TOPdesk origin and audience**. Restrict operator stores to authorized agents. The connector checks the previous sources Cognigy supplies for this connector. This check cannot enforce access controls across the whole store.

The connector excludes archived items and uses a fingerprint of the rendered content, metadata and source settings to skip unchanged items. It removes stale sources only in the same scope after a complete import. A valid empty result can clear that scope. If the count equals Maximum Items, one extra request checks for more results. When more items exist, only the first batch is imported and cleanup is skipped. Increase the limit or split the selection into smaller scopes to cover the full collection.

Changing filters leaves earlier scopes in place. Review old sources before exposing a store to agents, especially after narrowing filters or a truncated run. A failed import skips cleanup but may have updated earlier items.

Chunk metadata includes the item number, status, language, keywords, modification date and, when TOPdesk provides them, the public and SSP URLs.

## Nodes and Endpoints

Choose Input or Context and a dotted key. An invalid storage path stops the node before it sends requests. Request failures store a bounded `error.message` and, when available, `error.status` and `error.errorCode`. When `unconfirmed` is true, check TOPdesk before repeating a write. Use an External Number for reconciliation.

Workflow requests share an 18-second deadline. Per-request timeouts default to 8,000 ms and accept 1,000–15,000 ms. Stored results are limited to 60 KiB of serialized UTF-8. Oversized reads return an error. Reduce page size or select fewer fields. Successful oversized writes return a compact receipt with `compact: true`, status and available identifiers.

### Incidents

| Node | Endpoint | Notes |
| --- | --- | --- |
| `Create Incident` | `POST /tas/api/incidents` | Branches **On Created** / **On Failed**. |
| `Get Incident` | `GET /tas/api/incidents/number/{number}` or `/id/{id}` | Select comma-separated top-level fields locally. Branches **On Found** / **On Not Found** / **On Error**. |
| `Search Incidents` | `GET /tas/api/incidents?query=...` | Filters plus optional raw FIQL. Branches **On Found** / **On Not Found** / **On Error**. Returns `{ incidents, count, hasMore, query }`. Use Fields to limit results, for example `number,caller.email`. |
| `Update Incident` | `PATCH /tas/api/incidents/number/{number}` or `/id/{id}` | Only filled-in fields are sent. |
| `Add Action to Incident` | `PATCH` with `action` or `request` | Adds an entry to the progress trail; actions can be invisible for the caller. |
| `List Progress Trail` | `GET .../progresstrail`, `.../actions` or `.../requests` | Returns `{ entries, count, hasMore }`. |

**Create Incident** details:

- First- and second-line incidents require a caller email and a brief description (up to 80 characters).
- For a partial incident, enter the number or UUID of an open second-line main incident. The caller is inherited. Leave call type, priority, impact and urgency empty. Omit caller, object, location and branch overrides from Additional Fields. Partial searches include partials explicitly.
- Request and action text is sent as TOPdesk HTML: text is escaped and line breaks become `<br>`.
- Classification fields (entry type, call type, category, subcategory, impact, urgency, priority, processing status) take the name as shown in TOPdesk, or an ID.
- Operator group takes a name, which is looked up, or an ID.
- Unregistered Caller Fallback retries once only for a recognized no-match response. Ambiguous, localized or unrecognized errors require review. Partials never use this fallback.
- `Additional Fields` accepts extra Incident API fields as JSON, for example optional fields.
- Dry run (off by default) builds and stores the request without sending it, and continues at **On Created**.
- Result: `{ created, dryRun, statusCode, id, number, callerFallbackUsed, incident }`.

Example classification for a flow, set per customer in the node:

| Field | Example |
| --- | --- |
| Entry type | `Chat` |
| Call type | `Question` |
| Category / Subcategory | `Software` / `Email` |
| Priority | `P3` |
| Operator group | `Service Desk` |

### Attachments

| Node | Endpoint |
| --- | --- |
| `List Incident Attachments` | `GET /tas/api/incidents/.../attachments` returns `{ attachments, count, hasMore }`. |
| `Upload Incident Attachment` | `POST /tas/api/incidents/.../attachments` (multipart, from an approved HTTPS origin or Base64, up to 20 MiB). |

Use the final file URL on an approved public DNS host. If File URL Headers are supplied, set File URL Headers Origin to the exact HTTPS origin for those headers. Use only provider-specific credentials and never place TOPdesk credentials in download headers. Base64 requires no download permissions.

### Lookups

| Node | Endpoint |
| --- | --- |
| `List Call Types` / `Entry Types` / `Categories` / `Subcategories` / `Impacts` / `Urgencies` / `Priorities` / `Processing Statuses` / `Closure Codes` | `GET /tas/api/incidents/{lookup}` |
| `Lookup Operator Groups` / `Operators` / `Callers` | `GET /tas/api/incidents/{operatorgroups,operators,callers}/lookup` with an optional name filter |

Lookup results are stored as `{ items, count }`.

### Other

| Node | Endpoint |
| --- | --- |
| `Trigger Action Sequence` | POST a JSON body to an approved `/services/action-v1/api/webhooks/<identifier>` path on the connection host. |
| `Check Connection` | `GET /tas/api/version`. Read-only. Branches **On OK** / **On Failed**. |

### Not included

Deleting actions, requests or attachments, archiving, escalation, time registration, the requester API and admin or configuration endpoints are deliberately out of scope.

## Build

Use Node.js 22.14 or newer in the Node 22 LTS line for development.

```bash
npm ci
npm run build
```

`npm run build` compiles, lints, runs the smoke and regression tests with mocked responses, and creates `topdesk.tar.gz` for upload in Cognigy under **Manage > Extensions > Upload Extension**.

Maintainer notes are in `DEVELOPMENT.md`.
