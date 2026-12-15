# TOPdesk Extension

This Cognigy extension adds TOPdesk workflow nodes for incidents, progress trail, attachments, classification lookups and action sequences, plus a Knowledge Connector for TOPdesk knowledge items.

It uses the TOPdesk Incident Management API (`/tas/api`) and the Knowledge Base API (`/services/knowledge-base-v1`). Both use Basic authentication with a TOPdesk login name and an application token.

## Version Log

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

## Connection

Create a Cognigy connection of type `TOPdesk Application Token`. Values are stored encrypted by Cognigy.

| Field | Description |
| --- | --- |
| `host` | TOPdesk host only, for example `yourcompany.topdesk.net`. `https://` is added automatically; plain http is rejected. |
| `username` | Login name of the TOPdesk operator or API account. |
| `applicationToken` | TOPdesk application token: My settings (or the API account card) > Application tokens > Add. This is not the login password. |

The nodes and the Knowledge Connector use the same connection.

## Knowledge Connector

`TOPdesk Knowledge Items` imports knowledge items into Cognigy Knowledge. Each item becomes one Knowledge Source, built from its title, description, content and keywords.

| Field | Description |
| --- | --- |
| `Knowledge Source Prefix` | Prefix used for Knowledge Source names. Defaults to `TOPdesk`. |
| `Visibility` | `Self-Service Portal` (default): items visible in the SSP, including items visible in a period (only while the period is current). `Public only`: public knowledge items. `Operator (all items)`: every non-archived item the account can read. |
| `Language` | Optional BCP 47 code such as `en` or `nl`. Empty uses the TOPdesk default language. Items without a translation in that language are skipped by TOPdesk. |
| `Status Names` | Optional. Only import items with one of these knowledge item status names. |
| `Parent Item Number` | Optional. Only import items directly under this parent knowledge item. |
| `Include News Items` | Also import items marked as news. Off by default. |
| `Include Comments For Operators` | Adds the internal comments for operators to the imported text. Off by default; leave off for customer-facing agents. |
| `Maximum Items` | Safety limit for one run. Defaults to `100`; allowed range is `1` to `1000`. |
| `Maximum Chunk Characters` | Maximum plain-text chunk size. Defaults to `2000`; allowed range is `500` to `3000`. |
| `Tags` | Tags added to each Knowledge Source. Defaults to `topdesk` and `knowledge`. |

Archived items are never imported. Unchanged items, detected by their modification date, are skipped on later runs. Stale sources are deleted only when they belong to the same filter scope, and only after a complete run; cleanup is skipped when the run hits `Maximum Items` or when any request fails.

Chunk metadata includes the item number, status, language, keywords, modification date and, when TOPdesk provides them, the public and SSP URLs.

## Nodes and Endpoints

All nodes store their result under the configured input or context key. Failures are stored as `{ "error": { "message", "status", "errorCode", "details" } }` instead of stopping the flow. Each node has a timeout setting (default 8000 ms, range 1000 to 15000 ms).

### Incidents

| Node | Endpoint | Notes |
| --- | --- | --- |
| `Create Incident` | `POST /tas/api/incidents` | Branches **On Created** / **On Failed**. |
| `Get Incident` | `GET /tas/api/incidents/number/{number}` or `/id/{id}` | Branches **On Found** / **On Not Found** / **On Error**. |
| `Search Incidents` | `GET /tas/api/incidents?query=...` | Filters plus optional raw FIQL. Branches **On Found** / **On Not Found** / **On Error**. Result: `{ incidents, count, hasMore, query }`. |
| `Update Incident` | `PATCH /tas/api/incidents/number/{number}` or `/id/{id}` | Only filled-in fields are sent. |
| `Add Action to Incident` | `PATCH` with `action` or `request` | Adds an entry to the progress trail; actions can be invisible for the caller. |
| `List Progress Trail` | `GET .../progresstrail`, `.../actions` or `.../requests` | Result: `{ entries, count }`. |

**Create Incident** details:

- Caller email and a brief description (at most 80 characters) are required.
- Request and action text is sent as TOPdesk HTML: text is escaped and line breaks become `<br>`.
- Classification fields (entry type, call type, category, subcategory, impact, urgency, priority, processing status) take the name as shown in TOPdesk, or an ID.
- Operator group takes a name, which is looked up, or an ID.
- If the email is not a known caller, the node retries once with an unregistered caller using that email. This can be switched off.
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
| `List Incident Attachments` | `GET /tas/api/incidents/.../attachments` |
| `Upload Incident Attachment` | `POST /tas/api/incidents/.../attachments` (multipart, from URL or base64, up to 20 MB) |

### Lookups

| Node | Endpoint |
| --- | --- |
| `List Call Types` / `Entry Types` / `Categories` / `Subcategories` / `Impacts` / `Urgencies` / `Priorities` / `Processing Statuses` / `Closure Codes` | `GET /tas/api/incidents/{lookup}` |
| `Lookup Operator Groups` / `Operators` / `Callers` | `GET /tas/api/incidents/{operatorgroups,operators,callers}/lookup` with an optional name filter |

Lookup results are stored as `{ items, count }`.

### Other

| Node | Endpoint |
| --- | --- |
| `Trigger Action Sequence` | `POST https://<host><Webhook Path>` with a JSON body. Only paths on the connection's own host are accepted. |
| `Check Connection` | `GET /tas/api/version`. Read-only. Branches **On OK** / **On Failed**. |

### Not included

Deleting actions, requests or attachments, archiving, escalation, time registration, the requester API and admin or configuration endpoints are deliberately out of scope.

## Build

Requires Node.js 18 or later.

```bash
npm install
npm run build
```

`npm run build` transpiles, lints, runs the smoke test against mocked TOPdesk responses, and creates `topdesk.tar.gz` for upload in Cognigy under **Manage > Extensions > Upload Extension**.

Maintainer notes are in `DEVELOPMENT.md`.
