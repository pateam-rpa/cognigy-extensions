const assert = require("assert");
const axios = require("axios");

const extension = require("../build/module.js").default;
const { clearTokenCache, normalizeSubdomain, serializeZendeskError } = require("../build/lib/zendeskClient.js");

// ---------------------------------------------------------------------------
// Mock HTTP layer: every outbound request is recorded and answered by `handler`.
// ---------------------------------------------------------------------------
let requests = [];
let handler = () => ({ status: 200, data: {} });

axios.defaults.adapter = async config => {
	const request = {
		method: String(config.method).toLowerCase(),
		url: config.url,
		params: config.params,
		headers: config.headers,
		data: typeof config.data === "string" && config.data ? JSON.parse(config.data) : config.data,
		timeout: config.timeout
	};
	requests.push(request);

	const { status, data } = handler(request);
	const response = { status, data, headers: {}, config, request: {} };

	if (status >= 400) {
		const error = new Error(`Request failed with status code ${status}`);
		error.response = response;
		error.config = config;
		throw error;
	}

	return response;
};

const reset = (nextHandler) => {
	requests = [];
	handler = nextHandler;
	clearTokenCache();
};

const makeCognigy = () => {
	const calls = { input: [], context: [], nextNode: [] };
	return {
		calls,
		input: {},
		context: {},
		api: {
			addToInput: (key, value) => calls.input.push({ key, value }),
			addToContext: (key, value) => calls.context.push({ key, value }),
			setNextNode: id => calls.nextNode.push(id),
			say: () => undefined
		}
	};
};

const node = type => {
	const descriptor = extension.nodes.find(candidate => candidate.type === type);
	assert(descriptor, `Node ${type} is not registered.`);
	return descriptor;
};

const childConfigs = types => types.map(type => ({ id: `${type}-id`, type }));

const oauthClient = {
	subdomain: "acme",
	clientId: "cognigy_bot",
	clientSecret: "s3cret",
	scopes: "tickets:read tickets:write"
};

const storage = { storeLocation: "input", inputKey: "zendesk.result" };

const tokenResponse = (token, expiresIn) => ({
	status: 200,
	data: { access_token: token, token_type: "bearer", scope: "tickets:read tickets:write", expires_in: expiresIn }
});

const run = async () => {
	// --- Registration -------------------------------------------------------
	const connectionTypes = extension.connections.map(connection => connection.type);
	assert.deepStrictEqual(connectionTypes, [
		"zendesk-oauth-client",
		"zendesk-oauth-token",
		"zendesk-api-token",
		"zendesk-chat",
		"zendesk-chat-account-key"
	]);
	const fieldsOf = type => extension.connections.find(c => c.type === type).fields.map(f => f.fieldName);
	assert.deepStrictEqual(fieldsOf("zendesk-oauth-client"), ["subdomain", "clientId", "clientSecret", "scopes"]);
	assert.deepStrictEqual(fieldsOf("zendesk-oauth-token"), ["subdomain", "accessToken"]);
	assert.deepStrictEqual(fieldsOf("zendesk-api-token"), ["subdomain", "email", "apiToken"]);

	const nodeTypes = extension.nodes.map(n => n.type);
	[
		"createTicket", "getTicket", "onFoundTicket", "onNotFoundTicket", "onErrorTicket",
		"updateTicket", "searchArticles", "onFoundArticles", "onNotFoundArticles", "onErrorArticles",
		"getCategories", "checkLiveAgentAvailability", "onAgentAvailable", "onNoAgentAvailable",
		"startLiveChat", "getPhoneNumbers", "requestCallback"
	].forEach(type => assert(nodeTypes.includes(type), `Missing node ${type}`));

	assert.deepStrictEqual(node("getTicket").dependencies.children, ["onFoundTicket", "onNotFoundTicket", "onErrorTicket"]);
	assert.deepStrictEqual(node("searchArticles").dependencies.children, ["onFoundArticles", "onNotFoundArticles", "onErrorArticles"]);

	// Every Zendesk API node exposes the auth selector and all three connection fields.
	["createTicket", "getTicket", "updateTicket", "searchArticles", "getCategories", "getPhoneNumbers", "requestCallback"].forEach(type => {
		const fields = node(type).fields;
		const keys = fields.map(f => f.key);
		["authMethod", "oauthClientConnection", "oauthTokenConnection", "apiTokenConnection"].forEach(key => {
			assert(keys.includes(key), `${type} is missing field ${key}`);
		});
		assert(!keys.includes("connection"), `${type} still has the old connection field`);
		assert.strictEqual(fields.find(f => f.key === "authMethod").defaultValue, "oauthClientCredentials");
		const formKeys = node(type).form.map(entry => entry.key);
		assert(formKeys.includes("authMethod") && formKeys.includes("oauthClientConnection"), `${type} form is missing auth fields`);
	});

	// --- Subdomain normalisation -------------------------------------------
	assert.strictEqual(normalizeSubdomain("acme"), "acme");
	assert.strictEqual(normalizeSubdomain(" https://Acme.zendesk.com/ "), "acme");
	assert.throws(() => normalizeSubdomain("evil.com/x"), /subdomain/);
	assert.throws(() => normalizeSubdomain("acme.zendesk.com.evil.com"), /subdomain/);
	assert.throws(() => normalizeSubdomain(""), /required/);

	// --- Client credentials: token fetched once, then cached ----------------
	reset(request => {
		if (request.url === "https://acme.zendesk.com/oauth/tokens") {
			return tokenResponse("token-1", 1800);
		}
		return { status: 200, data: { ticket: { id: 42, subject: "Hello" } } };
	});

	for (let i = 0; i < 2; i++) {
		const cognigy = makeCognigy();
		await node("getTicket").function({
			cognigy,
			config: { authMethod: "oauthClientCredentials", oauthClientConnection: oauthClient, ticketId: "42", ...storage },
			childConfigs: childConfigs(["onFoundTicket", "onNotFoundTicket", "onErrorTicket"])
		});
		assert.deepStrictEqual(cognigy.calls.nextNode, ["onFoundTicket-id"]);
		assert.deepStrictEqual(cognigy.calls.input[0], { key: "zendesk.result", value: { id: 42, subject: "Hello" } });
		assert.deepStrictEqual(cognigy.input.zendesk.result, { id: 42, subject: "Hello" });
	}

	const tokenRequests = requests.filter(r => r.url.endsWith("/oauth/tokens"));
	assert.strictEqual(tokenRequests.length, 1, "Token should be cached across executions.");
	assert.deepStrictEqual(tokenRequests[0].data, {
		grant_type: "client_credentials",
		client_id: "cognigy_bot",
		client_secret: "s3cret",
		scope: "tickets:read tickets:write"
	});
	const apiRequests = requests.filter(r => r.url === "https://acme.zendesk.com/api/v2/tickets/42");
	assert.strictEqual(apiRequests.length, 2);
	apiRequests.forEach(r => {
		assert.strictEqual(r.headers.Authorization, "Bearer token-1");
		assert.strictEqual(r.method, "get");
		assert(r.timeout > 0, "Requests must have a timeout.");
	});

	// --- Expired token is replaced ------------------------------------------
	let tokenCount = 0;
	reset(request => {
		if (request.url.endsWith("/oauth/tokens")) {
			tokenCount++;
			// 30 s lifetime is below the 60 s safety margin, so it is never reused.
			return tokenResponse(`short-${tokenCount}`, 30);
		}
		return { status: 200, data: { categories: [] } };
	});
	for (let i = 0; i < 2; i++) {
		await node("getCategories").function({
			cognigy: makeCognigy(),
			config: { authMethod: "oauthClientCredentials", oauthClientConnection: oauthClient, ...storage }
		});
	}
	assert.strictEqual(tokenCount, 2, "An expiring token should be fetched again.");

	// --- 401 with a cached token triggers exactly one refresh + retry --------
	let issued = 0;
	reset(request => {
		if (request.url.endsWith("/oauth/tokens")) {
			issued++;
			return tokenResponse(`tok-${issued}`, 1800);
		}
		if (request.headers.Authorization === "Bearer tok-1") {
			return { status: 401, data: { error: "invalid_token", error_description: "The access token provided is revoked" } };
		}
		return { status: 200, data: { categories: [{ id: 1 }] } };
	});
	{
		const cognigy = makeCognigy();
		await node("getCategories").function({
			cognigy,
			config: { authMethod: "oauthClientCredentials", oauthClientConnection: oauthClient, ...storage }
		});
		assert.deepStrictEqual(cognigy.calls.input[0].value, [{ id: 1 }]);
		assert.strictEqual(issued, 2);
	}

	// --- Token endpoint failure is stored without secrets --------------------
	reset(request => {
		if (request.url.endsWith("/oauth/tokens")) {
			return { status: 401, data: { error: "invalid_client", error_description: "Client authentication failed" } };
		}
		throw new Error("API should not be called without a token");
	});
	{
		const cognigy = makeCognigy();
		await node("getTicket").function({
			cognigy,
			config: { authMethod: "oauthClientCredentials", oauthClientConnection: oauthClient, ticketId: "42", ...storage },
			childConfigs: childConfigs(["onFoundTicket", "onNotFoundTicket", "onErrorTicket"])
		});
		assert.deepStrictEqual(cognigy.calls.nextNode, ["onErrorTicket-id"]);
		const stored = cognigy.calls.input[0].value;
		assert.deepStrictEqual(stored, { error: { message: "Client authentication failed", status: 401, code: "invalid_client" } });
		assert(!JSON.stringify(stored).includes("s3cret"), "Client secret leaked into stored error.");
	}

	// --- Not found vs error routing on Get Ticket ----------------------------
	reset(request => {
		if (request.url.endsWith("/oauth/tokens")) {
			return tokenResponse("token-404", 1800);
		}
		return { status: 404, data: { error: "RecordNotFound", description: "Not found" } };
	});
	{
		const cognigy = makeCognigy();
		await node("getTicket").function({
			cognigy,
			config: { authMethod: "oauthClientCredentials", oauthClientConnection: oauthClient, ticketId: "999", ...storage },
			childConfigs: childConfigs(["onFoundTicket", "onNotFoundTicket", "onErrorTicket"])
		});
		assert.deepStrictEqual(cognigy.calls.nextNode, ["onNotFoundTicket-id"]);
		assert.deepStrictEqual(cognigy.calls.input[0].value, { error: { message: "Not found", status: 404, code: "RecordNotFound" } });
	}

	// --- Invalid ticket ID never reaches Zendesk -----------------------------
	reset(() => { throw new Error("No request expected"); });
	for (const badId of ["12abc", "1.5", "0x10", "1e3", "", "-4"]) {
		const cognigy = makeCognigy();
		await node("getTicket").function({
			cognigy,
			config: { authMethod: "oauthClientCredentials", oauthClientConnection: oauthClient, ticketId: badId, ...storage },
			childConfigs: childConfigs(["onFoundTicket", "onNotFoundTicket", "onErrorTicket"])
		});
		assert.deepStrictEqual(cognigy.calls.nextNode, ["onErrorTicket-id"], `ticketId ${badId} should route to On Error`);
	}
	assert.strictEqual(requests.length, 0);

	// --- Access token and API token methods ----------------------------------
	reset(() => ({ status: 200, data: { ticket: { id: 7 } } }));
	await node("createTicket").function({
		cognigy: makeCognigy(),
		config: {
			authMethod: "oauthAccessToken",
			oauthTokenConnection: { subdomain: "acme.zendesk.com", accessToken: "static-token" },
			subject: "Help",
			description: "Printer broken",
			priority: "high",
			addTags: true,
			tags: ["printer"],
			useCustomFields: true,
			customFields: "[{\"id\": 1, \"value\": \"x\"}]",
			specifyBrand: true,
			brandId: "360000123",
			...storage
		}
	});
	assert.strictEqual(requests.length, 1, "Access token method must not call the token endpoint.");
	assert.strictEqual(requests[0].url, "https://acme.zendesk.com/api/v2/tickets");
	assert.strictEqual(requests[0].method, "post");
	assert.strictEqual(requests[0].headers.Authorization, "Bearer static-token");
	assert.deepStrictEqual(requests[0].data, {
		ticket: {
			comment: { body: "Printer broken" },
			priority: "high",
			subject: "Help",
			brand_id: 360000123,
			custom_fields: [{ id: 1, value: "x" }],
			tags: ["printer"]
		}
	});

	reset(() => ({ status: 200, data: { phone_numbers: [{ id: 5 }] } }));
	{
		const cognigy = makeCognigy();
		await node("getPhoneNumbers").function({
			cognigy,
			config: {
				authMethod: "apiToken",
				apiTokenConnection: { subdomain: "acme", email: "agent@example.com", apiToken: "abc" },
				storeLocation: "context",
				contextKey: "zendesk.phones"
			}
		});
		const expected = `Basic ${Buffer.from("agent@example.com/token:abc").toString("base64")}`;
		assert.strictEqual(requests[0].headers.Authorization, expected, "Talk nodes must authenticate (original was broken).");
		assert.strictEqual(requests[0].url, "https://acme.zendesk.com/api/v2/channels/voice/phone_numbers");
		assert.deepStrictEqual(cognigy.calls.context[0], { key: "zendesk.phones", value: [{ id: 5 }] });
		assert.deepStrictEqual(cognigy.context.zendesk.phones, [{ id: 5 }]);
	}

	// --- Request Callback payload --------------------------------------------
	reset(request => request.url.endsWith("/oauth/tokens")
		? tokenResponse("cb", 1800)
		: { status: 201, data: { callback_request: { id: 3 } } });
	await node("requestCallback").function({
		cognigy: makeCognigy(),
		config: { authMethod: "oauthClientCredentials", oauthClientConnection: oauthClient, phoneNumberId: "123", requesterPhoneNumber: "+3212345678", ...storage }
	});
	assert.deepStrictEqual(requests[1].data, { callback_request: { phone_number_id: 123, requester_phone_number: "+3212345678" } });

	// --- Search Articles routing ---------------------------------------------
	const searchWith = async (results, status = 200) => {
		reset(request => request.url.endsWith("/oauth/tokens")
			? tokenResponse("s", 1800)
			: { status, data: status === 200 ? { results } : { error: "Forbidden", description: "Missing scope" } });
		const cognigy = makeCognigy();
		await node("searchArticles").function({
			cognigy,
			config: {
				authMethod: "oauthClientCredentials", oauthClientConnection: oauthClient,
				query: "reset password", useBrandId: false, useLocale: true, locale: "en-us", useFreeTextQuery: false, ...storage
			},
			childConfigs: childConfigs(["onFoundArticles", "onNotFoundArticles", "onErrorArticles"])
		});
		return cognigy;
	};
	assert.deepStrictEqual((await searchWith([{ id: 1 }])).calls.nextNode, ["onFoundArticles-id"]);
	assert.deepStrictEqual(requests[1].params, { query: "reset password", locale: "en-us" });
	assert.deepStrictEqual((await searchWith([])).calls.nextNode, ["onNotFoundArticles-id"]);
	assert.deepStrictEqual((await searchWith(null, 403)).calls.nextNode, ["onErrorArticles-id"]);

	// --- Missing connection is a clear error ---------------------------------
	reset(() => { throw new Error("No request expected"); });
	{
		const cognigy = makeCognigy();
		await node("getCategories").function({ cognigy, config: { authMethod: "oauthClientCredentials", ...storage } });
		assert.match(cognigy.calls.input[0].value.error.message, /Select a Zendesk OAuth Client Connection/);
	}

	// --- Error serialisation never includes request config / headers ---------
	const serialized = serializeZendeskError({
		message: "boom",
		config: { headers: { Authorization: "Bearer leak" } },
		response: { status: 500, data: "<html>oops</html>" }
	});
	assert(!JSON.stringify(serialized).includes("leak"));

	// --- Live chat node no longer stores raw axios errors (they hold the token)
	reset(() => ({ status: 401, data: { error: "unauthorized" } }));
	{
		const cognigy = makeCognigy();
		await node("checkLiveAgentAvailability").function({
			cognigy,
			config: { connection: { accessToken: "chat-secret" }, useDepartmentId: false, ...storage },
			childConfigs: childConfigs(["onAgentAvailable", "onNoAgentAvailable"])
		});
		assert(!JSON.stringify(cognigy.calls.input).includes("chat-secret"), "Chat token leaked into stored error.");
	}

	console.log("Zendesk OAuth smoke test passed.");
};

run().catch(error => {
	console.error(error);
	process.exit(1);
});
