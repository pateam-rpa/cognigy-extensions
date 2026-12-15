const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const extension = require("../build/module.js").default;

const connection = { host: "example.test", username: "test", applicationToken: "dummy" };
const ticket = { callerEmail: "new@example.test", briefDescription: "Printer jam", externalNumber: "chat-4" };
const uuid = "e127ddc1-0df3-5ee4-9144-95f751bc13ee";
const incident = { id: uuid, number: "I 2" };
const noCaller = { message: "No caller found for callerLookup" };

// Each run owns a finite, in-memory response queue. Never let a test contact TOPdesk.
async function run(type, options, ...responses) {
	const node = extension.nodes.find(entry => entry.type === type);
	const config = Object.fromEntries(node.fields.map(field => [field.key, field.defaultValue]));
	Object.assign(config, { connection }, options);
	const calls = [];
	const events = [];
	const childConfigs = (node.dependencies?.children || []).map(type => ({ type, id: type }));
	const api = {
		setNextNode: branch => events.push({ branch }),
		addToInput: (key, value) => events.push({ key, value })
	};
	axios.defaults.adapter = async request => {
		calls.push(request);
		const reply = responses.shift();
		if (!reply) throw new Error("Unexpected HTTP request");
		if (reply instanceof Error) throw reply;
		const [status, data, onResponse] = reply;
		onResponse?.();
		const response = { status, data, config: request, headers: {}, statusText: String(status) };
		if (status >= 300) throw Object.assign(new Error("Mock failure"), { response });
		return response;
	};
	await node.function({ config, childConfigs, cognigy: { api, input: {}, context: {} } });
	assert.equal(responses.length, 0, "Unused responses");
	assert.equal(events.length, childConfigs.length ? 2 : 1, "Expected exactly one result and at most one branch");
	assert.equal(events.at(-1).key, config.inputKey, "Store after selecting the branch");
	return { calls, branch: events[0].branch, result: events.at(-1).value };
}

test("Check Connection requires a 200 version object", async () => {
	for (const reply of [[200, "4.2"], [200, {}], [200, { version: " " }], [201, { version: "4.2" }]]) {
		const { branch, result } = await run("checkConnection", {}, reply);
		assert.equal(branch, "onConnectionFailed");
		assert.equal(result.ok, false);
	}
});

test("Get projects top-level fields locally before measuring storage", async () => {
	const { branch, calls, result } = await run("getIncident", { identifier: uuid, identifierType: "id", fields: "number, closed" },
		[200, { ...incident, closed: false, request: "x".repeat(90000) }]);
	assert.equal(branch, "onFoundIncident");
	assert.deepEqual(result, { number: incident.number, closed: false });
	assert.equal(calls[0].params?.fields, undefined);
	for (const fields of ["caller.email", "constructor", "status,,number", "unsupported"]) {
		const invalid = await run("getIncident", { identifier: "I 2", fields });
		assert.equal(invalid.branch, "onErrorIncident");
		assert.equal(invalid.calls.length, 0);
	}
});

test("A projection cannot turn unrelated data into a successful incident response", async () => {
	for (const [type, response, branch] of [
		["getIncident", incident, "onErrorIncident"],
		["searchIncidents", [{ message: "not an incident" }], "onErrorIncidents"],
		["searchIncidents", [{ closed: false }, { id: uuid }], "onErrorIncidents"]
	]) {
		const runResult = await run(type, { identifier: "I 2", fields: "closed" }, [200, response]);
		assert.equal(runResult.branch, branch);
		assert.ok(runResult.result.error);
	}
	const { result, branch } = await run("searchIncidents", { fields: "number,closed,caller.email" }, [200, [{
		...incident, closed: false, caller: { email: ticket.callerEmail, name: "private" }, request: "x".repeat(90000)
	}]]);
	assert.equal(branch, "onFoundIncidents");
	assert.deepEqual(result.incidents, [{ number: incident.number, closed: false, caller: { email: ticket.callerEmail } }]);
	for (const fields of ["caller..email", "caller.constructor", "caller.prototype", "caller.__proto__", "unsupported"]) {
		const invalid = await run("searchIncidents", { fields });
		assert.equal(invalid.branch, "onErrorIncidents");
		assert.equal(invalid.calls.length, 0);
	}
});

test("Malformed or unexpected-success responses are errors, never empty lists", async () => {
	for (const [type, config, reply, expected] of [
		["getIncident", { identifier: "I 1" }, [204], "onErrorIncident"],
		["getIncident", { identifier: "I 1" }, [200, {}], "onErrorIncident"],
		["searchIncidents", {}, [200, [{ message: "wrong shape" }]], "onErrorIncidents"],
		["searchIncidents", {}, [206, []], "onErrorIncidents"],
		["searchIncidents", {}, [201, [incident]], "onErrorIncidents"],
		["listCategories", {}, [200, {}]],
		["lookupCallers", {}, [200, { results: [null] }]],
		["listProgressTrail", { identifier: "I 1" }, [200, "Sign in"]],
		["addIncidentAction", { identifier: "I 1", text: "Done" }, [200, {}]],
		["updateIncident", { identifier: "I 1", impact: "high" }, [202, incident]]
	]) {
		const { branch, result } = await run(type, config, reply);
		assert.equal(branch, expected, type);
		assert.ok(result.error, type);
	}
});

test("Both PATCH nodes accept a 201 by number and a 200 by ID", async () => {
	for (const type of ["updateIncident", "addIncidentAction"]) {
		for (const [identifierType, identifier, status] of [["id", uuid, 200], ["number", "I 2", 201]]) {
			const { calls, result } = await run(type, { identifierType, identifier, impact: "high", text: "Done" }, [status, incident]);
			assert.equal(calls[0].method, "patch");
			assert.deepEqual(result, incident);
		}
	}
});

test("Search expands only a partial search and allows a projected result without identity", async () => {
	for (const status of ["any", "firstLine", "secondLine", "partial"]) {
		const { branch, calls, result } = await run("searchIncidents", { status, fields: "closed" }, [200, [{ closed: false }]]);
		assert.equal(branch, "onFoundIncidents");
		assert.equal(calls[0].params.all, status === "partial" ? true : undefined);
		if (status === "partial") assert.match(calls[0].params.query, /status=="partial"/);
		assert.equal(result.hasMore, false);
	}
});

test("Partials inherit caller and description, support both main references and do not replay", async () => {
	for (const [input, mainIncident] of [
		[{ mainIncident: uuid }, { id: uuid }],
		[{ mainIncident: " I 1 " }, { number: "I 1" }],
		[{ additionalFields: { mainIncident: { id: uuid } } }, { id: uuid }],
		[{ callerEmail: ticket.callerEmail, additionalFields: '{"mainIncident":{"number":"I 1"}}' }, { number: "I 1" }]
	]) {
		const config = { status: "partial", ...input };
		const { branch, calls } = await run("createIncident", config, [201, incident]);
		assert.equal(branch, "onIncidentCreated");
		assert.deepEqual(JSON.parse(calls[0].data), { status: "partial", mainIncident });
		const rejected = await run("createIncident", config, [400, [noCaller]]);
		assert.equal(rejected.branch, "onIncidentFailed");
		assert.equal(rejected.calls.length, 1);
	}
});

test("Invalid partial data is rejected before resolving groups or posting", async () => {
	const partial = { status: "partial", mainIncident: "I 1" };
	for (const config of [
		{ status: "partial" },
		{ status: "partial", additionalFields: { mainIncident: { id: uuid, number: "I 1" } } },
		{ status: "partial", additionalFields: { mainIncident: { id: "invalid" } } },
		{ ...ticket, mainIncident: "I 1" },
		...["priority", "callType", "impact", "urgency"].map(field => ({ ...partial, [field]: "inherited" })),
		...["object", "branch", "location", "caller", "callerLookup", "priority"].map(field =>
			({ ...partial, additionalFields: { [field]: { id: uuid } } }))
	]) {
		const { branch, result, calls } = await run("createIncident", { ...config, operatorGroup: "Support" });
		assert.equal(branch, "onIncidentFailed");
		assert.ok(result.validationErrors.length);
		assert.equal(calls.length, 0);
	}
});

test("Unconfirmed writes retain the external number and never replay", async () => {
	for (const reply of [
		[200, incident], [201, {}], [201, { id: " " }], [201, { id: "x".repeat(90000) }],
		[201, { id: uuid, number: ["invalid"] }], [204], [500, { message: "service error" }],
		Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })
	]) {
		const { branch, result, calls } = await run("createIncident", ticket, reply);
		assert.equal(calls.length, 1);
		assert.equal(branch, "onIncidentFailed");
		assert.equal(result.created, false);
		assert.equal(result.unconfirmed, true);
		assert.equal(result.externalNumber, ticket.externalNumber);
	}
	const lookup = await run("createIncident", { ...ticket, operatorGroup: "Support" }, [500, {}]);
	assert.equal(lookup.result.unconfirmed, undefined);
	assert.equal(lookup.calls.length, 1);
	const invalid = await run("createIncident", { ...ticket, timeoutMs: "500" });
	assert.equal(invalid.result.unconfirmed, undefined);
	assert.equal(invalid.calls.length, 0);
});

test("Only a single known no-match response can trigger fallback", async () => {
	for (const reply of [[400, [noCaller, { message: "Second error" }]], [400, { ...noCaller, errorCode: "E_UNKNOWN" }],
		[404, noCaller], [403, noCaller], [400, { message: "Caller does not have the Caller role" }]]) {
		const { calls, branch, result } = await run("createIncident", ticket, reply);
		assert.equal(calls.length, 1);
		assert.equal(branch, "onIncidentFailed");
		assert.equal(result.callerFallbackUsed, false);
	}
	const fallback = await run("createIncident", ticket, [400, [noCaller]], [201, incident]);
	assert.equal(fallback.branch, "onIncidentCreated");
	assert.equal(fallback.result.callerFallbackUsed, true);
	assert.equal(fallback.calls.length, 2);
	assert.equal(JSON.parse(fallback.calls[1].data).caller.email, ticket.callerEmail);
});

test("String toggles preserve preview, action visibility and no-replay settings", async () => {
	const preview = await run("createIncident", { ...ticket, dryRun: "true", action: "internal", actionInvisibleForCaller: "true" });
	assert.equal(preview.calls.length, 0);
	assert.equal(preview.result.dryRun, true);
	assert.equal(preview.result.request.body.actionInvisibleForCaller, true);
	const disabled = await run("createIncident", { ...ticket, unregisteredCallerFallback: "false" }, [400, [noCaller]]);
	assert.equal(disabled.calls.length, 1);
	assert.equal(disabled.result.callerFallbackUsed, false);
	const invalid = await run("createIncident", { ...ticket, dryRun: "maybe" });
	assert.equal(invalid.calls.length, 0);
	assert.equal(invalid.branch, "onIncidentFailed");
	const action = await run("addIncidentAction", { identifier: "I 2", text: "internal", invisibleForCaller: "true" }, [201, incident]);
	assert.equal(JSON.parse(action.calls[0].data).actionInvisibleForCaller, true);
});

test("A spent node budget prevents writes after lookup or caller rejection", async () => {
	const now = Date.now;
	let clock = now();
	const useBudget = () => { clock += 17500; };
	Date.now = () => clock;
	try {
		for (const type of ["createIncident", "updateIncident"]) {
			const { calls, result } = await run(type, { ...ticket, identifier: "I 1", operatorGroup: "Support" },
				[200, { results: [{ id: uuid, name: "Support" }] }, useBudget]);
			assert.deepEqual(calls.map(call => call.method), ["get"]);
			assert.match(result.error.message, /time remaining/i);
			assert.equal(result.unconfirmed, undefined);
		}
		const retry = await run("createIncident", ticket, [400, [noCaller], useBudget]);
		assert.deepEqual(retry.calls.map(call => call.method), ["post"]);
		assert.match(retry.result.error.message, /time remaining/i);
		assert.equal(retry.result.unconfirmed, undefined);
		assert.equal(retry.result.callerFallbackUsed, false);
	} finally {
		Date.now = now;
	}
});

test("Confirmed large writes retain the receipt and dry runs preserve the success branch", async () => {
	const large = await run("createIncident", ticket, [201, { ...incident, request: "x".repeat(90000) }]);
	assert.equal(large.branch, "onIncidentCreated");
	assert.equal(large.result.created, true);
	assert.equal(large.result.number, incident.number);
	assert.equal(large.result.id, uuid);
	assert.ok(JSON.stringify(large.result).length < 62000);
	const dry = await run("createIncident", { ...ticket, dryRun: true });
	assert.equal(dry.branch, "onIncidentCreated");
	assert.equal(dry.result.created, false);
	assert.equal(dry.result.dryRun, true);
	assert.equal(dry.calls.length, 0);
});

test("128 concurrent creates isolate credentials, group resolution, outcomes and storage without replay", async t => {
	const node = extension.nodes.find(entry => entry.type === "createIncident");
	const original = axios.defaults.adapter;
	t.after(() => { axios.defaults.adapter = original; });
	const tenants = Array.from({ length: 128 }, (_, i) => ({
		i, host: `tenant-${i}.example.test`, calls: [], group: `Desk ${i}`, externalNumber: `chat-${i}`
	}));
	const byHost = new Map(tenants.map(row => [row.host, row]));
	const deferred = [];
	axios.defaults.adapter = async request => {
		const { host } = new URL(request.url);
		const { i, calls, group } = byHost.get(host);
		calls.push(request);
		if (request.method === "get") {
			// All executions reach the lookup before results are released in reverse order.
			await new Promise(resolve => deferred.push(resolve));
			return { status: 200, config: request, headers: {}, data: { results: [{ id: `group-${i}`, name: group }] } };
		}
		await new Promise(resolve => setImmediate(resolve));
		if (i % 4 === 1) throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" });
		const response = { status: 201, config: request, headers: {}, data: { id: `inc-${i}`, number: `I ${i}` } };
		if (i % 4 === 2) {
			throw Object.assign(new Error("rate limited"), { response: { ...response, status: 429, data: {} } });
		}
		if (i % 4 === 3) response.data = {};
		return response;
	};
	const pending = tenants.map(async ({ i, calls, host, group, externalNumber }) => {
		const branches = [];
		const writes = [];
		const cognigy = { input: {}, context: {}, api: {
			setNextNode: id => branches.push(id),
			addToInput: (key, value) => writes.push(["input", key, value]),
			addToContext: (key, value) => writes.push(["context", key, value])
		} };
		const childConfigs = node.dependencies.children.map(type => ({ type, id: `${i}-${type}` }));
		const storeLocation = i % 8 < 4 ? "input" : "context";
		const config = {
			...ticket, callerEmail: `caller${i}@example.test`, operatorGroup: group, externalNumber,
			connection: { host, username: `agent-${i}`, applicationToken: `dummy-${i}` },
			storeLocation, inputKey: `in${i}.ticket`, contextKey: `out${i}.ticket`
		};
		await node.function({ config, childConfigs, cognigy });
		assert.deepEqual(calls.map(call => call.method), ["get", "post"]);
		for (const request of calls) {
			const auth = Buffer.from(`agent-${i}:dummy-${i}`).toString("base64");
			assert.equal(request.headers.get("Authorization"), `Basic ${auth}`);
		}
		assert.equal(calls[0].params.name, group);
		const body = JSON.parse(calls[1].data);
		assert.equal(body.operatorGroup.id, `group-${i}`);
		assert.equal(body.externalNumber, externalNumber);
		assert.equal(body.callerLookup.email, config.callerEmail);
		const success = i % 4 === 0;
		assert.deepEqual(branches, [`${i}-${success ? "onIncidentCreated" : "onIncidentFailed"}`]);
		assert.equal(writes.length, 1);
		const [destination, key, result] = writes[0];
		assert.equal(destination, storeLocation);
		assert.equal(key, config[storeLocation + "Key"]);
		assert.deepEqual(cognigy[storeLocation], { [key.split(".")[0]]: { ticket: result } });
		assert.deepEqual(cognigy[storeLocation === "input" ? "context" : "input"], {});
		assert.equal(result.created, success);
		if (success) {
			assert.equal(result.id, `inc-${i}`);
		} else if (i % 4 === 2) {
			assert.equal(result.error.status, 429);
			assert.equal(result.unconfirmed, undefined);
		} else {
			assert.equal(result.unconfirmed, true);
			assert.equal(result.externalNumber, externalNumber);
			assert.match(result.error.message, i % 4 === 1 ? /timed out/i : /not confirmed/i);
		}
	});
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(deferred.length, tenants.length);
	deferred.reverse().forEach(release => release());
	await Promise.all(pending);
});
