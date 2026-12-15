# Stonly Guide Extension

This Cognigy extension adds Stonly knowledge base nodes to list guides within a folder and export the full content of a guide.

The extension uses the Stonly Public API `/api/v3` with HTTP Basic Auth. The username is ignored by Stonly; the password is your private Stonly API key.

## Version Log

### Unreleased

- Replaced TSLint with ESLint to remove vulnerable build dependencies. The extension API is unchanged.

### 0.1.0 - 2026-08-20

- Initial release: `listGuidesInFolder` and `exportGuide` nodes with a `Stonly API Key` connection.
- Added the repeatable local security scan workflow covering dependency audit, OSV-Scanner, Gitleaks, and Semgrep.

## Requirements

- Cognigy.AI extension upload permissions.
- A Stonly account with API access enabled.
- A private Stonly API key (Team Settings > API in Stonly).

## Connection

Create a Cognigy connection of type `Stonly API Key`.

| Field | Description |
| --- | --- |
| `apiKey` | Your private Stonly API key. Sent as the Basic Auth password. |
| `region` | Stonly data region: `eu` or `us`. Defaults to `eu` when empty. |

| Region | Base URL |
| --- | --- |
| `eu` | `https://public.stonly.com/api/v3` |
| `us` | `https://public.us.stonly.com/api/v3` |

## Nodes and Endpoints

| Node | Endpoint | Description |
| --- | --- | --- |
| `listGuidesInFolder` | `GET /folder/guide` | Lists guides residing in a specific folder, with optional filters and pagination. |
| `exportGuide` | `GET /guide/export` | Retrieves the full step structure, transitions, and metadata of a guide. |

### List Guides in Folder

Parameters:

- `folderId` (required) – the unique identifier of the folder.
- `page` (required) – zero-based page number.
- `limit` (required) – items per page, 1-100.
- `teamId` (optional) – required only if the API key has access to multiple teams.
- `guideStatus` (optional) – `draft` or `published`.
- `names` (optional) – comma-separated list of up to 5 strings; matches guides whose name contains one of these strings.
- `tags` (optional) – comma-separated list of up to 5 tags; matches guides with at least one of these tags.
- `updatedDateFrom` / `updatedDateTo` (optional) – `YYYY-MM-DD` date bounds on last update.
- `publishedDateFrom` / `publishedDateTo` (optional) – `YYYY-MM-DD` date bounds on publish date.
- `recursive` (optional) – when `true`, includes guides from subfolders too.

Stores an object with `items`, `itemsCounter`, and `existsNext` in Input or Context.

### Export Guide

Parameters:

- `contentId` (required) – the guide ID to export (for example `ioTkq4uNhy`).
- `teamId` (optional) – required only if the API key has access to multiple teams.
- `language` (optional) – ISO language code such as `en`, `en-US`, `de`, `fr`. Defaults to the guide's default language.
- `version` (optional) – `last_published_version` (default), `last_saved_version`, or `last_saved`.
- `purpose` (optional) – `EXPORT` (default) or `BPA` (also includes `INPUT` and `CONTACT_FORM` step modules).

Stores an array of exported step objects (`id`, `title`, `content`, `type`, `nextSteps`, `tags`, and optional `meta`) in Input or Context.

## Result Storage

Each node stores the Stonly response in either Input or Context. Default keys:

- `stonly.guides`
- `stonly.export`

Errors are stored instead of thrown:

```json
{
  "error": {
    "message": "Invalid parameter provided.",
    "status": 400
  }
}
```

## Build

Use Node.js 22.14 or newer in the 22 LTS line to build the upload artifact.

```bash
npm ci
npm run build
```

The build runs TypeScript transpilation, ESLint, smoke tests, and creates `stonly-guide.tar.gz`.

The tarball contains the compiled extension, package files, README, and `icon.png`.

## Verification

Recommended local checks:

```bash
npm run build
tar tzf stonly-guide.tar.gz
```

Manual acceptance tests require a real Stonly API key:

- create a Cognigy connection with `apiKey` and `region`
- list guides in a known folder ID, with and without filters
- confirm pagination via `page` / `limit` and `existsNext`
- export a known guide's content and confirm steps are returned
- confirm an invalid API key or folder/content ID stores a structured error

## References

- Stonly API docs: https://docs.stonly.com/#/
- Stonly OpenAPI spec: https://public.stonly.com/api/v3/meta/spec
- Cognigy Extensions: https://docs.cognigy.com/ai/for-developers/extensions
- Cognigy extension-tools: https://www.npmjs.com/package/@cognigy/extension-tools
