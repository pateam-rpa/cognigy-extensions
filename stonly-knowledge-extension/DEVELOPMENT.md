# Stonly Knowledge Extension Developer Guide

This document is for maintainers and developers working on the Stonly Cognigy Knowledge Connector. Keep `README.md` high level and user-facing; put implementation notes, release workflow details, and troubleshooting guidance here.

## Package Boundary

This package is a standalone Stonly Knowledge Connector extension. It intentionally duplicates some Stonly client/connection code from `../stonly-guide-extension` (the workflow-node package with `listGuidesInFolder` and `exportGuide` nodes) rather than depending on it, so each package can be built, versioned, and uploaded independently.

The two packages both declare a `stonly-api-key` connection type with identical fields, but this does **not** let a customer reuse one Cognigy connection across both. Per Cognigy's REST API docs (`GET /v2.0/connections`, `GET /v2.0/connections/schemas`), every Connection and Connection Schema carries an `extension` field - the owning extension's package name - so a Connection created for `stonly-guide` is a different schema entity than one created for `stonly-knowledge`, even with an identical `type` string. Customers need one Connection instance per package until they're merged. The connection's `label` is intentionally set to `"Stonly Knowledge API Key"` (not `"Stonly API Key"`, which `stonly-guide` uses) so the two are distinguishable in Cognigy's UI when a customer has both installed.

The plan is to eventually merge this Knowledge Connector into `stonly-guide-extension` as a second capability of one package (mirroring how `sharepoint-knowledge-extension` is a separate package today but could similarly be merged with a general SharePoint extension later) - at which point a single connection actually would cover both capabilities, since they'd be the same extension package. Until that merge, keep changes to shared concepts (connection fields, base URLs, region handling) mirrored across both packages.

Expected workspace layout:

```text
stonly-guide-extension/
stonly-knowledge-extension/
sharepoint-knowledge-extension/
```

The Stonly Knowledge package owns:

- the Cognigy Knowledge Connector under `src/knowledge-connectors`
- the Stonly API key connection schema under `src/connections`
- Stonly API, text/HTML, and validation helpers under `src/lib`
- package-local build scripts, package metadata, icon, README, and developer docs

## Runtime Shape

The extension entry point is `src/module.ts`.

It registers:

- no workflow nodes
- one Knowledge Connector, `stonlyKnowledgeConnector`
- one connection, `stonly-api-key`
- extension label `Stonly Knowledge`

The import flow is:

```text
Cognigy Knowledge Connector
-> normalize connector config
-> list guides under the configured folderId (paginated, optionally recursive)
-> for each guide:
   -> export the guide's step structure (steps + nextSteps branching)
   -> build one chunk per "regular" step (buildStepChunks in lib/steps.ts)
   -> resolve embedded-guide references reachable from each step into relatedGuideIds metadata
   -> upsert one Cognigy Knowledge Source per guide
   -> create one Knowledge Chunk per step (further split only if a step exceeds maxChunkCharacters),
      tagging each chunk visibility=internal or visibility=public based on the internal checkbox
-> delete stale sources created by this connector, scoped to this folderId
```

To cover both internal and public content, add this connector twice in Cognigy's Add Knowledge UI: once per folder, each with its own `folderId`/`internal` value. There is deliberately no multi-folder-per-instance option; see "Folder Scope And Visibility" below for why.

Each imported guide is keyed by the Stonly guide `contentId` (`entityId` from `/folder/guide`) through `externalIdentifier`. If Cognigy reports that an existing source is unchanged (based on a SHA-256 hash of the guide's regular-step content), chunk upload is skipped for that guide.

## Why One Chunk Per Step, Not One Chunk Per Guide

Stonly guides are frequently decision trees, not linear documents: a step's `nextSteps` array can branch into several mutually-exclusive next steps (e.g. "How did the customer pay?" -> "Payment terminal" / "Online payment" / "Charge card"). An earlier version of this connector concatenated all `regular` steps into one document per guide, in raw export-array order, then ran it through generic paragraph-based chunking. That silently made unrelated branches read like one continuous linear procedure, and dropped embedded-guide references entirely (a step saying "refer to the guide below" would have nothing follow it, since the referenced `embeddedContent` step was filtered out).

`buildStepChunks` in `src/lib/steps.ts` fixes both problems by chunking one `regular` step at a time and attaching the graph structure as metadata:

- `outgoingChoices` - this step's own `nextSteps`, resolved to the target step's type.
- `incomingChoices` - every edge (from any other step, there can be more than one) that leads into this step.
- `relatedGuides` - for any outgoing edge whose target is `type: "embeddedContent"`, the embedded guide's `contentId` (from `meta.embeddedGuideId`, falling back to `content` per the Stonly spec) plus the choice label that reaches it.

Embedded guides are not fetched or inlined here. They are expected to be imported as their own Knowledge Source by this same connector (in the same run, if the embedded guide falls within one of the configured folder scopes), so `relatedGuideIds` in chunk metadata is a pointer by `contentId`, not a content copy.

## Folder Scope And Visibility

The connector takes a single `folderId` plus an `internal` checkbox (default checked = internal) rather than two named folder fields. This replaced an earlier `internalFolderId`/`publicFolderId` pair after the user pointed out that Stonly folder IDs are meaningless 6-digit numbers - remembering which of two text fields a given ID belongs in is error-prone. A checkbox next to a single folder ID is more direct: configure the connector once per folder (add it again in Cognigy's Add Knowledge UI for a second folder), and check or uncheck `internal` per instance.

Every chunk produced is tagged `visibility: "internal"` or `visibility: "public"` in its metadata based on that checkbox. Knowledge Source names and stale-deletion scoping key off the specific `folderId` (`buildScopePrefix`), so two connector instances pointed at different folders under the same `knowledgeSourcePrefix` never delete each other's sources.

The `internal` checkbox defaults to `true` (fail-closed): if someone forgets to touch it, content is tagged internal rather than silently marked public. Confirm this default is still wanted before relying on `visibility` for anything that gates what a customer-facing bot can surface.

## Language Resolution Is Per-Guide, Not A Single Fixed Value

Stonly's `/guide/export` is strict about the `language` query parameter: if it's set to anything not in the specific guide's own `entityLanguages` (returned by `/folder/guide`), the request fails with `404 "Language not found"` instead of falling back to the guide's default. A single connector run can cover many guides that don't all support the same languages - a "public" folder's guides might only offer `en-GB` while an "internal" folder's guides offer plain `en` - so a single configured `language` field value cannot be trusted to work for every guide it's applied to.

`resolveGuideLanguage` in `src/lib/language.ts` is called once per guide (not once per connector run) with the configured `language` and that specific guide's `entityLanguages`, and:

1. Returns an exact case-insensitive match if the guide offers it.
2. Otherwise returns a same-base-language match (e.g. requested `en` matches an available `en-GB` or `en-US`).
3. Otherwise, if the guide's `entityLanguages` list is known, returns its first entry (the guide's own default), sent explicitly.
4. Only if the guide's `entityLanguages` is itself missing or empty does it return `undefined`, omitting the `language` parameter - the one case with nothing verified to send.

This resolves to exactly one language per guide - it never fetches multiple translations of the same guide. The resolved value is recorded in each chunk's `language` metadata for troubleshooting which variant was actually imported.

**History of getting this wrong twice before landing on the above (all against the same guide, `3GopeKmCcf`, entityLanguages `["en-GB","nl","de","fr","it","da","es"]`):**

- **0.5.1** introduced per-guide resolution, but its "no match" fallback passed the *requested* language through unchanged whenever `entityLanguages` was missing/empty, assuming that could only happen with an older API response.
- **0.5.3** "fixed" that by making the no-match fallback omit the parameter instead of forwarding it. This still 404'd on a second report from the same guide. Investigation showed something more fundamental was wrong: the error context added in 0.5.3 (`Requested language: '(none)'. Resolved language sent: '(omitted)'. Guide's entityLanguages: [...]`) revealed the request had genuinely omitted `language` - not forwarded a stale value - and Stonly still returned "Language not found." A minimal axios test confirmed `params: { language: undefined }` really does drop the query param entirely rather than sending `language=undefined`. So the 0.5.3 theory (an unverified value was being forwarded) was itself wrong; the real problem was that **omission is not a safe fallback at all**, contradicting Stonly's OpenAPI spec text ("If omitted, the default language is used").
- **0.5.4** stopped relying on omission working. Whenever a guide's `entityLanguages` are known, the connector now always sends one of them explicitly - falling back to the guide's own first listed entry rather than gambling that Stonly will pick a working default when the parameter is missing. Omission is now reserved strictly for the one case where there's nothing to verify against (`entityLanguages` itself absent).

`stonlyKnowledgeConnector.ts` wraps `exportGuide` in a try/catch that appends the requested language, the resolved language actually sent, and the guide's raw `entityLanguages` to any thrown error - this is what made the 0.5.4 diagnosis possible without another guess-and-check round trip, and should keep doing the same for any future recurrence.

## The Real Chunk Size Limit Is 2000 Characters, Not 3500

The "Error while creating chunk in source with id ..." saga (0.5.6-0.5.8) chased two wrong theories - oversized metadata (disproven by the enriched error's own field-length numbers) and emoji content (disproven by the fix genuinely stripping the emoji while the identical failure persisted) - before the actual cause surfaced: Cognigy's real per-chunk text limit is 2000 characters. Every chunk that failed across all three versions (2456, 2898, 3307 chars) sat between 2000 and the old 3500-char default, which is exactly why they were being produced. Neither Cognigy's connector docs nor its REST API docs mention this limit anywhere - it was found empirically by the user, not by anything discoverable client-side. `DEFAULT_MAX_CHUNK_CHARACTERS` and `MAX_CHUNK_CHARACTERS` (the field's configurable ceiling) are both now `2000`, specifically to prevent a future user or a future me from raising `maxChunkCharacters` back into the exact failure zone this version fixes.

**Lesson for next time a Cognigy Knowledge AI error is this generic**: don't assume "no documented limit" means "no limit." Two release cycles were spent on content-based theories (metadata size, emoji) that were each individually plausible and each individually disprovable with a controlled test, when the actual answer was a plain numeric threshold sitting between the values we'd already tried. If a size-adjacent theory is on the table, test the boundary explicitly (e.g. binary-search the actual limit) before reaching for a content-based explanation.

## Metadata JSON Fields Are Capped Too, Not Just Chunk Text

The 2000-char limit fix (0.6.0) covered chunk *text* but not chunk *metadata*. Guide `P4bQVDHt8O` (the same 161-step guide `excludeGuideIds` was built for) still failed after that fix - this time with a modest 1114-char text but a 3294-char `outgoingChoices` metadata field, because its first step branches into dozens of choices. `capJsonArray` in `src/lib/text.ts` drops trailing array entries until the serialized JSON fits under `MAX_METADATA_JSON_LENGTH` (2000, reusing the same discovered limit defensively - it's unconfirmed whether metadata values share the exact chunk-text limit, but capping here trades a small amount of lost detail for not failing the sync outright). Applied to `outgoingChoices`, `incomingChoices`, and `relatedGuideIds` in `buildMetadata`; each sets a matching `*Truncated: true` flag when it kicks in, so truncation is visible in the data rather than silent.

## Excluding Guides Entirely (excludeGuideIds)

Some guides are simply too large to be worth importing at the current chunk-per-step granularity - one real guide had 160+ steps, which at one Knowledge Chunk per step would consume a disproportionate share of an organization's licensed Knowledge Chunk quota (see "Set Quotas" in [Activate Knowledge AI](https://docs.cognigy.com/ai/agents/develop/knowledge-ai/activate) - exceeding quota blocks creating any new Knowledge AI resources, org-wide, not just for this connector). `excludeGuideIds` filters these out in `listAllGuides`, before the `maxGuides` cap is applied (so excluding a guide doesn't eat into the budget of guides actually imported) and before export is ever attempted (no wasted API call).

Excluded guides are also never added to `seenExternalIdentifiers`, so if a guide that was previously imported gets added to this list, the normal stale-source cleanup (`deleteStaleSources`) removes its existing Knowledge Source and chunks on the next run - freeing up quota rather than leaving an orphaned, unmanaged source behind.

## Why Region Is A Plain Text Connection Field (No Dropdown, No Tooltip)

`region` (`eu`/`us`) lives on the `stonly-api-key` Connection, read directly via `connection.region` in `stonlyClient.normalizeConnection`. This was briefly moved to a connector-level `select` dropdown in 0.3.0, then reverted in 0.4.0 once it became clear that would fragment the region setting away from the shared connection (and away from parity with `stonly-guide-extension`, which reads `region` from the same connection type). A tooltip/description on the connection field itself was also considered as a lighter-weight alternative to a dropdown, but is not possible either: `IConnectionSchemaField` (the extension-tools SDK type) only carries `fieldName` - no `description`, `label`, `tooltip`, or `type` beyond that. Every connection field in every extension in this repo (SharePoint's `tenantId`/`clientId`/etc., Stonly's `apiKey`/`region`) is a bare `{ fieldName: "..." }`, confirming this is a hard platform limitation, not a gap in how this package happens to declare its schema.

The practical mitigation: `normalizeRegion` in `stonlyClient.ts` throws a clear error listing the allowed values (`eu`, `us`) if anything else is entered, and both README.md and this file document the allowed values. If Cognigy's platform ever adds field-level metadata support for connections, revisit this.

## Why Content Hashing Instead Of A Timestamp

Unlike SharePoint's `driveItem`, the Stonly `GuideItem` returned by `/folder/guide` does not expose a reliable last-modified timestamp. `getContentHash` in `stonlyKnowledgeConnector.ts` hashes the ordered list of `regular` steps' `id`/`title`/`content` instead, so any edit to guide text changes the hash and triggers a re-chunk, while an unedited guide produces a stable hash across runs.

## Why Only "regular" Steps Are Imported

Per the Stonly OpenAPI spec, `ExportedStep.content` is documented as: "The meaning of this field depends on the value of the 'type' field." Only `type: "regular"` is guaranteed to hold actual step body HTML. Other types repurpose `content` for non-text data, for example the embedded guide ID for `type: "embeddedContent"`. Importing those as knowledge text would silently inject IDs or config values into the knowledge base. Keep `TEXTUAL_STEP_TYPES` in `stonlyKnowledgeConnector.ts` restricted to `["regular"]` unless a deliberate product decision is made to support more step types (each new type needs verification against the actual field meaning, not just its name).

## Descriptor Rules

The Cognigy Add Knowledge UI is sensitive to descriptor shape.

Maintain these rules:

- Keep the connector `type` as `stonlyKnowledgeConnector`.
- Use `createKnowledgeConnector` from `@cognigy/extension-tools`.
- Keep connector fields simple and field-based, with plain string `label`/`description` values (no translation objects).
- Keep field `description` strings under ~180 characters. Cognigy rejected an upload with `Validation failed. Invalid value for field 'properties.knowledge[0].fields[7].description'` for a 243-character description, while a 179-character description elsewhere in the same descriptor uploaded fine. The exact limit isn't documented; `scripts/smoke.js` enforces a 180-character ceiling locally so this is caught before uploading, not after.
- Do not add custom `sections` or `form` metadata unless tested against a known-good Cognigy Knowledge Connector descriptor.
- After changing descriptor metadata, inspect `build/module.js` and run the smoke check before uploading.

Immediate Cognigy UI failures such as "unable to render the main content" usually indicate descriptor metadata drift, not a Stonly API runtime problem.

## New Developer Setup

From the workspace root:

```bash
cd stonly-knowledge-extension
npm install
npm run build
```

The build command runs:

```text
transpile -> lint -> smoke -> zip
```

The smoke check loads `build/module.js` and verifies:

- exactly one Knowledge Connector and one connection are registered with the expected types
- connector field labels are plain strings
- no custom `sections`/`form` metadata is present
- integer/boolean validation rejects malformed input
- guide-list pagination (`existsNext`) and `/guide/export` requests use the right params and Basic Auth
- stale-source deletion is scoped to the configured `knowledgeSourcePrefix` and a folder ID
- `buildStepChunks` splits steps (not the whole guide) into chunks, correctly resolving branch/incoming-choice/embedded-guide metadata

If dependencies are already installed in `node_modules`, `npm run build` is enough for local verification.

## Credentials For Manual Testing

Never commit real Stonly API keys. Use placeholders in docs, examples, and issue notes.

The Cognigy connection fields are:

```text
apiKey=<stonly-private-api-key>
region=eu
```

## Connector Configuration

The connector fields are defined in `src/knowledge-connectors/stonlyKnowledgeConnector.ts`.

Important field behavior:

- `folderId` is the Stonly folder ID to crawl (see Stonly's folder structure API or UI for the ID). Required.
- `internal` is a checkbox controlling `visibility` metadata (see "Folder Scope And Visibility" above). Defaults to checked/`true`.
- `region` is set on the Connection, not on the connector (see "Why Region Is A Plain Text Connection Field" above).
- `recursive` controls whether subfolders are crawled; this is a native Stonly API parameter, not a manual tree walk.
- `guideStatus` defaults to `published` so draft content is not imported into a live knowledge base by default.
- `maxGuides` limits guides considered in one run (across all pages).
- `maxChunkCharacters` only splits an individual step further if its own text exceeds the limit; it does not merge multiple steps into one chunk.
- `tags` are deduplicated and always include `stonly`.

## Stale-Source Scoping

Knowledge Source names are built as `<prefix> [folder <folderId>]: <folder name>/<guide name>`. The bracketed folder ID (the connector's configured `folderId`, not necessarily the guide's immediate parent) is the actual scope key used by `deleteStaleSources` / `isSourceInCurrentScope`, so two connector instances pointed at different folders under the same prefix will never delete each other's sources, even though `recursive` crawls can place guides several levels below the configured root.

## Current Limitations

- Only `regular` step content becomes a chunk; all other step types are skipped for text purposes and only contribute to `relatedGuideIds` metadata (if `embeddedContent`).
- Embedded guide references are resolved to a `contentId` pointer in metadata only; this connector does not fetch or inline the embedded guide's content into the referencing chunk.
- Guide identity is based on Stonly's `contentId` (`entityId`).
- There is no Stonly-provided last-modified timestamp for guides; change detection relies on a content hash.
- `maxGuides` is a safety limit, not a paging or scheduling system.
- Stale-source deletion runs after a successful crawl/import and removes previous sources from this connector's folder that were not seen in the current run.
- Covering both internal and public content requires two separate connector instances (one folder each); there is no single-instance multi-folder configuration.

## Build And Package Workflow

Create the Cognigy upload artifact:

```bash
npm run build
tar tzf stonly-knowledge-v$(node -p "require('./package.json').version").tar.gz
```

The upload tarball contains:

- compiled `build/*`
- `package.json`
- `package-lock.json`
- `README.md`
- `icon.png`

`icon.png` is the customer's (Fastned) own brand mark, cropped from an SVG they provided and rasterized to the required `64x64` RGBA PNG - not a placeholder. `scripts/create-icon.js` (a leftover from copying the SharePoint package's structure) is unused; do not run it, since it would overwrite `icon.png` with a generic programmatic icon. Consider deleting `scripts/create-icon.js` in a future cleanup pass, or repurpose it if a different customer/branding needs the same treatment later.

Create a source archive for sharing or review:

```bash
npm run zip:source
unzip -tq stonly-knowledge-source-v$(node -p "require('./package.json').version").zip
```

The source archive intentionally includes source/config/docs/icon files and excludes generated or bulky folders such as:

- `node_modules`
- `build`
- upload tarballs
- older source ZIPs

Keep `README.md` in the upload tarball. Keep `DEVELOPMENT.md` in the source ZIP.

## Changing Import Behavior

Use this checklist for import changes:

1. Update `src/knowledge-connectors/stonlyKnowledgeConnector.ts` for connector field, folder-scope, or crawl behavior.
2. Update `src/lib/stonlyClient.ts` for Stonly request routing, pagination, or error behavior.
3. Update `src/lib/steps.ts` for step-graph chunking, branch metadata, or embedded-guide reference resolution.
4. Update `src/lib/language.ts` for per-guide language fallback/resolution behavior.
5. Update `src/lib/text.ts` for HTML stripping, chunking, or hashing behavior.
6. Keep `externalIdentifier` stable unless you intentionally want Cognigy to recreate sources.
7. Preserve wrapped Stonly errors with status, request, and response body context.
8. Update `scripts/smoke.js` for descriptor-level, step-chunking, language-resolution, and mocked-API expectations.
9. Run `npm run build`.
10. Update `README.md` only for user-facing capability changes. Keep implementation detail in this file.

## Manual Acceptance Testing

Local build checks do not call the Stonly API or Cognigy Knowledge APIs. Manual acceptance requires a real Stonly API key and a Cognigy environment.

Recommended manual checks:

- create a Cognigy connection with a real `apiKey`/`region`
- run the connector against a small folder with a few published guides
- toggle `internal` off/on across two connector instances (or two runs) and confirm chunks are tagged `visibility=public`/`visibility=internal` accordingly
- confirm Knowledge Sources and chunks appear in Cognigy Knowledge, one source per guide and one chunk per `regular` step
- pick a guide with branching steps and confirm `outgoingChoices`/`incomingChoices` metadata reflects the actual decision tree, not a flattened concatenation
- pick a guide with an embedded-guide step and confirm the referencing chunk's `relatedGuideIds` metadata contains the embedded guide's `contentId`, and that guide is separately imported as its own source (via a second connector instance pointed at its folder)
- rerun without changes and confirm unchanged guides are not re-chunked
- edit one guide's step content and confirm only that source is updated
- move or delete one guide out of the folder and confirm the stale source is deleted
- test a folder with subfolders when `recursive=true`
- test an invalid API key
- test an invalid `folderId`

## Troubleshooting

### Add Knowledge Shows "Unable To Render The Main Content"

Treat this as a descriptor problem first.

Check:

- `npm run build` passes
- `scripts/smoke.js` sees `stonlyKnowledgeConnector`
- `build/module.js` exports `knowledge` with one connector
- connector fields use simple label and description values
- no custom `sections` or `form` metadata was added

### Stonly Request Fails With Status 400/401/403

The Stonly client wraps failures with step context, request details, status, and response body when available.

Debug in this order:

1. API key / Basic Auth.
2. `region` on the connection matches the Stonly account's actual data region.
3. `folderId` exists and the API key's team has access to it.
4. `teamId` is set if the API key belongs to more than one team.

### Guides Are Missing From The Import

Check:

- `guideStatus` filter is not excluding the expected guides (default is `published`)
- `maxGuides` is high enough
- `recursive` is enabled when guides are in subfolders
- the guide has at least one `regular` step with non-empty content after HTML stripping

### Stale Sources Were Deleted

The connector deletes previous sources from this connector's folder when their external identifiers are not seen in a successful current run. If `folderId` or `knowledgeSourcePrefix` is changed, review the expected source set before running in a production Knowledge project.
