const assert = require("node:assert/strict");
const dns = require("node:dns");
const { test } = require("node:test");
const axios = require("axios");
const { downloadAgent } = require("../build/lib/destinations");
const { decodeBase64File, listIncidentAttachmentsNode, uploadIncidentAttachmentNode } =
	require("../build/nodes/attachments/attachments");
const { triggerActionSequenceNode } = require("../build/nodes/webhook/triggerActionSequence");

const origin = "https://files.example.test";
const second = "https://images.example.test:8443";
const webhookPath = "/services/action-v1/api/webhooks/case-created";
const connection = {
	host: "tenant.example.test",
	username: "fake",
	applicationToken: "mock-token",
	allowedDownloadOrigins: origin + ",\n" + second,
	allowedWebhookPaths: webhookPath + "\n/services/action-v1/api/webhooks/second"
};
const file = { sourceType: "url", fileUrl: origin + "/sample.bin", fileName: "sample.bin" };

async function invoke(node, config) {
	let value;
	await node.function({
		config: { connection, identifier: "I 1", inputKey: "result", storeLocation: "input", ...config },
		cognigy: { input: {}, context: {}, api: { addToInput: (_, result) => { value = result; } } }
	});
	return value;
}

// Each case gets an isolated HTTP fixture. Never fall through to a network adapter.
async function run(node, config, replies = []) {
	const previous = axios.defaults.adapter;
	const calls = [];
	axios.defaults.adapter = async request => {
		calls.push(request);
		const [status, data, onReply, headers = {}] = replies[calls.length - 1] || [500, {}];
		if (onReply) onReply();
		return { status, data, config: request, headers };
	};
	try {
		const value = await invoke(node, config);
		assert.equal(calls.length, replies.length);
		return { calls, value };
	} finally {
		axios.defaults.adapter = previous;
	}
}

test("R11 | unapproved destinations and mismatched or unsafe headers fail before any request", async () => {
	for (const change of [
		{ connection: { ...connection, allowedDownloadOrigins: "-" } },
		{ connection: { ...connection, allowedDownloadOrigins: "" } },
		{ fileUrl: "http://files.example.test/sample" },
		{ fileUrl: origin + ".other.test/file" },
		{ fileUrl: origin + ":8443/sample" },
		{ fileUrl: "https://user@files.example.test/sample" },
		{ fileUrl: origin + "/sample#fragment" },
		{ sourceType: "unknown" },
		{ fileName: "bad\r\nfile" },
		{ mimeType: "image/png\ninvalid" },
		{ connection: { ...connection, allowedDownloadOrigins: origin + "/path" } },
		{ connection: { ...connection, allowedDownloadOrigins: "https://127.0.0.1" }, fileUrl: "https://127.0.0.1/file" },
		{ fileUrlHeaders: { Authorization: "Bearer mock" } },
		{ fileUrlHeaders: { Authorization: "Bearer mock" }, fileUrlHeadersOrigin: second },
		{ fileUrlHeaders: { Authorization: "one", authorization: "two" }, fileUrlHeadersOrigin: origin },
		{ fileUrlHeaders: { Host: "other.example.test" }, fileUrlHeadersOrigin: origin },
		{ fileUrlHeaders: { "X-Test": "invalid\nvalue" }, fileUrlHeadersOrigin: origin }
	]) {
		const { value } = await run(uploadIncidentAttachmentNode, { ...file, ...change });
		assert.ok(value.error);
	}
});

test("Attachment visibility is normalized before any download or upload", async () => {
	for (const invalid of ["yes", "FALSE?", " ", 0, 1, [], ["true"], {}]) {
		const { value } = await run(uploadIncidentAttachmentNode, { ...file, invisibleForCaller: invalid });
		assert.ok(value.error);
	}
	for (const flag of [true, false, "true", "false", undefined]) {
		const result = await run(uploadIncidentAttachmentNode, {
			...file, sourceType: "base64", base64Content: "YQ==", invisibleForCaller: flag
		}, [[200, { id: "file" }]]);
		assert.equal(result.value.id, "file");
		assert.ok(result.calls[0].data.getBuffer().toString().includes('name="invisibleForCaller"\r\n\r\n' + String(flag ?? false) + "\r\n"));
	}
});

test("Block HTML sign-in responses for binary downloads but allow intentional HTML files", async () => {
	const reply = [200, Buffer.from("<html>sign in</html>"), undefined, { "content-type": "text/html; charset=UTF-8" }];
	const unexpected = await run(uploadIncidentAttachmentNode, file, [reply]);
	assert.ok(unexpected.value.error);
	const intended = await run(uploadIncidentAttachmentNode, { ...file, fileName: "report.html" }, [reply, [200, { id: "file" }]]);
	assert.equal(intended.value.id, "file");
});

test("64 simultaneous file uploads and 64 webhooks isolate credentials and payloads", async () => {
	const previous = axios.defaults.adapter;
	const defaults = axios.defaults.headers.get;
	const seen = new Map();
	axios.defaults.headers.get = { Authorization: "Bearer inherited", Cookie: "private", "X-Api-Key": "private" };
	axios.defaults.adapter = async request => {
		const url = new URL(request.url);
		const isGet = request.method === "get";
		const id = isGet ? url.pathname.slice(1) : url.hostname.split(".")[0];
		const kind = isGet ? "file" : url.pathname === webhookPath ? "hook" : "upload";
		const key = kind + ":" + id;
		assert.equal(seen.has(key), false);
		seen.set(key, request);
		await new Promise(resolve => setImmediate(resolve));
		const data = isGet ? Buffer.from("payload/" + id + "/end") : { id };
		return { status: kind === "hook" ? 202 : 200, data, config: request, headers: {} };
	};
	try {
		const clients = Array.from({ length: 64 }, (_, n) => {
			const id = "case-" + n;
			const provider = n % 2 ? origin : second;
			const auth = n % 3 ? "Bearer private-" + id : undefined;
			const account = { ...connection, host: id + ".example.test", applicationToken: "fake-" + id };
			return { id, provider, auth, account };
		});
		const results = await Promise.all(clients.map(({ id, provider, auth, account }) => Promise.all([
			invoke(uploadIncidentAttachmentNode, {
				...file, connection: account, fileUrl: provider + "/" + id, fileUrlHeadersOrigin: provider,
				fileUrlHeaders: auth ? { Authorization: auth } : {}, identifier: id
			}),
			invoke(triggerActionSequenceNode, { connection: account, webhookPath, body: { id } })
		])));
		assert.equal(seen.size, clients.length * 3);
		for (const [n, { id, provider, auth, account }] of clients.entries()) {
			const get = seen.get("file:" + id);
			const upload = seen.get("upload:" + id);
			const hook = seen.get("hook:" + id);
			assert.equal(get.url, provider + "/" + id);
			assert.equal(get.headers.get("Authorization"), auth);
			assert.equal(get.headers.has("Cookie"), false);
			assert.equal(get.headers.has("X-Api-Key"), false);
			for (const post of [upload, hook]) {
				assert.equal(post.headers.get("Authorization"), "Basic " + Buffer.from("fake:" + account.applicationToken).toString("base64"));
			}
			assert.ok(upload.data.getBuffer().toString().includes("payload/" + id + "/end"));
			assert.deepEqual(JSON.parse(hook.data), { id });
			assert.deepEqual(results[n], [{ id }, { sent: true, response: { id } }]);
		}
	} finally {
		axios.defaults.adapter = previous;
		axios.defaults.headers.get = defaults;
	}
});

test("R11 | validate every DNS answer at socket creation, supporting both lookup callbacks", async () => {
	const original = dns.lookup;
	const resolve = (addresses, all) => new Promise((accept, reject) => {
		dns.lookup = (_host, options, done) => {
			assert.equal(options.all, true);
			done(null, addresses);
		};
		downloadAgent.options.lookup("files.example.test", { all }, (error, address, family) =>
			error ? reject(error) : accept([address, family]));
	});
	try {
		const ipv4 = { address: "93.184.216.34", family: 4 };
		const ipv6 = { address: "2606:4700:4700::1111", family: 6 };
		assert.deepEqual(await resolve([ipv4], false), [ipv4.address, 4]);
		assert.deepEqual(await resolve([ipv6, ipv4], true), [[ipv6, ipv4], undefined]);
		await assert.rejects(resolve([], true), /public addresses/);
		for (const address of ["127.0.0.1", "10.1.1.1", "169.254.1.1", "100.64.1.1", "224.1.1.1",
			"::1", "::ffff:127.0.0.1", "fe80::1", "fc00::1", "2001:db8::1", "2002::1"]) {
			await assert.rejects(resolve([ipv4, { address, family: address.includes(":") ? 6 : 4 }], false), /public addresses/);
		}
	} finally {
		dns.lookup = original;
	}
});

test("R11/R12 | approved download uses only origin-bound headers and a separate bounded transport", async () => {
	for (const custom of [false, true]) {
		const { value, calls: [download, upload] } = await run(uploadIncidentAttachmentNode, {
			...file,
			fileUrl: second + "/file?signature=mock",
			fileUrlHeadersOrigin: second,
			fileUrlHeaders: custom ? { Authorization: "Bearer file-only" } : {}
		}, [[200, Buffer.from("abc")], [200, { id: "file" }]]);
		assert.equal(value.id, "file");
		assert.equal(download.headers.get("Authorization"), custom ? "Bearer file-only" : undefined);
		assert.equal(download.httpsAgent, downloadAgent);
		assert.equal(download.proxy, false);
		assert.equal(download.maxRedirects, 0);
		assert.ok(download.signal && download.timeout > 0 && download.timeout <= 8000);
		assert.match(upload.headers.get("Authorization"), /^Basic /);
		assert.equal(upload.method, "post");
		assert.match(upload.data.getBuffer().toString(), /abc/);
	}
});

test("R12 | the upload shares the deadline and does not start after a slow download", async () => {
	const now = Date.now;
	let ms = now();
	Date.now = () => ms;
	try {
		const config = { ...file, timeoutMs: 15000 };
		const result = await run(uploadIncidentAttachmentNode, config, [
			[200, Buffer.from("abc"), () => { ms += 14000; }], [200, { id: "file" }]
		]);
		assert.equal(result.calls[1].timeout, 4000);
		const late = await run(uploadIncidentAttachmentNode, config, [
			[200, Buffer.from("abc"), () => { ms += 17500; }]
		]);
		assert.ok(late.value.error);
		assert.equal(late.value.unconfirmed, undefined);
	} finally {
		Date.now = now;
	}
});

test("R11 | redirects, empty and partial downloads never become incident attachments", async () => {
	for (const status of [301, 302, 307, 308, 204, 206, 200]) {
		const { value } = await run(uploadIncidentAttachmentNode, file, [[status, Buffer.from(status === 200 ? "" : "signed-response")]]);
		assert.ok(value.error);
		assert.doesNotMatch(JSON.stringify(value), /signed-response/);
	}
});

test("A batch of 32 late downloads dispatches no writes after the node budget expires", async () => {
	const now = Date.now;
	const previous = axios.defaults.adapter;
	let ms = now();
	let downloads = 0;
	let writes = 0;
	Date.now = () => ms;
	axios.defaults.adapter = async request => {
		if (request.method === "get") {
			downloads += 1;
			await new Promise(resolve => setImmediate(resolve));
		} else {
			writes += 1;
		}
		return { status: 200, data: Buffer.from("data"), config: request, headers: {} };
	};
	try {
		const pending = Array.from({ length: 32 }, () => invoke(uploadIncidentAttachmentNode, file));
		ms += 18001;
		const results = await Promise.all(pending);
		assert.equal(downloads, 32);
		assert.equal(writes, 0);
		assert.ok(results.every(result => result.error && !result.unconfirmed));
	} finally {
		Date.now = now;
		axios.defaults.adapter = previous;
	}
});

test("R14 | accept the exact 20 MiB limit, validate padding, reject one byte over and huge whitespace", () => {
	const bytes = 20 * 1024 * 1024;
	const encoded = 4 * Math.ceil(bytes / 3);
	assert.equal(decodeBase64File("A".repeat(encoded - 1) + "=").length, bytes);
	assert.throws(() => decodeBase64File("A".repeat(encoded)), /20 MiB/);
	assert.throws(() => decodeBase64File(" ".repeat(encoded + 1024 * 1024) + "YQ=="), /raw input/);
	assert.equal(decodeBase64File("data:text/plain;base64,YQ==\r\n").toString(), "a");
	for (const value of ["YQ", "YR==", "YWJ=", "====", "a=00", "  "]) {
		assert.throws(() => decodeBase64File(value), /valid base64/);
	}
});

test("R15 | only configured, exact webhook paths are accepted, without redirects", async () => {
	for (const path of ["/tas/api/incidents", webhookPath + "/other", webhookPath + "?test", webhookPath + "%20",
		webhookPath + "#other", webhookPath + "/..", "/services/action-v1/api/webhooks/.."]) {
		const { value } = await run(triggerActionSequenceNode, { webhookPath: path, connection: { ...connection, allowedWebhookPaths: path } });
		assert.ok(value.error);
	}
	for (const allowedWebhookPaths of ["", "-", webhookPath + "-other"]) {
		const { value } = await run(triggerActionSequenceNode, { webhookPath, connection: { ...connection, allowedWebhookPaths } });
		assert.ok(value.error);
	}
	const { calls, value } = await run(triggerActionSequenceNode, { webhookPath, body: "{}" }, [[202, ""]]);
	assert.equal(value.sent, true);
	assert.equal(calls[0].url, "https://" + connection.host + webhookPath);
	assert.equal(calls[0].maxRedirects, 0);
	const redirected = await run(triggerActionSequenceNode, { webhookPath }, [[307, ""]]);
	assert.ok(redirected.value.error);
	const login = await run(triggerActionSequenceNode, { webhookPath }, [[200, "<html>Login</html>"]]);
	assert.ok(login.value.error);
});

test("R3 | malformed attachment lists and upload receipts fail closed", async () => {
	for (const data of ["<html>Login</html>", [{ message: "login" }], { error: "bad" }]) {
		const list = await run(listIncidentAttachmentsNode, {}, [[200, data]]);
		assert.ok(list.value.error);
		const upload = await run(uploadIncidentAttachmentNode, { ...file, sourceType: "base64", base64Content: "YQ==" }, [[200, data]]);
		assert.ok(upload.value.error);
	}
});
