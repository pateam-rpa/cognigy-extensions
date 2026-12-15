# Zendesk OAuth

Integrates Cognigy.AI with Zendesk Support, Help Center, Talk and Chat (https://www.zendesk.com), using **OAuth** to call the Zendesk API.

This extension is based on the [Cognigy Zendesk extension](https://github.com/Cognigy/Extensions/tree/master/extensions/zendesk) (v4.5.0, MIT). It keeps the same Flow Nodes and adds OAuth authentication, shared request handling and error branches.

## Authentication

Every Zendesk API node has an **Authentication** setting. Pick one, then pick the matching connection.

| Authentication | Connection type | When to use |
|---|---|---|
| **OAuth (client credentials)** (default, recommended) | Zendesk OAuth Client Credentials | Server-to-server access. The extension gets and renews tokens itself. |
| OAuth (access token) | Zendesk OAuth Access Token | You already have an OAuth access token, for example one created with `POST /api/v2/oauth/tokens`. It is used as-is and **cannot be renewed** by the extension. |
| API token (Basic auth) | Zendesk API Token | Existing setups that still use an agent email + API token. |

### Zendesk OAuth Client Credentials connection

| Field | Value |
|---|---|
| **subdomain** | The part before `.zendesk.com`, e.g. `acme` for `acme.zendesk.com`. A full URL like `https://acme.zendesk.com` is also accepted. |
| **clientId** | The OAuth client's **Identifier** (the text identifier, not the numeric ID). |
| **clientSecret** | The OAuth client's secret. |
| **scopes** | Space-separated scopes to request, e.g. `read write`. Cognigy requires a value in every connection field; commas are also accepted. |

Set it up in Zendesk:

1. In Zendesk **Admin Center**, go to **Apps and integrations > APIs > OAuth clients** and add a client. Use **OAuth clients**, not **External OAuth clients**, which is for tokens issued by another identity provider.
2. Set **Client kind** to **Confidential**. The client credentials grant only works with confidential clients.
3. Leave **Redirect URLs** empty. The client credentials grant doesn't use them.
4. Optionally restrict **Allowed scopes**. Tokens can't request more than these. Empty allows every scope.
5. Save. Zendesk then generates the **Secret** and shows it in full only once. Copy it and the **Identifier** into the Cognigy connection. You can generate a new secret later on the client's edit page.

How tokens are handled:

- The extension calls `POST https://{subdomain}.zendesk.com/oauth/tokens` with `grant_type=client_credentials`.
- Tokens are cached in memory per subdomain, client and scope set, and renewed 60 seconds before `expires_in`. If Zendesk returns no expiry, a token is reused for at most 30 minutes.
- If Zendesk rejects a cached token with `401`, the extension fetches a new token and retries the request once.

Tokens from the client credentials grant act on behalf of the **admin who created the OAuth client**. Tickets created by the bot are authored by that admin, and the nodes have that admin's permissions. To use a dedicated user, create the OAuth client while signed in as a service account with the right role.

### Suggested scopes

| Nodes | Scopes |
|---|---|
| Get Ticket | `tickets:read` |
| Create Ticket, Update Ticket | `tickets:read tickets:write` |
| Search Articles, Get Categories | `hc:read` |
| Get Phone Numbers, Request Callback | `read write` (Get Phone Numbers tested live with this; no narrower Talk scope tested) |

Use `read write` if a node returns `403` and you're unsure which scope it needs.

### Zendesk OAuth Access Token connection

- **subdomain**: as above.
- **accessToken**: an OAuth access token. Since 30 April 2026, OAuth clients issue tokens that expire (30 minutes by default, 2 days at most), so this option is mostly useful for older clients whose tokens don't expire.

### Zendesk API Token connection

- **subdomain**: as above.
- **email**: the agent's email address.
- **apiToken**: a Zendesk API token.

### Chat connections (unchanged from the original)

- **Zendesk Chat**: `accessToken`, the Zendesk Chat OAuth access token. Used by Check Agent Availability.
- **Zendesk Chat Account Key**: `accountKey`. Used by Start Live Chat.

Both talk to the legacy Zendesk Chat (Zopim) APIs.

## Flow Nodes

| Area | Node | Zendesk API |
|---|---|---|
| Support | Create Ticket | [Create Ticket](https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/#create-ticket) |
| Support | Get Ticket (On Found / On Not Found / On Error) | [Show Ticket](https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/#show-ticket) |
| Support | Update Ticket | [Update Ticket](https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/#update-ticket) |
| Help Center | Search Articles (On Found / On Not Found / On Error) | [Search Articles](https://developer.zendesk.com/api-reference/help_center/help-center-api/search/) |
| Help Center | Get Categories | [List Categories](https://developer.zendesk.com/api-reference/help_center/help-center-api/categories/) |
| Talk | Get Phone Numbers | [List Phone Numbers](https://developer.zendesk.com/api-reference/voice/talk-api/phone_numbers/#list-phone-numbers) |
| Talk | Request Callback | [Callback Requests](https://developer.zendesk.com/api-reference/voice/talk-api/callback_requests/) |
| Live Chat | Check Agent Availability (Is Online / Is Offline) | [Agent status counts](https://developer.zendesk.com/api-reference/live-chat/real-time-chat-api/rest/#get-agent-status-counts) |
| Live Chat | Start Live Chat | [Web SDK init](https://api.zopim.com/web-sdk/#zchat-init-options) |

Each node stores its result in Input or Context under the configured key. On failure the stored value is:

```json
{ "error": { "message": "…", "status": 401, "code": "invalid_client", "details": {} } }
```

`status`, `code` and `details` are included only when Zendesk returns them. Stored errors never include request headers, tokens or secrets.

## Changes from the original extension

- Added OAuth client credentials and OAuth access token authentication. API-token (Basic auth) is still available.
- Fixed **Get Phone Numbers** and **Request Callback**. In the original they read `username`/`password` fields that the connection didn't have, so every call failed authentication.
- Added **On Error** branches to Get Ticket and Search Articles. On Not Found on Get Ticket is now used only for a Zendesk `404`.
- Errors are stored in a consistent structure. The Live Chat availability node no longer stores the raw HTTP error, which contained the Bearer token.
- Ticket IDs, phone number IDs and brand IDs are validated as whole numbers. Subdomains are validated so requests can only go to `*.zendesk.com`.
- All requests have a 10-second timeout. GET requests send no-cache headers.
- Updated to `@cognigy/extension-tools` 0.17, axios 1.x and TypeScript 4.9.

## Live test status

Version 1.0.0 was tested in a Cognigy flow against a live Zendesk account (November 2026), using **OAuth (client credentials)** with scopes `read write`:

| Node | Result |
|---|---|
| Get Categories | Passed |
| Create Ticket | Passed |
| Get Ticket | Passed: On Found for an existing ticket, On Not Found for a non-existent ID |
| Get Phone Numbers | Passed |
| Search Articles, Update Ticket, Request Callback | Not tested live; covered by the smoke test only |
| Check Agent Availability, Start Live Chat | Not tested; unchanged from the original apart from error handling |

The OAuth (access token) and API token methods were covered by the smoke test only.

## Development

Use Node.js 22.14 or newer in the 22 LTS line to build the upload artifact.

```bash
npm ci
npm run build   # transpile, lint, smoke test, create zendesk-oauth.tar.gz
```

`npm run smoke` runs `scripts/smoke.js`, which loads the built module and replays the nodes against a mocked Zendesk API.

## Version Log

### Unreleased

- Replaced TSLint with ESLint to remove vulnerable build dependencies. The extension API is unchanged.

### Previous releases

- **1.0.0**: First release, based on Cognigy Zendesk extension 4.5.0.
