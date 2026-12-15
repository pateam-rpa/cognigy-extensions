const assert = require("assert");
const axios = require("axios");

const extension = require("../build/module.js").default;
const { fiqlAnd, fiqlEquals, fiqlIn, quoteFiqlValue } = require("../build/lib/fiql.js");
const { storeResult } = require("../build/lib/storage.js");
const { chunkText, stripHtml } = require("../build/lib/text.js");
const { integerInRange } = require("../build/lib/validation.js");
const {
	incidentPath,
	normalizeBaseUrl,
	serializeTopdeskError,
	toTopdeskHtml
} = require("../build/lib/topdeskClient.js");
const {
	buildIncidentPayload,
	createIncident,
	validateIncidentInput
} = require("../build/nodes/incidents/createIncident.js");
const { buildIncidentQuery } = require("../build/nodes/incidents/searchIncidents.js");
const { buildIncidentPatch, buildProgressEntry } = require("../build/nodes/incidents/updateIncident.js");
const { decodeBase64File } = require("../build/nodes/attachments/attachments.js");
const { normalizeLookupResult } = require("../build/nodes/discovery/discovery.js");
const { validateWebhookPath } = require("../build/nodes/webhook/triggerActionSequence.js");
const {
	buildItemText,
	buildKnowledgeQuery,
	deleteStaleSources,
	isVisibleNow,
	listKnowledgeItems,
	resolveKnowledgeScope,
	validateLanguage,
	validateVisibility
} = require("../build/knowledge-connectors/topdeskKnowledgeConnector.js");

const TOKEN = "app-token-secret";
const connection = {
	host: "topdesk.example.test",
	username: "api-user",
	applicationToken: TOKEN
};
const expectedAuth = `Basic ${Buffer.from(`api-user:${TOKEN}`).toString("base64")}`;

// ---------------------------------------------------------------------------
// Mock HTTP helpers
// ---------------------------------------------------------------------------

const readHeader = (headers, key) => {
	if (headers && typeof headers.get === "function") {
		return headers.get(key);
	}

	return headers && (headers[key] || headers[key.toLowerCase()]);
};

const reply = (config, status, data) => {
	const response = { config, data, headers: {}, status, statusText: String(status) };

	if (status >= 300) {
		const error = new Error(`Request failed with status code ${status}`);
		error.response = response;
		error.config = config;
		throw error;
	}

	return response;
};

const withAxiosAdapter = async (adapter, callback) => {
	const originalAdapter = axios.defaults.adapter;
	axios.defaults.adapter = adapter;

	try {
		await callback();
	} finally {
		axios.defaults.adapter = originalAdapter;
	}
};

const pathOf = config => new URL(config.url).pathname;

const fakeCognigy = () => {
	const cognigy = {
		input: {},
		context: {},
		nextNode: null,
		api: {
			addToInput: () => undefined,
			addToContext: () => undefined,
			setNextNode: id => {
				cognigy.nextNode = id;
			}
		}
	};

	return cognigy;
};

const childConfigsFor = types => types.map(type => ({ id: `${type}-id`, type }));

const storage = key => ({ storeLocation: "input", inputKey: key, contextKey: key });

// ---------------------------------------------------------------------------
// Registration and descriptors
// ---------------------------------------------------------------------------

const connectionTypes = extension.connections.map(item => item.type);
const knowledgeTypes = (extension.knowledge || []).map(item => item.type);
const nodeTypes = extension.nodes.map(node => node.type);
const nodeByType = type => extension.nodes.find(node => node.type === type);

assert.deepStrictEqual(connectionTypes, ["topdesk-basic"]);
assert.deepStrictEqual(extension.connections[0].fields.map(field => field.fieldName), ["host", "username", "applicationToken", "allowedDownloadOrigins", "allowedWebhookPaths"]);
assert.deepStrictEqual(knowledgeTypes, ["topdeskKnowledgeConnector"]);

[
	"createIncident", "onIncidentCreated", "onIncidentFailed",
	"getIncident", "onFoundIncident", "onNotFoundIncident", "onErrorIncident",
	"searchIncidents", "onFoundIncidents", "onNotFoundIncidents", "onErrorIncidents",
	"updateIncident", "addIncidentAction", "listProgressTrail",
	"listIncidentAttachments", "uploadIncidentAttachment",
	"listCallTypes", "listEntryTypes", "listCategories", "listSubcategories", "listImpacts",
	"listUrgencies", "listPriorities", "listProcessingStatuses", "listClosureCodes",
	"lookupOperatorGroups", "lookupOperators", "lookupCallers",
	"triggerActionSequence",
	"checkConnection", "onConnectionOk", "onConnectionFailed"
].forEach(type => assert(nodeTypes.includes(type), `${type} node is not registered.`));
assert.strictEqual(new Set(nodeTypes).size, nodeTypes.length, "Node types must be unique.");

assert.deepStrictEqual(nodeByType("createIncident").dependencies.children, ["onIncidentCreated", "onIncidentFailed"]);
assert.deepStrictEqual(nodeByType("getIncident").dependencies.children, ["onFoundIncident", "onNotFoundIncident", "onErrorIncident"]);
assert.deepStrictEqual(nodeByType("searchIncidents").dependencies.children, ["onFoundIncidents", "onNotFoundIncidents", "onErrorIncidents"]);
assert.deepStrictEqual(nodeByType("checkConnection").dependencies.children, ["onConnectionOk", "onConnectionFailed"]);

extension.nodes.forEach(node => {
	(node.fields || []).forEach(field => {
		if (field.type === "connection") {
			assert.strictEqual(field.params.connectionType, "topdesk-basic", `${node.type} uses the wrong connection type.`);
		}
	});
});

// Every node field type must be one Cognigy accepts on upload (list read from the installed SDK typings).
const descriptorTypings = require("fs").readFileSync(require.resolve("@cognigy/extension-tools/build/interfaces/descriptor.d.ts"), "utf8");
const nodeFieldTypesMatch = descriptorTypings.match(/nodeFieldTypes: readonly \[([^\]]+)\]/);
assert(nodeFieldTypesMatch, "Could not read nodeFieldTypes from @cognigy/extension-tools typings.");
const allowedNodeFieldTypes = nodeFieldTypesMatch[1].split(",").map(type => type.trim().replace(/"/g, ""));
extension.nodes.forEach(node => {
	(node.fields || []).forEach((field, index) => {
		assert(allowedNodeFieldTypes.includes(field.type), `${node.type} fields[${index}] (${field.key}) has invalid type "${field.type}".`);
	});
});

// No customer-specific defaults in the published package.
const createDefaults = Object.fromEntries(nodeByType("createIncident").fields.map(field => [field.key, field.defaultValue]));
assert.strictEqual(createDefaults.dryRun, false);
assert.strictEqual(createDefaults.status, "firstLine");
["callerEmail", "briefDescription", "entryType", "callType", "category", "subcategory", "priority", "operatorGroup", "processingStatus"]
	.forEach(key => assert(!createDefaults[key], `Create Incident ${key} should have no default.`));

const knowledge = extension.knowledge[0];
assert.strictEqual(knowledge.label, "TOPdesk Knowledge Items");
assert.strictEqual(typeof knowledge.function, "function");
assert.deepStrictEqual(knowledge.sections, [], "Knowledge connector should not define custom sections.");
assert.deepStrictEqual(knowledge.form, [], "Knowledge connector should not define a custom form.");
const knowledgeDefaults = Object.fromEntries(knowledge.fields.map(field => [field.key, field.defaultValue]));
assert.strictEqual(knowledgeDefaults.knowledgeSourcePrefix, "TOPdesk");
assert.strictEqual(knowledgeDefaults.visibility, "ssp");
assert.strictEqual(knowledgeDefaults.includeNews, false);
assert.strictEqual(knowledgeDefaults.includeOperatorComments, false);
assert.strictEqual(knowledgeDefaults.maxItems, 100);
assert.strictEqual(knowledgeDefaults.maxChunkCharacters, 2000);
assert.deepStrictEqual(knowledgeDefaults.tags, ["topdesk", "knowledge"]);
knowledge.fields.forEach(field => {
	assert.strictEqual(typeof field.label, "string", `${field.key} label should be a plain string.`);

	if (field.description !== undefined) {
		assert.strictEqual(typeof field.description, "string", `${field.key} description should be a plain string.`);
	}
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

assert.strictEqual(normalizeBaseUrl("topdesk.example.test"), "https://topdesk.example.test");
assert.strictEqual(normalizeBaseUrl("https://topdesk.example.test/tas/"), "https://topdesk.example.test");
assert.throws(() => normalizeBaseUrl("http://localhost:8080"), /must use https/);
assert.throws(() => normalizeBaseUrl("http://topdesk.example.test"), /must use https/);
assert.throws(() => normalizeBaseUrl(""), /TOPdesk Host is required/);

assert.strictEqual(incidentPath("number", "I 2411 012"), "/tas/api/incidents/number/I%202411%20012");
assert.strictEqual(incidentPath("id", "a/b"), "/tas/api/incidents/id/a%2Fb");
assert.strictEqual(toTopdeskHtml("a < b & c\nnext"), "a &lt; b &amp; c<br>next");

assert.strictEqual(quoteFiqlValue("say \"hi\" \\ bye"), "\"say \\\"hi\\\" \\\\ bye\"");
assert.strictEqual(fiqlEquals("caller.email", "a@b.c"), "caller.email==\"a@b.c\"");
assert.strictEqual(fiqlIn("status.name", ["A", "B"]), "status.name=in=(\"A\",\"B\")");
assert.strictEqual(fiqlAnd([undefined, "a==1", "", "b==2,c==3"]), "a==1;(b==2,c==3)");
assert.strictEqual(fiqlAnd([]), undefined);

assert.strictEqual(
	buildIncidentQuery({ callerEmail: "a@b.c", status: "any", closed: "false", query: "priority.name==P1" }),
	"caller.email==\"a@b.c\";closed==false;priority.name==P1"
);
assert.strictEqual(buildIncidentQuery({ status: "firstLine", closed: "" }), "status==\"firstLine\"");

const incidentInput = {
	callerEmail: " caller@example.test ",
	briefDescription: "Laptop does not start",
	request: "Line 1\n<b>Line 2</b>",
	action: "",
	actionInvisibleForCaller: true,
	category: "Hardware",
	priority: "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
	additionalFields: { optionalFields1: { text1: "x" }, briefDescription: "overridden" }
};
assert.deepStrictEqual(buildIncidentPayload(incidentInput, "og-1"), {
	optionalFields1: { text1: "x" },
	status: "firstLine",
	callerLookup: { email: "caller@example.test" },
	briefDescription: "Laptop does not start",
	request: "Line 1<br>&lt;b&gt;Line 2&lt;/b&gt;",
	category: { name: "Hardware" },
	priority: { id: "3f2504e0-4f89-11d3-9a0c-0305e82c3301" },
	operatorGroup: { id: "og-1" }
});
assert.deepStrictEqual(buildIncidentPayload(incidentInput, undefined, true).caller, {
	email: "caller@example.test",
	dynamicName: "caller@example.test"
});
assert.deepStrictEqual(validateIncidentInput({ callerEmail: "nope", briefDescription: "x".repeat(81) }), [
	"Brief Description is longer than 80 characters (81).",
	"Caller Email is not a valid email address."
]);

assert.throws(() => buildIncidentPatch({ patchFields: "{}" }), /at least one field/);
assert.deepStrictEqual(buildIncidentPatch({ priority: "P1", externalNumber: "conv-1" }, "og-2"), {
	priority: { name: "P1" },
	operatorGroup: { id: "og-2" },
	externalNumber: "conv-1"
});
assert.deepStrictEqual(buildProgressEntry({ text: "Done\nthanks", entryKind: "action", invisibleForCaller: true }), {
	action: "Done<br>thanks",
	actionInvisibleForCaller: true
});
assert.deepStrictEqual(buildProgressEntry({ text: "More info", entryKind: "request", invisibleForCaller: true }), {
	request: "More info"
});

assert.strictEqual(decodeBase64File("data:text/plain;base64,aGVsbG8=").toString(), "hello");
assert.throws(() => decodeBase64File("not base64!"), /valid base64/);

assert.deepStrictEqual(normalizeLookupResult([{ id: "1" }]), { items: [{ id: "1" }], count: 1 });
assert.deepStrictEqual(normalizeLookupResult({ results: [{ id: "2" }] }), { items: [{ id: "2" }], count: 1 });
assert.throws(() => normalizeLookupResult(null), /lookup response/);

assert.strictEqual(validateWebhookPath("/services/action-v1/api/webhooks/chatbot"), "/services/action-v1/api/webhooks/chatbot");
["https://evil.example/x", "//evil.example/x", "/services/../tas", "/a%2e%2e/b", "/a\\b", "services/x"]
	.forEach(path => assert.throws(() => validateWebhookPath(path), /Webhook Path/, path));

assert.throws(() => integerInRange("1e3", "Limit", 10, 1, 100), /Limit must be an integer/);
assert.strictEqual(stripHtml("<p>One</p><p>Two&nbsp;&amp; three</p>"), "One\nTwo & three");
assert.deepStrictEqual(chunkText("a".repeat(30), 10).length, 3);

// Errors: TOPdesk message extracted, credentials never included.
const tokenError = new Error("Request failed with status code 400");
tokenError.config = { headers: { Authorization: expectedAuth } };
tokenError.response = { status: 400, data: [{ message: "Invalid priority", errorCode: "E1" }] };
const serialized = serializeTopdeskError(tokenError);
assert.deepStrictEqual(serialized.error.message, "Invalid priority");
assert.strictEqual(serialized.error.status, 400);
assert.strictEqual(serialized.error.errorCode, "E1");
assert(!JSON.stringify(serialized).includes(TOKEN) && !JSON.stringify(serialized).includes(expectedAuth), "Errors must not leak credentials.");
assert.strictEqual(serializeTopdeskError(null).error.message, "TOPdesk request failed.");

// Storage replaces the live object at the dotted key.
const inputWrites = [];
const storageCognigy = {
	input: { topdesk: { incidents: { incidents: [{ id: "stale" }] } } },
	context: {},
	api: {
		addToContext: () => {
			throw new Error("Input storage should not write to context.");
		},
		addToInput: (...args) => inputWrites.push(args)
	}
};
storeResult(storageCognigy, storage("topdesk.incidents"), { incidents: [] });
assert.deepStrictEqual(inputWrites, [["topdesk.incidents", { incidents: [] }]]);
assert.deepStrictEqual(storageCognigy.input.topdesk.incidents, { incidents: [] });

// Knowledge helpers.
assert.strictEqual(validateVisibility(undefined), "ssp");
assert.throws(() => validateVisibility("everyone"), /Visibility must be one of/);
assert.strictEqual(validateLanguage("nl-NL"), "nl-NL");
assert.throws(() => validateLanguage("dutch language"), /BCP 47/);

const baseScopeOptions = { origin: connection.host, visibility: "ssp", statusNames: [], includeNews: false, includeOperatorComments: false };
assert.strictEqual(buildKnowledgeQuery(baseScopeOptions), "archived==false;news==false;visibility.sspVisibility=in=(\"VISIBLE\",\"VISIBLE_IN_PERIOD\");visibility.sspVisibilityFilteredOnBranches==false");
assert.strictEqual(buildKnowledgeQuery({ ...baseScopeOptions, visibility: "public", includeNews: true }), "archived==false;visibility.publicKnowledgeItem==true");
assert.strictEqual(
	buildKnowledgeQuery({ ...baseScopeOptions, visibility: "operator", statusNames: ["Published"], parentNumber: "KI 0001" }),
	"archived==false;news==false;status.name=in=(\"Published\");parent.number==\"KI 0001\""
);
const scopeA = resolveKnowledgeScope({ ...baseScopeOptions, language: "en" });
const scopeB = resolveKnowledgeScope({ ...baseScopeOptions, language: "EN" });
const scopeC = resolveKnowledgeScope({ ...baseScopeOptions, language: "nl" });
assert.strictEqual(scopeA.scopeKey, scopeB.scopeKey, "Scope keys should ignore language case.");
assert.notStrictEqual(scopeA.scopeKey, scopeC.scopeKey, "Different languages need different scopes.");
assert.strictEqual(scopeA.scopeLabel, "Self-Service en");

const now = new Date("2026-06-01T00:00:00Z");
const unrestricted = { sspVisibility: "VISIBLE", sspVisibilityFilteredOnBranches: false };
const timed = { ...unrestricted, sspVisibility: "VISIBLE_IN_PERIOD", sspVisibleFrom: "2026-01-01T00:00:00Z" };
assert.strictEqual(isVisibleNow({ visibility: { ...timed, sspVisibleUntil: "2026-12-31T00:00:00Z" } }, "ssp", now), true);
assert.strictEqual(isVisibleNow({ visibility: { ...timed, sspVisibleUntil: "2026-02-01T00:00:00Z" } }, "ssp", now), false);
assert.strictEqual(isVisibleNow({ visibility: { sspVisibility: "VISIBLE_IN_PERIOD", sspVisibleUntil: "2026-02-01T00:00:00Z" } }, "operator", now), true);

const itemWithComments = {
	id: "ki-1",
	visibility: unrestricted,
	translation: {
		content: {
			title: "Reset password",
			description: "<p>How to reset</p>",
			content: "<ol><li>Open portal</li><li>Click reset</li></ol>",
			keywords: "password reset",
			commentsForOperators: "Internal only"
		}
	}
};
assert(!buildItemText(itemWithComments, false).includes("Internal only"), "Operator comments must be excluded by default.");
assert(buildItemText(itemWithComments, true).includes("Comments for operators: Internal only"));
assert(buildItemText(itemWithComments, false).includes("Keywords: password reset"));

// ---------------------------------------------------------------------------
// Mocked API flows
// ---------------------------------------------------------------------------

const run = async () => {
	// Create Incident: operator group lookup + POST, Basic auth.
	const createCalls = [];
	await withAxiosAdapter(async config => {
		createCalls.push({ method: config.method, path: pathOf(config), auth: readHeader(config.headers, "Authorization"), data: config.data, params: config.params });

		if (pathOf(config) === "/tas/api/incidents/operatorgroups/lookup") {
			return reply(config, 200, { results: [{ id: "og-9", name: "Service Desk" }, { id: "og-x", name: "Service Desk 2" }] });
		}

		return reply(config, 201, { id: "inc-1", number: "I 2612 001" });
	}, async () => {
		const outcome = await createIncident({
			connection,
			callerEmail: "caller@example.test",
			briefDescription: "Printer jam",
			request: "Paper stuck",
			operatorGroup: "service desk",
			additionalFields: "{}"
		});

		assert.strictEqual(outcome.created, true);
		assert.strictEqual(outcome.result.number, "I 2612 001");
		assert.strictEqual(outcome.result.callerFallbackUsed, false);
	});
	assert.strictEqual(createCalls.length, 2);
	assert.strictEqual(createCalls[0].params.name, "service desk");
	assert(createCalls.every(call => call.auth === expectedAuth), "Requests must use Basic auth.");
	assert.deepStrictEqual(JSON.parse(createCalls[1].data).operatorGroup, { id: "og-9" });

	// Create Incident: unregistered caller fallback after a caller error.
	const fallbackBodies = [];
	await withAxiosAdapter(async config => {
		const body = JSON.parse(config.data);
		fallbackBodies.push(body);

		if (body.callerLookup) {
			return reply(config, 400, [{ message: "No caller found for callerLookup" }]);
		}

		return reply(config, 201, { id: "inc-2", number: "I 2612 002" });
	}, async () => {
		const outcome = await createIncident({ connection, callerEmail: "new@example.test", briefDescription: "Hello" });

		assert.strictEqual(outcome.created, true);
		assert.strictEqual(outcome.result.callerFallbackUsed, true);
	});
	assert.strictEqual(fallbackBodies.length, 2);
	assert.deepStrictEqual(fallbackBodies[1].caller, { email: "new@example.test", dynamicName: "new@example.test" });

	// Create Incident: fallback disabled, dry run and validation send nothing extra.
	await withAxiosAdapter(async config => reply(config, 400, [{ message: "No caller found" }]), async () => {
		const outcome = await createIncident({ connection, callerEmail: "new@example.test", briefDescription: "Hello", unregisteredCallerFallback: false });

		assert.strictEqual(outcome.created, false);
		assert.strictEqual(outcome.result.error.status, 400);
	});
	await withAxiosAdapter(async () => {
		throw new Error("Dry run and invalid input must not call TOPdesk.");
	}, async () => {
		const dry = await createIncident({ connection, dryRun: true, callerEmail: "a@b.test", briefDescription: "Dry", operatorGroup: "Service Desk" });

		assert.strictEqual(dry.result.dryRun, true);
		assert.strictEqual(dry.result.operatorGroupLookup, "Service Desk");
		assert.strictEqual(dry.result.request.body.briefDescription, "Dry");

		const invalid = await createIncident({ connection, callerEmail: "bad", briefDescription: "" });

		assert.strictEqual(invalid.created, false);
		assert.strictEqual(invalid.result.validationErrors.length, 2);
	});

	// Create Incident node routes to its child branches.
	await withAxiosAdapter(async config => reply(config, 500, { message: "Server error" }), async () => {
		const cognigy = fakeCognigy();
		await nodeByType("createIncident").function({
			cognigy,
			config: { connection, callerEmail: "a@b.test", briefDescription: "x", ...storage("topdesk.incident") },
			childConfigs: childConfigsFor(["onIncidentCreated", "onIncidentFailed"])
		});

		assert.strictEqual(cognigy.nextNode, "onIncidentFailed-id");
		assert.strictEqual(cognigy.input.topdesk.incident.error.message, "Server error");
	});

	// Get Incident: 404 goes to Not Found.
	await withAxiosAdapter(async config => reply(config, 404, [{ message: "Incident not found" }]), async () => {
		const cognigy = fakeCognigy();
		await nodeByType("getIncident").function({
			cognigy,
			config: { connection, identifierType: "number", identifier: "I 1", ...storage("topdesk.incident") },
			childConfigs: childConfigsFor(["onFoundIncident", "onNotFoundIncident", "onErrorIncident"])
		});

		assert.strictEqual(cognigy.nextNode, "onNotFoundIncident-id");
	});

	// Search Incidents: 204 is Not Found, 206 is Found with hasMore.
	for (const [status, data, expectedChild, hasMore] of [
		[204, "", "onNotFoundIncidents-id", false],
		[206, [{ id: "1" }, { id: "2" }], "onFoundIncidents-id", true]
	]) {
		let params;
		await withAxiosAdapter(async config => {
			params = config.params;
			return reply(config, status, data);
		}, async () => {
			const cognigy = fakeCognigy();
			await nodeByType("searchIncidents").function({
				cognigy,
				config: { connection, callerEmail: "a@b.test", status: "any", closed: "false", sort: "creationDate:desc", pageSize: "2", pageStart: "0", ...storage("topdesk.incidents") },
				childConfigs: childConfigsFor(["onFoundIncidents", "onNotFoundIncidents", "onErrorIncidents"])
			});

			assert.strictEqual(cognigy.nextNode, expectedChild);
			assert.strictEqual(cognigy.input.topdesk.incidents.hasMore, hasMore);
		});
		assert.strictEqual(params.query, "caller.email==\"a@b.test\";closed==false");
		assert.strictEqual(params.pageSize, 2);
	}

	// Check Connection.
	await withAxiosAdapter(async config => {
		assert.strictEqual(pathOf(config), "/tas/api/version");
		return reply(config, 200, { version: "3.9.0" });
	}, async () => {
		const cognigy = fakeCognigy();
		await nodeByType("checkConnection").function({
			cognigy,
			config: { connection, ...storage("topdesk.connectionCheck") },
			childConfigs: childConfigsFor(["onConnectionOk", "onConnectionFailed"])
		});

		assert.strictEqual(cognigy.nextNode, "onConnectionOk-id");
		assert.deepStrictEqual(cognigy.input.topdesk.connectionCheck, { ok: true, statusCode: 200, version: "3.9.0" });
	});

	// Factory nodes store structured errors instead of throwing.
	await withAxiosAdapter(async () => {
		throw new Error("Factory node must validate before calling TOPdesk.");
	}, async () => {
		const cognigy = fakeCognigy();
		await nodeByType("triggerActionSequence").function({
			cognigy,
			config: { connection, webhookPath: "https://evil.example/hook", body: "{}", ...storage("topdesk.actionSequence") }
		});

		assert.match(cognigy.input.topdesk.actionSequence.error.message, /Webhook Path/);
	});

	// Knowledge: pagination via 206, then a short final page.
	const scope = resolveKnowledgeScope({ ...baseScopeOptions, language: "en" });
	const listCalls = [];
	await withAxiosAdapter(async config => {
		listCalls.push(config.params);
		const start = config.params.start;
		const size = config.params.page_size;
		const all = Array.from({ length: 150 }, (_, index) => ({ id: `ki-${index}` }));
		const page = all.slice(start, start + size);

		return reply(config, start + size < all.length ? 206 : 200, { item: page });
	}, async () => {
		const result = await listKnowledgeItems(connection, scope, 1000);

		assert.strictEqual(result.items.length, 150);
		assert.strictEqual(result.truncated, false);
	});
	assert.deepStrictEqual(listCalls.map(params => [params.start, params.page_size]), [[0, 100], [100, 100]]);
	assert.strictEqual(listCalls[0].language, "en");
	assert.strictEqual(listCalls[0].query, scope.query);

	// Knowledge: exactly at the cap, a probe decides truncation.
	for (const [total, expectedTruncated] of [[5, false], [6, true]]) {
		await withAxiosAdapter(async config => {
			const all = Array.from({ length: total }, (_, index) => ({ id: `ki-${index}` }));
			return reply(config, 200, { item: all.slice(config.params.start, config.params.start + config.params.page_size) });
		}, async () => {
			const result = await listKnowledgeItems(connection, scope, 5);

			assert.strictEqual(result.items.length, 5);
			assert.strictEqual(result.truncated, expectedTruncated);
		});
	}

	// Knowledge connector run: chunks, unchanged skip, detail fallback, period filter, scoped cleanup.
	const upserts = [];
	const chunks = [];
	const deleted = [];
	const runScope = resolveKnowledgeScope({ ...baseScopeOptions });
	const sources = [
		{ knowledgeSourceId: "keep", externalIdentifier: `topdesk:knowledge:${runScope.scopeKey}:item:ki-1`, name: "x", chunkCount: 1 },
		{ knowledgeSourceId: "stale", externalIdentifier: `topdesk:knowledge:${runScope.scopeKey}:item:ki-old`, name: "x", chunkCount: 1 },
		{ knowledgeSourceId: "other-scope", externalIdentifier: "topdesk:knowledge:public:abc:item:ki-old", name: "x", chunkCount: 1 },
		{ knowledgeSourceId: "manual", name: "Manual source", chunkCount: 1 }
	];
	const knowledgeApi = {
		upsertKnowledgeSource: async params => {
			upserts.push(params);
			return params.externalIdentifier.endsWith(":item:ki-2") ? null : { knowledgeSourceId: `src-${upserts.length}` };
		},
		createKnowledgeChunk: async params => {
			chunks.push(params);
			return {};
		},
		deleteKnowledgeSource: async params => {
			deleted.push(params.knowledgeSourceId);
			return {};
		},
		createKnowledgeSource: async () => {
			throw new Error("createKnowledgeSource should not be used.");
		}
	};
	await withAxiosAdapter(async config => {
		const path = pathOf(config);

		if (path === "/services/knowledge-base-v1/knowledgeItems") {
			return reply(config, 200, {
				item: [
					{ ...itemWithComments, number: "KI 0001", modificationDate: "2026-05-01T00:00:00Z", urls: { public: "https://topdesk.example.test/public/ki-1" } },
					{ id: "ki-2", number: "KI 0002", visibility: unrestricted, translation: { content: { title: "Unchanged" } } },
					{ id: "ki-3", number: "KI 0003", visibility: unrestricted },
					{ id: "ki-4", number: "KI 0004", translation: { content: { title: "Expired" } }, visibility: { ...timed, sspVisibleFrom: "2019-01-01T00:00:00Z", sspVisibleUntil: "2020-01-01T00:00:00Z" } }
				]
			});
		}

		if (path === "/services/knowledge-base-v1/knowledgeItems/ki-3") {
			return reply(config, 200, { id: "ki-3", number: "KI 0003", visibility: unrestricted, translation: { content: { title: "From detail", content: "<p>Body</p>" } } });
		}

		throw new Error(`Unexpected request ${path}`);
	}, async () => {
		await knowledge.function({
			config: {
				connection,
				knowledgeSourcePrefix: "TOPdesk",
				visibility: "ssp",
				language: "",
				statusNames: [],
				parentNumber: "",
				includeNews: false,
				includeOperatorComments: false,
				maxItems: 100,
				maxChunkCharacters: 2000,
				tags: ["custom", "TOPdesk"]
			},
			sources,
			api: knowledgeApi
		});
	});
	assert.deepStrictEqual(upserts.map(item => item.externalIdentifier.split(":item:")[1]), ["ki-1", "ki-2", "ki-3"]);
	assert.match(upserts[0].name, /^TOPdesk: Self-Service: KI 0001 Reset password \[[a-f0-9]{12}\]$/);
	assert.deepStrictEqual(upserts[0].tags, ["topdesk", "knowledge", "custom"]);
	assert.match(upserts[0].contentHashOrTimestamp, /^[a-f0-9]{64}$/);
	assert(/^[A-Za-z0-9 ]+$/.test(upserts[0].description), "Source descriptions must be sanitized.");
	assert(chunks.every(chunk => !chunk.text.includes("Internal only")), "Operator comments must not be imported by default.");
	assert(chunks.some(chunk => chunk.text.includes("From detail")), "Items without content should be read from the detail endpoint.");
	assert.strictEqual(chunks.filter(chunk => chunk.data.itemId === "ki-2").length, 0, "Unchanged sources must not get new chunks.");
	assert.strictEqual(chunks[0].data.publicUrl, "https://topdesk.example.test/public/ki-1");
	assert.deepStrictEqual(deleted, ["stale"], "Only stale sources from the current scope may be deleted.");

	// Knowledge connector: list failure throws and skips cleanup.
	const deletedOnFailure = [];
	await withAxiosAdapter(async config => reply(config, 403, [{ message: "No permission to read knowledge items" }]), async () => {
		await assert.rejects(
			knowledge.function({
				config: { connection, visibility: "ssp", statusNames: [], maxItems: 10, maxChunkCharacters: 2000, tags: [] },
				sources,
				api: { ...knowledgeApi, deleteKnowledgeSource: async params => deletedOnFailure.push(params) }
			}),
			/Failed to list TOPdesk knowledge items: No permission to read knowledge items/
		);
	});
	assert.strictEqual(deletedOnFailure.length, 0);

	// deleteStaleSources ignores sources without a matching scope identifier.
	const directDeletes = [];
	await deleteStaleSources({ deleteKnowledgeSource: async params => directDeletes.push(params.knowledgeSourceId) }, sources, new Set(), runScope);
	assert.deepStrictEqual(directDeletes, ["keep", "stale"]);
};

run()
	.then(() => {
		console.log("TOPdesk smoke checks passed.");
	})
	.catch(error => {
		console.error(error);
		process.exit(1);
	});
