const assert = require("assert");

const extension = require("../build/module.js").default;
const { getStonlyBaseUrl, normalizeConnection } = require("../build/lib/stonlyClient.js");
const { resolveGuideLanguage } = require("../build/lib/language.js");
const { buildStepChunks } = require("../build/lib/steps.js");
const { capJsonArray, chunkText, hashContent, stripEmoji, stripHtml } = require("../build/lib/text.js");
const { integerInRange, optionalBoolean, optionalInteger, requiredInteger } = require("../build/lib/validation.js");

// Registration. Types and field keys are stored in flows and connectors, so they must stay stable.
assert.strictEqual(extension.options.label, "Stonly");
assert.deepStrictEqual(extension.nodes.map(node => node.type), ["listGuidesInFolder", "exportGuide"]);
assert.deepStrictEqual(extension.knowledge.map(connector => connector.type), ["stonlyKnowledgeConnector"]);
assert.strictEqual(extension.connections.length, 1);

const [connection] = extension.connections;
assert.strictEqual(connection.type, "stonly-api-key");
assert.strictEqual(connection.label, "Stonly API Key");
assert.deepStrictEqual(connection.fields.map(field => field.fieldName), ["apiKey", "region"]);

const storageKeys = ["storeLocation", "inputKey", "contextKey"];
const [listNode, exportNode] = extension.nodes;
assert.deepStrictEqual(listNode.fields.map(field => field.key), [
	"connection", "folderId", "page", "limit", "teamId", "guideStatus", "names", "tags",
	"updatedDateFrom", "updatedDateTo", "publishedDateFrom", "publishedDateTo", "recursive", ...storageKeys
]);
assert.deepStrictEqual(exportNode.fields.map(field => field.key), [
	"connection", "contentId", "teamId", "language", "version", "purpose", ...storageKeys
]);

const [connector] = extension.knowledge;
assert.deepStrictEqual(connector.fields.map(field => field.key), [
	"connection", "knowledgeSourcePrefix", "folderId", "internal", "teamId", "recursive", "guideStatus",
	"language", "version", "maxGuides", "maxChunkCharacters", "excludeGuideIds", "tags"
]);

[listNode, exportNode, connector].forEach(descriptor => {
	const field = descriptor.fields.find(item => item.key === "connection");
	assert.strictEqual(field.params.connectionType, connection.type);
});

const connectorField = key => connector.fields.find(field => field.key === key);
assert.strictEqual(connectorField("internal").type, "toggle");
assert.strictEqual(connectorField("internal").defaultValue, true, "Content must default to internal.");
assert.strictEqual(connectorField("excludeGuideIds").type, "chipInput");
assert.deepStrictEqual(connectorField("excludeGuideIds").defaultValue, []);
assert.strictEqual(connectorField("maxChunkCharacters").defaultValue, 2000);
assert.strictEqual(connectorField("maxChunkCharacters").params.max, 2000, "Cognigy rejects chunks over 2000 characters.");

// The Add Knowledge UI needs plain labels. Cognigy rejected a 243-character description on upload.
connector.fields.forEach(field => {
	assert.strictEqual(typeof field.label, "string");
	assert(!field.description || field.description.length <= 180, `${field.key} description is too long.`);
	// An empty option value crashes the Add Knowledge page, which then stays blank.
	(field.params?.options || []).forEach(option => assert(option.value, `${field.key} option "${option.label}" needs a value.`));
});
assert(!connector.sections?.length && !connector.form?.length, "The connector must not define custom sections or a form.");

// Validation
assert.throws(() => integerInRange("10x", "Maximum Guides", 50, 1, 500), /Maximum Guides must be an integer/);
assert.throws(() => integerInRange("1e2", "Maximum Guides", 50, 1, 500), /Maximum Guides must be an integer/);
assert.throws(() => optionalInteger("0x10", "Team ID"), /Team ID must be an integer/);
assert.throws(() => requiredInteger("", "Folder ID"), /Folder ID is required/);
assert.throws(() => optionalBoolean("maybe", true), /must be true or false/);
assert.strictEqual(requiredInteger(10, "Folder ID"), 10);
assert.strictEqual(optionalBoolean(false, true), false);
assert.strictEqual(optionalBoolean("TRUE", false), true);

// Connection
assert.strictEqual(getStonlyBaseUrl(), "https://public.stonly.com/api/v3");
assert.strictEqual(getStonlyBaseUrl(" US "), "https://public.us.stonly.com/api/v3");
assert.throws(() => getStonlyBaseUrl("constructor"), /must be one of: eu, us/);
assert.throws(() => normalizeConnection({ region: "eu" }), /Stonly API Key is required/);

// Language: always send a language the guide really offers.
assert.strictEqual(resolveGuideLanguage("en", ["en-GB", "nl"]), "en-GB");
assert.strictEqual(resolveGuideLanguage("en", ["en-GB", "en"]), "en");
assert.strictEqual(resolveGuideLanguage("EN-gb", ["en-GB"]), "en-GB");
assert.strictEqual(resolveGuideLanguage("en", ["de", "fr"]), "de");
assert.strictEqual(resolveGuideLanguage(undefined, ["en-GB", "nl"]), "en-GB");
assert.strictEqual(resolveGuideLanguage("en", undefined), undefined);
assert.strictEqual(resolveGuideLanguage("en", []), undefined);

// Text
assert.strictEqual(stripHtml("<p>Hello <b>world</b></p><p>Second paragraph</p>"), "Hello world \nSecond paragraph");
assert.strictEqual(stripHtml("One<br>Two<br/>Three"), "One\nTwo\nThree");
assert.strictEqual(stripHtml("Keep 3 < 5 &amp; 7 &gt; 2"), "Keep 3 < 5 & 7 > 2");
assert.strictEqual(stripHtml("Bad &#x110000; entity"), "Bad � entity");
assert.strictEqual(stripHtml("<p>\u{1F50B} Battery is at 80%</p>"), "Battery is at 80%");
assert.strictEqual(stripEmoji("⚠️ Team updates"), "Team updates");
assert.strictEqual(stripEmoji("20 º and — 'quotes'"), "20 º and — 'quotes'");
assert.deepStrictEqual(chunkText("a".repeat(10), 4), ["aaaa", "aaaa", "aa"]);
assert(chunkText(`abc${"\u{20000}".repeat(5)}`, 4).every(chunk => encodeURIComponent(chunk)), "Never split a surrogate pair.");
assert.strictEqual(hashContent("same"), hashContent("same"));
assert.notStrictEqual(hashContent("same"), hashContent("different"));

const choices = Array.from({ length: 100 }, (_item, index) => ({ label: `Choice ${index}` }));
const capped = capJsonArray(choices, 200);
assert(capped.truncated && capped.json.length <= 200);
assert.deepStrictEqual(JSON.parse(capped.json), choices.slice(0, JSON.parse(capped.json).length));
assert.deepStrictEqual(capJsonArray([{ a: 1 }], 200), { json: "[{\"a\":1}]", truncated: false });
assert.deepStrictEqual(capJsonArray(["x".repeat(300)], 200), { json: "[]", truncated: true });

// Steps: one chunk per regular step, with the decision tree kept as metadata.
const chunks = buildStepChunks([
	{
		id: 1, type: "regular", title: "\u{1F4A1} Start", content: "<p>Choose</p>", tags: ["\u{1F4C8} Tag"],
		nextSteps: [{ id: 2, choiceLabel: "\u{1F50B} Yes" }, { id: 3, choiceLabel: "Other guide" }, { choiceLabel: "No target" }]
	},
	{ id: 2, type: "regular", title: "Done", content: "<p>Finished</p>", nextSteps: [] },
	{ id: 3, type: "embeddedContent", title: "Embedded", content: "guide-b", nextSteps: [] },
	{ id: 4, type: "contactForm", title: "Form", content: "{\"field\":1}" }
], 2000);

assert.deepStrictEqual(chunks.map(chunk => chunk.stepId), [1, 2]);
assert.strictEqual(chunks[0].text, "Start\n\nChoose");
assert.deepStrictEqual(chunks[0].stepTags, ["Tag"]);
assert.deepStrictEqual(chunks[0].outgoingChoices, [
	{ choiceLabel: "Yes", targetStepId: 2, targetType: "regular" },
	{ choiceLabel: "Other guide", targetStepId: 3, targetType: "embeddedContent" }
]);
assert.deepStrictEqual(chunks[0].relatedGuides, [{ choiceLabel: "Other guide", embeddedGuideId: "guide-b" }]);
assert.deepStrictEqual(chunks[1].incomingChoices, [{ choiceLabel: "Yes", fromStepId: 1 }]);

console.log("Stonly extension smoke test passed.");
