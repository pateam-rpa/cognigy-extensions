const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const { nodes } = require("../build/module.js").default;
const { requestBudget, createDeadline, serializeTopdeskError, topdeskRequestWithStatus } = require("../build/lib/topdeskClient.js");
const { prepareResult, storeResult, validateStorage } = require("../build/lib/storage.js");

const connection = { host: "test.example.test", username: "test", applicationToken: "fake" };
const input = { storeLocation: "input", inputKey: "result.record", contextKey: "different.key" };
const max = 60 * 1024;

test("deadline bounds total time, rejects expired work before dispatch", async t => {
	const now = Date.now();
	t.mock.method(Date, "now", () => now);
	assert.equal(createDeadline(), now + 18000);
	assert.equal(requestBudget(now + 2100, 8000).timeout, 2100);
	assert.equal(requestBudget(now + 18000, 8000).timeout, 8000);
	let dispatched = false;
	await assert.rejects(topdeskRequestWithStatus(connection, {
		method: "POST", path: "/tas/api/incidents", deadline: now + 999,
		onDispatch: () => { dispatched = true; }
	}), /Insufficient time/);
	assert.equal(dispatched, false);
});

test("storage limit counts serialized UTF-8 bytes including escapes", () => {
	const value = { text: "é".repeat((max - 12) / 2) + "x" };
	assert.equal(Buffer.byteLength(JSON.stringify(value)), max);
	assert.deepEqual(prepareResult(value), value);
	assert.throws(() => prepareResult({ text: value.text + "x" }), /60 KiB/);
	assert.throws(() => prepareResult({ text: "\n".repeat(max / 2) }), /60 KiB/);
	assert.throws(() => prepareResult({ dryRun: true, request: value }, true), /60 KiB/);
});

test("large writes preserve compact receipts, reads fail explicitly", async t => {
	const big = "é".repeat(40000);
	const responses = [
		[201, {id: "x", number: "I 123", request: big}],
		[200, {id: "x", number: "I 123", request: big}],
		[200, [{id: "x", request: big}]]
	];
	const original = axios.defaults.adapter;
	t.after(() => { axios.defaults.adapter = original; });
	axios.defaults.adapter = async config => {
		const [status, data] = responses.shift();
		assert.equal(config.maxRedirects, 0);
		assert.ok(config.signal);
		return {status, data, config, headers:{}};
	};
	const writes = [];
	const branches = [];
	const cognigy = {input: {}, api:{
		setNextNode: id => branches.push(id), addToInput: (key,v) => writes.push(v)
	}};
	for (const type of ["createIncident", "updateIncident", "searchIncidents"]) {
		const node = nodes.find(n => n.type === type);
		const childConfigs = (node.dependencies?.children || []).map(type => ({type,id:type}));
		await node.function({config:{...input, connection, identifierType:"id", identifier:"x",
			callerEmail:"a@example.test", briefDescription:"test"}, childConfigs, cognigy});
	}
	assert.deepEqual(branches, ["onIncidentCreated","onErrorIncidents"]);
	assert.equal(writes[0].created,true);
	for (const [index,code] of [[0,201],[1,200]]) {
		assert.equal(writes[index].compact,true);
		assert.equal(writes[index].number,"I 123");
		assert.equal(writes[index].id,"x");
		assert.equal(writes[index].statusCode,code);
		assert.ok(Buffer.byteLength(JSON.stringify(writes[index])) < max);
	}
	assert.match(writes[2].error.message,/60 KiB/);
});

test("bounded errors omit raw upstream data, credentials, HTML and request details", () => {
	const failure = serializeTopdeskError({
		response: {status: 400, data: [{message: "Denied Bearer fake-key https://host.test/file", errorCode: "E1", data:"private"}]},
		config: {headers: {Authorization:"never"}}
	});
	assert.equal(failure.error.errorCode,"E1");
	assert.doesNotMatch(JSON.stringify(failure), /fake-key|host\.test|private|never/);
	assert.equal(serializeTopdeskError({response:{data:{message:"x".repeat(70000)}}}).error.message.length,500);
	assert.doesNotMatch(serializeTopdeskError({response:{data:"<html>private</html>"}}).error.message,/private/);
	assert.match(serializeTopdeskError({code:"ERR_CANCELED"}).error.message,/timed out/);
});

test("dotted storage replaces only its leaf and validates before a write", async () => {
	const writes = [];
	const cognigy = {
		context:{ different:{ sibling:true } }, input:{ taken:[], other:4 },
		api:{ addToContext:(...args)=>writes.push(args), addToInput:()=>assert.fail("wrong target") }
	};
	const destination = {...input,storeLocation:"context"};
	storeResult(cognigy,destination,{old:true});
	storeResult(cognigy,destination,{id:2});
	assert.deepEqual(cognigy.context,{different:{sibling:true,key:{id:2}}});
	assert.deepEqual(writes.at(-1),["different.key",{id:2},"simple"]);
	for (const key of ["taken.value","other.value","a..b","result.constructor.x","items[0].name","bad\npath"]) {
		assert.throws(()=>validateStorage(cognigy,{...input,inputKey:key}),/storage path/);
	}
	await assert.rejects(nodes.find(n=>n.type==="createIncident").function({
		config:{...input,inputKey:"taken.value",connection,callerEmail:"a@example.test",briefDescription:"x"},cognigy
	}), /conflicts/);
	assert.deepEqual(cognigy.input,{taken:[],other:4});
});

test("API calls use only connection credentials and request-specific parameters", async t => {
	const old = {adapter: axios.defaults.adapter, auth: axios.defaults.auth, params: axios.defaults.params};
	const previous = axios.defaults.headers.common;
	t.after(() => {
		Object.assign(axios.defaults, old);
		axios.defaults.headers.common = previous;
	});
	axios.defaults.auth = {username:"ambient", password:"dummy"};
	axios.defaults.headers.common = {Cookie:"private", "X-Api-Key":"inherited"};
	axios.defaults.params = {extra:"unrequested"};
	axios.defaults.adapter = async config => {
		assert.ok(!config.auth);
		assert.equal(config.headers.has("Cookie"),false);
		assert.equal(config.headers.has("X-Api-Key"),false);
		assert.equal(config.headers.get("Authorization"),"Basic " + Buffer.from("test:fake").toString("base64"));
		assert.deepEqual(config.params,{pageSize:2});
		assert.equal(config.maxContentLength,8 * 1024 * 1024);
		return {status:200, data:[], config, headers:{}};
	};
	await topdeskRequestWithStatus(connection,{method:"GET",path:"/tas/api/incidents",params:{pageSize:2}});
});

test("diagnostics ignore arbitrary gateway bodies and bound multiline secrets", () => {
	for (const data of ["private text", ["private text"], {message:"Denied access_token=private\nprivate"}]) {
		const result = serializeTopdeskError({response:{status:502,data}});
		assert.equal(result.error.status,502);
		assert.doesNotMatch(JSON.stringify(result),/private/);
	}
});

test("storage failure after dispatch cannot cause a second write or a second branch", async t => {
	const original = axios.defaults.adapter;
	t.after(() => { axios.defaults.adapter = original; });
	let attempts = 0;
	axios.defaults.adapter = async config => {
		attempts++;
		return {status:201, data:{id:"saved",number:"I 100"}, config, headers:{}};
	};
	const branches = [];
	const node = nodes.find(n=>n.type==="createIncident");
	await assert.rejects(node.function({
		cognigy:{input:{},api:{setNextNode:id=>branches.push(id),addToInput:()=>{throw new Error("storage unavailable");}}},
		config:{...input,connection,callerEmail:"a@example.test",briefDescription:"test"},
		childConfigs:node.dependencies.children.map(type=>({type,id:type}))
	}),/storage unavailable/);
	assert.deepEqual(branches,["onIncidentCreated"]);
	assert.equal(attempts,1);
});
