# Stonly Extension

This Cognigy extension adds Stonly workflow nodes to list guides in a folder and export a guide, plus a Knowledge Connector that imports Stonly guides into Cognigy Knowledge.

It uses the Stonly Public API `/api/v3` with HTTP Basic Auth. Stonly ignores the username; the password is your private Stonly API key.

## Version Log

### 1.0.3 - 2026-12-16

- Reports an API key that is far too long as a connection problem. Stonly's web server rejects it with a general HTTP 400. Errors that arrive as an HTML page now show the page title.

### 1.0.2 - 2026-12-16

- Shows the reason Stonly gives when it rejects a request, also when the reply does not use the documented format. Folder list errors now also show the Team ID used.

### 1.0.1 - 2026-12-16

- Fixes the blank page when adding the Stonly connector to a Knowledge Store. The `Any` option of `Guide Status` had an empty value, which Cognigy does not accept. It still imports guides of every status.

### 1.0.0 - 2026-12-16

- Combines the former `stonly-guide` (0.1.0) and `stonly-knowledge` (0.6.1) packages. Nodes and Knowledge Connector now share one connection. The package name is now `stonly`, so Cognigy treats it as a new extension. See [Moving From The Separate Extensions](#moving-from-the-separate-extensions).
- Keeps `Exclude Guide IDs`. Excluded guides are now also removed from Cognigy Knowledge when a run reaches `Maximum Guides` or another guide fails.
- Keeps existing knowledge when a guide export fails, when the run reaches `Maximum Guides`, or when Stonly returns an invalid or incomplete list.
- Retries guides whose chunks could not all be saved. Previously these stayed incomplete.
- Updates existing chunks when visibility, branching, tags, guide name or chunk boundaries change.
- Sends the API key only to the two Stonly region hosts, without following redirects. Limits request time and response size, and keeps credentials, URLs and raw responses out of stored errors.
- Validates Stonly responses and storage paths. Node results are limited to 60 KiB; a larger guide export stores an error.

## Requirements

- Cognigy.AI extension upload permissions.
- A Stonly account with API access enabled.
- A private Stonly API key (Team Settings > API in Stonly).

## Connection

Create a Cognigy connection of type `Stonly API Key`. The nodes and the Knowledge Connector use the same connection.

| Field | Description |
| --- | --- |
| `apiKey` | Your private Stonly API key. |
| `region` | Stonly data region: `eu` or `us`. Defaults to `eu` when empty. |

| Region | Base URL |
| --- | --- |
| `eu` | `https://public.stonly.com/api/v3` |
| `us` | `https://public.us.stonly.com/api/v3` |

## Nodes

| Node | Endpoint | Description |
| --- | --- | --- |
| `List Guides in Folder` | `GET /folder/guide` | Lists guides in a folder, with optional filters and pagination. |
| `Export Guide` | `GET /guide/export` | Retrieves the steps, transitions and metadata of a guide. |

### List Guides in Folder

- `folderId` (required): the ID of the folder.
- `page` (required): zero-based page number.
- `limit` (required): items per page, 1-100.
- `teamId`: required only if the API key has access to multiple teams.
- `guideStatus`: `draft` or `published`.
- `names`: comma-separated list of up to 5 strings. Matches guides whose name contains one of them.
- `tags`: comma-separated list of up to 5 tags. Matches guides with at least one of them.
- `updatedDateFrom` / `updatedDateTo`: `YYYY-MM-DD` bounds on the last update.
- `publishedDateFrom` / `publishedDateTo`: `YYYY-MM-DD` bounds on the publish date.
- `recursive`: when `true`, includes guides from subfolders.

Stores an object with `items`, `itemsCounter` and `existsNext`. Default key: `stonly.guides`.

### Export Guide

- `contentId` (required): the guide ID, for example `ioTkq4uNhy`.
- `teamId`: required only if the API key has access to multiple teams.
- `language`: ISO language code such as `en`, `en-GB` or `de`. Set it when Stonly reports `Language not found`; not every guide has a working default.
- `version`: `last_published_version` (default), `last_saved_version` or `last_saved`.
- `purpose`: `EXPORT` (default) or `BPA` (also includes `INPUT` and `CONTACT_FORM` modules).

Stores an array of steps (`id`, `title`, `content`, `type`, `nextSteps`, `tags` and optional `meta`). Default key: `stonly.export`.

### Result Storage

Each node stores its result in Input or Context under the configured key. Results over 60 KiB are not stored; use a smaller page size or guide. Errors are stored instead of thrown:

```json
{
  "error": {
    "message": "Invalid parameter provided.",
    "status": 400
  }
}
```

An invalid storage key stops the node before any request is sent.

## Knowledge Connector

`Stonly` imports the guides of one folder. Each guide becomes one Knowledge Source with **one Knowledge Chunk per step**. Guides are often decision trees, so the choices between steps are kept in the chunk metadata instead of being flattened into one text.

| Field | Description |
| --- | --- |
| `Knowledge Source Prefix` | Prefix for Knowledge Source names. Defaults to `Stonly`. |
| `Folder ID` | The Stonly folder to import. |
| `Internal Guides` | On (default): chunks get `visibility=internal`. Off: `visibility=public`. |
| `Team ID` | Required only if the API key has access to multiple teams. |
| `Include Subfolders` | On by default. |
| `Guide Status` | `Published` (default), `Draft` or `Any`. |
| `Language` | Optional ISO code such as `en`. Uses an exact match, then a regional variant (`en` matches `en-GB`), then the guide's first language. One language is imported per guide. |
| `Guide Version` | `Last Published Version` (default), `Last Saved Version` or `Last Saved`. |
| `Maximum Guides` | Limit per run, 1-500, default 50. When more guides exist, the import is partial and sources of guides outside the limit are kept. |
| `Maximum Chunk Characters` | 500-2000, default 2000. Splits a longer step. Cognigy rejects chunks over 2000 characters. |
| `Exclude Guide IDs` | Guides to skip. See below. |
| `Tags` | Tags added to each Knowledge Source. Always includes `stonly`. |

To import several folders, add the connector once per folder. For example, use one for internal guides and one for public guides. `visibility` is metadata only and does not restrict access: use separate Knowledge Stores for internal and public content.

### Excluding Guides

Add a guide's Stonly ID (`contentId`) to `Exclude Guide IDs` to skip it, for example a guide with 100+ steps that would use a large share of your Knowledge Chunk quota.

- IDs must match exactly, including upper and lower case.
- Excluded guides are never exported and do not count towards `Maximum Guides`.
- If the guide was imported earlier by this connector, its Knowledge Source is removed on the next run. Nothing is removed when Stonly cannot list the folder.
- Remove the ID from the list to import the guide again.

### Import Behavior

1. Only `regular` steps are imported as text. Other step types use their content field for other data.
2. Each chunk's metadata includes `contentId`, `guideName`, `folderName`, `stepId`, `stepTitle`, `visibility` and `language`, plus these JSON strings where present:
   - `outgoingChoices`: the choices from this step and the steps they lead to.
   - `incomingChoices`: the choices that lead to this step.
   - `relatedGuideIds`: guides embedded after this step. Import those guides through their own folder.
3. Each JSON string is limited to 2000 characters. When choices are dropped, a matching `...Truncated: true` flag is added.
4. Emoji are removed from text and metadata.
5. Unchanged guides are skipped.
6. One failing guide does not stop the others. The run ends with an error that names each failed guide. Its existing source is kept, unless saving new chunks failed partway: the incomplete source is then removed and rebuilt on the next run.
7. After a complete listing, sources of guides that left the folder are removed. Only sources created by this connector for the same region, team and folder are affected.

## Moving From The Separate Extensions

1. Upload `stonly.tar.gz` and create a new `Stonly API Key` connection. Connections from the old extensions cannot be reused.
2. Replace the two Stonly nodes in your flows and select the new connection.
3. Add the Stonly Knowledge Connector to a new Knowledge Store. Copy the settings, **including the Exclude Guide IDs list**, and run it.
4. Point your agents and flows to the new store and test them.
5. Remove the old Knowledge Stores, connections and the `stonly-guide` and `stonly-knowledge` extensions.

Do not import into the old store: the new connector does not recognize the old sources, so guides would appear twice.

## Build

Use Node.js 22.14 or newer in the 22 LTS line.

```bash
npm ci
npm run build
tar tzf stonly.tar.gz
```

The build compiles, lints and tests the extension offline, then creates `stonly.tar.gz`.

## References

- Stonly API docs: https://docs.stonly.com/#/
- Stonly OpenAPI spec: https://public.stonly.com/api/v3/meta/spec
- Cognigy Extensions: https://docs.cognigy.com/ai/for-developers/extensions
- Cognigy extension-tools: https://www.npmjs.com/package/@cognigy/extension-tools
