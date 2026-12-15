const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const {
	topdeskKnowledgeConnector, resolveKnowledgeScope, buildExternalIdentifier, isVisibleNow
} = require("../build/knowledge-connectors/topdeskKnowledgeConnector.js");
const { stripHtml, chunkText } = require("../build/lib/text.js");

const connection = { host: "acme.example.test", username: "test", applicationToken: "mock" };
const scopeFor = options => resolveKnowledgeScope({
	origin: connection.host, visibility: "ssp", includeNews: false, includeOperatorComments: false, statusNames: [], ...options
});
const sourceFor = options => ({
	name: "Previous article", knowledgeSourceId: "old", chunkCount: 1,
	externalIdentifier: buildExternalIdentifier(scopeFor(options).scopeKey, "old")
});
const visible = { sspVisibility: "VISIBLE", sspVisibilityFilteredOnBranches: false };
const article = {
	id: "ki-1", number: "KI 0001", visibility: visible,
	translation: { language: "en", modificationDate: "2026-03-01T10:00:00Z",
		content: { title: "Title", content: "x".repeat(900), commentsForOperators: "Internal only" } }
};
const page = (...items) => [200, { item: items }];

// Each run gets an isolated HTTP transcript and a fake Knowledge API.
async function sync(responses, config = {}, sources = [], unchangedHash, overrides = {}) {
	const requests = [], deleted = [], upserts = [], chunks = [];
	const api = {
		async deleteKnowledgeSource(params) { deleted.push(params.knowledgeSourceId); },
		async upsertKnowledgeSource(params) {
			upserts.push(params);
			return unchangedHash === params.contentHashOrTimestamp ? null : { knowledgeSourceId: "new" };
		},
		async createKnowledgeChunk(params) { chunks.push(params); },
		...overrides
	};
	const previous = axios.defaults.adapter;
	axios.defaults.adapter = async request => {
		const response = responses[requests.length];
		requests.push(request);
		assert.ok(response, "Unexpected HTTP request");
		return { status: response[0], data: response[1], config: request, headers: {} };
	};
	let error;
	try {
		await topdeskKnowledgeConnector.function({ config: { connection, ...config }, sources, api });
	} catch (e) {
		error = e;
	} finally {
		axios.defaults.adapter = previous;
	}
	return { requests, deleted, upserts, chunks, error };
}

test("Only a complete, validated crawl can remove old sources", async () => {
	for (const responses of [
		[[200, []]], [[204, ""]], [[200, { item: [], next: "?start=100" }]], [[206, { item: [] }]],
		[[200, { item: [article], next: true }]], [page({ id: " " })], [page(article, article)],
		[[206, { item: [article] }], [200, { items: [] }]],
		[[206, { item: [article] }], page()],
		[[206, { item: [article] }], page(article)]
	]) {
		const result = await sync(responses, {}, [sourceFor()]);
		assert.match(result.error?.message, /Failed to list/);
		assert.deepEqual(result.deleted, []);
		assert.deepEqual(result.upserts, []);
	}
	const complete = await sync([page()], {}, [sourceFor(), sourceFor({ language: "nl" })]);
	assert.ifError(complete.error);
	assert.deepEqual(complete.deleted, ["old"]);
	const conflictingProbe = await sync([[206, { item: [article] }], page()], {maxItems: 1}, [sourceFor()]);
	assert.match(conflictingProbe.error?.message, /contradicts/);
	assert.deepEqual(conflictingProbe.deleted, []);
});

test("A 1,000-item crawl uses ten consecutive pages and a one-row probe before cleanup", async () => {
	const items = Array.from({ length: 1001 }, (_, index) => ({
		...article, id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, number: `KI ${index}`,
		status: { name: "Published" }, translation: { ...article.translation, content: {
			title: `Guide ${index}`, content: "<p>Use your service portal to submit a support request.</p>".repeat(56)
		} }
	}));
	for (const total of [1000, 1001]) {
		const responses = Array.from({ length: 10 }, (_, index) => {
			const start = 100 * index;
			const more = start + 100 < total;
			return [more ? 206 : 200, {
				item: items.slice(start, start + 100),
				next: more ? `/services/knowledge-base-v1/knowledgeItems?start=${start + 100}&page_size=100` : undefined
			}];
		});
		responses.push(page(...items.slice(1000, total)));
		const result = await sync(responses, { maxItems: 1000 }, [sourceFor()]);
		assert.ifError(result.error);
		assert.deepEqual(result.requests.map(r => [r.params.start, r.params.page_size]),
			Array.from({ length: 11 }, (_, i) => [100 * i, i === 10 ? 1 : 100]));
		assert.equal(result.upserts.length, 1000);
		assert.equal(new Set(result.upserts.map(s => s.externalIdentifier)).size, 1000);
		assert.equal(new Set(result.upserts.map(s => s.name)).size, 1000);
		assert.equal(result.chunks.length, 3000);
		assert.ok(result.chunks.every(c => c.text.length <= 2000));
		assert.deepEqual(result.deleted, total === 1000 ? ["old"] : []);
	}
});

test("Failed or ambiguous writes halt the run before cleanup", async () => {
	let attempts = 0;
	const failure = await sync([page(article, { ...article, id: "ki-2" })], { maxChunkCharacters: 500 }, [sourceFor()], undefined, {
		async createKnowledgeChunk() {
			if (++attempts === 2) throw new Error("Write failed");
		}
	});
	assert.match(failure.error?.message, /chunk 2\/3/);
	assert.equal(attempts, 2);
	assert.equal(failure.upserts.length, 1);
	assert.deepEqual(failure.deleted, []);

	const ambiguous = await sync([page(article)], {}, [sourceFor()], undefined, { async upsertKnowledgeSource() { return {}; } });
	assert.match(ambiguous.error?.message, /source ID/);
	assert.deepEqual(ambiguous.chunks, []);
	assert.deepEqual(ambiguous.deleted, []);
});

test("Cleanup skips malformed source IDs and stops after the first failed deletion", async () => {
	const old = sourceFor();
	const sources = ["", "one", "two", "three"].map(id => ({
		...old, knowledgeSourceId: id || "unknown", externalIdentifier: buildExternalIdentifier(scopeFor().scopeKey, id)
	}));
	const attempts = [];
	const result = await sync([page()], {}, sources, undefined, {
		async deleteKnowledgeSource({ knowledgeSourceId }) {
			attempts.push(knowledgeSourceId);
			if (knowledgeSourceId === "two") throw new Error("Failed at https://example.test/secret");
		}
	});
	assert.deepEqual(attempts, ["one", "two"]);
	assert.match(result.error?.message, /stale TOPdesk/);
	assert.doesNotMatch(result.error.message, /secret/);
});

test("An inconsistent list envelope or continuation offset never authorizes cleanup", async () => {
	for (const response of [
		{ item: [], error: "unavailable" }, { item: [], hasMore: true },
		{ item: [], prev: "?start=10" }, { item: [article], next: "?start=5" },
		{ item: [article], next: "?start=1&start=3" }
	]) {
		const result = await sync([[200, response], page({ ...article, id: "ki-2" })], {}, [sourceFor()]);
		assert.match(result.error?.message, /Failed to list/);
		assert.deepEqual(result.deleted, []);
		assert.deepEqual(result.upserts, []);
	}
});

test("Validate detail identity, body, and audience before using fallback content", async () => {
	const summary = page({ id: article.id, visibility: visible });
	for (const detail of [
		[200, { id: article.id }], [200, { ...article, id: "other" }], [200, "<html>Login</html>"],
		[200, { ...article, visibility: undefined }], [206, article]
	]) {
		const result = await sync([summary, detail], {}, [sourceFor()]);
		assert.match(result.error?.message, /Failed to read/);
		assert.deepEqual(result.deleted, []);
		assert.deepEqual(result.upserts, []);
	}
	const restricted = await sync([summary, [200, { ...article, visibility: { ...visible, sspVisibilityFilteredOnBranches: true } }]]);
	assert.ifError(restricted.error);
	assert.deepEqual(restricted.upserts, []);
});

test("A cap probe, detail, and both parent filters follow the TOPdesk Knowledge API contract", async () => {
	const summary = page({ id: article.id, visibility: visible });
	for (const [options, expected] of [
		[{ parentNumber: "KI 42" }, 'parent.number=="KI 42"'],
		[{ parentId: "8a221fd9-86a6-4673-bf31-72f1496505b5" }, 'parent.id=="8a221fd9-86a6-4673-bf31-72f1496505b5"']
	]) {
		const result = await sync([summary, page({ id: "ki-2" }), [200, article]], { ...options, maxItems: 1 }, [sourceFor(options)]);
		assert.ifError(result.error);
		assert.equal(result.upserts.length, 1);
		assert.deepEqual(result.deleted, []);
		assert.deepEqual(result.requests.map(r => r.headers.get("Accept")), [
			"application/x.topdesk-kb-ki-list-v1+json",
			"application/x.topdesk-kb-ki-list-v1+json",
			"application/x.topdesk-kb-ki-v1+json"
		]);
		for (const request of result.requests.slice(0, 2)) {
			assert.ok(request.params.query.endsWith(expected));
			assert.match(request.params.query, /visibility\.sspVisibilityFilteredOnBranches==false/);
		}
	}
	const invalid = await sync([], { parentId: "id", parentNumber: "number" });
	assert.match(invalid.error?.message, /Parent ID or Parent Item Number/);
	assert.equal(invalid.requests.length, 0);
});

test("SSP imports exclude private items and require explicit branch and period evidence", async () => {
	const timed = { ...visible, sspVisibility: "VISIBLE_IN_PERIOD", sspVisibleUntil: "2099-12-01T00:00:00Z" };
	for (const visibility of [
		undefined, { sspVisibility: "VISIBLE" }, { ...visible, sspVisibility: "UNKNOWN" },
		{ sspVisibilityFilteredOnBranches: true },
		timed, { ...timed, sspVisibleFrom: "2026-02-31T00:00:00Z" }, { ...timed, sspVisibleFrom: "invalid" },
		{ ...timed, sspVisibleFrom: "2100-01-01T00:00:00Z" }
	]) {
		const result = await sync([page({ ...article, visibility })], {}, [sourceFor()]);
		assert.match(result.error?.message, /visibility information/);
		assert.deepEqual(result.deleted, []);
		assert.deepEqual(result.upserts, []);
	}
	assert.equal(isVisibleNow({ visibility: { ...visible, sspVisibility: "NOT_VISIBLE" } }, "ssp"), false);
	const interval = { visibility: { ...timed, sspVisibleFrom: "2026-01-01T00:00:00Z" } };
	assert.equal(isVisibleNow(interval, "ssp", new Date("2025-12-31T23:59:59Z")), false);
	assert.equal(isVisibleNow(interval, "ssp", new Date("2026-01-01T00:00:00Z")), true);
});

test("A complete SSP run retires previously indexed items that expired or became restricted", async () => {
	const items = [
		{ ...article, id: "expired", visibility: { ...visible, sspVisibility: "VISIBLE_IN_PERIOD",
			sspVisibleFrom: "1999-01-01T00:00:00Z", sspVisibleUntil: "2000-01-01T00:00:00Z" } },
		{ ...article, id: "restricted", visibility: { ...visible, sspVisibilityFilteredOnBranches: true } },
		article
	];
	const sources = items.map(({ id }) => ({
		...sourceFor(), knowledgeSourceId: id, externalIdentifier: buildExternalIdentifier(scopeFor().scopeKey, id)
	}));
	const result = await sync([page(...items)], {}, sources);
	assert.ifError(result.error);
	assert.deepEqual(result.deleted, ["expired", "restricted"]);
	assert.deepEqual(result.chunks.map(c => c.data.itemId), [article.id]);
});

test("Public import requires positive evidence and internal comments require operator mode", async () => {
	const published = { ...article, visibility: { publicKnowledgeItem: true } };
	const privateItem = { ...article, id: "private", visibility: { publicKnowledgeItem: false } };
	const result = await sync([page(published, privateItem)], { visibility: "public" });
	assert.ifError(result.error);
	assert.equal(result.chunks.length, 1);
	assert.equal(result.chunks[0].data.itemId, article.id);
	assert.doesNotMatch(result.chunks[0].text, /Internal only/);
	assert.doesNotMatch(result.requests[0].params.fields, /commentsForOperators/);
	for (const visibility of ["ssp", "public"]) {
		const invalid = await sync([], { visibility, includeOperatorComments: true });
		assert.match(invalid.error?.message, /Operator visibility/);
		assert.equal(invalid.requests.length, 0);
	}
	const operator = await sync([page(privateItem)], { visibility: "operator", includeOperatorComments: true });
	assert.ifError(operator.error);
	assert.match(operator.requests[0].params.fields, /commentsForOperators/);
	assert.match(operator.chunks[0].text, /Internal only/);
});

test("Source ownership is stable per origin and blocks changed tenants or audiences", async () => {
	assert.equal(scopeFor().scopeKey, scopeFor({ origin: "https://ACME.example.test:443/tas" }).scopeKey);
	for (const previous of [{ origin: "other.example.test" }, { visibility: "operator" }]) {
		const result = await sync([], {}, [sourceFor(previous)]);
		assert.match(result.error?.message, /separate Knowledge Store/);
		assert.equal(result.requests.length, 0);
		assert.deepEqual(result.deleted, []);
	}
	const first = await sync([page(article)]);
	const filtered = await sync([page(article)], { statusNames: ["Published"] }, [sourceFor()]);
	assert.ifError(first.error);
	assert.ifError(filtered.error);
	assert.notEqual(first.upserts[0].name, filtered.upserts[0].name);
	assert.notEqual(first.upserts[0].externalIdentifier, filtered.upserts[0].externalIdentifier);
	assert.deepEqual(filtered.deleted, []);
});

test("Sync hashes the ordered chunks, metadata, source name, and tags", async () => {
	const { upserts: [first] } = await sync([page(article)], { maxChunkCharacters: 600 });
	const unchanged = await sync([page(article)], { maxChunkCharacters: 600 }, [], first.contentHashOrTimestamp);
	assert.ifError(unchanged.error);
	assert.deepEqual(unchanged.chunks, []);
	for (const [item, settings] of [
		[article, { maxChunkCharacters: 500 }], [article, { tags: ["updated"] }],
		[article, { knowledgeSourcePrefix: "Changed" }], [{ ...article, status: { name: "Published" } }, {}]
	]) {
		const changed = await sync([page(item)], { maxChunkCharacters: 600, ...settings }, [], first.contentHashOrTimestamp);
		assert.ifError(changed.error);
		assert.equal(changed.upserts[0].externalIdentifier, first.externalIdentifier);
		assert.equal(changed.chunks.length, first.chunkCount);
		assert.notEqual(changed.upserts[0].contentHashOrTimestamp, first.contentHashOrTimestamp);
	}
});

test("Malformed numeric entities mark only the affected item and do not interrupt a batch", async () => {
	assert.equal(stripHtml("&#xD800; &#1114112; &#x1F600;"), "\ufffd \ufffd \u{1f600}");
	assert.deepEqual(chunkText(stripHtml("abc&#x1F600;"), 4), ["abc", "\u{1f600}"]);
	const malformed = { id: "bad", visibility: visible, content: "Before &#1114112; after" };
	const result = await sync([page(malformed, article)]);
	assert.ifError(result.error);
	assert.equal(result.chunks[0].text, "Before \ufffd after");
	assert.equal(result.chunks[0].data.invalidHtmlEntity, true);
	assert.equal(result.chunks[1].data.invalidHtmlEntity, undefined);
});

test("Text conversion preserves literal comparisons and unknown entities while stripping markup", () => {
	assert.equal(stripHtml("<p>Use 0 < x and x > 2</p><b>&constructor;</b>"), "Use 0 < x and x > 2\n&constructor;");
	assert.equal(stripHtml("A<style>hidden</style>B<script>unterminated"), "A B");
	const comparisons = "a < b ".repeat(8000);
	assert.equal(stripHtml(comparisons), comparisons.trim());
});
