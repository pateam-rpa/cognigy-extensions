const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const { nodes } = require("../build/module.js").default;
const { createDeadline, requestBudget, serializeStonlyError, stonlyRequest } = require("../build/lib/stonlyClient.js");
const { prepareResult, storeResult, validateStorage } = require("../build/lib/storage.js");

const connection = { apiKey: "fake-key", region: "eu" };
const storage = { storeLocation: "input", inputKey: "result.record", contextKey: "different.key" };
const max = 60 * 1024;
const originalAdapter = axios.defaults.adapter;

test.afterEach(() => { axios.defaults.adapter = originalAdapter; });

const respond = (data, status = 200) => {
	const requests = [];
	axios.defaults.adapter = async config => {
		requests.push(config);
		return { status, data, config, headers: {} };
	};
	return requests;
};

const run = async (type, config, cognigy = { input: {}, context: {} }) => {
	const writes = [];
	cognigy.api = {
		addToInput: (key, value) => writes.push(["input", key, value]),
		addToContext: (key, value, mode) => writes.push(["context", key, value, mode])
	};
	await nodes.find(node => node.type === type).function({ cognigy, config: { ...storage, connection, ...config } });
	return { cognigy, writes };
};

const basic = key => `Basic ${Buffer.from(`cognigy:${key}`).toString("base64")}`;

test("the API key only goes to a region host, without redirects or a custom base URL", async () => {
	const requests = respond({ items: [], existsNext: false });
	await stonlyRequest({ ...connection, region: "us", baseUrl: "https://other.example.test" }, {
		path: "/folder/guide", params: { folderId: 1 }
	});

	const [request] = requests;
	assert.equal(request.url, "https://public.us.stonly.com/api/v3/folder/guide");
	assert.equal(request.maxRedirects, 0);
	assert.ok(request.timeout > 0 && request.timeout <= 8000);
	assert.ok(request.signal);
	assert.ok(request.maxContentLength > 0);
	assert.equal(request.headers.get("Authorization"), basic("fake-key"));
	assert.match(request.headers.get("Cache-Control"), /no-store/);
});

test("ambient Axios defaults do not leak into Stonly requests", async t => {
	const requests = respond([]);
	axios.defaults.auth = { username: "other", password: "other" };
	axios.defaults.params = { tenant: "other" };
	axios.defaults.headers.common["X-Other"] = "other";
	t.after(() => {
		delete axios.defaults.auth;
		delete axios.defaults.params;
		delete axios.defaults.headers.common["X-Other"];
	});
	await stonlyRequest(connection, { path: "/guide/export", params: { contentId: "a" } });
	assert.equal(requests[0].auth, null);
	assert.deepEqual(requests[0].params, { contentId: "a" });
	assert.equal(requests[0].headers.get("X-Other"), undefined);
});

test("64 concurrent requests keep their own credentials and parameters", async () => {
	const requests = respond([]);
	await Promise.all(Array.from({ length: 64 }, (_item, index) =>
		stonlyRequest({ apiKey: `key-${index}` }, { path: "/guide/export", params: { contentId: `guide-${index}` } })));
	assert.equal(requests.length, 64);
	for (const request of requests) {
		assert.equal(request.headers.get("Authorization"), basic(request.params.contentId.replace("guide", "key")));
	}
});

test("the deadline bounds total time and stops a late request before dispatch", async t => {
	const now = Date.now();
	t.mock.method(Date, "now", () => now);
	const requests = respond([]);
	assert.equal(createDeadline(), now + 18000);
	assert.equal(requestBudget(now + 2100, 8000).timeout, 2100);
	assert.equal(requestBudget(now + 18000, 8000).timeout, 8000);
	await assert.rejects(stonlyRequest(connection, { path: "/guide/export", deadline: now + 999 }), /Insufficient time/);
	assert.equal(requests.length, 0);
});

test("errors are bounded and omit bodies, URLs, credentials and HTML", () => {
	const message = error => serializeStonlyError(error).error.message;
	assert.deepEqual(serializeStonlyError({ response: { status: 404, data: { message: "Language not found", debug: "private" } } }),
		{ error: { message: "Language not found", status: 404 } });
	assert.equal(message({ message: "Request failed", response: { status: 502, data: "<html>private</html>" } }), "Request failed");
	assert.match(message(new Error("<html><body>login</body></html>")), /Unexpected HTML/);
	assert.equal(message(new Error("Failed at https://example.test/path?x=1")), "Failed at [URL]");
	assert.doesNotMatch(message(new Error("apiKey: hidden\nhidden")), /hidden/);
	assert.doesNotMatch(message(new Error("Basic aGlkZGVu")), /aGlkZGVu/);
	assert.equal(message(new Error("x".repeat(5000))).length, 500);
	assert.equal(message({ code: "ERR_CANCELED", message: "canceled" }), "Stonly request timed out.");
	assert.equal(message(null), "Stonly request failed.");
});

test("the reason Stonly gives is kept in every known shape, without secrets or other fields", () => {
	const message = data => serializeStonlyError({ message: "Request failed", response: { status: 400, data } }).error.message;
	assert.equal(message("Team is required"), "Team is required");
	assert.equal(message({ error: "Bad folder", debug: "private" }), "Bad folder");
	assert.equal(message({ error: { message: "Bad folder", trace: "private" } }), "Bad folder");
	assert.equal(message({ message: ["One", "Two"] }), "One; Two");
	assert.equal(message({ message: "Invalid", errors: [{ message: "teamId is missing", path: "private" }] }), "Invalid; teamId is missing");
	assert.equal(message({ debug: "private" }), "Request failed");
	assert.equal(message({}), "Request failed");
	assert.doesNotMatch(message({ error: "token=hidden" }), /hidden/);
	assert.equal(message({ errors: Array(50).fill(0).map((_item, index) => `${index}${"x".repeat(900)}`) }).length, 500);
});

test("an HTML error page contributes only its title", () => {
	const message = data => serializeStonlyError({ message: "Request failed", response: { status: 400, data } }).error.message;
	assert.equal(
		message("<html>\r\n<head><title>400 Request Header Or Cookie Too Large</title></head><body>private</body></html>"),
		"400 Request Header Or Cookie Too Large"
	);
	assert.equal(message("<html><head><title></title></head><body>private</body></html>"), "Request failed");
});

test("an oversized API key is named as the problem and never sent", async () => {
	const requests = respond({ items: [], existsNext: false });
	const request = apiKey => stonlyRequest({ ...connection, apiKey }, { path: "/folder/guide" });
	await assert.rejects(request("k".repeat(4097)), error => {
		assert.match(error.message, /too long \(4097 characters\)/);
		assert.doesNotMatch(error.message, /kkk/);
		return true;
	});
	assert.equal(requests.length, 0);
	await request("k".repeat(4096));
	assert.equal(requests.length, 1);
});

test("List Guides sends its filters and stores the result", async () => {
	const data = { items: [{ entityId: "a" }], itemsCounter: 1, existsNext: false };
	const requests = respond(data);
	const { cognigy, writes } = await run("listGuidesInFolder", {
		folderId: "10", page: "0", limit: "25", names: "one, two", recursive: "true", guideStatus: ""
	});
	assert.deepEqual(requests[0].params, { folderId: 10, page: 0, limit: 25, names: ["one", "two"], recursive: true });
	assert.deepEqual(writes, [["input", "result.record", data]]);
	assert.deepEqual(cognigy.input.result.record, data);
});

test("Export Guide sends its options and honours the context key", async () => {
	const steps = [{ id: 1, type: "regular", title: "A", content: "B", nextSteps: [], tags: [] }];
	const requests = respond(steps);
	const { cognigy, writes } = await run("exportGuide", { contentId: "a", language: "nl", storeLocation: "context" });
	assert.deepEqual(requests[0].params, { contentId: "a", language: "nl" });
	assert.deepEqual(writes, [["context", "different.key", steps, "simple"]]);
	assert.deepEqual(cognigy.context.different.key, steps);
});

test("malformed or unexpected responses are stored as errors, never as results", async () => {
	const list = { folderId: "10", page: "0", limit: "25" };
	for (const [type, config, data, status] of [
		["listGuidesInFolder", list, "<html>sign in</html>"],
		["listGuidesInFolder", list, {}],
		["listGuidesInFolder", list, { items: [] }],
		["listGuidesInFolder", list, { items: [{ entityName: "No ID" }], existsNext: false }],
		["listGuidesInFolder", list, { items: [], existsNext: false }, 202],
		["exportGuide", { contentId: "a" }, { message: "sign in" }],
		["exportGuide", { contentId: "a" }, [{ title: "No ID or type" }]]
	]) {
		respond(data, status);
		const { writes } = await run(type, config);
		assert.equal(writes.length, 1);
		assert.match(writes[0][2].error.message, /Invalid Stonly|Unexpected Stonly/);
	}
});

test("invalid node settings are stored as errors without a request", async () => {
	const requests = respond([]);
	for (const [type, config] of [
		["listGuidesInFolder", { folderId: "abc" }],
		["listGuidesInFolder", { folderId: "1", limit: "101" }],
		["listGuidesInFolder", { folderId: "1", tags: "a,b,c,d,e,f" }],
		["exportGuide", { contentId: " " }],
		["exportGuide", { contentId: "a", connection: { apiKey: "x", region: "mars" } }]
	]) {
		const { writes } = await run(type, config);
		assert.ok(writes[0][2].error.message);
	}
	assert.equal(requests.length, 0);
});

test("storage counts encoded bytes and stores a clear error for an oversized export", async () => {
	const value = { text: "é".repeat((max - 12) / 2) + "x" };
	assert.equal(Buffer.byteLength(JSON.stringify(value)), max);
	assert.equal(prepareResult(value), value);
	assert.throws(() => prepareResult({ text: `${value.text}x` }), /60 KiB/);

	respond([{ id: 1, type: "regular", content: "x".repeat(max) }]);
	const { writes } = await run("exportGuide", { contentId: "a" });
	assert.match(writes[0][2].error.message, /60 KiB/);
});

test("storage replaces only its leaf and rejects unsafe paths before a request", async () => {
	const requests = respond([]);
	for (const inputKey of ["__proto__.x", "a..b", "a[0]", "a.constructor", "text.child"]) {
		await assert.rejects(run("exportGuide", { contentId: "a", inputKey }, { input: { text: "value" }, context: {} }), /storage path/);
	}
	assert.equal(requests.length, 0);

	const cognigy = { input: { result: { keep: 1, record: "old" } }, context: {}, api: { addToInput: () => undefined } };
	validateStorage(cognigy, storage);
	storeResult(cognigy, storage, "new");
	assert.deepEqual(cognigy.input, { result: { keep: 1, record: "new" } });
});
