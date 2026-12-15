# Stonly Guide Extension Developer Guide

This document is for maintainers and developers working on the Stonly Cognigy extension. Keep `README.md` high level and user-facing; put implementation notes, release workflow details, and troubleshooting guidance here.

## Package Boundary

This package is the Stonly workflow-node extension. It should stay separate from the Zoho Desk package in `../zoho-desk-extension` and the SharePoint Knowledge Connector package in `../sharepoint-knowledge-extension`.

Expected workspace layout:

```text
stonly-guide-extension/
zoho-desk-extension/
sharepoint-knowledge-extension/
```

The Stonly package owns:

- Stonly Cognigy nodes under `src/nodes`.
- The Stonly Cognigy connection schema under `src/connections`.
- Shared node, storage, validation, query, JSON, and API client helpers under `src/lib`.
- Package-local build scripts, package metadata, icon, README, and developer docs.

## Runtime Shape

The extension entry point is `src/module.ts`.

It registers:

- `listGuidesInFolder` and `exportGuide` workflow nodes
- the `stonly-api-key` connection
- extension label `Stonly`

Both nodes use `createStonlyRequestNode` from `src/lib/nodeFactory.ts`. That helper standardizes:

- the Cognigy connection field
- storage fields and storage section
- request execution through `stonlyRequest`
- structured error storage through `serializeStonlyError`

The request flow is:

```text
Cognigy node function
-> buildRequest(config)
-> stonlyRequest(connection, request)
-> normalize connection (region, base URL, request timeout)
-> call Stonly Public API with HTTP Basic Auth
-> store result or structured error
```

Errors should be stored in the configured result location. Do not throw raw Stonly errors from normal node execution unless Cognigy should fail the node before storage can happen.

## New Developer Setup

From the workspace root:

```bash
cd stonly-guide-extension
npm install
npm run build
```

The build command runs:

```text
transpile -> lint -> smoke -> zip
```

The smoke check loads `build/module.js` and verifies the connection, registered nodes, field coverage on both nodes, and region/base-URL normalization behavior.

If dependencies are already installed in `node_modules`, `npm run build` is enough for local verification.

## Credentials For Manual Testing

Never commit a real Stonly API key. Use placeholders in docs, examples, and issue notes.

The public Cognigy connection exposes:

```text
apiKey=<stonly-private-api-key>
region=eu
```

Supported regions are implemented in `src/lib/stonlyClient.ts`:

```text
eu, us
```

The username sent with HTTP Basic Auth is a fixed value (`cognigy`) and is ignored by Stonly; only the password (the API key) matters.

## Build And Package Workflow

Create the Cognigy upload artifact:

```bash
npm run build
tar tzf stonly-guide.tar.gz
```

`stonly-guide.tar.gz` is the upload artifact. It contains:

- compiled `build/*`
- `package.json`
- `package-lock.json`
- `README.md`
- `icon.png`

Create a source archive for sharing or review:

```bash
npm run zip:source
unzip -tq stonly-guide-source-v$(node -p "require('./package.json').version").zip
```

The source archive intentionally includes source/config/docs/icon files and excludes generated or bulky folders such as:

- `node_modules`
- `build`
- upload tarballs
- older source ZIPs

Keep `README.md` in the upload tarball. Keep `DEVELOPMENT.md` in the source ZIP.

## Adding Or Changing Nodes

Use the existing node pattern unless a new operation genuinely needs custom Cognigy behavior.

Checklist:

1. Add or update the node file under `src/nodes/<area>/`.
2. Prefer `createStonlyRequestNode` for ordinary Stonly REST calls.
3. Build request payloads with the shared JSON, query, and validation helpers.
4. Store results with the `stonly` namespace unless there is a strong compatibility reason not to.
5. Register the node in `src/module.ts`.
6. Update `scripts/smoke.js` so registration and critical fields are covered.
7. Run `npm run build`.
8. Update `README.md` only for user-facing capability changes. Keep implementation detail in this file.

## API Client Rules

The shared API client is `src/lib/stonlyClient.ts`.

Maintain these rules:

- Resolve the base URL from the connection `region` (`eu` or `us`); do not let users override provider-managed path segments unless the schema deliberately exposes `baseUrl`.
- Keep request timeouts bounded (`requestTimeoutMs`, 1000-15000 ms, default 8000 ms).
- Preserve Stonly response details (`message`, `status`) when serializing errors.
- Redact or omit secrets from errors and logs; never log the API key.
- Keep destructive or broad administrative endpoints out unless the product scope explicitly changes.

## Manual Acceptance Testing

Local build checks do not call Stonly. Manual acceptance requires a real API key and a Cognigy environment.

Recommended manual checks:

- create a Cognigy connection with a real `apiKey` and the correct `region`
- list guides in a known folder ID, with and without filters (`guideStatus`, `names`, `tags`, date ranges)
- confirm pagination via `page` / `limit` and the returned `existsNext`
- confirm `recursive` includes subfolder guides
- export a known guide and confirm steps, `nextSteps`, tags, and metadata are returned
- confirm an invalid API key, folder ID, or content ID stores a structured error instead of throwing

## Troubleshooting

### Build Cannot Find Module After Moving Folders

Run commands from the package folder:

```bash
cd stonly-guide-extension
npm run build
```

The package scripts expect `src`, `scripts`, `tsconfig.json`, and `package.json` to be in the current working directory.

### Cognigy Upload Fails Or Extension Does Not Load

Rebuild and inspect the tarball:

```bash
npm run build
tar tzf stonly-guide.tar.gz
```

The tarball must include `build/module.js`, package files, README, and `icon.png`. If `build/module.js` is missing, the TypeScript step did not produce the compiled extension.

### Node Is Missing In Cognigy

Check:

- the node is exported from its source file
- `src/module.ts` imports and registers it
- `scripts/smoke.js` includes the node type
- `npm run build` was run before packaging

Then inspect `build/module.js` or run the smoke test directly:

```bash
npm run transpile
node scripts/smoke.js
```

### Request Returns A Structured Error

Structured errors are expected for Stonly API failures. Inspect the stored result object:

```json
{
  "error": {
    "message": "...",
    "status": 400
  }
}
```

Use `status` and `message` to decide whether the issue is the API key, region, or an invalid parameter (folder ID, content ID, date format).

### Region Mismatch Or Wrong Base URL

If requests fail with authentication or not-found errors that look like the wrong product/portal:

- confirm `region` is `eu` or `us` and matches the Stonly account's actual data region
- `eu` resolves to `https://public.stonly.com/api/v3`
- `us` resolves to `https://public.us.stonly.com/api/v3`
