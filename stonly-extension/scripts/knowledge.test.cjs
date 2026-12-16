const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const { knowledge: [connector] } = require("../build/module.js").default;
const { buildScopeKey } = require("../build/knowledge-connectors/stonlyKnowledgeConnector.js");

const FOLDER = 10;
const SCOPE = buildScopeKey("eu", undefined, FOLDER);
const originalAdapter = axios.defaults.adapter;

test.afterEach(() => { axios.defaults.adapter = originalAdapter; });

const guide = (entityId, extra = {}) => ({
	entityId, entityName: `Name ${entityId}`, entityStatus: "published", entityLanguages: ["en"],
	entityFolder: { id: FOLDER, name: "Folder" }, ...extra
});
const step = (extra = {}) => ({ id: 1, type: "regular", title: "Step", content: "<p>Body</p>", nextSteps: [], tags: [], ...extra });
const source = (guideId, scope = SCOPE) => ({ knowledgeSourceId: `old-${guideId}`, externalIdentifier: `${scope}${guideId}`, name: guideId });
const numbered = count => Array.from({ length: count }, (_item, index) => guide(`g${index}`));

const httpError = (status, message) => Object.assign(new Error(`Request failed with status code ${status}`), {
	response: { status, data: { status, message } }
});

/** Runs the connector against a fake Stonly folder and a fake Cognigy Knowledge API. */
const sync = async ({ guides = [], pages, exports = {}, config = {}, sources = [], hashes = new Map(), failChunk, failDelete, failUpsert } = {}) => {
	const calls = { lists: [], exported: [], upserts: [], chunks: [], deleted: [] };

	axios.defaults.adapter = async request => {
		let data;
		if (request.url.endsWith("/folder/guide")) {
			calls.lists.push(request.params);
			const { page, limit } = request.params;
			data = pages ? pages[page] : {
				items: guides.slice(page * limit, (page + 1) * limit),
				existsNext: guides.length > (page + 1) * limit
			};
		} else {
			calls.exported.push(request.params);
			data = exports[request.params.contentId] || [step()];
		}
		if (data instanceof Error) {
			throw data;
		}
		return { status: 200, data, config: request, headers: {} };
	};

	const api = {
		upsertKnowledgeSource: async params => {
			if (failUpsert?.(params)) {
				throw new Error("Upsert failed.");
			}
			calls.upserts.push(params);
			if (hashes.get(params.externalIdentifier) === params.contentHashOrTimestamp) {
				return null;
			}
			hashes.set(params.externalIdentifier, params.contentHashOrTimestamp);
			return { knowledgeSourceId: `new-${params.externalIdentifier.slice(SCOPE.length)}` };
		},
		createKnowledgeChunk: async params => {
			if (failChunk?.(params)) {
				throw new Error("Error while creating chunk in source.");
			}
			calls.chunks.push(params);
		},
		deleteKnowledgeSource: async ({ knowledgeSourceId }) => {
			if (failDelete?.(knowledgeSourceId)) {
				throw new Error("Delete failed.");
			}
			calls.deleted.push(knowledgeSourceId);
			hashes.delete(`${SCOPE}${knowledgeSourceId.replace(/^(new|old)-/, "")}`);
		}
	};

	let error;
	try {
		await connector.function({
			config: { connection: { apiKey: "fake-key", region: "eu" }, folderId: String(FOLDER), ...config },
			sources,
			api
		});
	} catch (caught) {
		error = caught;
	}
	return { ...calls, error };
};

const exportedIds = result => result.exported.map(params => params.contentId);

test("Guide Status | Any sends no status filter, the other options do", async () => {
	for (const [guideStatus, expected] of [["any", undefined], ["", undefined], ["published", "published"], ["draft", "draft"]]) {
		const result = await sync({ guides: [guide("a")], config: { guideStatus } });
		assert.ifError(result.error);
		assert.equal(result.lists[0].guideStatus, expected);
	}
});

// Exclude Guide IDs

test("Exclusion | an excluded guide is never exported and its earlier import is removed", async () => {
	const result = await sync({
		guides: [guide("huge"), guide("small")],
		config: { excludeGuideIds: [" huge ", "", 5] },
		sources: [source("huge"), source("small")]
	});
	assert.ifError(result.error);
	assert.deepEqual(exportedIds(result), ["small"]);
	assert.deepEqual(result.deleted, ["old-huge"]);
});

test("Exclusion | IDs match exactly, including case", async () => {
	const result = await sync({ guides: [guide("Abc"), guide("abc"), guide("abcd")], config: { excludeGuideIds: ["abc"] } });
	assert.deepEqual(exportedIds(result), ["Abc", "abcd"]);
});

test("Exclusion | excluded guides do not use up Maximum Guides", async () => {
	const result = await sync({
		guides: [guide("x1"), guide("x2"), guide("a"), guide("b")],
		config: { excludeGuideIds: ["x1", "x2"], maxGuides: 2 },
		sources: [source("gone")]
	});
	assert.ifError(result.error);
	assert.deepEqual(exportedIds(result), ["a", "b"]);
	assert.deepEqual(result.deleted, ["old-gone"], "The listing is complete, so cleanup may run.");
});

test("Exclusion | still removed when the run is capped or another guide fails", async () => {
	const capped = await sync({
		guides: [guide("huge"), guide("a"), guide("b")],
		config: { excludeGuideIds: ["huge"], maxGuides: 1 },
		sources: [source("huge"), source("b"), source("gone")]
	});
	assert.deepEqual(capped.deleted, ["old-huge"]);

	const failed = await sync({
		guides: [guide("huge"), guide("a")],
		exports: { a: httpError(500, "Broken") },
		config: { excludeGuideIds: ["huge"] },
		sources: [source("huge"), source("a")]
	});
	assert.match(failed.error.message, /Broken/);
	assert.deepEqual(failed.deleted, ["old-huge"]);
});

test("Exclusion | nothing is removed when listing fails", async () => {
	const result = await sync({ pages: [httpError(401, "Unauthorized")], config: { excludeGuideIds: ["huge"] }, sources: [source("huge")] });
	assert.match(result.error.message, /Failed to list guides in Stonly folder 10 \(Team ID: not set\): Unauthorized \(HTTP 401\)/);
	assert.deepEqual(result.deleted, []);
});

test("Exclusion | a guide taken off the list is imported again", async () => {
	const hashes = new Map();
	const guides = [guide("a")];
	await sync({ guides, hashes });
	await sync({ guides, hashes, config: { excludeGuideIds: ["a"] }, sources: [source("a")] });
	assert.equal((await sync({ guides, hashes })).chunks.length, 1);
});

// Regressions for defects in the former separate knowledge package

test("R1 | a failed export keeps the existing source and the other guides still sync", async () => {
	const result = await sync({
		guides: [guide("a"), guide("b"), guide("c")],
		exports: { b: httpError(404, "Language not found") },
		sources: [source("b"), source("gone")]
	});
	assert.deepEqual(result.upserts.map(item => item.externalIdentifier), [`${SCOPE}a`, `${SCOPE}c`]);
	assert.deepEqual(result.deleted, ["old-gone"]);
	assert.match(result.error.message, /contentId: b.*Language not found \(HTTP 404\).*Requested language: '\(none\)'.*sent: 'en'/);
});

test("R2 | a capped listing never removes guides beyond the cap", async () => {
	const result = await sync({ guides: numbered(3), config: { maxGuides: 2 }, sources: [source("g2")] });
	assert.ifError(result.error);
	assert.equal(result.exported.length, 2);
	assert.deepEqual(result.deleted, []);
});

test("R3 | an incomplete source is removed and rebuilt on the next run", async () => {
	const hashes = new Map();
	const exports = { a: [step(), step({ id: 2, title: "Second" })] };
	const first = await sync({ guides: [guide("a"), guide("b")], exports, hashes, failChunk: params => params.data.stepId === 2 });
	assert.deepEqual(first.deleted, ["new-a"]);
	assert.match(first.error.message, /Step: 'Second' \(stepId: 2, chunk 2 of 2\).*Text length: \d+ chars.*guideName=6.*retried on the next run/);
	assert.ok(first.chunks.some(chunk => chunk.knowledgeSourceId === "new-b"));

	const second = await sync({ guides: [guide("a"), guide("b")], exports, hashes });
	assert.ifError(second.error);
	assert.deepEqual(second.chunks.map(chunk => chunk.knowledgeSourceId), ["new-a", "new-a"]);

	const stuck = await sync({ guides: [guide("a")], failChunk: () => true, failDelete: () => true });
	assert.match(stuck.error.message, /could not be removed, delete it manually: Delete failed/);
});

test("R4 | visibility, branching, chunk boundaries, tags and names invalidate a same-count source", async () => {
	const base = { guides: [guide("a")], exports: { a: [step({ nextSteps: [{ id: 9, choiceLabel: "Yes" }] })] } };
	for (const change of [
		{ config: { internal: false } },
		{ exports: { a: [step({ nextSteps: [{ id: 9, choiceLabel: "No" }] })] } },
		{ config: { tags: ["extra"] } },
		{ guides: [guide("a", { entityName: "Renamed" })] }
	]) {
		const hashes = new Map();
		assert.equal((await sync({ ...base, hashes })).chunks[0].data.visibility, "internal");
		assert.equal((await sync({ ...base, hashes })).chunks.length, 0, "An unchanged guide is not uploaded again.");
		const changed = await sync({ ...base, ...change, hashes });
		assert.equal(changed.chunks.length, 1);
		assert.equal(changed.chunks[0].data.visibility, change.config?.internal === false ? "public" : "internal");
	}

	const long = { guides: [guide("a")], exports: { a: [step({ content: "word ".repeat(260) })] }, hashes: new Map() };
	const before = await sync({ ...long, config: { maxChunkCharacters: 900 } });
	const after = await sync({ ...long, config: { maxChunkCharacters: 1000 } });
	assert.ok(after.chunks.length > 0);
	assert.equal(before.chunks.length, after.chunks.length);
});

test("R5 | a malformed or inconsistent listing never removes a source", async () => {
	for (const pages of [
		[{}],
		[{ items: [] }],
		["<html>sign in</html>"],
		[{ items: [{}], existsNext: false }],
		[{ items: [], existsNext: true }],
		[{ items: numbered(101), existsNext: false }],
		[{ items: [guide("a")], existsNext: true }, { items: [guide("a")], existsNext: false }]
	]) {
		const result = await sync({ pages, sources: [source("a"), source("gone")] });
		assert.match(result.error.message, /Failed to list guides/);
		assert.deepEqual(result.deleted, []);
		assert.deepEqual(result.upserts, []);
	}
});

// Scope, paging and content

test("a complete empty listing removes only sources of this exact scope", async () => {
	const foreign = [
		source("a", buildScopeKey("us", undefined, FOLDER)),
		source("a", buildScopeKey("eu", 7, FOLDER)),
		source("a", buildScopeKey("eu", undefined, 99)),
		{ knowledgeSourceId: "manual", name: "Stonly [folder 10]: Folder/Manual" },
		{ knowledgeSourceId: "legacy", externalIdentifier: "a", name: "Stonly [folder 10]: Folder/Legacy" },
		source("")
	];
	const result = await sync({ sources: [source("a"), ...foreign] });
	assert.ifError(result.error);
	assert.deepEqual(result.deleted, ["old-a"]);
	assert.equal(buildScopeKey(undefined, undefined, FOLDER), SCOPE, "An empty region is the default region.");
});

test("paging reads to the end below and at the cap, and one page further above it", async () => {
	for (const [count, pages, truncated] of [[199, 2, false], [200, 2, false], [201, 3, true]]) {
		const result = await sync({ guides: numbered(count), config: { maxGuides: 200 }, sources: [source("gone")] });
		assert.ifError(result.error);
		assert.deepEqual(result.lists.map(params => params.page), [...Array(pages).keys()]);
		assert.equal(result.exported.length, Math.min(count, 200));
		assert.deepEqual(result.deleted, truncated ? [] : ["old-gone"]);
	}
});

test("a guide without text steps is removed", async () => {
	const result = await sync({ guides: [guide("a")], exports: { a: [step({ type: "contactForm" })] }, sources: [source("a")] });
	assert.ifError(result.error);
	assert.deepEqual(result.deleted, ["old-a"]);
});

test("each guide is requested in a language it offers", async () => {
	const result = await sync({
		guides: [guide("a", { entityLanguages: ["en-GB", "nl"] }), guide("b", { entityLanguages: ["de"] }), guide("c", { entityLanguages: undefined })],
		config: { language: "en", teamId: "7" }
	});
	assert.deepEqual(result.exported.map(params => params.language), ["en-GB", "de", undefined]);
	assert.ok(result.exported.every(params => params.teamId === 7 && params.version === "last_published_version"));
	assert.equal(result.chunks[0].data.language, "en-GB");
});

test("emoji are stripped from names and metadata, with the guide ID as a fallback", async () => {
	const result = await sync({
		guides: [guide("a", { entityName: "⚠️ Team updates" }), guide("b", { entityName: "\u{1F50B}" })]
	});
	assert.equal(result.upserts[0].name, "Stonly [folder 10]: Folder/Team updates");
	assert.equal(result.upserts[0].description, "Stonly guide Team updates");
	assert.deepEqual(result.chunks.map(chunk => chunk.data.guideName), ["Team updates", "b"]);
});

test("chunks and metadata stay within Cognigy's limit", async () => {
	const nextSteps = Array.from({ length: 80 }, (_item, index) => ({ id: index + 2, choiceLabel: `A fairly long choice label ${index}` }));
	const result = await sync({ guides: [guide("a")], exports: { a: [step({ content: "word ".repeat(1000), nextSteps })] } });
	assert.ifError(result.error);
	assert.ok(result.chunks.length > 1);
	for (const { text, data } of result.chunks) {
		assert.ok(text.length <= 2000);
		assert.ok(data.outgoingChoices.length <= 2000);
		assert.equal(data.outgoingChoicesTruncated, true);
	}
});

test("failures are redacted, bounded and do not stop later deletions", async () => {
	const guides = numbered(60);
	const result = await sync({
		guides,
		exports: Object.fromEntries(guides.map(item => [item.entityId, httpError(500, `apiKey=hidden ${"x".repeat(5000)}`)])),
		config: { maxGuides: 60 },
		sources: [source("gone1"), source("gone2")],
		failDelete: id => id === "old-gone1"
	});
	assert.doesNotMatch(result.error.message, /hidden|fake-key/);
	assert.match(result.error.message, /61 problem\(s\).*and 41 more/);
	assert.ok(result.error.message.length < 32000);
	assert.deepEqual(result.deleted, ["old-gone2"]);

	const upsert = await sync({
		guides: [guide("a"), guide("b")],
		failUpsert: params => params.externalIdentifier.endsWith("a"),
		sources: [source("a")]
	});
	assert.match(upsert.error.message, /contentId: a\): Failed to save the Knowledge Source: Upsert failed/);
	assert.equal(upsert.chunks.length, 1);
	assert.deepEqual(upsert.deleted, []);
});
