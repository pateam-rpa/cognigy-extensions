const assert = require("assert");

const extension = require("../build/module.js").default;
const { getStonlyBaseUrl, normalizeConnection } = require("../build/lib/stonlyClient.js");
const connectionTypes = extension.connections.map(connection => connection.type);
const nodeTypes = extension.nodes.map(node => node.type);

assert(connectionTypes.includes("stonly-api-key"), "Stonly connection is not registered.");

const stonlyConnection = extension.connections.find(connection => connection.type === "stonly-api-key");
const connectionFieldNames = stonlyConnection.fields.map(field => field.fieldName);

assert.strictEqual(stonlyConnection.label, "Stonly API Key");
assert.deepStrictEqual(connectionFieldNames, [
	"apiKey",
	"region"
]);

[
	"listGuidesInFolder",
	"exportGuide"
].forEach(nodeType => {
	assert(nodeTypes.includes(nodeType), `${nodeType} node is not registered.`);
});

const listGuidesInFolderNode = extension.nodes.find(node => node.type === "listGuidesInFolder");
const exportGuideNode = extension.nodes.find(node => node.type === "exportGuide");

const listGuidesFieldKeys = listGuidesInFolderNode.fields.map(field => field.key);
[
	"folderId",
	"page",
	"limit",
	"teamId",
	"guideStatus",
	"names",
	"tags",
	"recursive"
].forEach(fieldKey => {
	assert(listGuidesFieldKeys.includes(fieldKey), `List Guides in Folder is missing ${fieldKey}.`);
});

const exportGuideFieldKeys = exportGuideNode.fields.map(field => field.key);
[
	"contentId",
	"teamId",
	"language",
	"version",
	"purpose"
].forEach(fieldKey => {
	assert(exportGuideFieldKeys.includes(fieldKey), `Export Guide is missing ${fieldKey}.`);
});

assert.strictEqual(getStonlyBaseUrl(), "https://public.stonly.com/api/v3");
assert.strictEqual(getStonlyBaseUrl("us"), "https://public.us.stonly.com/api/v3");

const normalizedConnection = normalizeConnection({
	apiKey: "test-api-key",
	region: "us"
});

assert.strictEqual(normalizedConnection.baseUrl, "https://public.us.stonly.com/api/v3");
assert.strictEqual(normalizedConnection.apiKey, "test-api-key");

console.log("Stonly extension smoke test passed.");
