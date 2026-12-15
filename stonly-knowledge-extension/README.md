# Stonly Knowledge Extension

This Cognigy Knowledge Connector imports Stonly guides into Cognigy Knowledge.

Stonly guides are frequently structured as decision trees: one step can branch into several mutually-exclusive next steps (for example "How did the customer pay?" branching into "Payment terminal" / "Online payment" / "Charge card"). Guides can also embed references to other guides (for example "Refer to the guide below" pointing at an "Escalating to Fastned" guide). To preserve this structure instead of flattening a guide into one linear blob of text, this connector creates **one Knowledge Chunk per guide step**, and carries the branching and cross-guide-reference information in each chunk's metadata rather than in its text.

The extension uses the Stonly Public API `/api/v3` with HTTP Basic Auth. The username is ignored by Stonly; the password is your private Stonly API key.

## Version Log

### Unreleased

- Replaced TSLint with ESLint to remove vulnerable build dependencies. The extension API is unchanged.

### 0.6.1 - 2026-08-21

- The 2000-char text limit fix (0.6.0) did not cover every case: guide `P4bQVDHt8O` (161 steps) still failed, this time with a modest 1114-char chunk text but a 3294-char `outgoingChoices` metadata field - a step branching into dozens of choices produced metadata large enough to be rejected on its own, independent of chunk text size. `outgoingChoices`, `incomingChoices`, and `relatedGuideIds` metadata fields are now capped at 2000 characters (dropping trailing entries until the serialized JSON fits) rather than left unbounded; a `*Truncated: true` flag is added to the chunk's metadata whenever this happens, so it's visible which chunks lost some branch/reference detail.

### 0.6.0 - 2026-08-21

- Found the actual root cause of the persistent "Error while creating chunk" failures: Cognigy's real Knowledge Chunk text limit is 2000 characters, not 3500. Every chunk that failed in prior versions (2456, 2898, 3307 chars) was comfortably under the old 3500-char default but over the real 2000-char limit - the emoji correlation investigated in 0.5.7 was coincidental. `maxChunkCharacters` now defaults to 2000, and its configurable range is capped at 2000 (previously up to 12000) so it can no longer be raised back into failure territory.
- Added `excludeGuideIds`: a list of Stonly Guide IDs (contentId) to skip entirely, for guides too large to be worth chunking at all (e.g. one found with 160+ steps). Excluded guides are filtered out before being exported, and before Cognigy Knowledge Sources are considered "seen" - so if a previously-imported guide is added to this list, its existing Knowledge Source and chunks are removed on the next run via the normal stale-source cleanup, freeing up Knowledge Chunk quota.

### 0.5.8 - 2026-08-21

- The emoji theory from 0.5.7 was disproven: the user re-ran both syncs, and the enriched error confirmed emoji had genuinely been stripped from the exact fields suspected (guide name length dropped from 15 to 12 chars, chunk text length dropped from 2466 to 2456), yet the identical "Error while creating chunk in source with id ..." recurred on the exact same two guides. Manual inspection of the raw content found no control characters, no malformed surrogate pairs, and nothing else unusual - the two remaining candidates (chunk size, emoji) are both ruled out, and Cognigy's own docs don't document any other content restriction.
- Rather than continue guessing at Cognigy's undocumented backend behavior, fixed a separate, real problem found while investigating: a single guide failing chunk creation used to throw immediately, aborting the entire run - every guide after the failing one in Stonly's listing order never even got attempted, which is exactly why a sync looked "stuck" on one guide. Guide processing is now isolated per guide: a failure is recorded and the loop moves on to the next guide, so the rest of the folder still syncs. All recorded failures are still surfaced together as a single thrown error at the end of the run (naming every failed guide and its diagnostic detail), so failures remain visible without blocking unrelated guides.

### 0.5.7 - 2026-08-21

- Found the actual cause of the "Error while creating chunk in source with id ..." failures using the diagnostics added in 0.5.6: two independently reported guides both had an emoji somewhere in the data sent to Cognigy - once inside a step's body text (e.g. "🔋", "💡", "📈", "🚘"), once inside a metadata field (a guide named "⚠️ Team updates" - the failing step's own text had no emoji at all). Neither Cognigy's connector docs nor its REST API docs document any character restriction here, but the correlation was confirmed on two separate real guides. Emoji (and stray variation-selector/zero-width-joiner characters) are now stripped from chunk text and from every guide-authored string used in metadata (guide name, folder name, step title, step tags, choice labels) before anything is sent to Cognigy.

### 0.5.6 - 2026-08-21

- A real sync (folder `457718`) showed some guides fail with Cognigy's own generic `Error while creating chunk in source with id "..."`, which carries no detail about the actual cause. `createKnowledgeChunk` failures are now enriched with the guide name/`contentId`, the specific failing step (title, `stepId`, its position among the guide's chunks), the chunk's text length (and the configured `maxChunkCharacters`), and every metadata field's length - so the next failure's error message should say exactly what's oversized or otherwise wrong, without needing to re-fetch and manually inspect the guide.

### 0.5.5 - 2026-08-21

- Fixed the icon: the Fastned mark was rasterized filling almost the entire 64x64 canvas (content bounding box roughly 3,3 to 61,61), so Cognigy's circular avatar frames clipped its edges in some UI locations (e.g. the connections list). Re-rendered directly from the source SVG with padding matching `stonly-extension`'s icon proportions (content bounding box now roughly 13,13 to 52,52, i.e. about 64% of the canvas, centered) so it sits fully inside a circular crop the same way the sibling extension's icon does.

### 0.5.4 - 2026-08-21

- Fixed a third recurrence of "Language not found" 404s on the same guide, this time with the `language` parameter genuinely absent from the request (confirmed at the wire level). Root cause: Stonly's own OpenAPI spec documents that omitting `language` falls back to the guide's default, but that is not reliable in practice for at least one real guide. Omitting the parameter is no longer treated as safe whenever a guide's `entityLanguages` are known - the connector now always sends one of them explicitly (an exact or regional match if the configured language matches one, otherwise the guide's own first listed language), and only omits the parameter when a guide's available languages are themselves unknown (`entityLanguages` missing/empty), since there's nothing verified to send in that case.
- Added a regression test reproducing the exact reported scenario (no `language` configured, `entityLanguages` populated, export 404s unless a language is explicitly included) and confirming the fix sends one.

### 0.5.3 - 2026-08-21

- Fixed a recurrence of the "Language not found" 404 on the same guide after 0.5.1's fix. Root cause: `resolveGuideLanguage` forwarded the configured language unchanged whenever a guide's `entityLanguages` was missing or empty, on the assumption this only happens with older API responses - but that assumption reintroduces the exact bug it was meant to fix if `entityLanguages` is ever absent for any other reason. Now, whenever a guide's available languages can't be verified, the language parameter is omitted entirely (Stonly's own default is used) rather than forwarding an unverified value. Added an error-context enrichment so any future export failure's message includes the requested language, the language actually sent, and the guide's own `entityLanguages`, to avoid needing another back-and-forth to diagnose.
- Added a regression test reproducing a guide with no `entityLanguages` on its List Guides item, confirming the language parameter is omitted and the import still succeeds.

### 0.5.2 - 2026-08-21

- Fixed an upload error: `Validation failed. Invalid value for field 'properties.knowledge[0].fields[7].description'`. The `Language` field's description (added in 0.5.1) was 243 characters, apparently over an undocumented length limit Cognigy enforces on Knowledge Connector field descriptions; a 179-character description on another field uploaded fine. Shortened it to 131 characters. `npm run build` now also checks every field description stays under a conservative 180-character limit, so this class of upload failure is caught locally before re-uploading.

### 0.5.1 - 2026-08-21

- Fixed a bug where a single configured `language` value could 404 on guides whose `entityLanguages` don't include it exactly (for example, a folder configured with `language=en` failing on guides that only offer `en-GB`). The connector now resolves the best matching language per guide using the guide's own `entityLanguages` from List Guides, falling back to a same-base-language regional variant (e.g. `en` matches `en-GB`) or omitting the parameter entirely (letting Stonly use the guide's default) rather than sending a value that will fail. This still only ever requests one language per guide - it does not fetch every available translation.

### 0.5.0 - 2026-08-21

- Renamed the connection's `label` from `"Stonly API Key"` to `"Stonly Knowledge API Key"` (the `type`, `stonly-api-key`, is unchanged) so it's distinguishable from `stonly-guide-extension`'s connection of the same type in Cognigy's UI. Note: these remain separate Connection instances either way - see "Connections Are Not Shared Across Extension Packages" below.
- Replaced the placeholder icon with the customer's (Fastned) own brand mark.

### 0.4.0 - 2026-08-21

- Reverted the 0.3.0 region dropdown. Cognigy's Connections UI does not support descriptions/tooltips on any extension's connection fields either (only a bare field name), so there was no way to add a helpful tooltip there as an alternative to a dropdown. `region` is back on the `Stonly API Key` connection as a plain text field (`eu` or `us`); the runtime validation error still states the allowed values if something else is entered.

### 0.3.0 - 2026-08-21

- Replaced `internalFolderId`/`publicFolderId` with a single `folderId` field plus an `internal` checkbox (checked = internal, unchecked = public), so a customer configures the connector once per folder instead of remembering which of two fields a folder ID goes in. Add the connector again with a different `folderId`/`internal` combination to cover multiple folders.
- Moved `region` from the Connection (a plain text field) to a proper dropdown on the connector itself, since Cognigy's Connections UI cannot render dropdowns for any extension's connection fields - only node/connector-level fields support `select`. The connection's own `region` field is now ignored.

### 0.2.0 - 2026-08-21

- Switched from one chunk per guide to one chunk per decision-tree step, so branching structure and embedded-guide references survive as chunk metadata instead of being flattened into a single blob.
- Replaced the single `folderId` field with `internalFolderId` and `publicFolderId`, so one connector run can crawl an internal (agent-facing) folder and a public (customer-facing) folder in the same pass, tagging each guide's chunks with `visibility: internal` or `visibility: public`.
- Added `relatedGuideIds` chunk metadata pointing at embedded guides by their Stonly `contentId`, since those guides are imported as their own Knowledge Sources by the same connector rather than inlined.

### 0.1.0 - 2026-08-21

- Initial release: `stonlyKnowledgeConnector` with a `Stonly API Key` connection, one chunk per guide.

## Requirements

- Cognigy.AI extension upload permissions.
- A Stonly account with API access enabled.
- A private Stonly API key (Team Settings > API in Stonly).

## Connection

Create a Cognigy connection of type `Stonly API Key` (labeled **Stonly Knowledge API Key** in Cognigy's connection picker, to distinguish it from `stonly-guide-extension`'s connection of the same underlying type).

| Field | Description |
| --- | --- |
| `apiKey` | Your private Stonly API key. Sent as the Basic Auth password. |
| `region` | Stonly data region: `eu` or `us`. Defaults to `eu` when empty. Cognigy's Connections UI renders this as a plain text field for every extension (no dropdown, no tooltip/description support) - if anything other than `eu`/`us` is entered, the connector fails with a clear error stating the allowed values. |

| Region | Base URL |
| --- | --- |
| `eu` | `https://public.stonly.com/api/v3` |
| `us` | `https://public.us.stonly.com/api/v3` |

### Connections Are Not Shared Across Extension Packages

This connection type (`stonly-api-key`) is also declared by the `stonly-guide-extension` workflow-node package with identical fields, but **a Connection created for one extension cannot be reused by the other**, even though the type string matches. Per Cognigy's REST API (`GET /v2.0/connections`, `GET /v2.0/connections/schemas`), every Connection and Connection Schema carries an `extension` field identifying the owning extension's package name, so Cognigy tracks these as two separate schemas. If you already have a "Stonly" connection set up for the guide extension, you'll need to create a second connection here with the same `apiKey`/`region` values - Cognigy will not offer the existing one as a reusable option.

## Knowledge Connector Fields

| Field | Description |
| --- | --- |
| `connection` | The Stonly API Key connection. |
| `knowledgeSourcePrefix` | Prefix for Knowledge Source names. Defaults to `Stonly`. |
| `folderId` | The Stonly folder ID to import guides from. |
| `internal` | Checkbox. Checked (default) = this folder's guides are tagged `visibility=internal` in chunk metadata. Unchecked = tagged `visibility=public`. |
| `teamId` | Optional. Required only if the API key has access to multiple teams. |
| `recursive` | If enabled, imports guides from the folder and all of its subfolders. Defaults to `true`. |
| `guideStatus` | Filter by publication status: `published` (default), `draft`, or `Any`. |
| `language` | Optional ISO language code, such as `en`, `de`, `fr`. If a guide doesn't offer this exact language, falls back to a matching regional variant it does offer (e.g. `en` matches `en-GB`), or otherwise the guide's own first listed language (always sent explicitly - Stonly's own "omit for the default" behavior is not reliable for every guide). Only one language is ever fetched per guide - this does not import multiple translations. |
| `version` | Which guide version to export: `last_published_version` (default), `last_saved_version`, or `last_saved`. |
| `maxGuides` | Safety cap on the number of guides imported per run (1-500, default 50). |
| `maxChunkCharacters` | Guides are chunked one step at a time; this only splits an individual step's text further if it exceeds this length (500-2000, default 2000). Cognigy rejects chunks over 2000 characters, so this cannot be raised higher. |
| `excludeGuideIds` | Stonly Guide IDs (contentId) to skip entirely - e.g. an oversized guide with 100+ steps that would consume disproportionate Knowledge Chunk quota. Filtered out before export; a previously-imported guide added here has its existing Knowledge Source removed on the next run. |
| `tags` | Tags added to each Knowledge Source. Always includes `stonly`. |

To import both internal and public content, add this connector twice in Cognigy's Add Knowledge UI: once with `folderId` set to your internal folder and `internal` checked, and once with `folderId` set to your public folder and `internal` unchecked.

## Import Behavior

For each guide found under the configured folder:

1. The guide is exported via `GET /guide/export`, returning its ordered steps and the branching (`nextSteps`) between them.
2. Only `regular` steps are treated as text content, since every other step type (`embeddedContent`, `nps`, `contactForm`, and so on) repurposes the `content` field for non-text data.
3. Each `regular` step's HTML content is converted to plain text and becomes its own Knowledge Chunk (further split only if a single step's text exceeds `maxChunkCharacters`).
4. Each chunk's metadata carries:
   - `stepId` / `stepTitle` - which step in the guide this chunk represents.
   - `visibility` - `internal` or `public`, based on the `internal` checkbox.
   - `outgoingChoices` - the choices available from this step (label, target step ID, target step type), as a JSON string.
   - `incomingChoices` - the choice label(s) and step ID(s) that lead into this step, as a JSON string.
   - `relatedGuideIds` - embedded-guide references reachable from this step (choice label + the other guide's Stonly `contentId`), as a JSON string. That other guide is expected to be imported as its own Knowledge Source, typically by another instance of this connector pointed at a different folder.
   - Each of the three fields above is capped at 2000 characters (dropping trailing entries if the step has an unusually large number of choices/references); when this happens, a corresponding `outgoingChoicesTruncated`/`incomingChoicesTruncated`/`relatedGuideIdsTruncated: true` flag is added so it's visible that some detail was cut.
5. All of a guide's chunks are upserted under one Knowledge Source, keyed by the guide's Stonly `contentId` (`externalIdentifier`).
6. If the guide's content is unchanged since the last run (based on a content hash), the chunk upload is skipped.
7. After a successful run, guides no longer found within the configured folder are deleted from Cognigy Knowledge.

## Result Storage

Each guide becomes one Knowledge Source named `<prefix> [folder <folderId>]: <folder name>/<guide name>`, with one chunk per `regular` step and the metadata described above.

## Build

Use Node.js 22.14 or newer in the 22 LTS line to build the upload artifact.

```bash
npm ci
npm run build
```

The build runs TypeScript transpilation, ESLint, smoke tests, and creates `stonly-knowledge-v<version>.tar.gz`.

The tarball contains the compiled extension, package files, README, and `icon.png`.

## Verification

Recommended local checks:

```bash
npm run build
tar tzf stonly-knowledge-v$(node -p "require('./package.json').version").tar.gz
```

Manual acceptance tests require a real Stonly API key:

- create a Cognigy connection with `apiKey` and `region` (`eu` or `us`, matching the account's actual data region)
- run the connector against a known folder ID
- confirm chunks are tagged `visibility=internal` when `internal` is checked and `visibility=public` when unchecked
- confirm Knowledge Sources and chunks appear in Cognigy Knowledge, one source per guide and one chunk per step
- confirm branching guides produce separate chunks per step, with `outgoingChoices`/`incomingChoices` metadata reflecting the decision tree
- confirm a guide referencing an embedded guide has `relatedGuideIds` metadata, and that the referenced guide is imported as its own source (typically via a second connector instance pointed at the folder containing it)
- rerun without changes and confirm unchanged guides are not re-chunked
- edit one guide's content and confirm only that source is updated
- remove or move one guide out of the folder and confirm the stale source is deleted
- test `recursive=true` against a folder with subfolders
- test an invalid API key or folder ID

## References

- Stonly API docs: https://docs.stonly.com/#/
- Stonly OpenAPI spec: https://public.stonly.com/api/v3/meta/spec
- Cognigy Extensions: https://docs.cognigy.com/ai/for-developers/extensions
- Cognigy extension-tools: https://www.npmjs.com/package/@cognigy/extension-tools
